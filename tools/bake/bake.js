// Step 2 of the gallery bake: run the app's depth model (depth.js, unchanged) on each gallery photo,
// keep it at the model's output size (8-bit already, so lossless), and POST it to serve.py, which writes the PNG.
// Then checks fidelity: the block grid built from the saved PNG vs from the live model output.
import * as depthModel from '../../depth.js';
import { ITEMS, loadImage } from '../../gallery.js';
import { matchBlocks, voxelize, normalizeDepth, resample } from '../../core.js';

const log = s => { document.getElementById('log').textContent += s + '\n'; };
const only = new URLSearchParams(location.search).get('only')?.split(',');

function pixels(img, W, H) { // same two-step downscale as app.js
  const big = document.createElement('canvas'); big.width = W * 4; big.height = H * 4;
  const bg = big.getContext('2d'); bg.imageSmoothingQuality = 'high'; bg.drawImage(img, 0, 0, big.width, big.height);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(big, 0, 0, W, H);
  return g.getImageData(0, 0, W, H).data;
}
function grid(img, depth, s) { // same steps as pipeline.worker.js, cheap palette
  let W = s.w, H = Math.round(W * img.naturalHeight / img.naturalWidth);
  if (H > 160) { W = Math.max(8, Math.round(W * 160 / H)); H = 160; }
  const rgba = pixels(img, W, H), alpha = new Uint8Array(W * H).fill(255), keep = new Uint8Array(W * H);
  const nd = normalizeDepth(resample(depth.data, depth.w, depth.h, W, H));
  for (let p = 0; p < W * H; p++) keep[p] = nd[p] >= s.c / 100 ? 1 : 0;
  const blocks = matchBlocks(rgba, keep, W, H, 'cheap', s.t / 100);
  return voxelize({ blocks, depth: nd, alpha, w: W, h: H, maxDepth: s.d, cutoff: s.c / 100, solid: s.solid }).grid;
}
async function decodePng(url) {
  const bmp = await createImageBitmap(await (await fetch(url, { cache: 'no-store' })).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, bmp.width, bmp.height).data, data = new Float32Array(bmp.width * bmp.height);
  for (let p = 0; p < data.length; p++) data[p] = px[p * 4];
  return { data, w: bmp.width, h: bmp.height };
}

const results = [];
window.bake = (async () => {
  log('loading model…');
  await depthModel.ensure((l, t) => {});
  for (const it of ITEMS) {
    if (only && !only.includes(it.id)) continue;
    const url = `../../gallery/${it.id}.webp`;
    const img = await loadImage(url);
    log(`${it.id}: running the model…`);
    const t0 = performance.now();
    const d = await depthModel.estimate(url);
    const ms = performance.now() - t0;
    let integer = true, lo = Infinity, hi = -Infinity;
    for (const v of d.data) { if (v !== Math.round(v)) integer = false; if (v < lo) lo = v; if (v > hi) hi = v; }
    const { w, h } = d, bytes = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) bytes[p] = Math.max(0, Math.min(255, Math.round(d.data[p])));
    const r = await fetch(`/bake/depth?id=${it.id}&w=${w}&h=${h}`, { method: 'POST', body: bytes });
    if (!r.ok) throw new Error(`save ${it.id}: ${r.status}`);
    const png = await decodePng(`../../gallery/${it.id}-depth.png`);
    let same = png.w === w && png.h === h;
    for (let p = 0; same && p < w * h; p++) if (png.data[p] !== bytes[p]) same = false;
    const a = grid(img, d, it.settings), b = grid(img, png, it.settings);
    let diff = 0, solid = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i] >= 0 || b[i] >= 0) { solid++; if (a[i] !== b[i]) diff++; } }
    const res = { id: it.id, model: `${d.w}x${d.h}`, ms: Math.round(ms), integer, lo, hi, png: `${w}x${h}`, bytes: +(await r.text()), roundTrip: same, gridDiffPct: +(100 * diff / solid).toFixed(2), gridLenSame: a.length === b.length };
    results.push(res); log(JSON.stringify(res));
  }
  log('done');
  return { port: location.port, results };
})();
window.bake.catch(e => log('FAILED ' + (e.stack || e)));
