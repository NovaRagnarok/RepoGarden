import {
  Context,
  Failure,
  digest,
  empty,
  fail,
  json,
  now,
  visible,
  type Owner,
} from "./context";
import { isGardenId } from "../src/world/http";
export async function social(c: Context, o: Owner, day: string) {
  const { pathname: path } = c.url,
    method = c.req.method;
  if (path === "/v1/waves" && method === "POST") {
    const wave = await c.body("POST /v1/waves", "invalid_target");
    if (wave.day !== day) fail("day_changed");
    if (wave.toGardenId === o.id) fail("invalid_target");
    const start = Date.parse(day) / 1000,
      subject = await digest(String(o.github_id)),
      direction = await digest(o.id + "/" + wave.toGardenId);
    const allowed = `EXISTS(SELECT 1 FROM creatures a JOIN gardens ga ON ga.id=a.garden_id,creatures b JOIN gardens gb ON gb.id=b.garden_id
   WHERE a.seed=?1 AND ga.id=?2 AND b.seed=?3 AND gb.id=?4 AND ga.hidden=0 AND gb.hidden=0 AND ${visible("gb.id", "ga.id")})`;
    const endpoints = [wave.fromSeed, o.id, wave.toSeed, wave.toGardenId];
    const receipt =
      "SELECT count FROM limits WHERE subject_digest=? AND action='recipient' AND window_start=?";
    const result = await c.env.DB.batch<Record<string, unknown>>([
      c.sql(
        "SELECT mode,manifest_day," + allowed + " allowed FROM settings",
        ...endpoints,
      ),
      c.sql(
        `INSERT INTO waves(day,from_seed,from_garden,to_seed,to_garden) SELECT ?5,?1,?2,?3,?4 FROM settings
    WHERE mode='open' AND manifest_day=?5 AND ${allowed}
    AND NOT EXISTS(SELECT 1 FROM limits WHERE subject_digest=?6 AND action='recipient' AND window_start=?7)
    AND COALESCE((SELECT count FROM limits WHERE subject_digest=?8 AND action='wave' AND window_start=?7),0)<20 RETURNING id`,
        ...endpoints,
        day,
        direction,
        start,
        subject,
      ),
      c.sql(
        "INSERT INTO limits SELECT ?,'recipient',?,last_insert_rowid() WHERE changes()=1",
        direction,
        start,
      ),
      c.sql(
        "INSERT INTO limits SELECT ?,'wave',?,1 WHERE changes()=1 ON CONFLICT DO UPDATE SET count=count+1",
        subject,
        start,
      ),
      c.sql(receipt, direction, start),
    ]);
    const state = result[0].results[0];
    if (state.mode === "closed" || state.mode === "read_only") fail(state.mode);
    if (state.manifest_day !== day) fail("day_changed");
    if (!state.allowed) fail("not_found");
    if (!result[4].results[0])
      throw new Failure("rate_limited", undefined, start + 86400 - now());
    return json(
      { waveId: result[4].results[0].count, day },
      result[1].results.length ? 201 : 200,
    );
  }
  if (path === "/v1/me/inbox" && method === "GET") {
    if ((await c.mode()) === "closed") fail("closed");
    const raw = c.url.searchParams.get("before"),
      before = Number(raw);
    if (
      raw !== null &&
      (!/^\d+$/.test(raw) || !Number.isSafeInteger(before) || before < 1)
    )
      fail("invalid_request");
    const { results } = await c
      .sql(
        `SELECT w.id waveId,w.day,w.from_garden fromGardenId,w.from_seed fromSeed,w.to_seed toSeed FROM waves w
   JOIN gardens sender ON sender.id=w.from_garden JOIN gardens recipient ON recipient.id=w.to_garden WHERE to_garden=?1 AND (?2 IS NULL OR w.id<?2)
   AND sender.hidden=0 AND recipient.hidden=0 AND ${visible("from_garden", "to_garden")} ORDER BY w.id DESC LIMIT 21`,
        o.id,
        raw === null ? null : before,
      )
      .all();
    return json({
      items: results.slice(0, 20),
      nextBefore: results.length > 20 ? results[19].waveId : null,
    });
  }
  const target = path.match(/^\/v1\/me\/blocks\/([^/]+)$/)?.[1];
  if (target && ["PUT", "DELETE"].includes(method)) {
    if (!isGardenId(target) || target === o.id) fail("invalid_target");
    if ((await c.mode()) === "closed") fail("closed");
    if (method === "DELETE")
      await c
        .sql("DELETE FROM blocks WHERE blocker=? AND blocked=?", o.id, target)
        .run();
    else
      await c
        .sql(
          "INSERT OR IGNORE INTO blocks SELECT ?,id FROM gardens WHERE id=? AND (SELECT mode FROM settings)!='closed'",
          o.id,
          target,
        )
        .run();
    return empty();
  }
  if (path === "/v1/reports" && method === "POST") {
    const { gardenId, reason } = await c.body(
      "POST /v1/reports",
      "invalid_target",
    );
    if ((await c.mode()) === "closed") fail("closed");
    if (gardenId === o.id) fail("invalid_target");
    await c.limit(o.id, "report", 86400, 10);
    const res = await c
      .sql(
        "INSERT INTO reports(reporter,target,reason,created_at) SELECT ?,id,?,? FROM gardens WHERE id=? AND (SELECT mode FROM settings)!='closed' ON CONFLICT DO NOTHING",
        o.id,
        reason,
        now(),
        gardenId,
      )
      .run();
    if (
      !res.meta.changes &&
      !(await c
        .sql(
          "SELECT id FROM reports WHERE reporter=? AND target=? AND reason=?",
          o.id,
          gardenId,
          reason,
        )
        .first())
    )
      fail("invalid_target");
    return json({ received: true }, 202);
  }
  fail("not_found");
}
