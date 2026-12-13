// Museum: several builds in one no-mod download. Each build stands on a polished andesite pedestal with an
// oak sign carrying its title in front; the pedestals stand in rows in front of the player (front row nearest),
// fronts facing them. Java datapack and Bedrock .mcpack, the same flow as single builds.
// Builds go through the single-build exporters' own functions (structureNbt / facingModel + mcstructureBytes),
// so model fields this file doesn't know (e.g. a per-cell shape array) reach them untouched.
import { BLOCKS } from './core.js';
import { n, encode, gzip, DATA_VERSION } from './nbt.js';
import { zip } from './zip.js';
import { FACINGS, GAP, worldOf, tiles, usedBlocks, buildSlug, dispatcher, modelNeeds, JAVA_ONLY_NOTE } from './export-common.js';
import { structureNbt, JAVA_TILE, packMeta } from './export-java.js';
import { facingModel, mcstructureBytes, BEDROCK_TILE, BEDROCK_BLOCK_VERSION } from './export-bedrock.js';

export const MUSEUM_MAX_ITEMS = 12;
export const MUSEUM_MAX_BLOCKS = 1_000_000;
// Hall size limit. /place and /structure load skip chunks that aren't loaded, so the museum loads its own area first
// (Java /forceload, Bedrock /tickingarea) and says if any piece still failed; the limit keeps that area small.
export const HALL_MAX_W = 200, HALL_MAX_D = 150;
export const GAP_X = 3, AISLE = 4; // between pedestals in a row; between rows
const STONE = 'polished_andesite';
const SIGN_DIR = { n: 0, s: 8, e: 4, w: 12 }; // sign rotation that faces a player looking this way (0 = text faces south)
const ROT = { n: 'none', s: '180', e: 'clockwise_90', w: 'counterclockwise_90' }; // same as export-java.js

// Sign text: up to 3 lines of at most 14 characters (fits the sign at its default font), word wrapped.
export function signLines(title) {
  const words = String(title).trim().split(/\s+/).filter(Boolean), lines = [];
  let cur = '';
  for (let w of words) {
    while (w.length > 14) { if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, 14)); w = w.slice(14); }
    if (!w) continue;
    if (cur && cur.length + 1 + w.length > 14) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > 3) { lines.length = 3; lines[2] = lines[2].slice(0, 13) + '…'; }
  return lines;
}

// Pieces per build in the "hall" frame (one big model of size hx x hy x hd: x to the right, y up, the front row
// nearest the player). A piece is { x, y, front, m }: its x=0 column at hall x, its bottom at hall y, its front
// row `front` rows behind the hall front.
export function layoutMuseum(models) {
  const rows = []; let row = null;
  for (const m of models) {
    const w = m.sx + 2;
    if (!row || row.w + GAP_X + w > HALL_MAX_W) rows.push(row = { w: -GAP_X, d: 0, items: [] });
    row.items.push({ m, at: row.w + GAP_X }); row.w += GAP_X + w; row.d = Math.max(row.d, m.sz + 3);
  }
  const hx = Math.max(1, ...rows.map(r => r.w)), place = [];
  let base = 0;
  for (const r of rows) {
    const left = Math.floor((hx - r.w) / 2);
    for (const { m, at } of r.items) {
      const x0 = left + at;
      place.push({
        lip: { x: x0 + 1 + Math.floor(m.sx / 2), y: 0, front: base },           // sign on its support block
        pedestal: { x: x0, y: 0, front: base + 1, m: pedestalModel(m.sx + 2, m.sz + 2) },
        build: { x: x0 + 1, y: 1, front: base + 2, m },
      });
    }
    base += r.d + AISLE;
  }
  const hd = base - AISLE, hy = 1 + Math.max(1, ...models.map(m => m.sy));
  return { hx, hy, hd, place };
}

const STONE_I = BLOCKS.find(b => b.id === STONE).i;
function pedestalModel(sx, sz) {
  const grid = new Int16Array(sx * sz).fill(STONE_I);
  return { sx, sy: 1, sz, grid, total: grid.length, counts: new Map([[STONE_I, grid.length]]) };
}

