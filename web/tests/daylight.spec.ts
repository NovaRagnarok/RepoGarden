import type { Page } from "@playwright/test";
import { resolve } from "node:path";
import type { ResponseBody } from "../../src/world";
import { habitatLayout, habitatPosition } from "../habitat-motion";
import { expect, test, manifests, type GardenFixture } from "./browser";

const day = "2026-11-29";
const seed = (n: number) => n.toString(16).padStart(64, "0");
const gardens = [31, 32, 33, 34].map(n => n.toString(16).padStart(32, "0"));
const gardenId = "17b51".padStart(32, "0"); // Round-hollow
const names = [
  "wind-notes", "fern-index", "site", "a-very-long-repository-name-for-wrapping",
  "ledger-tools", "map-kit", "pond-data", "lantern", "seed-bank", "drift-log", "twig-tests", "old-mill",
];
const inventory: ResponseBody<"GET /v1/me">["inventory"] = names.map((_, i) => ({
  seed: seed(i + 200), state: i < 9 ? "public" : i < 11 ? "waiting" : "hidden",
  stage: null, unseenStage: null,
}));
const residents: ResponseBody<"GET /v1/meadow">["residents"] = [
  12, 21, 32, 42, 53, 202, 75, 86, 97, 108, 119,
].map((id, i) => ({
  seed: seed(id), gardenId: gardens[i % gardens.length], stage: null,
  mood: (["active", "resting", "active", "resting", "resting", "active", "unknown", "active", "resting", "unknown", "active"] as const)[i],
}));

const setupOwner = (world: GardenFixture) => {
  world.owners = true;
  world.on("GET /v1/me", { body: {
    gardenId, mode: "open", connected: true, publicGarden: false, retrying: false,
    settingsUrl: "https://github.com/settings/installations/1", inventory,
  } });
  world.on("GET /v1/me/repository-names", { body: {
    available: true, names: inventory.map(({ seed }, i) => ({ seed, name: names[i] })),
  } });
  world.on("GET /v1/me/inbox", { body: {
    items: [
      { waveId: 2, day, fromGardenId: gardens[0], fromSeed: residents[0].seed, toSeed: inventory[4].seed },
      { waveId: 1, day: "2026-11-28", fromGardenId: gardens[1], fromSeed: residents[1].seed, toSeed: inventory[2].seed },
    ],
    nextBefore: null,
  } });
};

const actor = (page: Page) => page.locator(".habitat-stage").getByRole("button", { name: "ledger-tools", exact: true });
const card = (page: Page) => page.locator(".habitat-card");

