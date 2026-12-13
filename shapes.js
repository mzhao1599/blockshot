// Half blocks: turns edge cells of a voxel model into slabs and stairs, so steps and diagonal edges
// read about twice as fine at the same block count. Pure (no DOM): model -> same model plus
// `shape: Uint8Array` (parallel to grid, 0 = full block). Models without `shape` are all full blocks.
import { BLOCKS, PALETTES } from './core.js';
import { blockOk, halfOk } from './gamever.js';

// ---------- shape codes ----------
// 0 full, 1 bottom slab, 2 top slab, 3.. stairs: 3 + (facing * 2 + half) * 5 + corner.
// facing: 0 north (-z), 1 east (+x), 2 south (+z), 3 west (-x) (clockwise seen from above); the tall
// part is on the facing side, like Java's `facing`. half: 0 bottom (upright), 1 top (upside down).
// corner: Java's stair `shape`, from the neighbours (see stairCorner).
export const FACING = ['north', 'east', 'south', 'west'];
export const CORNER = ['straight', 'inner_left', 'inner_right', 'outer_left', 'outer_right'];
const DIR = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // facing -> (dx, dz)
const ORDER = [1, 3, 0, 2];
export const SLAB_BOTTOM = 1, SLAB_TOP = 2;
export const stairCode = (facing, half, corner = 0) => 3 + (facing * 2 + half) * 5 + corner;
// { kind: 'full'|'slab'|'stairs', half: 0|1, facing, corner }
export function decode(s) {
  if (!s) return { kind: 'full' };
  if (s < 3) return { kind: 'slab', half: s - 1 };
  const k = s - 3, fh = (k / 5) | 0;
  return { kind: 'stairs', facing: fh >> 1, half: fh & 1, corner: k % 5 };
}
// The same shape turned `q` quarter turns clockwise (seen from above). Corners keep their name.
export function rotateShape(s, q) {
  const d = decode(s);
  return d.kind === 'stairs' ? stairCode((d.facing + q) & 3, d.half, d.corner) : s;
}

// Occupancy of the 8 half-size sub-cells of a shaped cell: bit (j * 4 + k * 2 + i) for sub-cell
// x half i, y half j, z half k (0 = low side). Used by the mesher and the tests.
export const OCC = new Uint8Array(43);
{
  const quarter = (i, k) => 1 << (k * 2 + i);
  OCC[0] = 255; OCC[1] = 15; OCC[2] = 240;
  for (let f = 0; f < 4; f++) for (let h = 0; h < 2; h++) for (let c = 0; c < 5; c++) {
    // quarters (i, k) on the facing side, on its counter-clockwise (left) and clockwise (right) sides
    const side = dir => { const [dx, dz] = DIR[dir]; let m = 0; for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) if ((dx ? (dx > 0) === (i === 1) : true) && (dz ? (dz > 0) === (k === 1) : true)) m |= quarter(i, k); return m; };
    const back = side(f), left = side((f + 3) & 3), right = side((f + 1) & 3);
    const tall = [back, back | left, back | right, back & left, back & right][c];
    OCC[stairCode(f, h, c)] = h ? tall | 240 : 15 | (tall << 4); // upside down: full top, partial bottom
  }
}

