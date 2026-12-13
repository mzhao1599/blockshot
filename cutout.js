// Subject cutout in the browser: SlimSAM (Xenova/slimsam-77-uniform, Apache-2.0) via transformers.js.
// The prompt is automatic (centre point or a point in the near-depth blob; best mask wins on SAM's own score,
// depth contrast and how little it touches the frame) or a click on the photo.
// The image embedding is kept per photo so a click only runs the small decoder.
// The model is freed after a minute idle (phones); a later tap reloads it (from the browser cache) and reuses the embedding.
import { resample, components2d } from './core.js';

const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const ID = 'Xenova/slimsam-77-uniform';
const IDLE_MS = 60000;

let lib = null, modelP = null, procP = null, device = null, onProgress = () => {}, idle = 0;
let cur = null; // { url, emb, ow, oh, rw, rh } for the photo last embedded

async function load(dev) {
  lib = lib || await import(LIB);
  const seen = {};
  const progress_callback = e => {
    if (e.status === 'progress' && e.total) {
      seen[e.file] = [e.loaded, e.total];
      const v = Object.values(seen);
      onProgress(v.reduce((a, x) => a + x[0], 0), v.reduce((a, x) => a + x[1], 0));
    }
  };
  procP = procP || lib.AutoProcessor.from_pretrained(ID);
  if (dev === 'webgpu') {
    try { const m = await lib.SamModel.from_pretrained(ID, { device: 'webgpu', dtype: 'fp16', progress_callback }); device = 'webgpu'; return m; }
    catch (e) { console.warn('Cutout: WebGPU failed, using WASM', e); }
  }
  const m = await lib.SamModel.from_pretrained(ID, { device: 'wasm', dtype: 'q8', progress_callback });
  device = 'wasm';
  return m;
}
const start = dev => { modelP = load(dev); modelP.catch(() => { modelP = null; }); return modelP; };

// Load the model once. progress(loadedBytes, totalBytes).
export function ensure(progress) {
  if (progress) onProgress = progress;
  clearTimeout(idle);
  return modelP || start(navigator.gpu ? 'webgpu' : 'wasm');
}
function later() {
  clearTimeout(idle);
  idle = setTimeout(release, IDLE_MS);
}
// Free the model's memory now (the photo's embedding stays, so a later tap skips the encoder run).
export async function release() {
  clearTimeout(idle);
  const p = modelP;
  modelP = null;
  if (p) try { await (await p).dispose(); } catch { /* already gone */ }
}

async function embed(url) {
  if (cur && cur.url === url) return cur;
  const model = await ensure();
  const proc = await procP;
  const image = await lib.RawImage.read(url);
  const inputs = await proc(image);
  let emb;
  try { emb = await model.get_image_embeddings(inputs); }
  catch (e) {
    if (device !== 'webgpu') throw e;
    console.warn('Cutout: WebGPU inference failed, retrying on WASM', e);
    emb = await (await start('wasm')).get_image_embeddings(inputs);
  }
  const [oh, ow] = inputs.original_sizes[0], [rh, rw] = inputs.reshaped_input_sizes[0];
  cur = { url, emb, ow, oh, rw, rh };
  return cur;
}

// Run the decoder for one prompt. pts: [[nx, ny, label]] in 0..1 of the photo (label 1 = subject,
// 0 = not subject). Returns 3 candidate masks. (This ONNX export has no box input.)
async function decode(e, pts) {
  const model = await ensure();
  const { emb, rw, rh } = e, T = lib.Tensor; // the caller's own embedding: a newer photo may have replaced `cur` meanwhile
  const inp = { ...emb };
  if (pts.length) {
    inp.input_points = new T('float32', Float32Array.from(pts.flatMap(([x, y]) => [x * rw, y * rh])), [1, 1, pts.length, 2]);
    inp.input_labels = new T('int64', BigInt64Array.from(pts.map(p => BigInt(p[2]))), [1, 1, pts.length]);
  }
  const out = await model(inp);
  // low-res logits cover the 1024 padded square at 256; keep the part that is photo
  const L = out.pred_masks.data, S = out.pred_masks.dims.at(-1), sc = S / Math.max(rw, rh);
  const mw = Math.max(1, Math.round(rw * sc)), mh = Math.max(1, Math.round(rh * sc));
  const iou = out.iou_scores.data, res = [];
  for (let k = 0; k < 3; k++) {
    const logit = new Float32Array(mw * mh);
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) logit[y * mw + x] = L[k * S * S + y * S + x];
    res.push({ logit, mw, mh, iou: iou[k] });
  }
  return res;
}

