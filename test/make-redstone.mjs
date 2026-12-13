// Writes the note-block machine test cases for the real-game tests: per case the song (.mid), the Java datapack,
// the Bedrock .mcpack, and <case>.json with every cell (Java + Bedrock name/states, north-facing frame), the
// button, and the tempo factor g (song seconds per tick) the page chose, so the checker can rebuild the expected
// note times from the .mid on its own.
// BS_MUTATE=1: negative control. The exports get one note block one note higher and one repeater 1 tick slower,
// while the .mid and the expected cells stay right, so the game check must fail on both.
// usage: node test/make-redstone.mjs <outdir>
import { writeFileSync, mkdirSync } from 'fs';
import { parseMidi, writeMidi, arrange, fitGrid, EXAMPLES } from '../song.js';
import { layoutMachine } from '../redstone.js';
import { exportMachineDatapack, exportMachineMcpack, machineSlug, bedrockStatesFor } from '../export-redstone.js';
import { edgeSong } from './songs.mjs';

const out = process.argv[2];
mkdirSync(out, { recursive: true });
const cases = { edge: [edgeSong(), { width: 50 }], ode: [EXAMPLES.find(e => e.id === 'ode').song, {}] };
const summary = {};
for (const [name, [song, opts]] of Object.entries(cases)) {
  const mid = writeMidi(song), notes = parseMidi(mid).notes, a = arrange(notes), m = layoutMachine(a, { title: name, ...opts });
  const cells = [];
  for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = m.grid[(y * m.sz + z) * m.sx + x];
    if (b >= 0) { const B = m.blocks[b]; cells.push([x, y, z, B.java.name, B.java.props, B.bedrock.name, bedrockStatesFor(B, 'n'), B.kind ?? '', B.note ?? null]); }
  }
  let mm = m;
  if (process.env.BS_MUTATE && name === 'edge') {
    mm = { ...m, grid: Int16Array.from(m.grid), blocks: [...m.blocks] };
    const own = (p, f) => { const B = structuredClone(mm.blocks[mm.grid[p]]); f(B); mm.blocks.push(B); mm.grid[p] = mm.blocks.length - 1; };
    const nb = m.notes.find(n => n.note < 24 && n.tick > 40), np = (nb.y * m.sz + nb.z) * m.sx + nb.x;
    own(np, B => { B.note += 1; B.java.props.note = String(B.note); });
    const rc = m.path.findLast(c => c.k === 'rep' && c.delay < 4), rp = (1 * m.sz + rc.z) * m.sx + rc.x; // late in the song: shifts the notes after it
    own(rp, B => { B.delay += 1; B.java.props.delay = String(B.delay); B.bedrock.states.repeater_delay = B.delay - 1; });
    console.error(`mutated: note at ${nb.x},${nb.y},${nb.z} +1, repeater at cell ${rp} +1 tick`);
  }
  writeFileSync(`${out}/${name}.mid`, mid);
  writeFileSync(`${out}/${name}.datapack.zip`, await exportMachineDatapack(mm));
  writeFileSync(`${out}/${name}.mcpack`, await exportMachineMcpack(mm));
  const g = fitGrid(notes.map(n => n.t)).g;
  writeFileSync(`${out}/${name}.json`, JSON.stringify({ size: [m.sx, m.sy, m.sz], slug: machineSlug(mm), g, button: m.button, start: m.start, cells,
    events: a.events, late: m.late, dropped: m.dropped + a.dropped, cut: m.cut + a.cut }));
  summary[name] = { size: [m.sx, m.sy, m.sz], notes: m.notes.length, steps: a.events.length, seconds: a.seconds, speed: a.speed, slug: machineSlug(mm) };
}
console.log(JSON.stringify(summary));
