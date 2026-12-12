// Vanilla Java Edition datapack: structure templates (.nbt) + a function that places them in front of
// the player, front facing them. No mods. Works 1.20.1 through 26.x (both folder layouts shipped).
import { n, encode, gzip, DATA_VERSION } from './nbt.js';
import { zip } from './zip.js';
import { FACINGS, worldOf, tiles, usedBlocks, buildSlug, javaName } from './export-common.js';

// Data pack formats: 15 = 1.20.1 ... 129 = 26.4. Old games read pack_format/supported_formats,
// 1.21.9+ reads min_format/max_format (and requires the old fields too when the range starts below 82).
const PACK_MIN = 15, PACK_MAX = 129;
// /place template has no size cap, but 48 per axis keeps every tile structure-block sized and keeps the
// game's "is this area loaded" check small.
export const JAVA_TILE = [48, 48, 48];
// /place template rotation that turns the model's +x into the player's right and its front (+z) toward them.
const ROT = { n: 'none', s: '180', e: 'clockwise_90', w: 'counterclockwise_90' };

// One structure template (gzipped big-endian NBT) for the box `t` of model `m`.
// clearAir: also write air blocks so whatever was in the box (grass, hills) is replaced.
export function structureNbt(m, t = { o: [0, 0, 0], s: [m.sx, m.sy, m.sz] }, { clearAir = false } = {}) {
  const used = usedBlocks(m), state = new Map(used.map((b, k) => [b.i, k]));
  const pal = used.map(b => {
    const v = { Name: n.str(javaName(b)) }, p = b.states?.java;
    if (p && Object.keys(p).length) v.Properties = n.comp(Object.fromEntries(Object.entries(p).map(([k, x]) => [k, n.str(String(x))])));
    return { v };
  });
  const AIR = pal.length;
  if (clearAir) pal.push({ v: { Name: n.str('minecraft:air') } });
  const [ox, oy, oz] = t.o, [w, h, l] = t.s, cells = [];
  for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) for (let x = 0; x < w; x++) {
    const b = m.grid[((y + oy) * m.sz + z + oz) * m.sx + x + ox];
    if (b >= 0) cells.push(x, y, z, state.get(b)); else if (clearAir) cells.push(x, y, z, AIR);
  }
  function* items() {
    for (let k = 0; k < cells.length; k += 4)
      yield { v: { pos: n.list('int', Int32Array.of(cells[k], cells[k + 1], cells[k + 2])), state: n.int(cells[k + 3]) } };
  }
  const root = n.comp({
    DataVersion: n.int(DATA_VERSION),
    size: n.list('int', Int32Array.of(w, h, l)),
    palette: n.list('comp', pal),
    blocks: n.list('comp', { count: cells.length / 4, items: items() }),
    entities: n.list('comp', []),
  });
  return gzip(encode('', root));
}

// Function text for one facing: place every tile at its rotated spot relative to the player.
function placeFn(m, slug, fc, ts) {
  return ts.map((t, k) => {
    const [dx, dy, dz] = worldOf(m, fc, ...t.o);
    return `place template blockshot:${slug}/t${k} ~${dx} ~${dy} ~${dz} ${ROT[fc]}`;
  }).join('\n') + '\ntag @s add blockshot_placed\n';
}

export async function exportDatapack(m, { name = 'build', clearAir = false } = {}) {
  const slug = buildSlug(m, name), ts = tiles(m.sx, m.sy, m.sz, JAVA_TILE), files = [];
  const nbts = await Promise.all(ts.map(t => structureNbt(m, t, { clearAir })));
  const main = [
    '# Blockshot: builds your photo in front of you, facing you. Run: /function blockshot:' + slug,
    'tag @s remove blockshot_placed',
    ...Object.entries(FACINGS).flatMap(([fc, { yaw }]) => yaw.map(([a, b]) =>
      `execute if entity @s[tag=!blockshot_placed,y_rotation=${a}..${b}] run function blockshot:${slug}/${fc}`)),
    '# no player (console, command block): place as if facing north',
    `execute unless entity @s run function blockshot:${slug}/n`,
    'tag @s remove blockshot_placed',
    `tellraw @s {"text":"Blockshot build placed (${m.sx}x${m.sy}x${m.sz}). Undo is not possible, so use a test world if unsure.","color":"green"}`,
    '',
  ].join('\n');
  // pre-1.21 folder names, then 1.21+ names; each game version only reads its own pair
  for (const [fn, st] of [['functions', 'structures'], ['function', 'structure']]) {
    files.push({ name: `data/blockshot/${fn}/${slug}.mcfunction`, data: main });
    for (const fc of Object.keys(FACINGS)) files.push({ name: `data/blockshot/${fn}/${slug}/${fc}.mcfunction`, data: placeFn(m, slug, fc, ts) });
    nbts.forEach((b, k) => files.push({ name: `data/blockshot/${st}/${slug}/t${k}.nbt`, data: b, store: true }));
  }
  const mcmeta = { pack: {
    description: `Blockshot build ${slug} - run /function blockshot:${slug}`,
    pack_format: PACK_MIN, supported_formats: { min_inclusive: PACK_MIN, max_inclusive: PACK_MAX },
    min_format: PACK_MIN, max_format: PACK_MAX,
  } };
  files.unshift({ name: 'pack.mcmeta', data: JSON.stringify(mcmeta, null, 2) });
  return zip(files);
}

export const datapackInfo = (m, { name = 'build' } = {}) => {
  const slug = buildSlug(m, name);
  return {
    file: `blockshot-${slug}-datapack.zip`,
    command: `/function blockshot:${slug}`,
    steps: [
      'New world: on Create New World, open More > Data Packs and drag the zip in. Turn Allow Commands (cheats) ON.',
      'Existing world: Singleplayer > pick the world > Edit > Open World Folder > open "datapacks" and drop the zip in (don\'t unzip it). Then open the world with cheats on (or Open to LAN > Allow Cheats ON) and type /reload.',
      `Stand where you want it, look that way, and type /function blockshot:${slug}`,
      'It appears 2 blocks in front of you, facing you. Works on Java 1.20.1 and newer, no mods.',
    ],
  };
};