// Can `m` join `items` ([{ model }])? -> { ok, reason }
export function canAdd(items, m) {
  if (!m) return { ok: false, reason: 'Make a build first.' };
  if (items.length >= MUSEUM_MAX_ITEMS) return { ok: false, reason: `Your museum is full (${MUSEUM_MAX_ITEMS} builds). Remove one to add this.` };
  const blocks = items.reduce((s, it) => s + it.model.total, 0) + m.total;
  if (blocks > MUSEUM_MAX_BLOCKS) return { ok: false, reason: `Too many blocks for one museum (${blocks.toLocaleString()} of ${MUSEUM_MAX_BLOCKS.toLocaleString()}). Make this build smaller or remove one.` };
  const L = layoutMuseum([...items.map(it => it.model), m]);
  if (L.hd > HALL_MAX_D) return { ok: false, reason: 'No room left in the museum (it must fit near you in the world). Make this build smaller or remove one.' };
  return { ok: true };
}

// Offset that moves a piece placed by the single-build rule (worldOf: centred, GAP ahead) to its hall spot.
function shift(L, p, fc) {
  const { f, r } = FACINGS[fc], lat = p.x - Math.floor(L.hx / 2) + Math.floor((p.m?.sx ?? 1) / 2);
  return [f[0] * p.front + r[0] * lat, p.y, f[1] * p.front + r[1] * lat];
}
const add = (a, b) => a.map((v, k) => v + b[k]);
// The museum's area for a player facing fc, relative to their block: [x0, z0, x1, z1].
function footprint(L, fc) {
  const { f, r } = FACINGS[fc], xs = [], zs = [];
  for (const x of [0, L.hx - 1]) for (const d of [0, L.hd - 1]) {
    const fwd = GAP + d, lat = x - Math.floor(L.hx / 2);
    xs.push(f[0] * fwd + r[0] * lat); zs.push(f[1] * fwd + r[1] * lat);
  }
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}
// Scores (objective bs_museum) that say how placing went: <slug>_placed counts finished runs, <slug>_failed the runs
// where some piece did not land. Tests read them; the player gets a green or red chat line.
const OBJ = 'bs_museum';

