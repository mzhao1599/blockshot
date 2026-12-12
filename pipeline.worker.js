// Module worker: pixels -> blocks -> voxel model -> mesh, off the main thread.
// Message shapes are documented in MODULES.md.
import { BLOCKS, matchBlocks, voxelize, normalizeDepth, resample } from './core.js';
import { meshModel, shadeTable } from './mesh.js';

const table = shadeTable(BLOCKS);
let cache = { key: '', v: null }; // normalized depth at the last W x H
let latest = null, scheduled = false;

self.onmessage = e => {
  // keep only the newest request; yield one task so a newer one can replace it
  latest = e.data;
  if (!scheduled) { scheduled = true; setTimeout(run, 0); }
};

function depthAt(d, W, H) {
  if (!d) return null;
  const key = d.ver + ':' + W + 'x' + H;
  if (cache.key !== key) cache = { key, v: normalizeDepth(resample(d.data, d.w, d.h, W, H)) };
  return cache.v;
}

function run() {
  scheduled = false;
  const { id, rgba, w: W, h: H, depth: dsrc, opts } = latest;
  let { alpha } = latest;
  latest = null;
  try {
    const t0 = performance.now();
    if (!alpha) { alpha = new Uint8Array(W * H); for (let p = 0; p < W * H; p++) alpha[p] = rgba[p * 4 + 3]; }
    const keep = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) keep[p] = alpha[p] >= 128 ? 1 : 0;
    const nd = depthAt(dsrc, W, H);
    const depth = nd || new Float32Array(W * H).fill(1);
    const cut = nd ? opts.cut : 0;
    for (let p = 0; p < W * H; p++) if (depth[p] < cut) keep[p] = 0;
    const blocks = matchBlocks(rgba, keep, W, H, opts.palette, opts.dither);
    const model = voxelize({ blocks, depth, alpha, w: W, h: H, maxDepth: nd ? opts.maxDepth : 0, cutoff: cut, solid: opts.solid });
    const t1 = performance.now();
    const mesh = meshModel(model, table);
    const t2 = performance.now();
    const ms = { model: t1 - t0, mesh: t2 - t1 };
    self.postMessage({ id, model, mesh, ms },
      [model.grid.buffer, mesh.pos.buffer, mesh.col.buffer, mesh.uv.buffer, mesh.idx.buffer, mesh.layerEnd.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.stack || err) });
  }
}
