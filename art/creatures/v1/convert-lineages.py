"""Build and check the staged creature atlases and lineage approvals."""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

from convert import (
    ASSETS, COLUMNS, FAMILIES, FOUR, SIZE, SRC, WHITE, blobs, detect_pitch,
    draw_eyes, largest, oklab, restore_mouth, sample_cells, source_eyes,
)

STAGE_SIZES = {1: SIZE, 2: SIZE, 4: 40}
HEIGHTS = {1: (14, 18), 2: (21, 25), 4: (34, 36)}
IDS = {f"{family}-{i:02}" for family in FAMILIES for i in range(1, 97)}
APPROVALS = SRC / "approved-lineages.json"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def sheet_cells(path):
    """Extract the four large subjects in left-to-right order.

    Threshold the white matte and keep internal highlights in each body.
    Detached render flecks are outside the body mask.
    """
    with Image.open(path) as sheet:
        rgb = np.asarray(sheet.convert("RGB"))
    labels, counts = blobs(rgb.min(axis=2) < 235)
    cells = []
    for label, (y, x) in enumerate(ndi.find_objects(labels), 1):
        if counts[label] >= 5000:
            body = ndi.binary_fill_holes(labels[y, x] == label)
            stamp = np.dstack((rgb[y, x], body.astype(np.uint8) * 255))
            cells.append((x.start, np.pad(stamp, ((4, 4), (4, 4), (0, 0)))))
    if len(cells) != 4:
        raise ValueError(f"{path.name} needs four separate subjects, found {len(cells)}")
    return [stamp for _, stamp in sorted(cells, key=lambda cell: cell[0])]


def recover_stage(stamp, stage, step, palette, patch):
    size = STAGE_SIZES[stage]
    rgb, mask = stamp[:, :, :3], stamp[:, :, 3] > 0
    if max(mask.shape[0] - 8, mask.shape[1] - 8) / step > size - 1.5:
        raise ValueError("source exceeds the stage cell at the grown scale")
    pitch = [detect_pitch(rgb, mask, axis) for axis in (1, 0)]
    native, body, projection = sample_cells(rgb, mask, size, pitch, step=step)
    foot = size - 2
    shift = foot - np.where(body)[0].max()
    if shift:
        native = np.roll(native, shift, axis=0)
        body = np.roll(body, shift, axis=0)
        x0, y0, step = projection
        projection = (x0, y0 - shift * step, step)

    index = np.full(body.shape, -1)
    erasures = patch.get("erase", [])
    repairs = patch.get("pixels", [])
    if any(not (0 < x < size - 1 and 0 < y < size - 1)
           for x, y in erasures + [pixel[:2] for pixel in repairs]):
        raise ValueError("pixel repair is outside the cell interior")
    for x, y in erasures:
        body[y, x] = False
    for x, y, color in repairs:
        if not 0 <= color < len(palette):
            raise ValueError("pixel repair uses an unknown palette role")
        body[y, x] = True
    core = ndi.binary_erosion(body, FOUR)
    ink = body & ~core
    index[ink] = 0
    distances = ((oklab(native[core])[:, None] - oklab(palette))**2).sum(axis=2)
    index[core] = distances.argmin(axis=1)
    detected = patch.get("sourceEyes") or source_eyes(rgb, mask)
    eyes = draw_eyes(index, core, palette, detected, projection,
                     minimum=(2, 2) if stage == 1 else (2, 3))
    restore_mouth(index, eyes, rgb, detected, projection)
    for x, y, color in repairs:
        index[y, x] = color

    frame = np.zeros((size, size, 4), dtype=np.uint8)
    frame[body, :3] = palette[index[body]]
    frame[body, 3] = 255
    image = Image.fromarray(frame)
    return image, dict(eyes=eyes, palette=palette.tolist(), footRow=foot,
                       bounds=list(image.getbbox()))


