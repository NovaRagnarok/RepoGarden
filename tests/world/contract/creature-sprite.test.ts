import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Stage } from "../../../src/world/http";
import {
  CREATURE_SPRITE_SIZE as size, GENERATOR_VERSION, creatureSprite,
} from "../../../src/world/creature-sprite";
import type { Bounds, Pose } from "../../../src/world/creature-sprite";
import { familyFor, generateMasks, glint, swatchFor } from "../../../src/world/creature-sprite/generator";
import { families, halfWidth, maskHeight, maskWidth, templates } from "../../../src/world/creature-sprite/templates";
import fixtures from "../../../src/world/creature-sprite/goldens.json" with { type: "json" };

const stages = [1, 2, 3, 4] as const;
const poses = [0, 1] as const;
const pixelCount = size ** 2;
const sha256 = (bytes: string | Uint8ClampedArray) => createHash("sha256").update(bytes).digest("hex");

// Generated once from phase4k/src/sprite.ts with boards.ts's hop offset.
// Family was also checked against the hosted v1 catalog for every fixture.
test("both ordered RGBA frames match the approved phase 4k goldens", () => {
  const seedStages = new Map<string, Stage[]>();
  for (const { version, seed, stage, family, frameHashes } of fixtures) {
    assert.equal(version, GENERATOR_VERSION);
    const lifeStage = stages.find(value => value === stage);
    assert.ok(lifeStage);
    const sprite = creatureSprite(seed, lifeStage);
    assert.equal(sprite.version, version);
    assert.equal(sprite.family, family);
    assert.deepEqual(sprite.frames.map(sha256), frameHashes, `${seed} stage ${stage}`);
    const ages = seedStages.get(seed) ?? [];
    ages.push(lifeStage);
    seedStages.set(seed, ages);
  }
  for (const ages of seedStages.values()) assert.deepEqual(ages.toSorted(), stages);
  for (const family of families) {
    assert.ok(new Set(fixtures.filter(v => v.family === family).map(v => v.seed)).size >= 8);
  }
});

test("seed traits survive every stage and seeds sharing an atlas ID draw independently", () => {
  const proofTraits = [
    ["a41b263350fc91a47f14ca21494022652c8d524ca64c622dd158e3a507d29ec6", 489212400],
    ["df28956d559c28ae44ae569c47df05afa9617df408fc5339a3e7182f16fab9d1", 1818762321],
    ["2bb20ca35b3523b06e920b0532d878f53f7fa44d2db88875ee422f465f50620c", 382082566],
    ["e09ae19136fdb92564655575826e23ce8919fc6a397f0727cf1bde530522f95e", 4043332122],
  ] as const;
  for (const [seed, traits] of proofTraits) {
    for (const stage of stages) assert.equal(creatureSprite(seed, stage).traits, traits);
  }
  // Both seeds were dewdrop-83 under the atlas selector.
  const first = creatureSprite("33747f3b0e5ac790e01eb3fd792fcb0752e277565e9137557670121929e1de7c", 3);
  const second = creatureSprite("f6a6e5515b6fb07cbdedd1459765cfba5982b38f8d3e7345447091d22b9fdd74", 3);
  assert.equal(first.family, "dewdrop");
  assert.equal(second.family, first.family);
  for (const pose of poses) assert.notEqual(sha256(first.frames[pose]), sha256(second.frames[pose]));
});

const emptyBounds = (): Bounds => ({ left: size, top: size, right: -1, bottom: -1 });

function checkMask(mask: Uint8Array) {
  // Flood the filled cells from one body cell, and the empty cells from the
  // grid edge. Both regions must be reachable throughout.
  const seen = new Uint8Array(mask.length);
  const queue: number[] = [];
  function visit(i: number) {
    if (seen[i]) return;
    seen[i] = 1;
    queue.push(i);
  }
  function flood(filled: boolean) {
    for (const i of queue) {
      const x = i % maskWidth;
      for (const j of [x > 0 ? i - 1 : -1, x < maskWidth - 1 ? i + 1 : -1, i - maskWidth, i + maskWidth]) {
        if (j >= 0 && j < mask.length && Boolean(mask[j]) === filled) visit(j);
      }
    }
  }
  const first = mask.findIndex(Boolean);
  assert.ok(first >= 0, "mask has fill");
  visit(first);
  flood(true);
  assert.equal(queue.length, mask.filter(Boolean).length, "fill is connected");
  queue.length = 0;
  for (let i = 0; i < mask.length; i++) {
    const x = i % maskWidth;
    const edge = i < maskWidth || i >= maskWidth * (maskHeight - 1) || x === 0 || x === maskWidth - 1;
    if (edge && !mask[i]) visit(i);
  }
  flood(false);
  assert.ok(seen.every(Boolean), "no enclosed holes");
}

function pixelAtCell(index: number, bottomCell: number, pose: Pose) {
  const x = (size - 2 * maskWidth) / 2 + 2 * (index % maskWidth);
  const y = 30 - pose + 2 * (Math.floor(index / maskWidth) - bottomCell);
  return y * size + x;
}

function projectedCells(index: number) {
  const row = Math.floor(index / halfWidth) * maskWidth;
  const x = index % halfWidth;
  return [row + halfWidth - 1 - x, row + halfWidth + x];
}

function rgbaAt(frame: Uint8ClampedArray, pixel: number) {
  const i = pixel * 4;
  return ((frame[i] << 24) | (frame[i + 1] << 16) | (frame[i + 2] << 8) | frame[i + 3]) >>> 0;
}

