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

export async function encodePng(
  width: number, height: number, colorType: 2 | 6, scanlines: Uint8Array<ArrayBuffer>,
) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, colorType], 8); // 8-bit RGB or RGBA
  const compressed = await new Response(
    new Blob([scanlines]).stream().pipeThrough(new CompressionStream("deflate")),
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

type Encoded = { bytes: Awaited<ReturnType<typeof encodePng>>; etag: string };
const cacheLimit = 32;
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

async function remember(key: string, bytes: Encoded["bytes"]) {
  const [projectionHash, byteHash] = await Promise.all([digest(new TextEncoder().encode(key)), digest(bytes)]);
  const etag = `"${projectionHash}.${byteHash}"`;
  cache.delete(key);
  cache.set(key, { bytes, etag });
  if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
}

export async function servePng(
  request: Request,
  read: () => Promise<{ key: string; encode: () => Promise<Encoded["bytes"]> }>,
) {
  for (;;) {
    const { key, encode } = await read();
    const image = cached(key);
    if (!image) {
      await remember(key, await encode());
      // Compression and hashing yield. Check the public projection again
      // before using those bytes or honoring a validator.
      continue;
    }
    const validators = request.headers.get("If-None-Match")?.split(",");
    const unchanged = validators?.some(value => {
      const tag = value.trim();
      return tag === "*" || tag.replace(/^W\//, "") === image.etag;
    });
    return new Response(unchanged ? null : image.bytes, {
      status: unchanged ? 304 : 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "no-cache, must-revalidate, no-transform",
        ETag: image.etag,
      },
    });
  }
}
