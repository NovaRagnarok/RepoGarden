import type { Locator } from "@playwright/test";
import { creatureSprite } from "../../src/world/creature-sprite";
import type { Stage } from "../../src/world/http";
import { away, expect, home, test, worldName, type GardenFixture } from "./browser";

const path = "/g/" + away.gardenId;
const shots = process.env.WORLD_GROWTH_VIEWER_SHOTS;

function serveGarden(world: GardenFixture, stage: Stage) {
  world.on("GET /v1/gardens/" + away.gardenId, { body: {
    gardenId: away.gardenId, creatures: [
      { seed: away.seed, mood: "active", name: "Moss Almanac", stage },
      { seed: home.seed, mood: "resting", name: null, stage: null },
    ],
  } });
}

async function pixelsOf(canvas: Locator) {
  return Buffer.from(await canvas.evaluate((node: HTMLCanvasElement) =>
    Array.from(node.getContext("2d")!.getImageData(0, 0, node.width, node.height).data)));
}

test.beforeEach(async ({ page, world }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  serveGarden(world, 2);
});

test("a young creature shows reached forms and only the next silhouette", async ({ page, world }) => {
  await page.goto(path);
  const actor = page.locator(".habitat-stage").getByRole("button", { name: "Moss Almanac" });
  await actor.focus();
  const open = page.getByRole("button", { name: "See growth stages" });
  const card = page.locator(".habitat-card");
  const cardBox = (await card.boundingBox())!;
  const openBox = (await open.boundingBox())!;
  expect(openBox.y + openBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
  const calls = world.calls.length;
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Growth stages for Moss Almanac" });
  const young = dialog.getByRole("radio", { name: "Young" });
  await expect(young).toBeChecked();
  await expect(young).toBeFocused();
  await expect(dialog.getByRole("radio")).toHaveCount(3);
  await expect(dialog.locator("label")).toHaveText(["Newborn", "Young", "Next: Grown"]);
  await young.press("ArrowLeft");
  const preview = dialog.locator("figure canvas");
  for (const [stage, label] of [[1, "Newborn"], [2, "Young"]] as const) {
    await expect(dialog.getByRole("radio", { name: label })).toBeChecked();
    await expect(dialog.locator("figcaption strong")).toHaveText(stage === 2 ? label : label + " preview");
    await expect(dialog.getByText(stage === 2 ? "Current form" : "Currently young")).toBeVisible();
    expect(await pixelsOf(preview)).toEqual(Buffer.from(creatureSprite(away.seed, stage).frames[0]));
    await page.keyboard.press("ArrowRight");
  }
  const next = dialog.getByRole("radio", { name: "Next: Grown" });
  await expect(next).toBeChecked();
  await expect(dialog.locator("figcaption strong")).toHaveText("Next: Grown");
  const grown = creatureSprite(away.seed, 3).frames[0];
  const silhouette = await pixelsOf(preview);
  const shades = new Set<number>();
  for (let offset = 0; offset < grown.length; offset += 4) {
    const rgba = Array.from(silhouette.subarray(offset, offset + 4));
    if (grown[offset + 3]) {
      const [red, green, blue, alpha] = rgba;
      shades.add(red);
      expect([green, blue]).toEqual([red, red]);
      expect(alpha).toBeGreaterThan(0);
      expect(alpha).toBeLessThan(grown[offset + 3]);
    } else {
      expect(rgba).toEqual([0, 0, 0, 0]);
    }
  }
  expect(shades.size).toBe(1);
  expect(await pixelsOf(dialog.locator("label canvas").nth(2))).toEqual(silhouette);
  await expect(page.locator("canvas[data-stage='4']")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/\belder\b/i);
  const elderFrames = creatureSprite(away.seed, 4).frames.map(frame => Buffer.from(frame).toString("base64"));
  const pageSprites = await page.locator("canvas").evaluateAll(
    (canvases, bytes) => canvases.flatMap(canvas => {
      if (canvas.width * canvas.height * 4 !== bytes) return [];
      const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels ? [btoa(String.fromCharCode(...pixels))] : [];
    }),
    silhouette.length,
  );
  for (const elder of elderFrames) expect(pageSprites).not.toContain(elder);
  if (shots) await page.screenshot({ path: shots + "/rework-young.png" });
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("radio", { name: "Newborn" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(actor.locator("canvas")).toHaveAttribute("data-stage", "2");
  await open.press("Enter");
  await expect(young).toBeChecked();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(open).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(actor).toHaveAttribute("aria-expanded", "false");
  expect(world.calls).toHaveLength(calls);
});

test("an elder shows all four reached forms", async ({ page, world }) => {
  serveGarden(world, 4);
  await page.goto(path);
  await page.locator(".roster").getByRole("button", { name: "Moss Almanac" }).click();
  await page.getByRole("button", { name: "See growth stages" }).click();
  const dialog = page.getByRole("dialog", { name: "Growth stages for Moss Almanac" });
  await expect(dialog.locator("label")).toHaveText(["Newborn", "Young", "Grown", "Elder"]);
  await expect(dialog.getByRole("radio", { name: "Elder" })).toBeChecked();
  const choices = dialog.locator("label canvas");
  for (const stage of [1, 2, 3, 4] as const) {
    expect(await pixelsOf(choices.nth(stage - 1))).toEqual(Buffer.from(creatureSprite(away.seed, stage).frames[0]));
  }
  expect(await pixelsOf(dialog.locator("figure canvas"))).toEqual(await pixelsOf(choices.nth(3)));
});

test("a narrow garden previews an unmeasured creature and clears it when the garden is withdrawn", async ({ page, world }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.clock.install();
  await page.goto(path);
  const name = worldName(home.seed);
  await page.locator(".roster").getByRole("button", { name }).click();
  await page.getByRole("button", { name: "See growth stages" }).click();
  const dialog = page.getByRole("dialog", { name: "Growth stages for " + name });
  await expect(dialog.getByText("Stage not yet measured")).toBeVisible();
  await expect(dialog.locator("figcaption strong")).toHaveText("Grown");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.locator("canvas")).toHaveCount(1);
  expect(await pixelsOf(dialog.locator("canvas"))).toEqual(Buffer.from(creatureSprite(home.seed, 3).frames[0]));
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  if (shots) await page.screenshot({ path: shots + "/rework-unmeasured-mobile.png" });
  world.on("GET /v1/gardens/" + away.gardenId, { status: 404, body: { error: { code: "not_found" } } });
  await page.clock.fastForward(60_000);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});