// ---------- which blocks have half blocks ----------
// Base block -> [Java slab, Java stairs | null, Bedrock slab, Bedrock stairs | null, since?].
// Ids checked against the Java 1.20.1 / 1.21.1 / 26.3 server data reports (blocks.json) and placed and
// named by a Bedrock Dedicated Server (test/game-bedrock.sh). since overrides the base block's when the
// half blocks came later (tuff: block 1.17, slab 1.21). Concrete and wool (Java 26.x only) are added below
// for Java targets only.
const FAM = {
  oak_planks: 'oak', spruce_planks: 'spruce', birch_planks: 'birch', jungle_planks: 'jungle', acacia_planks: 'acacia',
  dark_oak_planks: 'dark_oak', mangrove_planks: 'mangrove', cherry_planks: 'cherry', pale_oak_planks: 'pale_oak',
  bamboo_planks: 'bamboo', bamboo_mosaic: 'bamboo_mosaic', crimson_planks: 'crimson', warped_planks: 'warped', poplar_planks: 'poplar',
  stone: ['stone_slab', 'stone_stairs', 'normal_stone_slab', 'normal_stone_stairs'],
  cobblestone: ['cobblestone_slab', 'cobblestone_stairs', 'cobblestone_slab', 'stone_stairs'],
  smooth_stone: ['smooth_stone_slab', null, 'smooth_stone_slab', null],
  cut_sandstone: ['cut_sandstone_slab', null, 'cut_sandstone_slab', null],
  cut_red_sandstone: ['cut_red_sandstone_slab', null, 'cut_red_sandstone_slab', null],
  end_stone_bricks: ['end_stone_brick_slab', 'end_stone_brick_stairs', 'end_stone_brick_slab', 'end_brick_stairs'],
  prismarine_bricks: ['prismarine_brick_slab', 'prismarine_brick_stairs', 'prismarine_brick_slab', 'prismarine_bricks_stairs'],
  tuff: ['tuff_slab', 'tuff_stairs', 'tuff_slab', 'tuff_stairs', '1.21'],
  quartz_block: 'quartz', purpur_block: 'purpur', bricks: 'brick', mud_bricks: 'mud_brick', nether_bricks: 'nether_brick',
  red_nether_bricks: 'red_nether_brick', stone_bricks: 'stone_brick', mossy_stone_bricks: 'mossy_stone_brick',
  deepslate_bricks: 'deepslate_brick', deepslate_tiles: 'deepslate_tile', polished_blackstone_bricks: 'polished_blackstone_brick',
  tuff_bricks: 'tuff_brick', resin_bricks: 'resin_brick', cinnabar_bricks: 'cinnabar_brick', sulfur_bricks: 'sulfur_brick',
};
for (const id of ['andesite', 'polished_andesite', 'diorite', 'polished_diorite', 'granite', 'polished_granite', 'mossy_cobblestone',
  'cobbled_deepslate', 'polished_deepslate', 'sandstone', 'smooth_sandstone', 'red_sandstone', 'smooth_red_sandstone', 'smooth_quartz',
  'prismarine', 'dark_prismarine', 'blackstone', 'polished_blackstone', 'polished_tuff', 'cinnabar', 'polished_cinnabar', 'sulfur',
  'polished_sulfur', 'waxed_cut_copper', 'waxed_exposed_cut_copper', 'waxed_weathered_cut_copper', 'waxed_oxidized_cut_copper']) FAM[id] = id;