def check_tile(tile, meta, stage):
    pixels = np.asarray(tile)
    present = pixels[:, :, 3] == 255
    palette = np.asarray(meta["palette"])
    size = STAGE_SIZES.get(stage, SIZE)
    bounds = tile.getbbox()
    if tile.size != (size, size) or bounds is None:
        raise ValueError("missing pixels or invalid stage cell size")
    x0, y0, x1, y1 = bounds
    if not (0 < x0 < x1 < size and 0 < y0 < y1 < size):
        raise ValueError("opaque pixels exceed the stage cell")
    if not np.isin(pixels[:, :, 3], (0, 255)).all():
        raise ValueError("non-binary alpha")
    foot = meta["footRow"]
    if foot != y1 - 1 or (stage != 3 and (foot != size - 2 or present[foot].sum() < 2)):
        raise ValueError("feet do not reach the ground anchor")
    core = ndi.binary_erosion(present, FOUR)
    if stage != 3:
        border = present & ~core
        if meta["bounds"] != list(bounds):
            raise ValueError("recorded bounds differ from the tile")
        if not np.array_equal(largest(present), present) or not (pixels[border, :3] == palette[0]).all():
            raise ValueError("disconnected body or broken outline")
        low, high = HEIGHTS[stage]
        if not low <= y1 - y0 <= high:
            raise ValueError(f"height {y1 - y0} is outside {low}–{high} pixels")
    colors = {tuple(rgb) for rgb in pixels[present, :3]}
    if len(colors) > 15 or not colors <= {tuple(rgb) for rgb in palette}:
        raise ValueError("opaque pixels must use the shared palette (at most 15 colors)")
    if len(meta["eyes"]) != 2:
        raise ValueError("two usable eye boxes are required")
    eye_end = x0
    for eye in meta["eyes"]:
        x, y, w, h = eye["box"]
        fill = eye["fill"]
        if not (eye_end <= x < x + w <= x1 and y0 < y < y + h < y1
                and w >= 2 and h >= 2 and 0 < fill < len(palette) - 1):
            raise ValueError("eye boxes overlap, exceed the face or lack a fill role")
        patch = pixels[y:y+h, x:x+w, :3]
        if (not present[y:y+h, x:x+w].all()
                or (patch == WHITE).all(axis=2).sum() != 1
                or (patch == palette[0]).all(axis=2).sum() < 3):
            raise ValueError("eye box needs opaque fill, one highlight and pupil ink")
        if stage != 3 and not core[y:y+h, x:x+w].all():
            raise ValueError("eye box touches the outline")
        eye_end = x + w
    return y1 - y0


def load_lineages():
    patches = json.loads((SRC / "patches.json").read_text()).get("lineages", {})
    records = json.loads((SRC / "renders.json").read_text())
    calls = {}
    for record in records:
        if "lineage" in record:
            calls.setdefault(record["lineage"], []).append(record)
    if calls.keys() - IDS or patches.keys() - calls.keys():
        raise ValueError("unknown lineage ID in render metadata or patches")
    manifest = json.loads((ASSETS / "manifest.json").read_text())
    grown = {sprite["id"]: sprite for sprite in manifest["sprites"]}
    with Image.open(ASSETS / "atlas.png") as atlas:
        atlas = atlas.convert("RGBA")
    tiles, receipts = {}, {}
    for creature, history in sorted(calls.items()):
        try:
            tiles[creature], receipts[creature] = build_lineage(
                history, patches.get(creature, {}), atlas, grown[creature]
            )
        except ValueError as error:
            raise ValueError(f"{creature}: {error}") from error
    return tiles, receipts


def build_lineage(history, patch, atlas, grown):
    selected = [call for call in history if "selected" in call]
    if len(selected) != 1 or selected[0]["selected"] not in selected[0]["candidates"]:
        raise ValueError("select one recorded lineage candidate")
    sheet = SRC / "lineage-source" / selected[0]["selected"]
    cells = sheet_cells(sheet)
    x, y = grown["atlas"]
    original = atlas.crop((x, y, x + SIZE, y + SIZE))
    _, top, _, bottom = original.getbbox()
    # The drawn grown cell calibrates art pixels against the immutable original.
    # All three new cells in this sheet are then sampled at that same pitch.
    step = (cells[2].shape[0] - 8) / (bottom - top)
    accents = patch.get("accentRamp", [])
    if (len(accents) > 15 - len(grown["palette"])
            or any(len(rgb) != 3 or any(type(v) != int or not 0 <= v <= 255 for v in rgb) for rgb in accents)):
        raise ValueError("invalid shared accent ramp")
    roles = grown["palette"][:-1] + accents + grown["palette"][-1:]
    if len({tuple(rgb) for rgb in roles}) != len(roles):
        raise ValueError("duplicate palette role")
    palette = np.array(roles, dtype=np.uint8)
    repairs = patch.get("stages", {})
    if repairs.keys() - {str(stage) for stage in STAGE_SIZES}:
        raise ValueError("stage repairs must target a new form")
    tiles = {3: (original, {key: value for key, value in grown.items() if key not in ("atlas", "id")})}
    heights = []
    for stage in (1, 2, 3, 4):
        try:
            if stage != 3:
                tiles[stage] = recover_stage(cells[stage-1], stage, step, palette, repairs.get(str(stage), {}))
            tile, meta = tiles[stage]
            heights.append(check_tile(tile, meta, stage))
        except ValueError as error:
            raise ValueError(f"stage {stage}: {error}") from error
    if any(a >= b for a, b in zip(heights, heights[1:])):
        raise ValueError(f"heights must increase across stages: {heights}")
    if tiles[3][0].tobytes() != atlas.crop((x, y, x + SIZE, y + SIZE)).tobytes():
        raise ValueError("stage 3 pixels differ from the v1 atlas")
    receipt = dict(
        id=grown["id"],
        sheetSha256=digest(sheet.read_bytes()),
        tilesSha256={str(s): digest(tile.tobytes()) for s, (tile, _) in sorted(tiles.items())},
        tileMetadataSha256=digest(canonical({s: meta for s, (_, meta) in tiles.items()})),
        renderSha256=digest(canonical([
            [call, digest((SRC / call["prompt"]).read_bytes())] for call in history
        ])),
    )
    return tiles, receipt


