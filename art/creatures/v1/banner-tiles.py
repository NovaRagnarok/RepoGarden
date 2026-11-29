"""Generate the Worker's rest tiles from the shipped atlas and manifest."""

import argparse
import base64
import hashlib
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
ASSETS = ROOT / "web/assets/creatures/v1"
OUTPUT = ROOT / "worker/banner-tiles.json"
SIZE = 32


def encode(pixels):
    # An index of zero is transparent. Opaque colors sit in a per-tile RGB
    # palette, followed by runs of 1–16 pixels (length minus one, then index).
    palette = sorted({pixel[:3] for pixel in pixels if pixel[3]})
    if len(palette) > 15 or any(pixel[3] not in (0, 255) for pixel in pixels):
        raise ValueError("Banner tiles require at most 15 opaque colors and binary alpha")
    index = {rgb: i + 1 for i, rgb in enumerate(palette)}
    indexes = [index[pixel[:3]] if pixel[3] else 0 for pixel in pixels]
    data = bytearray([len(palette)])
    data.extend(component for rgb in palette for component in rgb)
    start = 0
    while start < len(indexes):
        end = start + 1
        while end < min(start + 16, len(indexes)) and indexes[end] == indexes[start]:
            end += 1
        data.append(((end - start - 1) << 4) | indexes[start])
        start = end
    return base64.b64encode(data).decode("ascii")


def generate():
    manifest = json.loads((ASSETS / "manifest.json").read_text())
    with Image.open(ASSETS / "atlas.png") as atlas:
        rgba = atlas.convert("RGBA")
        tiles = {}
        for sprite in sorted(manifest["sprites"], key=lambda sprite: sprite["id"]):
            x, y = sprite["atlas"]
            tile = rgba.crop((x, y, x + SIZE, y + SIZE))
            tiles[sprite["id"]] = encode(list(tile.getdata()))
    entries = ",\n".join(f"    {json.dumps(key)}: {json.dumps(value)}"
                          for key, value in tiles.items())
    version = hashlib.sha256(entries.encode()).hexdigest()[:16]
    return f'{{\n  "version": "v1-{version}",\n  "tiles": {{\n{entries}\n  }}\n}}\n'.encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the committed table")
    args = parser.parse_args()
    generated = generate()
    if args.check:
        if OUTPUT.read_bytes() != generated:
            parser.exit(1, "Banner tile table differs. Run banner-tiles.py to regenerate.\n")
        print("Banner tiles match byte for byte")
    else:
        OUTPUT.write_bytes(generated)


if __name__ == "__main__":
    main()
