// Unit tests for export-museum.js (pure parts). usage: node test/museum.mjs
import assert from 'assert/strict';
import { inflateRawSync } from 'zlib';
import { BLOCKS } from '../core.js';
import * as M from '../export-museum.js';
import { exportDatapack } from '../export-java.js';

let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
function model(sx, sy, sz, fill = 0.4) {
  const grid = new Int16Array(sx * sy * sz).fill(-1), counts = new Map(); let total = 0;
  for (let i = 0; i < grid.length; i++) if (rnd() < fill) { const b = Math.floor(rnd() * BLOCKS.length); grid[i] = b; counts.set(b, (counts.get(b) || 0) + 1); total++; }
  return { sx, sy, sz, grid, total, counts };
}
// files of a zip.js zip (local headers; stored or deflate-raw)
function unzip(buf) {
  const out = {}, dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let p = 0; dv.getUint32(p, true) === 0x04034b50;) {
    const method = dv.getUint16(p + 8, true), size = dv.getUint32(p + 18, true), nl = dv.getUint16(p + 26, true), xl = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(buf.subarray(p + 30, p + 30 + nl)), data = buf.subarray(p + 30 + nl + xl, p + 30 + nl + xl + size);
    out[name] = method === 8 ? inflateRawSync(data) : data; p += 30 + nl + xl + size;
  }
  return out;
}
const t = (name, fn) => { fn(); console.log('ok', name); };

t('sign lines wrap at 14, at most 3 lines', () => {
  assert.deepEqual(M.signLines('Tall Tower of Doom 42'), ['Tall Tower of', 'Doom 42']);
  assert.deepEqual(M.signLines('  Café   "Bob" '), ['Café "Bob"']);
  assert.deepEqual(M.signLines('Supercalifragilistic'), ['Supercalifragi', 'listic']);
  const long = M.signLines('one two three four five six seven eight nine ten eleven');
  assert.equal(long.length, 3); assert.ok(long[2].endsWith('…')); assert.ok(long.every(l => l.length <= 14));
  assert.deepEqual(M.signLines(''), []);
});

t('layout: pedestal under each build, sign centred in front, no overlaps, rows within the hall', () => {
  const ms = [model(7, 5, 5), model(10, 8, 3), model(97, 30, 5), model(90, 6, 4), model(1, 1, 1)];
  const L = M.layoutMuseum(ms), cells = new Map();
  assert.ok(L.hx <= M.HALL_MAX_W);
  const mark = (x, y, d, what) => { const k = `${x},${y},${d}`; assert.ok(!cells.has(k), `overlap at ${k}: ${what} and ${cells.get(k)}`); cells.set(k, what); };
  L.place.forEach(({ lip, pedestal, build }, i) => {
    assert.equal(build.m, ms[i]); // the user's model object itself goes to the exporters (unknown fields pass through)
    assert.equal(pedestal.m.sx, build.m.sx + 2); assert.equal(pedestal.m.sz, build.m.sz + 2);
    assert.equal(pedestal.x, build.x - 1); assert.equal(pedestal.front, build.front - 1); assert.equal(build.y, 1);
    assert.equal(lip.x, build.x + Math.floor(build.m.sx / 2)); assert.equal(lip.front, pedestal.front - 1);
    for (let x = 0; x < pedestal.m.sx; x++) for (let d = 0; d < pedestal.m.sz; d++) mark(pedestal.x + x, 0, pedestal.front + d, 'p' + i);
    for (let x = 0; x < build.m.sx; x++) for (let y = 0; y < build.m.sy; y++) for (let d = 0; d < build.m.sz; d++) mark(build.x + x, 1 + y, build.front + d, 'b' + i);
    mark(lip.x, 0, lip.front, 's' + i); mark(lip.x, 1, lip.front, 's' + i);
    assert.ok(pedestal.x >= 0 && pedestal.x + pedestal.m.sx <= L.hx && build.front + build.m.sz <= L.hd + 1);
  });
  // first three share the front row; the 90-wide one starts a second row behind the deepest pedestal + aisle
  assert.deepEqual(L.place.map(p => p.lip.front), [0, 0, 0, 5 + 3 + M.AISLE, 5 + 3 + M.AISLE]);
  assert.equal(L.hy, 31);
});