def approvals(receipts, *, record_pending, require_complete):
    rows = json.loads(APPROVALS.read_text()) if APPROVALS.exists() else []
    seen = set()
    result = []
    for row in rows:
        creature = row["id"]
        status = row["status"]
        if creature in seen or creature not in receipts or status not in ("pending", "approved"):
            raise ValueError(f"duplicate, unknown or invalid approval row: {creature}")
        seen.add(creature)
        current = dict(receipts[creature], status=status)
        if row != current and (not record_pending or status == "approved"):
            raise ValueError(f"stale {status} row: {creature}")
        result.append(current)
    missing = receipts.keys() - seen
    if record_pending:
        result.extend(dict(receipts[creature], status="pending") for creature in missing)
        APPROVALS.write_text(json.dumps(sorted(result, key=lambda row: row["id"]), indent=2) + "\n")
    elif missing:
        raise ValueError("missing lineage rows: " + ", ".join(sorted(missing)))
    if require_complete:
        approved = {row["id"] for row in result if row["status"] == "approved"}
        if approved != IDS:
            raise ValueError(f"release requires all {len(IDS)} lineages approved, found {len(approved)}")
    return sum(row["status"] == "approved" for row in result)


def export(tiles, output):
    for stage, size in STAGE_SIZES.items():
        columns = min(COLUMNS, len(tiles))
        rows = (len(tiles) + columns - 1) // columns
        atlas = Image.new("RGBA", (columns * size, rows * size))
        sprites = []
        for i, (creature, forms) in enumerate(tiles.items()):
            tile, meta = forms[stage]
            origin = (i % columns * size, i // columns * size)
            atlas.paste(tile, origin)
            sprites.append(dict(id=creature, atlas=origin, **meta))
        directory = output / f"stage-{stage}"
        directory.mkdir(parents=True, exist_ok=True)
        atlas.save(directory / "atlas.png", optimize=True)
        (directory / "manifest.json").write_text(
            json.dumps(dict(stage=stage, cellSize=size, sprites=sprites), separators=(",", ":")) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Rebuild and compare committed stage assets")
    mode.add_argument("--record-pending", action="store_true", help="Record hashes for new or changed pending lines")
    parser.add_argument("--require-complete", action="store_true", help="Require owner approval of all 384 lines")
    args = parser.parse_args()
    if args.record_pending and args.require_complete:
        parser.error("--record-pending cannot be used with --require-complete")
    output = ASSETS.parent
    try:
        tiles, receipts = load_lineages()
        if not tiles:
            raise ValueError("no lineages to export")
        approved = approvals(receipts, record_pending=args.record_pending, require_complete=args.require_complete)
        if args.check:
            with TemporaryDirectory() as temp:
                fresh = Path(temp)
                export(tiles, fresh)
                for stage in STAGE_SIZES:
                    for name in ("atlas.png", "manifest.json"):
                        path = Path(f"stage-{stage}") / name
                        if (fresh / path).read_bytes() != (output / path).read_bytes():
                            raise ValueError(f"{path} differs from the committed asset")
        else:
            export(tiles, output)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(f"{len(tiles)} staged lineages checked ({approved} approved, {len(tiles) - approved} pending)"
          + (", atlas and manifest bytes match" if args.check else ""))


if __name__ == "__main__":
    main()
