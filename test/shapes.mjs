// Unit tests for shapes.js: slab/stair rules, recolor, hollow builds stay closed, stair corners, exporters
// name the right states. usage: node test/shapes.mjs
import { BLOCKS, voxelizeStatue, inflate } from '../core.js';
import { shapeModel, decode, stairCode, OCC, HALF, substitutes, TOL, materials, itemId, rotateShape, SLAB_BOTTOM } from '../shapes.js';
import { javaState, bedrockState, usedBlocks, buildSlug } from '../export-common.js';
import { facingModel } from '../export-bedrock.js';
import { buildGuide } from '../guide.js';

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log('FAIL', msg); } };
const id = s => BLOCKS.find(b => b.id === s).i;
const OAK = id('oak_planks'), WHITE = id('white_concrete'), PINK = id('pink_wool');
function model(sx, sy, sz, fill) {
  const grid = new Int16Array(sx * sy * sz).fill(-1);
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) { const b = fill(x, y, z); if (b >= 0) grid[(y * sz + z) * sx + x] = b; }
  return { sx, sy, sz, grid };
}
const at = (m, x, y, z) => (y * m.sz + z) * m.sx + x;

// 1. a roof seen from the front: column heights 1..5..1 in x, 3 deep. Stairs on the slopes, a slab on the peak.
{
  const H = [1, 2, 3, 4, 5, 4, 3, 2, 1];
  const m = shapeModel(model(9, 5, 3, (x, y) => y < H[x] ? OAK : -1), { palette: 'all' });
  const top = x => decode(m.shape[at(m, x, H[x] - 1, 1)]);
  ok(top(4).kind === 'slab' && top(4).half === 0, 'peak is a bottom slab ' + JSON.stringify(top(4)));
  for (const x of [0, 1, 2, 3]) ok(top(x).kind === 'stairs' && top(x).facing === 1 && top(x).half === 0, `left slope x=${x} stairs facing east ` + JSON.stringify(top(x)));
  for (const x of [5, 6, 7, 8]) ok(top(x).kind === 'stairs' && top(x).facing === 3, `right slope x=${x} stairs facing west`);
  ok(top(0).facing === 1 && top(8).facing === 3, 'the 1-high end columns are stairs down to the ground');
  ok(!m.shape[at(m, 4, 0, 1)], 'inside cells stay full');
  const mats = materials(m);
  ok(mats.get('oak_stairs')?.n === 24 && mats.get('oak_slab')?.n === 3, 'materials name slabs and stairs ' + JSON.stringify([...mats]));
  ok([...mats.values()].reduce((a, e) => a + e.n, 0) === H.reduce((a, h) => a + h * 3, 0), 'materials sum to the block count');
  const g = buildGuide(m, BLOCKS);
  ok(g.totals.get('oak_stairs') === 24 && g.totals.get('oak_slab') === 3 && g.totals.get('oak_planks') === 48, 'guide shopping list ' + JSON.stringify([...g.totals]));
  ok(g.html.includes('oak stairs (tall side east)') && g.html.includes('oak slab (bottom half)'), 'guide legend names each half-block state');
}
// 2. overhang: a ledge whose underside steps -> upside-down stairs
{
  const L = [4, 3, 2, 1, 0]; // ledge starts at height L[x], top at 5
  const m = shapeModel(model(5, 6, 2, (x, y) => y >= L[x] ? OAK : -1), { palette: 'all' });
  const d = decode(m.shape[at(m, 2, 2, 0)]);
  ok(d.kind === 'stairs' && d.half === 1 && d.facing === 1, 'underside steps get upside-down stairs facing the higher side ' + JSON.stringify(d));
}
// 3. a depth step on a relief's top: the front row is lower -> stairs facing north (tall side back)
{
  const m = shapeModel(model(3, 3, 3, (x, y, z) => y < 3 - (z === 2 ? 1 : 0) ? OAK : -1), { palette: 'all' });
  const d = decode(m.shape[at(m, 1, 1, 2)]);
  ok(d.kind === 'stairs' && d.facing === 0 && d.half === 0, 'z step gets stairs facing north ' + JSON.stringify(d));
}
// 4. recolor: white concrete has no half blocks; within tolerance it may become a light block that has them
{
  const sub = substitutes('all');
  ok(sub[OAK] === OAK, 'oak keeps itself');
  const LG = id('light_gray_concrete');
  ok(sub[LG] >= 0 && HALF[sub[LG]], 'light gray concrete -> ' + (sub[LG] >= 0 ? BLOCKS[sub[LG]].id : 'none'));
  ok([...sub].every((v, b) => v < 0 || Math.hypot(...BLOCKS[b].lab.map((x, k) => x - BLOCKS[v].lab[k])) <= TOL), 'every recolor within TOL');
  const subC = substitutes('colors');
  ok([...subC].every(v => v < 0), 'concrete + wool palette has no half blocks on 1.20.1, so nothing is shaped');
  ok(![...substitutes('all', '1.20.1')].includes(id('tuff')), 'no tuff half blocks before 1.21');
  ok([...substitutes('all', '26.3')].some(v => v >= 0 && BLOCKS[v].id === 'tuff'), 'tuff half blocks on 26.3');
  ok([...substitutes('cheap')].every(v => v < 0 || BLOCKS[v].tag === 'c'), 'recolor stays in the palette');
}
// 5. hollow statue: shaping never opens the hollow inside to the outside (flood fill at half-block size)
{
  const w = 24, h = 20, mask = new Uint8Array(w * h);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) mask[v * w + u] = (u - 12) ** 2 / 100 + (v - 10) ** 2 / 64 < 1 || (v < 6 && Math.abs(u - 7) < 2) ? 1 : 0;
  const blocks = Int16Array.from(mask, k => k ? OAK : -1);
  const m = voxelizeStatue({ blocks, dark: blocks, depth: null, mask, shape: inflate(mask, w, h), w, h, scale: 1.5, solid: false });
  const before = Int16Array.from(m.grid);
  shapeModel(m, { palette: 'all' });
  const { sx, sy, sz } = m, X = 2 * sx, Y = 2 * sy, Z = 2 * sz;
  const occ = (x, y, z) => { const p = at(m, x >> 1, y >> 1, z >> 1); return m.grid[p] >= 0 && (OCC[m.shape[p]] >> (((y & 1) << 2) | ((z & 1) << 1) | (x & 1)) & 1); };
  const seen = new Uint8Array(X * Y * Z), st = [];
  const push = (x, y, z) => { if (x < 0 || y < 0 || z < 0 || x >= X || y >= Y || z >= Z) return; const k = (y * Z + z) * X + x; if (seen[k] || occ(x, y, z)) return; seen[k] = 1; st.push(x, y, z); };
  for (let y = 0; y < Y; y++) for (let z = 0; z < Z; z++) for (let x = 0; x < X; x++) if (!x || !y || !z || x === X - 1 || y === Y - 1 || z === Z - 1) push(x, y, z);
  while (st.length) { const z = st.pop(), y = st.pop(), x = st.pop(); push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1); }
  let inside = 0, reached = 0, shaped = 0;
  // inside = air cells of the full model not reachable from outside (at block size)
  const outBlk = new Uint8Array(m.grid.length), s2 = [];
  const pb = (x, y, z) => { if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return; const p = at(m, x, y, z); if (outBlk[p] || before[p] >= 0) return; outBlk[p] = 1; s2.push(x, y, z); };
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) if (!x || !y || !z || x === sx - 1 || y === sy - 1 || z === sz - 1) pb(x, y, z);
  while (s2.length) { const z = s2.pop(), y = s2.pop(), x = s2.pop(); pb(x + 1, y, z); pb(x - 1, y, z); pb(x, y + 1, z); pb(x, y - 1, z); pb(x, y, z + 1); pb(x, y, z - 1); }
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    const p = at(m, x, y, z);
    if (m.shape[p]) shaped++;
    if (before[p] < 0 && !outBlk[p]) { inside++; if (seen[((2 * y) * Z + 2 * z) * X + 2 * x]) reached++; }
  }
  ok(inside > 50 && shaped > 20, `statue has a hollow inside (${inside} cells) and shaped cells (${shaped})`);
  ok(reached === 0, `hollow inside stays closed (${reached} inside cells reachable)`);
}
// 6. stair corners follow Java's rule: an L of stairs around a corner gets outer/inner shapes
{
  // a 4x4 pyramid step: 3x3 top on a 5x5 base -> the base ring cells are stairs; the ring's corners are outer
  const m = shapeModel(model(5, 2, 5, (x, y, z) => y === 0 || (x > 0 && x < 4 && z > 0 && z < 4) ? OAK : -1), { palette: 'all' });
  const d = (x, z) => decode(m.shape[at(m, x, 0, z)]);
  ok(d(2, 0).kind === 'stairs' && d(2, 0).facing === 2 && d(2, 0).corner === 0, 'north edge middle: stairs facing south, straight ' + JSON.stringify(d(2, 0)));
  ok(d(0, 2).facing === 1 && d(4, 2).facing === 3 && d(2, 4).facing === 0, 'other edges face the middle');
  // corner cells: up open and two sides open; no solid opposite on one axis... they stay full or get a corner
  const c = d(1, 0); // next to the corner on the north edge: its west neighbour (0,0) is a corner cell
  ok(c.kind === 'stairs', 'edge cell next to the corner is a stair');
}
// 7. exporter states, rotation, slug, palette pairs
{
  const s = stairCode(0, 1, 3);
  ok(JSON.stringify(javaState(OAK, s)) === JSON.stringify({ name: 'minecraft:oak_stairs', props: { facing: 'north', half: 'top', shape: 'outer_left', waterlogged: 'false' } }), 'java stairs state');
  ok(JSON.stringify(javaState(OAK, SLAB_BOTTOM)) === JSON.stringify({ name: 'minecraft:oak_slab', props: { type: 'bottom', waterlogged: 'false' } }), 'java slab state');
  ok(JSON.stringify(bedrockState(OAK, stairCode(1, 0))) === JSON.stringify({ name: 'minecraft:oak_stairs', states: { upside_down_bit: false, weirdo_direction: 0 } }), 'bedrock stairs east = weirdo 0');
  ok(bedrockState(id('stone'), stairCode(3, 1)).name === 'minecraft:normal_stone_stairs' && bedrockState(id('cobblestone'), 3).name === 'minecraft:stone_stairs', 'bedrock stone/cobblestone stairs ids');
  ok(JSON.stringify(bedrockState(OAK, 2).states) === '{"minecraft:vertical_half":"top"}', 'bedrock top slab');
  ok(decode(rotateShape(stairCode(0, 0, 2), 1)).facing === 1 && decode(rotateShape(stairCode(3, 1, 4), 2)).facing === 1 && rotateShape(1, 3) === 1, 'rotate');
  // facingModel turns stairs with the build: a stair facing the build's back (north) faces away from the player
  const m = model(3, 1, 2, () => OAK); m.shape = new Uint8Array(6); m.shape[0] = stairCode(0, 0);
  const want = { n: 0, e: 1, s: 2, w: 3 };
  for (const fc of 'nesw') { const f = facingModel(m, fc), k = f.shape.findIndex(v => v); ok(decode(f.shape[k]).facing === want[fc], `facing model ${fc} turns stairs`); }
  const plain = model(3, 1, 2, () => OAK), slug0 = buildSlug(plain);
  plain.shape = new Uint8Array(6); ok(buildSlug(plain) === slug0, 'slug unchanged by an all-full shape');
  plain.shape[2] = 1; ok(buildSlug(plain) !== slug0, 'slug changes with half blocks');
  const u = usedBlocks(plain);
  ok(u.states.length === 2 && u.at(OAK) === 0 && u.at(OAK, 1) === 1, 'usedBlocks pairs');
  ok(itemId(PINK) === 'pink_wool' && itemId(OAK, 7) === 'oak_stairs', 'itemId');
}
// w5b-infra: game targets (gamever.js). Concrete/wool halves only for Java 26; each bucket's blocks; exports read the model.
{
  const { paletteFor, PALETTES: P } = await import('../core.js');
  const { modelNeeds } = await import('../export-common.js');
  const { packFormat } = await import('../gamever.js');
  ok(substitutes('colors', 'java-26')[WHITE] === WHITE && substitutes('colors', 'bedrock')[WHITE] === -1, 'concrete slabs: Java 26 yes, Bedrock no');
  ok(substitutes('colors', 'java-1.21').every(v => v < 0), 'concrete slabs: not on Java 1.21');
  const n = t => BLOCKS.filter(P[paletteFor('all', t)].ok).length, newer = ['1.21', '1.21.4', '26.3'].map(v => BLOCKS.filter(b => b.since === v).length);
  ok(n('java-1.20') === BLOCKS.filter(P.all.ok).length, 'java-1.20 = the old default');
  ok(n('java-1.21') === n('java-1.20') + newer[0] && n('java-26') === n('java-1.20') + newer[0] + newer[1] + newer[2] && n('bedrock') === n('java-26'), 'buckets add 1.21 / 1.21.4 + 26.3 blocks: ' + [n('java-1.20'), n('java-1.21'), n('java-26'), n('bedrock')]);
  ok(BLOCKS.filter(P[paletteFor('all', 'java-1.21')].ok).every(b => b.since !== '1.21.4'), '1.21.x bucket has no pale oak or resin (1.21.4)');
  const half = { sx: 2, sy: 1, sz: 1, grid: Int16Array.of(WHITE, OAK), shape: Uint8Array.of(1, 0) };
  const need = modelNeeds(half);
  ok(need.java === '26.3' && need.javaOnly && need.pack === 121, 'modelNeeds: concrete slab -> Java 26.3, pack 121');
  ok(bedrockState(WHITE, 1).name === 'minecraft:white_concrete' && javaState(WHITE, 1).name === 'minecraft:white_concrete_slab', 'concrete slab: Java slab, Bedrock full block');
  ok(modelNeeds({ grid: Int16Array.of(OAK) }).pack === 15 && packFormat('1.21') === 48 && packFormat('1.21.4') === 61, 'pack formats');
}
console.log(fails ? `${fails} failures` : 'ok: shapes'); process.exit(fails ? 1 : 0);
