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


def read_tiles(assets, size):
    manifest = json.loads((assets / "manifest.json").read_text())
    with Image.open(assets / "atlas.png") as atlas:
        rgba = atlas.convert("RGBA")
        for sprite in sorted(manifest["sprites"], key=lambda sprite: sprite["id"]):
            x, y = sprite["atlas"]
            yield sprite["id"], list(rgba.crop((x, y, x + size, y + size)).getdata())


def decode(encoded):
    data = base64.b64decode(encoded, validate=True)
    offset = 1 + data[0] * 3
    colors = [(0, 0, 0, 0)] + [(*data[i:i+3], 255) for i in range(1, offset, 3)]
    return [colors[run & 15] for run in data[offset:] for _ in range((run >> 4) + 1)]


def entries(tiles):
    return ",\n".join(f"    {json.dumps(key)}: {json.dumps(value)}" for key, value in tiles.items())


def generate():
    original = entries({key: encode(pixels) for key, pixels in read_tiles(ASSETS, SIZE)})
    version = hashlib.sha256(original.encode()).hexdigest()[:16]
    stages = {}
    for stage, size in ((1, SIZE), (2, SIZE), (4, 40)):
        for key, pixels in read_tiles(ASSETS.parent / f"stage-{stage}", size):
            name = f"{key}@{stage}"
            encoded = encode(pixels)
            if decode(encoded) != pixels:
                raise ValueError(f"{name} does not decode to the atlas pixels")
            stages[name] = encoded
    staged = entries(stages)
    stage_version = hashlib.sha256(staged.encode()).hexdigest()[:16]
    return (f'{{\n  "version": "v1-{version}",\n  "tiles": {{\n{original},\n{staged}\n  }},\n'
            f'  "stageVersion": "{stage_version}"\n}}\n').encode()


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
