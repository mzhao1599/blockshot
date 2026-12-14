// Shared pieces for the no-mod game exports (Java datapack, Bedrock .mcstructure/.mcpack).
// Voxel model: { sx, sy, sz, grid: Int16Array, index (y*sz + z)*sx + x, -1 = air }. Front faces +Z (south).
import { BLOCKS, available } from './core.js';
import { packFormat } from './gamever.js';
import { HALF, decode, FACING, CORNER } from './shapes.js';

const ns = id => id.includes(':') ? id : 'minecraft:' + id;
export const javaName = b => ns(b.name ?? b.id);
// palette.js gives bedrock ids without the namespace ("acacia_log"); the game wants "minecraft:acacia_log"
export const bedrockName = b => ns(b.bedrock ?? b.id);
// Java block-state Properties for a palette entry, as strings (empty object = default state)
export const javaProps = b => Object.fromEntries(Object.entries(b.states?.java ?? {}).map(([k, v]) => [k, String(v)]));
// Bedrock states for a build turned a quarter turn: a sideways log/pillar swaps x and z
export function bedrockStates(b, quarter = false) {
  const s = { ...(b.states?.bedrock ?? {}) };
  if (quarter && (s.pillar_axis === 'x' || s.pillar_axis === 'z')) s.pillar_axis = s.pillar_axis === 'x' ? 'z' : 'x';
  return s;
}

// Block state for cell block b with shape s (model.shape, shapes.js; 0 = the full block).
// Java: { name, props } (props as strings). Slabs: type; stairs: facing, half, shape (the corner the game
// would compute from the neighbours, so it matches what /place leaves).
export function javaState(b, s = 0) {
  const B = BLOCKS[b], d = decode(s);
  if (d.kind === 'full') return { name: javaName(B), props: javaProps(B) };
  if (d.kind === 'slab') return { name: ns(HALF[b].slab), props: { type: d.half ? 'top' : 'bottom', waterlogged: 'false' } };
  return { name: ns(HALF[b].stairs), props: { facing: FACING[d.facing], half: d.half ? 'top' : 'bottom', shape: CORNER[d.corner], waterlogged: 'false' } };
}
// Bedrock stairs direction: weirdo_direction 0 east, 1 west, 2 south, 3 north (by our facing index n, e, s, w).
const WEIRDO = [3, 0, 2, 1];
// Bedrock: { name, states }. Slabs: minecraft:vertical_half; stairs: weirdo_direction + upside_down_bit
// (Bedrock works out stair corners itself). `quarter` as in bedrockStates.
// A Java-only half block (concrete/wool slab, Java 26.x) becomes its full block on Bedrock.
export function bedrockState(b, s = 0, quarter = false) {
  const B = BLOCKS[b], d = HALF[b]?.javaOnly ? decode(0) : decode(s);
  if (d.kind === 'full') return { name: bedrockName(B), states: bedrockStates(B, quarter) };
  if (d.kind === 'slab') return { name: ns(HALF[b].bslab), states: { 'minecraft:vertical_half': d.half ? 'top' : 'bottom' } };
  return { name: ns(HALF[b].bstairs), states: { upside_down_bit: !!d.half, weirdo_direction: WEIRDO[d.facing] } };
}

// Build is placed this many blocks in front of the player (nearest row), so they are never inside it.
export const GAP = 2;

// Player facing -> forward vector f and right vector r on the (x, z) plane.
// Yaw ranges are Minecraft's (0 = south, 90 = west, +-180 = north, -90 = east), same on Java and Bedrock.
export const FACINGS = {
  n: { f: [0, -1], r: [1, 0], yaw: [[135, 180], [-180, -135]] },
  s: { f: [0, 1], r: [-1, 0], yaw: [[-45, 45]] },
  e: { f: [1, 0], r: [0, 1], yaw: [[-135, -45]] },
  w: { f: [-1, 0], r: [0, -1], yaw: [[45, 135]] },
};

// Where model voxel (x, y, z) lands relative to the player's block when they face `fc`:
// image left on their left, the front (z = sz-1) nearest them, GAP blocks ahead, centred, bottom at their feet.
export function worldOf(m, fc, x, y, z) {
  const { f, r } = FACINGS[fc], fwd = GAP + (m.sz - 1 - z), lat = x - Math.floor(m.sx / 2);
  return [f[0] * fwd + r[0] * lat, y, f[1] * fwd + r[1] * lat];
}

