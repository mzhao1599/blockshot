// No-mod game exports for the note-block machine (redstone.js): Java datapack and Bedrock .mcpack that place it in
// front of the player, start button nearest them, plus .litematic and .schem. Same flows as photo builds.
// The photo exporters write palette blocks only (one state each, no block entities); a machine needs a state per
// cell (repeater facing and delay, note and instrument) and block entities (the sign; Bedrock note pitch), so it
// has its own small writers here, on the shared NBT / zip / placement helpers.
import { n, encode, gzip, DATA_VERSION, packLitematica } from './nbt.js';
import { zip } from './zip.js';
import { FACINGS, worldOf, tiles, dispatcher } from './export-common.js';
import { BEDROCK_BLOCK_VERSION, BEDROCK_TILE } from './export-bedrock.js';
import { JAVA_TILE } from './export-java.js';
import { signLines } from './export-museum.js';

const ROT = { n: 'none', s: '180', e: 'clockwise_90', w: 'counterclockwise_90' }; // copy: export-java.js keeps it private
const PACK_MIN = 15, PACK_MAX = 129;                                             // copy: export-java.js keeps it private

// Slug from the song title + a hash of the machine, so two machines never overwrite each other in one world.
export function machineSlug(m) {
  let h = 0x811c9dc5;
  const mix = s => { for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } };
  mix(`${m.sx},${m.sy},${m.sz},${m.title}|`);
  for (let i = 0; i < m.grid.length; i++) if (m.grid[i] >= 0) mix(i + ':' + JSON.stringify(m.blocks[m.grid[i]].java) + ';');
  const base = String(m.title).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'song';
  return 'song_' + base + '_' + (h >>> 0).toString(36).slice(0, 4);
}
const lines = m => ['Press to play:', ...signLines(m.title || 'Song')].slice(0, 4);
const props = p => n.comp(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, n.str(String(v))])));
const javaState = b => { const v = { Name: n.str(b.java.name) }; if (Object.keys(b.java.props).length) v.Properties = props(b.java.props); return v; };
// Java sign block entity in the 1.20.1 form (DataVersion 3465); newer games upgrade the JSON text on load
const javaSign = (m, id = true) => {
  const text = l => n.comp({ color: n.str('black'), has_glowing_text: n.byte(0), messages: n.list('str', [0, 1, 2, 3].map(k => ({ v: JSON.stringify({ text: l[k] ?? '' }) }))) });
  return { ...(id ? { id: n.str('minecraft:sign') } : {}), front_text: text(lines(m)), back_text: text([]), is_waxed: n.byte(1) };
};
const at = (m, x, y, z) => m.grid[(y * m.sz + z) * m.sx + x];

// ---------- Java ----------
export function machineStructure(m, t = { o: [0, 0, 0], s: [m.sx, m.sy, m.sz] }) {
  const [ox, oy, oz] = t.o, [w, h, l] = t.s, used = new Map(), pal = [], blocks = [];
  for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) for (let x = 0; x < w; x++) {
    const b = at(m, x + ox, y + oy, z + oz);
    if (b < 0) continue;
    if (!used.has(b)) { used.set(b, pal.length); pal.push({ v: javaState(m.blocks[b]) }); }
    const v = { pos: n.list('int', Int32Array.of(x, y, z)), state: n.int(used.get(b)) };
    if (m.blocks[b].kind === 'sign') v.nbt = n.comp(javaSign(m));
    blocks.push({ v });
  }
  return gzip(encode('', n.comp({
    DataVersion: n.int(DATA_VERSION), size: n.list('int', Int32Array.of(w, h, l)),
    palette: n.list('comp', pal), blocks: n.list('comp', blocks), entities: n.list('comp', []),
  })));
}

