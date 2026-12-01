"""Generate binary banner glyphs from the shipped Pixelify Sans (SIL OFL 1.1)."""

import argparse
import json
import string
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[3]
FONT = ROOT / "web/fonts/PixelifySans-Variable.ttf"
OUTPUT = ROOT / "worker/banner-glyphs.json"


def glyphs(characters, size, weight):
    font = ImageFont.truetype(FONT, size)
    font.set_variation_by_axes([weight])
    masks = {}
    for char in characters:
        image = Image.new("L", (32, 32))
        ImageDraw.Draw(image).text((4, 16), char, font=font, fill=255, anchor="ls")
        masks[char] = image.point(lambda value: 255 if value >= 128 else 0)
    bounds = {char: mask.getbbox() for char, mask in masks.items()}
    top = min(box[1] for box in bounds.values())
    bottom = max(box[3] for box in bounds.values())
    return {
        char: [
            "".join("#" if mask.getpixel((x, y)) else "." for x in range(box[0], box[2]))
            for y in range(top, bottom)
        ]
        for char, mask in masks.items()
        for box in [bounds[char]]
    }


def generate():
    tables = {
        "title": glyphs(string.ascii_letters + string.digits + "'.-", 14, 600),
        "compact": glyphs(string.ascii_letters + "'.-", 10, 500),
        "domain": glyphs(sorted(set("repogarden.clevercat.app")), 10, 500),
    }
    lines = ['{', '  "source": "web/fonts/PixelifySans-Variable.ttf (PixelifySans-OFL.txt)",']
    for name, glyph_table in tables.items():
        entries = ",\n".join(
            f"    {json.dumps(char)}: {json.dumps(rows)}" for char, rows in glyph_table.items()
        )
        lines.append(f'  "{name}": {{\n{entries}\n  }}' + ("," if name != "domain" else ""))
    return ("\n".join([*lines, "}", ""])).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the committed table")
    args = parser.parse_args()
    generated = generate()
    if args.check:
        if OUTPUT.read_bytes() != generated:
            parser.exit(1, "Banner glyph table differs. Run banner-glyphs.py to regenerate.\n")
        print("Banner glyphs match byte for byte")
    else:
        OUTPUT.write_bytes(generated)


if __name__ == "__main__":
    main()
