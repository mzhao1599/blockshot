// W16: the first example's prebaked first build (gallery/<id>-job.bin, read by gallery.js firstJob) must match its
// sources: the photo, depth and mask files and the item's settings and mode. A stale file would show a first frame
// the visitor's next slider move doesn't reproduce. Re-bake: node test/browser.mjs job <url> gallery/<id>-job.bin
// Run: node test/job.mjs   (exit 1 on a mismatch)
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ITEMS, JOB_HEAD } from '../gallery.js';

const dir = new URL('../gallery/', import.meta.url);
// sha256 over what the first build is made from (the bake writes it into the file's header)
export function jobHash(item) {
  const h = createHash('sha256');
  for (const f of [`${item.id}.webp`, `${item.id}-depth.png`, ...(item.mask ? [`${item.id}-mask.png`] : [])]) h.update(readFileSync(new URL(f, dir)));
  h.update(JSON.stringify({ settings: item.settings, mode: item.mode || null }));
  return h.digest();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let bad = 0;
  const ok = (c, msg) => { console.log(c ? 'ok  ' : 'FAIL', msg); if (!c) bad++; };
  const item = ITEMS[0], f = new URL(`${item.id}-job.bin`, dir);
  ok(existsSync(f), `gallery/${item.id}-job.bin exists`);
  if (existsSync(f)) {
    const b = readFileSync(f), w = b.readUInt16LE(4), h = b.readUInt16LE(6);
    ok(b.toString('latin1', 0, 4) === 'BSJ1', 'magic BSJ1');
    ok(w === item.settings.w, `width ${w} = settings.w ${item.settings.w}`);
    ok(b.length === JOB_HEAD + w * h * 8, `size ${b.length} = header + ${w} x ${h} x (4 RGBA + 4 depth)`);
    ok(b.subarray(8, 40).equals(jobHash(item)), 'sources hash matches (photo, depth, mask, settings, mode); else re-bake');
    const rgba = b.subarray(JOB_HEAD, JOB_HEAD + w * h * 4), depth = new Float32Array(b.buffer.slice(b.byteOffset + JOB_HEAD + w * h * 4, b.byteOffset + b.length));
    let opaque = 0; for (let p = 0; p < w * h; p++) if (rgba[p * 4 + 3] > 127) opaque++;
    ok(opaque > w * h / 10 && opaque < w * h, `cut-out subject: ${opaque} of ${w * h} pixels opaque`);
    ok(depth.every(v => v >= 0 && v <= 255) && depth.some(v => v > 0), 'depth in 0..255');
  }
  process.exit(bad ? 1 : 0);
}
