import {
  Context,
  digest,
  empty,
  fail,
  json,
  now,
  redirect,
  token,
} from "./context";
import { isRepoId } from "../src/world/snapshot";
const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}`;
export async function github(url: string, init?: RequestInit) {
  let response: Response;
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/json");
  headers.set("User-Agent", "RepoGarden");
  try {
    response = await fetch(url, {
      ...init,
      redirect: "manual",
      headers,
    });
  } catch {
    fail("upstream_unavailable");
  }
  if (!response.ok) {
    if (response.status === 404) return null;
    fail("upstream_unavailable");
  }
  try {
    return await response.json<Record<string, unknown>>();
  } catch {
    fail("upstream_unavailable");
  }
}
export async function auth(c: Context) {
  const path = c.url.pathname,
    params = c.url.searchParams,
    db = c.env.DB,
    method = c.req.method;
  const client = c.env.GITHUB_CLIENT_ID,
    callback = c.url.origin + "/auth/github/callback";
  const ip = c.req.headers.get("CF-Connecting-IP") ?? "local";
  if (method === "GET" && path === "/auth/github/start") {
    await c.limit(ip, "auth", 300, 20);
    const pair = params.get("pair");
    if (
      pair !== null &&
      !(await c
        .sql("SELECT id FROM pairings WHERE id=? AND expires_at>?", pair, now())
        .first())
    )
      fail("expired_or_used");
    const state = token(),
      browser = token(),
      verifier = token();
    await c
      .sql(
        "INSERT INTO oauth_states VALUES(?,?,?,?,?)",
        await digest(state),
        await digest(browser),
        verifier,
        pair,
        now() + 300,
      )
      .run();
    const query = new URLSearchParams({
      client_id: client,
      redirect_uri: callback,
      state,
      scope: "",
      code_challenge_method: "S256",
      code_challenge: await digest(verifier),
    });
    return redirect(
      "https://github.com/login/oauth/authorize?" + query,
      302,
      cookie("oauth", browser, 300),
    );
  }
  if (method === "GET" && path === "/auth/github/callback") {
    await c.limit(ip, "auth_callback", 300, 40);
    const state = params.get("state"),
      browser = c.cookie("oauth");
    if (!state || !browser) fail("invalid_request");
    const saved = await c
      .sql(
        "DELETE FROM oauth_states WHERE state_digest=? AND browser_digest=? AND expires_at>? RETURNING *",
        await digest(state),
        await digest(browser),
        now(),
      )
      .first<{ pkce_verifier: string; pair_id: string | null }>();
    if (!saved) fail("expired_or_used");
    if (params.has("error")) fail("forbidden");
    const code = params.get("code");
    if (!code) fail("invalid_request");
    const grant = await github("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: client,
        client_secret: c.env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: callback,
        code_verifier: saved.pkce_verifier,
      }),
    });
    if (
      !grant ||
      grant.scope !== "" ||
      typeof grant.access_token !== "string" ||
      !grant.access_token
    )
      fail("forbidden");
    const user = await github("https://api.github.com/user", {
      headers: { Authorization: "Bearer " + grant.access_token },
    });
    if (!user || !isRepoId(user.id)) fail("forbidden");
    const session = token(),
      ttl = 7 * 86400;
    const [, issued] = await db.batch([
      c.sql(
        "INSERT INTO gardens(id,github_id) SELECT ?,github_id FROM invites WHERE github_id=? AND (SELECT mode FROM settings)='open' ON CONFLICT(github_id) DO NOTHING",
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join(""),
        user.id,
      ),
      c.sql(
        "INSERT INTO credentials SELECT ?,id,'session',? FROM gardens WHERE github_id=?",
        await digest(session),
        now() + ttl,
        user.id,
      ),
    ]);
    if (!issued.meta.changes) {
      const mode = await c.mode();
      fail(mode === "open" ? "forbidden" : mode);
    }
    return redirect(
      saved.pair_id ? "/pair/" + saved.pair_id : "/owner",
      303,
      cookie("session", session, ttl),
    );
  }
  if (method === "DELETE" && path === "/v1/me/credential") {
    const owner = await c.owner();
    await c.sql("DELETE FROM credentials WHERE digest=?", owner.digest).run();
    const res = empty();
    if (owner.kind === "session")
      res.headers.set("Set-Cookie", cookie("session", "", 0));
    return res;
  }
  if (method !== "POST") return;
  if (path === "/v1/pairings") {
    const { challenge } = await c.body("POST /v1/pairings");
    await c.limit(ip, "pair", 300, 15);
    const id = token(),
      expiresAt = now() + 300;
    const res = await c
      .sql(
        "INSERT INTO pairings SELECT ?,?,NULL,? FROM settings WHERE mode='open'",
        id,
        challenge,
        expiresAt,
      )
      .run();
    if (!res.meta.changes)
      fail((await c.mode()) === "closed" ? "closed" : "read_only");
    return json(
      { id, expiresAt, approvalUrl: c.url.origin + "/pair/" + id },
      201,
    );
  }
  const match = path.match(/^\/v1\/pairings\/([\w-]+)\/(approve|redeem)$/);
  if (!match) return;
  const [, id, action] = match;
  if (action === "approve") {
    const owner = await c.owner();
    if (owner.kind !== "session") fail("forbidden");
    await c.body("POST /v1/pairings/:id/approve");
    const updated = await c
      .sql(
        "UPDATE pairings SET approved_garden_id=? WHERE id=? AND expires_at>? AND approved_garden_id IS NULL AND (SELECT mode FROM settings)='open'",
        owner.id,
        id,
        now(),
      )
      .run();
    if (!updated.meta.changes) {
      const mode = await c.mode();
      if (mode !== "open") fail(mode);
      if (
        await c
          .sql("SELECT id FROM pairings WHERE id=? AND expires_at>?", id, now())
          .first()
      )
        fail("already_approved");
      fail("expired_or_used");
    }
    return json({ approved: true });
  }
  await c.limit(ip, "redeem", 300, 120);
  const { verifier } = await c.body("POST /v1/pairings/:id/redeem"),
    challenge = await digest(verifier);
  const credential = token(),
    expiresAt = now() + 30 * 86400;
  const ready =
    "id=? AND challenge=? AND expires_at>? AND approved_garden_id IS NOT NULL AND (SELECT mode FROM settings)='open'";
  const args = [id, challenge, now()];
  const [, used] = await db.batch<{ approved_garden_id: string }>([
    c.sql(
      `INSERT INTO credentials SELECT ?,approved_garden_id,'cli',? FROM pairings WHERE ${ready}`,
      await digest(credential),
      expiresAt,
      ...args,
    ),
    c.sql(
      `DELETE FROM pairings WHERE ${ready} RETURNING approved_garden_id`,
      ...args,
    ),
  ]);
  if (used.results[0])
    return json({
      credential,
      gardenId: used.results[0].approved_garden_id,
      expiresAt,
    });
  const mode = await c.mode();
  if (mode !== "open") fail(mode);
  const pending = await c
    .sql(
      "SELECT challenge FROM pairings WHERE id=? AND expires_at>?",
      id,
      now(),
    )
    .first();
  if (!pending) fail("expired_or_used");
  fail(pending.challenge === challenge ? "pairing_pending" : "forbidden");
}
