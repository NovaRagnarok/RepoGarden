import { gardenName } from "../src/world/identity";
import { CREATURE_SPRITE_SIZE, creatureSprite, GENERATOR_VERSION } from "../src/world/creature-sprite";
import type { Stage } from "../src/world/http";
import glyphs from "./banner-glyphs.json";
import { publicGardenVisibility, type Context } from "./context";
import { joinCreatureStage } from "./inventory";

export const gardenBannerPath = /^\/g\/[a-f0-9]{32}\/banner\.png$/;

const tile = CREATURE_SPRITE_SIZE;
const width = 640;
const height = 96;
const scale = 2;
const maxResidents = 6;
const cacheLimit = 32;
const cacheControl = "no-cache, must-revalidate, no-transform";

const domain = "repogarden.clevercat.app";
type Resident = { seed: string; stage: Stage };
type Portrait = { gardenId: string; residents: readonly Resident[] };
type Font = Readonly<Record<string, readonly string[]>>;

function lineWidth(line: string, font: Font) {
  return Array.from(line, char => char === " " ? 3 : font[char][0].length + 1)
    .reduce((width, advance) => width + advance, 0) - 1;
}

function bannerTitle(gardenId: string) {
  const title = gardenName(gardenId) + "'s garden";
  const fits = (line: string, font: Font) => lineWidth(line, font) <= 122 - 7;
  if (fits(title, glyphs.title)) return { lines: [title], font: glyphs.title };

  const font = glyphs.compact;
  const options = Array.from(title, (_, i) => i).slice(1).flatMap(at => {
    const left = title.slice(0, at).trimEnd();
    const right = title.slice(at).trimStart();
    if (!fits(left, font) || !fits(right, font)) return [];
    const boundary = /[ -]$/.test(left) || title[at] === " " || /[A-Z]/.test(title[at]);
    return [{ lines: [left, right], boundary, balance: Math.abs(lineWidth(left, font) - lineWidth(right, font)) }];
  });
  options.sort((a, b) => Number(b.boundary) - Number(a.boundary) || a.balance - b.balance);
  return { lines: options[0].lines, font };
}

function raster(portrait: Portrait | null) {
  // Paint in native art pixels. Each output scanline expands the grid to 2×.
  const w = width / scale;
  const h = height / scale;
  const pixels = new Uint32Array(w * h);
  const rect = (x: number, y: number, rw: number, rh: number, rgb: number) => {
    for (let row = y; row < y + rh; row++)
      pixels.fill(rgb, row * w + x, row * w + x + rw);
  };
  const text = (label: string, font: Font, x: number, y: number, rgb: number) => {
    for (const char of label) {
      if (char === " ") {
        x += 3;
        continue;
      }
      const rows = font[char];
      rows.forEach((row, dy) => {
        for (let dx = 0; dx < row.length; dx++)
          if (row[dx] === "#") rect(x + dx, y + dy, 1, 1, rgb);
      });
      x += rows[0].length + 1;
    }
  };
  const daylight = portrait !== null;
  pixels.fill(0xfff3d7);
  rect(1, 31, w - 2, h - 32, daylight ? 0x7e9d53 : 0xb5bc95);
  rect(1, 31, w - 2, 5, daylight ? 0xc8d389 : 0xd8dbc3);
  rect(1, h - 3, w - 2, 2, daylight ? 0x688648 : 0xa1aa84);
  const title = portrait ? bannerTitle(portrait.gardenId) : null;
  title?.lines.forEach((line, i) => text(line, title.font, 7, 3 + i * 10, 0x25352a));
  text(domain, glyphs.domain, 7, title?.lines.length === 2 ? 23 : title ? 18 : 12, 0x42513b);
  for (const x of [16, 41, 68, 121, 173, 188, 234, 274, 302]) {
    rect(x, h - 4, 3, 1, daylight ? 0x688648 : 0xa1aa84);
    rect(x + 1, h - 5, 1, 1, daylight ? 0x9ab46b : 0xcad0b1);
  }

  const fieldLeft = 124;
  const fieldWidth = 188;
  const gap = 2;
  const row = [];
  let rowWidth = 0;
  for (const { seed, stage } of portrait?.residents.slice(0, maxResidents) ?? []) {
    const sprite = creatureSprite(seed, stage);
    const bounds = sprite.bounds[0];
    const opaqueWidth = bounds.right - bounds.left + 1;
    const nextWidth = rowWidth + (row.length ? gap : 0) + opaqueWidth;
    if (nextWidth > fieldWidth) break;
    row.push({ pixels: sprite.frames[0], bounds, opaqueWidth, foot: sprite.foot });
    rowWidth = nextWidth;
  }
  let left = fieldLeft + Math.floor((fieldWidth - rowWidth) / 2);
  for (const sprite of row) {
    const { left: x0, top, right, bottom } = sprite.bounds;
    const topOffset = 44 - sprite.foot.y;
    for (let y = top; y <= bottom; y++) {
      const frame = sprite.pixels;
      for (let x = x0; x <= right; x++) {
        const p = (y * tile + x) * 4;
        if (frame[p + 3]) {
          pixels[(y + topOffset) * w + left + x - x0] =
            frame[p] << 16 | frame[p + 1] << 8 | frame[p + 2];
        }
      }
    }
    left += sprite.opaqueWidth + gap;
  }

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

export async function encodeBanner(portrait: Portrait | null) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2], 8); // 8-bit RGB
  const compressed = await new Response(
    new Blob([raster(portrait)]).stream().pipeThrough(new CompressionStream("deflate")),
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

async function digest(bytes: BufferSource) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function render(key: string, portrait: Portrait | null) {
  const bytes = await encodeBanner(portrait);
  const [projectionHash, byteHash] = await Promise.all([digest(new TextEncoder().encode(key)), digest(bytes)]);
  const etag = `"${projectionHash}.${byteHash}"`;
  cache.delete(key);
  cache.set(key, { bytes, etag });
  if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
}

async function roster(c: Context, garden: string) {
  const { results } = await c.sql(
    `SELECT c.seed,maturity.stage
     FROM settings s JOIN gardens g ON g.id=?
     LEFT JOIN installations i ON i.garden_id=g.id
     LEFT JOIN creatures c ON c.garden_id=g.id
     ${joinCreatureStage("c.seed")}
     WHERE s.id=1 AND ${publicGardenVisibility}
     ORDER BY c.seed LIMIT ${maxResidents}`,
    garden,
  ).all<{ seed: string | null; stage: Stage | null }>();
  return results.length ? results.flatMap(({ seed, stage }) => seed === null ? [] : [{ seed, stage: stage ?? 3 }]) : null;
}

export async function gardenBanner(c: Context, garden: string) {
  for (;;) {
    const residents = await roster(c, garden);
    const key = residents === null
      ? "neutral"
      : [GENERATOR_VERSION, garden, ...residents.map(({ seed, stage }) => `${seed}:${stage}`)].join("/");
    const image = cached(key);
    if (!image) {
      await render(key, residents === null ? null : { gardenId: garden, residents });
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
