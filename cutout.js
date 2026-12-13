// Subject cutout in the browser: SlimSAM (Xenova/slimsam-77-uniform, Apache-2.0) via transformers.js.
// The prompt is automatic (centre point, near-depth blob, its box; best mask wins on SAM's own score,
// depth contrast and how little it touches the frame) or a click on the photo.
// The image embedding is kept per photo so a click only runs the small decoder.
// The model is freed after a minute idle (phones); a later click reloads it from the browser cache.
import { resample } from './core.js';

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
// Free the model's memory now (embeddings stay, so a later click only reloads the decoder weights).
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
// 0 = not subject); box: [nx0, ny0, nx1, ny1] or null. Returns 3 candidate masks.
async function decode(pts, box) {
  const model = await ensure();
  const { emb, rw, rh } = cur, T = lib.Tensor;
  const inp = { ...emb };
  if (pts.length) {
    inp.input_points = new T('float32', Float32Array.from(pts.flatMap(([x, y]) => [x * rw, y * rh])), [1, 1, pts.length, 2]);
    inp.input_labels = new T('int64', BigInt64Array.from(pts.map(p => BigInt(p[2]))), [1, 1, pts.length]);
  }
  if (box) inp.input_boxes = new T('float32', Float32Array.from([box[0] * rw, box[1] * rh, box[2] * rw, box[3] * rh]), [1, 1, 4]);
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
function nearBlob(g, mw, mh) {
  const on = new Uint8Array(mw * mh), lab = new Int32Array(mw * mh).fill(-1), blobs = [];
  for (let p = 0; p < mw * mh; p++) on[p] = g[p] > 0.55;
  for (let p0 = 0; p0 < mw * mh; p0++) {
    if (!on[p0] || lab[p0] >= 0) continue;
    const st = [p0], b = { n: 0, sx: 0, sy: 0, x0: mw, y0: mh, x1: 0, y1: 0, px: [] };
    lab[p0] = blobs.length;
    while (st.length) {
      const p = st.pop(), x = p % mw, y = (p / mw) | 0;
      b.n++; b.sx += x; b.sy += y; b.px.push(p);
      b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y);
      for (const q of [x > 0 ? p - 1 : -1, x < mw - 1 ? p + 1 : -1, p - mw, p + mw]) if (q >= 0 && q < mw * mh && on[q] && lab[q] < 0) { lab[q] = blobs.length; st.push(q); }
    }
    blobs.push(b);
  }
  let best = null, bs = -1;
  for (const b of blobs) {
    const cx = b.sx / b.n / mw - 0.5, cy = b.sy / b.n / mh - 0.5;
    const s = b.n * (1 - Math.hypot(cx, cy));
    if (s > bs) { bs = s; best = b; }
  }
  if (!best || best.n < mw * mh * 0.02) return null;
  // positive point: the blob pixel nearest its centroid (inside the blob even for C shapes)
  const cx = best.sx / best.n, cy = best.sy / best.n;
  let pp = best.px[0], pd = Infinity;
  for (const p of best.px) { const d = (p % mw - cx) ** 2 + (((p / mw) | 0) - cy) ** 2; if (d < pd) { pd = d; pp = p; } }
  return { pt: [(pp % mw + 0.5) / mw, (((pp / mw) | 0) + 0.5) / mh], box: [best.x0 / mw, best.y0 / mh, (best.x1 + 1) / mw, (best.y1 + 1) / mh] };
}

const CORNERS = [[0.02, 0.02, 0], [0.98, 0.02, 0], [0.02, 0.98, 0], [0.98, 0.98, 0]];

// Find the main subject automatically. depth: { data, w, h } from depth.js or null.
// Returns { mask, found, cov, score, all } where mask is from toMask() and found says whether
// it looks like a real subject (5–85% of the frame and a decent score).
export async function auto(url, depth) {
  await embed(url);
  let g = null, cands = (await decode([[0.5, 0.5, 1], ...CORNERS], null)).map(c => ({ ...c, from: 'centre' }));
  if (depth) {
    const { mw, mh } = cands[0];
    g = depthGrid(depth, mw, mh);
    const blob = nearBlob(g, mw, mh);
    if (blob) {
      cands.push(...(await decode([[...blob.pt, 1], ...CORNERS], null)).map(c => ({ ...c, from: 'near' })));
      cands.push(...(await decode([[...blob.pt, 1]], blob.box)).map(c => ({ ...c, from: 'box' }))); // the model needs a point with a box
    }
  }
  cands = cands.map(c => judge(c, g)).filter(c => c.cov >= 0.05 && c.cov <= 0.85).sort((a, b) => b.score - a.score);
  later();
  const best = cands[0];
  const all = cands.map(c => ({ from: c.from, iou: +c.iou.toFixed(3), cov: +c.cov.toFixed(3), contrast: +c.contrast.toFixed(3), touch: +c.touch.toFixed(2), ground: +c.ground.toFixed(2), score: +c.score.toFixed(3) }));
  if (!best) return { found: false, all };
  return { found: best.score > 0.55, cov: best.cov, score: best.score, mask: toMask(best), all };
}
// Pick the subject at a click (nx, ny in 0..1 of the photo).
export async function pick(url, nx, ny, depth) {
  await embed(url);
  const cands = (await decode([[nx, ny, 1]], null)).map(c => judge(c, depth ? depthGrid(depth, c.mw, c.mh) : null));
  later();
  const ok = cands.filter(c => c.cov >= 0.01);
  const best = (ok.length ? ok : cands).sort((a, b) => (b.iou + 0.5 * b.contrast) - (a.iou + 0.5 * a.contrast))[0];
  return { found: true, cov: best.cov, mask: toMask(best) };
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
