"""Read a Minecraft Java client jar and measure full opaque cube blocks.

Only numbers leave this module; no texture, model or blockstate is copied.
"""
import io, json, zipfile
from PIL import Image

PINS = {'axis': 'y', 'lit': 'false', 'snowy': 'false'}  # all equal the game's default state
FACES = ('down', 'up', 'north', 'south', 'west', 'east')
SPREAD_MAX = 0.05  # animated textures: max Oklab distance of any frame mean from the overall mean


def srgb2lin(c):
    c /= 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def lin2srgb(v):
    v = min(1.0, max(0.0, v))
    v = v * 12.92 if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055
    return round(v * 255)


LUT = [srgb2lin(float(i)) for i in range(256)]


def oklab(rgb):
    r, g, b = (srgb2lin(float(c)) for c in rgb)
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    return (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s)


def dist(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5


# Face direction after a blockstate x then y rotation (degrees, multiples of 90).
def rotate(face, x, y):
    vec = {'down': (0, -1, 0), 'up': (0, 1, 0), 'north': (0, 0, -1), 'south': (0, 0, 1), 'west': (-1, 0, 0), 'east': (1, 0, 0)}
    vx, vy, vz = vec[face]
    for _ in range((x // 90) % 4):  # rotate about X: +y -> -z? game: x=90 turns up to north
        vy, vz = -vz, vy
    for _ in range((y // 90) % 4):  # rotate about Y clockwise seen from above: north -> east
        vx, vz = -vz, vx
    return {v: k for k, v in vec.items()}[(vx, vy, vz)]


class Jar:
    def __init__(self, path):
        self.z = zipfile.ZipFile(path)
        self.names = set(self.z.namelist())
        self.version = json.loads(self.z.read('version.json'))['id']
        self._models, self._tex = {}, {}

    def json(self, path):
        return json.loads(self.z.read(path))

    def blockstates(self):
        pre = 'assets/minecraft/blockstates/'
        return sorted(n[len(pre):-5] for n in self.names if n.startswith(pre) and n.endswith('.json'))

    def tag(self, name, seen=None):
        """Block ids in a data/minecraft/tags/block tag, nested tags expanded."""
        out = set()
        for v in self.json(f'data/minecraft/tags/block/{name}.json')['values']:
            v = v if isinstance(v, str) else v['id']
            out |= self.tag(v[1:].split(':')[-1]) if v.startswith('#') else {v.split(':')[-1]}
        return out

    def model(self, ref):
        """Resolved model: merged textures and the first elements list found up the parent chain."""
        ref = ref.split(':')[-1]
        if ref not in self._models:
            m = self.json(f'assets/minecraft/models/{ref}.json')
            tex, els = dict(m.get('textures', {})), m.get('elements')
            if 'parent' in m:
                p = self.model(m['parent'])
                tex = {**p['textures'], **tex}
                els = els if els is not None else p['elements']
            self._models[ref] = {'textures': tex, 'elements': els}
        return self._models[ref]

    def texture(self, ref):
        """(linear mean rgb, sRGB-space mean rgb, fully opaque, animated, frame spread, noise) of a texture, all frames.

        noise = mean Oklab distance of a pixel from the mean color (how patterned the texture looks up close).
        """
        ref = ref.split(':')[-1]
        if ref in self._tex:
            return self._tex[ref]
        path = f'assets/minecraft/textures/{ref}.png'
        im = Image.open(io.BytesIO(self.z.read(path))).convert('RGBA')
        w, h = im.size
        meta = self.json(path + '.mcmeta').get('animation') if path + '.mcmeta' in self.names else None
        anim = meta is not None
        fh = w if anim else h  # animation frames are square, stacked vertically
        px = list(im.getdata())
        opaque = all(p[3] == 255 for p in px)
        frames = []
        for f in range(h // fh):
            chunk = px[f * fh * w:(f + 1) * fh * w]
            n = len(chunk)
            frames.append(([sum(LUT[p[i]] for p in chunk) / n for i in range(3)],
                           [sum(p[i] for p in chunk) / n for i in range(3)]))
        # Time weights from the mcmeta frame list (default: each frame once, same time).
        wts = [0.0] * len(frames)
        for e in (meta or {}).get('frames', range(len(frames))):
            idx, t = (e['index'], e.get('time', meta.get('frametime', 1))) if isinstance(e, dict) else (e, (meta or {}).get('frametime', 1))
            wts[idx] += t
        tw = sum(wts)
        lin = [sum(wt * f[0][i] for wt, f in zip(wts, frames)) / tw for i in range(3)]
        raw = [sum(wt * f[1][i] for wt, f in zip(wts, frames)) / tw for i in range(3)]
        mean_lab = oklab([lin2srgb(c) for c in lin])
        spread = max(dist(oklab([lin2srgb(c) for c in f[0]]), mean_lab) for wt, f in zip(wts, frames) if wt)
        first = px[:fh * w]
        noise = sum(dist(oklab(p[:3]), mean_lab) for p in first) / len(first)
        self._tex[ref] = (lin, raw, opaque, anim, spread, noise)
        return self._tex[ref]


def full_cube_faces(jar, model_ref):
    """{face: texture ref} if the model is one full 0..16 cube with six untinted faces using whole textures, else a reason."""
    m = jar.model(model_ref)
    els = m['elements']
    if not els or len(els) != 1:
        return f'{len(els) if els else 0} elements'
    e = els[0]
    if e.get('from') != [0, 0, 0] or e.get('to') != [16, 16, 16] or 'rotation' in e:
        return 'not a full cube'
    faces = {}
    for f in FACES:
        fd = e['faces'].get(f)
        if not fd:
            return f'no {f} face'
        if 'tintindex' in fd:
            return 'tinted'
        if fd.get('uv', [0, 0, 16, 16]) not in ([0, 0, 16, 16], [16, 0, 0, 16], [0, 16, 16, 0], [16, 16, 0, 0]):
            return 'partial uv'
        t, seen = fd['texture'], set()
        while isinstance(t, str) and t.startswith('#'):
            if t in seen or t[1:] not in m['textures']:
                return 'unresolved texture'
            seen.add(t)
            t = m['textures'][t[1:]]
        if isinstance(t, dict):  # newer format: {"sprite": ..., "force_translucent": ...}
            if t.get('force_translucent'):
                return 'translucent'
            t = t['sprite']
        faces[f] = t
    return faces


def pick_variants(bs):
    """(pinned java state, [variant dicts]) for the default-like state, or a reason string."""
    if 'variants' not in bs:
        return 'multipart'
    keep = []
    for key, v in bs['variants'].items():
        props = dict(kv.split('=') for kv in key.split(',')) if key else {}
        if all(props[k] == PINS[k] for k in props if k in PINS):
            keep.append((props, v if isinstance(v, list) else [v]))
    if not keep:
        return 'no default variant'
    pinned = {k: v for k, v in keep[0][0].items() if k in PINS}
    return pinned, keep


def measure(jar, block):
    """Measured record for a block or a reason it does not qualify."""
    picked = pick_variants(jar.json(f'assets/minecraft/blockstates/{block}.json'))
    if isinstance(picked, str):
        return picked
    pinned, groups = picked
    # Every remaining state (other properties) must look the same on each world face.
    looks = []
    for _, variants in groups:
        acc = {f: [0.0, 0.0, 0.0] for f in FACES}
        raw = {f: [0.0, 0.0, 0.0] for f in FACES}
        noise = {f: 0.0 for f in FACES}
        wsum = 0
        for v in variants:
            faces = full_cube_faces(jar, v['model'])
            if isinstance(faces, str):
                return faces
            wt = v.get('weight', 1)
            wsum += wt
            for f, t in faces.items():
                lin, rw, opaque, anim, spread, nz = jar.texture(t)
                if not opaque:
                    return f'transparent texture {t}'
                if anim and spread > SPREAD_MAX:
                    return f'animated texture {t} spread {spread:.3f}'
                wf = rotate(f, v.get('x', 0), v.get('y', 0))
                for i in range(3):
                    acc[wf][i] += wt * lin[i]
                    raw[wf][i] += wt * rw[i]
                noise[wf] += wt * nz
        looks.append(({f: tuple(lin2srgb(c / wsum) for c in acc[f]) for f in FACES},
                      {f: tuple(round(c / wsum) for c in raw[f]) for f in FACES},
                      {f: round(noise[f] / wsum, 3) for f in FACES}))
    base, base_raw, base_noise = looks[0]
    for other, *_ in looks[1:]:
        if any(dist(oklab(base[f]), oklab(other[f])) > 0.01 for f in FACES):
            return 'states look different'
    sides = [base[f] for f in ('north', 'south', 'west', 'east')]
    if max(dist(oklab(s), oklab(base['south'])) for s in sides) > 0.03:
        return 'sides differ'
    return {'faces': base, 'faces_srgb_avg': base_raw, 'noise': base_noise, 'java_state': pinned}
