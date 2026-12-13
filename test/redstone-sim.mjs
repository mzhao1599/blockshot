// Independent redstone simulation (Java rules, game ticks) of a note-block machine. It reads only block names and
// Java states from the machine's grid, never the layout's own bookkeeping, so it checks redstone.js from outside.
// ---------- independent redstone simulation (reads only block names + Java states) ----------
// Instrument under a note block, as the Java 26.3 server reported it (test/game-redstone-java.sh probe).
const UNDER = { dirt: 'harp', oak_planks: 'bass', stone: 'basedrum', clay: 'flute', gold_block: 'bell', packed_ice: 'chime', white_wool: 'guitar',
  bone_block: 'xylophone', iron_block: 'iron_xylophone', emerald_block: 'bit', hay_block: 'banjo', glowstone: 'pling', soul_sand: 'cow_bell',
  pumpkin: 'didgeridoo', sand: 'snare', glass: 'hat', smooth_stone: 'basedrum' };
// F#-based note 0 pitch per instrument (Minecraft wiki, Note Block: ranges)
const BASE = { harp: 54, bass: 30, didgeridoo: 30, guitar: 42, flute: 66, bell: 78, chime: 78, xylophone: 78, iron_xylophone: 54, bit: 54, banjo: 54, pling: 54, cow_bell: 66, basedrum: 54, snare: 54, hat: 54 };
const NOT_CONDUCTOR = new Set(['glass', 'glowstone', 'soul_sand', 'repeater', 'oak_button', 'oak_sign', 'note_block_never']);
const V = { east: [1, 0, 0], west: [-1, 0, 0], south: [0, 0, 1], north: [0, 0, -1] };
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
export function simulate(m, { pressAt = 0, pressFor = 30, ticks } = {}) {
  const { sx, sy, sz } = m, key = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) ? -1 : (y * sz + z) * sx + x;
  const B = p => p < 0 || m.grid[p] < 0 ? null : m.blocks[m.grid[p]].java;
  const id = p => B(p)?.name.replace('minecraft:', '') ?? 'air';
  const xyz = p => [p % sx, Math.floor(p / sx / sz), Math.floor(p / sx) % sz];
  const conductorId = i => i !== 'air' && !NOT_CONDUCTOR.has(i);
  const reps = [], notes = [], errors = [];
  let button = -1;
  for (let p = 0; p < m.grid.length; p++) {
    const b = B(p); if (!b) continue;
    const [x, y, z] = xyz(p);
    if (b.name === 'minecraft:repeater') {
      const v = V[b.props.facing], back = key(x + v[0], y, z + v[2]), front = key(x - v[0], y, z - v[2]);
      reps.push({ p, back, front, delay: +b.props.delay, out: false, at: -1 });
      const below = id(key(x, y - 1, z)); if (below === 'air' || NOT_CONDUCTOR.has(below)) errors.push(`repeater at ${x},${y},${z} has no solid floor (${below})`);
    }
    if (b.name === 'minecraft:note_block') notes.push({ p, x, y, z, inst: b.props.instrument, note: +b.props.note, on: false, plays: [], silent: id(key(x, y + 1, z)) !== 'air', under: id(key(x, y - 1, z)) });
    if (b.name === 'minecraft:oak_button') button = p;
    if (/sign|button/.test(b.name) && !conductorId(id(key(x, y - 1, z)))) errors.push(`${b.name} at ${x},${y},${z} has nothing solid under it (it would pop off)`);
  }
  if (button < 0) errors.push('no button');
  const isRep = new Map(reps.map(r => [r.p, r]));
  // locking: a repeater pointing into another repeater's side
  for (const r of reps) { const t = isRep.get(r.front); if (t && t.back !== r.p) errors.push(`repeater ${xyz(r.p)} points into the side of ${xyz(t.p)} (locks it)`); }
  const conductor = p => conductorId(id(p));
  const [bx, by, bz] = xyz(button), attached = key(bx, by - 1, bz);
  const end = ticks ?? (2 * 4 * reps.length + pressFor + 40);
  for (let t = 0; t <= end; t++) {
    for (const r of reps) if (r.at === t) { r.at = -1; r.out = !r.out; } // scheduled flips first, then their effects this tick
    const pressed = t >= pressAt && t < pressAt + pressFor;
    const strong = new Set();                       // strongly powered conductors
    for (const r of reps) if (r.out && conductor(r.front)) strong.add(r.front);
    if (pressed && conductor(attached)) strong.add(attached);
    const into = p => { // does anything send power into cell p?
      const [x, y, z] = xyz(p);
      return N6.some(([dx, dy, dz]) => { const q = key(x + dx, y + dy, z + dz); if (q < 0) return false;
        if (q === button && pressed) return true;
        if (strong.has(q)) return true;
        const r = isRep.get(q); return !!(r && r.out && r.front === p); });
    };
    for (const r of reps) { // input from behind only: repeater facing it, strongly powered block, pressed button
      const b = r.back, rb = isRep.get(b);
      const inp = (b === button && pressed) || strong.has(b) || !!(rb && rb.out && rb.front === r.p);
      if (r.at < 0 && inp !== r.out) r.at = t + 2 * r.delay;
    }
    for (const nb of notes) { const on = into(nb.p); if (on && !nb.on) nb.plays.push(t); nb.on = on; }
  }
  return { notes, errors };
}
// Check a machine's simulated playing against the arranged events. -> list of problems
export function checkPlays(m, events, sim = simulate(m)) {
  const bad = [...sim.errors];
  for (const nb of sim.notes) {
    if (nb.silent) bad.push(`note block ${nb.x},${nb.y},${nb.z} has a block above it (it would not sound)`);
    if (UNDER[nb.under] !== nb.inst) bad.push(`note block ${nb.x},${nb.y},${nb.z} says ${nb.inst} but stands on ${nb.under}`);
    if (nb.plays.length !== 1) bad.push(`note block ${nb.x},${nb.y},${nb.z} played ${nb.plays.length} times`);
  }
  const heard = sim.notes.filter(nb => nb.plays.length).map(nb => [nb.plays[0], BASE[nb.inst] + nb.note, nb.inst]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const t0 = heard.length ? heard[0][0] : 0, e0 = events[0]?.tick ?? 0;
  const got = heard.map(([t, p, i]) => `${(t - t0) / 2}:${i}:${p}`).sort();
  const want = events.flatMap(e => e.notes.map(n => `${e.tick - e0}:${n.inst}:${n.pitch}`)).sort();
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    const g = new Set(got), w = new Set(want);
    bad.push(`played notes differ: missing ${[...w].filter(x => !g.has(x)).slice(0, 4)} extra ${[...g].filter(x => !w.has(x)).slice(0, 4)}`);
  }
  return bad;
}