export async function exportMachineDatapack(m) {
  const slug = machineSlug(m), ts = tiles(m.sx, m.sy, m.sz, JAVA_TILE), nbts = [];
  for (const t of ts) nbts.push(await machineStructure(m, t));
  const main = dispatcher({
    header: `# Blockshot song machine: builds it in front of you, start button nearest you. Run: /function blockshot:${slug}`,
    sel: (a, b) => `y_rotation=${a}..${b}`, call: fc => `blockshot:${slug}/${fc}`,
    tell: `tellraw @s {"text":"Blockshot song machine placed (${m.sx}x${m.sy}x${m.sz}). Press the button on the near left to play.","color":"green"}`,
  });
  const mcmeta = { pack: { description: `Blockshot song machine ${slug} - run /function blockshot:${slug}`,
    pack_format: PACK_MIN, supported_formats: { min_inclusive: PACK_MIN, max_inclusive: PACK_MAX }, min_format: PACK_MIN, max_format: PACK_MAX } };
  const files = [{ name: 'pack.mcmeta', data: JSON.stringify(mcmeta, null, 2) }];
  for (const [fn, st] of [['functions', 'structures'], ['function', 'structure']]) { // pre-1.21, then 1.21+
    files.push({ name: `data/blockshot/${fn}/${slug}.mcfunction`, data: main });
    for (const fc of Object.keys(FACINGS)) files.push({ name: `data/blockshot/${fn}/${slug}/${fc}.mcfunction`,
      data: ts.map((t, k) => `place template blockshot:${slug}/t${k} ~${worldOf(m, fc, ...t.o).join(' ~')} ${ROT[fc]}`).join('\n') + '\ntag @s add blockshot_placed\n' });
    nbts.forEach((b, k) => files.push({ name: `data/blockshot/${st}/${slug}/t${k}.nbt`, data: b, store: true }));
  }
  return zip(files);
}

// ---------- Bedrock ----------
// Model direction -> world direction for a player facing fc (model +x -> their right, model +z -> toward them).
const DV = { e: [1, 0], w: [-1, 0], s: [0, 1], n: [0, -1] };
const turn = (dir, fc) => {
  const { f, r } = FACINGS[fc], [dx, dz] = DV[dir], v = [dx * r[0] - dz * f[0], dx * r[1] - dz * f[1]];
  return Object.keys(DV).find(k => DV[k][0] === v[0] && DV[k][1] === v[1]);
};
const BED_DIR = { s: 0, w: 1, n: 2, e: 3 }, NAME = { s: 'south', w: 'west', n: 'north', e: 'east' };
const SIGN_DIR = { n: 0, s: 8, e: 4, w: 12 }; // sign facing a player who looks this way (0 = text faces south)
export function bedrockStatesFor(b, fc) {
  const s = { ...b.bedrock.states };
  if (b.kind === 'repeater') { const d = turn(b.from, fc); s.direction = BED_DIR[d]; s['minecraft:cardinal_direction'] = NAME[d]; }
  if (b.kind === 'sign') s.ground_sign_direction = SIGN_DIR[fc];
  return s;
}
const tagOf = v => typeof v === 'boolean' ? n.byte(v ? 1 : 0) : typeof v === 'number' ? n.int(v) : n.str(String(v));

// The machine turned for a player facing fc: cells in their frame + the min corner offset from their block.
export function facingCells(m, fc) {
  const cells = [];
  for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = at(m, x, y, z);
    if (b >= 0) cells.push({ p: worldOf(m, fc, x, y, z), b });
  }
  const min = [0, 2].map(k => Math.min(...cells.map(c => c.p[k])));
  const max = [0, 2].map(k => Math.max(...cells.map(c => c.p[k])));
  return { cells, min: [min[0], 0, min[1]], size: [max[0] - min[0] + 1, m.sy, max[1] - min[1] + 1] };
}

