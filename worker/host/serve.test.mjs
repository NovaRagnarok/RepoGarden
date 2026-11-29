import test from "node:test";
import { Response as WorkerResponse } from "miniflare";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { serve } from "./serve.mjs";

test("host serves the migrated Worker, its assets and its midnight handler", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "world-host-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    WRANGLER_SEND_METRICS: "false",
    PORT: "0",
    WORLD_STATE_DIR: dir,
    GITHUB_CLIENT_ID: "fixture",
    GITHUB_CLIENT_SECRET: "fixture",
    GITHUB_APP_ID: "123",
    GITHUB_APP_SLUG: "fixture",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString(),
    GITHUB_WEBHOOK_SECRET: "fixture",
    CREATURE_SEED_SECRET: "fixture",
    OPERATOR_TOKEN: "fixture-operator",
  };
  execFileSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--config",
      "worker/wrangler.jsonc",
      "--persist-to",
      dir,
    ],
    { env },
  );
  const waiting = Promise.withResolvers(),
    release = Promise.withResolvers();
  let repositories = [];
  let beforeListing = async () => {
    waiting.resolve();
    await release.promise;
  };
  const host = await serve(env, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/app/installations/117":
        return WorkerResponse.json({
          id: 117,
          app_id: 123,
          account: { id: 17, type: "User" },
        });
      case "/app/installations/117/access_tokens":
        return WorkerResponse.json({ token: "fixture" });
      case "/installation/repositories":
        await beforeListing();
        return WorkerResponse.json({
          total_count: repositories.length,
          repositories,
        });
      default:
        throw Error("Unexpected provider route");
    }
  });
  try {
    const path = (await readdir(dir, { recursive: true })).find((p) =>
      p.endsWith(".sqlite"),
    );
    const db = new DatabaseSync(join(dir, path), {});
    t.after(() => db.close());
    const day = () =>
      db.prepare("SELECT manifest_day FROM settings").get().manifest_day;
    assert.equal(day(), null);
    await host.scheduled();
    assert.equal(day(), new Date().toISOString().slice(0, 10));

    const call = (path, options) =>
      fetch("http://127.0.0.1:" + host.port + path, options);
    const assets = await readdir(".world/web/assets");
    const asset = "/assets/" + assets.find((file) => file.endsWith(".css"));
    const fonts = assets.filter((file) => file.endsWith(".ttf"));
    const atlas = assets.find((file) => /^atlas-.*\.png$/.test(file));
    assert.ok(atlas);
    const closed = await call("/v1/meadow");
    assert.equal(closed.status, 503);
    assert.equal(closed.headers.get("World-Mode"), "closed");
    assert.equal((await call(asset)).status, 503);
    const open = await call("/v1/admin/mode", {
      method: "PUT",
      headers: {
        authorization: "Bearer fixture-operator",
        origin: "https://repogarden.clevercat.app",
      },
      body: JSON.stringify({ mode: "open" }),
    });
    assert.equal(open.status, 200);
    assert.equal((await call("/v1/meadow")).status, 200);
    const css = await call(asset);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type"), /text\/css/);
    const cssText = await css.text();
    assert.equal(fonts.length, 2);
    for (const font of fonts) {
      assert.ok(cssText.includes("/assets/" + font));
      const response = await call("/assets/" + font);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /^font\/ttf\b/);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
    const image = await call("/assets/" + atlas);
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type"), /^image\/png\b/);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readFile("web/assets/creatures/v1/atlas.png"));
    const payload = '{  "zen" : "hello" }';
    const signature =
      "sha256=" + createHmac("sha256", "fixture").update(payload).digest("hex");
    const headers = {
      "x-github-delivery": "fixture",
      "x-github-event": "ping",
      "x-hub-signature-256": signature,
    };
    const send = (body, headers) =>
      call("/webhooks/github", { method: "POST", headers, body });
    assert.equal((await send(payload, headers)).status, 204);
    assert.equal((await send(payload + " ", headers)).status, 403);
    assert.equal((await send(payload, {})).status, 403);
    const auth = await call("/auth/github/start", {
      method: "POST",
      redirect: "manual",
      headers: {
        Origin: "https://repogarden.clevercat.app",
        "CF-Connecting-IP": "192.0.2.3",
      },
    });
    assert.equal(auth.status, 302);
    assert.equal(
      new URL(auth.headers.get("location")).searchParams.get("redirect_uri"),
      "https://repogarden.clevercat.app/auth/github/callback",
    );
    assert.match(auth.headers.get("set-cookie"), /Secure/);
    assert.equal(
      db.prepare("SELECT subject_digest FROM limits WHERE action='auth'").get()
        .subject_digest,
      createHash("sha256").update("192.0.2.3").digest("base64url"),
    );
    db.exec(
      "INSERT INTO gardens(id,github_id) VALUES('fixture',17); INSERT INTO installations(garden_id,installation_id) VALUES('fixture',117); UPDATE settings SET manifest_day=NULL",
    );
    const poll = host.scheduled("*/5 * * * *");
    try {
      await waiting.promise;
      await host.scheduled();
      assert.equal(day(), new Date().toISOString().slice(0, 10));
    } finally {
      release.resolve();
      await poll;
    }

    await t.test(
      "a signed webhook sync completes after the HTTP response",
      async () => {
        db.exec("INSERT INTO invites VALUES(17)");
        repositories = [
          { id: 71, owner: { id: 17 }, private: true, visibility: "private" },
        ];
        const finish = Promise.withResolvers();
        beforeListing = () => finish.promise;
        const body = JSON.stringify({
          action: "added",
          installation: { id: 117 },
          repositories_added: repositories,
        });
        const imported = db.prepare(
          "SELECT repo_id FROM tracked_repos JOIN creatures USING(seed)",
        );
        try {
          const response = await send(body, {
            "x-github-event": "installation_repositories",
            "x-github-delivery": "selection-change",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", "fixture").update(body).digest("hex"),
          });
          assert.equal(response.status, 204);
          assert.equal(imported.get(), undefined);
        } finally {
          finish.resolve();
        }
        for (let attempt = 0; attempt < 250 && !imported.get(); attempt++)
          await setTimeout(20);
        assert.equal(imported.get()?.repo_id, 71);
      },
    );
  } finally {
    await host.close();
  }
});
