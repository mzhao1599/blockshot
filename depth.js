// Depth model (Depth Anything V2 small) running in the browser via transformers.js.
// ensure() loads it on demand; estimate() runs it. Progress goes to the callback given to ensure().
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const ID = 'onnx-community/depth-anything-v2-small';

let modelP = null, device = null, onProgress = () => {}, idle = 0, kept = 0;
const IDLE_MS = 90000; // free the model after this long unused (phones); the next photo reloads it from the browser cache
// start loading on `dev`; a failed load is forgotten so the next call retries
const start = dev => { modelP = load(dev); modelP.catch(() => { modelP = null; }); return modelP; };

async function load(dev) {
  const { pipeline, env } = await import(LIB);
  env.allowLocalModels = false;
  const seen = {};
  const progress_callback = e => {
    if (e.status === 'progress' && e.total) {
      seen[e.file] = [e.loaded, e.total];
      const v = Object.values(seen);
      onProgress(v.reduce((a, x) => a + x[0], 0), v.reduce((a, x) => a + x[1], 0));
    }
  };
  if (dev === 'webgpu') {
    try { const p = await pipeline('depth-estimation', ID, { device: 'webgpu', dtype: 'fp16', progress_callback }); device = 'webgpu'; return p; }
    catch (e) { console.warn('WebGPU failed, using WASM', e); }
  }
  const p = await pipeline('depth-estimation', ID, { device: 'wasm', dtype: 'q8', progress_callback });
  device = 'wasm';
  return p;
}

// Load the model once (WebGPU fp16, else WASM q8). progress(loadedBytes, totalBytes).
export function ensure(progress) {
  if (progress) onProgress = progress;
  clearTimeout(idle);
  return modelP || start(navigator.gpu ? 'webgpu' : 'wasm');
}

// Start loading when the visitor is idle (for a lazy-load policy; not used at boot today).
export function preloadWhenIdle(progress) {
  const go = () => ensure(progress).catch(() => {});
  if ('requestIdleCallback' in self) requestIdleCallback(go, { timeout: 5000 }); else setTimeout(go, 1500);
}

// Run depth on an image URL. Returns { data: Float32Array (bigger = nearer), w, h }.
// If inference fails on WebGPU, rebuilds the pipeline on WASM and retries once.
export async function estimate(src) {
  let model = await ensure();
  let out;
  try { out = await model(src); }
  catch (e) {
    if (device !== 'webgpu') throw e;
    console.warn('WebGPU inference failed, retrying on WASM', e);
    model = await start('wasm');
    out = await model(src);
  }
  later();
  const d = out.depth;
  return { data: Float32Array.from(d.data), w: d.width, h: d.height };
}

function later() { clearTimeout(idle); if (!kept) idle = setTimeout(release, IDLE_MS); }
// Keep the model loaded while a caller uses it directly (live mirror): release() waits for the
// returned let-go function, then the idle timer starts again.
export function retain() {
  kept++; clearTimeout(idle);
  let done = false;
  return () => { if (!done) { done = true; kept--; later(); } };
}

// Free the model's memory now (not while retained); ensure() loads it again when needed.
export async function release() {
  clearTimeout(idle);
  if (kept) return;
  const p = modelP;
  modelP = null;
  if (p) try { await (await p).dispose(); } catch { /* already gone */ }
}
