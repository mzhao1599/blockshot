// Shared pieces for the no-mod game exports (Java datapack, Bedrock .mcstructure/.mcpack).
// Voxel model: { sx, sy, sz, grid: Int16Array, index (y*sz + z)*sx + x, -1 = air }. Front faces +Z (south).
import { BLOCKS } from './core.js';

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
// and `slot`, a lookup from grid value to position in `blocks`.
export function usedBlocks(m) {
  const seen = new Uint8Array(BLOCKS.length);
  for (let i = 0; i < m.grid.length; i++) if (m.grid[i] >= 0) seen[m.grid[i]] = 1;
  const blocks = [], slot = new Int32Array(BLOCKS.length).fill(-1);
  seen.forEach((s, i) => { if (s) { slot[i] = blocks.length; blocks.push(BLOCKS[i]); } });
  return { blocks, slot };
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
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'build';
  return base + '_' + (h >>> 0).toString(36).slice(0, 4);
}
