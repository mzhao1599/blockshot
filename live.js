// Live webcam mirror: the camera feed becomes a low-res block build that moves with you,
// rebuilt as fast as depth + build keep up (never queued: a busy stage skips frames).
// "Freeze" hands one full-quality frame to the normal photo flow. "Stop" releases the camera.
// ?livetest swaps the camera for a moving canvas stream (?livetest=<image url> to animate a photo),
// through the same code path, for machines and test panes without a camera.
// Mounted by one marked block at the end of app.js; see MODULES.md.
import { ensure, estimate, retain } from './depth.js';
import { lock } from './lock.js';
import { normalizeDepth, resample, PALETTE_SIG } from './core.js';

const BW = 64;                 // build width in blocks
const DEPTH_W = [252, 182, 126]; // depth input widths (multiples of 14), stepped down if frames run slow
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225]; // Depth Anything V2 preprocessing
const tune = { ema: 0.45 };    // weight of the newest depth frame (lower = smoother, laggier; 1 = off)
const LIVE_CUT = 0.2;          // GUESS: background cut when the slider is at 0 (a room behind you reads as a wall)
const r14 = v => Math.max(14, Math.round(v / 14) * 14);

const css = `
#live-ui{position:absolute;inset:0;pointer-events:none;font:600 14px/1.2 Inter,system-ui,sans-serif}
#live-ui>*{pointer-events:auto}
#view:has(#live-ui) #stats{display:none}
#live-pip{position:absolute;right:12px;top:12px;width:min(30%,220px);border-radius:10px;transform:scaleX(-1);box-shadow:0 4px 18px #0006;border:3px solid #fff;background:#000}
#live-tag{position:absolute;left:12px;top:12px;background:#d92020;color:#fff;padding:6px 10px;border-radius:8px;letter-spacing:.04em}
#live-tag i{display:inline-block;width:9px;height:9px;border-radius:50%;background:#fff;margin-right:7px;animation:live-blink 1s steps(2) infinite}
#live-btns{position:absolute;left:50%;bottom:52px;transform:translateX(-50%);display:flex;gap:10px}
#live-btns button{width:auto;padding:0 22px;min-height:48px;font-weight:700;cursor:pointer}
#live-count{position:absolute;inset:0;display:grid;place-items:center;font:700 140px/1 'Pixelify Sans',Inter,sans-serif;color:#fff;text-shadow:0 6px 0 #0007;pointer-events:none}
#live-flash{position:absolute;inset:0;background:#fff;pointer-events:none;transition:opacity .5s}
@keyframes live-blink{50%{opacity:0}}
@media(prefers-reduced-motion:reduce){#live-tag i{animation:none}#live-flash{transition:none}}`;

