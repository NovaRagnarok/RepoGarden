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