// Mask stats used to rank candidates: coverage, depth contrast (inside nearer than outside),
// and how much of each frame side it touches (a subject rarely fills the left, right and top edges).
function judge(c, depth) {
  const { logit, mw, mh } = c;
  let n = 0, din = 0, dout = 0;
  for (let p = 0; p < mw * mh; p++) {
    const on = logit[p] > 0;
    n += on;
    if (depth) { if (on) din += depth[p]; else dout += depth[p]; }
  }
  const cov = n / (mw * mh);
  const side = (len, at) => { let s = 0; for (let i = 0; i < len; i++) s += logit[at(i)] > 0; return s / len; };
  const touch = side(mh, i => i * mw) + side(mh, i => i * mw + mw - 1) + side(mw, i => i) + 0.35 * side(mw, i => (mh - 1) * mw + i);
  const contrast = depth && n && n < mw * mh ? din / n - dout / (mw * mh - n) : 0;
  // ground (road, plaza, water) gets steadily nearer toward the bottom of the photo: depth tracks y
  let ground = 0;
  if (depth && n > 8) {
    let sy = 0, sd = 0, syy = 0, sdd = 0, syd = 0;
    for (let p = 0; p < mw * mh; p++) if (logit[p] > 0) { const y = (p / mw) | 0, d = depth[p]; sy += y; sd += d; syy += y * y; sdd += d * d; syd += y * d; }
    const vy = syy / n - (sy / n) ** 2, vd = sdd / n - (sd / n) ** 2;
    ground = vy > 0 && vd > 0 ? (syd / n - sy / n * sd / n) / Math.sqrt(vy * vd) : 0;
  }
  const centre = logit[(mh >> 1) * mw + (mw >> 1)] > 0;
  c.cov = cov; c.contrast = contrast; c.touch = touch; c.ground = ground;
  c.score = c.iou + 1.2 * contrast - 0.6 * touch - 2 * Math.max(0, ground - 0.5) + (centre ? 0.15 : 0);
  return c;
}

// Depth (bigger = nearer) on the mask grid, scaled 0..1.
function depthGrid(d, mw, mh) {
  if (!d) return null;
  const g = resample(d.data, d.w, d.h, mw, mh);
  let lo = Infinity, hi = -Infinity;
  for (const v of g) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (let i = 0; i < g.length; i++) g[i] = (g[i] - lo) / (hi - lo || 1);
  return g;
}

// The near blob: pixels nearer than the depth midpoint; the part closest to the centre and biggest.
// Returns a point inside it (0..1), or null.
function nearBlob(g, mw, mh) {
  const { label, sizes } = components2d(g.map(v => v > 0.55 ? 1 : 0), mw, mh);
  const sx = new Float64Array(sizes.length), sy = new Float64Array(sizes.length);
  for (let p = 0; p < mw * mh; p++) if (label[p] >= 0) { sx[label[p]] += p % mw; sy[label[p]] += (p / mw) | 0; }
  let best = -1, bs = -1;
  sizes.forEach((n, i) => { const s = n * (1 - Math.hypot(sx[i] / n / mw - 0.5, sy[i] / n / mh - 0.5)); if (s > bs) { bs = s; best = i; } });
  if (best < 0 || sizes[best] < mw * mh * 0.02) return null;
  // the blob pixel nearest its centroid (inside the blob even for C shapes)
  const cx = sx[best] / sizes[best], cy = sy[best] / sizes[best];
  let pp = -1, pd = Infinity;
  for (let p = 0; p < mw * mh; p++) if (label[p] === best) { const d = (p % mw - cx) ** 2 + (((p / mw) | 0) - cy) ** 2; if (d < pd) { pd = d; pp = p; } }
  return [(pp % mw + 0.5) / mw, (((pp / mw) | 0) + 0.5) / mh];
}

const CORNERS = [[0.02, 0.02, 0], [0.98, 0.02, 0], [0.02, 0.98, 0], [0.98, 0.98, 0]];