// ctx: { slot, view, useImage, rebuild, status, live } (see MODULES.md). Returns { start, stop, freeze, stats, tune, gpu, running } for tests.
export function mountLive({ slot, view, useImage, rebuild, status, live }) {
  const test = new URLSearchParams(location.search).get('livetest');
  const btn = document.createElement('button');
  btn.id = 'liveBtn'; btn.className = 'go';
  btn.textContent = 'Live mirror: use your camera';
  const camOk = test !== null || !!navigator.mediaDevices?.getUserMedia;
  if (!camOk) { btn.disabled = true; btn.title = 'Camera needs a secure (https) page'; }
  slot.append(btn);
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));

  let run = null; // the current session; null when off
  const stats = { frames: 0, depthCalls: 0, built: 0, dropped: 0, depthMs: [], buildMs: [], fps: 0, mode: '', depthW: 0, changed: [] };

  btn.addEventListener('click', () => (run ? stop() : start()));

  async function openStream() {
    if (test !== null) return fakeStream(test);
    return navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  }

  async function start() {
    if (run) return;
    btn.disabled = true;
    status('Starting your camera…');
    let stream;
    try { stream = await openStream(); }
    catch (e) {
      btn.disabled = false;
      status(e && e.name === 'NotAllowedError' ? 'Camera blocked. Allow camera access in the address bar, then try again.' : 'No camera found here.');
      return;
    }
    const r = run = { stream, stopped: false, depthBusy: false, buildBusy: false, pending: null, depthP: null, ema: null, prev: null, times: [], lvl: 0, slow: 0, ver: 0 };
    const video = r.video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, autoplay: true, id: 'live-pip' });
    video.srcObject = stream;
    try { await video.play(); } catch {}
    if (!video.videoWidth) await new Promise(res => video.addEventListener('loadedmetadata', res, { once: true }));
    if (r.stopped) return;

    // overlay on the 3D view
    const host = view.renderer.domElement.parentElement;
    const ui = r.ui = document.createElement('div'); ui.id = 'live-ui';
    ui.innerHTML = `<div id="live-tag"><i></i>LIVE <span id="live-fps">…</span></div><div id="live-btns"><button class="go" id="live-freeze">Freeze</button><button id="live-stop">Stop</button></div>`;
    ui.append(video);
    host.append(ui);
    ui.querySelector('#live-freeze').onclick = () => freeze();
    ui.querySelector('#live-stop').onclick = () => stop();

    r.worker = new Worker(new URL('./pipeline.worker.js' + new URL(import.meta.url).search, import.meta.url), { type: 'module' }); // ?v=VERSION
    r.worker.onmessage = e => onBuilt(r, e.data);
    r.worker.onerror = e => { // the builder failed to load or crashed: end live mode with a message, not a frozen view
      console.error('live worker', e.message || e);
      if (run === r) teardown(r).then(() => { rebuild(); status('Live mode stopped (a file failed to load). Reload the page to try again.'); });
    };
    // exports, guide and share would save the old photo while the view shows the live build
    r.locked = [...document.querySelectorAll('#slot-export button, #shareGo')];
    for (const b of r.locked) lock(b, 'live');
    r.letGo = retain(); // the depth model stays loaded while live calls it directly
    live.on = true;
    view.resetFraming(); view.setLayer(Infinity);
    btn.textContent = 'Stop live mirror'; btn.disabled = false;
    try { r.pipe = await ensure((l, t) => t && status(`Downloading the depth AI (once): ${(l / 1e6).toFixed(1)} of ${(t / 1e6).toFixed(1)} MB`)); }
    catch { await teardown(r); rebuild(); status('The depth AI could not load here, so live mode is off.'); return; }
    if (r.stopped) return;
    status('Live! Move around. Tap Freeze to turn this moment into a full build.');
    loop(r);
  }

  // one tick per new video frame (requestVideoFrameCallback, else rAF); a 150 ms timer backs it up,
  // because both stop firing when the browser stops painting the tab (seen in a background test tab)
  function loop(r) {
    const v = r.video, rvfc = !!v.requestVideoFrameCallback;
    r.cancel = () => { if (rvfc) v.cancelVideoFrameCallback(r.cb); else cancelAnimationFrame(r.cb); clearTimeout(r.timer); };
    const next = () => {
      if (r.stopped) return;
      r.cb = rvfc ? v.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
      r.timer = setTimeout(tick, 150);
    };
    const tick = () => {
      r.cancel();
      stats.frames++;
      if (r.depthBusy) stats.dropped++;
      else { r.depthBusy = true; r.depthP = frame(r).catch(e => console.error('live frame', e)).finally(() => { r.depthBusy = false; }); }
      next();
    };
    next();
  }

  // grab -> depth -> smooth -> send to the worker (or park as the newest pending job)
  async function frame(r) {
    const v = r.video, vw = v.videoWidth, vh = v.videoHeight;
    const dw = DEPTH_W[r.lvl], dh = r14(dw * vh / vw);
    const c = r.c ||= document.createElement('canvas');
    if (c.width !== dw || c.height !== dh) { c.width = dw; c.height = dh; r.ema = null; }
    const g = c.getContext('2d', { willReadFrequently: true });
    g.setTransform(-1, 0, 0, 1, dw, 0); g.drawImage(v, 0, 0, dw, dh); // mirrored, like a mirror
    const t0 = performance.now();
    const raw = await depthOf(r, c, g, dw, dh);
    const ms = performance.now() - t0;
    stats.depthCalls++; push(stats.depthMs, ms);
    // step the depth size down if frames run long (slow GPU or WASM)
    r.slow = ms > 70 ? r.slow + 1 : 0;
    if (r.slow >= 5 && r.lvl < DEPTH_W.length - 1) { r.lvl++; r.slow = 0; }
    stats.depthW = DEPTH_W[r.lvl];
    if (r.stopped) return;

    const BH = Math.round(BW * vh / vw);
    const small = r.s ||= document.createElement('canvas');
    if (small.width !== BW || small.height !== BH) { small.width = BW; small.height = BH; r.ema = null; }
    const sg = small.getContext('2d', { willReadFrequently: true });
    sg.imageSmoothingQuality = 'high'; sg.drawImage(c, 0, 0, BW, BH);
    const rgba = sg.getImageData(0, 0, BW, BH).data;
    const d = normalizeDepth(resample(raw.data, raw.w, raw.h, BW, BH));
    if (!r.ema) r.ema = d;
    else for (let i = 0; i < d.length; i++) r.ema[i] += tune.ema * (d[i] - r.ema[i]);
    const job = { rgba, w: BW, h: BH, depth: { data: r.ema.slice(), w: BW, h: BH, ver: ++r.ver } };
    if (r.buildBusy) { if (r.pending) stats.dropped++; r.pending = job; } else send(r, job);
  }

  // Depth: call the model directly at a small multiple-of-14 size (~14 ms on WebGPU at 252 wide),
  // else fall back to depth.js estimate() on the canvas (slower; resizes to 518).
  async function depthOf(r, c, g, w, h) {
    const pipe = r.pipe;
    if (!r.Tensor && !r.direct) {
      r.direct = 'probe';
      try { // the pipeline accepts a canvas; its output gives us the Tensor class without importing the library
        const o = await pipe(c); r.Tensor = o.predicted_depth.constructor; o.predicted_depth.dispose?.();
      } catch { r.direct = 'off'; }
    }
    if (r.Tensor && pipe.model && r.direct !== 'off') {
      const px = g.getImageData(0, 0, w, h).data, n = w * h;
      const f = r.f?.length === 3 * n ? r.f : (r.f = new Float32Array(3 * n)); // reused while the size holds
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) f[k * n + i] = (px[i * 4 + k] / 255 - MEAN[k]) / STD[k];
      const input = new r.Tensor('float32', f, [1, 3, h, w]);
      try {
        const out = await pipe.model({ pixel_values: input });
        const pd = out.predicted_depth, data = Float32Array.from(pd.data);
        pd.dispose?.();
        stats.mode = 'direct';
        return { data, w: pd.dims.at(-1), h: pd.dims.at(-2) };
      } catch (e) { console.warn('live: direct depth failed, using estimate()', e); r.direct = 'off'; }
      finally { input.dispose?.(); }
    }
    stats.mode = 'estimate';
    return estimate(c);
  }

  function send(r, job) {
    r.buildBusy = true; r.sent = performance.now();
    const ctl = name => document.getElementById(name);
    const pal = ctl('pal')?.value || 'cheap', d = +(ctl('d')?.value ?? 20), cut = +(ctl('c')?.value ?? 0) / 100;
    r.worker.postMessage({
      id: job.depth.ver, ...job,
      opts: {
        palette: pal, dither: 0, // dithering shimmers frame to frame
        maxDepth: Math.max(2, Math.min(16, Math.round(d / 2))), // shallow: half the depth slider, at most 16
        cut: cut || LIVE_CUT,                                     // drop the far background unless the slider says otherwise
        solid: !!ctl('solid')?.checked,
        target: ctl('mcver')?.value, // w5b-infra: the visitor's game (gamever.js)
      },
    }, [job.rgba.buffer]);
  }

  function onBuilt(r, res) {
    r.buildBusy = false;
    if (r.stopped) return;
    if (res.error) console.error(res.error);
    else if (res.pal !== PALETTE_SIG) { teardown(r).then(() => { rebuild(); status('Blockshot was just updated. Reload the page.'); }); return; } // another deploy's block list
    else {
      push(stats.buildMs, performance.now() - r.sent);
      if (r.prev) { // flicker measure (?livetest only): share of grid cells that changed since the last build
        let ch = 0; const a = r.prev, b = res.model.grid;
        for (let i = 0; i < a.length; i++) if ((a[i] < 0) !== (b[i] < 0)) ch++;
        push(stats.changed, ch / a.length);
      }
      if (test !== null) r.prev = res.model.grid.slice();
      view.setModel(res.model, res.mesh);
      stats.built++;
      const now = performance.now(); r.times.push(now);
      while (r.times[0] < now - 1000) r.times.shift();
      stats.fps = r.times.length;
      const t = `· ${stats.fps} fps`, el = r.fpsEl ||= r.ui.querySelector('#live-fps');
      if (el.textContent !== t) el.textContent = t;
    }
    if (r.pending) { const j = r.pending; r.pending = null; send(r, j); }
  }

  // countdown, then a full-resolution mirrored frame into the normal photo flow
  async function freeze() {
    const r = run; if (!r || r.freezing) return;
    r.freezing = true;
    const ui = r.ui, fb = ui.querySelector('#live-freeze'); fb.disabled = true;
    const big = document.createElement('div'); big.id = 'live-count'; ui.append(big);
    for (const n of [3, 2, 1]) { big.textContent = n; await new Promise(res => setTimeout(res, 700)); if (r.stopped) return; }
    big.remove();
    const v = r.video, c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    const g = c.getContext('2d'); g.setTransform(-1, 0, 0, 1, c.width, 0); g.drawImage(v, 0, 0);
    const flash = document.createElement('div'); flash.id = 'live-flash'; ui.parentElement.append(flash); // outlives the overlay
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92));
    c.width = c.height = 0;
    await teardown(r); // waits for the in-flight frame so live depth never overlaps the full-quality run
    if (!blob) { flash.remove(); status('Could not grab that frame. Try Freeze again.'); rebuild(); return; }
    requestAnimationFrame(() => { flash.style.opacity = 0; }); setTimeout(() => flash.remove(), 600);
    const cut = document.getElementById('c'); // keep the background cut the live view used
    if (cut && +cut.value === 0) { cut.value = LIVE_CUT * 100; cut.dispatchEvent(new Event('input')); }
    useImage(URL.createObjectURL(blob));
  }

  // Stop button: release everything and go back to the photo build
  async function stop() {
    if (!run) return;
    await teardown(run);
    status('Camera off. Back to your photo.'); rebuild();
  }

  async function teardown(r) {
    r.stopped = true; run = null;
    r.cancel?.();
    for (const t of r.stream.getTracks()) t.stop();
    r.stream.stopTest?.();
    r.video.pause(); r.video.srcObject = null;
    await r.depthP?.catch(() => {});
    r.worker?.terminate();
    if (r.c) r.c.width = r.c.height = 0;
    if (r.s) r.s.width = r.s.height = 0;
    r.ui?.remove();
    for (const b of r.locked || []) lock(b, 'live', false);
    r.letGo?.();
    live.on = false;
    btn.textContent = 'Live mirror: use your camera'; btn.disabled = false;
    view.resetFraming();
  }

  return { start, stop, freeze, stats, tune, gpu: () => ({ ...view.renderer.info.memory }), get running() { return !!run; } };
}

