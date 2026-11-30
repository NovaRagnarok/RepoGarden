import { githubSeed } from "../src/world/seed";
import { PUBLIC_GARDEN_CAP, type Stage } from "../src/world/http";
import { isRepoId } from "../src/world/snapshot";
import { accountEligible, collision, Context, fail, guard, now, token } from "./context";
import {
  installationToken,
  pages,
  UpstreamError,
  InactiveInstallation,
  contributorStats,
  github,
  isCount,
  tagCount,
} from "./github";
import { maturityScore, stageForScore } from "./maturity";

// Public reads already apply their own visibility rules to the creature seed.
export const joinCreatureStage = (seed: string) =>
  `LEFT JOIN tracked_repos maturity ON maturity.seed=${seed}`;

export function projection(c: Context, garden: string) {
  const eligible =
    `SELECT r.seed FROM tracked_repos r JOIN installations i USING(garden_id)
    JOIN gardens g ON g.id=r.garden_id WHERE r.garden_id=? AND r.selected AND NOT r.hidden
    AND i.suspended=0 AND ${accountEligible("g.github_id")} ORDER BY r.ordinal,r.repo_id LIMIT ?`;
  return [
    c.sql(
      `DELETE FROM creatures WHERE garden_id=? AND seed NOT IN (${eligible})`,
      garden,
      garden,
      PUBLIC_GARDEN_CAP,
    ),
    c.sql(
      `INSERT INTO creatures(seed,garden_id,mood,public_repo_id)
      SELECT seed,garden_id,mood,CASE WHEN public THEN repo_id END FROM tracked_repos
      WHERE seed IN (${eligible}) AND (EXISTS(SELECT 1 FROM creatures c WHERE c.seed=tracked_repos.seed)
      OR (SELECT mode FROM settings)='open') ON CONFLICT(seed) DO UPDATE SET mood=excluded.mood,public_repo_id=excluded.public_repo_id`,
      garden,
      PUBLIC_GARDEN_CAP,
    ),
  ];
}
interface Row {
  id: number;
  pushed: number;
  public: boolean;
  name: string | null;
  slug: string | null;
  createdAt: number;
  starsAndForks: number | null;
}

function createdAt(value: unknown) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  const canonical = new Date(time).toJSON();
  return canonical === value || canonical?.replace(".000Z", "Z") === value ? time : NaN;
}

export async function installationRepositories(c: Context, id: number, owner: number) {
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
        name: typeof r.name === "string" && r.name ? r.name : null,
        slug: typeof r.full_name === "string" &&
          /^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(r.full_name) &&
          !r.full_name.endsWith("/.") && !r.full_name.endsWith("/..")
          ? r.full_name : null,
        createdAt: createdAt(r.created_at),
        starsAndForks: isCount(r.stargazers_count) && isCount(r.forks_count)
          ? r.stargazers_count + r.forks_count : null,
      });
    }
  }
  if (count !== repos.size) fail("upstream_unavailable");
  return { repos, bearer };
}

type Binding = { garden_id: string; installation_id: number; generation: number };
const daySeconds = 86400;
const batchSize = 4;

