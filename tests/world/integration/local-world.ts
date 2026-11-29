import {bindings,fakeGitHub} from "../github-fixture";
// The Worker and browser assets run together with a fake provider and clock.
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
  const provider=fakeGitHub();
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
            return service.fetch(req, env);
          } };` },
        { type: "ESModule", path: "release.mjs", contents: release.script }
      ],
      assets: { directory: release.assets, binding: "ASSETS", workerName: "garden",
        routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
      d1Databases: ["DB"], d1Persist: storage,
      bindings: { OPERATOR_TOKEN: operator, ...bindings, GITHUB_CLIENT_ID: "local",
        GITHUB_CLIENT_SECRET: "local", TEST_TIME: time },
      outboundService: async req => {
        if (req.url === "https://github.com/login/oauth/access_token") {
          const { code, code_verifier } = await req.json() as { code: string; code_verifier: string };
          const approval = approvals.get(code);
          assert.ok(approval);
          assert.equal(createHash("sha256").update(code_verifier).digest("base64url"), approval.challenge);
          approvals.delete(code);
          return WorkerResponse.json({ scope: "", access_token: String(approval.account) });
        }
        return provider.api(req as unknown as Request);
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
    function authorize(url:URL,account:number) {
      const code=randomUUID();
      approvals.set(code,{account,challenge:url.searchParams.get("code_challenge")!});
      return "/auth/github/callback?"+new URLSearchParams({code,state:url.searchParams.get("state")!});
    }
    async function login(account: number) {
      await admin("invites/" + account);
      const start = await request("/auth/github/start",{method:"POST",headers:{Origin:origin}});
      assert.equal(start.status, 302);
      const url = new URL(start.headers.get("Location")!);
      assert.equal(url.origin, "https://github.com");
      const callback = await request(authorize(url,account),
        { headers: { Cookie: start.headers.get("Set-Cookie")!.split(";")[0] } });
      assert.equal(callback.status, 303);
      assert.equal(callback.headers.get("Location"), "/owner");
      const cookie = callback.headers.get("Set-Cookie")!.split(";")[0];
      const headers = { Cookie: cookie, Origin: origin, "Content-Type": "application/json" };
      const me = await request("/v1/me", { headers });
      assert.equal(me.status, 200);
      const owner=await me.json();
      return { headers,cookie,id:owner.gardenId as string,seed:owner.inventory[0].seed as string };
    }
    return { origin, request, mode, login, db, close, provider, authorize, admin, get time() { return time; },
      async tomorrow() { time += 86_400_000; await mf.setOptions(options()); },
      async rollback(previous: Release) { release = previous; await mf.setOptions(options()); }
    };
  } catch (e) { await close(); throw e; }
}
