# Website creature catalog v1

RepoGarden's four garden families have 96 original subjects each. The art was
generated with OpenAI image generation through `gate-image` and edited for
RepoGarden. The catalog artwork is covered by the repository's MIT licence.
`renders.json` records the prompts, candidate sheets and token usage, including
the four calls used for the approved proof. `subjects.tsv` ties each accepted
sprite to its source sheet, image and cell in row-major order.

`source/` holds the cropped, masked RGBA tiles from the original catalog.
The converter, authored atlas and runtime manifest are available in the
release history. Current website sprites are generated from each public seed
and stored stage.
