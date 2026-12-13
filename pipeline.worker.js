// Module worker: pixels -> blocks -> voxel model -> mesh, off the main thread.
// Message shapes are documented in MODULES.md.
// Imports carry this worker's own ?v=VERSION (a worker has no import map; MODULES.md), so it never mixes deploys.
// The handler is set before the await, so a message that arrives while they load waits instead of being lost.
const v = new URL(import.meta.url).search, libs = Promise.all([import('./core.js' + v), import('./mesh.js' + v), import('./modes.js' + v), import('./shapes.js' + v)]);
self.onmessage = e => libs.then(() => run(e.data), err => self.postMessage({ id: e.data.id, error: 'worker load: ' + err.message }));
const [{ BLOCKS, PALETTE_SIG, paletteFor, autoLevels, matchBlocks, voxelize, voxelizeStatue, inflate, cleanMask, smoothDepth, removeIslands, normalizeDepth, resample }, { meshModel, shadeTable }, { buildMode, isFlat }, { shapeModel }] = await libs; // w10-modes: buildMode; w9-halfblocks: shapeModel

const table = shadeTable(BLOCKS);
// Per photo + size + mask: cleaned mask, smoothed depth, statue body shape. Sliders reuse it.
let cache = { key: '', v: null };

// app.js keeps one job in flight and sends only the newest settings, so jobs never queue here.

function prep(rgba, W, H, d, alpha, opts) {
  // no depth yet: never reuse (two same-size photos would share a mask)
  const key = d ? d.ver + ':' + W + 'x' + H + ':' + (opts.subject || 0) + ':' + (alpha ? 'a' : '') : '';
  if (key && cache.key === key) return cache.v;
  if (!alpha) { alpha = new Uint8Array(W * H); for (let p = 0; p < W * H; p++) alpha[p] = rgba[p * 4 + 3]; }
  // a cut-out subject keeps pixels at 1/3 coverage so thin legs and ears survive the downscale
  const thr = opts.subject ? 80 : 128, mask = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) mask[p] = alpha[p] >= thr ? 1 : 0;
  if (opts.subject) cleanMask(mask, W, H);
  let depth = null;
  if (d) depth = smoothDepth(normalizeDepth(resample(d.data, d.w, d.h, W, H), mask), rgba, mask, W, H);
  cache = { key, v: { mask, depth, shape: null } }; // shape: statue body, filled on first statue build
  return cache.v;
}

function run({ id, rgba, w: W, h: H, depth: dsrc, alpha, opts }) {
  try {
    const t0 = performance.now();
    // w5b-infra: the palette narrowed to the visitor's game (opts.target, gamever.js); dark photos brightened first
    opts = { ...opts, palette: paletteFor(opts.palette, opts.target) };
    if (opts.levels) autoLevels(rgba, alpha);
    let model, map = null;
    // w10-modes: map art takes the whole picture at map size (no mask, no island removal: every pixel counts)
    if (opts.mode === 'map') ({ model, map } = buildMode('map', { rgba, w: W, h: H, opts }));
    const pre = model ? null : prep(rgba, W, H, dsrc, alpha, opts), { mask, depth: nd } = pre || {};
    if (model) { /* map art: built above */ } else if (opts.subject && opts.statue) {
      const shape = pre.shape || (pre.shape = inflate(mask, W, H));
      const blocks = matchBlocks(rgba, mask, W, H, opts.palette, opts.dither);
      const flat = opts.dither > 0 ? matchBlocks(rgba, mask, W, H, opts.palette, 0) : blocks;
      const dark = matchBlocks(rgba, mask, W, H, opts.palette, 0, 0.82);
      model = voxelizeStatue({ blocks, flat, dark, depth: nd, mask, shape, w: W, h: H, scale: opts.maxDepth / 20, solid: opts.solid });
    } else {
      const keep = Uint8Array.from(mask); // the depth cut below edits it
      const depth = nd || new Float32Array(W * H).fill(1);
      const cut = nd && !opts.subject ? opts.cut : 0;
      for (let p = 0; p < W * H; p++) if (depth[p] < cut) keep[p] = 0;
      if (opts.mode === 'mural' || opts.mode === 'ground') model = buildMode(opts.mode, { rgba, keep, w: W, h: H, opts }).model; // w10-modes
      else {
        const blocks = matchBlocks(rgba, keep, W, H, opts.palette, opts.dither);
        model = voxelize({ blocks, depth, alpha: keep.map(v => v * 255), w: W, h: H, maxDepth: nd ? opts.maxDepth : 0, cutoff: cut, solid: opts.solid });
      }
    }
    if (!map) removeIslands(model);
    // w9-halfblocks: slabs and stairs on edges, statue and relief only (a flat build stays 1 block; on map art a half block would change heights and map colors)
    if (opts.smooth && !isFlat(opts.mode)) shapeModel(model, { palette: opts.palette, version: opts.target });
    const t1 = performance.now();
    const mesh = meshModel(model, table);
    const t2 = performance.now();
    const ms = { model: t1 - t0, mesh: t2 - t1 };
    self.postMessage({ id, model, mesh, ms, map, pal: PALETTE_SIG },
      [model.grid.buffer, ...(model.shape ? [model.shape.buffer] : []), mesh.pos.buffer, mesh.col.buffer, mesh.uv.buffer, mesh.idx.buffer, mesh.layerEnd.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.stack || err) });
  }
}
