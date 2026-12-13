# Independent check of the no-mod exports with nbtlib + zipfile. For every case and every player facing it
# runs the generated functions the way the game does (vanilla /place template rotation about the placement
# corner; Bedrock /structure load at the lower corner, no rotation), rebuilds the world, and compares it to
# where each voxel should land: front toward the player, image left on their left, 2 blocks ahead, centred.
# usage: python check_game.py <outdir> [case ...]
import gzip, io, json, re, sys, uuid, zipfile, nbtlib

GAP = 2
FACE = {'n': ((0, -1), (1, 0)), 's': ((0, 1), (-1, 0)), 'e': ((1, 0), (0, 1)), 'w': ((-1, 0), (0, -1))}
# net.minecraft StructureTemplate.transform with pivot 0
ROT = {'none': lambda x, z: (x, z), '180': lambda x, z: (-x, -z),
       'clockwise_90': lambda x, z: (-z, x), 'counterclockwise_90': lambda x, z: (z, -x)}
fails = []

def ok(cond, msg):
    if not cond: fails.append(msg)
    return cond

# Half blocks turn with the build: Java stairs `facing` (north east south west, clockwise), Bedrock stairs
# weirdo_direction (0 east, 1 west, 2 south, 3 north). Facing the player n/e/s/w = 0..3 quarter turns clockwise.
TURN = {'n': 0, 'e': 1, 's': 2, 'w': 3}
CW = ['north', 'east', 'south', 'west']
WEIRDO = {0: 'east', 1: 'west', 2: 'south', 3: 'north'}
def turn_java(jp, q):
    return {**jp, 'facing': CW[(CW.index(jp['facing']) + q) % 4]} if 'facing' in jp else jp
def turn_bedrock(bp, q):
    if 'weirdo_direction' not in bp: return bp
    d = CW[(CW.index(WEIRDO[bp['weirdo_direction']]) + q) % 4]
    return {**bp, 'weirdo_direction': next(k for k, v in WEIRDO.items() if v == d)}

def expected(exp, fc, field):
    (fx, fz), (rx, rz) = FACE[fc]; sx, sy, sz = exp['size']; out = {}
    for x, y, z, jn, bn, jp, bp in exp['vox']:
        fwd, lat = GAP + (sz - 1 - z), x - sx // 2
        if field == 'bedrock' and fc in 'ew' and bp.get('pillar_axis') in ('x', 'z'):  # pre-turned a quarter
            bp = {**bp, 'pillar_axis': 'z' if bp['pillar_axis'] == 'x' else 'x'}
        jp, bp = turn_java(jp, TURN[fc]), turn_bedrock(bp, TURN[fc])
        out[(fx * fwd + rx * lat, y, fz * fwd + rz * lat)] = (jn, jp) if field == 'java' else (bn, bp)
    return out

def plain(v):
    return {str(k): (int(x) if not isinstance(x, str) else str(x)) for k, x in v.items()}

def java(d, case, exp):
    z = zipfile.ZipFile(f'{d}/{case}.datapack.zip'); ok(z.testzip() is None, f'{case} zip crc')
    meta = json.loads(z.read('pack.mcmeta'))['pack']
    ok(meta['pack_format'] == 15 and meta['min_format'] == 15 and meta['supported_formats']['min_inclusive'] == 15
       and meta['max_format'] >= 121 and meta['supported_formats']['max_inclusive'] == meta['max_format'], f'{case} mcmeta {meta}')
    slug = exp['slug']; names = set(z.namelist()); n_tiles = 0
    for fn, st in (('functions', 'structures'), ('function', 'structure')):
        main = z.read(f'data/blockshot/{fn}/{slug}.mcfunction').decode()
        for fc in FACE: ok(f'function blockshot:{slug}/{fc}' in main, f'{case} main calls {fc}')
        for fc in FACE:
            world = {}
            for line in z.read(f'data/blockshot/{fn}/{slug}/{fc}.mcfunction').decode().splitlines():
                mt = re.fullmatch(r'place template (\S+) ~(-?\d+) ~(-?\d+) ~(-?\d+) (\S+)', line)
                if not mt: continue
                tid, dx, dy, dz, rot = mt[1], int(mt[2]), int(mt[3]), int(mt[4]), mt[5]
                path = f'data/{tid.split(":")[0]}/{st}/{tid.split(":")[1]}.nbt'
                if not ok(path in names, f'{case} missing {path}'): continue
                t = nbtlib.File.parse(io.BytesIO(gzip.decompress(z.read(path))))
                size = [int(v) for v in t['size']]; ok(max(size) <= 48, f'{case} tile size {size}')
                ok(int(t['DataVersion']) == 3465, f'{case} DataVersion')
                pal = [(str(p['Name']), plain(p.get('Properties', {}))) for p in t['palette']]
                for b in t['blocks']:
                    x, y, zz = (int(v) for v in b['pos']); ok(0 <= x < size[0] and 0 <= y < size[1] and 0 <= zz < size[2], 'pos in tile')
                    wx, wz = ROT[rot](x, zz); key = (dx + wx, dy + y, dz + wz)
                    name = pal[int(b['state'])]
                    name = (name[0], turn_java(name[1], {'none': 0, 'clockwise_90': 1, '180': 2, 'counterclockwise_90': 3}[rot]))  # /place turns states
                    if name[0] == 'minecraft:air': ok(exp['clearAir'], f'{case} air without clearAir'); continue
                    ok(key not in world, f'{case} {fc} overlap {key}'); world[key] = name
                if fn == 'function' and fc == 'n': n_tiles += 1
            want = expected(exp, fc, 'java')
            ok(world == want, f'{case} java {fn} {fc}: {len(world)} placed vs {len(want)} wanted, {sum(world.get(k) != want.get(k) for k in set(world) | set(want))} differ, e.g. {next(((k, world.get(k), want.get(k)) for k in sorted(set(world) | set(want)) if world.get(k) != want.get(k)), None)}')
    return n_tiles