// Find the main subject automatically. depth: { data, w, h } from depth.js or null.
// Returns { mask, found, cov, score, all } where mask is from toMask() and found says whether
// it looks like a real subject (5–85% of the frame, a decent score, nearer than its surroundings).
export async function auto(url, depth) {
  const e = await embed(url);
  let g = null, cands = (await decode(e, [[0.5, 0.5, 1], ...CORNERS])).map(c => ({ ...c, from: 'centre' }));
  if (depth) {
    const { mw, mh } = cands[0];
    g = depthGrid(depth, mw, mh);
    const blob = nearBlob(g, mw, mh);
    if (blob) {
      cands.push(...(await decode(e, [[...blob, 1], ...CORNERS])).map(c => ({ ...c, from: 'near' })));
      cands.push(...(await decode(e, [[...blob, 1]])).map(c => ({ ...c, from: 'near1' }))); // same point, no corner negatives
    }
  }
  cands = cands.map(c => judge(c, g)).filter(c => c.cov >= 0.05 && c.cov <= 0.85).sort((a, b) => b.score - a.score);
  later();
  const best = cands[0];
  const all = cands.map(c => ({ from: c.from, iou: +c.iou.toFixed(3), cov: +c.cov.toFixed(3), contrast: +c.contrast.toFixed(3), touch: +c.touch.toFixed(2), ground: +c.ground.toFixed(2), score: +c.score.toFixed(3) }));
  if (!best) return { found: false, all };
  // a real subject also stands out in depth; flat scenes (mosaic, street, plaza) keep the whole scene
  return { found: best.score > 0.55 && best.contrast >= 0.1, cov: best.cov, score: best.score, mask: toMask(best), all };
}
// Pick the subject at a click (nx, ny in 0..1 of the photo).
export async function pick(url, nx, ny, depth) {
  const raw = await decode(await embed(url), [[nx, ny, 1]]), g = depth ? depthGrid(depth, raw[0].mw, raw[0].mh) : null;
  const cands = raw.map(c => judge(c, g));
  later();
  const ok = cands.filter(c => c.cov >= 0.01);
  const best = (ok.length ? ok : cands).sort((a, b) => (b.iou + 0.5 * b.contrast) - (a.iou + 0.5 * a.contrast))[0];
  return { mask: toMask(best) };
}

// Soft alpha mask on a canvas (sigmoid of the logits) + its bounding box in 0..1 of the photo.
function toMask({ logit, mw, mh }) {
  const c = new OffscreenCanvas(mw, mh), img = new ImageData(mw, mh);
  let x0 = mw, y0 = mh, x1 = -1, y1 = -1;
  for (let p = 0; p < mw * mh; p++) {
    const a = 255 / (1 + Math.exp(-logit[p] * 2));
    img.data[p * 4 + 3] = a;
    if (logit[p] > 0) { const x = p % mw, y = (p / mw) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  c.getContext('2d').putImageData(img, 0, 0);
  return { canvas: c, box: x1 < 0 ? [0, 0, 1, 1] : [x0 / mw, y0 / mh, (x1 + 1) / mw, (y1 + 1) / mh] };
}

// The photo cropped to the mask's box (plus a small margin) with the mask as alpha, so downscaling
// averages only subject pixels (no background halo at the edges). Also returns the crop in 0..1.
// A photo with its own transparency keeps it: the two alphas multiply.
export function cutImage(img, mask, maxSide = 1024) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const [bx0, by0, bx1, by1] = mask.box, m = 0.03 * Math.max(bx1 - bx0, by1 - by0);
  const box = [Math.max(0, bx0 - m), Math.max(0, by0 - m), Math.min(1, bx1 + m), Math.min(1, by1 + m)];
  const sx = box[0] * iw, sy = box[1] * ih, sw = (box[2] - box[0]) * iw, sh = (box[3] - box[1]) * ih;
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  g.globalCompositeOperation = 'destination-in';
  const mc = mask.canvas;
  g.drawImage(mc, box[0] * mc.width, box[1] * mc.height, (box[2] - box[0]) * mc.width, (box[3] - box[1]) * mc.height, 0, 0, c.width, c.height);
  return { canvas: c, box };
}

// Depth cropped to the same box, as a new depth object (ver must change with the crop).
export function cropDepth(d, box, ver) {
  const x0 = Math.floor(box[0] * d.w), y0 = Math.floor(box[1] * d.h);
  const w = Math.max(1, Math.ceil(box[2] * d.w) - x0), h = Math.max(1, Math.ceil(box[3] * d.h) - y0);
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) data.set(d.data.subarray((y0 + y) * d.w + x0, (y0 + y) * d.w + x0 + w), y * w);
  return { data, w, h, ver };
}
