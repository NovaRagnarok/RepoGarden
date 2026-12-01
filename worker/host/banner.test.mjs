import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bannerSeeds } from "../../tests/world/fixtures/banner.ts";
import { decodePng } from "../../tests/world/fixtures/png.mjs";
import { serve } from "./serve.mjs";

test("built host delivers a self-contained README PNG to an anonymous image client", async t => {
  const dir = await mkdtemp(join(tmpdir(), "world-banner-host-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { vars } = JSON.parse(await readFile("worker/wrangler.jsonc", "utf8"));
  const env = {
    ...process.env,
    ...Object.fromEntries(Object.keys(vars).map(key => [key, "fixture"])),
    HOME: dir, USERPROFILE: dir, WRANGLER_SEND_METRICS: "false", PORT: "0", WORLD_STATE_DIR: dir,
  };
  execFileSync(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "d1", "migrations", "apply", "DB",
    "--local", "--config", "worker/wrangler.jsonc", "--persist-to", dir,
  ], { env });
  const host = await serve(env, () => { throw new Error("Banner attempted provider egress"); });
  try {
    const file = (await readdir(dir, { recursive: true })).find(path => path.endsWith(".sqlite"));
    assert.ok(file);
    const db = new DatabaseSync(join(dir, file));
    try {
      const id = "c1".repeat(16);
      db.exec("UPDATE settings SET mode='open' WHERE id=1");
      db.prepare("INSERT INTO gardens(id,github_id) VALUES(?,17)").run(id);
      db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117)").run(id);
      for (const seed of bannerSeeds)
        db.prepare("INSERT INTO creatures(seed,garden_id,mood) VALUES(?,?,'resting')").run(seed, id);

      const banner = headers => fetch("http://127.0.0.1:" + host.port + "/g/" + id + "/banner.png", {
        headers: { Accept: "image/avif,image/webp,image/png,image/*,*/*;q=0.8", ...headers },
      });
      const response = await banner();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/png");
      assert.equal(response.headers.get("cache-control"), "no-cache, must-revalidate, no-transform");
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.ok(bytes.length <= 32 * 1024, String(bytes.length));
      const { width, height, chunks } = decodePng(bytes);
      assert.deepEqual([width, height], [640, 96]);
      assert.deepEqual(chunks, ["IHDR", "IDAT", "IEND"]);
      const etag = response.headers.get("etag");
      const byteDigest = createHash("sha256").update(bytes).digest("hex");
      assert.match(etag, new RegExp(`^"[0-9a-f]{64}\\.${byteDigest}"$`));
      assert.equal((await banner({ "If-None-Match": etag })).status, 304);
      db.prepare("UPDATE gardens SET hidden=1 WHERE id=?").run(id);
      const hidden = await banner({ "If-None-Match": etag });
      assert.equal(hidden.status, 200);
      assert.notEqual(hidden.headers.get("etag"), etag);
      await hidden.arrayBuffer();
      assert.equal(db.prepare("SELECT manifest_day FROM settings").get().manifest_day, null);
    } finally {
      db.close();
    }
  } finally {
    await host.close();
  }
});
