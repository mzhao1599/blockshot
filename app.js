import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BLOCKS, matchBlocks, voxelize, normalizeDepth, resample, stacks } from './core.js';
import { litematic, schem } from './nbt.js';

const $ = id => document.getElementById(id);
const S = { img: null, url: null, depth: null, model: null, modelP: null, m: null, layer: Infinity, busy: 0 };
const status = t => { $('status').textContent = t; };
const prog = f => { $('prog').style.width = (f * 100).toFixed(1) + '%'; };

// ---------- 3D view ----------
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
view.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x6b5a48, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(0.6, 1, 0.8);
scene.add(sun);
const noise = (() => {
  const d = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) { const v = 205 + Math.random() * 50; d.set([v, v, v, 255], i * 4); }
  const t = new THREE.DataTexture(d, 16, 16); t.magFilter = t.minFilter = THREE.NearestFilter; t.needsUpdate = true; return t;
})();
const geo = new THREE.BoxGeometry(1, 1, 1);
const mat = new THREE.MeshLambertMaterial({ map: noise });
let mesh = null, framedFor = '';
function resize() {
  const r = view.getBoundingClientRect();
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
  frame();
}
const ro = new ResizeObserver(resize); ro.observe(view);
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
const skyColor = () => new THREE.Color(getComputedStyle(view).backgroundColor);
const mql = matchMedia('(prefers-color-scheme: dark)');
const setSky = () => { scene.background = skyColor(); };
mql.addEventListener('change', setSky); new MutationObserver(setSky).observe(document.documentElement, { attributes: true });

function draw3d() {
  const m = S.m; if (!m) return;
  if (mesh) { scene.remove(mesh); mesh.dispose(); }
  const top = Math.min(S.layer, m.sy) - 1;
  const solid = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < m.sx && y <= top && z < m.sz && m.grid[(y * m.sz + z) * m.sx + x] >= 0;
  const list = [];
  for (let y = 0; y <= top; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = m.grid[(y * m.sz + z) * m.sx + x];
    if (b < 0) continue;
    if (solid(x + 1, y, z) && solid(x - 1, y, z) && solid(x, y + 1, z) && solid(x, y - 1, z) && solid(x, y, z + 1) && solid(x, y, z - 1)) continue;
    list.push(x, y, z, b);
  }
  mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length / 4));
  mesh.count = list.length / 4;
  const o = new THREE.Object3D(), c = new THREE.Color();
  for (let k = 0; k < list.length; k += 4) {
    o.position.set(list[k] - m.sx / 2 + 0.5, list[k + 1] + 0.5, list[k + 2] - m.sz / 2 + 0.5);
    o.updateMatrix(); mesh.setMatrixAt(k / 4, o.matrix);
    const [r, g, bb] = BLOCKS[list[k + 3]].rgb;
    mesh.setColorAt(k / 4, c.setRGB(r / 255, g / 255, bb / 255, THREE.SRGBColorSpace));
  }
  scene.add(mesh);
  const key = m.sx + 'x' + m.sy;
  if (framedFor !== key) { framedFor = key; frame(); }
}
function frame() { // look at the build from the front, a little to the side, fitting its width
  const m = S.m; if (!m) return;
  const fit = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const R = Math.max(m.sx / 2 / (fit * camera.aspect), m.sy / 2 / fit) * 1.25 + m.sz;
  controls.target.set(0, m.sy / 2, 0);
  camera.position.set(R * 0.4, m.sy / 2 + R * 0.18, R);
}