const push = (a, v) => { a.push(v); if (a.length > 300) a.shift(); };

// Test camera: a canvas stream of a moving picture (a photo if ?livetest=<url>, else drawn shapes).
async function fakeStream(src) {
  const c = document.createElement('canvas'); c.width = 640; c.height = 480;
  const g = c.getContext('2d');
  let img = null;
  if (src) { img = new Image(); img.src = src; try { await img.decode(); } catch { img = null; } }
  const t0 = performance.now();
  let stream = null;
  const draw = () => {
    const t = stream?.still ? 0 : (performance.now() - t0) / 1000; // .still: hold the picture (flicker test)
    g.fillStyle = '#7d8c99'; g.fillRect(0, 0, 640, 480);
    g.save();
    const j = () => Math.random() - 0.5; // sensor-like jitter, so a held picture still shows depth flicker
    g.translate(320 + 90 * Math.sin(t * 1.3) + j(), 250 + 25 * Math.sin(t * 2.1) + j());
    const k = 1 + 0.15 * Math.sin(t * 0.9); g.scale(k, k); g.rotate(0.12 * Math.sin(t * 1.7));
    if (img) { const s = 420 / Math.max(img.naturalWidth, img.naturalHeight); g.drawImage(img, -img.naturalWidth * s / 2, -img.naturalHeight * s / 2, img.naturalWidth * s, img.naturalHeight * s); }
    else {
      g.fillStyle = '#c33'; g.fillRect(-110, 60, 220, 200);               // shirt
      g.fillStyle = '#f1c27d'; g.beginPath(); g.arc(0, -20, 90, 0, 7); g.fill(); // head
      g.fillStyle = '#3b2412'; g.beginPath(); g.arc(0, -50, 92, Math.PI, 0); g.fill(); // hair
      g.fillStyle = '#222'; g.fillRect(-40, -30, 18, 18); g.fillRect(22, -30, 18, 18); // eyes
      g.fillStyle = '#a33'; g.fillRect(-30, 25, 60, 10);                  // mouth
    }
    g.restore();
    g.fillStyle = `rgba(255,255,255,${0.04 * Math.random()})`; g.fillRect(0, 0, 640, 480); // exposure jitter
  };
  draw();
  const timer = setInterval(draw, 33); // setInterval keeps drawing in a background tab, unlike rAF
  stream = c.captureStream(30);
  stream.stopTest = () => { clearInterval(timer); c.width = c.height = 0; };
  return stream;
}
