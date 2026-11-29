import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { localWorld } from "./local-world";

test("rollover measurement · 50 full gardens with 20 daily waves per owner", async () => {
  test.setTimeout(120_000);
  const world = await localWorld();
  try {
    await world.mode("open");
    const db = await world.db();
    const day = new Date(world.time).toISOString().slice(0, 10);
    const ids = "WITH RECURSIVE owners(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM owners WHERE i<49)";
    await db.batch([
      db.prepare(ids + " INSERT INTO gardens(id,github_id) SELECT printf('%032x',i),i+1 FROM owners"),
      db.prepare(ids + ", slots(j) AS (VALUES(0) UNION ALL SELECT j+1 FROM slots WHERE j<9) " +
        "INSERT INTO creatures SELECT printf('%064x',10*i+j),printf('%032x',i),'unknown',NULL FROM owners,slots"),
      db.prepare(ids + ", targets(k) AS (VALUES(1) UNION ALL SELECT k+1 FROM targets WHERE k<20) " +
        "INSERT INTO waves(day,from_garden,to_garden,from_seed,to_seed) SELECT ?,printf('%032x',i),printf('%032x',(i+k)%50)," +
        "printf('%064x',10*i+k%10),printf('%064x',10*((i+k)%50)+k%10) FROM owners,targets").bind(day),
      db.prepare("INSERT INTO credentials VALUES(?,printf('%032x',0),'cli',?)")
        .bind(createHash("sha256").update("capacity-fixture").digest("base64url"), Math.floor(world.time / 1000) + 172800)
    ]);
    await world.tomorrow();
    const start = performance.now();
    const first = await world.request("/v1/meadow");
    expect(first.status).toBe(200);
    const meadow = await first.json();
    const rolloverMs = performance.now() - start;
    expect(meadow.bucketCount).toBe(11);
    expect(await (await world.db()).prepare("SELECT count(*) n FROM manifest_members").first("n")).toBe(500);
    const reads: Record<string, number[]> = { meadow: [], inbox: [] };
    for (let i = 0; i < 5; i++) {
      for (const key of ["meadow", "inbox"]) {
        const then = performance.now();
        const response = await world.request(key === "meadow" ? "/v1/meadow?bucket=" + i : "/v1/me/inbox",
          { headers: { Authorization: "Bearer capacity-fixture" } });
        const data = await response.json();
        reads[key].push(performance.now() - then);
        expect(response.status).toBe(200);
        expect(key === "meadow" ? data.residents.length : data.items.length).toBe(key === "meadow" ? 46 : 20);
      }
    }
    const median = (values: number[]) => Math.round(values.sort((a,b) => a-b)[2]);
    console.log("50 owners, 500 creatures, 1000 waves; first meadow including rollover %d ms; median of five reads: meadow %d ms, inbox %d ms",
      Math.round(rolloverMs), median(reads.meadow), median(reads.inbox));
  } finally { await world.close(); }
});
