import { signInMessage, signInMessages, WORLD_MODE_HEADER } from "../src/world/http";
import { creatureBadge, creatureBadgePath } from "./badge";
import { gardenBanner, gardenBannerPath } from "./banner";
import { auth } from "./auth";
import {
  Context,
  Failure,
  accountEligible,
  empty,
  fail,
  json,
  now,
  redirect,
  sha256,
  visible,
  type Env,
} from "./context";
import { ContractError, isRepoId, statusByCode } from "../src/world/snapshot";
import { destination } from "./links";
import { rollover, meadow } from "./meadow";
import { manage, poll, webhook } from "./lifecycle";
import { social } from "./social";
import { joinCreatureStage } from "./inventory";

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
  if (path === "/v1/admin/garden-cap") {
    if (method === "GET") {
      const gardenCap = await c.sql("SELECT garden_cap FROM settings").first<number>("garden_cap");
      return json({ gardenCap: gardenCap ?? fail("internal_error") });
    }
    if (method === "PUT") {
      const body = await c.body("PUT /v1/admin/garden-cap");
      await c.sql("UPDATE settings SET garden_cap=?", body.gardenCap).run();
      return json(body);
    }
  }
  const account = path.match(/^\/v1\/admin\/account-blocks\/([^/]+)$/)?.[1];
  if (account && ["PUT", "DELETE"].includes(method)) {
    const githubId = Number(account);
    if (!/^[1-9]\d*$/.test(account) || !isRepoId(githubId))
      fail("invalid_request");
    if (method === "DELETE") {
      await c.sql("DELETE FROM account_blocks WHERE github_id=?", githubId).run();
    } else {
      await c.env.DB.batch([
        c.sql(
          `INSERT OR REPLACE INTO authorization_changes(github_id,expires_at)
          SELECT ?,? WHERE ${accountEligible("?")}`,
          githubId,
          now() + 600,
          githubId,
        ),
        c.sql("INSERT INTO account_blocks VALUES(?) ON CONFLICT DO NOTHING", githubId),
        c.sql("UPDATE gardens SET hidden=1 WHERE github_id=?", githubId),
        c.sql("DELETE FROM installations WHERE garden_id=(SELECT id FROM gardens WHERE github_id=?)", githubId),
      ]);
    }
    return empty();
  }
  const garden = path.match(
    /^\/v1\/admin\/gardens\/([0-9a-f]{32})\/visibility$/,
  )?.[1];
  if (garden && method === "PUT") {
    const body = await c.body("PUT /v1/admin/gardens/:G/visibility");
    const [res, status] = await c.env.DB.batch([
      c.sql(
        `UPDATE gardens SET hidden=?1 WHERE id=?2 AND (?1=1 OR ${accountEligible("gardens.github_id")})`,
        Number(body.hidden),
        garden,
      ),
      c.sql("SELECT 1 FROM gardens WHERE id=?", garden),
    ]);
    if (!status.results.length) fail("not_found");
    if (!res.meta.changes) fail("forbidden");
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
  if (method === "GET" && gardenBannerPath.test(path)) return gardenBanner(c, path.slice(3, 35));
  const badge = method === "GET" && path.match(creatureBadgePath);
  if (badge) return creatureBadge(c, badge[1], badge[2]);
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
      const message = signInMessage(c.url.searchParams.get("signin")) ?? signInMessages.paused;
      return new Response(
        `<!doctype html>
        <html lang="en">
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="icon" href="data:,">
        <title>My garden · RepoGarden</title>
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
        <main><h1>My garden</h1><p>${message}</p><form method="post" action="/auth/github/start"><button>Continue with GitHub</button></form></main>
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
            `SELECT g.github_id,c.seed,c.mood,c.public_repo_id,maturity.stage
             FROM gardens g LEFT JOIN creatures c ON c.garden_id=g.id ${joinCreatureStage("c.seed")}
             WHERE g.id=?1 AND g.hidden=0 AND ${visible("g.id", "?2")} ORDER BY c.seed`,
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
          stage: r.stage,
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
    const shareImage = gardenBannerPath.test(c.url.pathname) || creatureBadgePath.test(c.url.pathname);
    if (!shareImage || result.headers.get("Content-Type") !== "image/png") {
      result.headers.set("Cache-Control", api ? "no-store, no-transform" : "no-store");
    }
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
