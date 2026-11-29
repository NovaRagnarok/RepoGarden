import {
  Context,
  digest,
  empty,
  fail,
  guard,
  collision,
  now,
  redirect,
  token,
} from "./context";
import { isRepoId } from "../src/world/snapshot";
import { github, pages } from "./github";
import { sync } from "./inventory";
interface AuthIntent {
  garden_id: string | null;
  session_digest: string | null;
  pkce_verifier: string | null;
  generation: number;
  expires_at: number;
}
// An anonymous start snapshots the latest change. Once GitHub identifies the
// owner, only a change for that numeric account can invalidate the callback.
const ownerGeneration =
  "COALESCE((SELECT generation FROM authorization_changes WHERE github_id=?),0)";
function checkAuthGuard(error: unknown): never {
  if (collision(error)) fail("expired_or_used");
  throw error;
}
const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}`;

async function startInstall(
  c: Context,
  garden: string,
  session: string,
  githubId: number,
  intent: AuthIntent,
) {
  const state = token(),
    browser = token();
  const created = await c
    .sql(
      `INSERT INTO install_intents SELECT ?,?,?,?,?,?,NULL WHERE ${ownerGeneration}<=? AND ?>?`,
      await digest(state),
      await digest(browser),
      garden,
      session,
      now() + 300,
      intent.generation,
      githubId,
      intent.generation,
      intent.expires_at,
      now(),
    )
    .run();
  if (!created.meta.changes) fail("expired_or_used");
  return redirect(
    "https://github.com/apps/" +
      encodeURIComponent(c.env.GITHUB_APP_SLUG) +
      "/installations/new?state=" +
      state,
    302,
    cookie("oauth", browser, 300),
  );
}
async function personalInstallation(
  c: Context,
  bearer: string,
  ownerId: number,
  expected?: number,
) {
  for await (const page of pages("/user/installations", bearer)) {
    if (!Array.isArray(page.installations)) fail("upstream_unavailable");
    const installation = page.installations.find(
      (i) =>
        isRepoId(i.id) &&
        (expected === undefined || i.id === expected) &&
        String(i.app_id) === c.env.GITHUB_APP_ID &&
        i.account?.type === "User" &&
        i.account.id === ownerId &&
        !i.suspended_at,
    );
    if (installation) return installation.id as number;
  }
  return null;
}

async function bind(
  c: Context,
  garden: string,
  session: string,
  installation: number,
  githubId: number,
  intent: AuthIntent,
) {
  await c.env.DB.batch([
    guard(
      c,
      `EXISTS(SELECT 1 FROM credentials c JOIN gardens g ON g.id=c.garden_id JOIN invites i ON i.github_id=g.github_id
      WHERE c.digest=? AND g.id=? AND c.expires_at>? AND ${ownerGeneration}<=? AND ?>?) AND (SELECT mode FROM settings)='open'`,
      session,
      garden,
      now(),
      githubId,
      intent.generation,
      intent.expires_at,
      now(),
    ),
    c.sql(
      "INSERT INTO installations(garden_id,installation_id) VALUES(?,?) ON CONFLICT(garden_id) DO NOTHING",
      garden,
      installation,
    ),
  ]).catch(checkAuthGuard);
  return redirect(
    (await sync(c, garden)) ? "/owner" : "/owner?sync=retry",
    303,
  );
}

export async function auth(c: Context) {
  const path = c.url.pathname,
    params = c.url.searchParams;
  const callback = c.url.origin + "/auth/github/callback";
  const ip = c.req.headers.get("CF-Connecting-IP") ?? "local";
  if (c.req.method === "DELETE" && path === "/v1/me/session") {
    const owner = await c.owner();
    await c.sql("DELETE FROM credentials WHERE digest=?", owner.digest).run();
    const response = empty();
    response.headers.set("Set-Cookie", cookie("session", "", 0));
    return response;
  }
  if (c.req.method === "POST" && path === "/auth/github/start") {
    if (c.req.headers.get("origin") !== c.url.origin) fail("forbidden");
    await c.limit(ip, "auth", 300, 20);
    const state = token(),
      browser = token(),
      verifier = token();
    const owner = await c.viewer();
    await c
      .sql(
        `INSERT INTO install_intents SELECT ?,?,?,?,?,COALESCE(MAX(generation),0),?
         FROM authorization_changes WHERE ? IS NULL OR github_id=?`,
        await digest(state),
        await digest(browser),
        owner?.id ?? null,
        owner?.digest ?? null,
        now() + 300,
        verifier,
        owner?.github_id ?? null,
        owner?.github_id ?? null,
      )
      .run();
    const query = new URLSearchParams({
      client_id: c.env.GITHUB_CLIENT_ID,
      redirect_uri: callback,
      state,
      code_challenge_method: "S256",
      code_challenge: await digest(verifier),
    });
    return redirect(
      "https://github.com/login/oauth/authorize?" + query,
      302,
      cookie("oauth", browser, 300),
    );
  }
  if (c.req.method !== "GET" || path !== "/auth/github/callback") return;
  await c.limit(ip, "auth_callback", 300, 40);
  const state = params.get("state"),
    browser = c.cookie("oauth");
  if (!state || !browser) fail("invalid_request");
  const args = [await digest(state), await digest(browser), now()];
  const saved = await c
    .sql(
      "DELETE FROM install_intents WHERE state_digest=? AND browser_digest=? AND expires_at>? RETURNING *",
      ...args,
    )
    .first<AuthIntent>();
  if (!saved) fail("expired_or_used");
  if (params.has("error")) return redirect("/owner", 303);
  const code = params.get("code");
  if (!code) fail("invalid_request");
  const sessionOwner = saved.session_digest ? await c.owner() : null;
  if (
    saved.session_digest &&
    (sessionOwner?.id !== saved.garden_id ||
      sessionOwner?.digest !== saved.session_digest)
  )
    fail("forbidden");
  const grant = await (
    await github("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: c.env.GITHUB_CLIENT_ID,
        client_secret: c.env.GITHUB_CLIENT_SECRET,
        redirect_uri: callback,
        code,
        ...(saved.pkce_verifier ? { code_verifier: saved.pkce_verifier } : {}),
      }),
    })
  ).json<{ access_token: string }>();
  if (!grant.access_token) fail("forbidden");
  const user = await (
    await github("https://api.github.com/user", {
      headers: { Authorization: "Bearer " + grant.access_token },
    })
  ).json<{ id: number }>();
  if (!isRepoId(user.id)) fail("forbidden");
  if (!saved.pkce_verifier && sessionOwner) {
    const id = Number(params.get("installation_id"));
    if (
      !isRepoId(id) ||
      user.id !== sessionOwner.github_id ||
      !(await personalInstallation(c, grant.access_token, user.id, id))
    )
      return redirect("/owner?account=mismatch", 303);
    return bind(c, sessionOwner.id, sessionOwner.digest, id, user.id, saved);
  }
  if (
    saved.garden_id &&
    !(await c
      .sql(
        "SELECT 1 FROM gardens WHERE id=? AND github_id=?",
        saved.garden_id,
        user.id,
      )
      .first())
  )
    return redirect("/owner?account=mismatch", 303);
  const secret = token(),
    session = await digest(secret),
    ttl = 7 * 86400;
  const [, , issued] = await c.env.DB.batch<{ garden_id: string }>([
    guard(
      c,
      `${ownerGeneration}<=? AND ?>?`,
      user.id,
      saved.generation,
      saved.expires_at,
      now(),
    ),
    c.sql(
      "INSERT INTO gardens(id,github_id) SELECT lower(hex(randomblob(16))),github_id FROM invites WHERE github_id=? AND (SELECT mode FROM settings)='open' ON CONFLICT DO NOTHING",
      user.id,
    ),
    c.sql(
      "INSERT INTO credentials SELECT ?,id,'session',? FROM gardens WHERE github_id=? RETURNING garden_id",
      session,
      now() + ttl,
      user.id,
    ),
  ]).catch(checkAuthGuard);
  const garden = issued.results[0]?.garden_id as string;
  if (!garden) fail("forbidden");
  const available = await c
    .sql(
      `SELECT 1 FROM invites WHERE github_id=? AND (SELECT mode FROM settings)='open'
    AND NOT EXISTS(SELECT 1 FROM installations WHERE garden_id=?)`,
      user.id,
      garden,
    )
    .first();
  let res = redirect("/owner", 303);
  if (available) {
    const id = await personalInstallation(c, grant.access_token, user.id);
    res = id
      ? await bind(c, garden, session, id, user.id, saved)
      : await startInstall(c, garden, session, user.id, saved);
  }
  res.headers.append("Set-Cookie", cookie("session", secret, ttl));
  return res;
}
