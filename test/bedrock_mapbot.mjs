// A tiny Bedrock client (offline login, no Xbox account) for the Bedrock map test: it joins a Bedrock Dedicated
// Server, and whenever a filled map turns up in its inventory it asks the server for that map's pixels
// (map_info_request) and writes every map the server sends to <outdir>/map_<id>.json:
// { id, origin, scale, width, height, rgb: [0xRRGGBB x width*height] } (the server's pixels, as the client draws them).
// The console moves and equips it (tp / replaceitem); the server fills a map while a player holds it.
// Needs the bedrock-protocol npm package (test-only; NODE_PATH points at its node_modules).
// usage: node test/bedrock_mapbot.mjs <port> <name> <outdir> [version]
import { createRequire } from 'module';
import { writeFileSync, mkdirSync } from 'fs';
const require = createRequire(import.meta.url);
const bedrock = require(require.resolve('bedrock-protocol', { paths: (process.env.NODE_PATH || '').split(':') }));
const [port, name, out, version = '1.26.70'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const client = bedrock.createClient({ host: '127.0.0.1', port: +port, username: name, offline: true, version,
  raknetBackend: 'jsp-raknet', skipPing: true, connectTimeout: 60000 });
const asked = new Map(), maps = new Map();
// any map_uuid inside a packet (item NBT, simplified or tagged form)
function uuids(o, acc = new Set(), depth = 0) {
  if (!o || typeof o !== 'object' || depth > 30) return acc;
  for (const [k, v] of Object.entries(o)) {
    if (k === 'map_uuid') {
      let x = v && typeof v === 'object' && 'value' in v ? v.value : v;
      if (Array.isArray(x)) x = (BigInt(x[0]) << 32n) | (BigInt(x[1]) & 0xffffffffn);
      acc.add(BigInt.asIntN(64, BigInt(x)).toString());
    } else uuids(v, acc, depth + 1);
  }
  return acc;
}
const ask = id => { client.queue('map_info_request', { map_id: BigInt(id), client_pixels: [] }); asked.set(id, Date.now()); };
client.on('spawn', () => console.log('BOT spawned'));
client.on('packet', p => {
  const { name: n, params } = p.data;
  if (n === 'clientbound_map_item_data') {
    const id = String(params.map_id), px = params.pixels;
    console.log(`BOT map ${id} origin=${JSON.stringify(params.origin)} scale=${params.scale} ${params.width}x${params.height}@${params.x_offset},${params.y_offset} pixels=${px ? px.length : 0}`);
    if (!px || !px.length) return;
    const m = maps.get(id) || { id, origin: params.origin, scale: params.scale, width: 128, height: 128, rgb: new Array(128 * 128).fill(-1) };
    for (let j = 0; j < params.height; j++) for (let i = 0; i < params.width; i++) {
      const v = px[j * params.width + i] >>> 0; // ABGR little-endian int: r is the low byte
      m.rgb[(params.y_offset + j) * 128 + params.x_offset + i] = ((v & 255) << 16) | (v & 0xff00) | (v >> 16 & 255);
    }
    m.origin = params.origin; maps.set(id, m);
    writeFileSync(`${out}/map_${id}.json`, JSON.stringify(m));
    return;
  }
  if (/inventory|equipment|item/.test(n)) for (const id of uuids(params)) if (!asked.has(id) || Date.now() - asked.get(id) > 3000) { console.log(`BOT sees map ${id} in ${n}`); ask(id); }
});
// keep asking for every map seen: the server fills it over a few seconds while the bot holds it
setInterval(() => { for (const id of asked.keys()) ask(id); }, 4000);
client.on('kick', r => { console.log('BOT kicked', JSON.stringify(r)); process.exit(1); });
client.on('error', e => { console.log('BOT error', e?.message || e); });
client.on('close', () => { console.log('BOT closed'); process.exit(0); });
