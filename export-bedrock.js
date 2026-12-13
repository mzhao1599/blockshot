// Bedrock Edition: .mcstructure (little-endian NBT, uncompressed) and a .mcpack behavior pack whose function
// loads the build in front of the player, front facing them. Phones, Windows; no add-ons store needed.
import { n, encode } from './nbt.js';
import { zip } from './zip.js';
import { FACINGS, worldOf, tiles, usedBlocks, buildSlug, bedrockState, dispatcher, modelNeeds, JAVA_ONLY_NOTE } from './export-common.js';
import { rotateShape } from './shapes.js';

// Block-state version written into each palette entry: 1.21.60.33 as (major<<24)|(minor<<16)|(patch<<8)|rev.
// The game upgrades entries written for an older version; ids here are the flattened (1.21+) ones.
export const BEDROCK_BLOCK_VERSION = 18168865;
// Structure block / save limit is 64 x 384 x 64; tiles stay inside the older 64 x 256 x 64 to be safe.
export const BEDROCK_TILE = [64, 256, 64];

const tagOf = v => typeof v === 'boolean' ? n.byte(v ? 1 : 0) : typeof v === 'number' ? n.int(v) : n.str(String(v));

// .mcstructure bytes for the box `t` of model `m` (core layout). Index order: z fastest, then y, then x.
// clearAir: also write air so the box is emptied; otherwise empty cells are structure void (-1, leave as is).
export function mcstructureBytes(m, t = { o: [0, 0, 0], s: [m.sx, m.sy, m.sz] }, { clearAir = false, used = usedBlocks(m), quarter = false } = {}) {
  const pal = used.states.map(([b, s]) => {
    const st = bedrockState(b, s, quarter);
    return { v: {
      name: n.str(st.name),
      states: n.comp(Object.fromEntries(Object.entries(st.states).map(([k, v]) => [k, tagOf(v)]))),
      version: n.int(BEDROCK_BLOCK_VERSION),
    } };
  });
  const AIR = clearAir ? pal.push({ v: { name: n.str('minecraft:air'), states: n.comp({}), version: n.int(BEDROCK_BLOCK_VERSION) } }) - 1 : -1;
  const [ox, oy, oz] = t.o, [w, h, l] = t.s, vol = w * h * l;
  const layer0 = new Int32Array(vol), layer1 = new Int32Array(vol).fill(-1);
  for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) for (let x = 0; x < w; x++) {
    const i = ((y + oy) * m.sz + z + oz) * m.sx + x + ox;
    layer0[(x * h + y) * l + z] = m.grid[i] >= 0 ? used.at(m.grid[i], m.shape ? m.shape[i] : 0) : AIR;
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
// Half blocks (shape) turn with it: facing n, e, s, w is 0..3 quarter turns clockwise.
const TURNS = { n: 0, e: 1, s: 2, w: 3 };
export function facingModel(m, fc) {
  const c = [];
  for (const x of [0, m.sx - 1]) for (const z of [0, m.sz - 1]) c.push(worldOf(m, fc, x, 0, z));
  const min = [Math.min(...c.map(p => p[0])), 0, Math.min(...c.map(p => p[2]))];
  const sx = Math.max(...c.map(p => p[0])) - min[0] + 1, sz = Math.max(...c.map(p => p[2])) - min[2] + 1, sy = m.sy;
  const grid = new Int16Array(sx * sy * sz).fill(-1), shape = m.shape && new Uint8Array(grid.length);
  for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const i = (y * m.sz + z) * m.sx + x, b = m.grid[i];
    if (b < 0) continue;
    const [wx, , wz] = worldOf(m, fc, x, y, z), j = (y * sz + wz - min[2]) * sx + wx - min[0];
    grid[j] = b;
    if (shape) shape[j] = rotateShape(m.shape[i], TURNS[fc]);
  }
  return shape ? { sx, sy, sz, grid, shape, min } : { sx, sy, sz, grid, min };
}

export async function exportMcpack(m, { name = 'build', clearAir = false } = {}) {
  const slug = buildSlug(m, name);
  // fresh every export, or the game refuses a re-import (getRandomValues also works on plain-http pages)
  const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
  const manifest = {
    format_version: 2,
    header: { name: `Blockshot: ${name}`, description: `Photo build ${m.sx}x${m.sy}x${m.sz}. Type /function blockshot/${slug}`,
      uuid: uuid(), version: [1, 0, 0], min_engine_version: [1, 21, 0] },
    modules: [{ type: 'data', uuid: uuid(), version: [1, 0, 0] }],
  };
  const main = dispatcher({
    header: `# Blockshot: builds your photo in front of you, facing you. Run: /function blockshot/${slug}`,
    sel: (a, b) => `rym=${a},ry=${b}`, call: fc => `blockshot/${slug}/${fc}`,
    tell: `tellraw @s {"rawtext":[{"text":"§aBlockshot build placed (${m.sx}x${m.sy}x${m.sz})."}]}`,
  });
  const files = [{ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) }];
  files.push({ name: `functions/blockshot/${slug}.mcfunction`, data: main });
  for (const fc of Object.keys(FACINGS)) {
    const fm = facingModel(m, fc), lines = [], used = usedBlocks(fm); // per facing: stairs turn with the build
    tiles(fm.sx, fm.sy, fm.sz, BEDROCK_TILE).forEach((t, k) => {
      const id = `${slug}_${fc}${k}`;
      files.push({ name: `structures/blockshot/${id}.mcstructure`, data: mcstructureBytes(fm, t, { clearAir, used, quarter: fc === 'e' || fc === 'w' }) });
      lines.push(`structure load "blockshot:${id}" ~${fm.min[0] + t.o[0]} ~${fm.min[1] + t.o[1]} ~${fm.min[2] + t.o[2]}`);
    });
    files.push({ name: `functions/blockshot/${slug}/${fc}.mcfunction`, data: lines.join('\n') + '\ntag @s add blockshot_placed\n' });
  }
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
      ...modelNeeds(m).javaOnly ? [JAVA_ONLY_NOTE] : [],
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
    ...modelNeeds(m).javaOnly ? [JAVA_ONLY_NOTE] : [],
  ],
});
