// Depth model (Depth Anything V2 small, Apache-2.0) in its own module worker, so creating the model (a ~0.4 s
// synchronous step inside onnxruntime, measured on WebGPU) never stalls the page. depth.js is the only client.
// Messages in: { id, op: 'load', dev } | { id, op: 'run', src: url | { data, w, h } (RGBA) }
//              | { id, op: 'fast', px: RGBA w*h*4, w, h } (sides multiples of 14)
// Messages out: { id, ok, ... } | { id, error } | { progress: [loaded, total] }
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const ID = 'onnx-community/depth-anything-v2-small';
let T = null, pipe = null, device = null, fastBuf = new Float32Array(0);
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225]; // Depth Anything V2 preprocessing

async function load(dev) {
  T ||= await import(LIB);
  T.env.allowLocalModels = false;
  const seen = {};
  const progress_callback = e => {
    if (e.status !== 'progress' || !e.total) return;
    seen[e.file] = [e.loaded, e.total];
    const v = Object.values(seen);
    postMessage({ progress: [v.reduce((a, x) => a + x[0], 0), v.reduce((a, x) => a + x[1], 0)] });
  };
  if (dev === 'webgpu' && self.navigator?.gpu) {
    try { pipe = await T.pipeline('depth-estimation', ID, { device: 'webgpu', dtype: 'fp16', progress_callback }); return (device = 'webgpu'); }
    catch (e) { console.warn('WebGPU failed, using WASM', e); }
  }
  pipe = await T.pipeline('depth-estimation', ID, { device: 'wasm', dtype: 'q8', progress_callback });
  return (device = 'wasm');
}

const depthOut = pd => { const data = Float32Array.from(pd.data); pd.dispose?.(); return { data, w: pd.dims.at(-1), h: pd.dims.at(-2) }; };
async function run(src) {
  const img = typeof src === 'string' ? src : new T.RawImage(src.data, src.w, src.h, 4);
  try { return depthOut((await pipe(img)).predicted_depth); }
  catch (e) { // WebGPU inference can fail on some drivers: rebuild on WASM and retry once
    if (device !== 'webgpu') throw e;
    console.warn('WebGPU inference failed, retrying on WASM', e);
    await load('wasm');
    return depthOut((await pipe(img)).predicted_depth);
  }
}

self.onmessage = async ({ data: m }) => {
  try {
    let r;
    if (m.op === 'load') r = { device: await load(m.dev) };
    else if (m.op === 'run') r = await run(m.src);
    else if (m.op === 'fast') { // straight into the model: Depth Anything V2 normalization, planar RGB
      const n = m.w * m.h, f = fastBuf.length === 3 * n ? fastBuf : (fastBuf = new Float32Array(3 * n));
      for (let k = 0; k < 3; k++) { const a = 1 / (255 * STD[k]), b = MEAN[k] / STD[k]; for (let i = 0; i < n; i++) f[k * n + i] = m.px[i * 4 + k] * a - b; }
      const input = new T.Tensor('float32', f, [1, 3, m.h, m.w]);
      try { r = depthOut((await pipe.model({ pixel_values: input })).predicted_depth); } finally { input.dispose?.(); }
    }
    postMessage({ id: m.id, ok: true, ...r }, r?.data ? [r.data.buffer] : []);
  } catch (e) { postMessage({ id: m.id, error: String(e?.message || e) }); }
};
