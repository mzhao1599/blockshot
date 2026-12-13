// Pure mesher: voxel model -> typed arrays of exposed faces only. No DOM, no three.js,
// so it runs in the pipeline worker and in Node.
// Faces are emitted layer by layer (ascending y), so view3d can show "layers 1..n"
// with a draw range plus a small cap (see capFaces) instead of re-meshing.

import { OCC } from './shapes.js';

// Minecraft-style face shade: top brightest, sides dimmer, bottom darkest.
// Face order: +x, -x, +y, -y, +z (front, south), -z.
export const SHADE = [0.72, 0.72, 1, 0.5, 0.86, 0.86];
// Corners of each face of the unit cube at the origin, counter-clockwise seen from outside.
const CORNERS = [
  [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
  [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]],
  [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
  [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
].flat(2);
const UV = [0, 0, 1, 0, 1, 1, 0, 1];
const FACES = Uint8Array.from({ length: 64 }, (_, b) => b.toString(2).split('1').length - 1); // bits set in a face mask

const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
// Linear RGB per (block, face), shade applied in sRGB like the game does. Float32Array(blocks*6*3).
// Up faces use the block's `top` color when it has one (logs, basalt...).
export function shadeTable(blocks) {
  const t = new Float32Array(blocks.length * 18);
  for (const b of blocks) for (let f = 0; f < 6; f++) {
    const c = f === 2 && b.top ? b.top : b.rgb;
    for (let k = 0; k < 3; k++) t[(b.i * 6 + f) * 3 + k] = lin(c[k] * SHADE[f]);
  }
  return t;
}

// Writes face f of cell (x,y,z) with block b into the buffers at face slot q. With `h` (0..7, a half-size
// sub-cell: bit 1 x, 2 z, 4 y) it writes that sub-cell's face instead, at half size.
function put(o, q, x, y, z, f, b, table, ox, oz, h = -1) {
  const c = (b * 6 + f) * 3, r = table[c], g = table[c + 1], bl = table[c + 2], { pos, col, uv } = o;
  x -= ox; z -= oz;
  let k = 1, i = 0, j = 0, l = 0;
  if (h >= 0) { k = 0.5; i = (h & 1) / 2; l = ((h >> 1) & 1) / 2; j = (h >> 2) / 2; x += i; y += j; z += l; }
  for (let t = 0, a = f * 12, v = q * 12; t < 4; t++, a += 3, v += 3) {
    pos[v] = x + CORNERS[a] * k; pos[v + 1] = y + CORNERS[a + 1] * k; pos[v + 2] = z + CORNERS[a + 2] * k;
    col[v] = r; col[v + 1] = g; col[v + 2] = bl;
  }
  // texture coordinates follow the sub-cell, so half faces show half the pattern
  const u0 = f < 2 ? l : i, v0 = f === 2 || f === 3 ? l : j;
  for (let t = 0; t < 4; t++) { uv[q * 8 + t * 2] = u0 + UV[t * 2] * k; uv[q * 8 + t * 2 + 1] = v0 + UV[t * 2 + 1] * k; }
}
function alloc(n) {
  const nv = n * 4, idx = nv > 65535 ? new Uint32Array(n * 6) : new Uint16Array(n * 6);
  for (let q = 0; q < n; q++) {
    const a = q * 4, i = q * 6;
    idx[i] = a; idx[i + 1] = a + 1; idx[i + 2] = a + 2; idx[i + 3] = a; idx[i + 4] = a + 2; idx[i + 5] = a + 3;
  }
  return { pos: new Float32Array(nv * 3), col: new Float32Array(nv * 3), uv: new Float32Array(nv * 2), idx };
}

// Face f: neighbor step (dx, dy, dz), and the sub-cell bit that moves along it.
const STEP = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const AXIS_BIT = [1, 1, 4, 4, 2, 2];
// Sub-cells on the side of a cell that face f touches: the 4 with that axis bit set (+) or clear (-).
const SIDE = STEP.map((_, f) => [0, 1, 2, 3, 4, 5, 6, 7].filter(h => !!(h & AXIS_BIT[f]) === (f % 2 === 0)));

// Calls emit(f, h) for every exposed face of cell p (h = -1 whole face, else a half-size sub-cell face).
// occ(p) = sub-cell occupancy (255 = full block, 0 = air or outside).
function cellFaces(m, x, y, z, p, occAt, emit) {
  const { sx, sy, sz } = m, me = occAt(p);
  for (let f = 0; f < 6; f++) {
    const [dx, dy, dz] = STEP[f], X = x + dx, Y = y + dy, Z = z + dz;
    const nb = X < 0 || Y < 0 || Z < 0 || X >= sx || Y >= sy || Z >= sz ? 0 : occAt(p + dx + dz * sx + dy * sx * sz);
    if (me === 255 && (nb === 0 || nb === 255)) { if (!nb) emit(f, -1); continue; }
    const ab = AXIS_BIT[f];
    for (let h = 0; h < 8; h++) {
      if (!(me >> h & 1)) continue;
      const pos = !!(h & ab) === (f % 2 === 0); // on the face side of the cell: the neighbor is in the next cell
      const there = pos ? nb : me, hh = h ^ ab;
      if (!(there >> hh & 1)) emit(f, h);
    }
  }
}
const occOf = (m, OCC) => {
  const { grid, shape } = m;
  return shape ? p => grid[p] < 0 ? 0 : OCC[shape[p]] : p => grid[p] < 0 ? 0 : 255;
};

// Every face of every cell whose neighbor is air (or outside the model). Shaped cells (model.shape,
// slabs and stairs from shapes.js) are meshed as half-size sub-cells.
// Returns { pos, col, uv, idx, layerEnd } where layerEnd[y] = index count after layer y.
export function meshModel(m, table) {
  const { sx, sy, sz, grid } = m, ox = sx / 2, oz = sz / 2, row = sx, slab = sx * sz;
  const occAt = occOf(m, OCC);
  // pass 1: bit f set = whole face f exposed; 64 = has shaped faces (cell or a shaped neighbor)
  const mask = new Uint8Array(grid.length);
  let n = 0;
  const count = () => { n++; };
  for (let y = 0, p = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++, p++) {
    if (grid[p] < 0) continue;
    if (m.shape && (m.shape[p] || (x < sx - 1 && m.shape[p + 1]) || (x > 0 && m.shape[p - 1]) || (y < sy - 1 && m.shape[p + slab])
      || (y > 0 && m.shape[p - slab]) || (z < sz - 1 && m.shape[p + row]) || (z > 0 && m.shape[p - row]))) {
      mask[p] = 64; cellFaces(m, x, y, z, p, occAt, count); continue;
    }
    let b = 0;
    if (x === sx - 1 || grid[p + 1] < 0) b |= 1;
    if (x === 0 || grid[p - 1] < 0) b |= 2;
    if (y === sy - 1 || grid[p + slab] < 0) b |= 4;
    if (y === 0 || grid[p - slab] < 0) b |= 8;
    if (z === sz - 1 || grid[p + row] < 0) b |= 16;
    if (z === 0 || grid[p - row] < 0) b |= 32;
    mask[p] = b;
    n += FACES[b];
  }
  const o = alloc(n), layerEnd = new Uint32Array(sy);
  let q = 0;
  for (let y = 0, p = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++, p++) {
      const b = mask[p];
      if (!b) continue;
      if (b === 64) { cellFaces(m, x, y, z, p, occAt, (f, h) => put(o, q++, x, y, z, f, grid[p], table, ox, oz, h)); continue; }
      for (let f = 0; f < 6; f++) if (b & (1 << f)) put(o, q++, x, y, z, f, grid[p], table, ox, oz);
    }
    layerEnd[y] = q * 6;
  }
  o.layerEnd = layerEnd;
  return o;
}

// Top faces of layer `top` that are hidden in the full model (a block sits on them)
// but show when the view is cut at `top`. Same layout as meshModel, no layerEnd.
export function capFaces(m, top, table) {
  const { sx, sy, sz, grid } = m, ox = sx / 2, oz = sz / 2, occAt = occOf(m, OCC);
  if (top < 0 || top >= sy - 1) return alloc(0);
  const row = top * sz * sx, up = (top + 1) * sz * sx;
  // per cell: -1 whole top face, else a mask of the upper sub-cells (bits 4..7) whose top is covered
  const hid = (p) => {
    const a = occAt(row + p), b = occAt(up + p);
    if (!a || !b) return 0;
    if (a === 255 && b === 255) return -1;
    return a & 240 & ((b & 15) << 4);
  };
  let n = 0;
  for (let p = 0; p < sz * sx; p++) { const h = hid(p); n += h === -1 ? 1 : FACES[h >> 4]; }
  const o = alloc(n);
  let q = 0;
  for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    const p = z * sx + x, h = hid(p);
    if (h === -1) put(o, q++, x, top, z, 2, grid[row + p], table, ox, oz);
    else for (let k = 4; k < 8; k++) if (h >> k & 1) put(o, q++, x, top, z, 2, grid[row + p], table, ox, oz, k);
  }
  return o;
}
