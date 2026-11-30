# Website creature catalog v1

RepoGarden's four garden families have 96 original subjects each. The art was
generated with OpenAI image generation through `gate-image` and edited for
RepoGarden. The catalog artwork is covered by the repository's MIT licence.
`renders.json` records the prompts, candidate sheets and token usage, including
the four calls used for the approved proof. `subjects.tsv` ties each accepted
sprite to its source sheet, image and cell in row-major order.

`source/` holds the cropped, masked RGBA tiles used for recovery. The converter
fits the source pixel grid, samples native cells, limits the color palette and
recovers a tinted outline and paired eyes. `patches.json` records local
repairs. Vite ships the resulting atlas and manifest from
`web/assets/creatures/v1/`. The atlas is 251 KiB, the manifest is 86 KiB
and the cropped sources total 41.1 MiB. Source tiles are outside the website
build and the terminal package.

From the repository root with Python 3.13.5:

```sh
python3 -m venv /tmp/repogarden-art-venv
/tmp/repogarden-art-venv/bin/pip install -r art/creatures/v1/requirements.txt
OPENBLAS_NUM_THREADS=1 /tmp/repogarden-art-venv/bin/python art/creatures/v1/convert.py --check
```

Omit `--check` to write the runtime files. Add `--review /tmp/creatures.png`
to render a labelled contact sheet at 1× and 2×. CI verifies the committed
pair with `sha256sum -c web/assets/creatures/v1/checksums.sha256`.

Keep the original IDs and sources when appending to the catalog. V1 seeds
always select from IDs 01–96 in each family. Future selection rules can use
new IDs after an explicit version choice.

## Life-stage atlases

`lineage-source/` contains the selected render sheets. The lineage rows in
`renders.json` record the source reference, prompt, candidates and usage for
each call. `patches.json` holds per-stage eye and pixel repairs and an
optional accent ramp shared by the line.

Run `convert-lineages.py --record-pending` with the same Python environment
to export changed or new lines and record their hashes as pending. After
owner approval, set the corresponding entry in `approved-lineages.json`
to `approved`. The hashes bind the chosen sheet, render records and prompts,
the four decoded RGBA tiles, and the tile metadata. An edited approved line
needs a new pending entry and a fresh approval. `convert-lineages.py --check`
verifies the hashes and reproduces the committed assets. Add
`--require-complete` to the build or check for the release gate covering all
384 approvals.

The `stage-1`, `stage-2` and `stage-4` folders under
`web/assets/creatures/` each hold an atlas with a manifest. `stage` and
`cellSize` describe the atlas. Each sprite keeps its v1 ID, atlas origin, eye
boxes, palette and foot row, with cell-relative opaque `bounds` as
`[left, top, right, bottom]` (exclusive right and bottom). Align each
`footRow` to the scene baseline. Stage 3 uses the original v1 atlas and
manifest directly. Each new tile uses its v1 palette, optionally with one
accent ramp before the final white slot. Palette index zero is the outline
and pupil ink.

Run `banner-tiles.py` to update the Worker table. A staged tile uses
`<id>@<stage>` and the cell size from that stage's manifest. Stage 3 uses
the original bare ID. The original version identifies the bare IDs,
and `stageVersion` identifies the added tiles.