// w5b-infra: concrete and wool slabs/stairs, Java only (ids from the 26.3 server jar; not in Bedrock 1.26.70).
// Only the 26.3 jar was checked, so they count from 26.3. javaOnly halves are skipped for a Bedrock target and
// exported to Bedrock as the full block (export-common.js bedrockState).
for (const c of ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'])
  for (const k of ['concrete', 'wool']) FAM[`${c}_${k}`] = [`${c}_${k}_slab`, `${c}_${k}_stairs`, null, null, '26.3'];
// per palette index: { slab, stairs, bslab, bstairs, since, javaOnly } or null
export const HALF = BLOCKS.map(b => {
  let f = FAM[b.id];
  if (!f) return null;
  if (typeof f === 'string') f = [f + '_slab', f + '_stairs', f + '_slab', f + '_stairs'];
  return { slab: f[0], stairs: f[1], bslab: f[2], bstairs: f[3], since: f[4] || b.since, javaOnly: !f[2] };
});

// Game id (no namespace) of the item a cell needs, and a readable label for guides ("oak stairs").
export function itemId(b, s = 0) {
  const d = decode(s);
  return d.kind === 'full' ? BLOCKS[b].id : d.kind === 'slab' ? HALF[b].slab : HALF[b].stairs;
}
// Distinct key per placed state, for build guides: "oak_stairs facing north" etc.
export function stateLabel(b, s = 0) {
  const d = decode(s), id = itemId(b, s);
  if (d.kind === 'full') return id;
  if (d.kind === 'slab') return `${id} (${d.half ? 'top' : 'bottom'} half)`;
  return `${id} (tall side ${FACING[d.facing]}${d.half ? ', upside down' : ''})`;
}

// Items to collect: Map id -> { n, rgb } (slabs and stairs counted under their own ids).
export function materials(m) {
  const out = new Map(), { grid, shape } = m, K = OCC.length, tally = new Int32Array(BLOCKS.length * K);
  for (let i = 0; i < grid.length; i++) if (grid[i] >= 0) tally[grid[i] * K + (shape ? shape[i] : 0)]++;
  tally.forEach((n, k) => {
    if (!n) return;
    const b = (k / K) | 0, id = itemId(b, k % K), e = out.get(id);
    if (e) e.n += n; else out.set(id, { n, rgb: BLOCKS[b].rgb });
  });
  return out;
}

// ---------- stair corners (Java StairBlock.getStairsShape) ----------
// The game recomputes this from the neighbours when a structure is placed, so we compute what it will.
function stairCorner(m, shape, x, y, z) {
  const { sx, sy, sz, grid } = m, me = decode(shape[(y * sz + z) * sx + x]);
  const at = (dir, sign) => {
    const X = x + DIR[dir][0] * sign, Z = z + DIR[dir][1] * sign;
    if (X < 0 || Z < 0 || X >= sx || Z >= sz) return null;
    const i = (y * sz + Z) * sx + X;
    if (grid[i] < 0 || !shape[i]) return null;
    const d = decode(shape[i]);
    return d.kind === 'stairs' ? d : null;
  };
  // canTakeShape: the stair beside us on `dir` is not a stair with our facing and half
  const can = dir => { const o = at(dir, 1); return !o || o.facing !== me.facing || o.half !== me.half; };
  const ccw = (me.facing + 3) & 3;
  const behind = at(me.facing, 1);
  if (behind && behind.half === me.half && (behind.facing & 1) !== (me.facing & 1) && can((behind.facing + 2) & 3))
    return behind.facing === ccw ? 3 : 4;
  const front = at(me.facing, -1);
  if (front && front.half === me.half && (front.facing & 1) !== (me.facing & 1) && can(front.facing))
    return front.facing === ccw ? 1 : 2;
  return 0;
}

// ---------- shaping ----------
// Oklab distance (with the matcher's noise penalty) a recolor may cost: an edge cell whose block has no
// half blocks may take the nearest block that has them, if it is at most this far.
export const TOL = 0.05;

// Which palette blocks can be shaped for this palette and game version, and what each block becomes
// on an edge: sub[b] = b (has half blocks), another block (recolor within tol) or -1 (stays full).
const subCache = new Map();
export function substitutes(palette = 'cheap', version = '1.20.1', tol = TOL) {
  const key = palette + '|' + version + '|' + tol;
  if (subCache.has(key)) return subCache.get(key);
  const ok = PALETTES[palette]?.ok ?? (() => true);
  const can = BLOCKS.filter(b => HALF[b.i] && ok(b) && blockOk(version, b) && halfOk(version, HALF[b.i])); // version: a gamever.js target or a Java version
  const sub = new Int16Array(BLOCKS.length).fill(-1);
  for (const b of BLOCKS) {
    let best = -1, bd = tol * tol;
    for (const c of can) {
      if (c === b) { best = c.i; break; }
      // hue/chroma counts double: grey wood turning brown shows far more than a small lightness step
      const d = (b.lab[0] - c.lab[0]) ** 2 + 4 * ((b.lab[1] - c.lab[1]) ** 2 + (b.lab[2] - c.lab[2]) ** 2) + Math.max(0, c.noise - b.noise) ** 2 * 0.16;
      if (d <= bd) { bd = d; best = c.i; }
    }
    sub[b.i] = best;
  }
  subCache.set(key, sub);
  return sub;
}

// Air that is reachable from outside the model's box (6-connected). Air that is not (the inside of a
// hollow statue) counts as solid for every shaping decision, and cells touching it are never shaped,
// so a half block never opens a view into a hollow build.
function outsideAir(m) {
  const { sx, sy, sz, grid } = m, n = grid.length, out = new Uint8Array(n), st = new Int32Array(n), SL = sx * sz;
  let top = 0;
  const seed = i => { if (grid[i] < 0 && !out[i]) { out[i] = 1; st[top++] = i; } };
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++)
    if (x === 0 || y === 0 || z === 0 || x === sx - 1 || y === sy - 1 || z === sz - 1) seed((y * sz + z) * sx + x);
  while (top) {
    const i = st[--top], x = i % sx, z = ((i / sx) | 0) % sz, y = (i / SL) | 0;
    if (x > 0) seed(i - 1); if (x < sx - 1) seed(i + 1);
    if (z > 0) seed(i - sx); if (z < sz - 1) seed(i + sx);
    if (y > 0) seed(i - SL); if (y < sy - 1) seed(i + SL);
  }
  return out;
}

