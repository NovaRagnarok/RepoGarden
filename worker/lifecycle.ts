import { accountEligible, collision, Context, empty, fail, guard, json, now, publicGardenVisibility, type Owner } from "./context";
import { installationRepositories, projection, sync } from "./inventory";
import { isRepoId } from "../src/world/snapshot";

export async function webhook(c: Context, ctx: ExecutionContext) {
  const event = c.req.headers.get("x-github-event"),
    delivery = c.req.headers.get("x-github-delivery");
  const signature = c.req.headers
    .get("x-hub-signature-256")
    ?.match(/^sha256=([a-f0-9]{64})$/)?.[1];
  if (
    !event ||
    !delivery ||
    !/^[a-zA-Z0-9-]{1,80}$/.test(delivery) ||
    !signature
  )
    fail("forbidden");
  const bytes = await c.bytes(25 * 1024 * 1024);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(c.env.GITHUB_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  if (
    !(await crypto.subtle.verify(
      "HMAC",
      key,
      Uint8Array.from(signature.match(/../g)!, (p) => parseInt(p, 16)),
      bytes,
    ))
  )
    fail("forbidden");
  const data = JSON.parse(new TextDecoder().decode(bytes));
  const ops = [c.sql("INSERT INTO deliveries VALUES(?)", delivery)];
  const id = data.installation?.id;
  let reconcile = false;
  if (
    event === "github_app_authorization" &&
    data.action === "revoked" &&
    isRepoId(data.sender?.id)
  ) {
    ops.push(
      c.sql(
        "INSERT OR REPLACE INTO authorization_changes(github_id,expires_at) VALUES(?,?)",
        data.sender.id,
        now() + 600,
      ),
    );
    const target = "(SELECT id FROM gardens WHERE github_id=?)";
    for (const table of ["installations", "credentials"])
      ops.push(
        c.sql(
          "DELETE FROM " + table + " WHERE garden_id=" + target,
          data.sender.id,
        ),
      );
  } else if (isRepoId(id)) {
    const binding =
      "(SELECT garden_id FROM installations WHERE installation_id=?)";
    if (event === "installation" && data.action === "deleted")
      ops.push(
        c.sql(
          `INSERT OR REPLACE INTO authorization_changes(github_id,expires_at)
          SELECT github_id,? FROM gardens WHERE id=${binding} OR github_id=?`,
          now() + 600,
          id,
          data.installation.account?.id ?? null,
        ),
        c.sql("DELETE FROM installations WHERE installation_id=?", id),
      );
    if (event === "installation" && data.action === "suspend") {
      ops.push(
        c.sql(
          "UPDATE installations SET suspended=1,generation=generation+1,due_at=CASE WHEN failures=0 THEN 0 ELSE due_at END WHERE installation_id=?",
          id,
        ),
        c.sql("DELETE FROM creatures WHERE garden_id=" + binding, id),
      );
    }
    const installationChanged =
      event === "installation" &&
      ["created", "unsuspend", "new_permissions_accepted"].includes(
        data.action,
      );
    const repositoriesChanged =
      event === "repository" || event === "installation_repositories";
    reconcile = installationChanged || repositoriesChanged;
    if (reconcile)
      ops.push(
        c.sql(
          `UPDATE installations SET suspended=CASE WHEN ? THEN 2 ELSE suspended END,
          generation=generation+1,due_at=CASE WHEN failures=0 THEN 0 ELSE due_at END WHERE installation_id=?`,
          Number(installationChanged && data.action === "unsuspend"),
          id,
        ),
      );
    if (repositoriesChanged) {
      if (
        event === "repository" &&
        data.repository?.private === true &&
        isRepoId(data.repository.id)
      ) {
        ops.push(
          c.sql(
            `UPDATE tracked_repos SET public=0 WHERE garden_id=${binding} AND repo_id=?`,
            id,
            data.repository.id,
          ),
        );
      }
      const removed =
        event === "repository" &&
        ["deleted", "transferred"].includes(data.action)
          ? [data.repository?.id]
          : (data.repositories_removed ?? []).map((r: { id: number }) => r.id);
      ops.push(
        c.sql(
          `UPDATE tracked_repos SET selected=0 WHERE garden_id=${binding} AND repo_id IN (SELECT value FROM json_each(?))`,
          id,
          JSON.stringify(removed),
        ),
      );
      ops.push(
        c.sql(
          `DELETE FROM creatures WHERE garden_id=${binding} AND seed IN (SELECT seed FROM tracked_repos WHERE selected=0)`,
          id,
        ),
      );
      const garden = await c
        .sql(
          "SELECT garden_id FROM installations WHERE installation_id=? AND suspended=0",
          id,
        )
        .first<string>("garden_id");
      if (garden) ops.push(...projection(c, garden));
    }
  }
  try {
    await c.env.DB.batch(ops);
  } catch (e) {
    if (!String(e).includes("deliveries.id")) throw e;
    return empty();
  }
  if (reconcile) ctx.waitUntil(sync(c, id));
  return empty();
}

export async function manage(c: Context, owner: Owner) {
  const garden = owner.id,
    path = c.url.pathname,
    method = c.req.method;
  if (method === "GET" && path === "/v1/me/repository-names") {
    const origin = c.req.headers.get("Origin");
    const site = c.req.headers.get("Sec-Fetch-Site");
    if (
      (origin !== null && origin !== c.url.origin) ||
      (site !== null && site !== "same-origin")
    )
      fail("forbidden");
    return repositoryNames(c, owner);
  }
  if (method === "GET" && path === "/v1/me") {
    const inventory = await c
      .sql(
        `SELECT r.seed,CASE WHEN r.hidden THEN 'hidden' WHEN c.seed IS NULL THEN 'waiting' ELSE 'public' END state,
        r.stage, CASE WHEN r.stage > COALESCE(r.seen_stage,0) THEN r.stage END unseenStage
      FROM tracked_repos r LEFT JOIN creatures c ON c.seed=r.seed WHERE r.garden_id=? AND selected ORDER BY ordinal,repo_id`,
        garden,
      )
      .all();
    const state = await c
      .sql(
        `SELECT s.mode, i.installation_id, i.failures, (${publicGardenVisibility}) AS publicGarden
         FROM settings s JOIN gardens g ON g.id=?
         LEFT JOIN installations i ON i.garden_id=g.id
         WHERE s.id=1`,
        garden,
      )
      .first<{
        mode: Awaited<ReturnType<Context["mode"]>>;
        installation_id: number | null;
        failures: number | null;
        publicGarden: number;
      }>();
    if (!state) fail("not_found");
    return json({
      settingsUrl: state.installation_id
        ? "https://github.com/settings/installations/" + state.installation_id
        : null,
      gardenId: garden,
      mode: state.mode,
      connected: state.installation_id !== null,
      publicGarden: state.publicGarden === 1,
      retrying: !!state.failures,
      inventory: inventory.results,
    });
  }
  if (
    method === "DELETE" &&
    (path === "/v1/me/garden" || path === "/v1/me/installation")
  ) {
    await c.env.DB.batch([
      c.sql(
        "INSERT OR REPLACE INTO authorization_changes(github_id,expires_at) VALUES(?,?)",
        owner.github_id,
        now() + 600,
      ),
      c.sql("DELETE FROM install_intents WHERE garden_id=?", garden),
      path.endsWith("garden")
        ? c.sql("DELETE FROM gardens WHERE id=?", garden)
        : c.sql("DELETE FROM installations WHERE garden_id=?", garden),
    ]);
    return empty();
  }
  const ackSeed = path.match(/^\/v1\/me\/creatures\/([a-f0-9]{64})\/acknowledge-stage$/)?.[1];
  if (method === "POST" && ackSeed) {
    const { stage } = await c.body("POST /v1/me/creatures/:s/acknowledge-stage");
    const result = await c.sql(
      `UPDATE tracked_repos SET seen_stage=?1
       WHERE garden_id=?2 AND seed=?3 AND selected AND stage=?1 AND COALESCE(seen_stage,0)<?1
         AND EXISTS(SELECT 1 FROM installations WHERE garden_id=?2 AND suspended=0)
         AND EXISTS(SELECT 1 FROM credentials WHERE garden_id=?2 AND digest=?4 AND kind='session' AND expires_at>?5)`,
      stage, garden, ackSeed, owner.digest, now(),
    ).run();
    return json({ acknowledged: result.meta.changes === 1 });
  }
  const seed = path.match(/^\/v1\/me\/creatures\/([a-f0-9]{64})$/)?.[1];
  if (method === "PUT" && seed) {
    const { hidden } = await c.body("PUT /v1/me/creatures/:s");
    const mode = await c.mode();
    if (!hidden && mode !== "open") fail(mode);
    const allowed = hidden ? "1" : `(SELECT mode FROM settings)='open'
      AND EXISTS(SELECT 1 FROM gardens g WHERE g.id=tracked_repos.garden_id AND ${accountEligible("g.github_id")})`;
    await c.env.DB.batch([
      guard(
        c,
        `EXISTS(SELECT 1 FROM tracked_repos WHERE garden_id=? AND seed=? AND ${allowed})`,
        garden,
        seed,
      ),
      c.sql(
        "UPDATE installations SET generation=generation+1,lease=NULL,lease_until=0 WHERE garden_id=?",
        garden,
      ),
      c.sql(
        `UPDATE tracked_repos SET hidden=?,ordinal=CASE WHEN ?=0 AND hidden THEN
        (SELECT max(ordinal)+1 FROM tracked_repos WHERE garden_id=?) ELSE ordinal END WHERE garden_id=? AND seed=?`,
        Number(hidden),
        Number(hidden),
        garden,
        garden,
        seed,
      ),
      ...projection(c, garden),
    ]).catch(async (error: unknown) => {
      if (!collision(error)) throw error;
      const currentMode = await c.mode();
      if (!hidden && currentMode !== "open") fail(currentMode);
      fail("not_found");
    });
    return empty();
  }
}

async function repositoryNames(c: Context, owner: Owner) {
  const headers = { "Cross-Origin-Resource-Policy": "same-origin" };
  const unavailable = () => json({ available: false, names: [] }, 200, headers);
  const installation = await c.sql(
    "SELECT installation_id,generation FROM installations WHERE garden_id=? AND suspended=0",
    owner.id,
  ).first<{ installation_id: number; generation: number }>();
  if (!installation) return unavailable();
  let repos;
  try {
    ({ repos } = await installationRepositories(c, installation.installation_id, owner.github_id));
  } catch {
    return unavailable();
  }
  // The installation or session may have changed while GitHub was answering.
  const { results } = await c.sql(
    `SELECT r.repo_id,r.seed FROM tracked_repos r
     JOIN installations i USING(garden_id)
     JOIN credentials s USING(garden_id)
     WHERE r.garden_id=? AND r.selected AND i.installation_id=? AND i.generation=?
       AND i.suspended=0 AND s.kind='session' AND s.digest=? AND s.expires_at>?
     ORDER BY r.ordinal,r.repo_id`,
    owner.id,
    installation.installation_id,
    installation.generation,
    owner.digest,
    now(),
  ).all<{ repo_id: number; seed: string }>();
  const names = results.flatMap(({ repo_id, seed }) => {
    const name = repos.get(repo_id)?.name;
    return name ? [{ seed, name }] : [];
  });
  return json({ available: true, names }, 200, headers);
}

export async function poll(c: Context) {
  const due = await c
    .sql(
      "SELECT installation_id FROM installations WHERE lease_until<=? AND due_at<=? ORDER BY due_at LIMIT 20",
      now(),
      now(),
    )
    .all<{ installation_id: number }>();
  await Promise.all(due.results.map((r) => sync(c, r.installation_id, true)));
}
