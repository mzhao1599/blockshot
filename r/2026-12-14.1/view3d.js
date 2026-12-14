// The 3D preview: three.js scene, camera framing, layer clipping, capture for sharing.
// API (see MODULES.md): createView(el) -> { setModel, setLayer, frame, capture, stream, onFrame, renderer }.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BLOCKS } from './core.js';
import { meshModel, capFaces, shadeTable } from './mesh.js';

const table = shadeTable(BLOCKS);

function geometry(o) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(o.pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(o.col, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(o.uv, 2));
  g.setIndex(new THREE.BufferAttribute(o.idx, 1));
  return g;
}

export function createView(el) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true }); }
  catch (e) { // index.html's safety net shows userMessage in #status
    throw Object.assign(new Error('WebGL unavailable: ' + e.message), { userMessage: "This browser can't show 3D (WebGL is off or not supported). Turn on hardware acceleration in its settings, or try Chrome, Edge, Safari or Firefox." });
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  el.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;

  // the same 16x16 light noise on every block face, like a texture
  const d = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) { const v = 205 + Math.random() * 50; d.set([v, v, v, 255], i * 4); }
  const noise = new THREE.DataTexture(d, 16, 16);
  noise.magFilter = noise.minFilter = THREE.NearestFilter; noise.needsUpdate = true;
  // face shade is baked into vertex colors (mesh.js), so no lights are needed
  const mat = new THREE.MeshBasicMaterial({ map: noise, vertexColors: true });

  let m = null, body = null, cap = null, layer = Infinity, want = Infinity, framedFor = '';
  const hooks = new Set();

  // Camera fit for an aspect: target t, distance R, side offset `side`, lift `lift`, front distance `out`.
  // w10-modes: a model with `lie` (ground mosaic, map art) lies on the ground, so it is seen from above.
  function aim(aspect, fov) {
    const fit = Math.tan(THREE.MathUtils.degToRad(fov / 2)), t = new THREE.Vector3(0, m.sy / 2, 0);
    if (m.lie) { const R = Math.max(m.sx / 2 / (fit * aspect), m.sz / 2 / fit) * 1.15 + m.sy; return { R, t, side: 0, lift: R * 0.95, out: R * 0.3 }; }
    const R = Math.max(m.sx / 2 / (fit * aspect), m.sy / 2 / fit) * 1.25 + m.sz;
    return { R, t, side: R * 0.4, lift: R * 0.18, out: R };
  }
  function frame() { // look at the build from the front, a little to the side, fitting its width
    if (!m) return;
    const { t, side, lift, out } = aim(camera.aspect, camera.fov);
    controls.target.copy(t);
    camera.position.set(side, t.y + lift, out);
  }
  function resize() {
    const r = el.getBoundingClientRect();
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
    frame();
  }
  new ResizeObserver(resize).observe(el);
  let paused = false;
  renderer.setAnimationLoop(() => {
    if (paused) return;
    controls.update(); renderer.render(scene, camera);
    for (const f of hooks) f(renderer.domElement);
  });
  let sky = null, shooting = false; // a theme change during a capture waits for it to end (no sky change mid-clip)
  const setSky = () => { sky = new THREE.Color(getComputedStyle(el).backgroundColor); if (!shooting) scene.background = sky; };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', setSky);
  new MutationObserver(setSky).observe(document.documentElement, { attributes: true });
  setSky();

  const sphere = () => new THREE.Sphere(new THREE.Vector3(0, m.sy / 2, 0), Math.hypot(m.sx, m.sy, m.sz) / 2);
  function drop(o) { if (o) { scene.remove(o); o.geometry.dispose(); } }

  // Show layers 1..n only: draw range over the layer-sorted faces, plus the tops
  // of layer n that the layer above would hide.
  function setLayer(n) {
    layer = n;
    if (!m || !body) return;
    const top = Math.min(n, m.sy) - 1;
    body.geometry.setDrawRange(0, top >= 0 ? body.userData.layerEnd[top] : 0);
    drop(cap); cap = null;
    const c = capFaces(m, top, table);
    if (c.idx.length) {
      cap = new THREE.Mesh(geometry(c), mat);
      cap.geometry.boundingSphere = sphere();
      scene.add(cap);
    }
  }

  // m: voxel model. mesh: output of meshModel(m) (from the worker); computed here if missing.
  function setModel(model, mesh = meshModel(model, table)) {
    m = model;
    drop(body);
    body = new THREE.Mesh(geometry(mesh), mat);
    body.userData.layerEnd = mesh.layerEnd;
    body.geometry.boundingSphere = sphere();
    scene.add(body);
    setLayer(layer);
    const key = m.sx + 'x' + m.sy;
    if (framedFor !== key) { framedFor = key; frame(); }
  }

  // Render a camera path frame by frame at a fixed size, for the share lane to encode.
  // path (k, i, n) => ({ angle, layer, zoom? }): angle in radians from straight-on front (+Z),
  // layer = share of layers shown, 0..1 (0 = none), zoom > 1 moves closer; k = i / (n - 1).
  // Renders on its own hidden canvas, so the live view only freezes (no resize flash).
  // Awaits onFrame(canvas, i, n) after each render (read the canvas before its first await).
  let cap3d = null, holds = 0, pending = null;
  // Freeze the build for fn's whole run (one capture or several in a row): the live view pauses,
  // and setModel/setLayer from the page wait until the last hold ends, then apply.
  async function hold(fn) {
    holds++; paused = true;
    try { return await fn(); } finally {
      if (!--holds) {
        if (pending) { const p = pending; pending = null; setModel(...p); } // a model that landed meanwhile
        setLayer(want); // the user's layer, even if the slider moved meanwhile
        if (cap3d) { cap3d.dispose(); cap3d.forceContextLoss(); cap3d = null; } // free the GPU buffers between shares
        paused = false;
      }
    }
  }
  // one capture at a time: a guide render asked for during a share clip waits for the clip (they share cap3d)
  let queue = Promise.resolve();
  const capture = opts => hold(() => { const p = queue.then(() => shoot(opts)); queue = p.catch(() => {}); return p; });
  async function shoot({ width, height, fps = 30, seconds, path, background, onFrame }) {
    if (!m) return;
    const n = Math.round(fps * seconds);
    cap3d ||= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    const cam = new THREE.PerspectiveCamera(camera.fov, width / height, 0.1, 5000);
    shooting = true;
    if (background) scene.background = new THREE.Color(background);
    try {
      cap3d.setPixelRatio(1); cap3d.setSize(width, height, false);
      const { t, side, lift, out } = aim(cam.aspect, cam.fov);
      const r = Math.hypot(side, out); // same distance as the framed live view
      for (let i = 0; i < n; i++) {
        const p = path(n > 1 ? i / (n - 1) : 1, i, n), z = p.zoom || 1;
        const lay = p.layer <= 0 ? 0 : Math.max(1, Math.ceil(m.sy * Math.min(1, p.layer)));
        if (lay !== layer) setLayer(lay); // rebuild the cap only when the layer changes
        const a = m.lie ? p.angle * 0.3 : p.angle; // w10-modes: seen from above, a big swing just spins the picture
        cam.position.set(t.x + r / z * Math.sin(a), t.y + lift / z, t.z + r / z * Math.cos(a));
        cam.lookAt(t);
        cap3d.render(scene, cam);
        await onFrame(cap3d.domElement, i, n);
      }
    } finally {
      shooting = false; scene.background = sky; // the current theme's sky, even if it changed meanwhile (captures never overlap)
    }
  }

  return {
    renderer, frame, capture, hold,
    setModel(...a) { if (holds) pending = a; else setModel(...a); },
    setLayer(n) { want = n; if (!holds) setLayer(n); },
    resetFraming() { framedFor = ''; },
    stream: fps => renderer.domElement.captureStream(fps), // live canvas stream (MediaRecorder input)
    onFrame(f) { hooks.add(f); return () => hooks.delete(f); },
  };
}
