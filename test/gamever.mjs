// Finding 1 (breakit 18d968a): a build at the default target must load on the oldest Java we support, and every
// export's claimed version must be what its pack needs. Builds the app's way (paletteFor + matchBlocks + shapeModel,
// smooth on) for every preset, statue and relief, at DEFAULT_TARGET and at each Java target.
// Run: node test/gamever.mjs   (exit 1 on any failure)
import { matchBlocks, voxelize, voxelizeStatue, inflate, paletteFor } from '../core.js';
import { shapeModel } from '../shapes.js';
import { DEFAULT_TARGET, TARGETS, target } from '../gamever.js';
import { modelNeeds } from '../export-common.js';
import { exportDatapack, datapackInfo } from '../export-java.js';
import { inflateRawSync } from 'zlib';

const fails = [], ok = (c, m) => { if (!c) fails.push(m); };
// a hue sweep over a round subject (like test/make-game.mjs picked())
function build(preset, t, relief) {
  const w = 56, h = 40, rgba = new Uint8ClampedArray(w * h * 4), mask = new Uint8Array(w * h);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const p = v * w + u, a = 2 * Math.PI * u / w, l = 0.35 + 0.5 * v / h;
    [Math.cos(a), Math.cos(a - 2.1), Math.cos(a + 2.1)].forEach((c, k) => { rgba[p * 4 + k] = 255 * Math.min(1, Math.max(0, l + 0.45 * c)); });
    rgba[p * 4 + 3] = 255; mask[p] = (u - 28) ** 2 / 729 + (v - 22) ** 2 / 324 < 1 ? 1 : 0;
  }
  const pal = paletteFor(preset, t), blocks = matchBlocks(rgba, mask, w, h, pal, 0);
  const m = relief
    ? voxelize({ blocks, depth: Float32Array.from(mask, (k, p) => k ? 1 - Math.hypot((p % w - 28) / 28, ((p / w | 0) - 22) / 18) : 0), alpha: mask.map(k => k * 255), w, h, maxDepth: 8, cutoff: 0, solid: false })
    : voxelizeStatue({ blocks, dark: blocks, depth: null, mask, shape: inflate(mask, w, h), w, h, scale: 1, solid: false });
  return shapeModel(m, { palette: pal, version: t });
}
// pack.mcmeta's pack_format, read from the datapack zip (stored or deflated entry)
function packFormatOf(zip) {
  const b = Buffer.from(zip);
  for (let p = 0; p + 30 < b.length && b.readUInt32LE(p) === 0x04034b50;) {
    const method = b.readUInt16LE(p + 8), size = b.readUInt32LE(p + 18), nl = b.readUInt16LE(p + 26), xl = b.readUInt16LE(p + 28);
    const name = b.toString('utf8', p + 30, p + 30 + nl), data = b.subarray(p + 30 + nl + xl, p + 30 + nl + xl + size);
    if (name === 'pack.mcmeta') return JSON.parse((method ? inflateRawSync(data) : data).toString()).pack.pack_format;
    p += 30 + nl + xl + size;
  }
}
const PACK = { '1.20.1': 15, '1.21': 48, '1.21.4': 61, '26.3': 121 };
ok(target(DEFAULT_TARGET).java === '1.20.1', `default target ${DEFAULT_TARGET} is Java ${target(DEFAULT_TARGET).java}, not the oldest supported (1.20.1)`);
for (const preset of ['cheap', 'colors', 'all']) for (const relief of [false, true]) {
  const what = `${preset} ${relief ? 'relief' : 'statue'}`;
  const d = build(preset, DEFAULT_TARGET, relief), nd = modelNeeds(d);
  // concrete + wool have no slabs before Java 26.x, so 'colors' stays full blocks at 1.20 (the upgrade's reason to exist)
  if (preset !== 'colors') ok(d.shape && d.shape.some(s => s), `${what} at the default target has no slabs or stairs (smooth edges proved nothing)`);
  ok(nd.java === '1.20.1' && nd.pack === 15, `${what} at the default target needs Java ${nd.java} (pack ${nd.pack}), not 1.20.1`);
  for (const [t, { java }] of Object.entries(TARGETS)) {
    if (TARGETS[t].bedrock) continue;
    const m = build(preset, t, relief), n = modelNeeds(m), zip = await exportDatapack(m), info = datapackInfo(m);
    ok(available(n.java, java), `${what} for ${t} needs Java ${n.java}, newer than the target ${java}`);
    const claim = info.steps.join(' ').match(/Works on Java (\S+) and newer/)?.[1], pf = packFormatOf(zip);
    ok(claim === n.java, `${what} for ${t}: steps claim Java ${claim}, model needs ${n.java}`);
    ok(pf === PACK[n.java], `${what} for ${t}: pack_format ${pf} but the claim ${n.java} is pack ${PACK[n.java]}`);
    if (t === 'java-26' && preset !== 'all') ok(n.java === '26.3', `${what} for java-26 uses no 26.3 blocks (needs ${n.java}): the upgrade would change nothing`);
  }
}
function available(need, have) { const v = s => s.split('.').map(Number), a = v(need), b = v(have); for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0); return true; }
console.log(fails.length ? 'FAIL\n' + fails.join('\n') : 'ok: default target loads on Java 1.20.1; every Java target claims exactly what its pack needs');
process.exit(fails.length ? 1 : 0);
