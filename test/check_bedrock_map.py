# Compares each palette block's Bedrock map color (as the game reported it, test/game-bedrock-map.sh) with Java's
# base map color for the same block (expect.json from test/make-bedrock-map.mjs). Writes bedrock-map-colors.tsv.
# A block counts as the same only if the game placed the expected block and its 8-bit RGB equals Java's exactly.
# Prints MAP COLORS SAME / MAP COLORS DIFFER, exit 0/1.
# usage: python check_bedrock_map.py <workdir>
import json, re, sys
W = sys.argv[1]
exp = json.load(open(f'{W}/gen/expect.json'))
log = open(f'{W}/log.txt').read()
got = {(int(m[1]), int(m[2]), int(m[3])): (m[4], m[5], m[6], m[7]) for m in
       re.finditer(r'BSMAPCOLOR (-?\d+) (-?\d+) (-?\d+) (\S+) (\S+) (\S+) (\S+)', log)}
rgb = lambda s: None if s == 'none' else tuple(round(float(v) * 255) for v in s.split(',')[:3])
hexc = lambda t: 'none' if t is None else '%02x%02x%02x' % t
same, diff, missing = [], [], []
with open(f'{W}/bedrock-map-colors.tsv', 'w') as f:
    f.write('java_id\tbedrock_block\tjava_map_color_id\tjava_rgb\tbedrock_rgb\tbedrock_tinted_rgb\ttint_method\n')
    for x, y, z, jid, bstate, cid, base in exp:
        g = got.get((x, y, z))
        if not g: missing.append(jid); continue
        typ, col, tint, method = g
        want = ((base >> 16) & 255, (base >> 8) & 255, base & 255)
        b, t = rgb(col), rgb(tint)
        f.write(f'{jid}\t{typ}\t{cid}\t{hexc(want)}\t{hexc(b)}\t{hexc(t)}\t{method}\n')
        placed = typ == bstate.split(' ')[0]
        (same if placed and b == want else diff).append((jid, typ, cid, hexc(want), hexc(b), hexc(t), method, placed))
print(f'palette blocks: {len(exp)}; reported by the game: {len(got)}; missing: {len(missing)} {missing[:5]}')
print(f'same map color as Java: {len(same)}; different: {len(diff)}')
for d in diff[:60]: print('  %-28s %-30s java color %2d %s  bedrock %s  tinted %s  %s%s' % (d[0], d[1], d[2], d[3], d[4], d[5], d[6], '' if d[7] else '  WRONG BLOCK'))
ok = not diff and not missing and len(got) == len(exp)
print('MAP COLORS SAME' if ok else 'MAP COLORS DIFFER')
sys.exit(0 if ok else 1)
