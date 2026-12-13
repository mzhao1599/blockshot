// Writes the Bedrock map-art test (test/game-bedrock-map.sh): what to build in each 128 x 128 map square, and
// the 128 x 128 colors a map of that square must show if Bedrock draws maps like Java (mapcolors.js, from the Java
// game's code). Squares (Java's map grid, x/z = -64 + 128k; the test reads the real grid back from the maps):
//   calib   every palette block at all 3 shades (block raised 1 = HIGH, level = NORMAL, lowered = LOW)
//   flat    mapart.js flat 1x1 map art of the photo, structure-loaded with its reference row just north
//   stair   mapart.js staircase 1x1 (up to 41 tall)
//   s2x2_*  mapart.js staircase 2x2 (4 maps)
// The expected colors are worked out here from the world as built (top block, height vs the block to the north,
// Java's map colors), not from mapart.js's own bytes; the test also checks that mapart.js's bytes say the same.
// BS_MUTATE=1 plants a fault: the stair build is loaded 1 block east of the grid (its map must then differ).
// usage: node test/make-bedrock-map.mjs <outdir> [photo.rgba:w:h]
//   -> <outdir>/structures/*.mcstructure, calib.mcfunction, place.txt (console commands), expect.json
import { BLOCKS, PALETTES } from '../core.js';
import { buildMode } from '../modes.js';
import { mapPixels, TILE } from '../mapart.js';
import { MAP_SHADES, BLOCK_MAP_COLOR } from '../mapcolors.js';
import { mcstructureBytes, BEDROCK_TILE } from '../export-bedrock.js';
import { tiles, usedBlocks, bedrockName, bedrockStates } from '../export-common.js';
import { writeFileSync, mkdirSync, readFileSync } from 'fs';

const out = process.argv[2], Y = -60; // Bedrock superflat: grass top at -61, feet at -60
mkdirSync(`${out}/structures`, { recursive: true });
let src;
if (process.argv[3]) {
  const [f, w, h] = process.argv[3].split(':');
  src = { rgba: new Uint8ClampedArray(readFileSync(f)), w: +w, h: +h };
} else { // test card
  const w = 256, h = 256, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set([x, y, (x * y) & 255, 255], (y * w + x) * 4);
  src = { rgba, w, h };
}
function sample(w, h) { // nearest-neighbour cover crop
  const k = Math.max(w / src.w, h / src.h), ox = (src.w * k - w) / 2, oy = (src.h * k - h) / 2, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(src.w - 1, Math.floor((x + ox) / k)), sy = Math.min(src.h - 1, Math.floor((y + oy) / k)), q = (sy * src.w + sx) * 4;
    rgba.set(src.rgba.subarray(q, q + 4), (y * w + x) * 4);
  }
  return rgba;
}
const state = b => { const s = bedrockStates(b); const e = Object.entries(s);
  return bedrockName(b) + (e.length ? ' [' + e.map(([k, v]) => `"${k}"=${typeof v === 'string' ? `"${v}"` : v}`).join(',') + ']' : ''); };

// the world as built: column top (y, block index or 'grass')
const world = new Map(), key = (x, z) => x + ',' + z;
const top = (x, z) => world.get(key(x, z)) || [Y - 1, 'grass'];
const GRASS_COLOR = 1; // Java grass_block -> MapColor.GRASS
const colorOf = b => b === 'grass' ? GRASS_COLOR : BLOCK_MAP_COLOR[BLOCKS[b].id];

const place = [], calib = [], squares = [];
// calib: palette block b at column x0 + b % 128, band j = b / 128 rows z0+4+40j .. +3: ref, HIGH, NORMAL, LOW
const ALL = BLOCKS.map((b, i) => i).filter(i => BLOCK_MAP_COLOR[BLOCKS[i].id]);
{
  const x0 = -64, z0 = -64;
  ALL.forEach((b, n) => {
    const x = x0 + n % TILE, z = z0 + 4 + 40 * Math.floor(n / TILE);
    [[0, 0], [1, 1], [2, 1], [3, 0]].forEach(([dz, dy]) => { world.set(key(x, z + dz), [Y + dy, b]); calib.push(`setblock ${x} ${Y + dy} ${z + dz} ${state(BLOCKS[b])}`); });
  });
  squares.push({ name: 'calib', x0, z0 });
}
const maps = {};
for (const [name, tx, ty, stair, x0, z0] of [['flat', 1, 1, false, 64, -64], ['stair', 1, 1, true, 192, -64], ['s2x2', 2, 2, true, -64, 192]]) {
  const w = TILE * tx, h = TILE * ty;
  const { model: m, map } = buildMode('map', { rgba: sample(w, h), w, h, opts: { palette: 'cheap', dither: 0.6, stair } });
  maps[name] = { map: [...map], w, h };
  const shift = process.env.BS_MUTATE && name === 'stair' ? 1 : 0;
  for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = m.grid[(y * m.sz + z) * m.sx + x];
    if (b >= 0) world.set(key(x0 + x, z0 - 1 + z), [Y + y, b]); // model z = 0 is the reference row north of the map
  }
  const used = usedBlocks(m);
  tiles(m.sx, m.sy, m.sz, BEDROCK_TILE).forEach((t, k) => {
    writeFileSync(`${out}/structures/${name}_${k}.mcstructure`, mcstructureBytes(m, t, { used }));
    place.push(`structure load bscheck:${name}_${k} ${x0 + t.o[0] + shift} ${Y + t.o[1]} ${z0 - 1 + t.o[2]}`);
  });
  for (let j = 0; j < ty; j++) for (let i = 0; i < tx; i++) squares.push({ name: tx * ty > 1 ? `${name}_${i}${j}` : name, x0: x0 + TILE * i, z0: z0 + TILE * j, of: name, i, j });
}
// what a Java-rule map of each square shows: top block's map color, shade by height vs the block to the north
for (const s of squares) {
  s.expect = [];
  for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) {
    const [h, b] = top(s.x0 + i, s.z0 + j), [hn] = top(s.x0 + i, s.z0 + j - 1);
    s.expect.push(MAP_SHADES[colorOf(b)][h > hn ? 2 : h < hn ? 0 : 1]);
  }
  if (s.of) { // mapart.js's own prediction for this map, which must agree
    const M = maps[s.of], px = mapPixels(Uint8Array.from(M.map)), pred = [];
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) { const p = ((s.j * TILE + j) * M.w + s.i * TILE + i) * 4; pred.push(px[p] << 16 | px[p + 1] << 8 | px[p + 2]); }
    s.mapart_agrees = pred.every((v, k) => v === s.expect[k]);
  }
}
const calibBlocks = ALL.map((b, n) => [BLOCKS[b].id, bedrockName(BLOCKS[b]), BLOCK_MAP_COLOR[BLOCKS[b].id], -64 + n % TILE, -64 + 4 + 40 * Math.floor(n / TILE)]);
writeFileSync(`${out}/calib.mcfunction`, calib.join('\n') + '\n');
writeFileSync(`${out}/place.txt`, place.join('\n') + '\n');
writeFileSync(`${out}/expect.json`, JSON.stringify({ squares, calib: calibBlocks }));
console.log(JSON.stringify({ calib: ALL.length, squares: squares.map(s => [s.name, s.x0, s.z0, s.mapart_agrees]), structures: place.length }));
