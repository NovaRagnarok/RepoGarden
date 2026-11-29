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
import { destination } from "./links";
import { rollover, meadow } from "./meadow";
import { manage, poll, webhook } from "./lifecycle";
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
async function route(c: Context, ctx: ExecutionContext) {
  const origin = c.req.headers.get("Origin");
  if (c.req.method !== "GET" && origin !== null && origin !== c.url.origin)
    fail("forbidden");
  const path = c.url.pathname,
    method = c.req.method;
  if (path === "/v1/admin/mode") return admin(c);
  const day = await rollover(c);
  if (method === "POST" && path === "/webhooks/github") return webhook(c, ctx);
  if (path.startsWith("/v1/admin/")) return admin(c);
  const session = await auth(c);
  if (session) return session;
  if (
    path.startsWith("/v1/me/") ||
    ["/v1/me", "/v1/waves", "/v1/reports"].includes(path)
  ) {
    const owner = await c.owner();
    const management = await manage(c, owner);
    if (management) return management;
    return social(c, owner, day);
  }
  if (method !== "GET") fail("not_found");
  const mode = await c.mode();
  // The owner shell and its generic assets provide withdrawal during a closure.
  if (path === "/owner" || /^\/assets\/[\w.-]+$/.test(path)) {
    if (mode === "closed" && !(await c.viewer())) {
      if (path !== "/owner") fail("closed");
      return new Response(
        `<!doctype html>
        <html lang="en">
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="icon" href="data:,">
        <title>Your garden</title>
        <style>
          :root { background: #eef1de; color: #25352a; font: 1rem/1.4 system-ui, sans-serif; }
          main {
            box-sizing: border-box;
            width: fit-content;
            max-width: calc(100% - 28px);
            margin: 32px auto;
            padding: 15px 17px;
            background: #fff3d7;
            border: 1px solid #4c5637;
            box-shadow: inset 0 -2px #b6a476, 0 2px #4c5637;
          }
          h1 { margin: 0 0 12px; font-size: 2rem; }
          button {
            min-height: 44px;
            max-width: 100%;
            padding: 3px 13px;
            border: 1px solid #4c5637;
            box-shadow: 0 2px #4c5637;
            background: #a23e2c;
            color: #fff3d7;
            font: inherit;
            font-weight: 700;
            cursor: pointer;
          }
          button:focus-visible { outline: 2px solid #a23e2c; outline-offset: 3px; }
        </style>
        <main><h1>Your garden</h1><form method="post" action="/auth/github/start"><button>Continue with GitHub</button></form></main>
        </html>`,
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
      return redirect(url.url, 302);
    }
    const names = new Map(
      await Promise.all(
        found.map(
          async (r) =>
            [
              r.seed,
              r.public_repo_id
                ? ((
                    await destination(
                      Number(r.public_repo_id),
                      Number(r.github_id),
                    )
                  )?.name ?? null)
                : null,
            ] as const,
        ),
      ),
    );
    const current = await rows();
    if (!current.length) fail("not_found");
    return json({
      gardenId: match[1],
      creatures: current
        .filter((r) => r.seed)
        .map((r) => ({
          seed: r.seed,
          mood: r.mood,
          name:
            r.public_repo_id &&
            found.some(
              (old) =>
                old.seed === r.seed && old.public_repo_id === r.public_repo_id,
            )
              ? (names.get(r.seed) ?? null)
              : null,
        })),
    });
  }
  if (path === "/" || /^\/g\/[a-f0-9]{32}$/.test(path)) return asset(c, path);
  fail("not_found");
}
function asset(c: Context, path: string) {
  const url = new URL(path.startsWith("/assets/") ? path : "/", c.url.origin);
  return c.env.ASSETS.fetch(new Request(url));
}
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const c = new Context(request, env);
    let response: Response;
    try {
      response = await route(c, ctx);
    } catch (e) {
      const code = e instanceof ContractError ? e.code : "internal_error";
      response = json(
        {
          error: {
            code,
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
    result.headers.set(
      "Cache-Control",
      api ? "no-store, no-transform" : "no-store",
    );
    result.headers.set("X-Frame-Options", "DENY");
    result.headers.set(
      "Referrer-Policy",
      c.url.pathname === "/owner" ? "same-origin" : "no-referrer",
    );
    if (finalMode) result.headers.set(WORLD_MODE_HEADER, finalMode);
    return result;
  },
  async scheduled(_event: ScheduledController, env: Env) {
    const c = new Context(new Request("https://scheduled.invalid"), env);
    if (_event.cron === "*/5 * * * *") await poll(c);
    else await rollover(c);
  },
} satisfies ExportedHandler<Env>;