t('caps: count, blocks, hall depth; clear reasons', () => {
  assert.equal(M.canAdd([], null).ok, false);
  const twelve = Array.from({ length: M.MUSEUM_MAX_ITEMS }, () => ({ model: model(4, 4, 2) }));
  const r = M.canAdd(twelve, model(4, 4, 2)); assert.equal(r.ok, false); assert.match(r.reason, /full/);
  const big = { sx: 160, sy: 160, sz: 40, total: M.MUSEUM_MAX_BLOCKS + 1 };
  assert.match(M.canAdd([], big).reason, /Too many blocks/);
  const deep = Array.from({ length: 4 }, () => ({ model: { sx: 150, sy: 10, sz: 30, total: 10 } }));
  assert.match(M.canAdd(deep, deep[0].model).reason, /No room/);
  assert.equal(M.canAdd([{ model: model(7, 5, 5) }], model(10, 8, 3)).ok, true);
});

t('saved form keys blocks by id and keeps unknown fields', () => {
  const m = { ...model(6, 4, 3), shape: Uint8Array.from({ length: 72 }, (_, k) => k % 3), extra: 'kept' };
  const s = M.toStored({ model: m, title: 'Dog', thumb: 'data:x' });
  assert.ok(s.model.ids.every(id => typeof id === 'string' && BLOCKS.some(b => b.id === id)));
  assert.equal(s.model.counts, undefined);
  const back = M.fromStored(structuredClone(s));
  assert.deepEqual([...back.model.grid], [...m.grid]); assert.equal(back.model.total, m.total);
  assert.deepEqual([...back.model.counts].sort(), [...m.counts].sort());
  assert.deepEqual([...back.model.shape], [...m.shape]); assert.equal(back.model.extra, 'kept'); assert.equal(back.title, 'Dog');
  const gone = structuredClone(s); gone.model.ids[0] = 'not_a_block';
  assert.equal(M.fromStored(gone), null);
});

const one = [{ model: model(7, 5, 5), title: 'A' }, { model: model(10, 8, 3), title: 'B' }];
const [dp, ref, mp] = await Promise.all([M.exportMuseumDatapack(one), exportDatapack(one[0].model), M.exportMuseumMcpack(one)]);
t('pack.mcmeta formats match the single-build datapack', () => {
  const a = JSON.parse(unzip(dp)['pack.mcmeta']).pack, b = JSON.parse(unzip(ref)['pack.mcmeta']).pack;
  delete a.description; delete b.description; assert.deepEqual(a, b);
});
t('mcpack: fresh uuids, 4 facings x (pedestal + build + sign) per build', () => {
  const f = unzip(mp), man = JSON.parse(f['manifest.json']), slug = M.museumSlug(one);
  assert.notEqual(man.header.uuid, man.modules[0].uuid);
  for (const fc of 'nsew') {
    const main = f[`functions/blockshot/${slug}/${fc}.mcfunction`].toString(), place = f[`functions/blockshot/${slug}/${fc}_place.mcfunction`].toString();
    assert.equal(place.split('\n').filter(l => l.startsWith('structure load')).length, 6);
    assert.match(main, /^tickingarea add ~-?\d+ ~ ~-?\d+ ~-?\d+ ~ ~-?\d+ bs_/m); assert.match(main, /schedule on_area_loaded add tickingarea/);
    assert.match(place, /tickingarea remove/); assert.match(place, /_placed bs_museum 1/);
  }
  assert.notEqual(M.museumSlug(one), M.museumSlug([one[1], one[0]]));
});
t('java: forceload, wait until loaded, place with a success check, un-forceload, report', () => {
  const f = unzip(dp), slug = M.museumSlug(one), r = k => f[`data/blockshot/function/${slug}/${k}.mcfunction`].toString();
  for (const fc of 'nsew') {
    assert.match(r(fc), /^forceload add ~-?\d+ ~-?\d+ ~-?\d+ ~-?\d+$/m); assert.match(r(fc), /summon minecraft:marker/);
    assert.match(r(fc + '_try'), /execute unless loaded/);
    const pl = r(fc + '_place').split('\n').filter(l => l.includes('place template'));
    assert.equal(pl.length, 6); assert.ok(pl.every(l => l.startsWith('execute store success score #ok bs_museum run place template')));
    assert.match(r(fc + '_end'), /forceload remove/); assert.match(r(fc + '_end'), /kill @s/);
  }
});
console.log('ALL PASS');
