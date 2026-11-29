import { creatureFor } from "../web/creature-identity";
import catalog from "./banner-tiles.json";
import { publicGardenVisibility, type Context } from "./context";

export const gardenBannerPath = /^\/g\/[a-f0-9]{32}\/banner\.png$/;

const creatureTile = 32;
const width = 640;
const height = 96;
const scale = 2;
const maxResidents = 8;
const cacheLimit = 32;
const cacheControl = "no-cache, must-revalidate, no-transform";
const tiles: Readonly<Record<string, string>> = catalog.tiles;

const wordmark = [
  "####. ..... ..... ..... .###. ..... ..... ....# ..... .....",
  "#...# ..... ..... ..... #...# ..... ..... ....# ..... .....",
  "#...# .###. ####. .###. #.... .###. #.##. .#### .###. ####.",
  "####. #...# #...# #...# #.### ....# ##..# #...# #...# #...#",
  "#.#.. ##### #...# #...# #...# .#### #.... #...# ##### #...#",
  "#..#. #.... ####. #...# #...# #...# #.... #...# #.... #...#",
  "#...# .#### #.... .###. .###. .#### #.... .#### .#### #...#",
  "..... ..... #.... ..... ..... ..... ..... ..... ..... .....",
];

function raster(seeds: readonly string[] | null) {
  // Paint in native art pixels. Each output scanline expands the grid to 2×.
  const w = width / scale;
  const h = height / scale;
  const pixels = new Uint32Array(w * h);
  const rect = (x: number, y: number, rw: number, rh: number, rgb: number) => {
    for (let row = y; row < y + rh; row++)
      pixels.fill(rgb, row * w + x, row * w + x + rw);
  };
  const daylight = seeds !== null;
  pixels.fill(0xfff3d7);
  rect(1, 1, w - 2, h - 2, daylight ? 0x7e9d53 : 0xb5bc95);
  rect(1, 1, w - 2, 11, daylight ? 0xc8d389 : 0xd8dbc3);
  rect(1, h - 3, w - 2, 2, daylight ? 0x688648 : 0xa1aa84);
  wordmark.forEach((row, y) => {
    [...row].forEach((pixel, x) => {
      if (pixel === "#") rect(x + 7, y + 3, 1, 1, 0x25352a);
    });
  });
  for (const x of [16, 41, 68, 121, 173, 188, 234, 274, 302]) {
    rect(x, h - 4, 3, 1, daylight ? 0x688648 : 0xa1aa84);
    rect(x + 1, h - 5, 1, 1, daylight ? 0x9ab46b : 0xcad0b1);
  }

  const spacing = 39;
  const row = seeds ?? [];
  const left = Math.floor((w - creatureTile - (row.length - 1) * spacing) / 2);
  row.forEach((seed, slot) => {
    const sprite = atob(tiles[creatureFor(seed).id]);
    const dataStart = 1 + sprite.charCodeAt(0) * 3;
    let cell = 0;
    for (let i = dataStart; i < sprite.length; i++) {
      const run = sprite.charCodeAt(i);
      const count = (run >> 4) + 1;
      const index = run & 15;
      if (index) {
        const p = 1 + (index - 1) * 3;
        const rgb =
          (sprite.charCodeAt(p) << 16) |
          (sprite.charCodeAt(p + 1) << 8) |
          sprite.charCodeAt(p + 2);
        for (let n = 0; n < count; n++) {
          const x = left + slot * spacing + (cell + n) % creatureTile;
          const y = 12 + Math.floor((cell + n) / creatureTile);
          pixels[y * w + x] = rgb;
        }
      }
      cell += count;
    }
  });

  const stride = 1 + width * 3;
  const scanlines = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = pixels[(y >> 1) * w + (x >> 1)];
      const p = y * stride + 1 + x * 3;
      scanlines[p] = rgb >> 16;
      scanlines[p + 1] = rgb >> 8;
      scanlines[p + 2] = rgb;
    }
  }
  return scanlines;
}

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
function chunk(type: string, payload: Uint8Array) {
  const bytes = new Uint8Array(payload.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, payload.length);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(payload, 8);
  let crc = 0xffffffff;
  for (const value of bytes.subarray(4, -4)) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(bytes.length - 4, ~crc);
  return bytes;
}

export async function encodeBanner(seeds: readonly string[] | null) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2], 8); // 8-bit RGB
  const compressed = await new Response(
    new Blob([raster(seeds)]).stream().pipeThrough(new CompressionStream("deflate")),
  ).arrayBuffer();
  const parts = [
    signature,
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(compressed)),
    chunk("IEND", new Uint8Array()),
  ];
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

type Encoded = { bytes: Awaited<ReturnType<typeof encodeBanner>>; etag: string };
const cache = new Map<string, Encoded>();

function cached(key: string) {
  const image = cache.get(key);
  if (!image) return;
  cache.delete(key);
  cache.set(key, image);
  return image;
}

async function render(key: string, seeds: readonly string[] | null) {
  const bytes = await encodeBanner(seeds);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const etag = '"' + Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("") + '"';
  cache.delete(key);
  cache.set(key, { bytes, etag });
  if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
}

async function roster(c: Context, garden: string) {
  const { results } = await c.sql(
    `SELECT c.seed
     FROM settings s JOIN gardens g ON g.id=?
     LEFT JOIN installations i ON i.garden_id=g.id
     LEFT JOIN creatures c ON c.garden_id=g.id
     WHERE s.id=1 AND ${publicGardenVisibility}
     ORDER BY c.seed LIMIT ${maxResidents}`,
    garden,
  ).all<{ seed: string | null }>();
  return results.length ? results.flatMap(({ seed }) => seed === null ? [] : [seed]) : null;
}

export async function gardenBanner(c: Context, garden: string) {
  for (;;) {
    const seeds = await roster(c, garden);
    const key = catalog.version + "/" + (seeds?.join("/") ?? "neutral");
    const image = cached(key);
    if (!image) {
      await render(key, seeds);
      // Compression and hashing yield. Check the public projection again
      // before using those bytes or honoring a validator.
      continue;
    }
    const validators = c.req.headers.get("If-None-Match")?.split(",");
    const unchanged = validators?.some(value => {
      const tag = value.trim();
      return tag === "*" || tag.replace(/^W\//, "") === image.etag;
    });
    return new Response(unchanged ? null : image.bytes, {
      status: unchanged ? 304 : 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": cacheControl,
        ETag: image.etag,
      },
    });
  }
}