def le_nbt(b):
    return nbtlib.File.parse(io.BytesIO(b), byteorder='little')

def decode_mcs(t):
    sx, sy, sz = (int(v) for v in t['size'])
    s = t['structure']; l0, l1 = list(s['block_indices'][0]), list(s['block_indices'][1])
    ok(len(l0) == len(l1) == sx * sy * sz and all(int(v) == -1 for v in l1), 'mcstructure layers')
    pal = [(str(p['name']), plain(p['states'])) for p in s['palette']['default']['block_palette']]
    ok(int(t['format_version']) == 1, 'format_version')
    out = {}
    for i, v in enumerate(l0):
        v = int(v)
        if v < 0: continue
        x, y, z = i // (sy * sz), (i // sz) % sy, i % sz     # z fastest, then y, then x
        out[(x, y, z)] = pal[v]
    return (sx, sy, sz), out

def bedrock(d, case, exp):
    # standalone .mcstructure: the model as is (front +Z)
    size, got = decode_mcs(le_nbt(open(f'{d}/{case}.mcstructure', 'rb').read()))
    ok(list(size) == exp['size'], f'{case} mcs size')
    got = {k: v for k, v in got.items() if v[0] != 'minecraft:air'}
    ok(got == {(x, y, z): (bn, bp) for x, y, z, jn, bn, jp, bp in exp['vox']}, f'{case} standalone mcstructure voxels')
    z = zipfile.ZipFile(f'{d}/{case}.mcpack'); ok(z.testzip() is None, f'{case} mcpack crc')
    man = json.loads(z.read('manifest.json')); u = [man['header']['uuid'], man['modules'][0]['uuid']]
    ok(len(set(u)) == 2 and all(uuid.UUID(x) for x in u) and man['modules'][0]['type'] == 'data', f'{case} manifest')
    slug = exp['slug']; main = z.read(f'functions/blockshot/{slug}.mcfunction').decode(); n_tiles = 0
    for fc in FACE:
        ok(f'function blockshot/{slug}/{fc}' in main, f'{case} bedrock main calls {fc}')
        world = {}
        for line in z.read(f'functions/blockshot/{slug}/{fc}.mcfunction').decode().splitlines():
            mt = re.fullmatch(r'structure load "blockshot:(\S+)" ~(-?\d+) ~(-?\d+) ~(-?\d+)', line)
            if not mt: continue
            size, cells = decode_mcs(le_nbt(z.read(f'structures/blockshot/{mt[1]}.mcstructure')))
            ok(size[0] <= 64 and size[1] <= 256 and size[2] <= 64, f'{case} bedrock tile {size}')
            for (x, y, zz), name in cells.items():
                if name[0] == 'minecraft:air': ok(exp['clearAir'], f'{case} bedrock air'); continue
                key = (int(mt[2]) + x, int(mt[3]) + y, int(mt[4]) + zz); ok(key not in world, 'overlap'); world[key] = name
            n_tiles += fc == 'n'
        want = expected(exp, fc, 'bedrock')
        ok(world == want, f'{case} bedrock {fc}: {len(world)} placed vs {len(want)} wanted')
    return n_tiles

d = sys.argv[1]
for case in sys.argv[2:] or ['small', 'wide', 'deep', 'tall', 'air', 'states', 'halves', 'shaped']:
    exp = json.load(open(f'{d}/{case}.json')); before = len(fails)
    jt, bt = java(d, case, exp), bedrock(d, case, exp)
    print(f'{case:7s} size {exp["size"]} blocks {len(exp["vox"])} java tiles {jt} bedrock tiles {bt} -> {"PASS" if len(fails) == before else "FAIL"}')
for f in fails[:20]: print('  FAIL', f)
print('ALL PASS' if not fails else f'{len(fails)} failures'); sys.exit(1 if fails else 0)
