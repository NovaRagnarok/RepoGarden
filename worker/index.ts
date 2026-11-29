import { WORLD_MODE_HEADER } from "../src/world/http";
import { auth } from "./auth";
import {
  Context,
  Failure,
  empty,
  fail,
  json,
  redirect,
  sha256,
  visible,
  type Env,
} from "./context";
import { ContractError, statusByCode } from "../src/world/snapshot";
import { check, destination } from "./links";
import { rollover, meadow } from "./meadow";
import { publish } from "./publish";
import { social } from "./social";

async function admin(c: Context) {
  const presented = c.req.headers.get("Authorization");
  if (!c.env.OPERATOR_TOKEN || !presented) fail("unauthenticated");
  const [actual, expected] = await Promise.all([
    sha256(presented),
    sha256("Bearer " + c.env.OPERATOR_TOKEN),
  ]);
  if (!crypto.subtle.timingSafeEqual(actual, expected)) fail("unauthenticated");
  const path = c.url.pathname,
    method = c.req.method;
  if (path === "/v1/admin/mode") {
    if (method === "GET") return json({ mode: await c.mode() });
    if (method === "PUT") {
      const body = await c.body("PUT /v1/admin/mode");
      await c.sql("UPDATE settings SET mode=?", body.mode).run();
      return json(body);
    }
  }
  const invite = path.match(/^\/v1\/admin\/invites\/([^/]+)$/)?.[1];
  if (invite && ["PUT", "DELETE"].includes(method)) {
    if (!/^[1-9]\d*$/.test(invite) || !Number.isSafeInteger(Number(invite)))
      fail("invalid_request");
    await c
      .sql(
        method === "PUT"
          ? "INSERT OR IGNORE INTO invites VALUES(?)"
          : "DELETE FROM invites WHERE github_id=?",
        Number(invite),
      )
      .run();
    return empty();
  }
  const garden = path.match(
    /^\/v1\/admin\/gardens\/([0-9a-f]{32})\/visibility$/,
  )?.[1];
  if (garden && method === "PUT") {
    const body = await c.body("PUT /v1/admin/gardens/:G/visibility");
    const res = await c
      .sql(
        "UPDATE gardens SET hidden=? WHERE id=?",
        Number(body.hidden),
        garden,
      )
      .run();
    if (!res.meta.changes) fail("not_found");
    return json(body);
  }
  fail("not_found");
}
async function route(c: Context) {
  const origin = c.req.headers.get("Origin");
  if (c.req.method !== "GET" && origin !== null && origin !== c.url.origin)
    fail("forbidden");
  const path = c.url.pathname,
    method = c.req.method;
  if (path === "/v1/admin/mode") return admin(c);
  const day = await rollover(c);
  if (path.startsWith("/v1/admin/")) return admin(c);
  const session = await auth(c);
  if (session) return session;
  if (
    path.startsWith("/v1/me/") ||
    ["/v1/me", "/v1/waves", "/v1/reports"].includes(path)
  ) {
    const owner = await c.owner();
    if (method === "GET" && path === "/v1/me")
      return json({ gardenId: owner.id, mode: await c.mode() });
    if (
      (path === "/v1/me/snapshot" && ["GET", "PUT"].includes(method)) ||
      (path === "/v1/me/garden" && method === "DELETE")
    )
      return publish(c, owner, day);
    if (method === "POST" && path === "/v1/me/link-check") {
      const mode = await c.mode();
      if (mode !== "open") fail(mode);
      return json(
        await check(
          c,
          owner,
          (await c.body("POST /v1/me/link-check", "invalid_target"))
            .publicRepoId,
        ),
      );
    }
    return social(c, owner, day);
  }
  if (method !== "GET") fail("not_found");
  const mode = await c.mode();
  // The owner shell and its generic assets provide withdrawal during a closure.
  if (path === "/owner" || /^\/assets\/[\w.-]+$/.test(path)) {
    if (mode === "closed" && !(await c.viewer())) {
      if (path !== "/owner") fail("closed");
      return new Response(
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>Your garden</title><main><h1>Your garden</h1><a href="/auth/github/start">Sign in to manage your garden</a></main></html>',
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }
    return asset(c, path);
  }
  if (mode === "closed") fail("closed");
  if (path === "/v1/meadow")
    return meadow(c, day, (await c.viewer())?.id ?? null);
  const match = path.match(
    /^\/v1\/gardens\/([a-f0-9]{32})(?:\/links\/([a-f0-9]{64}))?$/,
  );
  if (match) {
    const viewer = (await c.viewer())?.id ?? null;
    const rows = async () =>
      (
        await c
          .sql(
            `SELECT g.github_id,c.seed,c.mood,c.public_repo_id FROM gardens g LEFT JOIN creatures c ON c.garden_id=g.id
   WHERE g.id=?1 AND hidden=0 AND ${visible("g.id", "?2")} ORDER BY seed`,
            match[1],
            viewer,
          )
          .all()
      ).results;
    const found = await rows();
    if (!found.length) fail("not_found");
    if (match[2]) {
      const record = found.find((r) => r.seed === match[2]);
      if (!record?.public_repo_id) fail("not_found");
      const url =
        (await destination(
          Number(record.public_repo_id),
          Number(record.github_id),
        )) ?? fail("not_found");
      if ((await c.mode()) === "closed") fail("closed");
      if (
        !(await rows()).some(
          (r) =>
            r.seed === record.seed &&
            r.public_repo_id === record.public_repo_id,
        )
      )
        fail("not_found");
      return redirect(url, 302);
    }
    return json({
      gardenId: match[1],
      creatures: found
        .filter((r) => r.seed)
        .map((r) => ({
          seed: r.seed,
          mood: r.mood,
          linked: r.public_repo_id !== null,
        })),
    });
  }
  if (path === "/" || /^\/g\/[a-f0-9]{32}$|^\/pair\/[\w-]+$/.test(path))
    return asset(c, path);
  fail("not_found");
}
function asset(c: Context, path: string) {
  const url = new URL(path.startsWith("/assets/") ? path : "/", c.url.origin);
  return c.env.ASSETS.fetch(new Request(url));
}
export default {
  async fetch(request: Request, env: Env) {
    const c = new Context(request, env);
    let response: Response;
    try {
      response = await route(c);
    } catch (e) {
      const code = e instanceof ContractError ? e.code : "internal_error";
      response = json(
        {
          error: {
            code,
            ...(code === "revision_conflict" && e instanceof Failure
              ? { currentRevision: e.revision }
              : {}),
          },
        },
        statusByCode[code],
        code === "rate_limited"
          ? {
              "Retry-After": String(
                e instanceof Failure ? (e.retry ?? 60) : 60,
              ),
            }
          : undefined,
      );
    }
    const api = c.url.pathname.startsWith("/v1/");
    let finalMode: Awaited<ReturnType<Context["mode"]>> | null = null;
    if (api) {
      try {
        finalMode = await c.mode();
      } catch {
        // Without the settings row the effective policy is closed.
        finalMode = "closed";
        response = json({ error: { code: "internal_error" } }, 500);
      }
    }
    if (
      finalMode === "closed" &&
      response.status < 400 &&
      (c.url.pathname === "/v1/meadow" ||
        c.url.pathname === "/v1/me/inbox" ||
        c.url.pathname.startsWith("/v1/gardens/"))
    ) {
      response = json({ error: { code: "closed" } }, 503);
    }
    const result = new Response(response.body, response);
    // no-transform keeps a compressing proxy (Cloudflare) from weakening the
    // snapshot ETag to W/"n", which the CLI rejects as an unconfirmed revision.
    result.headers.set("Cache-Control", api ? "no-store, no-transform" : "no-store");
    result.headers.set("Referrer-Policy", "no-referrer");
    if (finalMode) result.headers.set(WORLD_MODE_HEADER, finalMode);
    return result;
  },
  async scheduled(_event: ScheduledController, env: Env) {
    await rollover(new Context(new Request("https://scheduled.invalid"), env));
  },
} satisfies ExportedHandler<Env>;
