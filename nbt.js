// Minimal NBT writer (big-endian for Java, little-endian for Bedrock) + .litematic (Litematica) and .schem (Sponge v2) exporters.
import { BLOCKS } from './core.js';
import { javaName, javaProps } from './export-common.js';

const T = { byte: 1, short: 2, int: 3, long: 4, bytes: 7, str: 8, list: 9, comp: 10, ints: 11, longs: 12 };
export const n = {
  byte: v => ({ t: 'byte', v }), short: v => ({ t: 'short', v }), int: v => ({ t: 'int', v }),
  long: v => ({ t: 'long', v: BigInt(v) }), str: v => ({ t: 'str', v }), bytes: v => ({ t: 'bytes', v }),
  ints: v => ({ t: 'ints', v }), longs: v => ({ t: 'longs', v }),
  list: (of, v) => ({ t: 'list', of, v }), comp: v => ({ t: 'comp', v }),
};

class W {
  constructor(le = false) { this.le = le; this.buf = new Uint8Array(1 << 16); this.dv = new DataView(this.buf.buffer); this.p = 0; }
  need(k) {
    if (this.p + k <= this.buf.length) return;
    let len = this.buf.length * 2; while (len < this.p + k) len *= 2;
    const b = new Uint8Array(len); b.set(this.buf); this.buf = b; this.dv = new DataView(b.buffer);
  }
  u8(v) { this.need(1); this.dv.setInt8(this.p, v); this.p += 1; }
  i16(v) { this.need(2); this.dv.setInt16(this.p, v, this.le); this.p += 2; }
  u16(v) { this.need(2); this.dv.setUint16(this.p, v, this.le); this.p += 2; }
  i32(v) { this.need(4); this.dv.setInt32(this.p, v, this.le); this.p += 4; }
  i64(v) { this.need(8); this.dv.setBigInt64(this.p, BigInt.asIntN(64, v), this.le); this.p += 8; }
  raw(a) { this.need(a.length); this.buf.set(a, this.p); this.p += a.length; }
  str(s) { const b = new TextEncoder().encode(s); this.u16(b.length); this.raw(b); }
}

function payload(w, tag) {
  const { t, v } = tag;
  switch (t) {
    case 'byte': return w.u8(v);
    case 'short': return w.i16(v);
    case 'int': return w.i32(v);
    case 'long': return w.i64(v);
    case 'str': return w.str(v);
    case 'bytes': w.i32(v.length); return w.raw(new Uint8Array(v.buffer, v.byteOffset, v.length));
    case 'ints': w.i32(v.length); for (const x of v) w.i32(x); return;
    case 'longs': w.i32(v.length); for (const x of v) w.i64(x); return;
    case 'list':
      // v: array of {v} items, an Int32Array (int lists, fast path), or {count, items: iterable of {v}} (streamed)
      w.u8(T[tag.of]);
      if (tag.of === 'int' && ArrayBuffer.isView(v)) {
        w.i32(v.length); w.need(v.length * 4);
        for (let i = 0; i < v.length; i++) { w.dv.setInt32(w.p, v[i], w.le); w.p += 4; }
        return;
      }
      if (!Array.isArray(v)) { w.i32(v.count); let k = 0; for (const x of v.items) { payload(w, { t: tag.of, ...x }); k++; } if (k !== v.count) throw new Error('list count'); return; }
      w.i32(v.length); for (const x of v) payload(w, { t: tag.of, ...x }); return;
    case 'comp':
      for (const [k, x] of Object.entries(v)) { w.u8(T[x.t]); w.str(k); payload(w, x); }
      return w.u8(0);
  }
  throw new Error('bad tag ' + t);
}

export function encode(rootName, root, littleEndian = false) {
  const w = new W(littleEndian);
  w.u8(T.comp); w.str(rootName); payload(w, root);
  return w.buf.slice(0, w.p);
}

