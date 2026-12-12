import type { ResponseBody, Stage } from "../../src/world/http";
import { expect, home, test, worldName, type GardenFixture } from "./browser";

const seed = home.seed;
const ownerUrl = "/owner";
const claim = "POST /v1/me/creatures/" + seed + "/acknowledge-stage";
const name = "Fern notes";
const intro = "Your creatures have a new look.";
const announcement = (stage: string) => name + " reached the " + stage + " stage.";

function garden(world: GardenFixture, inventory: () => ResponseBody<"GET /v1/me">["inventory"], publicGarden = false) {
  world.owners = true;
  world.on("GET /v1/me", () => ({ body: {
    gardenId: home.gardenId, mode: "open", connected: true, retrying: false, publicGarden,
    settingsUrl: null, inventory: inventory(),
  } }));
  world.on("GET /v1/me/repository-names", { body: { available: true, names: [{ seed, name }] } });
  world.on("GET /v1/me/inbox", { body: { items: [], nextBefore: null } });
}

test("Copy badge embeds the selected public creature with its generated name and links to its garden", async ({ page, context, world }) => {
  const hidden = "c".repeat(64);
  const waiting = "d".repeat(64);
  const inventory: ResponseBody<"GET /v1/me">["inventory"] = [
    { seed, state: "public", stage: 2, unseenStage: null },
    { seed: hidden, state: "hidden", stage: 3, unseenStage: null },
    { seed: waiting, state: "waiting", stage: null, unseenStage: null },
  ];
  garden(world, () => inventory, true);
  world.on("GET /g/" + home.gardenId + "/banner.png", { body: "" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(ownerUrl);
  const stage = page.locator(".habitat-stage");
  const copy = page.getByRole("button", { name: "Copy badge" });
  await stage.getByRole("button", { name, exact: true }).focus();
  await copy.click();
  await expect(page.getByRole("status").filter({ hasText: "Markdown copied." })).toBeInViewport({ ratio: 0.95 });
  const gardenUrl = new URL("/g/" + home.gardenId, page.url()).href;
  const markdown = `[![${worldName(seed)}](${gardenUrl}/${seed}/badge.png)](${gardenUrl})`;
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(markdown);
  if (process.env.WORLD_BADGE_SHOTS)
    await stage.screenshot({ path: process.env.WORLD_BADGE_SHOTS + "/owner-copy-badge.png" });

  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined }); });
  await copy.click();
  const manual = page.getByRole("textbox", { name: "Copy the selected Markdown." });
  await expect(manual).toBeFocused();
  await expect(manual).toHaveValue(markdown);
  expect(await manual.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(markdown);
  for (const other of [hidden, waiting]) {
    await stage.getByRole("button", { name: worldName(other), exact: true }).focus();
    await expect(copy).toHaveCount(0);
  }
  garden(world, () => inventory);
  await page.reload();
  await stage.getByRole("button", { name, exact: true }).focus();
  await expect(copy).toHaveCount(0);
});

