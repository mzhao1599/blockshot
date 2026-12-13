// Depth model (Depth Anything V2 small) running in the browser via transformers.js, inside depth.worker.js
// (w5b-infra: creating the model blocked the page for ~0.4 s on the main thread). ensure() loads it on demand;
// estimate() and estimateFast() run it. Progress goes to the callback given to ensure().
let worker = null, modelP = null, onProgress = () => {}, idle = 0, kept = 0, seq = 0;
const waiting = new Map();
const IDLE_MS = 90000; // free the model after this long unused (phones); the next photo reloads it from the browser cache

function call(msg, transfer = []) {
  const id = ++seq;
  return new Promise((ok, no) => { waiting.set(id, { ok, no }); worker.postMessage({ id, ...msg }, transfer); });
}
function spawn() {
  // ?v=VERSION in dev (MODULES.md); in a release the folder r/<VERSION>/ versions it
  worker = new Worker(new URL('./depth.worker.js' + new URL(import.meta.url).search, import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: r }) => {
    if (r.progress) return onProgress(...r.progress);
    const w = waiting.get(r.id); waiting.delete(r.id);
    if (r.error) w?.no(new Error(r.error)); else w?.ok(r);
  };
  worker.onerror = e => { // the worker failed to load: fail every call; the next ensure() starts a new one
    const err = new Error('depth worker: ' + (e.message || 'failed to load'));
    for (const w of waiting.values()) w.no(err);
    waiting.clear(); stop();
  };
}
function stop() { worker?.terminate(); worker = null; modelP = null; }

// Load the model once (WebGPU fp16, else WASM q8). progress(loadedBytes, totalBytes). A failed load is forgotten
// so the next call retries.
export function ensure(progress) {
  if (progress) onProgress = progress;
  clearTimeout(idle);
  if (!modelP) {
    spawn();
    performance.mark('blockshot:depth-load');
    modelP = call({ op: 'load', dev: navigator.gpu ? 'webgpu' : 'wasm' })
      .then(r => { performance.measure('blockshot:depth-load', { start: 'blockshot:depth-load', detail: r.device }); return r.device; });
    modelP.catch(() => stop());
  }
  return modelP;
}

// Start loading when the visitor is idle (desktop, after the first build is drawn; app.js).
export function preloadWhenIdle(progress) {
  const go = () => ensure(progress).catch(() => {});
  if ('requestIdleCallback' in self) requestIdleCallback(go, { timeout: 5000 }); else setTimeout(go, 1500);
}

const pixelsOf = (c, w = c.width, h = c.height) => {
  const g = c.getContext ? c.getContext('2d', { willReadFrequently: true }) : null;
  if (g && c.width === w && c.height === h) return g.getImageData(0, 0, w, h).data;
  const s = Object.assign(document.createElement('canvas'), { width: w, height: h }), sg = s.getContext('2d', { willReadFrequently: true });
  sg.drawImage(c, 0, 0, w, h);
  return sg.getImageData(0, 0, w, h).data;
};

// Run depth on an image URL (or a canvas). Returns { data: Float32Array (bigger = nearer), w, h }.
// If inference fails on WebGPU, the worker rebuilds on WASM and retries once.
export async function estimate(src) {
  await ensure();
  const msg = typeof src === 'string' ? { op: 'run', src } : { op: 'run', src: { data: pixelsOf(src), w: src.width, h: src.height } };
  const r = await call(msg, msg.src.data ? [msg.src.data.buffer] : []);
  later();
  return { data: r.data, w: r.w, h: r.h };
}

// Depth of a canvas at a small size, straight through the model (no resize to 518 like estimate()). For the live
// mirror: ~14 ms on WebGPU at 252 wide. width is rounded to a multiple of 14 (the model's patch); the canvas is
// redrawn at that size when it isn't already. -> { data, w, h, mode: 'direct' | 'estimate' }. If the direct call
// fails it uses estimate() from then on.
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225]; // Depth Anything V2 preprocessing
let fastOff = false;
export async function estimateFast(canvas, width = canvas.width) {
  await ensure();
  if (!fastOff) try {
    const r14 = v => Math.max(14, Math.round(v / 14) * 14), w = r14(width), h = r14(width * canvas.height / canvas.width);
    const px = pixelsOf(canvas, w, h), n = w * h, f = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) f[k * n + i] = (px[i * 4 + k] / 255 - MEAN[k]) / STD[k];
    const r = await call({ op: 'fast', f, w, h }, [f.buffer]);
    later();
    return { data: r.data, w: r.w, h: r.h, mode: 'direct' };
  } catch (e) { console.warn('depth: direct call failed, using estimate()', e); fastOff = true; }
  return { ...await estimate(canvas), mode: 'estimate' };
}

function later() { clearTimeout(idle); if (!kept) idle = setTimeout(release, IDLE_MS); }
// Keep the model loaded while a caller uses it directly (live mirror): release() waits for the
// returned let-go function, then the idle timer starts again.
export function retain() {
  kept++; clearTimeout(idle);
  let done = false;
  return () => { if (!done) { done = true; kept--; later(); } };
}

// Free the model's memory now (not while retained): the worker is ended, which frees everything it held;
// ensure() starts a new one when needed.
export async function release() {
  clearTimeout(idle);
  if (kept) return;
  for (const w of waiting.values()) w.no(new Error('depth model released'));
  waiting.clear(); stop();
}