async function enrich(
  c: Context,
  binding: Binding,
  inventory: string,
  bearer: string,
  repos: Map<number, Row>,
  observedAt: number,
) {
  const passDeadline = now() + 15;
  const eligible = [...repos.values()].filter(
    (r) => r.slug && r.createdAt <= observedAt && r.starsAndForks !== null,
  );
  if (!eligible.length) return;
  const { garden_id: garden, installation_id: installation, generation } = binding;
  const current = `EXISTS(SELECT 1 FROM installations i
    WHERE i.garden_id=tracked_repos.garden_id AND i.installation_id=? AND i.generation=?
      AND i.enrichment_inventory=? AND i.suspended=0 AND i.enrichment_due_at<=?)`;
  const values = () => [installation, generation, inventory, now()];
  const { results } = await c.sql(
    `SELECT repo_id FROM tracked_repos WHERE garden_id=? AND selected
      AND enrichment_due_at<=? AND ${current}
      AND repo_id IN (SELECT value FROM json_each(?))
      ORDER BY enrichment_due_at,repo_id LIMIT ?`,
    garden, now(), ...values(), JSON.stringify(eligible.map((r) => r.id)), batchSize,
  ).all<{ repo_id: number }>();

  for (const { repo_id: id } of results) {
    const row = repos.get(id)!;
    const attempt = token();
    const claimedAt = now();
    if (claimedAt >= passDeadline) return;
    // A fixed reservation length keeps due time in attempt order even
    // when the pass ends before this claim's dispatch window does.
    const claimDeadline = claimedAt + 12;
    const deadline = Math.min(passDeadline, claimDeadline);
    const claimed = await c.sql(
      `UPDATE tracked_repos SET enrichment_attempt=?,enrichment_due_at=?
        WHERE garden_id=? AND repo_id=? AND selected AND enrichment_due_at<=?
          AND ${current} RETURNING repo_id`,
      attempt, claimDeadline + daySeconds, garden, id, claimedAt, ...values(),
    ).first();
    if (!claimed || now() >= deadline) continue;

    const ownsAttempt = "garden_id=? AND repo_id=? AND enrichment_attempt=?";
    const key = [garden, id, attempt];
    const dispatch = (endpoint: string) => github(
      `https://api.github.com/repos/${row.slug}/${endpoint}`,
      {
        headers: { Authorization: "Bearer " + bearer },
        signal: AbortSignal.timeout(Math.min(10000, (deadline - now()) * 1000)),
      },
    );
    let stage: Stage;
    try {
      const stats = await contributorStats(await dispatch("stats/contributors"));
      if (!stats || now() >= deadline) continue;
      const canDispatchTags = await c.sql(
        `SELECT 1 FROM tracked_repos WHERE ${ownsAttempt} AND selected AND ${current}`,
        ...key, ...values(),
      ).first();
      if (!canDispatchTags || now() >= deadline) continue;
      const tags = await tagCount(await dispatch("tags?per_page=10"));
      if (tags === null) continue;
      stage = stageForScore(maturityScore({
        ...stats,
        tags,
        ageDays: Math.floor((observedAt - row.createdAt) / (daySeconds * 1000)),
        starsAndForks: row.starsAndForks!,
      }));
    } catch (error) {
      if (error instanceof UpstreamError && [403, 429].includes(error.status)) {
        // A newer inventory can invalidate the reading while the request is in
        // flight. Keep the limit for this installation if the attempt survived.
        await c.sql(
          `UPDATE installations SET enrichment_due_at=max(enrichment_due_at,?)
            WHERE garden_id=? AND installation_id=?
              AND EXISTS(SELECT 1 FROM tracked_repos WHERE ${ownsAttempt})`,
          error.retryAt || now() + 300, garden, installation, ...key,
        ).run();
        return;
      }
      continue;
    }
    await c.sql(
      `UPDATE tracked_repos SET stage=?,highest_stage=?,stage_reached_at=?,
         seen_stage=CASE WHEN highest_stage IS NULL THEN ? ELSE seen_stage END
       WHERE ${ownsAttempt} AND selected
         AND (highest_stage IS NULL OR highest_stage<?) AND ${current}`,
      stage, stage, now(), stage, ...key, stage, ...values(),
    ).run();
  }
}

