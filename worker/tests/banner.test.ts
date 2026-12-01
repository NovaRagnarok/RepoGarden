import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { gardenName } from "../../src/world/identity";
import { bannerSeeds, extraSeeds } from "../../tests/world/fixtures/banner";
import { decodePng } from "../../tests/world/fixtures/png.mjs";
import { creatureSprite, CREATURE_SPRITE_SIZE } from "../../src/world/creature-sprite";
import type { Stage } from "../../src/world/http";
import { presentationGoldens } from "../../tests/world/fixtures/creature-presentation";
import { encodeBanner, gardenBanner } from "../banner";
import glyphs from "../banner-glyphs.json" with { type: "json" };
import type { Context } from "../context";
import { first, fixture, second } from "./harness";

const path = (id = first) => "/g/" + id + "/banner.png";
const residents = bannerSeeds.slice(0, 6);
const publicBanner = (seeds: readonly string[], gardenId = first, stage: Stage = 3) =>
  encodeBanner({ gardenId, residents: seeds.map(seed => ({ seed, stage })) });

async function seedBanner(f: Awaited<ReturnType<typeof fixture>>, id: string, seeds: readonly string[], stage: Stage | null) {
  await f.seedOwner(id, 17);
  await f.mode("open");
  await f.db.batch([
    f.db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117)").bind(id),
    ...seeds.flatMap((seed, i) => [
      f.db.prepare("INSERT INTO creatures(seed,garden_id,mood) VALUES(?,?,'resting')").bind(seed, id),
      f.db.prepare(`INSERT INTO tracked_repos(garden_id,repo_id,seed,public,selected,hidden,ordinal,mood,stage)
        VALUES(?,?,?,0,1,0,?,'resting',?)`).bind(id, i + 1, seed, i, stage),
    ]),
  ]);
}

function assertField(
  banner: ReturnType<typeof decodePng>, field: ReturnType<typeof decodePng>,
  sprites: readonly ReturnType<typeof creatureSprite>[], hashes?: readonly string[],
) {
  assert.deepEqual([banner.width, banner.height], [640, 96]);
  const widths = sprites.map(({ bounds: [b] }) => b.right - b.left + 1);
  const free = 188 - widths.reduce((sum, width) => sum + width, 0) - 2 * (widths.length - 1);
  let left = 124 + Math.floor(free / 2);
  const expected = new Map<number, number[]>();
  for (const [i, sprite] of sprites.entries()) {
    const n = CREATURE_SPRITE_SIZE;
    const restored = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const pixel = (y * n + x) * 4;
      if (!sprite.frames[0][pixel + 3]) continue;
      const bx = (left + x - sprite.bounds[0].left) * 2;
      const by = (44 - sprite.foot.y + y) * 2;
      const rgb = [...sprite.frames[0].subarray(pixel, pixel + 3)];
      for (const dy of [0, 1]) for (const dx of [0, 1])
        expected.set((by + dy) * banner.width + bx + dx, rgb);
      restored.set([...banner.at(bx, by), 255], pixel);
    }
    if (hashes) assert.equal(createHash("sha256").update(restored).digest("hex"), hashes[i]);
    left += widths[i] + 2;
  }
  for (let y = 0; y < banner.height; y++) for (let x = 244; x < banner.width; x++)
    assert.deepEqual(banner.at(x, y), expected.get(y * banner.width + x) ?? field.at(x, y), `field pixel ${x},${y}`);
}

test("Worker PNG matches the canonical rest RGBA for all four families and stages", async t => {
  const f = await fixture(t);
  const order = (a: { seed: string }, b: { seed: string }) => a.seed.localeCompare(b.seed);
  const seeds = presentationGoldens.filter(row => row.stage === 1).sort(order).map(row => row.seed);
  await seedBanner(f, first, seeds, 1);
  const field = decodePng(await publicBanner([]));
  for (const stage of [1, 2, 3, 4] as const) {
    await f.db.prepare("UPDATE tracked_repos SET stage=?").bind(stage).run();
    const response = await f.request(path());
    assert.equal(response.status, 200);
    const png = Buffer.from(await response.arrayBuffer());
    const hashes = presentationGoldens.filter(row => row.stage === stage).sort(order).map(row => row.frameHashes[0]);
    assertField(decodePng(png), field, seeds.map(seed => creatureSprite(seed, stage)), hashes);
    if (stage === 3 && process.env.WORLD_GROWTH_SHOTS)
      await writeFile(process.env.WORLD_GROWTH_SHOTS + "/banner.png", png);
  }
});

