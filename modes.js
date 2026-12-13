// Build modes besides Statue and Relief (pure, no DOM). Every mode returns a plain voxel model
// (MODULES.md shape), so the exporters, shopping list, guide and share clip need no changes.
// Ground and map models also carry `lie: true` (they lie on the ground): view3d then looks from above.
//   mural  - flat upright picture, 1 block thick, facing +Z (south) like a relief with no depth
//   ground - the same picture lying on the ground, 1 block thick, image top = north (far side)
//   map    - map art for Java in-game maps (mapart.js): 128 x 128 per map, flat or staircase
import { PALETTES, matchBlocks, voxelize } from './core.js';
import { buildMapArt } from './mapart.js';

export const MODES = {
  statue: 'Statue', relief: 'Relief', mural: 'Mural', ground: 'Ground', map: 'Map art',
};
export const isFlat = mode => mode === 'mural' || mode === 'ground' || mode === 'map';

// Seen from above only the top face shows, so the ground mosaic only uses blocks whose top looks like
// their side (logs, grass-topped blocks etc. are left out). Registered next to the preset it narrows.
function topSafe(key) {
  const k = key + ':top';
  if (!PALETTES[k]) PALETTES[k] = { label: PALETTES[key].label + ' (same color on top)', ok: b => !b.top && PALETTES[key].ok(b) };
  return k;
}

// Mural model (sx = w, sy = h, sz = 1) -> the same picture lying flat: y = 0, z = image row (top row north).
export function layFlat(m) {
  const { sx, sy } = m, grid = new Int16Array(sx * sy).fill(-1);
  for (let y = 0; y < sy; y++) for (let x = 0; x < sx; x++) grid[(sy - 1 - y) * sx + x] = m.grid[y * sx + x];
  return { sx, sy: 1, sz: sy, grid, total: m.total, counts: m.counts, lie: true };
}

// rgba w*h, keep: Uint8Array w*h (1 = build this pixel), opts: worker opts (palette, dither, stair).
// -> { model, map? } (map: the bytes the in-game map will hold, map mode only)
export function buildMode(mode, { rgba, keep, w, h, opts }) {
  if (mode === 'map') {
    const r = buildMapArt(rgba, w, h, { palette: opts.palette, stair: !!opts.stair, dither: opts.dither });
    return { model: { ...r.model, lie: true }, map: r.map };
  }
  const blocks = matchBlocks(rgba, keep, w, h, mode === 'ground' ? topSafe(opts.palette) : opts.palette, opts.dither);
  const mural = voxelize({ blocks, depth: new Float32Array(w * h).fill(1), w, h, maxDepth: 0, cutoff: 0, solid: false });
  return { model: mode === 'ground' ? layFlat(mural) : mural };
}
