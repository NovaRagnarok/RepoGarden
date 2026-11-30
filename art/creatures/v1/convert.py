"""Recover native sprite pixels from cropped catalog sources."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage as ndi

SRC = Path(__file__).resolve().parent
ASSETS = SRC.parents[2] / "web/assets/creatures/v1"
SIZE = 32
COLUMNS = 12
FAMILIES = ("sprout", "mochi", "dewdrop", "bloom")
GRASS = "#688648"  # Daylight meadow clearing
WHITE = (255, 255, 255)
FOUR = ndi.generate_binary_structure(2, 1)
EIGHT = ndi.generate_binary_structure(2, 2)


def blobs(mask, structure=EIGHT):
    labels, _ = ndi.label(mask, structure)
    counts = np.bincount(labels.ravel())
    return labels, counts


def largest(mask, structure=EIGHT):
    labels, counts = blobs(mask, structure)
    return labels == (1 + counts[1:].argmax())


def extract(sheet):
    """Allow both catalog alpha exports and original flat white backgrounds."""
    rgb = sheet[:, :, :3]
    alpha = sheet[:, :, 3]
    foreground = alpha >= 128
    if foreground.all():
        # Remove near-white connected to the sheet edge, keeping white highlights.
        outside = ndi.binary_propagation(
            np.pad(np.zeros(tuple(np.array(alpha.shape) - 2), bool), 1, constant_values=True),
            mask=rgb.min(axis=2) >= 240,
        )
        foreground &= ~outside
    labels, counts = blobs(foreground)
    subjects = []
    for label, bounds in enumerate(ndi.find_objects(labels), 1):
        if counts[label] < 5000:
            continue
        y, x = bounds
        stamp = np.zeros((y.stop - y.start + 8, x.stop - x.start + 8, 4), dtype=np.uint8)
        stamp[4:-4, 4:-4, :3] = rgb[bounds]
        stamp[4:-4, 4:-4, 3] = (labels[bounds] == label) * 255
        center = ((x.start + x.stop) / 2, (y.start + y.stop) / 2)
        subjects.append((center, stamp))
    assert len(subjects) == 12
    subjects.sort(key=lambda pair: pair[0][1])
    return [stamp for start in range(0, 12, 4)
            for _, stamp in sorted(subjects[start:start + 4], key=lambda pair: pair[0][0])]


def detect_pitch(rgb, mask, axis):
    """Fit a repeating grid to the positions of high-contrast source edges."""
    work = np.where(mask[:, :, None], rgb, 255).astype(float)
    edge = np.linalg.norm(np.diff(work, axis=axis), axis=2)
    weights = np.maximum(edge - 32, 0).sum(axis=1-axis)
    positions = np.arange(len(weights)) + 1
    pitches = np.arange(5.5, 14.01, 0.025)
    phase = np.exp(2j * np.pi * positions[None, :] / pitches[:, None]) @ weights
    best = np.argmax(abs(phase))
    pitch = pitches[best]
    origin = np.angle(phase[best]) * pitch / (2 * np.pi)
    return float(pitch), float(origin)


def oklab(rgb):
    rgb = rgb / 255
    linear = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    cones = linear @ np.array([[0.41222147, 0.21190350, 0.08830246],
                               [0.53633254, 0.68069955, 0.28171884],
                               [0.05144599, 0.10739696, 0.62997870]])
    return np.cbrt(cones) @ np.array([[0.21045426, 1.97799850, 0.02590404],
                                     [0.79361779, -2.42859221, 0.78277177],
                                     [-0.00407205, 0.45059371, -0.80867577]])


def cluster_palette(colors, count):
    """Deterministic OKLab k-means, returning median source RGB per cluster."""
    labs = oklab(colors)
    center = labs.mean(axis=0)
    seeds = [labs[np.argmin(np.linalg.norm(labs - center, axis=1))]]
    for _ in range(count - 1):
        distance = ((labs[:, None] - seeds) ** 2).sum(axis=2).min(axis=1)
        seeds.append(labs[np.argmax(distance)])
    for _ in range(20):
        groups = ((labs[:, None] - seeds) ** 2).sum(axis=2).argmin(axis=1)
        seeds = [labs[groups == i].mean(axis=0) if np.any(groups == i) else old
                 for i, old in enumerate(seeds)]
    return np.array([np.median(colors[groups == i], axis=0) for i in range(count)
                     if np.any(groups == i)], dtype=np.uint8)


def source_eyes(rgb, mask):
    """Find pairs of enclosed, dark face features in the lower 2/3 of a crop."""
    light = rgb @ np.array([0.24, 0.67, 0.09])
    h, w = mask.shape
    depth = ndi.distance_transform_edt(mask)
    candidates = []
    for threshold in (64, 88, 110, 132):
        labels, counts = blobs((light < threshold) & (depth > 5), FOUR)
        for i, b in enumerate(ndi.find_objects(labels), 1):
            if not (0.0019 * h*w <= counts[i] <= 0.028 * h*w):
                continue
            y, x = b
            cx, cy = (x.start + x.stop)/2, (y.start + y.stop)/2
            bw, bh = x.stop - x.start, y.stop - y.start
            if not (0.33*h < cy < 0.88*h and 0.11*w < cx < 0.91*w and 0.47 < bw/bh < 1.56):
                continue
            if depth[int(cy), int(cx)] < 8:
                continue
            inner = (labels[b] == i)
            fill = inner.mean()
            if fill < 0.38:
                continue
            shine = float((light[b] > 180).sum()) / (bw * bh)
            candidates.append((cx, cy, bw, bh, counts[i], shine, light[b][inner].mean()))
    pairs = []
    for l in candidates:
        for r in candidates:
            dx, dy = (r[0]-l[0])/w, abs(r[1]-l[1])/h
            if not (0.13 < dx < 0.57 and dy < 0.09):
                continue
            balance = min(l[4], r[4]) / max(l[4], r[4])
            if balance < 0.42:
                continue
            score = (balance * 2 - dy * 20 - abs(dx - 0.32) * 4
                     + (l[5] + r[5]) * 4
                     + (l[1] + r[1]) / h
                     - (l[6] + r[6]) / 150
                     + min(0.6, (l[4] + r[4]) / (w*h) * 20))
            pairs.append((score, l, r))
    if not pairs:
        return None
    _, l, r = max(pairs)
    return [[f[0], f[1], f[2], f[3]] for f in (l, r)]


def sample_cells(rgb, mask, size, pitch, *, step=None):
    """Use majority coverage and a real source color per target cell.

    Grid-aware taps snap toward each detected source cell center. Blend that
    correction toward zero when it would otherwise cross a local uneven edge.
    """
    h, w = mask.shape
    if step is None:
        step = max(h - 8, w - 8) / (size - 2)
    phase_x, phase_y = pitch
    x0 = w/2 - size*step/2
    y0 = h - 4 - (size - 1)*step
    offsets = (np.arange(9) + 0.5) / 9
    cells = np.arange(size)[:, None] + offsets

    def taps(origin, detected, limit):
        p, phase = detected
        value = origin + cells * step
        center = phase + (np.floor((value - phase) / p) + 0.5) * p
        return (value + 0.42 * (center - value)).astype(int).clip(0, limit - 1)

    x, y = taps(x0, phase_x, w), taps(y0, phase_y, h)
    inside = mask[y[:, None, :, None], x[None, :, None, :]].reshape(size, size, -1)
    colors = rgb[y[:, None, :, None], x[None, :, None, :]].reshape(size, size, -1, 3)
    silhouette = inside.mean(axis=2) >= 0.50
    silhouette[:, [0, -1]] = False
    silhouette[[0, -1], :] = False
    silhouette = largest(silhouette)
    native = np.zeros((size, size, 3), dtype=np.uint8)
    for cy, cx in zip(*np.where(silhouette)):
        samples = colors[cy, cx][inside[cy, cx]]
        median = np.median(samples, axis=0)
        native[cy, cx] = samples[np.argmin(np.linalg.norm(samples - median, axis=1))]
    return native, silhouette, (x0, y0, step)


def draw_eyes(index, core, palette, detected, projection, *, minimum=(3, 4)):
    """Restore matching eyes with an inner specular pixel and store blink paints."""
    if detected is None:
        return []
    x0, y0, step = projection
    a, b = detected
    # One eye raster is shared by both sockets. Preserve source spacing and
    # allow a one-row slope when the source turns its face slightly.
    width = int(np.clip(round(min(a[2], b[2]) / step + 0.25), minimum[0], 4))
    height = int(np.clip(round(min(a[3], b[3]) / step + 0.25), minimum[1], 5))
    if (b[0] - a[0]) / step < width + 1:
        width = 2
    slope = int(np.clip(round((b[1]-a[1]) / step), -1, 1))
    row = round(((a[1] + b[1])/2 - y0) / step - (height + slope)/2)
    eyes = []
    proposals = []
    for i, eye in enumerate(detected):
        x = round((eye[0] - x0) / step - width/2)
        y = row + (slope if i else 0)
        region = core[y:y+height, x:x+width]
        if region.shape != (height, width) or not region.all():
            return []
        proposals.append((x, y))
    for x, y in proposals:
        ring = index[y-1:y+height+1, x-1:x+width+1]
        light = palette @ np.array([0.24, 0.67, 0.09])
        tones = ring[(ring >= 1) & (ring < len(palette)-1) & (light[ring] >= light[0] + 28)]
        if len(tones) == 0:
            return []
        fill = int(np.bincount(tones).argmax())
        # Clear dark leftovers from the sampled pupil outside the drawn box.
        # The face slope and accessories still come from the original crop.
        rx, ry = x - 1, y - 1
        touching = core[ry:ry+height+2, rx:rx+width+2]
        dark = touching & (ring >= 0) & (light[ring] < light[0] + 20)
        for ry, rx in zip(*np.where(dark)):
            if ((0 < ry < height+1) or (0 < rx < width+1)):
                ring[ry, rx] = fill
        box = index[y:y+height, x:x+width]
        box[:, :] = 0
        if width >= 3:
            if height >= 4:
                box[0, [0, width-1]] = fill
            box[-1, [0, width-1]] = fill
        box[1 if height >= 4 else 0, (width - 1)//2] = len(palette) - 1
        eyes.append(dict(box=[x, y, width, height], fill=fill))
    return eyes


def restore_mouth(index, eyes, rgb, detected, projection):
    """Keep low-area mouth marks by voting within the gap between the pupils."""
    if len(eyes) != 2:
        return
    x0, y0, step = projection
    a, b = detected
    xl, yl, wl, hl = eyes[0]["box"]
    xr, yr, _, hr = eyes[1]["box"]
    midpoint = (a[0] + b[0]) / 2
    spread = (b[0] - a[0]) * 0.30
    light = rgb @ np.array([0.24, 0.67, 0.09])
    pupil_light = np.median([np.percentile(light[int(ey-eh/2):int(ey+eh/2),
                                                int(ex-ew/2):int(ex+ew/2)], 30)
                              for ex, ey, ew, eh in detected])
    for y in range(max(yl, yr) + 1, max(yl + hl, yr + hr) + 1):
        for x in range(xl + wl, xr):
            if abs(x0 + (x + 0.5) * step - midpoint) > spread or index[y, x] <= 0:
                continue
            top, left = round(y0 + y*step), round(x0 + x*step)
            sample = light[top:round(top+step), left:round(left+step)]
            if (sample < min(146, pupil_light + 38)).mean() > 0.32:
                index[y, x] = 0

def convert(stamp, size, pitch, detected, patch):
    rgb, mask = stamp[:, :, :3], stamp[:, :, 3] > 0
    native, silhouette, projection = sample_cells(rgb, mask, size, pitch)
    core = ndi.binary_erosion(silhouette, FOUR)
    border = silhouette & ~core
    tone = np.median(native[border], axis=0)
    # Preserve the source outline's tint while giving it reliable contrast on grass.
    ink = np.clip(tone * min(0.86, 68 / max(1, tone @ [0.25, 0.65, 0.1])) + [4, 4, 5], 0, 255)
    colors = cluster_palette(native[core], 6)
    palette = np.vstack([ink, colors, WHITE]).astype(np.uint8)
    for slot, color in patch.get("palette", {}).items():
        palette[int(slot)] = color
    index = np.full(silhouette.shape, -1)
    distances = ((oklab(native[core])[:, None] - oklab(palette))**2).sum(axis=2)
    index[core] = distances.argmin(axis=1)
    index[border] = 0
    # Collapse single-cell half tones unless surrounded by a different material.
    # Preserve edge ink and dark facial details for the eye restoration pass.
    base = index.copy()
    for y, x in zip(*np.where(core & (base > 0))):
        neighbors = base[y-1:y+2, x-1:x+2].copy()
        neighbors[1, 1] = -1
        if base[y, x] not in neighbors:
            votes = np.bincount(neighbors[neighbors > 0], minlength=len(palette))
            if votes.max() >= 4:
                index[y, x] = votes.argmax()
    eyes = draw_eyes(index, core, palette, detected, projection)
    restore_mouth(index, eyes, rgb, detected, projection)
    rim_ink = patch.get("eyeRim")
    if rim_ink is not None:
        for eye in eyes:
            x, y, w, h = eye["box"]
            socket = np.zeros(index.shape, bool)
            socket[y:y+h, x:x+w] = True
            rim = ndi.binary_dilation(socket, FOUR) & ~socket & core
            index[rim] = rim_ink
    for x, y, color in patch.get("pixels", []):
        index[y, x] = color
    assert len(eyes) == 2, f"Could not restore eye boxes at {size}px"
    assert eyes[0]["box"][2:] == eyes[1]["box"][2:]
    for eye in eyes:
        x, y, w, h = eye["box"]
        pixels = index[y:y+h, x:x+w]
        assert (pixels == len(palette) - 1).sum() == 1
        assert (pixels == 0).sum() >= 4
    present = index >= 0
    frame = np.zeros((size, size, 4), dtype=np.uint8)
    frame[present, :3] = palette[index[present]]
    frame[present, 3] = 255
    foot = int(np.where(present)[0].max())
    assert np.array_equal(largest(present), present)
    assert not present[0].any() and not present[-1].any()
    assert not present[:, [0, -1]].any()
    assert (index[present & ~ndi.binary_erosion(present, FOUR)] == 0).all()
    assert np.unique(frame[present], axis=0).shape[0] <= 8
    return Image.fromarray(frame), eyes, palette.tolist(), foot



def recover(stamp, patch):
    rgb, mask = stamp[:, :, :3], stamp[:, :, 3] > 0
    pitch = [detect_pitch(rgb, mask, axis) for axis in (1, 0)]
    detected = patch.get("sourceEyes") or source_eyes(rgb, mask)
    return convert(stamp, SIZE, pitch, detected, patch)


def contact_sheet(entries, output):
    font = ImageFont.truetype("DejaVuSans.ttf", 13)
    w, h = 110, 91
    board = Image.new("RGB", (COLUMNS * w, ((len(entries) + COLUMNS - 1) // COLUMNS) * h), GRASS)
    draw = ImageDraw.Draw(board)
    for i, (sprite, meta) in enumerate(entries):
        x, y = i % COLUMNS * w, i // COLUMNS * h
        large = sprite.resize((SIZE * 2, SIZE * 2), Image.Resampling.NEAREST)
        board.paste(sprite, (x + 4, y + 34), sprite)
        board.paste(large, (x + 40, y + 2), large)
        draw.text((x + w // 2, y + 77), meta["id"], anchor="mm", font=font, fill="#fff4d1")
    board.save(output)


def export(output, review):
    patches = json.loads((SRC / "patches.json").read_text())
    stage_patches = patches.pop("lineages", {})
    if not isinstance(stage_patches, dict):
        raise ValueError("Expected a lineage patch map")
    files = sorted((SRC / "source").glob("*.png"), key=lambda path: (
        int(path.stem.split("-")[1]), FAMILIES.index(path.stem.split("-")[0])))
    ids = {path.stem for path in files}
    if not {f"{family}-{i:02}" for family in FAMILIES for i in range(1, 97)} <= ids or not patches.keys() <= ids:
        raise ValueError("Missing catalog sources or patches reference unknown IDs")
    atlas = Image.new("RGBA", (COLUMNS * SIZE, ((len(files) + COLUMNS - 1) // COLUMNS) * SIZE))
    entries = []
    for i, path in enumerate(files):
        try:
            sprite, eyes, palette, foot = recover(np.asarray(Image.open(path).convert("RGBA")), patches.get(path.stem, {}))
        except AssertionError as error:
            raise ValueError(f"{path.stem} failed sprite checks: {error}") from error
        origin = (i % COLUMNS * SIZE, i // COLUMNS * SIZE)
        atlas.paste(sprite, origin)
        entries.append((sprite, dict(id=path.stem, atlas=origin, eyes=eyes, palette=palette, footRow=foot)))
    output.mkdir(parents=True, exist_ok=True)
    atlas.save(output / "atlas.png")
    (output / "manifest.json").write_text(
        json.dumps(dict(sprites=[meta for _, meta in entries]), separators=(",", ":")) + "\n")
    if review:
        contact_sheet(sorted(entries, key=lambda entry: entry[1]["id"]), review)
    print(f"Converted {len(entries)} sprites with {len(patches)} patches")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ASSETS)
    parser.add_argument("--check", action="store_true", help="Rebuild and compare against the committed assets")
    parser.add_argument("--review", type=Path, help="Optional native and 2× contact sheet")
    args = parser.parse_args()
    if args.check:
        with TemporaryDirectory() as temp:
            fresh = Path(temp)
            export(fresh, args.review)
            for name in ("atlas.png", "manifest.json"):
                if (fresh / name).read_bytes() != (args.out / name).read_bytes():
                    parser.exit(1, f"{name} differs from the committed file\n")
        print("Atlas and manifest match byte for byte")
    else:
        export(args.out, args.review)
