import { test, expect, type BrowserContext } from "@playwright/test";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { localWorld } from "./local-world";
import { previousRelease } from "./prior-release";

type World = Awaited<ReturnType<typeof localWorld>>;
type Owner = Awaited<ReturnType<World["login"]>>;
const seedA = "a".repeat(64), seedB = "b".repeat(64);
async function publish(world: World, owner: Owner, seed: string | null, base = 0) {
  return world.request("/v1/me/snapshot", { method: "PUT", headers: { ...owner.headers, "If-Match": '"' + base + '"' },
    body: JSON.stringify({ schemaVersion: 1, creatures: seed ? [{ seed, mood: "unknown" }] : [] }) });
}
async function profile(ctx: BrowserContext, world: World, owner: Owner) {
  await ctx.addCookies([{ url: world.origin, name: "session", value: owner.cookie.slice("session=".length) }]);
  const page = await ctx.newPage();
  await page.clock.install({ time: new Date(world.time) });
  return page;
}
async function assertRows(world: World, table: string, count: number) {
  const db = await world.db();
  expect(await db.prepare("SELECT count(*) AS n FROM " + table).first("n"), table).toBe(count);
}

test("two-gardens · two real profiles meet, wave and carry the reply into tomorrow", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await localWorld();
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    await world.mode("open");
    const a = await world.login(17), b = await world.login(19);
    expect((await publish(world, a, seedA)).status).toBe(200);
    expect((await publish(world, b, seedB)).status).toBe(200);
    await assertRows(world, "creatures", 2);
    await assertRows(world, "manifest_members", 0);
    await world.tomorrow();
    const alice = await profile(contexts[0], world, a), bob = await profile(contexts[1], world, b);
    await alice.goto(world.origin);
    await expect(alice.getByRole("img")).toHaveCount(2);
    await assertRows(world, "manifest_members", 2);
    await alice.reload();
    await expect(alice.getByRole("img")).toHaveCount(2);
    await alice.locator('figure a[href="/g/' + b.id + '"]').click();
    await alice.getByRole("button", { name: "Visit with a creature" }).click();
    await alice.getByRole("button", { name: "Bring creature here" }).click();
    await expect(alice.getByRole("img")).toHaveCount(2);
    await bob.goto(world.origin + "/owner");
    await expect(bob.getByText("No waves yet.")).toBeVisible();
    await assertRows(world, "waves", 0);
    const wave = alice.getByRole("button", { name: "Wave", exact: true });
    await wave.click();
    await expect(alice.getByText("Wave sent.")).toBeVisible();
    await assertRows(world, "waves", 1);
    await alice.getByRole("button", { name: "Bring creature here" }).click();
    await wave.click();
    await expect(alice.getByText("You already waved to this garden today.")).toBeVisible();
    await assertRows(world, "waves", 1);
    await bob.reload();
    await expect(bob.getByText(/waved to/)).toBeVisible();
    await bob.getByRole("button", { name: "Wave back" }).click();
    await expect(bob.getByText("Wave sent.")).toBeVisible();
    await assertRows(world, "waves", 2);
    await assertRows(world, "manifest_warm", 0);
    await world.tomorrow();
    await alice.goto(world.origin);
    await expect(alice.getByText("A wave from yesterday carries into today.")).toBeVisible();
    const db = await world.db();
    expect((await db.prepare("SELECT seed_lo,seed_hi FROM manifest_warm").all()).results).toEqual([{ seed_lo: seedA, seed_hi: seedB }]);
    await assertRows(world, "waves", 2);
  } finally { await Promise.all(contexts.map(c => c.close())); await world.close(); }
});

test("world-operations · live mode changes, withdrawal and revocation survive a release rollback", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const previous = await previousRelease(info.outputPath("previous"));
  const world = await localWorld();
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    await world.mode("open");
    const a = await world.login(17), b = await world.login(19);
    expect((await publish(world, a, seedA)).status).toBe(200);
    expect((await publish(world, b, seedB)).status).toBe(200);
    await world.tomorrow();
    const alice = await profile(contexts[0], world, a), bob = await profile(contexts[1], world, b);
    const manifest = JSON.parse(await readFile(".world/web/.vite/manifest.json", "utf8"));
    const paths = ["/", "/g/" + a.id, "/" + manifest["index.html"].file, ...manifest["index.html"].css.map(file => "/" + file), "/v1/meadow", "/v1/gardens/" + a.id];
    async function publicStatus(status: number) {
      for (const path of paths) expect((await world.request(path)).status, path).toBe(status);
    }
    await publicStatus(200);
    await alice.goto(world.origin);
    await bob.goto(world.origin + "/g/" + a.id);
    await expect(alice.getByRole("img")).toHaveCount(2);
    await expect(bob.getByRole("img")).toHaveCount(1);
    await world.mode("read_only");
    await publicStatus(200);
    for (const page of [alice,bob]) {
      await page.clock.fastForward(60_000);
      await expect(page.getByText(/Publishing and waves are paused/)).toBeVisible();
    }
    for (const mode of ["read_only", "closed"] as const) {
      if (mode === "closed") {
        await world.mode(mode);
        await publicStatus(503);
        for (const page of [alice,bob]) {
          await page.clock.fastForward(60_000);
          await expect(page.getByText("The shared garden is closed.")).toBeVisible();
          await expect(page.getByRole("img")).toHaveCount(0);
        }
      }
      const write = await publish(world, a, seedB, 1);
      expect(write.status).toBe(503);
      expect(await write.json()).toEqual({ error: { code: mode } });
      const wave = await world.request("/v1/waves", { method: "POST", headers: a.headers,
        body: JSON.stringify({ fromSeed: seedA, toSeed: seedB, toGardenId: b.id, day: new Date(world.time).toISOString().slice(0,10) }) });
      expect(wave.status).toBe(503);
    }
    await alice.goto(world.origin + "/owner");
    alice.once("dialog", dialog => dialog.accept());
    await alice.getByRole("button", { name: "Withdraw garden" }).click();
    await expect(alice.getByRole("link", { name: /Sign in/ })).toBeVisible();
    await bob.goto(world.origin + "/owner");
    await bob.getByRole("button", { name: "Sign out" }).click();
    await expect(bob.getByRole("link", { name: /Sign in/ })).toBeVisible();
    async function checkRemoval() {
      await assertRows(world, "credentials", 0);
      for (const owner of [a,b]) expect((await world.request("/v1/me", { headers: owner.headers })).status).toBe(401);
      const db = await world.db();
      expect(await db.prepare("SELECT seed FROM creatures").all().then(r => r.results)).toEqual([{ seed: seedB }]);
      expect(await db.prepare("SELECT seed FROM manifest_members").all().then(r => r.results)).toEqual([{ seed: seedB }]);
    }
    await checkRemoval();
    await world.rollback(previous);
    await publicStatus(503);
    await checkRemoval();
    await world.mode("open");
    expect((await world.request("/v1/gardens/" + a.id)).status).toBe(404);
    expect((await (await world.request("/v1/meadow")).json()).residents.map(r => r.seed)).toEqual([seedB]);
    await checkRemoval();
  } finally { await Promise.all(contexts.map(c => c.close())); await world.close(); }
});