export function museumSlug(items) {
  let h = 0x811c9dc5;
  for (const it of items) for (const c of buildSlug(it.model) + '|' + it.title + '|') { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  return 'museum_' + (h >>> 0).toString(36).slice(0, 5);
}
const titleOf = (it, i) => String(it.title || '').trim() || `Build ${i + 1}`;
const size = L => `${L.hx}x${L.hy}x${L.hd}`;

// ---------- Java ----------
// Sign + support block as a structure template stamped with DataVersion 3465 (1.20.1); newer games upgrade the
// sign text on load, which a /setblock command in a function would not get.
export function javaSignNbt(title) {
  const L = signLines(title), text = lines => n.comp({ color: n.str('black'), has_glowing_text: n.byte(0),
    messages: n.list('str', [0, 1, 2, 3].map(k => ({ v: JSON.stringify({ text: lines[k] ?? '' }) }))) });
  const root = n.comp({
    DataVersion: n.int(DATA_VERSION),
    size: n.list('int', Int32Array.of(1, 2, 1)),
    palette: n.list('comp', [{ v: { Name: n.str('minecraft:' + STONE) } },
      { v: { Name: n.str('minecraft:oak_sign'), Properties: n.comp({ rotation: n.str('0'), waterlogged: n.str('false') }) } }]),
    blocks: n.list('comp', [
      { v: { pos: n.list('int', Int32Array.of(0, 0, 0)), state: n.int(0) } },
      { v: { pos: n.list('int', Int32Array.of(0, 1, 0)), state: n.int(1), nbt: n.comp({
        id: n.str('minecraft:sign'), front_text: text(L), back_text: text([]), is_waxed: n.byte(1) }) } },
    ]),
    entities: n.list('comp', []),
  });
  return gzip(encode('', root));
}

export async function exportMuseumDatapack(items) {
  const L = layoutMuseum(items.map(it => it.model)), slug = museumSlug(items), files = [], fns = {};
  for (const fc of Object.keys(FACINGS)) fns[fc] = [];
  const put = (id, m, p, k) => { // place lines for structure id (model m's tile k at its hall spot); a failed one tags the run
    for (const fc of Object.keys(FACINGS)) fns[fc].push(
      `execute store success score #ok ${OBJ} run place template blockshot:${slug}/${id} ~${add(worldOf(m, fc, ...k), shift(L, p, fc)).join(' ~')} ${ROT[fc]}`,
      `execute unless score #ok ${OBJ} matches 1 run tag @s add bs_fail`);
  };
  const structs = [];
  for (const [i, { lip, pedestal, build }] of L.place.entries()) {
    for (const [tag, p] of [['p', pedestal], ['b', build]]) {
      const ts = tiles(p.m.sx, p.m.sy, p.m.sz, JAVA_TILE), used = usedBlocks(p.m);
      for (const [k, t] of ts.entries()) {
        structs.push([`${tag}${i}t${k}`, await structureNbt(p.m, t, { used })]);
        put(`${tag}${i}t${k}`, p.m, p, t.o);
      }
    }
    structs.push([`s${i}`, await javaSignNbt(titleOf(items[i], i))]);
    put(`s${i}`, { sx: 1, sy: 2, sz: 1 }, lip, [0, 0, 0]);
  }
  const main = dispatcher({
    header: `# Blockshot museum: ${items.length} builds on pedestals in front of you. Run: /function blockshot:${slug}`,
    sel: (a, b) => `y_rotation=${a}..${b}`, call: fc => `blockshot:${slug}/${fc}`,
    tell: `tellraw @s {"text":"Building your Blockshot museum (${items.length} builds)...","color":"gray"}`,
  });
  // Placing waits for the area: the player's function forceloads it and leaves a marker; a scheduled check (every 5
  // ticks, up to 20 s) runs as that marker until every chunk is loaded, then places, un-forceloads and reports.
  const call = (fc, step) => `blockshot:${slug}/${fc}${step}`, javaFns = {};
  for (const fc of Object.keys(FACINGS)) {
    // /place checks the chunks of the template's UNturned box (corner + size), so the area reaches one tile further +x/+z
    const [x0, z0, fx1, fz1] = footprint(L, fc), x1 = fx1 + JAVA_TILE[0], z1 = fz1 + JAVA_TILE[2], area = `~${x0} ~${z0} ~${x1} ~${z1}`, tag = `bs_${slug}_${fc}`, probes = [];
    for (let x = x0; ; x = Math.min(x + 16, x1)) { for (let z = z0; ; z = Math.min(z + 16, z1)) { probes.push(`execute unless loaded ~${x} ~ ~${z} run tag @s remove bs_ready`); if (z === z1) break; } if (x === x1) break; }
    const end = `forceload remove ${area}\nscoreboard players add ${slug}_placed ${OBJ} 1\nexecute if entity @s[tag=bs_fail] run scoreboard players add ${slug}_failed ${OBJ} 1\n` +
      `execute if entity @s[tag=bs_fail] run tellraw @a[distance=..300] {"text":"Part of the Blockshot museum could not be placed (that area did not load). Stand closer to where it goes and run it again.","color":"red"}\n` +
      `execute unless entity @s[tag=bs_fail] run tellraw @a[distance=..300] {"text":"Blockshot museum placed: ${items.length} builds (${size(L)}). Undo is not possible, so use a test world if unsure.","color":"green"}\nkill @s\n`;
    javaFns[fc] = `scoreboard objectives add ${OBJ} dummy\nforceload add ${area}\nsummon minecraft:marker ~ ~ ~ {Tags:["${tag}"]}\nschedule function ${call(fc, '_wait')} 1t\ntag @s add blockshot_placed\n`;
    javaFns[fc + '_wait'] = `execute as @e[type=minecraft:marker,tag=${tag}] at @s run function ${call(fc, '_try')}\n`;
    javaFns[fc + '_try'] = [`scoreboard players add @s ${OBJ} 1`, 'tag @s add bs_ready', ...probes,
      `execute if entity @s[tag=bs_ready] run function ${call(fc, '_place')}`,
      `execute if entity @s[tag=!bs_ready,scores={${OBJ}=..80}] run schedule function ${call(fc, '_wait')} 5t`,
      `execute if entity @s[tag=!bs_ready,scores={${OBJ}=81..}] run tag @s add bs_fail`,
      `execute if entity @s[tag=!bs_ready,scores={${OBJ}=81..}] run function ${call(fc, '_end')}`].join('\n') + '\n';
    javaFns[fc + '_place'] = fns[fc].join('\n') + `\nfunction ${call(fc, '_end')}\n`;
    javaFns[fc + '_end'] = end;
  }
  files.push({ name: 'pack.mcmeta', data: packMeta(`Blockshot museum (${items.length} builds) - run /function blockshot:${slug}`, museumNeeds(items).pack) });
  for (const [fn, st] of [['functions', 'structures'], ['function', 'structure']]) { // pre-1.21, then 1.21+
    files.push({ name: `data/blockshot/${fn}/${slug}.mcfunction`, data: main });
    for (const [k, text] of Object.entries(javaFns)) files.push({ name: `data/blockshot/${fn}/${slug}/${k}.mcfunction`, data: text });
    for (const [id, b] of structs) files.push({ name: `data/blockshot/${st}/${slug}/${id}.nbt`, data: b, store: true });
  }
  return zip(files);
}

// ---------- Bedrock ----------
const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };

