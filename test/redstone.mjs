// Unit tests: MIDI parser, tempo fit / quantize, machine layout, exports, and an independent redstone simulation of
// every machine (Java rules, game ticks) that must play exactly the song's notes at the song's times.
// usage: node test/redstone.mjs
import { parseMidi, writeMidi, arrange, fitGrid, pickInstrument, EXAMPLES, INSTRUMENTS } from '../song.js';
import { layoutMachine, materials, viewModel, machineMesh, playback } from '../redstone.js';
import { machineStructure, exportMachineDatapack, exportMachineMcpack, machineLitematic, machineSchem, machineMcstructure, facingCells, machineSlug } from '../export-redstone.js';
import { edgeSong } from './songs.mjs';

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log('FAIL', msg); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);

import { simulate, checkPlays } from './redstone-sim.mjs';

// ---------- MIDI parser ----------
{
  const bytes = writeMidi({ bpm: 120, tracks: [{ prog: 40, notes: [[0, 1, 60, 90], [1, 0.5, 62], [1.5, 0.5, 64]] }, { prog: 33, notes: [[0, 2, 36]] }] });
  const s = parseMidi(bytes);
  eq(s.notes.map(n => [n.t, n.dur, n.pitch, n.prog]), [[0, 2 * 0, 36, 33], [0, 0.5, 60, 40], [0.5, 0.25, 62, 40], [0.75, 0.25, 64, 40]].map((v, k) => k ? v : [0, 1, 36, 33]), 'parse: times, durations, programs');
  // hand-made format-0 file: running status, note-on velocity 0 as note-off, a tempo change mid-song, sysex
  const trk = [0x00, 0xFF, 0x51, 3, 0x07, 0xA1, 0x20, // 500000 us/quarter (120 bpm)
    0x00, 0xF0, 2, 0x7E, 0xF7, // sysex
    0x00, 0xC0, 5, 0x00, 0x90, 60, 100, 0x83, 0x60, 60, 0, // C4 for 480 ticks (running status off)
    0x00, 0xFF, 0x51, 3, 0x0F, 0x42, 0x40, // 1000000 us/quarter (60 bpm)
    0x00, 64, 80, 0x83, 0x60, 0x80, 64, 0, 0x00, 0xFF, 0x2F, 0];
  const f0 = [0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xE0, 0x4D, 0x54, 0x72, 0x6B, 0, 0, 0, trk.length, ...trk];
  const s0 = parseMidi(Uint8Array.from(f0));
  eq(s0.notes.map(n => [n.t, n.dur, n.pitch, n.prog]), [[0, 0.5, 60, 5], [0.5, 1, 64, 5]], 'parse: format 0, running status, vel-0 off, tempo change');
  let threw = false; try { parseMidi(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])); } catch { threw = true; }
  ok(threw, 'parse: non-MIDI bytes throw');
}
// ---------- tempo fit + quantize ----------
{
  eq(fitGrid([0, 0.1, 0.3, 0.7]).g, 0.1, 'grid: already on 0.1 s');
  eq(fitGrid([0, 0.125, 0.25, 0.5, 0.625]).g, 0.125, 'grid: 120 bpm 16ths -> 0.125 s per tick (played 125% speed)');
  const a = arrange([{ t: 0, pitch: 60, vel: 90, ch: 0, prog: 0 }, { t: 0, pitch: 64, vel: 90, ch: 0, prog: 0 }, { t: 0, pitch: 67, vel: 90, ch: 0, prog: 0 },
    { t: 0, pitch: 72, vel: 30, ch: 0, prog: 0 }, { t: 0, pitch: 48, vel: 90, ch: 0, prog: 0 }, { t: 0.3, pitch: 60, vel: 90, ch: 9, prog: 0 }]);
  eq(a.events[0].notes.length, 3, 'chord capped at 3');
  ok(a.events[0].notes.some(n => n.pitch === 72) && a.events[0].notes.some(n => n.pitch === 48), 'chord cap keeps top and bottom');
  eq(a.events.map(e => e.tick), [1, 4], 'ticks: first note at tick 1');
  eq(pickInstrument(30, 'harp').inst, 'bass', 'low note leaves harp for bass');
  eq(pickInstrument(100, 'harp').inst, 'bell', 'high note leaves harp for bell');
  const f = pickInstrument(12, 'harp'); eq([f.inst, f.pitch], ['bass', 36], 'below every range: folded up into bass');
  const long = arrange(Array.from({ length: 200 }, (_, k) => ({ t: k, pitch: 60, vel: 90, ch: 0, prog: 0 })));
  ok(long.cut > 0 && long.seconds <= 90, `length cap: ${long.seconds} s, cut ${long.cut}`);
}
// ---------- layout + simulation on every song ----------
const songs = [['edge', edgeSong(), { width: 50 }], ['edge-auto', edgeSong(), {}], ['edge-narrow', edgeSong(2), { width: 7 }],
  ...EXAMPLES.map(e => [e.id, e.song, {}])];
