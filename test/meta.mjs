// The social-card tags in index.html must point at the same host as config.js SITE_URL (crawlers don't run JS,
// so the address is written in both places), and the card image they name must exist at 1200 x 630.
import { readFileSync } from 'node:fs';
import { SITE_URL } from '../config.js';
const root = new URL('../', import.meta.url), html = readFileSync(new URL('index.html', root), 'utf8');
let bad = 0;
const ok = (c, msg) => { console.log(c ? 'ok  ' : 'FAIL', msg); if (!c) bad++; };
const tags = [...html.matchAll(/<meta (?:property|name)="((?:og|twitter):(?:url|image))" content="([^"]+)">/g)];
ok(tags.length === 3, `og:url, og:image, twitter:image present (${tags.map(t => t[1]).join(', ')})`);
for (const [, k, v] of tags) ok(new URL(v).host === SITE_URL, `${k} host ${new URL(v).host} = SITE_URL ${SITE_URL}`);
const png = readFileSync(new URL('og.png', root));
ok(png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 630, `og.png is ${png.readUInt32BE(16)} x ${png.readUInt32BE(20)}`);
process.exit(bad ? 1 : 0);