// Sign + support block as a 1x2x1 .mcstructure; the sign's text is its block entity (block_position_data,
// keyed by the block's index in the structure: index 1 = x0 y1 z0).
export function bedrockSignBytes(title, dir) {
  const ent = (text) => n.comp({ Text: n.str(text), TextOwner: n.str(''), SignTextColor: n.int(-16777216),
    IgnoreLighting: n.byte(0), HideGlowOutline: n.byte(0), PersistFormatting: n.byte(1) });
  const pal = (name, states) => ({ v: { name: n.str(name), states: n.comp(states), version: n.int(BEDROCK_BLOCK_VERSION) } });
  const root = n.comp({
    format_version: n.int(1),
    size: n.list('int', Int32Array.of(1, 2, 1)),
    structure: n.comp({
      block_indices: n.list('list', [{ of: 'int', v: Int32Array.of(0, 1) }, { of: 'int', v: Int32Array.of(-1, -1) }]),
      entities: n.list('comp', []),
      palette: n.comp({ default: n.comp({
        block_palette: n.list('comp', [pal('minecraft:' + STONE, {}), pal('minecraft:standing_sign', { ground_sign_direction: n.int(dir) })]),
        block_position_data: n.comp({ 1: n.comp({ block_entity_data: n.comp({
          id: n.str('Sign'), isMovable: n.byte(1), x: n.int(0), y: n.int(1), z: n.int(0),
          FrontText: ent(signLines(title).join('\n')), BackText: ent(''), IsWaxed: n.byte(1) }) }) }),
      }) }),
    }),
    structure_world_origin: n.list('int', Int32Array.of(0, 0, 0)),
  });
  return encode('', root, true);
}

