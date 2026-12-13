# Compares the maps a Bedrock server drew (test/game-bedrock-map.sh, bot output maps/map_<id>.json) with the
# predicted colors (expect.json from test/make-bedrock-map.mjs). Matches each map to its square by the map's
# origin (its center), prints per-square pixel differences and, for the calibration square, each palette block's
# real Bedrock color per shade beside the Java prediction. MAP MATCH / MAP DIFFER, exit 0/1.
# usage: python check_bedrock_map.py <workdir>
import glob, json, sys
from collections import Counter
W = sys.argv[1]
exp = json.load(open(f'{W}/gen/expect.json'))
maps = [json.load(open(f)) for f in glob.glob(f'{W}/maps/map_*.json')]
hexc = lambda v: f'{v:06x}' if v >= 0 else 'none'
allok, table = True, []
for s in exp['squares']:
    cx, cz = s['x0'] + 64, s['z0'] + 64
    got = [m for m in maps if m['origin']['x'] == cx and m['origin']['z'] == cz]
    if not got:
        allok = False
        print(f"{s['name']:8s} NO MAP centred at {cx},{cz} (maps seen: {[(m['origin']['x'], m['origin']['z'], m.get('scale')) for m in maps]})")
        continue
    m = max(got, key=lambda m: sum(v >= 0 for v in m['rgb']))
    rgb, want = m['rgb'], s['expect']
    diff = [k for k in range(128 * 128) if rgb[k] != want[k]]
    pairs = Counter((hexc(want[k]), hexc(rgb[k])) for k in diff)
    print(f"{s['name']:8s} map {m['id']} scale {m.get('scale')}: {128 * 128 - len(diff)}/{128 * 128} pixels as predicted"
          + (f"; top differences (want -> got): {pairs.most_common(6)}" if diff else '')
          + (f"  [mapart.js bytes agree with the built world: {s['mapart_agrees']}]" if 'mapart_agrees' in s else ''))
    allok &= not diff and s.get('mapart_agrees', True)
    if s['name'] == 'calib':
        for jid, bid, color, x, z in exp['calib']:
            row = []
            for dz, shade in ((1, 'high'), (2, 'normal'), (3, 'low')):
                k = (z + dz - s['z0']) * 128 + x - s['x0']
                row.append((shade, hexc(want[k]), hexc(rgb[k])))
            table.append((jid, bid, color, row))
if table:
    bad = [t for t in table if any(w != g for _, w, g in t[3])]
    print(f'calibration: {len(table) - len(bad)} of {len(table)} palette blocks draw exactly the Java color in all 3 shades')
    with open(f'{W}/bedrock-map-colors.tsv', 'w') as f:
        f.write('java_id\tbedrock_id\tjava_map_color\tshade\tjava_rgb\tbedrock_rgb\n')
        for jid, bid, color, row in table:
            for shade, w, g in row: f.write(f'{jid}\t{bid}\t{color}\t{shade}\t{w}\t{g}\n')
    for jid, bid, color, row in bad[:40]: print('  ', jid, bid, color, ' '.join(f'{s}:{w}->{g}' for s, w, g in row))
print('MAP MATCH' if allok else 'MAP DIFFER')
sys.exit(0 if allok else 1)