// One .mcstructure for box t of a turned machine. Note blocks carry their pitch in a "Music" block entity
// (Bedrock's noteblock has no states), the sign its text; both go in block_position_data keyed by cell index.
export function machineMcstructure(m, fc, F = facingCells(m, fc), t = { o: [0, 0, 0], s: F.size }) {
  const [w, h, l] = t.s, vol = w * h * l, layer0 = new Int32Array(vol).fill(-1), layer1 = new Int32Array(vol).fill(-1);
  const pal = [], used = new Map(), pos = {};
  for (const { p, b } of F.cells) {
    const x = p[0] - F.min[0] - t.o[0], y = p[1] - t.o[1], z = p[2] - F.min[2] - t.o[2];
    if (x < 0 || y < 0 || z < 0 || x >= w || y >= h || z >= l) continue;
    const B = m.blocks[b], st = bedrockStatesFor(B, fc), key = B.bedrock.name + JSON.stringify(st);
    if (!used.has(key)) { used.set(key, pal.length); pal.push({ v: { name: n.str(B.bedrock.name), states: n.comp(Object.fromEntries(Object.entries(st).map(([k, v]) => [k, tagOf(v)]))), version: n.int(BEDROCK_BLOCK_VERSION) } }); }
    const i = (x * h + y) * l + z;
    layer0[i] = used.get(key);
    const ent = { isMovable: n.byte(1), x: n.int(x), y: n.int(y), z: n.int(z) };
    if (B.kind === 'note') pos[i] = n.comp({ block_entity_data: n.comp({ id: n.str('Music'), note: n.byte(B.note), powered: n.byte(0), ...ent }) });
    if (B.kind === 'sign') {
      const text = s => n.comp({ Text: n.str(s), TextOwner: n.str(''), SignTextColor: n.int(-16777216), IgnoreLighting: n.byte(0), HideGlowOutline: n.byte(0), PersistFormatting: n.byte(1) });
      pos[i] = n.comp({ block_entity_data: n.comp({ id: n.str('Sign'), ...ent, FrontText: text(lines(m).join('\n')), BackText: text(''), IsWaxed: n.byte(1) }) });
    }
  }
  return encode('', n.comp({
    format_version: n.int(1), size: n.list('int', Int32Array.of(w, h, l)),
    structure: n.comp({
      block_indices: n.list('list', [{ of: 'int', v: layer0 }, { of: 'int', v: layer1 }]),
      entities: n.list('comp', []),
      palette: n.comp({ default: n.comp({ block_palette: n.list('comp', pal), block_position_data: n.comp(pos) }) }),
    }),
    structure_world_origin: n.list('int', Int32Array.of(0, 0, 0)),
  }), true);
}

export async function exportMachineMcpack(m) {
  const slug = machineSlug(m);
  const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
  const manifest = { format_version: 2,
    header: { name: `Blockshot song: ${m.title}`, description: `Note-block machine ${m.sx}x${m.sy}x${m.sz}. Type /function blockshot/${slug}`, uuid: uuid(), version: [1, 0, 0], min_engine_version: [1, 21, 0] },
    modules: [{ type: 'data', uuid: uuid(), version: [1, 0, 0] }] };
  const main = dispatcher({
    header: `# Blockshot song machine: builds it in front of you, start button nearest you. Run: /function blockshot/${slug}`,
    sel: (a, b) => `rym=${a},ry=${b}`, call: fc => `blockshot/${slug}/${fc}`,
    tell: `tellraw @s {"rawtext":[{"text":"§aBlockshot song machine placed (${m.sx}x${m.sy}x${m.sz}). Press the button on the near left to play."}]}`,
  });
  const files = [{ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) }, { name: `functions/blockshot/${slug}.mcfunction`, data: main }];
  for (const fc of Object.keys(FACINGS)) {
    const F = facingCells(m, fc), out = [];
    tiles(...F.size, BEDROCK_TILE).forEach((t, k) => {
      const id = `${slug}_${fc}${k}`;
      files.push({ name: `structures/blockshot/${id}.mcstructure`, data: machineMcstructure(m, fc, F, t) });
      out.push(`structure load "blockshot:${id}" ~${F.min[0] + t.o[0]} ~${t.o[1]} ~${F.min[2] + t.o[2]}`);
    });
    files.push({ name: `functions/blockshot/${slug}/${fc}.mcfunction`, data: out.join('\n') + '\ntag @s add blockshot_placed\n' });
  }
  return zip(files);
}

