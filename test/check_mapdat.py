# Reads the maps the game drew (every .dat with a colors array: centerX/centerZ/scale/colors) and compares each with the
# bytes mapart.js predicted for that map tile. The shifted negative-control tile must NOT match.
# usage: python check_mapdat.py <world dir> <exportdir>
import glob, json, os, sys, nbtlib
world, d = sys.argv[1], sys.argv[2]
tiles = json.load(open(f'{d}/tiles.json')); maps = {}
for f in glob.glob(f'{world}/**/*.dat', recursive=True):
    try: t = nbtlib.load(f)
    except Exception: continue
    data = t.get('data', t)
    if 'colors' not in data: continue
    m, key = (int(data.get('scale', 0)), bytes(int(v) & 255 for v in data['colors']), f), (int(data['xCenter']), int(data['zCenter']))
    if key not in maps or m[1].count(0) < maps[key][1].count(0): maps[key] = m  # several maps of one spot: the most drawn
print(f'{len(maps)} maps on disk: {sorted(maps)}')
bad = 0
for case, i, j, cx, cz, _, neg in tiles:
    exp = json.load(open(f'{d}/{case}.json')); w = 128 * exp['tiles'][0]
    want = bytes(exp['map'][(j * 128 + pz) * w + i * 128 + px] for pz in range(128) for px in range(128))
    if (cx, cz) not in maps: print(f'FAIL {case} ({i},{j}) center {cx},{cz}: no map'); bad += 1; continue
    scale, got, f = maps[(cx, cz)]
    diff = sum(a != b for a, b in zip(got, want)); empty = got.count(0)
    good = scale == 0 and (diff > 0 if neg else diff == 0)
    print(f'{"PASS" if good else "FAIL"} {case}{" (shifted 1 block, must differ)" if neg else ""} map ({i},{j}) center {cx},{cz} '
          f'scale {scale}: {diff} of 16384 pixels differ, {empty} unexplored, file {os.path.relpath(f, world)}')
    bad += not good
print('MAP PASS' if not bad else f'MAP FAIL ({bad})'); sys.exit(1 if bad else 0)