test("the longest fitting prefix can show six or five elders", async () => {
  const field = decodePng(await publicBanner([]));
  const wide = [21, 22, 49, 213, 233, 247].map(n => n.toString(16).padStart(64, "0"));
  const narrow = ["01".padStart(64, "0"), ...wide.slice(0, 5)];
  assertField(decodePng(await publicBanner(wide, first, 4)), field, wide.slice(0, 5).map(seed => creatureSprite(seed, 4)));
  assertField(decodePng(await publicBanner(narrow, first, 4)), field, narrow.map(seed => creatureSprite(seed, 4)));
});

test("public banners paint the generated title and domain, and the neutral banner paints only the domain", async () => {
  const short = "9".padStart(32, "0");
  const bytes = await publicBanner(bannerSeeds, short);
  const neutral = await encodeBanner(null);
  assert.deepEqual(bytes, await publicBanner(residents, short));
  assert.deepEqual(neutral, await encodeBanner(null));
  for (const png of [bytes, neutral]) assert.ok(png.byteLength <= 32 * 1024);

  const assertLabel = (
    img: ReturnType<typeof decodePng>, label: string, font: Record<string, string[]>,
    y: number, ink: number[], regionWidth: number, regionHeight: number,
  ) => {
    const lines = Array.from({ length: regionHeight }, () => ".".repeat(7));
    for (const char of label) {
      if (char === " ") {
        for (let row = 0; row < lines.length; row++) lines[row] += "...";
      } else {
        const glyph = font[char];
        for (let row = 0; row < lines.length; row++)
          lines[row] += (glyph[row] ?? ".".repeat(glyph[0].length)) + ".";
      }
    }
    for (let dy = 0; dy < regionHeight * 2; dy++) {
      for (let x = 0; x < regionWidth * 2; x++) {
        const expected = lines[dy >> 1][x >> 1] === "#" ? ink : [255, 243, 215];
        assert.deepEqual(img.at(x, y * 2 + dy), expected, `label pixel ${x},${y * 2 + dy}`);
      }
    }
  };
  const publicImage = decodePng(bytes);
  const domain = "repogarden.clevercat.app";
  const domainInk = [66, 81, 59];
  assertLabel(publicImage, gardenName(short) + "'s garden", glyphs.title, 3, [37, 53, 42], 122, 12);
  assertLabel(publicImage, domain, glyphs.domain, 18, domainInk, 122, 8);
  const long = "2bb26".padStart(32, "0");
  assert.equal(gardenName(long), "thoughtful-thoughtful-sunbeam");
  const wrapped = decodePng(await publicBanner([], long));
  assertLabel(wrapped, "thoughtful-thoughtful-", glyphs.compact, 3, [37, 53, 42], 122, 8);
  assertLabel(wrapped, "sunbeam's garden", glyphs.compact, 13, [37, 53, 42], 122, 8);
  assertLabel(wrapped, domain, glyphs.domain, 23, domainInk, 122, 8);
  assertLabel(decodePng(neutral), "", glyphs.title, 0, [], 320, 12);
  assertLabel(decodePng(neutral), domain, glyphs.domain, 12, domainInk, 320, 19);
});

test("anonymous banners order and cap the public seeds without rolling the meadow", async t => {
  const f = await fixture(t);
  await f.mode("open");
  const owner = await f.seedOwner(first, 17);
  await f.db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117)").bind(first).run();
  await f.db.batch([...bannerSeeds, ...extraSeeds].reverse().map(seed =>
    f.db.prepare("INSERT INTO creatures(seed,garden_id,mood) VALUES(?,?,'resting')").bind(seed, first)));
  const image = await f.request(path(), "GET", undefined, { Accept: "image/png" });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("Content-Type"), "image/png");
  assert.equal(image.headers.get("Vary"), null);
  assert.equal(image.headers.get("World-Mode"), null);
  const bytes = Buffer.from(await image.arrayBuffer());
  assert.deepEqual(bytes, Buffer.from(await publicBanner(residents)));
  const same = await f.request(path(), "GET", undefined, {
    ...owner,
    "If-None-Match": '"another", W/' + image.headers.get("ETag"),
  });
  assert.equal(same.status, 304);
  assert.equal(same.headers.get("ETag"), image.headers.get("ETag"));
  assert.equal((await same.arrayBuffer()).byteLength, 0);
  assert.equal(await f.db.prepare("SELECT manifest_day FROM settings").first("manifest_day"), null);
});

test("public gardens with the same roster get their own names and validators", async t => {
  const f = await fixture(t);
  await f.mode("open");
  await f.seedOwner(first, 17);
  await f.seedOwner(second, 19);
  await f.db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117),(?,119)")
    .bind(first, second).run();
  const original = await f.request(path(first));
  assert.equal(original.status, 200);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), Buffer.from(await publicBanner([], first)));
  const other = await f.request(path(second), "GET", undefined, { "If-None-Match": original.headers.get("ETag")! });
  assert.equal(other.status, 200);
  assert.notEqual(other.headers.get("ETag"), original.headers.get("ETag"));
  assert.deepEqual(Buffer.from(await other.arrayBuffer()), Buffer.from(await publicBanner([], second)));
});