// ---------- shopping list + layer guide ----------
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const nice = id => id.replace(/_/g, ' ');
function drawMats() {
  const m = S.m;
  const rows = [...m.counts].sort((a, b) => b[1] - a[1]);
  $('mats').innerHTML = rows.map(([b, n]) => `<li><i style="background:rgb(${BLOCKS[b].rgb})"></i><span>${esc(nice(BLOCKS[b].id))}<small>${n >= 1728 ? (n / 1728).toFixed(1) + ' shulker boxes' : ''}</small></span><b>${n.toLocaleString()}<small>${stacks(n)}</small></b></li>`).join('');
  $('stats').textContent = `${m.sx} × ${m.sy} × ${m.sz} · ${m.total.toLocaleString()} blocks · ${rows.length} kinds`;
}
function drawLayer() {
  const m = S.m, y = Math.min(S.layer, m.sy) - 1;
  const cv = $('layer'), cell = Math.max(3, Math.floor(640 / Math.max(m.sx, m.sz)));
  cv.width = m.sx * cell; cv.height = m.sz * cell;
  const g = cv.getContext('2d');
  const here = new Map();
  for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = m.grid[(y * m.sz + z) * m.sx + x];
    if (b < 0) continue;
    here.set(b, (here.get(b) || 0) + 1);
    g.fillStyle = `rgb(${BLOCKS[b].rgb})`; g.fillRect(x * cell, z * cell, cell, cell);
    if (cell >= 6) { g.strokeStyle = '#0003'; g.strokeRect(x * cell + 0.5, z * cell + 0.5, cell - 1, cell - 1); }
  }
  $('lv').textContent = `${y + 1} of ${m.sy}`;
  const top = [...here].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([b, n]) => `${n} ${nice(BLOCKS[b].id)}`).join(', ');
  $('layerInfo').textContent = here.size ? `${[...here.values()].reduce((a, b) => a + b, 0)} blocks: ${top}${here.size > 4 ? ', …' : ''}` : 'Empty layer';
}

// ---------- pipeline ----------
function pixels(W, H) {
  // two-step downscale for smoother averages
  const big = document.createElement('canvas'); big.width = W * 4; big.height = H * 4;
  const bg = big.getContext('2d'); bg.imageSmoothingQuality = 'high'; bg.drawImage(S.img, 0, 0, big.width, big.height);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(big, 0, 0, W, H);
  return g.getImageData(0, 0, W, H).data;
}
function rebuild() {
  if (!S.img) return;
  const iw = S.img.naturalWidth || S.img.width, ih = S.img.naturalHeight || S.img.height;
  let W = +$('w').value, H = Math.round(W * ih / iw);
  if (H > 160) { W = Math.max(8, Math.round(W * 160 / H)); H = 160; }
  const rgba = pixels(W, H);
  const alpha = new Uint8Array(W * H), keep = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) { alpha[p] = rgba[p * 4 + 3]; keep[p] = alpha[p] >= 128 ? 1 : 0; }
  const depth = S.depth ? normalizeDepth(resample(S.depth.data, S.depth.w, S.depth.h, W, H)) : new Float32Array(W * H).fill(1);
  const cut = S.depth ? +$('c').value / 100 : 0;
  for (let p = 0; p < W * H; p++) if (depth[p] < cut) keep[p] = 0;
  const blocks = matchBlocks(rgba, keep, W, H, $('pal').value, +$('t').value / 100);
  const wasTop = !S.m || S.layer >= S.m.sy;
  S.m = voxelize({ blocks, depth, alpha, w: W, h: H, maxDepth: S.depth ? +$('d').value : 0, cutoff: cut, solid: $('solid').checked });
  const lr = $('layerR'); lr.max = S.m.sy;
  if (wasTop) S.layer = S.m.sy;
  lr.value = Math.min(S.layer, S.m.sy);
  draw3d(); drawMats(); drawLayer();
}
let pending = 0;
const later = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(rebuild); };
const labels = () => {
  $('wv').textContent = $('w').value; $('dv').textContent = $('d').value + ' blocks';
  $('cv').textContent = $('c').value + '%'; $('tv').textContent = $('t').value + '%';
};
for (const id of ['w', 'd', 'c', 't']) $(id).addEventListener('input', () => { labels(); later(); });
for (const id of ['pal', 'solid']) $(id).addEventListener('change', later);
$('layerR').addEventListener('input', e => { S.layer = +e.target.value; draw3d(); drawLayer(); });

