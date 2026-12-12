// Bedrock Edition: .mcstructure (little-endian NBT, uncompressed) and a .mcpack behavior pack whose function
// loads the build in front of the player, front facing them. Phones, Windows; no add-ons store needed.
import { n, encode } from './nbt.js';
import { zip } from './zip.js';
import { FACINGS, worldOf, tiles, usedBlocks, buildSlug, bedrockName } from './export-common.js';

// Block-state version written into each palette entry: 1.21.60.33 as (major<<24)|(minor<<16)|(patch<<8)|rev.
// The game upgrades entries written for an older version; ids here are the flattened (1.21+) ones.
export const BEDROCK_BLOCK_VERSION = 18168865;
// Structure block / save limit is 64 x 384 x 64; tiles stay inside the older 64 x 256 x 64 to be safe.
export const BEDROCK_TILE = [64, 256, 64];

const tagOf = v => typeof v === 'boolean' ? n.byte(v ? 1 : 0) : typeof v === 'number' ? n.int(v) : n.str(String(v));

// .mcstructure bytes for the box `t` of model `m` (core layout). Index order: z fastest, then y, then x.
// clearAir: also write air so the box is emptied; otherwise empty cells are structure void (-1, leave as is).
export function mcstructureBytes(m, t = { o: [0, 0, 0], s: [m.sx, m.sy, m.sz] }, { clearAir = false } = {}) {
  const used = usedBlocks(m), idx = new Map(used.map((b, k) => [b.i, k]));
  const pal = used.map(b => ({ v: {
    name: n.str(bedrockName(b)),
    states: n.comp(Object.fromEntries(Object.entries(b.states?.bedrock ?? {}).map(([k, v]) => [k, tagOf(v)]))),
    version: n.int(BEDROCK_BLOCK_VERSION),
  } }));
  const AIR = clearAir ? pal.push({ v: { name: n.str('minecraft:air'), states: n.comp({}), version: n.int(BEDROCK_BLOCK_VERSION) } }) - 1 : -1;
  const [ox, oy, oz] = t.o, [w, h, l] = t.s, vol = w * h * l;
  const layer0 = new Int32Array(vol), layer1 = new Int32Array(vol).fill(-1);
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) {
    const b = m.grid[((y + oy) * m.sz + z + oz) * m.sx + x + ox];
    layer0[(x * h + y) * l + z] = b >= 0 ? idx.get(b) : AIR;
  }
  const root = n.comp({
    format_version: n.int(1),
    size: n.list('int', Int32Array.of(w, h, l)),
    structure: n.comp({
      block_indices: n.list('list', [{ of: 'int', v: layer0 }, { of: 'int', v: layer1 }]),
      entities: n.list('comp', []),
      palette: n.comp({ default: n.comp({ block_palette: n.list('comp', pal), block_position_data: n.comp({}) }) }),
    }),
    structure_world_origin: n.list('int', Int32Array.of(0, 0, 0)),
  });
  return encode('', root, true);
}

// Whole build as one structure, front facing +Z (south), for a structure block's Import.
export async function exportMcstructure(m, opts = {}) { return mcstructureBytes(m, undefined, opts); }

// The build turned to face a player looking `fc`, in that player's frame: a core-layout model plus the
// offset of its min corner from the player's block. Pre-rotating avoids /structure load's rotation pivot.
export function facingModel(m, fc) {
  const c = [];
  for (const x of [0, m.sx - 1]) for (const z of [0, m.sz - 1]) c.push(worldOf(m, fc, x, 0, z));
  const min = [Math.min(...c.map(p => p[0])), 0, Math.min(...c.map(p => p[2]))];
  const sx = Math.max(...c.map(p => p[0])) - min[0] + 1, sz = Math.max(...c.map(p => p[2])) - min[2] + 1, sy = m.sy;
  const grid = new Int16Array(sx * sy * sz).fill(-1);
  for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = m.grid[(y * m.sz + z) * m.sx + x];
    if (b < 0) continue;
    const [wx, , wz] = worldOf(m, fc, x, y, z);
    grid[(y * sz + wz - min[2]) * sx + wx - min[0]] = b;
  }
  return { sx, sy, sz, grid, min };
}

export async function exportMcpack(m, { name = 'build', clearAir = false } = {}) {
  const slug = buildSlug(m, name), files = [];
  const uuid = () => crypto.randomUUID(); // fresh every export, or the game refuses a re-import
  const main = [
    `# Blockshot: builds your photo in front of you, facing you. Run: /function blockshot/${slug}`,
    'tag @s remove blockshot_placed',
    ...Object.entries(FACINGS).flatMap(([fc, { yaw }]) => yaw.map(([a, b]) =>
      `execute if entity @s[tag=!blockshot_placed,rym=${a},ry=${b}] run function blockshot/${slug}/${fc}`)),
    `execute unless entity @s run function blockshot/${slug}/n`,
    'tag @s remove blockshot_placed',
    `tellraw @s {"rawtext":[{"text":"§aBlockshot build placed (${m.sx}x${m.sy}x${m.sz})."}]}`,
    '',
  ].join('\n');
  files.push({ name: `functions/blockshot/${slug}.mcfunction`, data: main });
  for (const fc of Object.keys(FACINGS)) {
    const fm = facingModel(m, fc), lines = [];
    tiles(fm.sx, fm.sy, fm.sz, BEDROCK_TILE).forEach((t, k) => {
      const id = `${slug}_${fc}${k}`;
      files.push({ name: `structures/blockshot/${id}.mcstructure`, data: mcstructureBytes(fm, t, { clearAir }) });
      lines.push(`structure load "blockshot:${id}" ~${fm.min[0] + t.o[0]} ~${fm.min[1] + t.o[1]} ~${fm.min[2] + t.o[2]}`);
    });
    files.push({ name: `functions/blockshot/${slug}/${fc}.mcfunction`, data: lines.join('\n') + '\ntag @s add blockshot_placed\n' });
  }
  const manifest = {
    format_version: 2,
    header: { name: `Blockshot: ${name}`, description: `Photo build ${m.sx}x${m.sy}x${m.sz}. Type /function blockshot/${slug}`,
      uuid: uuid(), version: [1, 0, 0], min_engine_version: [1, 21, 0] },
    modules: [{ type: 'data', uuid: uuid(), version: [1, 0, 0] }],
  };
  files.unshift({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) });
  return zip(files);
}

export const mcpackInfo = (m, { name = 'build' } = {}) => {
  const slug = buildSlug(m, name);
  return {
    file: `blockshot-${slug}.mcpack`,
    command: `/function blockshot/${slug}`,
    steps: [
      'Open the .mcpack file (tap it on a phone or tablet, double-click on Windows). Minecraft opens and says the import worked.',
      `Edit your world (or create one): Behavior Packs > Available > activate "Blockshot: ${name}". In Game settings turn Cheats ON.`,
      `In the world, stand where you want it, look that way, and type /function blockshot/${slug}`,
      'Xbox, PlayStation and Switch can\'t open pack files. Import it on a phone or PC, then play that world on a Realm.',
    ],
  };
};

export const mcstructureInfo = m => ({
  file: `blockshot-${m.sx}x${m.sy}x${m.sz}.mcstructure`,
  steps: [
    'Windows Bedrock with cheats on: type /give @s structure_block and place it.',
    'Set the structure block to Load, press Import, pick this file, then press Load.',
    m.sx > 64 || m.sz > 64 || m.sy > 384
      ? 'This build is bigger than a structure block can show (64 x 384 x 64). Use the .mcpack instead.'
      : 'The build faces south (+Z). For phones, or to have it face you, use the .mcpack instead.',
  ],
});
