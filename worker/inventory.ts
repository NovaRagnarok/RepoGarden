import { githubSeed } from "../src/world/seed";
import { isRepoId } from "../src/world/snapshot";
import { Context, fail, guard, now, token } from "./context";
import {
  installationToken,
  pages,
  UpstreamError,
  InactiveInstallation,
} from "./github";

export function projection(c: Context, garden: string) {
  const eligible =
    "SELECT seed FROM tracked_repos WHERE garden_id=? AND selected AND NOT hidden AND EXISTS(SELECT 1 FROM installations i WHERE i.garden_id=tracked_repos.garden_id AND i.suspended=0) ORDER BY ordinal,repo_id LIMIT 10";
  return [
    c.sql(
      `DELETE FROM creatures WHERE garden_id=? AND seed NOT IN (${eligible})`,
      garden,
      garden,
    ),
    c.sql(
      `INSERT INTO creatures(seed,garden_id,mood,public_repo_id)
      SELECT seed,garden_id,mood,CASE WHEN public THEN repo_id END FROM tracked_repos
      WHERE seed IN (${eligible}) AND (EXISTS(SELECT 1 FROM creatures c WHERE c.seed=tracked_repos.seed)
      OR ((SELECT mode FROM settings)='open' AND EXISTS(SELECT 1 FROM gardens g JOIN invites i USING(github_id) WHERE g.id=tracked_repos.garden_id))) ON CONFLICT(seed) DO UPDATE SET mood=excluded.mood,public_repo_id=excluded.public_repo_id`,
      garden,
    ),
  ];
}
interface Row {
  id: number;
  pushed: number;
  public: boolean;
}
async function inventory(c: Context, id: number, owner: number) {
  const bearer = await installationToken(c.env, id, owner);
  const repos = new Map<number, Row>();
  let count: unknown;
  for await (const page of pages("/installation/repositories", bearer)) {
    if (count !== undefined && page.total_count !== count)
      fail("upstream_unavailable");
    count = page.total_count;
    if (!Array.isArray(page.repositories)) fail("upstream_unavailable");
    for (const r of page.repositories) {
      if (
        !isRepoId(r.id) ||
        repos.has(r.id) ||
        r.owner?.id !== owner ||
        !(
          (r.private === false && r.visibility === "public") ||
          (r.private === true && r.visibility === "private")
        )
      )
        fail("upstream_unavailable");
      repos.set(r.id, {
        id: r.id,
        public: !r.private,
        pushed: Date.parse(r.pushed_at) || 0,
      });
    }
  }
  if (count !== repos.size) fail("upstream_unavailable");
  return [...repos.values()].sort((a, b) => b.pushed - a.pushed || a.id - b.id);
}

export async function sync(c: Context, garden: string) {
  const lease = token();
  const binding = await c
    .sql(
      `UPDATE installations SET lease=?, lease_until=? WHERE garden_id=?
    AND lease_until<=? RETURNING installation_id,generation,failures`,
      lease,
      now() + 120,
      garden,
      now(),
    )
    .first<{ installation_id: number; generation: number; failures: number }>();
  if (!binding) return false;
  const current = guard(
    c,
    "EXISTS(SELECT 1 FROM installations WHERE garden_id=? AND lease=? AND generation=?)",
    garden,
    lease,
    binding.generation,
  );
  try {
    const owner = await c
      .sql("SELECT github_id FROM gardens WHERE id=?", garden)
      .first<number>("github_id");
    if (!owner) fail("forbidden");
    const rows = await inventory(c, binding.installation_id, owner);
    const records = await Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        seed: await githubSeed(c.env.CREATURE_SEED_SECRET, garden, r.id),
        pub: Number(r.public),
        mood: !r.pushed
          ? "unknown"
          : Date.now() - r.pushed <= 7 * 86400000
            ? "active"
            : "resting",
      })),
    );
    const json = JSON.stringify(records);
    await c.env.DB.batch([
      current,
      c.sql(
        "DELETE FROM removed_repos WHERE garden_id=? AND repo_id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))",
        garden,
        json,
      ),
      c.sql(
        "UPDATE tracked_repos SET selected=0 WHERE garden_id=? AND repo_id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))",
        garden,
        json,
      ),
      c.sql(
        `WITH incoming AS MATERIALIZED (SELECT value, CAST(key AS INTEGER) + 1 +
        (SELECT COALESCE(max(ordinal),0) FROM tracked_repos WHERE garden_id=?1) pos FROM json_each(?2))
        INSERT INTO tracked_repos(garden_id,repo_id,seed,public,selected,ordinal,mood)
        SELECT ?1,value->>'$.id',value->>'$.seed',value->>'$.pub',1,pos,value->>'$.mood' FROM incoming WHERE
          NOT EXISTS(SELECT 1 FROM removed_repos WHERE garden_id=?1 AND repo_id=value->>'$.id') AND EXISTS(SELECT 1 FROM invites WHERE github_id=?3) AND
          ((SELECT mode FROM settings)='open' OR EXISTS(SELECT 1 FROM tracked_repos WHERE garden_id=?1 AND repo_id=value->>'$.id' AND selected))
        ON CONFLICT(garden_id,repo_id) DO UPDATE SET selected=1,
        public=CASE WHEN (SELECT mode FROM settings)='open' THEN excluded.public ELSE min(public,excluded.public) END,
        mood=excluded.mood,
        ordinal=CASE WHEN selected THEN ordinal ELSE excluded.ordinal END`,
        garden,
        json,
        owner,
      ),
      c.sql("UPDATE installations SET suspended=0 WHERE garden_id=?", garden),
      ...projection(c, garden),
      c.sql(
        "UPDATE installations SET failures=0,lease=NULL,lease_until=0,due_at=? WHERE garden_id=?",
        now() + 14400 + Math.floor(Math.random() * 600),
        garden,
      ),
    ]);
    return true;
  } catch (error) {
    if (error instanceof InactiveInstallation) {
      await c.env.DB.batch([
        current,
        c.sql("DELETE FROM creatures WHERE garden_id=?", garden),
        error.suspended
          ? c.sql(
              "UPDATE installations SET suspended=1,lease=NULL,lease_until=0,due_at=? WHERE garden_id=?",
              now() + 14400,
              garden,
            )
          : c.sql("DELETE FROM installations WHERE garden_id=?", garden),
      ]).catch(() => {});
      return false;
    }
    const due = Math.max(
      now() + Math.min(14400, 300 * 2 ** Math.min(6, binding.failures)),
      error instanceof UpstreamError ? error.retryAt : 0,
    );
    await c.env.DB.batch([
      current,
      c.sql(
        "UPDATE tracked_repos SET mood='unknown' WHERE garden_id=?",
        garden,
      ),
      c.sql("UPDATE creatures SET mood='unknown' WHERE garden_id=?", garden),
      c.sql(
        "UPDATE installations SET failures=failures+1,lease=NULL,lease_until=0,due_at=? WHERE garden_id=?",
        due,
        garden,
      ),
    ]).catch(() => {});
    return false;
  }
}
