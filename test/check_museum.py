# Independent check of the museum exports (museum.datapack.zip, museum.mcpack from test/make-game.mjs) with nbtlib.
# It lays the museum out again from the written rules (not from export-museum.js), runs the generated functions the
# way the games do (Java /place rotation about the placement corner; Bedrock /structure load at the lower corner),
# and compares every block, both sign blocks' facing and the sign text, for all 4 player facings.
# Rules: builds go left to right in rows at most 200 wide (pedestal = build + 1 each side, 3 between pedestals),
# each row centred; the front row's sign stands 2 ahead of the player, its pedestal starts 1 row behind the sign,
# the build stands on the pedestal (y 1) one row further in; the next row starts 4 behind the deepest pedestal.
# Sign: on a polished andesite block, centred on its build (x = sx // 2), text facing the player.
# usage: python check_museum.py <outdir>
import gzip, io, json, re, sys, zipfile, nbtlib

GAP, ROW_MAX, GAP_X, AISLE = 2, 200, 3, 4
FACE = {'n': ((0, -1), (1, 0)), 's': ((0, 1), (-1, 0)), 'e': ((1, 0), (0, 1)), 'w': ((-1, 0), (0, -1))}
SIGN = {'n': 0, 's': 8, 'e': 4, 'w': 12}  # rotation whose text faces a player looking this way
ROT = {'none': (lambda x, z: (x, z), 0), '180': (lambda x, z: (-x, -z), 8),
       'clockwise_90': (lambda x, z: (-z, x), 4), 'counterclockwise_90': (lambda x, z: (z, -x), 12)}
STONE = 'minecraft:polished_andesite'
fails = []

def ok(c, msg):
    if not c: fails.append(msg)
    return c