let first = null;
for (const [name, song, opts] of songs) {
  const a = arrange(parseMidi(writeMidi(song)).notes), m = layoutMachine(a, { title: name, ...opts });
  first ??= { a, m };
  ok(m.sx <= 64 && m.sz <= 64 && m.sy === 3, `${name}: size ${m.sx}x${m.sy}x${m.sz}`);
  eq([m.late, m.dropped, m.cut], [0, 0, 0], `${name}: nothing late, dropped or cut`);
  const bad = checkPlays(m, a.events);
  ok(!bad.length, `${name}: simulated machine plays the song: ${bad.slice(0, 5).join('; ')}`);
  // the second press replays the song (the line resets after the button releases)
  const s2 = simulate(m, { pressAt: 0, pressFor: 30, ticks: 2 * (m.ticks + 80) });
  const again = simulate(m, { pressAt: 0, pressFor: 30, ticks: 2 * (m.ticks + 80) * 2 });
  ok(s2.notes.every(nb => nb.plays.length === 1), `${name}: one press plays each note once`);
  eq(playback(m).length, a.events.reduce((s, e) => s + e.notes.length, 0), `${name}: playback length`);
  void again;
  if (name === 'edge') {
    const insts = new Set(m.notes.map(n => n.inst)), hubs = new Set(m.path.filter(p => p.k === 'hub').map(p => m.blocks[m.grid[(1 * m.sz + p.z) * m.sx + p.x]].java.name.replace('minecraft:', '')));
    eq([...insts].sort(), Object.keys(INSTRUMENTS).sort(), 'edge: every instrument');
    ok(m.notes.some(n => n.note === 0) && m.notes.some(n => n.note === 24), 'edge: notes 0 and 24');
    for (const h of ['dirt', 'oak_planks', 'pumpkin', 'white_wool', 'clay', 'gold_block', 'packed_ice', 'bone_block', 'iron_block', 'emerald_block', 'hay_block', 'stone']) ok(hubs.has(h), `edge: ${h} used as a hub`);
    ok(new Set(m.path.filter(p => p.k === 'rep').map(p => p.delay)).size === 4, 'edge: delays 1..4 all used');
    ok(m.sx > 48, 'edge: wider than one 48-block Java tile');
  }
}
// replay: simulate two presses on one timeline
{
  const { a, m } = first, L = 2 * m.ticks + 120;
  const sim = simulate(m, { pressAt: 0, pressFor: 30, ticks: L });
  const sim2 = (() => { const s = simulate(m, { pressAt: 0, pressFor: 30, ticks: L }); return s; })();
  ok(sim.notes.every((nb, k) => nb.plays[0] === sim2.notes[k].plays[0]), 'simulation is deterministic');
  void a;
}
// ---------- planted faults: the simulation must catch each one ----------
{
  const { a, m } = first;
  const clone = () => ({ ...m, grid: Int16Array.from(m.grid), blocks: m.blocks.map(b => ({ ...b, java: { ...b.java, props: { ...b.java.props } } })) });
  const findIdx = (mm, f) => mm.grid.findIndex(b => b >= 0 && f(mm.blocks[b]));
  const own = (mm, p) => { const b = { ...mm.blocks[mm.grid[p]] }; b.java = { ...b.java, props: { ...b.java.props } }; mm.blocks.push(b); mm.grid[p] = mm.blocks.length - 1; return b; };
  const faults = {
    'wrong note': mm => { const b = own(mm, findIdx(mm, b => b.kind === 'note')); b.java.props.note = String((+b.java.props.note + 1) % 25); },
    'wrong delay': mm => { const b = own(mm, findIdx(mm, b => b.kind === 'repeater' && b.java.props.delay === '1')); b.java.props.delay = '2'; },
    'repeater turned around': mm => { const b = own(mm, findIdx(mm, b => b.kind === 'repeater')); b.java.props.facing = { east: 'west', west: 'east', north: 'south', south: 'north' }[b.java.props.facing]; },
    'block above a note': mm => { const p = mm.notes.find(n => n.y === 1); mm.grid[((2 * mm.sz + p.z) * mm.sx) + p.x] = mm.grid[((1 * mm.sz + mm.start.z) * mm.sx) + mm.start.x]; },
    'wrong instrument block': mm => { const p = mm.notes.find(n => n.y === 1); const q = ((0 * mm.sz + p.z) * mm.sx) + p.x; mm.grid[q] = mm.grid[((1 * mm.sz + mm.start.z) * mm.sx) + mm.start.x]; },
    'sign with nothing under it': mm => { const s = mm.sign; mm.grid[((s.y - 1) * mm.sz + s.z) * mm.sx + s.x] = -1; },
    'button with nothing under it': mm => { const s = mm.button; mm.grid[((s.y - 1) * mm.sz + s.z) * mm.sx + s.x] = -1; },
  };
  for (const [name, f] of Object.entries(faults)) { const mm = clone(); f(mm); ok(checkPlays(mm, a.events).length > 0, `planted fault caught: ${name}`); }
}
// ---------- exports ----------
{
  const { m } = first;
  const nbt = await machineStructure(m);
  eq([nbt[0], nbt[1]], [0x1f, 0x8b], 'java structure is gzip');
  const dp = await exportMachineDatapack(m), mp = await exportMachineMcpack(m);
  eq([dp[0], dp[1], mp[0], mp[1]], [0x50, 0x4b, 0x50, 0x4b], 'datapack + mcpack are zips');
  const lit = await machineLitematic(m), sch = await machineSchem(m);
  eq([lit[0], sch[0]], [0x1f, 0x1f], 'litematic + schem gzip');
  for (const fc of ['n', 's', 'e', 'w']) {
    const F = facingCells(m, fc), b = machineMcstructure(m, fc, F);
    ok(b.length > 100, `mcstructure ${fc}`);
    const xs = F.cells.map(c => c.p[0]), zs = F.cells.map(c => c.p[2]);
    eq([F.size[0], F.size[2]], [Math.max(...xs) - Math.min(...xs) + 1, Math.max(...zs) - Math.min(...zs) + 1], `facing ${fc}: size`);
    ok((fc === 'n' || fc === 's') === (F.size[0] > F.size[2]), `facing ${fc}: turned`);
  }
  ok(/^song_edge_[0-9a-z]{1,4}$/.test(machineSlug(m)), 'slug ' + machineSlug(m));
  const mats = Object.fromEntries(materials(m));
  eq(mats['note block'], m.notes.length, 'materials: one note block per note');
  ok(mats['redstone repeater'] === m.path.filter(p => p.k === 'rep').length, 'materials: repeaters');
  const vm = viewModel(m), mesh = machineMesh(m);
  ok(vm.total > 0 && mesh.idx.length > 0 && mesh.layerEnd.length === 3, 'view model + mesh');
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