test("first classification is quiet and the introduction is remembered across reloads", async ({ page, world }) => {
  let stage: Stage | null = null;
  garden(world, () => [{ seed, state: "public", stage, unseenStage: null }]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(ownerUrl);
  await expect(page.getByText(intro, { exact: false })).toBeVisible();
  const actor = page.locator(".habitat-stage").getByRole("button", { name });
  const card = page.locator(".habitat-card");
  await expect(actor.locator("canvas")).toHaveAttribute("data-stage", "3");
  await actor.focus();
  await expect(card.getByText("Unclassified", { exact: true })).toBeVisible();

  stage = 1;
  await page.reload();
  await expect(actor.locator("canvas")).toHaveAttribute("data-stage", "1");
  await actor.focus();
  await expect(card.locator("[aria-current=step]")).toHaveText("Newborn");
  await expect(card.locator(".next-form")).toHaveText("YoungNext");
  await expect(card.locator(".next-form canvas")).toHaveCSS("opacity", "0.46");
  await expect(card.locator(".creature-lineage li")).toHaveCount(2);
  await expect(page.getByText(intro, { exact: false })).toHaveCount(0);
  await expect(page.getByRole("log")).toBeEmpty();
  expect(world.calls.filter(r => r.method() === "POST")).toHaveLength(0);
});

test("two tabs claim a multi-stage jump once before the family effect", async ({ page, context, world }) => {
  let unseen: Stage | null = 4;
  garden(world, () => [{ seed, state: "public", stage: 4, unseenStage: unseen }]);
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let attempts = 0;
  world.on(claim, async request => {
    expect(request.postDataJSON()).toEqual({ stage: 4 });
    if (++attempts === 2) arrived.resolve();
    await release.promise;
    const acknowledged = unseen === 4;
    if (acknowledged) unseen = null;
    return { body: { acknowledged } };
  });
  const other = await context.newPage();
  try {
    await Promise.all([page.goto(ownerUrl), other.goto(ownerUrl)]);
    await arrived.promise;
    for (const tab of [page, other]) {
      await expect(tab.getByRole("log")).toBeEmpty();
      await expect(tab.locator(".evolution-sparks")).toHaveCount(0);
    }
    release.resolve();
    await expect.poll(async () =>
      await page.getByText(announcement("elder"), { exact: true }).count() +
      await other.getByText(announcement("elder"), { exact: true }).count()).toBe(1);
    const winner = await page.getByText(announcement("elder"), { exact: true }).count() ? page : other;
    const loser = winner === page ? other : page;
    await expect(winner.locator("world-portrait[data-family] .evolution-sparks")).toBeVisible();
    const shots = process.env.WORLD_GROWTH_SHOTS;
    if (shots) {
      await winner.waitForTimeout(260);
      await winner.locator(".habitat-stage").screenshot({ path: shots + "/evolution.png" });
    }
    await expect(loser.locator(".evolution-sparks")).toHaveCount(0);
    await expect(winner.locator(".evolution-sparks")).toHaveCount(0);
    await winner.reload();
    const actor = winner.locator(".habitat-stage").getByRole("button", { name });
    await actor.focus();
    await expect(winner.locator(".creature-lineage li")).toHaveCount(4);
    await expect(winner.locator(".creature-lineage [aria-current=step]")).toHaveText("Elder");
    await expect(winner.locator(".next-form")).toHaveCount(0);
    await expect(winner.getByRole("log")).toBeEmpty();
    expect(attempts).toBe(2);
  } finally {
    release.resolve();
    await other.close();
  }
});

test("a stale owner page cannot claim a newer stage and reduced motion announces the current claim", async ({ page, world }) => {
  let stage: Stage = 2;
  let seen: Stage = 1;
  const requests: Stage[] = [];
  garden(world, () => [{ seed, state: "public", stage, unseenStage: stage > seen ? stage : null }]);
  world.on(claim, request => {
    const requestStage = request.postDataJSON().stage as Stage;
    requests.push(requestStage);
    stage = 4;
    const acknowledged = requestStage === stage && seen < stage;
    if (acknowledged) seen = stage;
    return { body: { acknowledged } };
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const stale = page.waitForResponse(response => response.url().endsWith("/acknowledge-stage"));
  await page.goto(ownerUrl);
  expect(await (await stale).json()).toEqual({ acknowledged: false });
  await expect(page.getByRole("log")).toBeEmpty();

  await page.reload();
  await expect(page.getByRole("log")).toHaveText(announcement("elder"));
  await expect(page.getByRole("img", { name })).toHaveAttribute("data-pose", "rest");
  await expect(page.getByRole("img", { name })).toHaveAttribute("data-stage", "4");
  await expect(page.locator(".evolution-sparks")).toHaveCount(0);
  expect(requests).toEqual([2, 4]);
});

test("a garden opened in a background tab claims and announces growth once shown (main.ts re-renders on visibility)", async ({ page, world }) => {
  let unseen: Stage | null = 2;
  garden(world, () => [{ seed, state: "public", stage: 2, unseenStage: unseen }]);
  world.on(claim, () => {
    const acknowledged = unseen === 2;
    if (acknowledged) unseen = null;
    return { body: { acknowledged } };
  });
  await page.addInitScript(() => {
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
    (window as unknown as { show: () => void }).show = () => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
  await page.goto(ownerUrl);
  await expect(page.locator(".habitat-stage").getByRole("button", { name })).toBeVisible();
  await expect(page.getByRole("log")).toBeEmpty();
  expect(world.calls.filter(r => r.method() === "POST")).toHaveLength(0);
  await page.evaluate(() => (window as unknown as { show: () => void }).show());
  await expect(page.getByText(announcement("young"), { exact: true })).toBeVisible();
  expect(world.calls.filter(r => r.method() === "POST")).toHaveLength(1);
});
