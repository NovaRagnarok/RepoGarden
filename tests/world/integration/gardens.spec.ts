import {repo} from "../github-fixture";
import { test, expect, type BrowserContext } from "@playwright/test";
import { readFile,readdir } from "node:fs/promises";
import { localWorld } from "./local-world";
import { previousRelease } from "./prior-release";
import { worldName } from "../../../src/world";

type World = Awaited<ReturnType<typeof localWorld>>;
type Owner = Awaited<ReturnType<World["login"]>>;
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
    const [seedA,seedB]=[a.seed,b.seed].sort();
    await assertRows(world, "creatures", 2);
    await assertRows(world, "manifest_members", 2);
    await world.tomorrow();
    const alice = await profile(contexts[0], world, a), bob = await profile(contexts[1], world, b);
    await alice.goto(world.origin);
    await expect(alice.getByRole("img")).toHaveCount(2);
    await assertRows(world, "manifest_members", 2);
    await alice.reload();
    await expect(alice.getByRole("img")).toHaveCount(2);
    await alice.locator(".habitat-stage").getByRole("button", { name: worldName(b.seed) }).focus();
    await alice.locator('.habitat-card a[href="/g/' + b.id + '"]').click();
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
    await alice.locator(".habitat-stage").getByRole("button", { name: worldName(b.seed) }).focus();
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
    const seedA=a.seed,seedB=b.seed;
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
      const wave = await world.request("/v1/waves", { method: "POST", headers: a.headers,
        body: JSON.stringify({ fromSeed: seedA, toSeed: seedB, toGardenId: b.id, day: new Date(world.time).toISOString().slice(0,10) }) });
      expect(wave.status).toBe(503);
    }
    await alice.goto(world.origin + "/owner");
    alice.once("dialog", dialog => dialog.accept());
    await alice.getByRole("button", { name: "Withdraw garden" }).click();
    await expect(alice.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
    await bob.goto(world.origin + "/owner");
    await bob.getByRole("button", { name: "Sign out" }).click();
    await expect(bob.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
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

test("owner connects and a signed-out visitor sees public and private creatures before midnight",async({browser})=>{
  const world=await localWorld();
  const ownerContext=await browser.newContext(),visitorContext=await browser.newContext();
  try{
    await world.mode("open");
    let name="sprout";
    const selected=()=>[repo(17,17),repo(17,18,true)];
    world.provider.stub.repositories=selected;
    world.provider.stub.publicRepo=id=>({...repo(17,id),full_name:"fixture/"+name,html_url:"https://github.com/fixture/"+name});
    await world.admin("invites/17");
    const alice=await ownerContext.newPage();
    await ownerContext.route(world.origin+"/auth/github/start",async route=>{
      const start=await route.fetch({maxRedirects:0});
      expect(start.status()).toBe(302);
      const authorize=new URL(start.headers()["location"]);
      expect(authorize.origin+authorize.pathname).toBe("https://github.com/login/oauth/authorize");
      await route.fulfill({response:start,status:303,headers:{...start.headers(),location:world.origin+world.authorize(authorize,17)}});
    });
    await alice.goto(world.origin+"/owner");
    await alice.getByRole("button",{name:"Continue with GitHub"}).click();
    await expect(alice.getByText("Two creatures are in your public garden.")).toBeVisible();
    const scene = alice.locator("habitat-scene");
    await expect(scene.locator("world-portrait")).toHaveCount(2);
    await expect(scene.getByText("PRIVATE_SENTINEL", { exact: true })).toBeVisible();
    await expect(scene.getByText("In your public garden", { exact: true })).toHaveCount(2);
    const settingsUrl = "https://github.com/settings/installations/117";
    const settings = alice.getByRole("link", { name: "Change repositories on GitHub" });
    await expect(settings).toHaveAttribute("href", settingsUrl);
    await ownerContext.route(settingsUrl, route => route.fulfill({ body: "" }), { times: 1 });
    await settings.click();
    await expect(alice).toHaveURL(settingsUrl);
    await alice.goBack();
    const page=await visitorContext.newPage();
    const publicLink = alice.getByRole("link", { name: "View public garden" });
    const gardenUrl = world.origin + await publicLink.getAttribute("href");
    await publicLink.click();
    await expect(alice).toHaveURL(gardenUrl);
    await alice.goBack();
    await page.goto(gardenUrl);
    await expect(page.getByRole("img")).toHaveCount(2);
    await page.locator(".habitat-stage").getByRole("button",{name:"sprout",exact:true}).focus();
    const links=page.getByRole("link",{name:"View on GitHub"});
    await expect(links).toHaveCount(1);
    const resolver=await links.getAttribute("href");
    expect((await world.request(resolver!)).headers.get("location")).toBe("https://github.com/fixture/sprout");
    const publicCard = page.locator(".habitat-card");
    const visitorPrivate = page.locator('.habitat-actor:not([aria-label="sprout"])');
    const privatePublicSeed = (await visitorPrivate.locator("world-portrait").getAttribute("data-seed"))!;
    await visitorPrivate.focus();
    await expect(publicCard.locator("strong")).toHaveText(worldName(privatePublicSeed));
    await expect(links).toHaveCount(0);
    name="renamed";await page.reload();
    await expect(page.locator(".habitat-stage").getByRole("button",{name:"renamed",exact:true})).toBeVisible();
    await page.goto(world.origin);
    await expect(page.getByRole("img")).toHaveCount(2);
    const privateRow = scene.getByRole("listitem").filter({ hasText: "PRIVATE_SENTINEL" });
    const privateSeed = (await scene.locator(".habitat-stage").getByRole("button", { name: "PRIVATE_SENTINEL" }).locator("world-portrait").getAttribute("data-seed"))!;
    world.provider.stub.failPage = 1;
    await alice.reload();
    await expect(alice.getByText("Couldn't load repository names from GitHub.")).toBeVisible();
    await expect(scene.getByRole("button", { name: worldName(privateSeed), exact: true })).toBeVisible();
    await expect(scene.locator("world-portrait")).toHaveCount(2);
    world.provider.stub.failPage = 0;
    await alice.reload();
    await expect(privateRow).toBeVisible();
    const privateActor = scene.locator(".habitat-stage").getByRole("button", { name: "PRIVATE_SENTINEL", exact: true });
    await privateRow.getByRole("button").press("Enter");
    await alice.locator(".habitat-card").getByRole("button",{name:"Hide",exact:true}).click();
    await expect(privateActor).toHaveAttribute("data-state", "hidden");
    await privateActor.focus();
    await expect(alice.getByRole("button",{name:"Unhide"})).toHaveCount(1);
    await expect(privateRow.getByText("Hidden", { exact: true })).toBeVisible();
    await expect(scene.locator("world-portrait")).toHaveCount(2);
    await page.goto(gardenUrl);await expect(page.getByRole("img")).toHaveCount(1);
    await page.goto(world.origin);await expect(page.getByRole("img")).toHaveCount(1);
    await alice.getByRole("button",{name:"Unhide"}).click();
    await expect(privateActor).toHaveAttribute("data-state", "public");
    await expect(scene.getByText("In your public garden", { exact: true })).toHaveCount(2);
    await page.reload();await expect(page.getByRole("img")).toHaveCount(2);
    await page.goto(gardenUrl);
    for(const asset of await readdir(".world/web/assets")) {
      const response=await world.request("/assets/"+asset);
      expect((await response.text())+JSON.stringify([...response.headers])).not.toContain("PRIVATE_SENTINEL");
    }
    expect(await page.content()).not.toContain("PRIVATE_SENTINEL");
  }finally{await Promise.all([ownerContext.close(),visitorContext.close()]);await world.close();}
});
