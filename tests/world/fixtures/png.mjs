import assert from "node:assert/strict";
import { crc32, inflateSync } from "node:zlib";

export function decodePng(body) {
  const file = Buffer.from(body);
  assert.deepEqual([...file.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [];
  const compressed = [];
  let width, height, channels;
  for (let at = 8; at < file.length;) {
    const size = file.readUInt32BE(at);
    const end = at + 12 + size;
    const tag = file.toString("ascii", at + 4, at + 8);
    const payload = file.subarray(at + 8, end - 4);
    assert.equal(file.readUInt32BE(end - 4), crc32(file.subarray(at + 4, end - 4)));
    chunks.push(tag);
    if (tag === "IHDR") {
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      assert.equal(payload[8], 8);
      assert.ok([2, 6].includes(payload[9]), "expected RGB or RGBA");
      assert.deepEqual([...payload.subarray(10)], [0, 0, 0]);
      channels = payload[9] === 6 ? 4 : 3;
    }
    if (tag === "IDAT") compressed.push(payload);
    at = end;
  }

  const raw = inflateSync(Buffer.concat(compressed));
  const stride = width * channels;
  assert.equal(raw.length, (stride + 1) * height);
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const filter = raw[row];
    assert.ok(filter <= 4);
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= channels ? pixels[at - channels] : 0;
      const up = y > 0 ? pixels[at - stride] : 0;
      const corner = y > 0 && x >= channels ? pixels[at - stride - channels] : 0;
      const prediction = left + up - corner;
      const dl = Math.abs(prediction - left), du = Math.abs(prediction - up), dc = Math.abs(prediction - corner);
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      pixels[at] = raw[row + 1 + x] + [0, left, up, (left + up) >> 1, paeth][filter];
    }
  }
  return {
    width, height, chunks,
    at(x, y) {
      const offset = y * stride + x * channels;
      return Array.from(pixels.subarray(offset, offset + channels));
    },
  };
}
