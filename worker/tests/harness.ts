import "./home";
import {
  WORLD_MODE_HEADER,
  isWorldMode,
  routes,
  type Route,
} from "../../src/world/http";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import http from "../../tests/world/fixtures/http.json" with { type: "json" };
import errors from "../../tests/world/fixtures/errors.json" with { type: "json" };
import { Miniflare, Response } from "miniflare";
import { unstable_splitSqlQuery as split } from "wrangler";
import { build } from "vite";
import { createHash } from "node:crypto";
import type { TestContext } from "node:test";
export const origin = "https://world.invalid",
  first = "1".padStart(32, "0"),
  second = "2".padStart(32, "0");
export const hash = (s: string) =>
  createHash("sha256").update(s).digest("base64url");
export const observedRoutes = new Set<string>(),
  observedErrors = new Set<string>();
const routePatterns = http.map((row) => ({
  ...row,
  pattern: new RegExp(
    "^" + row.route.split(" ")[1].replace(/:[A-Za-z]+/g, "[^/]+") + "$",
  ),
}));
const bundle = build({
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    minify: false,
    lib: { entry: "worker/tests/entry.ts", formats: ["es"], fileName: "test" },
    target: "es2022",
  },
});
export async function fixture(t: TestContext) {
  const result = await bundle;
  const stub = {
    id: 17,
    scope: "",
    login: "original",
    full_name: "example/fixture",
    owner: { type: "User", id: 17 },
    private: false,
    visibility: "public",
    outage: false,
    challenge: "",
    beforeRepo: async () => {},
  };
  const options = {
    d1Persist: await mkdtemp(join(process.env.HOME!, "d1-")),
    modules: true,
    cf: false,
    script: result[0].output[0].code,
    compatibilityDate: "2026-02-12",
    d1Databases: ["DB"],
    bindings: {
      GITHUB_CLIENT_ID: "fixture",
      GITHUB_CLIENT_SECRET: "fixture",
      OPERATOR_TOKEN: "operator",
      PROOF_SECRET: "fixture",
    },
    serviceBindings: {
      ASSETS: (req) =>
        new Response(
          new URL(req.url).pathname === "/" ? "<!doctype html>" : "//",
        ),
    },
    outboundService: async (req) => {
      const url = new URL(req.url);
      if (stub.outage) return new Response(null, { status: 503 });
      if (url.href === "https://github.com/login/oauth/access_token") {
        const body = await req.json();
        assert.equal(hash(body.code_verifier), stub.challenge);
        return Response.json({ scope: stub.scope, access_token: "ephemeral" });
      }
      if (url.href === "https://api.github.com/user") {
        assert.equal(req.headers.get("authorization"), "Bearer ephemeral");
        return Response.json({ id: stub.id, login: stub.login });
      }
      if (url.href === "https://api.github.com/repositories/17") {
        await stub.beforeRepo();
        assert.equal(req.headers.get("authorization"), null);
        return Response.json({
          ...stub,
          id: 17,
          html_url: "https://github.com/" + stub.full_name,
        });
      }
      throw Error("Unexpected outbound request");
    },
  } satisfies ConstructorParameters<typeof Miniflare>[0];
  const mf = new Miniflare(options);
  async function rollback() {
    // Switch releases without replacing the D1 backing directory.
    await mf.setOptions({
      ...options,
      script:
        "export default {fetch(){return new Response(null,{status:503})}}",
    });
    assert.equal((await mf.dispatchFetch(origin)).status, 503);
    await mf.setOptions(options);
  }
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("worker/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    await db.batch(
      split(await readFile("worker/migrations/" + file, "utf8")).map((s) =>
        db.prepare(s),
      ),
    );
  }
  const clock = { ms: Date.parse("2026-11-29T12:00:00Z") };
  async function request(
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const response = await mf.dispatchFetch(origin + path, {
      method,
      redirect: "manual",
      headers: {
        "test-time": String(clock.ms),
        "content-type": "application/json",
        ...headers,
      },
      body:
        body === undefined
          ? undefined
          : typeof body === "string" || body instanceof Uint8Array
            ? body
            : JSON.stringify(body),
    });
    const route = routePatterns.find(
      (r) => r.method === method && r.pattern.test(path.split("?")[0]),
    );
    if (route && route.status === response.status)
      observedRoutes.add(route.route);
    if (response.status >= 400) {
      const { error } = await response.clone().json();
      const row = errors.find((r) => r.body.error.code === error.code);
      assert.equal(response.status, row?.status, JSON.stringify(error));
      assert.deepEqual(
        Object.keys(error).sort(),
        Object.keys(row.body.error).sort(),
      );
      observedErrors.add(error.code);
    }
    if (path.startsWith("/v1/")) {
      const header = response.headers.get(WORLD_MODE_HEADER);
      assert.ok(isWorldMode(header));
      assert.equal(
        header,
        await (
          await mf.getD1Database("DB")
        )
          .prepare("SELECT mode FROM settings")
          .first("mode"),
      );
      if (route && response.ok && response.status !== 204) {
        assert.ok(
          routes[route.route as Route].response(await response.clone().json()),
          route.route,
        );
      }
    }
    assert.equal(
      response.headers.get("cache-control"),
      path.startsWith("/v1/") ? "no-store, no-transform" : "no-store",
    );
    return response;
  }
  const operator = { Authorization: "Bearer operator" };
  const mode = async (mode: string) => {
    const r = await request("/v1/admin/mode", "PUT", { mode }, operator);
    assert.equal(r.headers.get(WORLD_MODE_HEADER), mode);
    assert.equal(r.status, 200);
  };
  const seedOwner = async (id: string, github: number) => {
    await db.batch([
      db
        .prepare("INSERT INTO gardens(id,github_id) VALUES(?,?)")
        .bind(id, github),
      db
        .prepare("INSERT INTO credentials VALUES(?,?,'cli',?)")
        .bind(hash(id), id, clock.ms / 1000 + 30 * 86400),
    ]);
    return { Authorization: "Bearer " + id };
  };
  async function login(pair?: string, deny = false) {
    const start = await request(
      "/auth/github/start" + (pair ? "?pair=" + pair : ""),
    );
    assert.equal(start.status, 302);
    const auth = new URL(start.headers.get("location")!);
    assert.equal(auth.searchParams.get("scope"), "");
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    stub.challenge = auth.searchParams.get("code_challenge")!;
    const callback =
      "/auth/github/callback?state=" +
      auth.searchParams.get("state") +
      "&" +
      (deny ? "error=denied" : "code=ok");
    const cookies = { Cookie: start.headers.get("set-cookie")!.split(";")[0] };
    return {
      response: await request(callback, "GET", undefined, cookies),
      callback,
      cookies,
    };
  }
  return {
    db,
    clock,
    stub,
    rollback,
    request,
    operator,
    mode,
    seedOwner,
    login,
  };
}
export async function error(
  response: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>["request"]>>,
  code: string,
) {
  const body = await response.json();
  assert.equal(body.error.code, code, JSON.stringify(body));
  if (code === "rate_limited")
    assert.ok(Number(response.headers.get("Retry-After")) > 0);
}
