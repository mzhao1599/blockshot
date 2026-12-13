# w5b-infra: the lowest data pack format a datapack may declare for the Java blocks it places, read independently of
# the exporter: each block's `since` from palette.js; concrete/wool slabs and stairs are Java 26.3 (server jar).
# Formats from the server jars' version.json (1.20.1 = 15, 1.21.1 = 48, 26.3 = 121) and 1.21.4 = 61.
import json, os, re

_root = os.path.join(os.path.dirname(__file__), '..')
SINCE = {m['id']: m['since'] for m in (json.loads(l.strip().rstrip(',')) for l in open(os.path.join(_root, 'palette.js'), encoding='utf-8') if l.strip().startswith('{"id"'))}
FORMATS = [((26, 3), 121), ((1, 21, 4), 61), ((1, 21), 48)]

def need(names):
    """Lower bound on pack_format for these block names ('minecraft:x' or 'minecraft:x[...]')."""
    worst = (1, 20, 1)
    for n in names:
        i = n.split('[')[0].removeprefix('minecraft:')
        s = '26.3' if re.fullmatch(r'\w+_(concrete|wool)_(slab|stairs)', i) else SINCE.get(i)
        if s: worst = max(worst, tuple(map(int, s.split('.'))))
    return next((f for v, f in FORMATS if worst >= v), 15)

def check(meta, names):
    """pack.mcmeta is self-consistent and declares at least what its blocks need."""
    lo = meta['pack_format']
    return (lo >= need(names) and meta['min_format'] == lo and meta['supported_formats']['min_inclusive'] == lo
            and meta['max_format'] >= 121 and meta['supported_formats']['max_inclusive'] == meta['max_format'])