export async function exportMuseumMcpack(items) {
  const L = layoutMuseum(items.map(it => it.model)), slug = museumSlug(items);
  const manifest = {
    format_version: 2,
    header: { name: `Blockshot museum (${items.length} builds)`, description: `Type /function blockshot/${slug}`,
      uuid: uuid(), version: [1, 0, 0], min_engine_version: [1, 21, 0] },
    modules: [{ type: 'data', uuid: uuid(), version: [1, 0, 0] }],
  };
  const main = dispatcher({
    header: `# Blockshot museum: ${items.length} builds on pedestals in front of you. Run: /function blockshot/${slug}`,
    sel: (a, b) => `rym=${a},ry=${b}`, call: fc => `blockshot/${slug}/${fc}`,
    tell: `tellraw @s {"rawtext":[{"text":"§7Building your Blockshot museum (${items.length} builds)..."}]}`,
  });
  const files = [{ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) }, { name: `functions/blockshot/${slug}.mcfunction`, data: main }];
  const load = (id, data, at) => {
    files.push({ name: `structures/blockshot/${id}.mcstructure`, data });
    return `structure load "blockshot:${id}" ~${at[0]} ~${at[1]} ~${at[2]}`;
  };
  // block list once per piece; a build with half blocks takes its own per facing below, as its stairs turn with it (w9-halfblocks)
  const used = L.place.map(({ pedestal, build }) => [usedBlocks(pedestal.m), build.m.shape ? null : usedBlocks(build.m)]);
  for (const fc of Object.keys(FACINGS)) {
    const lines = [], checks = [], quarter = fc === 'e' || fc === 'w';
    for (const [i, { lip, pedestal, build }] of L.place.entries()) {
      await new Promise(r => setTimeout(r)); // let the page paint between builds (a phone can take seconds)
      for (const [j, [tag, p]] of [['p', pedestal], ['b', build]].entries()) {
        const fm = facingModel(p.m, fc), d = shift(L, p, fc), fu = used[i][j] ?? usedBlocks(fm);
        tiles(fm.sx, fm.sy, fm.sz, BEDROCK_TILE).forEach((t, k) => {
          const at = add(add(fm.min, t.o), d);
          lines.push(load(`${slug}_${fc}_${tag}${i}t${k}`, mcstructureBytes(fm, t, { used: fu, quarter }), at));
          // a pedestal tile is solid stone: its 4 corners prove that tile landed. Count the ones found (a check in an
          // unloaded chunk just errors, so only a full count passes); Bedrock has no execute store.
          if (tag === 'p') for (const [cx, cz] of [[0, 0], [t.s[0] - 1, 0], [0, t.s[2] - 1], [t.s[0] - 1, t.s[2] - 1]])
            checks.push(`execute if block ~${at[0] + cx} ~${at[1]} ~${at[2] + cz} minecraft:${STONE} run scoreboard players add @s ${OBJ} 1`);
        });
      }
      const at = add(worldOf({ sx: 1, sz: 1 }, fc, 0, 0, 0), shift(L, lip, fc));
      lines.push(load(`${slug}_${fc}_s${i}`, bedrockSignBytes(titleOf(items[i], i), SIGN_DIR[fc]), at));
      checks.push(`execute if block ~${at[0]} ~${at[1] + 1} ~${at[2]} minecraft:standing_sign run scoreboard players add @s ${OBJ} 1`);
    }
    // Load the area with ticking areas (each at most 100 chunks; a world allows 10), leave a named armor stand where
    // the player stands, and place when every area has loaded (schedule on_area_loaded), as that stand.
    const [x0, z0, x1, z1] = footprint(L, fc), name = `bs_${slug}_${fc}`, areas = [];
    const wide = x1 - x0 >= z1 - z0, span = wide ? x1 - x0 + 1 : z1 - z0 + 1, other = Math.floor((wide ? z1 - z0 : x1 - x0) / 16) + 2;
    const per = Math.max(1, Math.floor(100 / other) - 1) * 16, nb = Math.ceil(span / per);
    for (let k = 0; k < nb; k++) {
      const a = (wide ? x0 : z0) + k * per, b = Math.min(a + per - 1, wide ? x1 : z1);
      areas.push(wide ? `~${a} ~ ~${z0} ~${b} ~ ~${z1} ${name}_${k}` : `~${x0} ~ ~${a} ~${x1} ~ ~${b} ${name}_${k}`);
    }
    const score = `${name}_n`, call = step => `blockshot/${slug}/${fc}${step}`;
    files.push({ name: `functions/blockshot/${slug}/${fc}.mcfunction`, data: [
      `scoreboard objectives add ${OBJ} dummy`, `scoreboard players set ${score} ${OBJ} 0`,
      ...areas.map(a => `tickingarea add ${a}`),
      `summon armor_stand ~ ~ ~ ~ ~ minecraft:entity_spawned ${name}`,
      ...areas.map(a => `schedule on_area_loaded add tickingarea ${a.split(' ').pop()} ${call('_ready')}`),
      // no player (server console): a schedule made there never fired on BDS, so place at once without the check;
      // /structure load finishes in chunks that load later (proved in the far-from-spawn game test)
      `execute unless entity @s run function ${call('_now')}`,
      'tag @s add blockshot_placed', ''].join('\n') });
    files.push({ name: `functions/blockshot/${slug}/${fc}_now.mcfunction`, data: [
      ...lines, ...areas.map(a => `tickingarea remove ${a.split(' ').pop()}`), `scoreboard players add ${slug}_placed ${OBJ} 1`,
      `kill @e[type=armor_stand,name=${name}]`, ''].join('\n') });
    files.push({ name: `functions/blockshot/${slug}/${fc}_ready.mcfunction`, data: [
      `scoreboard players add ${score} ${OBJ} 1`,
      `execute if score ${score} ${OBJ} matches ${nb}.. as @e[type=armor_stand,name=${name}] at @s run function ${call('_place')}`, ''].join('\n') });
    files.push({ name: `functions/blockshot/${slug}/${fc}_place.mcfunction`, data: [
      'tag @s remove bs_fail', `scoreboard players set @s ${OBJ} 0`, ...lines, ...checks,
      `execute unless score @s ${OBJ} matches ${checks.length} run tag @s add bs_fail`, ...areas.map(a => `tickingarea remove ${a.split(' ').pop()}`),
      `scoreboard players add ${slug}_placed ${OBJ} 1`,
      `execute if entity @s[tag=bs_fail] run scoreboard players add ${slug}_failed ${OBJ} 1`,
      `execute if entity @s[tag=bs_fail] run tellraw @a[r=300] {"rawtext":[{"text":"§cPart of the Blockshot museum could not be placed (that area did not load). Stand closer to where it goes and run it again."}]}`,
      `execute unless entity @s[tag=bs_fail] run tellraw @a[r=300] {"rawtext":[{"text":"§aBlockshot museum placed: ${items.length} builds (${size(L)})."}]}`,
      `scoreboard players set ${score} ${OBJ} 0`,
      'kill @s', 'kill @e[type=item,name="Armor Stand",r=2]', ''].join('\n') });
  }
  return zip(files);
}