def layout(builds):
    """hall cells: (hx, y, dist) -> ('build', i, jn, bn) | ('stone',) | ('sign', i); plus hall width"""
    rows, row = [], None
    for i, b in enumerate(builds):
        w = b['size'][0] + 2
        if row is None or row['w'] + GAP_X + w > ROW_MAX:
            row = {'w': -GAP_X, 'items': []}; rows.append(row)
        row['items'].append((i, row['w'] + GAP_X)); row['w'] += GAP_X + w
    hx = max(r['w'] for r in rows); cells = {}; base = 0
    for r in rows:
        left = (hx - r['w']) // 2; deep = 0
        for i, at in r['items']:
            sx, sy, sz = builds[i]['size']; x0 = left + at; deep = max(deep, sz)
            cells[(x0 + 1 + sx // 2, 0, base)] = ('stone',)
            cells[(x0 + 1 + sx // 2, 1, base)] = ('sign', i)
            for px in range(sx + 2):
                for pd in range(sz + 2): cells[(x0 + px, 0, base + 1 + pd)] = ('stone',)
            for x, y, z, jn, bn in builds[i]['vox']: cells[(x0 + 1 + x, 1 + y, base + 2 + (sz - 1 - z))] = ('build', i, jn, bn)
        base += deep + 3 + AISLE
    return hx, cells

def world_want(hx, cells, fc, ed):
    (fx, fz), (rx, rz) = FACE[fc]; out = {}
    for (x, y, d), c in cells.items():
        fwd, lat = GAP + d, x - hx // 2
        key = (fx * fwd + rx * lat, y, fz * fwd + rz * lat)
        if c[0] == 'stone': out[key] = (STONE, {})
        elif c[0] == 'sign': out[key] = ('minecraft:oak_sign', {'rotation': str(SIGN[fc])}) if ed == 'java' else ('minecraft:standing_sign', {'ground_sign_direction': SIGN[fc]})
        else: out[key] = (c[2] if ed == 'java' else c[3], None)  # build blocks: id only (states are the exporters' own test)
    return out

def same(world, want, tag):
    bad = [k for k in set(world) | set(want) if k not in world or k not in want or world[k][0] != want[k][0]
           or (want[k][1] is not None and {a: v for a, v in world[k][1].items() if a in want[k][1]} != want[k][1])]
    ok(not bad, f'{tag}: {len(world)} placed vs {len(want)} wanted, {len(bad)} differ, e.g. {[(k, world.get(k), want.get(k)) for k in sorted(bad)[:3]]}')

def plain(v): return {str(k): (str(x) if isinstance(x, str) else int(x)) for k, x in v.items()}

def java(d, exp, hx, cells, titles):
    z = zipfile.ZipFile(f'{d}/museum.datapack.zip'); ok(z.testzip() is None, 'zip crc')
    meta = json.loads(z.read('pack.mcmeta'))['pack']
    ok(meta['pack_format'] == 15 and meta['supported_formats'] == {'min_inclusive': 15, 'max_inclusive': meta['max_format']} and meta['min_format'] == 15, f'mcmeta {meta}')
    slug, names, texts = exp['slug'], set(z.namelist()), {}
    for fn, st in (('functions', 'structures'), ('function', 'structure')):
        main = z.read(f'data/blockshot/{fn}/{slug}.mcfunction').decode()
        for fc in FACE:
            ok(f'function blockshot:{slug}/{fc}' in main, f'main calls {fc}')
            world = {}
            for line in z.read(f'data/blockshot/{fn}/{slug}/{fc}.mcfunction').decode().splitlines():
                mt = re.fullmatch(r'place template (\S+) ~(-?\d+) ~(-?\d+) ~(-?\d+) (\S+)', line)
                if not mt: ok(line in ('', 'tag @s add blockshot_placed'), f'odd line {line}'); continue
                path = f'data/{mt[1].split(":")[0]}/{st}/{mt[1].split(":")[1]}.nbt'
                if not ok(path in names, f'missing {path}'): continue
                t = nbtlib.File.parse(io.BytesIO(gzip.decompress(z.read(path))))
                ok(int(t['DataVersion']) == 3465, 'DataVersion'); size = [int(v) for v in t['size']]
                pal = [(str(p['Name']), plain(p.get('Properties', {}))) for p in t['palette']]
                turn, quarter = ROT[mt[5]]
                for b in t['blocks']:
                    x, y, zz = (int(v) for v in b['pos']); ok(all(0 <= a < s for a, s in zip((x, y, zz), size)), 'pos in size')
                    wx, wz = turn(x, zz); key = (int(mt[2]) + wx, int(mt[3]) + y, int(mt[4]) + wz)
                    name, props = pal[int(b['state'])]
                    if 'rotation' in props: props = {**props, 'rotation': str((int(props['rotation']) + quarter) % 16)}
                    ok(key not in world, f'java overlap {key}'); world[key] = (name, props)
                    if 'nbt' in b:
                        e = b['nbt']; ok(str(e['id']) == 'minecraft:sign' and int(e['is_waxed']) == 1, 'sign entity id/waxed')
                        texts[(fn, fc, key)] = [json.loads(str(m))['text'] for m in e['front_text']['messages']]
                        ok(all(json.loads(str(m)) == {'text': ''} for m in e['back_text']['messages']), 'back text empty')
            want = world_want(hx, cells, fc, 'java'); same(world, want, f'java {fn} {fc}')
            for key, (name, _) in want.items():
                if name != 'minecraft:oak_sign': continue
                got = texts.get((fn, fc, key))
                ok(got is not None and len(got) == 4, f'java sign text at {key}')
    # each sign's lines read back as its title
    for (fn, fc, key), lines in texts.items():
        ok(' '.join(l for l in lines if l) in titles, f'java sign {fc} {key} says {lines}')
    ok(len(texts) == 2 * 4 * len(titles), f'java sign count {len(texts)}')

def bedrock(d, exp, hx, cells, titles):
    z = zipfile.ZipFile(f'{d}/museum.mcpack'); ok(z.testzip() is None, 'mcpack crc')
    slug = exp['slug']; main = z.read(f'functions/blockshot/{slug}.mcfunction').decode(); texts = []
    for fc in FACE:
        ok(f'function blockshot/{slug}/{fc}' in main, f'bedrock main calls {fc}')
        world = {}
        for line in z.read(f'functions/blockshot/{slug}/{fc}.mcfunction').decode().splitlines():
            mt = re.fullmatch(r'structure load "blockshot:(\S+)" ~(-?\d+) ~(-?\d+) ~(-?\d+)', line)
            if not mt: ok(line in ('', 'tag @s add blockshot_placed'), f'odd line {line}'); continue
            t = nbtlib.File.parse(io.BytesIO(z.read(f'structures/blockshot/{mt[1]}.mcstructure')), byteorder='little')
            sx, sy, sz = (int(v) for v in t['size']); ok(sx <= 64 and sy <= 256 and sz <= 64, f'tile {sx},{sy},{sz}')
            s = t['structure']; l0 = [int(v) for v in s['block_indices'][0]]
            ok(len(l0) == sx * sy * sz and all(int(v) == -1 for v in s['block_indices'][1]), 'layers')
            pal = [(str(p['name']), plain(p['states'])) for p in s['palette']['default']['block_palette']]
            ents = s['palette']['default']['block_position_data']
            for i, v in enumerate(l0):
                if v < 0: continue
                x, y, zz = i // (sy * sz), (i // sz) % sy, i % sz
                key = (int(mt[2]) + x, int(mt[3]) + y, int(mt[4]) + zz); ok(key not in world, 'bedrock overlap'); world[key] = pal[v]
                if pal[v][0] == 'minecraft:standing_sign':
                    e = ents.get(str(i)); ok(e is not None, f'bedrock sign entity at index {i}')
                    if e is not None:
                        be = e['block_entity_data']; ok(str(be['id']) == 'Sign', 'bedrock sign id')
                        texts.append(str(be['FrontText']['Text']))
        same(world, world_want(hx, cells, fc, 'bedrock'), f'bedrock {fc}')
    for t in texts: ok(t.replace('\n', ' ') in titles, f'bedrock sign says {t!r}')
    ok(len(texts) == 4 * len(titles), f'bedrock sign count {len(texts)}')

d = sys.argv[1]; exp = json.load(open(f'{d}/museum.json'))
hx, cells = layout(exp['builds'])
titles = [b['title'] or f'Build {i + 1}' for i, b in enumerate(exp['builds'])]
# the hall-frame voxels the game tests use must match this independent layout
ok(exp['size'][0] == hx, f'hall width {exp["size"][0]} vs {hx}')
hd = exp['size'][2]
mine = {(x, y, hd - 1 - z): (jn, bn) for x, y, z, jn, bn, jp, bp in exp['vox']}
spec = {k: ((STONE, STONE) if c[0] == 'stone' else ('minecraft:oak_sign', 'minecraft:standing_sign') if c[0] == 'sign' else (c[2], c[3])) for k, c in cells.items()}
ok(mine == spec, f'museum.json hall voxels vs independent layout: {len(mine)} vs {len(spec)}')
ok(hd == max(k[2] for k in cells) + 1, 'hall depth')
java(d, exp, hx, cells, titles); bedrock(d, exp, hx, cells, titles)
print(f'museum: {len(exp["builds"])} builds, hall {exp["size"]}, {len(cells)} cells per facing, signs {titles}')
for f in fails[:20]: print('  FAIL', f)
print('ALL PASS' if not fails else f'{len(fails)} failures'); sys.exit(1 if fails else 0)
