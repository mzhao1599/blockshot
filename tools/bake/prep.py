#!/usr/bin/env python3
"""Step 1 of the gallery bake: source photos -> gallery/<id>.webp (600px) and <id>-t.webp (160px thumb).

Usage: python3 tools/bake/prep.py <photo dir>
Sources (PD/CC0 only; credits live in gallery.js ITEMS) are mapped below by gallery id.
Step 2 is bake.html (depth from the real model), served by tools/bake/serve.py.
"""
import sys, pathlib
from PIL import Image, ImageOps

SOURCES = {  # gallery id -> file in the rig photo set (~/.claude/orchestrator-state/blockshot/rig/photos)
    'bulldog': 'dog.jpg', 'tama': 'car.jpg', 'trulli': 'house.jpg', 'basilica': 'church.jpg',
    'mosaic': 'bird.jpg', 'river': 'portrait3.jpg',
}  # also PD/CC0 and baked once, left out for a young audience: statue.jpg (nude statue), food.jpg (raw meat)
OUT = pathlib.Path(__file__).resolve().parents[2] / 'gallery'

def shrink(im, side):
    im = im.copy(); im.thumbnail((side, side), Image.LANCZOS); return im

def main(src):
    OUT.mkdir(exist_ok=True)
    for gid, name in SOURCES.items():
        im = ImageOps.exif_transpose(Image.open(pathlib.Path(src) / name)).convert('RGB')
        shrink(im, 600).save(OUT / f'{gid}.webp', 'WEBP', quality=82, method=6)
        shrink(im, 160).save(OUT / f'{gid}-t.webp', 'WEBP', quality=75, method=6)
        print(gid, (OUT / f'{gid}.webp').stat().st_size, (OUT / f'{gid}-t.webp').stat().st_size)

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else str(pathlib.Path.home() / '.claude/orchestrator-state/blockshot/rig/photos'))
