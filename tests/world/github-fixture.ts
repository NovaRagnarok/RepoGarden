import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { Response } from "miniflare";
const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const bindings = {
  GITHUB_APP_ID: "123",
  GITHUB_APP_SLUG: "fixture-app",
  GITHUB_APP_PRIVATE_KEY: key.privateKey
    .export({ format: "pem", type: "pkcs8" })
    .toString(),
  CREATURE_SEED_SECRET: "fixture-seed",
  GITHUB_WEBHOOK_SECRET: "fixture-hook",
};
export const installation = (owner: number) => ({
  id: owner + 100,
  app_id: 123,
  account: { type: "User", id: owner },
});
export const repo = (owner: number, id = owner, privateRepo = false) => ({
  id,
  owner: { type: "User", id: owner },
  private: privateRepo,
  visibility: privateRepo ? "private" : "public",
  pushed_at: "2026-11-27T00:00:00Z",
  name: privateRepo ? "PRIVATE_SENTINEL" : "sprout",
  full_name: privateRepo ? "fixture/PRIVATE_SENTINEL" : "fixture/sprout",
  html_url: privateRepo
    ? "https://github.com/fixture/PRIVATE_SENTINEL"
    : "https://github.com/fixture/sprout",
  description: privateRepo ? "PRIVATE_SENTINEL" : "",
});
export function fakeGitHub() {
  const stub = {
    installations: (owner: number) => [installation(owner)],
    repositories: (owner: number) => [repo(owner)],
    publicRepo: (id: number) => repo(id),
    suspended: false,
    deleted: false,
    pageSize: 100,
    failPage: 0,
    beforePage: async () => {},
    enrichment: async (_id: number, _kind: "stats" | "tags") =>
      new Response(null, { status: 202 }),
  };
  async function api(req: Request) {
    const url = new URL(req.url);
    assert.equal(req.headers.get("X-GitHub-Api-Version"), "2022-11-28");
    const bearer = req.headers.get("authorization")?.slice(7);
    const path = url.pathname;
    if (path === "/user") return Response.json({ id: Number(bearer) });
    if (path === "/user/installations")
      return Response.json({
        installations: stub.installations(Number(bearer)),
      });
    const status = path.match(/^\/app\/installations\/(\d+)$/);
    if (status)
      return stub.deleted
        ? new Response(null, { status: 404 })
        : Response.json({
            ...installation(Number(status[1]) - 100),
            suspended_at: stub.suspended ? "2026-11-29" : null,
          });
    const mint = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (mint) {
      assert.deepEqual(await req.json(), { permissions: { metadata: "read" } });
      const [head, body, sig] = bearer!.split(".");
      assert.ok(
        verify(
          "RSA-SHA256",
          Buffer.from(head + "." + body),
          key.publicKey,
          Buffer.from(sig, "base64url"),
        ),
      );
      const claims = JSON.parse(Buffer.from(body, "base64url").toString());
      assert.equal(claims.iss, bindings.GITHUB_APP_ID);
      assert.equal(claims.exp - claims.iat, 600);
      return Response.json({
        token: "installation-" + (Number(mint[1]) - 100),
      });
    }
    if (path === "/installation/repositories") {
      assert.match(bearer!, /^installation-/);
      const rows = stub.repositories(Number(bearer!.slice(13)));
      const page = Number(url.searchParams.get("page") ?? 1);
      await stub.beforePage();
      if (stub.failPage === page)
        return new Response(null, {
          status: 429,
          headers: { "Retry-After": "3600" },
        });
      return Response.json(
        {
          total_count: rows.length,
          repositories: rows.slice(
            (page - 1) * stub.pageSize,
            page * stub.pageSize,
          ),
        },
        {
          headers:
            page * stub.pageSize < rows.length
              ? {
                  Link:
                    "<https://api.github.com/installation/repositories?per_page=100&page=" +
                    (page + 1) +
                    '>; rel="next"',
                }
              : {},
        },
      );
    }
    const enrichment = path.match(/^\/repos\/([^/]+\/[^/]+)\/(stats\/contributors|tags)$/);
    if (enrichment) {
      assert.match(bearer!, /^installation-\d+$/);
      const selected = stub.repositories(Number(bearer!.slice(13)))
        .find((r) => r.full_name === enrichment[1]);
      assert.ok(selected);
      const kind = enrichment[2] === "tags" ? "tags" : "stats";
      assert.equal(url.search, kind === "tags" ? "?per_page=10" : "");
      return stub.enrichment(selected.id, kind);
    }
    if (path.startsWith("/repositories/")) {
      assert.equal(bearer, undefined);
      return Response.json(stub.publicRepo(Number(path.split("/").pop())));
    }
    throw Error("Unexpected provider route");
  }
  return { stub, api };
}
