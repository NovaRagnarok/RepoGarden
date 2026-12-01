import type { Stage } from "../http";
import { families, templates, halfWidth, maskWidth, maskHeight } from "./templates";
import type { Family } from "./templates";

export type Pose = 0 | 1;
export type Bounds = { left: number; top: number; right: number; bottom: number };

export const tileSize = 32;
export const foot = Object.freeze({ x: tileSize / 2, y: 30 });
const halfSize = halfWidth * maskHeight;
const body = 1;
const accent = 2;
const eye = 3;
const mouth = 4;
const cheek = 5;
const flourish = 6;
const tail = 7;
const flare = 8;
const eyeBase = 9;
const stem = 10;
const sideStem = 11;
const earFold = 12;

type Mask = Uint8Array;
type Masks = [Mask, Mask];

function hash(seed: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

function randomUint32(seed: string) {
  let state = hash(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return (n ^ (n >>> 14)) >>> 0;
  };
}

export function familyFor(seed: string): Family {
  return families[hash(`garden-v1/${seed}/family`) % families.length];
}

function mirror(half: Mask, traits: number) {
  const full = new Uint8Array(maskWidth * maskHeight);
  for (let y = 0; y < maskHeight; y++) {
    for (let x = 0; x < halfWidth; x++) {
      const cell = half[y * halfWidth + x];
      const left = y * maskWidth + halfWidth - 1 - x;
      const right = y * maskWidth + halfWidth + x;
      if (cell === tail || cell === flourish || cell === flare || cell === sideStem) {
        full[traits & 4 ? left : right] = cell === sideStem ? stem : cell === tail ? tail : cell === flourish ? accent : body;
      } else {
        full[left] = full[right] = cell;
      }
    }
  }
  return full;
}

const adjacent = (width: number) => Array.from({ length: width * maskHeight }, (_, i) => {
  const x = i % width;
  return [
    x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width,
  ].filter(n => n >= 0 && n < width * maskHeight);
});
const neighbours = adjacent(maskWidth);
const halfNeighbours = adjacent(halfWidth);
const edge = neighbours.flatMap((near, i) => near.length < 4 ? [i] : []);

function hasEnclosedGap(mask: Mask, occupied: number, seen: Uint8Array, queue: Uint8Array) {
  // The connectivity pass has already visited every opaque cell.
  let reached = 0;
  for (const i of edge) {
    if (seen[i]) continue;
    seen[i] = 1;
    queue[reached++] = i;
  }
  for (let head = 0; head < reached; head++) {
    for (const n of neighbours[queue[head]]) {
      if (seen[n]) continue;
      seen[n] = 1;
      queue[reached++] = n;
    }
  }
  return reached + occupied !== mask.length;
}

const fillPercent: Record<Family, number> = { sprout: 41, mochi: 46, dewdrop: 42, bloom: 40 };

function isValid(mask: Mask, family: Family) {
  let minX = maskWidth, maxX = -1, minY = maskHeight, maxY = -1;
  let occupied = 0, eyes = 0, first = -1, tips = 0, holes = 0;
  for (let i = 0; i < mask.length; i++) {
    const cell = mask[i];
    if (!cell) {
      const near = neighbours[i];
      if (near.length === 4 && mask[near[2]] && mask[near[3]]) {
        if (mask[near[0]] && mask[near[1]]) holes++;
        const y = Math.floor(i / maskWidth);
        const x = i % maskWidth;
        if (y >= 5 && y <= (family === "mochi" ? 9 : 8)
          && mask[i + (x < halfWidth ? 1 : -1)]) return false;
      }
      continue;
    }
    first = i;
    occupied++;
    const x = i % maskWidth, y = Math.floor(i / maskWidth);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    let contact = 0;
    for (const n of neighbours[i]) contact += Number(mask[n] !== 0);
    if (cell === eye) {
      eyes++;
      if (contact !== 4) return false;
    }
    if (contact === 1) tips++;
  }
  if (eyes !== 2) return false;
  if (occupied * 100 < (maxX - minX + 1) * (maxY - minY + 1) * fillPercent[family]) return false;
  // In this grid the only nonzero 29% tie is at 100 cells. The proof's
  // 100 * 0.29 rounds below 29, so it rejected that tie as well.
  if (holes || tips * 100 >= occupied * 29) return false;

  const seen = new Uint8Array(mask.length);
  const queue = new Uint8Array(mask.length);
  seen[first] = 1;
  queue[0] = first;
  let reached = 1;
  for (let head = 0; head < reached; head++) {
    for (const n of neighbours[queue[head]]) {
      if (!mask[n] || seen[n]) continue;
      seen[n] = 1;
      queue[reached++] = n;
    }
  }
  return reached === occupied && !hasEnclosedGap(mask, occupied, seen, queue);
}

export function generateMasks(seed: string, stage: Stage) {
  const family = familyFor(seed);
  const traits = hash(`phase4j/${seed}/traits`);
  const core = hash(`phase4j/${seed}/core`) % templates[family].length;
  const options = templates[family][core];
  const variant = hash(`phase4k/${seed}/contour`) % options.length;
  const shells = options[variant];
  let half: Masks = [new Uint8Array(halfSize), new Uint8Array(halfSize)];
  let accepted: Masks = [new Uint8Array(maskWidth * maskHeight), new Uint8Array(maskWidth * maskHeight)];
  for (let age = 0; age < stage; age++) {
    const draw = randomUint32(`phase4j/${seed}/${family}/ring/${age}`);
    for (let attempt = 1; ; attempt++) {
      if (attempt > 64) throw new Error(`No valid ${family} shell at stage ${age + 1}`);
      const candidateHalf: Masks = [half[0].slice(), half[1].slice()];
      const optional: { index: number; ink: number }[] = [];
      for (const { index, kind } of shells[age]) {
        let value: number;
        switch (kind) {
          case "#": value = body; break;
          case "+": value = accent; break;
          case "o": value = eye; break;
          case "m": value = mouth; break;
          case "d": value = cheek; break;
          case "e": value = eyeBase; break;
          case "s":
          case "p": value = stem; break;
          case "q": value = sideStem; break;
          case "h": candidateHalf[0][index] = accent; candidateHalf[1][index] = earFold; continue;
          case "f": value = flare; break;
          case "t": value = tail; break;
          case "k": value = flourish; break;
          case "?":
          case "a":
          case "l":
          case "b":
          case "u":
            if (attempt < 64 && draw() < 0x80000000) {
              const ink = kind === "?" ? body : kind === "l" ? flourish : kind === "b" ? flare : kind === "u" ? tail : accent;
              optional.push({ index, ink });
            }
            continue;
          // ceil(0.48 * 2**32) preserves the proof's strict comparison.
          case ":": value = draw() < 2061584303 ? accent : body; break;
          case "w":
          case "v": candidateHalf[kind === "w" ? 0 : 1][index] = body; continue;
          default: throw new Error(`Unknown template cell ${kind}`);
        }
        candidateHalf[0][index] = candidateHalf[1][index] = value;
      }
      // Attach optional contour cells to solid neighbours in both keys.
      for (let added = true; added && optional.length;) {
        added = false;
        for (let i = optional.length - 1; i >= 0; i--) {
          const { index, ink } = optional[i];
          const near = halfNeighbours[index];
          if (!near.some(n => {
            const rest = candidateHalf[0][n], hop = candidateHalf[1][n];
            return rest && hop && (ink >= flourish || (rest < flourish && hop < flourish));
          })) continue;
          candidateHalf[0][index] = candidateHalf[1][index] = ink;
          optional.splice(i, 1);
          added = true;
        }
      }
      const frames: Masks = [mirror(candidateHalf[0], traits), mirror(candidateHalf[1], traits)];
      if (!isValid(frames[0], family) || !isValid(frames[1], family)) continue;
      half = candidateHalf;
      accepted = frames;
      break;
    }
  }
  return { family, stage, core, variant, traits, masks: accepted };
}

// Each line is a seeded swatch: dark contour, face or midtone, and highlight.
// Visible hue bands are distinct even when the swatches meet on the meadow.
const palettes = {
  sprout: [
    [0x263821, 0xd4e791, 0x94ca55],
    [0x304024, 0xd1df83, 0x9ccc54],
    [0x303d24, 0xdde48a, 0x92c94c],
    [0x293d2c, 0xc0deab, 0x8dc477],
    [0x354026, 0xe6e791, 0xb1d655],
    [0x2c3c29, 0xcbe5ab, 0x87bf55],
    [0x343c24, 0xe4e6a2, 0x8dc962],
    [0x2a3c23, 0xdde794, 0x98bf4c],
  ],
  mochi: [
    [0x53382b, 0xf0bf99, 0xffe7c4],
    [0x594032, 0xeab781, 0xffe1b0],
    [0x49382b, 0xe8c398, 0xfcf0cf],
    [0x563a2c, 0xf2cfa7, 0xffeccb],
    [0x4c372b, 0xd09b6f, 0xf1ce9e],
    [0x544235, 0xf0d5ac, 0xfff0d1],
    [0x563a32, 0xf0c6a6, 0xffe6c5],
    [0x48372c, 0xe7ae85, 0xffdcaf],
  ],
  dewdrop: [
    [0x273d47, 0x86c2ef, 0xc7efff],
    [0x243e43, 0x72cddd, 0xb8f1f4],
    [0x293b56, 0x8cb4ee, 0xcfe3ff],
    [0x283e42, 0x77cfbf, 0xb5efdb],
    [0x273e4c, 0x78bde4, 0xc3e9fd],
    [0x243f45, 0x82d4d4, 0xc5f2ed],
    [0x2a3a53, 0x99bee9, 0xcadfff],
    [0x25434a, 0x76c5d0, 0xbcf0f4],
  ],
  bloom: [
    [0x543447, 0xe880a7, 0xffcfe3],
    [0x58352e, 0xef9468, 0xffc1a5],
    [0x4d3659, 0xc393e0, 0xf0d1fa],
    [0x593343, 0xec8da1, 0xffd2dd],
    [0x4d365e, 0xce91dc, 0xf2d0f7],
    [0x533347, 0xdd84b7, 0xffd0e5],
    [0x59312e, 0xe88365, 0xffbca9],
    [0x503649, 0xeb93be, 0xfbd4e4],
  ],
} as const;

export const glint = 0xfff7e5;
const bloomDisc = 0xffef76;
const cellSize = 2;

function shade(rgb: number) {
  return [16, 8, 0].reduce((color, shift) => {
    const channel = rgb >>> shift & 255;
    return color | Math.floor((channel * 77 + 50) / 100) << shift;
  }, 0);
}

export function swatchFor(seed: string, family: Family) {
  const swatches = palettes[family];
  return swatches[hash(`phase4j/${seed}/colour`) % swatches.length];
}

export function rasterize(
  resident: ReturnType<typeof generateMasks>,
  swatch: ReturnType<typeof swatchFor>,
  pose: Pose,
) {
  const { family, stage, traits } = resident;
  const [ink, base, second] = swatch;
  const accentInk = family === "bloom" ? bloomDisc : second;
  const face = family === "bloom" || family === "mochi" ? accentInk : base;
  const mask = resident.masks[pose];
  const pixels = new Uint32Array(tileSize * tileSize);
  const stemInk = family === "bloom" ? shade(base) : base;
  const colors = [0, base, accentInk, face, face, face, accentInk, base, base, face, stemInk, 0, accentInk];
  const left = (tileSize - maskWidth * cellSize) / 2;
  const bottom = 10 + (family === "mochi" ? Number(stage > 1) : stage - 1);
  const top = foot.y - bottom * cellSize - pose;
  for (let i = 0; i < mask.length; i++) {
    const cell = mask[i];
    if (!cell) continue;
    const x = i % maskWidth;
    const px = left + x * cellSize;
    const py = top + Math.floor(i / maskWidth) * cellSize;
    const a = py * tileSize + px;
    const b = a + tileSize;
    pixels[a] = pixels[a + 1] = pixels[b] = pixels[b + 1] = colors[cell];
    const leftOfCentre = x < halfWidth;
    const inner = Number(leftOfCentre);
    if (cell === eye || (cell === eyeBase && (traits & 3) === 3)) {
      pixels[a] = pixels[a + 1] = pixels[b] = pixels[b + 1] = ink;
      if (cell === eye && (traits & 1)) pixels[a + 1 - inner] = glint;
    }
    if (cell === earFold) pixels[b + inner] = base;
    if (cell === mouth) {
      const mouthStyle = (traits >>> 4) & 3;
      if (mouthStyle === 1) pixels[b + inner] = ink;
      if (mouthStyle === 2) pixels[b + inner] = leftOfCentre ? ink : glint;
    }
    if (cell === cheek && leftOfCentre === Boolean(traits & 4) && (traits & 8)) {
      pixels[a + inner] = family === "bloom" ? base : second;
      if (traits & 64) {
        pixels[a + 1 - inner] = pixels[a + inner];
        pixels[b + 1 - inner] = pixels[a + inner];
      }
    }
    if (cell === tail && (py - top) === 16) pixels[b] = pixels[b + 1] = second;
  }
  const outlined = pixels.slice();
  for (let y = 1; y < tileSize - 1; y++) {
    for (let x = 1; x < tileSize - 1; x++) {
      const i = y * tileSize + x;
      if (!pixels[i]) continue;
      if (!pixels[i - 1]) outlined[i - 1] = ink;
      if (!pixels[i + 1]) outlined[i + 1] = ink;
      if (!pixels[i - tileSize]) outlined[i - tileSize] = ink;
      if (!pixels[i + tileSize]) outlined[i + tileSize] = ink;
    }
  }
  const frame = new Uint8ClampedArray(tileSize * tileSize * 4);
  const bounds: Bounds = { left: tileSize, top: tileSize, right: -1, bottom: -1 };
  for (let i = 0; i < outlined.length; i++) {
    const rgb = outlined[i];
    if (!rgb) continue;
    const p = i * 4;
    frame[p] = rgb >>> 16;
    frame[p + 1] = (rgb >>> 8) & 255;
    frame[p + 2] = rgb & 255;
    frame[p + 3] = 255;
    const x = i % tileSize;
    const y = Math.floor(i / tileSize);
    bounds.left = Math.min(bounds.left, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.right = Math.max(bounds.right, x);
    bounds.bottom = y;
  }
  return { frame, bounds };
}