// Split a size into boxes of at most `max` per axis: [{ o:[x,y,z], s:[w,h,l] }]
export function tiles(sx, sy, sz, max) {
  const out = [], step = (n, k) => { const a = []; for (let o = 0; o < n; o += k) a.push([o, Math.min(k, n - o)]); return a; };
  for (const [ox, wx] of step(sx, max[0])) for (const [oy, wy] of step(sy, max[1])) for (const [oz, wz] of step(sz, max[2]))
    out.push({ o: [ox, oy, oz], s: [wx, wy, wz] });
  return out;
}

// Blocks the model uses, in one pass: `blocks` (records; files name them by id, never by palette index i)
// and `slot`, a lookup from grid value to position in `blocks`. With half blocks (model.shape), `states`
// lists every distinct [block index, shape] pair: the full blocks first, in `blocks` order (so a model
// without shapes gives the same palette as before), then the shaped ones; `at(b, s)` is the position in
// `states` of block b with shape s (a turned copy has other stair facings: take its own usedBlocks).
export function usedBlocks(m) {
  const seen = new Uint8Array(BLOCKS.length), { grid, shape } = m, pair = new Map();
  for (let i = 0; i < grid.length; i++) if (grid[i] >= 0) seen[grid[i]] = 1;
  const blocks = [], slot = new Int32Array(BLOCKS.length).fill(-1);
  seen.forEach((s, i) => { if (s) { slot[i] = blocks.length; blocks.push(BLOCKS[i]); } });
  const states = blocks.map(b => [b.i, 0]);
  if (shape) for (let i = 0; i < grid.length; i++) {
    const s = shape[i], k = grid[i] * 64 + s;
    if (grid[i] >= 0 && s && !pair.has(k)) { pair.set(k, states.length); states.push([grid[i], s]); }
  }
  const at = (b, s = 0) => {
    const k = s ? pair.get(b * 64 + s) : slot[b];
    if (k === undefined || k < 0) throw new Error(`block ${b} shape ${s} not in this palette (turned model? take its own usedBlocks)`);
    return k;
  };
  return { blocks, slot, states, at };
}

// Main function text shared by both editions: run the per-facing function that matches the player's yaw
// (the tag stops a second match on a range edge); with no player (console, command block) face north.
export function dispatcher({ header, sel, call, tell }) {
  return [
    header,
    'tag @s remove blockshot_placed',
    ...Object.entries(FACINGS).flatMap(([fc, { yaw }]) => yaw.map(([a, b]) =>
      `execute if entity @s[tag=!blockshot_placed,${sel(a, b)}] run function ${call(fc)}`)),
    `execute unless entity @s run function ${call('n')}`,
    'tag @s remove blockshot_placed',
    tell,
    '',
  ].join('\n');
}

// Short readable name for files, functions and structure ids: [a-z0-9_], plus a hash of the build
// so two different builds never overwrite each other in the same world.
export function buildSlug(m, name = 'build') {
  let h = 0x811c9dc5;
  const mix = v => { h ^= v & 0xff; h = Math.imul(h, 16777619); h ^= (v >> 8) & 0xff; h = Math.imul(h, 16777619); };
  mix(m.sx); mix(m.sy); mix(m.sz);
  for (let i = 0; i < m.grid.length; i++) mix(m.grid[i] + 1);
  if (m.shape) for (let i = 0; i < m.shape.length; i++) if (m.shape[i]) mix(i), mix(m.shape[i]); // unshaped slugs stay as they were
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'build';
  return base + '_' + (h >>> 0).toString(36).slice(0, 4);
}

// w5b-infra: what a finished model needs, read from its cells (never from the picker, so kept and older builds
// export right): `java` = the oldest Java version that has every block and half block in it, `javaOnly` = it has
// half blocks Bedrock lacks (exported to Bedrock as full blocks), `pack` = the Java data pack format of `java`.
export const JAVA_ONLY_NOTE = 'This build uses concrete or wool slabs and stairs, which only Java 26.x has, so Bedrock gets full blocks there. Pick Bedrock under "Which Minecraft do you play?" for a build made for Bedrock.';
const needsMemo = new WeakMap(); // an export asks several times (file, steps); a model's cells never change
export function modelNeeds(m) {
  if (needsMemo.has(m)) return needsMemo.get(m);
  const { grid, shape } = m, seen = new Set();
  for (let i = 0; i < grid.length; i++) if (grid[i] >= 0) seen.add(shape && shape[i] ? ~grid[i] : grid[i]); // ~b: b as a half block
  let java = '1.20.1', javaOnly = false;
  for (const k of seen) {
    const h = k < 0 ? HALF[~k] : null, since = h ? h.since : BLOCKS[k].since;
    if (!available({ since }, java)) java = since;
    if (h?.javaOnly) javaOnly = true;
  }
  const r = { java, javaOnly, pack: packFormat(java) };
  needsMemo.set(m, r);
  return r;
}