// Shape the model's edge cells in place and return it. Rules, per solid cell, decided on the full-block
// model (so the order of cells never matters), with "open" meaning outside air:
// - exactly one of up/down open (the ground below the model counts as solid) (top surface -> bottom half, underside -> top half); else stays full.
// - stairs: open on one side and solid on the opposite side, and a real step: the solid side goes on
//   past the open level (the next cell up beyond it) or the open side drops by one (the next cell down
//   beyond it). The tall part faces the solid side. Steps in x (the silhouette seen from the front) win
//   ties over steps in z (the relief).
// - slab: a one-wide ridge or peak: both sides open along x or z, and one step down on both of them.
// Only cells whose block (or a block within `tol` of its color, from the palette) has half blocks.
// opts: { palette, version, tol }. Recolored cells change grid and counts; total stays the same.
export function shapeModel(m, { palette = 'cheap', version = '1.20.1', tol = TOL } = {}) {
  const { sx, sy, sz, grid } = m, SL = sx * sz, n = grid.length, sub = substitutes(palette, version, tol);
  const out = outsideAir(m), shape = new Uint8Array(n);
  // below the model is the ground the build stands on
  const solid = (x, y, z) => y < 0 || (x < 0 || z < 0 || x >= sx || y >= sy || z >= sz ? false : !out[(y * sz + z) * sx + x]);
  const open = (x, y, z) => !solid(x, y, z);
  // a cut that touches cell (X, y, Z) opens no new path from it: it is solid, or the air there already meets
  // the air above it and (stairs) the air on the open side
  const sealed = (X, y, Z, v, dx, dz) => solid(X, y, Z) || (open(X, y + v, Z) && (!dx && !dz || open(X - dx, y, Z - dz)));
  const voidAt = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < sx && y < sy && z < sz && grid[(y * sz + z) * sx + x] < 0 && !out[(y * sz + z) * sx + x];
  for (let y = 0, i = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++, i++) {
    const b = grid[i];
    if (b < 0 || sub[b] < 0) continue;
    const up = open(x, y + 1, z), dn = open(x, y - 1, z);
    if (up === dn) continue;
    if (voidAt(x + 1, y, z) || voidAt(x - 1, y, z) || voidAt(x, y + 1, z) || voidAt(x, y - 1, z) || voidAt(x, y, z + 1) || voidAt(x, y, z - 1)) continue;
    const v = up ? 1 : -1, half = up ? 0 : 1;
    let best = -1, bs = 0;
    for (const f of ORDER) { // east, west first: the silhouette seen from the front
      const [dx, dz] = DIR[f];
      if (!solid(x + dx, y, z + dz) || !open(x - dx, y, z - dz)) continue;
      // the cut-away quarter also touches the two cells beside it (across the slope); where one is air, the
      // cut must not tunnel from it to the air above or on the open side (a hole through a one-thick relief)
      if (!sealed(x + dz, y, z + dx, v, dx, dz) || !sealed(x - dz, y, z - dx, v, dx, dz)) continue;
      const score = (solid(x + dx, y + v, z + dz) ? 2 : 0) + (solid(x - dx, y - v, z - dz) ? 2 : 0) + (dx ? 1 : 0);
      if (score > 1 && score > bs) { bs = score; best = f; }
    }
    let s = 0;
    if (best >= 0) s = stairCode(best, half);
    else if ((open(x + 1, y, z) && open(x - 1, y, z) && solid(x + 1, y - v, z) && solid(x - 1, y - v, z))
      || (open(x, y, z + 1) && open(x, y, z - 1) && solid(x, y - v, z + 1) && solid(x, y - v, z - 1))) {
      // the cut-away half touches all four sides: each open one must already reach the air above
      if (DIR.every(([dx, dz]) => sealed(x + dx, y, z + dz, v, 0, 0))) s = half ? SLAB_TOP : SLAB_BOTTOM;
    }
    if (!s || (s > 2 && !HALF[sub[b]].stairs)) continue;
    shape[i] = s;
    if (sub[b] !== b) { // recolor in place: decisions read only air/solid, which a recolor keeps
      grid[i] = sub[b];
      if (m.counts) { m.counts.set(b, m.counts.get(b) - 1); m.counts.set(sub[b], (m.counts.get(sub[b]) || 0) + 1); if (!m.counts.get(b)) m.counts.delete(b); }
    }
  }
  m.shape = shape;
  return setCorners(m);
}

// Sets every stair's corner (inner/outer/straight) from its neighbours, as the game will. In place.
// Corners depend only on neighbours' facing and half (never their corner), so this works in place.
export function setCorners(m) {
  const { sx, sy, sz, shape } = m;
  for (let y = 0, i = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++, i++)
    if (shape[i] > 2) shape[i] = shape[i] - (shape[i] - 3) % 5 + stairCorner(m, shape, x, y, z);
  return m;
}