// ---------- depth model (runs in the browser) ----------
async function loadModel() {
  const { pipeline, env } = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2');
  env.allowLocalModels = false;
  const seen = {};
  const progress_callback = e => {
    if (e.status === 'progress' && e.total) {
      seen[e.file] = [e.loaded, e.total];
      const v = Object.values(seen), l = v.reduce((a, x) => a + x[0], 0), t = v.reduce((a, x) => a + x[1], 0);
      prog(l / t); status(`Downloading the depth AI (once): ${(l / 1e6).toFixed(1)} of ${(t / 1e6).toFixed(1)} MB`);
    }
  };
  const id = 'onnx-community/depth-anything-v2-small';
  if (navigator.gpu) {
    try { return await pipeline('depth-estimation', id, { device: 'webgpu', dtype: 'fp16', progress_callback }); }
    catch (e) { console.warn('WebGPU failed, using WASM', e); }
  }
  return pipeline('depth-estimation', id, { device: 'wasm', dtype: 'q8', progress_callback });
}
async function runDepth() {
  const mine = ++S.busy;
  try {
    S.modelP ||= loadModel();
    S.model = await S.modelP;
    if (mine !== S.busy) return;
    status('Reading depth from the photo…'); prog(1);
    await new Promise(r => setTimeout(r, 30));
    const t0 = performance.now();
    const out = await S.model(S.url);
    if (mine !== S.busy) return;
    const d = out.depth;
    S.depth = { data: Float32Array.from(d.data), w: d.width, h: d.height };
    status(`Done. Depth read in ${((performance.now() - t0) / 1000).toFixed(1)} s on your device. Drag the sliders to tune it.`);
    rebuild();
  } catch (e) {
    console.error(e);
    S.modelP = null;
    status('The depth AI could not load here, so this is a flat build. Pixel-art mode still works.');
  }
}

// ---------- inputs ----------
async function useImage(src, isBlob) {
  const img = new Image();
  img.src = src;
  await img.decode();
  if (S.url && S.url.startsWith('blob:') && S.url !== src) URL.revokeObjectURL(S.url);
  S.img = img; S.url = src; S.depth = null; framedFor = '';
  $('thumb').src = src;
  status('Flat preview ready. Adding depth…');
  rebuild();
  runDepth();
}
const useFile = f => f && f.type.startsWith('image/') && useImage(URL.createObjectURL(f), true);
const drop = $('drop');
drop.addEventListener('click', () => $('file').click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
$('file').addEventListener('change', e => useFile(e.target.files[0]));
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); useFile(e.dataTransfer.files[0]); });
addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])][0]; if (f) useFile(f); });
$('sample').addEventListener('click', async () => {
  status('Fetching the sample photo…');
  try {
    const r = await fetch('https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/cats.jpg');
    useImage(URL.createObjectURL(await r.blob()), true);
  } catch { status('Could not fetch the sample photo. Try your own.'); }
});

// ---------- export ----------
async function save(kind) {
  if (!S.m) return;
  const bytes = kind === 'l' ? await litematic(S.m) : await schem(S.m);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  a.download = `blockshot-${S.m.sx}x${S.m.sy}x${S.m.sz}.${kind === 'l' ? 'litematic' : 'schem'}`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('dlL').addEventListener('click', () => save('l'));
$('dlS').addEventListener('click', () => save('s'));

// ---------- start with a drawn scene so the page works at once ----------
function starter() {
  const c = document.createElement('canvas'); c.width = 480; c.height = 360;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, 260); sky.addColorStop(0, '#5fb4ff'); sky.addColorStop(1, '#cfeaff');
  g.fillStyle = sky; g.fillRect(0, 0, 480, 360);
  g.fillStyle = '#ffd34a'; g.beginPath(); g.arc(400, 70, 34, 0, 7); g.fill();
  g.fillStyle = '#5c9e35'; g.beginPath(); g.moveTo(0, 270); g.quadraticCurveTo(140, 200, 300, 260); g.quadraticCurveTo(400, 230, 480, 250); g.lineTo(480, 360); g.lineTo(0, 360); g.fill();
  g.fillStyle = '#b5523b'; g.fillRect(150, 190, 170, 110);
  g.fillStyle = '#5a2e22'; g.beginPath(); g.moveTo(135, 195); g.lineTo(235, 120); g.lineTo(335, 195); g.fill();
  g.fillStyle = '#6b4226'; g.fillRect(220, 240, 34, 60);
  g.fillStyle = '#bfe3ff'; g.fillRect(170, 215, 34, 30); g.fillRect(270, 215, 34, 30);
  g.fillStyle = '#6b4226'; g.fillRect(70, 200, 16, 80);
  g.fillStyle = '#2f7d2a'; g.beginPath(); g.arc(78, 185, 40, 0, 7); g.fill();
  return c.toDataURL('image/png');
}
labels(); setSky();
useImage(starter(), false);
