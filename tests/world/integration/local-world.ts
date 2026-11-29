// A real Worker and asset router. Only provider traffic, time and the byte
// recorder are test doubles; none of these bindings exist in the release.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Miniflare, Response as WorkerResponse, type MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

export interface Release { script: string; assets: string }
const candidate = async (): Promise<Release> => ({
  script: await readFile(".world/worker/index.js", "utf8"), assets: resolve(".world/web")
});
export async function localWorld() {
  const storage = await mkdtemp(join(tmpdir(), "repogarden-invite-"));
  const writes: string[] = [];
  const approvals = new Map<string, { account: number; challenge: string }>();
  const operator = randomUUID();
  let time = Date.now();
  let release = await candidate();
  let port = 0;
  function options(): MiniflareOptions {
    return {
      name: "garden", host: "127.0.0.1", port, cf: false, compatibilityDate: "2026-02-12",
      modules: [
        { type: "ESModule", path: "clock.mjs", contents: `
          import service from "./release.mjs";
          export default { async fetch(req, env) {
            Date.now = () => env.TEST_TIME;
            if (req.method === "PUT" && new URL(req.url).pathname === "/v1/me/snapshot") {
              await env.RECORDER.fetch("https://recorder.invalid", { method: "POST", body: await req.clone().arrayBuffer() });
            }
            return service.fetch(req, env);
          } };` },
        { type: "ESModule", path: "release.mjs", contents: release.script }
      ],
      assets: { directory: release.assets, binding: "ASSETS", workerName: "garden",
        routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
      d1Databases: ["DB"], d1Persist: storage,
      bindings: { OPERATOR_TOKEN: operator, PROOF_SECRET: "local-fixture", GITHUB_CLIENT_ID: "local",
        GITHUB_CLIENT_SECRET: "local", TEST_TIME: time },
      serviceBindings: { RECORDER: async req => {
        writes.push(await req.text());
        return new WorkerResponse(null, { status: 204 });
      } },
      outboundService: async req => {
        if (req.url === "https://github.com/login/oauth/access_token") {
          const { code, code_verifier } = await req.json() as { code: string; code_verifier: string };
          const approval = approvals.get(code);
          assert.ok(approval);
          assert.equal(createHash("sha256").update(code_verifier).digest("base64url"), approval.challenge);
          approvals.delete(code);
          return WorkerResponse.json({ scope: "", access_token: String(approval.account) });
        }
        if (req.url === "https://api.github.com/user") {
          return WorkerResponse.json({ id: Number(req.headers.get("Authorization")?.slice(7)) });
        }
        if (req.url === "https://api.github.com/repositories/17") {
          assert.equal(req.headers.get("Authorization"), null);
          return WorkerResponse.json({ id: 17, owner: { type: "User", id: 17 },
            private: false, visibility: "public", full_name: "fixture/sprout", html_url: "https://github.com/fixture/sprout" });
        }
        throw new Error("Unexpected request to provider");
      }
    };
  }
  const mf = new Miniflare(options());
  async function close() {
    await mf.dispose();
    await rm(storage, { recursive: true, force: true });
  }
  try {
    const { origin } = await mf.ready;
    port = Number(new URL(origin).port);
    const db = () => mf.getD1Database("DB");
    const database = await db();
    for (const name of (await readdir("worker/migrations")).filter(n => n.endsWith(".sql")).sort()) {
      const statements = unstable_splitSqlQuery(await readFile(join("worker/migrations", name), "utf8"));
      await database.batch(statements.map(sql => database.prepare(sql)));
    }
    const request = (path: string, init?: RequestInit) => fetch(origin + path, { redirect: "manual", ...init });
    async function admin(path: string, body?: object) {
      const res = await request("/v1/admin/" + path, { method: "PUT", headers: {
        Authorization: "Bearer " + operator, "Content-Type": "application/json"
      }, body: JSON.stringify(body) });
      assert.ok(res.ok, await res.text());
    }
    const mode = (mode: "open" | "read_only" | "closed") => admin("mode", { mode });
    async function login(account: number, pairing?: string) {
      await admin("invites/" + account);
      const start = await request("/auth/github/start" + (pairing ? "?pair=" + encodeURIComponent(pairing) : ""));
      assert.equal(start.status, 302);
      const url = new URL(start.headers.get("Location")!);
      assert.equal(url.origin, "https://github.com");
      const code = randomUUID();
      approvals.set(code, { account, challenge: url.searchParams.get("code_challenge")! });
      const callback = await request("/auth/github/callback?" + new URLSearchParams({ code, state: url.searchParams.get("state")! }),
        { headers: { Cookie: start.headers.get("Set-Cookie")!.split(";")[0] } });
      assert.equal(callback.status, 303);
      assert.equal(callback.headers.get("Location"), pairing ? "/pair/" + pairing : "/owner");
      const cookie = callback.headers.get("Set-Cookie")!.split(";")[0];
      const headers = { Cookie: cookie, Origin: origin, "Content-Type": "application/json" };
      const me = await request("/v1/me", { headers });
      assert.equal(me.status, 200);
      return { headers, cookie, id: (await me.json()).gardenId as string };
    }
    return { origin, request, mode, login, db, close, writes, get time() { return time; },
      async tomorrow() { time += 86_400_000; await mf.setOptions(options()); },
      async rollback(previous: Release) { release = previous; await mf.setOptions(options()); }
    };
  } catch (e) { await close(); throw e; }
}