// what every kept build needs together (each was made under its own "My Minecraft" pick)
const museumNeeds = items => items.map(it => modelNeeds(it.model)).reduce((a, n) => n.pack > a.pack ? { ...n, javaOnly: a.javaOnly || n.javaOnly } : { ...a, javaOnly: a.javaOnly || n.javaOnly });
export const museumDatapackInfo = items => {
  const slug = museumSlug(items);
  return { file: `blockshot-${slug}-datapack.zip`, command: `/function blockshot:${slug}`, steps: [
    'New world: on Create New World, open More > Data Packs and drag the zip in. Turn Allow Commands (cheats) ON.',
    'Existing world: Singleplayer > pick the world > Edit > Open World Folder > open "datapacks" and drop the zip in (don\'t unzip it). Then open the world with cheats on and type /reload.',
    `Stand on open flat ground, look that way, and type /function blockshot:${slug}`,
    `Every build appears on its own pedestal with a sign, starting 2 blocks in front of you. Java ${museumNeeds(items).java} and newer, no mods.`,
  ] };
};
export const museumMcpackInfo = items => {
  const slug = museumSlug(items);
  return { file: `blockshot-${slug}.mcpack`, command: `/function blockshot/${slug}`, steps: [
    'Open the .mcpack file (tap it on a phone or tablet, double-click on Windows). Minecraft opens and says the import worked.',
    'Edit your world (or create one): Behavior Packs > Available > activate "Blockshot museum". In Game settings turn Cheats ON.',
    `Stand on open flat ground (land first if you are flying: the museum is placed from a marker that falls to the ground while the area loads), look that way, and type /function blockshot/${slug}`,
    'Xbox, PlayStation and Switch can\'t open pack files. Import it on a phone or PC, then play that world on a Realm.',
    ...museumNeeds(items).javaOnly ? [JAVA_ONLY_NOTE] : [],
  ] };
};

// ---------- saving (persisted data names blocks by id, never by palette index) ----------
export function toStored(it) {
  const { grid, counts, ...rest } = it.model, ids = [], at = new Map(), g = new Int16Array(grid.length);
  for (let k = 0; k < grid.length; k++) {
    const b = grid[k];
    if (b < 0) { g[k] = -1; continue; }
    if (!at.has(b)) { at.set(b, ids.length); ids.push(BLOCKS[b].id); }
    g[k] = at.get(b);
  }
  return { title: it.title, thumb: it.thumb, model: { ...rest, ids, grid: g } };
}
export function fromStored(s) {
  const byId = new Map(BLOCKS.map(b => [b.id, b.i])), { ids, grid, ...rest } = s.model;
  const map = ids.map(id => byId.get(id));
  if (map.some(v => v === undefined)) return null; // a block this version of the site no longer has
  const g = new Int16Array(grid.length), counts = new Map();
  let total = 0;
  for (let k = 0; k < grid.length; k++) {
    const b = grid[k] < 0 ? -1 : map[grid[k]];
    g[k] = b;
    if (b >= 0) { counts.set(b, (counts.get(b) || 0) + 1); total++; }
  }
  return { title: s.title, thumb: s.thumb, model: { ...rest, grid: g, counts, total } };
}