export async function gzip(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// Java 1.20.1. Newer games upgrade older data on load; older games reject newer data.
export const DATA_VERSION = 3465;

function usedPalette(m) {
  const ids = [...m.counts.keys()].sort((a, b) => a - b);
  const map = new Map(ids.map((b, k) => [b, k + 1])); // 0 = air
  return { ids, map };
}

// Litematica: entries packed tightly and allowed to span two longs.
// index = (y*sizeZ + z)*sizeX + x, bits = max(2, ceil(log2(paletteSize)))
export function packLitematica(values, paletteSize) {
  const bits = Math.max(2, Math.ceil(Math.log2(paletteSize)));
  const out = new BigUint64Array(Math.ceil(values.length * bits / 64));
  for (let i = 0; i < values.length; i++) {
    const v = BigInt(values[i]);
    if (!v) continue;
    const bit = i * bits, s = bit >> 6, e = (bit + bits - 1) >> 6, off = bit & 63;
    out[s] |= (v << BigInt(off)) & 0xFFFFFFFFFFFFFFFFn;
    if (s !== e) out[e] |= v >> BigInt(64 - off);
  }
  return out;
}

export function litematic(m, name = 'Blockshot build') {
  const { ids, map } = usedPalette(m);
  const vol = m.sx * m.sy * m.sz;
  const vals = new Uint32Array(vol);
  for (let i = 0; i < vol; i++) { const b = m.grid[i]; if (b >= 0) vals[i] = map.get(b); }
  const packed = packLitematica(vals, ids.length + 1);
  const xyz = (x, y, z) => n.comp({ x: n.int(x), y: n.int(y), z: n.int(z) });
  const now = Date.now();
  const root = n.comp({
    MinecraftDataVersion: n.int(DATA_VERSION),
    Version: n.int(6),
    SubVersion: n.int(1),
    Metadata: n.comp({
      Name: n.str(name), Author: n.str('Blockshot'), Description: n.str('Made from a photo with Blockshot'),
      RegionCount: n.int(1), TotalBlocks: n.int(m.total), TotalVolume: n.int(vol),
      TimeCreated: n.long(now), TimeModified: n.long(now), EnclosingSize: xyz(m.sx, m.sy, m.sz),
    }),
    Regions: n.comp({
      Main: n.comp({
        Position: xyz(0, 0, 0), Size: xyz(m.sx, m.sy, m.sz),
        BlockStatePalette: n.list('comp', [{ v: { Name: n.str('minecraft:air') } },
          ...ids.map(b => {
            const v = { Name: n.str(javaName(BLOCKS[b])) }, p = Object.entries(javaProps(BLOCKS[b]));
            if (p.length) v.Properties = n.comp(Object.fromEntries(p.map(([k, x]) => [k, n.str(x)])));
            return { v };
          })]),
        BlockStates: n.longs([...packed]),
        TileEntities: n.list('comp', []), Entities: n.list('comp', []),
        PendingBlockTicks: n.list('comp', []), PendingFluidTicks: n.list('comp', []),
      }),
    }),
  });
  return gzip(encode('', root));
}

// Sponge schematic v2 (WorldEdit, FAWE, Axiom). index = (y*Length + z)*Width + x, varint block data.
export function schem(m) {
  const { ids, map } = usedPalette(m);
  const pal = { 'minecraft:air': n.int(0) };
  ids.forEach(b => {
    const p = Object.entries(javaProps(BLOCKS[b])).map(([k, x]) => `${k}=${x}`).join(',');
    pal[javaName(BLOCKS[b]) + (p ? `[${p}]` : '')] = n.int(map.get(b));
  });
  const vol = m.sx * m.sy * m.sz;
  const data = [];
  for (let i = 0; i < vol; i++) {
    let v = m.grid[i] >= 0 ? map.get(m.grid[i]) : 0;
    while (v >= 0x80) { data.push((v & 0x7f) | 0x80); v >>>= 7; }
    data.push(v);
  }
  const root = n.comp({
    Version: n.int(2), DataVersion: n.int(DATA_VERSION),
    Width: n.short(m.sx), Height: n.short(m.sy), Length: n.short(m.sz),
    Offset: n.ints([0, 0, 0]), PaletteMax: n.int(ids.length + 1), Palette: n.comp(pal),
    BlockData: n.bytes(Int8Array.from(data, x => (x << 24) >> 24)),
    BlockEntities: n.list('comp', []),
  });
  return gzip(encode('Schematic', root));
}