export async function sync(
  c: Context,
  target: string | number,
  includeSuspended = false,
): Promise<boolean> {
  const lease = token();
  const eligibility =
    typeof target === "string"
      ? "garden_id=? AND (failures=0 OR due_at<=?)"
      : "installation_id=? AND due_at<=?" +
        (includeSuspended ? "" : " AND suspended<>1");
  const binding = await c
    .sql(
      `UPDATE installations SET lease=?, lease_until=? WHERE ${eligibility}
      AND lease_until<=? RETURNING garden_id,installation_id,generation,failures`,
      lease,
      now() + 120,
      target,
      now(),
      now(),
    )
    .first<Binding & { failures: number }>();
  if (!binding) return false;
  const garden = binding.garden_id;
  const current = guard(
    c,
    `EXISTS(SELECT 1 FROM installations i JOIN gardens g ON g.id=i.garden_id
    WHERE i.garden_id=? AND i.lease=? AND i.generation=? AND ${accountEligible("g.github_id")})`,
    garden,
    lease,
    binding.generation,
  );
  let source: Awaited<ReturnType<typeof installationRepositories>>;
  let observedAt: number;
  try {
    const owner = await c
      .sql("SELECT github_id FROM gardens WHERE id=?", garden)
      .first<number>("github_id");
    if (!owner) fail("forbidden");
    source = await installationRepositories(c, binding.installation_id, owner);
    observedAt = Date.now();
    const rows = [...source.repos.values()].sort((a, b) => b.pushed - a.pushed || a.id - b.id);
    const records = await Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        seed: await githubSeed(c.env.CREATURE_SEED_SECRET, garden, r.id),
        pub: Number(r.public),
        mood: !r.pushed
          ? "unknown"
          : observedAt - r.pushed <= 7 * 86400000
            ? "active"
            : "resting",
      })),
    );
    const json = JSON.stringify(records);
    await c.env.DB.batch([
      current,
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
          ((SELECT mode FROM settings)='open' OR EXISTS(SELECT 1 FROM tracked_repos WHERE garden_id=?1 AND repo_id=value->>'$.id' AND selected))
        ON CONFLICT(garden_id,repo_id) DO UPDATE SET selected=1,
        public=CASE WHEN (SELECT mode FROM settings)='open' THEN excluded.public ELSE min(public,excluded.public) END,
        mood=excluded.mood,
        ordinal=CASE WHEN selected THEN ordinal ELSE excluded.ordinal END`,
        garden,
        json,
      ),
      c.sql("UPDATE installations SET suspended=0 WHERE garden_id=?", garden),
      ...projection(c, garden),
      c.sql(
        "UPDATE installations SET failures=0,lease=NULL,lease_until=0,due_at=?,enrichment_inventory=? WHERE garden_id=?",
        now() + 14400 + Math.floor(Math.random() * 600),
        lease,
        garden,
      ),
    ]);
  } catch (error) {
    let retryAt = 0;
    if (error instanceof InactiveInstallation) {
      await c.env.DB.batch([
        current,
        c.sql("DELETE FROM creatures WHERE garden_id=?", garden),
        error.suspended
          ? c.sql(
              "UPDATE installations SET suspended=1,failures=0,lease=NULL,lease_until=0,due_at=? WHERE garden_id=?",
              now() + 14400,
              garden,
            )
          : c.sql("DELETE FROM installations WHERE garden_id=?", garden),
      ]).catch(() => {});
    } else if (!collision(error)) {
      retryAt = Math.max(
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
          retryAt,
          garden,
        ),
      ]).catch(() => {});
    }

    // A webhook may invalidate the result while keeping the lease so no
    // second request starts upstream. Release only our lease and pick up
    // the pending reconciliation if it is still due.
    const released = await c
      .sql(
        `UPDATE installations SET lease=NULL,lease_until=0,
        due_at=max(due_at,?),failures=failures+?
        WHERE garden_id=? AND lease=? AND generation<>?`,
        retryAt,
        Number(retryAt > now()),
        garden,
        lease,
        binding.generation,
      )
      .run();
    return released.meta.changes ? sync(c, binding.installation_id) : false;
  }
  await enrich(c, binding, lease, source.bearer, source.repos, observedAt).catch(() => {});
  return true;
}
