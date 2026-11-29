import {
  Context,
  Failure,
  empty,
  fail,
  json,
  guard,
  collision,
  now,
  digest,
  type Owner,
} from "./context";
import {
  decodeSnapshot,
  parseIfMatch,
  type Snapshot,
  type Creature,
} from "../src/world/snapshot";
import { verify } from "./links";

async function read(c: Context, id: string) {
  const [garden, rows] = await c.env.DB.batch<Record<string, unknown>>([
    c.sql("SELECT revision FROM gardens WHERE id=?", id),
    c.sql(
      "SELECT seed,mood,public_repo_id FROM creatures WHERE garden_id=? ORDER BY seed",
      id,
    ),
  ]);
  if (!garden.results[0]) fail("unauthenticated");
  const creatures = rows.results.map(
    (row) =>
      ({
        seed: row.seed,
        mood: row.mood,
        ...(row.public_repo_id === null
          ? {}
          : { publicRepoId: row.public_repo_id }),
      }) as Creature,
  );
  return {
    revision: Number(garden.results[0].revision),
    snapshot: { schemaVersion: 1, creatures } satisfies Snapshot,
  };
}
const reply = (copy: { revision: number; snapshot: Snapshot }) =>
  json(copy, 200, { ETag: '"' + copy.revision + '"' });
export async function publish(c: Context, owner: Owner, day: string) {
  const current = await read(c, owner.id);
  if (c.req.method === "GET") return reply(current);
  const base = parseIfMatch(c.req.headers.get("If-Match"));
  if (base !== current.revision)
    throw new Failure("revision_conflict", current.revision);
  const checks = [
    guard(
      c,
      "EXISTS(SELECT 1 FROM credentials WHERE digest=? AND expires_at>?)",
      owner.digest,
      now(),
    ),
    guard(
      c,
      "EXISTS(SELECT 1 FROM gardens WHERE id=? AND revision=?)",
      owner.id,
      base,
    ),
    guard(c, "(SELECT manifest_day FROM settings)=?", day),
  ];
  let additive = false;
  const start = Math.floor(now() / 3600) * 3600,
    subject = await digest(String(owner.github_id));
  try {
    if (c.req.method === "DELETE") {
      await c.env.DB.batch<Record<string, unknown>>([
        ...checks,
        c.sql("DELETE FROM gardens WHERE id=?", owner.id),
      ]);
      return empty();
    }
    const snapshot = decodeSnapshot(
      await c.bytes(),
      c.req.headers.get("content-encoding"),
    );
    if (JSON.stringify(snapshot) === JSON.stringify(current.snapshot)) {
      await c.env.DB.batch(checks);
      return reply(current);
    }
    const prior = new Map(current.snapshot.creatures.map((r) => [r.seed, r]));
    const ids: number[] = [];
    for (const r of snapshot.creatures) {
      const old = prior.get(r.seed);
      if (!old || (r.mood !== old.mood && r.mood !== "unknown"))
        additive = true;
      if (r.publicRepoId && r.publicRepoId !== old?.publicRepoId) {
        ids.push(r.publicRepoId);
        additive = true;
      }
    }
    if (additive) {
      const mode = await c.mode();
      if (mode !== "open") fail(mode);
      checks.push(
        guard(c, "(SELECT mode FROM settings)='open'"),
        guard(
          c,
          "COALESCE((SELECT count FROM limits WHERE subject_digest=? AND action='publish' AND window_start=?),0)<10",
          subject,
          start,
        ),
        c.sql(
          "INSERT INTO limits VALUES(?,'publish',?,1) ON CONFLICT DO UPDATE SET count=count+1",
          subject,
          start,
        ),
      );
    }
    await verify(c, owner, ids);
    const seeds = JSON.stringify(snapshot.creatures.map((r) => r.seed));
    checks.push(
      c.sql(
        "DELETE FROM creatures WHERE garden_id=? AND seed NOT IN(SELECT value FROM json_each(?))",
        owner.id,
        seeds,
      ),
      c.sql(
        "UPDATE creatures SET public_repo_id=NULL WHERE garden_id=?",
        owner.id,
      ),
    );
    for (const r of snapshot.creatures) {
      checks.push(
        guard(
          c,
          "NOT EXISTS(SELECT 1 FROM creatures WHERE seed=? AND garden_id!=?)",
          r.seed,
          owner.id,
        ),
        c.sql(
          "INSERT INTO creatures VALUES(?,?,?,?) ON CONFLICT(seed) DO UPDATE SET mood=excluded.mood,public_repo_id=excluded.public_repo_id",
          r.seed,
          owner.id,
          r.mood,
          r.publicRepoId ?? null,
        ),
      );
    }
    await c.env.DB.batch<Record<string, unknown>>([
      ...checks,
      c.sql("UPDATE gardens SET revision=revision+1 WHERE id=?", owner.id),
    ]);
    return reply({ revision: base + 1, snapshot });
  } catch (e) {
    if (!collision(e)) throw e;
    if (!(await c.viewer())) fail("unauthenticated");
    const fresh = await read(c, owner.id);
    if (base !== fresh.revision)
      throw new Failure("revision_conflict", fresh.revision);
    if (
      (await c
        .sql("SELECT manifest_day FROM settings")
        .first("manifest_day")) !== day
    )
      fail("day_changed");
    const mode = await c.mode();
    if (additive && mode !== "open") fail(mode);
    if (
      additive &&
      Number(
        await c
          .sql(
            "SELECT count FROM limits WHERE subject_digest=? AND action='publish' AND window_start=?",
            subject,
            start,
          )
          .first("count"),
      ) >= 10
    )
      throw new Failure("rate_limited", undefined, start + 3600 - now());
    fail("seed_unavailable");
  }
}
