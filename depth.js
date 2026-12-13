// Depth model (Depth Anything V2 small) running in the browser via transformers.js.
// ensure() loads it on demand; estimate() runs it. Progress goes to the callback given to ensure().
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const ID = 'onnx-community/depth-anything-v2-small';

let modelP = null, device = null, onProgress = () => {}, idle = 0, kept = 0;
const IDLE_MS = 90000; // free the model after this long unused (phones); the next photo reloads it from the browser cache
// start loading on `dev`; a failed load is forgotten so the next call retries
const start = dev => { modelP = load(dev); modelP.catch(() => { modelP = null; }); return modelP; };

async function load(dev) {
  performance.mark('blockshot:depth-import');
  const { pipeline, env } = await import(LIB);
  performance.measure('blockshot:depth-import', 'blockshot:depth-import'); // w5b-infra: preload stall hunt
  env.allowLocalModels = false;
  const seen = {};
  const progress_callback = e => {
    if (e.status === 'progress' && e.total) {
      seen[e.file] = [e.loaded, e.total];
      const v = Object.values(seen);
      onProgress(v.reduce((a, x) => a + x[0], 0), v.reduce((a, x) => a + x[1], 0));
    }
  };
  performance.mark('blockshot:depth-pipeline');
  if (dev === 'webgpu') {
    try { const p = await pipeline('depth-estimation', ID, { device: 'webgpu', dtype: 'fp16', progress_callback }); device = 'webgpu'; performance.measure('blockshot:depth-pipeline', 'blockshot:depth-pipeline'); return p; }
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

// w5b-infra: depth of a canvas at a small size, straight through the model (no resize to 518 like estimate()).
// For the live mirror: ~14 ms on WebGPU at 252 wide. width is rounded to a multiple of 14 (the model's patch);
// the canvas is drawn at that size when it isn't already. -> { data, w, h, mode: 'direct' | 'estimate' }.
// If the direct call fails it uses estimate() from then on (which itself retries on WASM after a WebGPU failure).
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225]; // Depth Anything V2 preprocessing
const fast = { Tensor: null, off: false, c: null, f: null };
export async function estimateFast(canvas, width = canvas.width) {
  const pipe = await ensure();
  if (!fast.off) try {
    fast.Tensor ??= (await import(LIB)).Tensor;
    const r14 = v => Math.max(14, Math.round(v / 14) * 14), w = r14(width), h = r14(width * canvas.height / canvas.width);
    let src = canvas;
    if (canvas.width !== w || canvas.height !== h) {
      src = fast.c ||= document.createElement('canvas');
      if (src.width !== w || src.height !== h) { src.width = w; src.height = h; }
      src.getContext('2d', { willReadFrequently: true }).drawImage(canvas, 0, 0, w, h);
    }
    const px = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data, n = w * h;
    const f = fast.f?.length === 3 * n ? fast.f : (fast.f = new Float32Array(3 * n)); // reused while the size holds
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) f[k * n + i] = (px[i * 4 + k] / 255 - MEAN[k]) / STD[k];
    const input = new fast.Tensor('float32', f, [1, 3, h, w]);
    try {
      const pd = (await pipe.model({ pixel_values: input })).predicted_depth, data = Float32Array.from(pd.data);
      pd.dispose?.();
      later();
      return { data, w: pd.dims.at(-1), h: pd.dims.at(-2), mode: 'direct' };
    } finally { input.dispose?.(); }
  } catch (e) { console.warn('depth: direct call failed, using estimate()', e); fast.off = true; }
  return { ...await estimate(canvas), mode: 'estimate' };
}