test("old validators cannot retain hidden, deselected, disconnected or withdrawn portraits", async t => {
  const f = await fixture(t);
  await f.mode("open");
  const oldOwner = await f.seedOwner(first, 17);
  const [privateSeed, publicSeed, hiddenSeed, waitingSeed] = bannerSeeds;
  const install = async () => {
    await f.db.batch([
      f.db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117)").bind(first),
      ...[privateSeed, publicSeed, hiddenSeed, waitingSeed].map((seed, i) =>
        f.db.prepare(`INSERT INTO tracked_repos
          (garden_id, repo_id, seed, public, selected, hidden, ordinal, mood)
          VALUES(?,?,?,?,1,?,?,'resting')`).bind(first, 71 + i, seed, Number(i !== 0), Number(i === 2), i)),
      f.db.prepare("INSERT INTO creatures VALUES(?,?,'resting',NULL)").bind(privateSeed, first),
      f.db.prepare("INSERT INTO creatures VALUES(?,?,'resting',72)").bind(publicSeed, first),
    ]);
  };
  const fetchBanner = (tag?: string, id = first) =>
    f.request(path(id), "GET", undefined, tag ? { "If-None-Match": tag } : {});
  const expectImage = async (response: Awaited<ReturnType<typeof fetchBanner>>, seeds: string[] | null) => {
    assert.equal(response.status, 200);
    const expected = seeds === null ? await encodeBanner(null) : await publicBanner(seeds);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(expected));
    return response.headers.get("ETag")!;
  };
  const available = async () =>
    (await (await f.request("/v1/me", "GET", undefined, oldOwner)).json() as { publicGarden: boolean }).publicGarden;
  const visibility = (hidden: boolean) =>
    f.request("/v1/admin/gardens/" + first + "/visibility", "PUT", { hidden }, f.operator);

  assert.equal(await available(), false);
  await install();
  assert.equal(await available(), true);
  const original = await expectImage(await fetchBanner(), [privateSeed, publicSeed]);
  await f.mode("read_only");
  assert.equal(await available(), true);
  assert.equal((await fetchBanner(original)).status, 304);
  const hide = await f.request("/v1/me/creatures/" + privateSeed, "PUT", { hidden: true }, oldOwner);
  assert.equal(hide.status, 204);
  const onlyPublic = await expectImage(await fetchBanner(original), [publicSeed]);
  const webhook = JSON.stringify({ action: "removed", installation: { id: 117 }, repositories_removed: [{ id: 72 }] });
  const deselect = await f.request("/webhooks/github", "POST", webhook, {
    "x-github-event": "installation_repositories",
    "x-github-delivery": "banner-deselect",
    "x-hub-signature-256": "sha256=" + createHmac("sha256", "fixture-hook").update(webhook).digest("hex"),
  });
  assert.equal(deselect.status, 204);
  const emptyTag = await expectImage(await fetchBanner(onlyPublic), []);

  assert.equal((await f.request("/v1/me/installation", "DELETE", undefined, oldOwner)).status, 204);
  assert.equal(await available(), false);
  await f.mode("open");
  await install();
  assert.equal((await fetchBanner(original)).status, 304);
  assert.equal((await f.request("/v1/me/installation", "DELETE", undefined, oldOwner)).status, 204);
  const disconnected = await expectImage(await fetchBanner(original), null);
  await install();

  assert.equal((await visibility(true)).status, 200);
  assert.equal(await available(), false);
  const hidden = await fetchBanner(original);
  const missing = await fetchBanner(original, second);
  assert.deepEqual([...hidden.headers], [...missing.headers]);
  const neutral = await expectImage(hidden, null);
  assert.equal(disconnected, neutral);
  assert.equal(await expectImage(missing, null), neutral);
  assert.notEqual(neutral, emptyTag);
  assert.equal((await visibility(false)).status, 200);
  await f.mode("closed");
  assert.equal(await available(), false);
  assert.equal(await expectImage(await fetchBanner(original), null), neutral);
  await f.mode("open");
  assert.equal((await f.request("/v1/me/garden", "DELETE", undefined, oldOwner)).status, 204);
  assert.equal(await expectImage(await fetchBanner(original), null), neutral);
});

