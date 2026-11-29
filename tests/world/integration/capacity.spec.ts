import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { localWorld } from "./local-world";

async function workerdPeakRssMiB() {
  const children = execFileSync("ps", ["--ppid", String(process.pid), "-o", "pid=,comm="], { encoding: "utf8" });
  const pid = children.match(/^\s*(\d+)\s+workerd$/m)?.[1];
  expect(pid, "local workerd PID").toBeDefined();
  const status = await readFile(`/proc/${pid}/status`, "utf8");
  const peak = Number(status.match(/^VmHWM:\s+(\d+) kB$/m)?.[1]) / 1024;
  expect(peak).toBeGreaterThan(0);
  return peak;
}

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
      db.prepare(ids + ", slots(j) AS (VALUES(0) UNION ALL SELECT j+1 FROM slots WHERE j<49) " +
        "INSERT INTO creatures SELECT printf('%064x',50*i+j),printf('%032x',i),'unknown',NULL FROM owners,slots"),
      db.prepare(ids + ", targets(k) AS (VALUES(1) UNION ALL SELECT k+1 FROM targets WHERE k<20) " +
        "INSERT INTO waves(day,from_garden,to_garden,from_seed,to_seed) SELECT ?,printf('%032x',i),printf('%032x',(i+k)%50)," +
        "printf('%064x',50*i+k),printf('%064x',50*((i+k)%50)+k) FROM owners,targets").bind(day),
      db.prepare("INSERT INTO credentials VALUES(?,printf('%032x',0),'session',?)")
        .bind(createHash("sha256").update("capacity-fixture").digest("base64url"), Math.floor(world.time / 1000) + 172800)
    ]);
    await world.tomorrow();
    const start = performance.now();
    const first = await world.request("/v1/meadow");
    expect(first.status).toBe(200);
    const meadow = await first.json();
    const rolloverMs = performance.now() - start;
    expect(meadow.bucketCount).toBe(53);
    const active = await world.db();
    expect(await active.prepare("SELECT count(*) n FROM manifest_members").first("n")).toBe(2500);
    const reads: Record<string, number[]> = { meadow: [], inbox: [] };
    for (let i = 0; i < 5; i++) {
      for (const key of ["meadow", "inbox"]) {
        const then = performance.now();
        const response = await world.request(key === "meadow" ? "/v1/meadow?bucket=" + i : "/v1/me/inbox",
          { headers: { Cookie: "session=capacity-fixture" } });
        const data = await response.json();
        reads[key].push(performance.now() - then);
        expect(response.status).toBe(200);
        expect(key === "meadow" ? data.residents.length : data.items.length).toBe(key === "meadow" ? 48 : 20);
      }
    }
    await world.admin("garden-cap", { gardenCap: 51 });
    const join = performance.now();
    const newcomer = await world.login(51);
    // Bucket 9 is the first bucket with 47 residents after the rollover.
    const updated = await world.request("/v1/meadow?bucket=9");
    expect(updated.status).toBe(200);
    const clearing = await updated.json();
    const joinMs = performance.now() - join;
    expect(clearing.day).toBe(meadow.day);
    expect(clearing.residents).toHaveLength(48);
    expect(clearing.residents.at(-1)?.seed).toBe(newcomer.seed);
    expect(clearing.warmPairs.flat()).not.toContain(newcomer.seed);
    expect(await active.prepare("SELECT count(*) n FROM manifest_members").first("n")).toBe(2501);
    const median = (values: number[]) => Math.round(values.sort((a,b) => a-b)[2]);
    const rss = process.platform === "linux" ? await workerdPeakRssMiB() : null;
    console.log("50 owners, 2500 creatures, 1000 waves; first meadow including rollover %d ms; median of five reads: meadow %d ms, inbox %d ms; mid-day join and read %d ms; peak workerd RSS %s MiB",
      Math.round(rolloverMs), median(reads.meadow), median(reads.inbox), Math.round(joinMs), rss?.toFixed(1) ?? "unavailable");
    expect(rolloverMs).toBeLessThanOrEqual(2000);
    if (rss !== null) expect(rss).toBeLessThanOrEqual(512);
  } finally { await world.close(); }
});