function checkPose(
  frame: Uint8ClampedArray, mask: Uint8Array, bottomCell: number, pose: Pose,
  reported: Bounds, eyeCells: number[], ink: number,
) {
  assert.equal(frame.length, pixelCount * 4);
  const coverage = new Uint8Array(pixelCount);
  for (let cell = 0; cell < mask.length; cell++) {
    if (!mask[cell]) continue;
    const p = pixelAtCell(cell, bottomCell, pose);
    const x = p % size;
    assert.ok(x >= 1 && x + 2 < size && p >= size && p + size * 2 + 1 < pixelCount,
      "fill plus a one-pixel outline fits the tile");
    for (const fill of [p, p + 1, p + size, p + size + 1]) {
      for (const outlined of [fill, fill - 1, fill + 1, fill - size, fill + size]) coverage[outlined] = 255;
    }
  }
  const measured = emptyBounds();
  for (let pixel = 0; pixel < coverage.length; pixel++) {
    const alpha = frame[pixel * 4 + 3];
    assert.equal(alpha, coverage[pixel], "binary alpha matches fill and full outline");
    if (!alpha) continue;
    const x = pixel % size;
    const y = Math.floor(pixel / size);
    measured.top = Math.min(measured.top, y);
    measured.left = Math.min(measured.left, x);
    measured.right = Math.max(measured.right, x);
    measured.bottom = y;
  }
  assert.deepEqual(reported, measured);
  assert.ok(measured.left >= 1 && measured.right <= size - 2 && measured.top >= 1);
  assert.equal(measured.bottom, 30 - pose);
  for (const cell of eyeCells) {
    const p = pixelAtCell(cell, bottomCell, pose);
    const colors = [p, p + 1, p + size, p + size + 1].map(pixel => rgbaAt(frame, pixel) >>> 8);
    assert.ok(colors.every(color => color === ink || color === glint));
    assert.ok(colors.filter(color => color === ink).length >= 3, "each eye has at least three dark pixels");
  }
  return measured;
}

test("1,000 seeds per family grow intact and fit both outlined poses in 32×32", t => {
  assert.equal(size, 32);
  const seeds = new Map(families.map(family => [family, new Set<string>()]));
  for (let i = 0; [...seeds.values()].some(bucket => bucket.size < 1000); i++) {
    const seed = sha256(`repogarden/creature-sprite/v1/${i}`);
    const bucket = seeds.get(familyFor(seed))!;
    if (bucket.size < 1000) bucket.add(seed);
  }
  for (const [family, bucket] of seeds) {
    const envelope = stages.map(() => poses.map(emptyBounds));
    for (const seed of bucket) {
      const [ink] = swatchFor(seed, family);
      let before: {
        sprite: ReturnType<typeof creatureSprite>;
        resident: ReturnType<typeof generateMasks>;
        bottomCell: number;
      } | undefined;
      for (const stage of stages) {
        try {
          const sprite = creatureSprite(seed, stage);
          const resident = generateMasks(seed, stage);
          assert.equal(sprite.family, family);
          assert.deepEqual(sprite.foot, { x: 16, y: 30 });
          const shells = templates[family][resident.core][resident.variant];
          const bottomCell = 10 + (family === "mochi" ? Number(stage > 1) : stage - 1);
          const eyes = shells[0].filter(({ kind }) => kind === "o").flatMap(({ index }) => projectedCells(index));
          assert.equal(eyes.length, 2);
          if (before) {
            assert.equal(resident.core, before.resident.core);
            assert.equal(resident.variant, before.resident.variant);
            assert.equal(sprite.traits, before.sprite.traits);
          }
          for (const pose of poses) {
            const mask = resident.masks[pose];
            const frame = sprite.frames[pose];
            checkMask(mask);
            const bounds = checkPose(frame, mask, bottomCell, pose, sprite.bounds[pose], eyes, ink);
            const range = envelope[stage - 1][pose];
            range.left = Math.min(range.left, bounds.left);
            range.top = Math.min(range.top, bounds.top);
            range.right = Math.max(range.right, bounds.right);
            range.bottom = Math.max(range.bottom, bounds.bottom);
            if (!before) continue;
            const previousMask = before.resident.masks[pose];
            const previousFrame = before.sprite.frames[pose];
            for (const { index } of shells.slice(0, stage - 1).flat()) {
              for (const cell of projectedCells(index)) {
                assert.equal(mask[cell], previousMask[cell], "earlier assigned cell stays fixed, including empty cells");
                if (!previousMask[cell]) continue;
                const pixel = pixelAtCell(cell, bottomCell, pose);
                const previousPixel = pixelAtCell(cell, before.bottomCell, pose);
                for (const offset of [0, 1, size, size + 1]) {
                  assert.equal(rgbaAt(frame, pixel + offset), rgbaAt(previousFrame, previousPixel + offset),
                    "earlier fill retains its RGBA at the same core coordinate");
                }
              }
            }
          }
          before = { sprite, resident, bottomCell };
        } catch (cause) {
          throw new Error(`${family} stage ${stage}, seed ${seed}`, { cause });
        }
      }
    }
    const ranges = envelope.map(pair => pair.map(b => [b.left, b.top, b.right, b.bottom]));
    t.diagnostic(`${family} bounds [left, top, right, bottom] for stages 1–4, rest then hop: ${JSON.stringify(ranges)}`);
  }
});