test("suspension, missing installation and account blocks override a cached roster", async t => {
  const f = await fixture(t);
  await f.mode("open");
  const owner = await f.seedOwner(first, 17);
  const seed = bannerSeeds[0];
  const connect = () =>
    f.db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117)").bind(first).run();
  const project = () =>
    f.db.prepare("INSERT INTO creatures VALUES(?,?,'resting',NULL)").bind(seed, first).run();
  const available = async () =>
    (await (await f.request("/v1/me", "GET", undefined, owner)).json() as { publicGarden: boolean }).publicGarden;
  await connect();
  await project();
  assert.equal(await available(), true);
  const publicImage = await f.request(path());
  assert.equal(publicImage.status, 200);
  assert.deepEqual(Buffer.from(await publicImage.arrayBuffer()), Buffer.from(await publicBanner([seed])));
  const original = publicImage.headers.get("ETag")!;
  const conditional = () => f.request(path(), "GET", undefined, { "If-None-Match": original });
  assert.equal((await conditional()).status, 304);
  const missing = await f.request(path(second));
  const neutral = Buffer.from(await missing.arrayBuffer());
  const assertNeutral = async () => {
    assert.equal(await available(), false);
    const response = await conditional();
    assert.equal(response.status, 200);
    assert.notEqual(response.headers.get("ETag"), original);
    assert.deepEqual([...response.headers], [...missing.headers]);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), neutral);
  };

  // Leave an old projected resident in place to exercise the visibility check
  // itself independently of webhook and disconnect cleanup.
  await f.db.prepare("UPDATE installations SET suspended=1 WHERE garden_id=?").bind(first).run();
  await assertNeutral();
  await f.db.prepare("DELETE FROM installations WHERE garden_id=?").bind(first).run();
  await project();
  await assertNeutral();
  await connect();
  assert.equal((await conditional()).status, 304);
  assert.equal((await f.request("/v1/admin/account-blocks/17", "PUT", undefined, f.operator)).status, 204);
  await assertNeutral();
});

test("warm banners reuse encoding and a cold render rechecks visibility before responding", async t => {
  const NativeCompressionStream = CompressionStream;
  let encodes = 0;
  let reads = 0;
  let seeds: string[] | null = [bannerSeeds[0]];
  let changeOnRender = false;
  t.mock.method(globalThis, "CompressionStream", class extends NativeCompressionStream {
    constructor(format: CompressionFormat) {
      super(format);
      encodes++;
      if (changeOnRender) seeds = null;
    }
  });
  const request = (etag?: string) => gardenBanner({
    req: new Request("https://world.invalid" + path(), {
      headers: etag ? { "If-None-Match": etag } : {},
    }),
    sql: () => ({
      all: async () => {
        reads++;
        return { results: seeds?.map(seed => ({ seed, stage: null })) ?? [] };
      },
    }),
  } as unknown as Context, first);

  const cold = await request();
  assert.equal(cold.status, 200);
  assert.equal(encodes, 1);
  assert.equal(reads, 2);
  assert.equal((await request(cold.headers.get("ETag")!)).status, 304);
  assert.deepEqual(await (await request()).arrayBuffer(), await cold.arrayBuffer());
  assert.equal(encodes, 1);
  assert.equal(reads, 4);

  seeds = [bannerSeeds[1]];
  changeOnRender = true;
  const raced = await request(cold.headers.get("ETag")!);
  assert.equal(raced.status, 200);
  assert.notEqual(raced.headers.get("ETag"), cold.headers.get("ETag"));
  const neutral = await request();
  assert.equal(raced.headers.get("ETag"), neutral.headers.get("ETag"));
  assert.deepEqual(Buffer.from(await raced.arrayBuffer()), Buffer.from(await encodeBanner(null)));
});

test("changing just the stored stage replaces the pixels and validator", async t => {
  const f = await fixture(t);
  const [seed] = bannerSeeds;
  await seedBanner(f, first, [seed], null);
  const initial = await f.request(path());
  const oldTag = initial.headers.get("ETag")!;
  const oldPixels = Buffer.from(await initial.arrayBuffer());
  assert.deepEqual(oldPixels, Buffer.from(await publicBanner([seed])));

  await f.db.prepare("UPDATE tracked_repos SET stage=4").run();
  const changed = await f.request(path(), "GET", undefined, { "If-None-Match": oldTag });
  assert.equal(changed.status, 200);
  const newTag = changed.headers.get("ETag")!;
  assert.notEqual(newTag, oldTag);
  const pixels = Buffer.from(await changed.arrayBuffer());
  assert.notDeepEqual(pixels, oldPixels);
  assert.deepEqual(pixels, Buffer.from(await publicBanner([seed], first, 4)));
  assert.equal((await f.request(path(), "GET", undefined, { "If-None-Match": newTag })).status, 304);
});