async function expectRaster(page: Page, width: number, height: number, scale: number) {
  const stage = page.locator(".habitat-stage");
  const landscape = stage.locator<HTMLCanvasElement>(".landscape");
  await expect.poll(() => landscape.evaluate(canvas => canvas.getBoundingClientRect().width / canvas.width)).toBe(scale);
  const box = (await stage.boundingBox())!;
  expect(box.x).toBe(0);
  expect(box.width).toBe(width);
  expect(box.height + 2).toBeGreaterThanOrEqual(height * 0.65);
  await expect(stage.locator("world-portrait canvas").first()).toHaveCSS("width", "64px");
  const propScales = await stage.locator(".habitat-prop:visible").evaluateAll(
    props => props.map(prop => prop.getBoundingClientRect().width / (prop as HTMLCanvasElement).width),
  );
  expect(propScales.every(value => value === scale)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  return box;
}

for (const [width, height, scale] of [[1280, 800, 3], [360, 780, 2]]) {
  test(`Daylight frame, fonts and controls at ${width}px`, async ({ page, world }) => {
    setupOwner(world);
    world.manifest = { ...manifests.empty, day, bucketCount: 1, residents,
      warmPairs: [[residents[2].seed, residents[3].seed]] };
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error" || message.type() === "warning") errors.push(message.text()); });
    await page.setViewportSize({ width, height });
    await page.clock.setFixedTime(new Date(day + "T12:00:00Z"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const screen of ["meadow", "owner"]) {
      await page.goto(screen === "owner" ? "/owner" : "/");
      const title = page.locator("h1");
      await expect(title).toHaveText(screen === "owner" ? "Round-hollow" : "The meadow");
      const stage = await expectRaster(page, width, height, scale);
      if (screen === "meadow") {
        const intro = page.getByText("Each creature represents a GitHub repository. Open a creature to find its garden.", { exact: true });
        await expect(intro).toBeInViewport({ ratio: 1 });
        await expect(intro).toHaveCSS("font-family", "Atkinson, sans-serif");
        expect((await intro.boundingBox())!.y).toBeLessThan(stage.y + 24);
        const navLeft = (await page.locator("header nav").boundingBox())!.x;
        expect(Math.abs((await intro.boundingBox())!.x - navLeft)).toBeLessThan(1);
      }
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].filter(face => face.status === "loaded").map(face => face.family).sort();
      });
      expect(fonts).toEqual(["Atkinson", "Pixelify"]);
      const titleTop = (await title.boundingBox())!.y;
      expect(stage.y + stage.height - titleTop).toBe(22);
      await expect(page.locator(".habitat-roster li")).toHaveCount(screen === "owner" ? 12 : 11);
      if (screen === "owner") {
        await actor(page).click();
        await expect(card(page)).toContainText("ledger-tools");
        await expect(card(page).getByRole("button", { name: "Hide" })).toBeVisible();
        await expect(page.locator(".inbox li")).toHaveCount(2);
        await expect(page.locator(".owner-panel .primary")).toHaveCount(1);
        const box = (await card(page).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(box.y + box.height).toBeLessThan(titleTop);
        const count = page.locator(".habitat-roster summary span");
        await expect(count).toHaveText("(12)");
        await expect(count).toHaveCSS("font-family", "Atkinson, sans-serif");
        await expect(page.locator(".inbox time").first()).toHaveCSS("font-family", "Atkinson, sans-serif");
        const longName = page.getByRole("button", { name: /^a-very-long/ }).and(page.locator(".habitat-roster button"));
        expect(await longName.locator("strong").evaluate(node => node.clientHeight)).toBeGreaterThan(19);
        const neighbor = page.locator(".habitat-roster li").nth(2);
        expect((await longName.locator(".portrait").boundingBox())!.y).toBe(
          (await neighbor.locator(".portrait").boundingBox())!.y,
        );
      }
      if (width === 360) {
        const targets = await page.locator("a:visible, button:visible, summary:visible, select:visible").evaluateAll(nodes =>
          nodes.map(node => {
            const box = node.getBoundingClientRect();
            return { name: node.textContent, width: box.width, height: box.height };
          }));
        expect(targets.filter(box => box.width < 44 || box.height < 44)).toEqual([]);
      }
      const shots = process.env.WORLD_DAYLIGHT_SHOTS;
      if (shots) await page.screenshot({
        path: resolve(shots, `a-${screen}-${width}.png`),
        fullPage: screen === "owner", animations: "disabled",
      });
    }
    expect(errors).toEqual([]);
    expect(world.calls.filter(request => request.resourceType() === "font").length).toBeGreaterThanOrEqual(2);
  });
}

test("resizing keeps the selected creature and card at the new integer scale", async ({ page, world }) => {
  setupOwner(world);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/owner");
  await actor(page).focus();
  const selection = card(page).getByRole("button", { name: "Hide" });
  await page.keyboard.press("Tab");
  await expect(selection).toBeFocused();
  for (const [width, scale] of [[1280, 3], [799, 2], [800, 3], [360, 2], [1280, 3]]) {
    await page.setViewportSize({ width, height: 800 });
    const stage = await expectRaster(page, width, 800, scale);
    const layout = habitatLayout(inventory.map(creature => ({
      seeds: [creature.seed], edge: creature.state === "public" ? undefined : true,
    })), Math.ceil(width / scale), scale);
    const point = habitatPosition(layout.routes.get(inventory[4].seed)!, 0, true);
    await expect(actor(page)).toHaveCSS("transform", `matrix(1, 0, 0, 1, ${point.x * scale}, ${point.y * scale})`);
    await expect(selection).toBeFocused();
    const box = (await card(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(stage.x);
    expect(box.x + box.width).toBeLessThanOrEqual(stage.width);
    expect(box.y).toBeGreaterThanOrEqual(stage.y);
    expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height);
  }
  await page.keyboard.press("Escape");
  await expect(card(page)).toBeHidden();
  await expect(actor(page)).toBeFocused();
});
