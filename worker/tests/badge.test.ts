import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { CREATURE_SPRITE_SIZE, creatureSprite } from "../../src/world/creature-sprite";
import type { Stage } from "../../src/world/http";
import { decodePng } from "../../tests/world/fixtures/png.mjs";
import { creatureBadge } from "../badge";
import type { Context } from "../context";
import { first, fixture, second } from "./harness";

const seed = "3".repeat(64);
const path = (garden = first, resident = seed) => `/g/${garden}/${resident}/badge.png`;

async function publicResident(f: Awaited<ReturnType<typeof fixture>>) {
  const owner = await f.seedOwner(first, 17);
  await f.mode("open");
  await f.db.batch([
    f.db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117)").bind(first),
    // This resident comes from a private repository and is visible in the public garden.
    f.db.prepare(`INSERT INTO tracked_repos(garden_id,repo_id,seed,public,selected,ordinal,mood)
      VALUES(?,42,?,0,1,1,'resting')`).bind(first, seed),
    f.db.prepare("INSERT INTO creatures(seed,garden_id,mood) VALUES(?,?,'resting')").bind(seed, first),
  ]);
  return owner;
}

function assertSprite(bytes: Buffer, stage: Stage) {
  const image = decodePng(bytes);
  assert.deepEqual([image.width, image.height], [96, 96]);
  assert.deepEqual(image.chunks, ["IHDR", "IDAT", "IEND"]);
  const frame = creatureSprite(seed, stage).frames[0];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = (Math.floor(y / 3) * CREATURE_SPRITE_SIZE + Math.floor(x / 3)) * 4;
      assert.deepEqual(image.at(x, y), Array.from(frame.subarray(i, i + 4)), `pixel ${x},${y}`);
    }
  }
}

test("the badge shows the current rest frame and revalidates when its effective stage changes", async t => {
  const f = await fixture(t);
  await publicResident(f);
  const get = (etag?: string) => f.request(path(), "GET", undefined, etag ? { "If-None-Match": etag } : {});
  const initial = await get();
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get("Content-Type"), "image/png");
  const tag = initial.headers.get("ETag")!;
  const bytes = Buffer.from(await initial.arrayBuffer());
  assertSprite(bytes, 3);
  assert.ok(tag.endsWith("." + createHash("sha256").update(bytes).digest("hex") + '"'));

  await f.db.prepare("UPDATE tracked_repos SET stage=3").run();
  const unchanged = await get(`"unrelated", W/${tag}`);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get("ETag"), tag);
  assert.equal((await unchanged.arrayBuffer()).byteLength, 0);

  let previous = tag;
  for (const stage of [1, 4] as const) {
    await f.db.prepare("UPDATE tracked_repos SET stage=?").bind(stage).run();
    const response = await get(previous);
    assert.equal(response.status, 200);
    const current = response.headers.get("ETag")!;
    assert.notEqual(current, previous);
    const png = Buffer.from(await response.arrayBuffer());
    assertSprite(png, stage);
    if (process.env.WORLD_BADGE_SHOTS)
      await writeFile(process.env.WORLD_BADGE_SHOTS + `/badge-stage-${stage}.png`, png);
    previous = current;
  }
  assert.equal((await get(previous)).status, 304);
});

test("hidden, waiting, unknown, closed and withdrawn creatures share one neutral badge", async t => {
  const f = await fixture(t);
  const owner = await publicResident(f);
  const initial = await f.request(path());
  const oldTag = initial.headers.get("ETag")!;
  const get = (url = path()) => f.request(url, "GET", undefined, { "If-None-Match": oldTag });
  const missing = await get(path(first, "f".repeat(64)));
  assert.equal(missing.status, 200);
  const neutralTag = missing.headers.get("ETag");
  assert.ok(neutralTag && neutralTag !== oldTag);
  const neutral = Buffer.from(await missing.arrayBuffer());
  const empty = decodePng(neutral);
  for (let y = 0; y < empty.height; y++) for (let x = 0; x < empty.width; x++)
    assert.deepEqual(empty.at(x, y), [0, 0, 0, 0]);

  const assertNeutral = async (url = path()) => {
    const response = await get(url);
    assert.equal(response.status, 200);
    assert.deepEqual([...response.headers], [...missing.headers]);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), neutral);
  };
  await assertNeutral(path(second));
  const waiting = "4".repeat(64);
  await f.db.prepare(`INSERT INTO tracked_repos(garden_id,repo_id,seed,public,selected,ordinal,mood)
    VALUES(?,43,?,1,1,51,'resting')`).bind(first, waiting).run();
  await assertNeutral(path(first, waiting));

  await f.mode("read_only");
  assert.equal((await get()).status, 304);
  const visibility = (hidden: boolean) => f.request("/v1/me/creatures/" + seed, "PUT", { hidden }, owner);
  assert.equal((await visibility(true)).status, 204);
  await assertNeutral();
  await f.mode("open");
  assert.equal((await visibility(false)).status, 204);
  assert.equal((await get()).status, 304);

  await f.db.prepare("UPDATE gardens SET hidden=1").run();
  await assertNeutral();
  await f.db.prepare("UPDATE gardens SET hidden=0").run();
  await f.db.prepare("UPDATE installations SET suspended=1").run();
  await assertNeutral();
  await f.db.prepare("UPDATE installations SET suspended=0").run();
  await f.mode("closed");
  await assertNeutral();
  await f.mode("open");
  assert.equal((await get()).status, 304);
  assert.equal((await f.request("/v1/me/garden", "DELETE", undefined, owner)).status, 204);
  await assertNeutral();
  assert.equal((await f.request(path(), "GET", undefined, { "If-None-Match": neutralTag })).status, 304);
});

test("a cold badge rechecks the resident after encoding and before honoring its validator", async t => {
  let stage: Stage | null = 2;
  const request = (etag?: string) => creatureBadge({
    req: new Request("https://world.invalid" + path(), { headers: etag ? { "If-None-Match": etag } : {} }),
    sql: () => ({ first: async () => stage }),
  } as unknown as Context, first, seed);
  const oldTag = (await request()).headers.get("ETag")!;
  stage = 4;
  t.mock.method(globalThis, "CompressionStream", class extends CompressionStream {
    constructor(format: CompressionFormat) {
      super(format);
      stage = null;
    }
  });
  const raced = await request(oldTag);
  const missing = await request();
  assert.equal(raced.status, 200);
  assert.notEqual(raced.headers.get("ETag"), oldTag);
  assert.equal(raced.headers.get("ETag"), missing.headers.get("ETag"));
  assert.deepEqual(Buffer.from(await raced.arrayBuffer()), Buffer.from(await missing.arrayBuffer()));
});
