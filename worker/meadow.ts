import { Context, collision, fail, guard, json, now, visible } from "./context";
import { joinCreatureStage } from "./inventory";
import {
  buildBuckets,
  warmPairsForBucket,
  utcDay,
  type Resident,
} from "../src/world/meadow";
export async function rollover(c: Context) {
  const day = utcDay(new Date(now() * 1000));
  let last = await c
    .sql("SELECT manifest_day FROM settings")
    .first<string>("manifest_day");
  if (last && last >= day) return last;
  const prior = utcDay(new Date(Date.parse(day) - 86400000));
  const roster =
    "SELECT g.id gardenId,c.seed,c.mood FROM creatures c JOIN gardens g ON g.id=c.garden_id WHERE hidden=0 ORDER BY seed";
  const history =
    "SELECT day,from_seed fromSeed,to_seed toSeed FROM waves WHERE day=? ORDER BY id";
  // Compare the exact input sets in the swap transaction to catch in-flight previous-day mutations.
  for (;;) {
    const [residents, waves] = await c.env.DB.batch<Record<string, unknown>>([
      c.sql(roster),
      c.sql(history, prior),
    ]);
    const buckets = await buildBuckets(
      day,
      residents.results as unknown as Resident[],
    );
    const batch = [
      guard(c, "(SELECT manifest_day FROM settings) IS ?", last),
      guard(
        c,
        `(SELECT json_group_array(json_object('gardenId',gardenId,'seed',seed,'mood',mood)) FROM (${roster}))=?`,
        JSON.stringify(
          residents.results.map(({ gardenId, seed, mood }) => ({
            gardenId,
            seed,
            mood,
          })),
        ),
      ),
      guard(
        c,
        `(SELECT json_group_array(json_object('day',day,'fromSeed',fromSeed,'toSeed',toSeed)) FROM (${history}))=?`,
        prior,
        JSON.stringify(
          waves.results.map(({ day, fromSeed, toSeed }) => ({
            day,
            fromSeed,
            toSeed,
          })),
        ),
      ),
      c.sql("DELETE FROM manifest_members"),
      c.sql("DELETE FROM manifest_warm"),
    ];
    for (const [i, bucket] of buckets.entries()) {
      batch.push(
        c.sql(
          "INSERT INTO manifest_members SELECT ?,?,key,value->>'gardenId',value->>'seed',value->>'mood' FROM json_each(?)",
          day,
          i,
          JSON.stringify(bucket),
        ),
      );
      const pairs = warmPairsForBucket(
        day,
        bucket,
        waves.results as unknown as {
          day: string;
          fromSeed: string;
          toSeed: string;
        }[],
      );
      batch.push(
        c.sql(
          "INSERT INTO manifest_warm SELECT ?,value->>0,value->>1 FROM json_each(?)",
          day,
          JSON.stringify(pairs),
        ),
      );
    }
    batch.push(
      c.sql(
        "UPDATE settings SET manifest_day=?, manifest_bucket_count=?",
        day,
        buckets.length,
      ),
      c.sql("DELETE FROM limits WHERE window_start<?", now() - 86400),
    );
    for (const table of ["credentials", "install_intents", "authorization_changes"])
      batch.push(c.sql("DELETE FROM " + table + " WHERE expires_at<=?", now()));
    try {
      await c.env.DB.batch(batch);
      return day;
    } catch (e) {
      if (!collision(e)) throw e;
      const active = await c
        .sql("SELECT manifest_day FROM settings")
        .first<string>("manifest_day");
      if (active && active >= day) return active;
      last = active;
    }
  }
}
export async function meadow(
  c: Context,
  day: string,
  viewer: string | null,
): Promise<Response> {
  const raw = c.url.searchParams.get("bucket") ?? "0",
    bucket = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(bucket))
    fail("invalid_request");
  const [count, slots, warm] = await c.env.DB.batch<Record<string, unknown>>([
    c.sql(
      `SELECT manifest_day, manifest_bucket_count,
       CASE WHEN manifest_bucket_count > 1 THEN (
         SELECT avg(m.mood = 'active') FROM manifest_members m
         WHERE m.day = manifest_day AND m.mood != 'unknown' AND ${visible("m.garden_id", "?1")}
       ) END AS active_share FROM settings WHERE id=1`,
      viewer,
    ),
    c.sql(
      `SELECT m.garden_id gardenId,m.seed,m.mood,maturity.stage
       FROM manifest_members m ${joinCreatureStage("m.seed")}
       WHERE m.day=?1 AND m.bucket=?2 AND ${visible("m.garden_id", "?3")} ORDER BY m.slot`,
      day,
      bucket,
      viewer,
    ),
    c.sql(
      "SELECT seed_lo,seed_hi FROM manifest_members m JOIN manifest_warm w ON w.day=m.day AND w.seed_lo=m.seed WHERE m.day=? AND m.bucket=? ORDER BY seed_lo,seed_hi",
      day,
      bucket,
    ),
  ]);
  const active = count.results[0];
  if (typeof active.manifest_day === "string" && active.manifest_day !== day)
    return meadow(c, active.manifest_day, viewer);
  const bucketCount = Number(active.manifest_bucket_count);
  if (bucket >= Math.max(1, bucketCount)) fail("not_found");
  const seeds = new Set(slots.results.map((r) => r.seed));
  return json({
    day,
    bucket,
    bucketCount,
    ...(bucketCount > 1 ? { activeShare: active.active_share } : {}),
    version: 1,
    residents: slots.results,
    warmPairs: warm.results
      .filter((p) => seeds.has(p.seed_lo) && seeds.has(p.seed_hi))
      .map((p) => [p.seed_lo, p.seed_hi]),
  });
}