// ---------- .litematic and .schem (front faces south, like photo builds) ----------
export function machineLitematic(m) {
  const ids = [...new Set([...m.grid].filter(b => b >= 0))].sort((a, b) => a - b), map = new Map(ids.map((b, k) => [b, k + 1]));
  const vals = Uint32Array.from(m.grid, b => b >= 0 ? map.get(b) : 0), vol = m.sx * m.sy * m.sz;
  const xyz = (x, y, z) => n.comp({ x: n.int(x), y: n.int(y), z: n.int(z) }), now = Date.now(), total = vals.reduce((s, v) => s + (v ? 1 : 0), 0);
  const tes = [];
  m.grid.forEach((b, p) => { if (b >= 0 && m.blocks[b].kind === 'sign') { const x = p % m.sx, z = Math.floor(p / m.sx) % m.sz, y = Math.floor(p / m.sx / m.sz); tes.push({ v: { ...javaSign(m, true), x: n.int(x), y: n.int(y), z: n.int(z) } }); } });
  return gzip(encode('', n.comp({
    MinecraftDataVersion: n.int(DATA_VERSION), Version: n.int(6), SubVersion: n.int(1),
    Metadata: n.comp({ Name: n.str(`Song: ${m.title}`), Author: n.str('Blockshot'), Description: n.str('Note-block machine made with Blockshot'),
      RegionCount: n.int(1), TotalBlocks: n.int(total), TotalVolume: n.int(vol), TimeCreated: n.long(now), TimeModified: n.long(now), EnclosingSize: xyz(m.sx, m.sy, m.sz) }),
    Regions: n.comp({ Main: n.comp({
      Position: xyz(0, 0, 0), Size: xyz(m.sx, m.sy, m.sz),
      BlockStatePalette: n.list('comp', [{ v: { Name: n.str('minecraft:air') } }, ...ids.map(b => ({ v: javaState(m.blocks[b]) }))]),
      BlockStates: n.longs([...packLitematica(vals, ids.length + 1)]),
      TileEntities: n.list('comp', tes), Entities: n.list('comp', []), PendingBlockTicks: n.list('comp', []), PendingFluidTicks: n.list('comp', []),
    }) }),
  })));
}

export function machineSchem(m) {
  const ids = [...new Set([...m.grid].filter(b => b >= 0))].sort((a, b) => a - b), map = new Map(ids.map((b, k) => [b, k + 1]));
  const pal = { 'minecraft:air': n.int(0) };
  for (const b of ids) { const B = m.blocks[b].java, p = Object.entries(B.props).map(([k, v]) => `${k}=${v}`).join(','); pal[B.name + (p ? `[${p}]` : '')] = n.int(map.get(b)); }
  const data = [], ents = [];
  m.grid.forEach((b, p) => {
    let v = b >= 0 ? map.get(b) : 0;
    while (v >= 0x80) { data.push((v & 0x7f) | 0x80); v >>>= 7; }
    data.push(v);
    if (b >= 0 && m.blocks[b].kind === 'sign') ents.push({ v: { Id: n.str('minecraft:sign'), Pos: n.ints([p % m.sx, Math.floor(p / m.sx / m.sz), Math.floor(p / m.sx) % m.sz]), ...javaSign(m, false) } });
  });
  return gzip(encode('Schematic', n.comp({
    Version: n.int(2), DataVersion: n.int(DATA_VERSION), Width: n.short(m.sx), Height: n.short(m.sy), Length: n.short(m.sz),
    Offset: n.ints([0, 0, 0]), PaletteMax: n.int(ids.length + 1), Palette: n.comp(pal),
    BlockData: n.bytes(Int8Array.from(data, x => (x << 24) >> 24)), BlockEntities: n.list('comp', ents),
  })));
}

// ---------- install steps ----------
export const machineInfo = m => {
  const slug = machineSlug(m);
  return {
    java: { file: `blockshot-${slug}-datapack.zip`, command: `/function blockshot:${slug}`, steps: [
      'New world: on Create New World, open More > Data Packs and drag the zip in. Turn Allow Commands (cheats) ON.',
      'Existing world: Singleplayer > pick the world > Edit > Open World Folder > open "datapacks" and drop the zip in (don\'t unzip it). Then open the world with cheats on and type /reload.',
      `Stand on flat open ground, look the way you want it, and type /function blockshot:${slug}`,
      'Press the button on the start block (near left, by the sign). The song plays once; press again to replay. Stay close: the far end must be in loaded chunks.',
    ] },
    bedrock: { file: `blockshot-${slug}.mcpack`, command: `/function blockshot/${slug}`, steps: [
      'Open the .mcpack file (tap it on a phone or tablet, double-click on Windows). Minecraft opens and says the import worked.',
      `Edit your world (or create one): Behavior Packs > Available > activate "Blockshot song: ${m.title}". In Game settings turn Cheats ON.`,
      `Stand on flat open ground, look the way you want it, and type /function blockshot/${slug}`,
      'Press the button on the start block (near left, by the sign). Stay close: Bedrock only runs redstone near you (simulation distance).',
    ] },
  };
};
