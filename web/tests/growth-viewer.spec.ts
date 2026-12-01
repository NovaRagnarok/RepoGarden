import { creatureSprite } from "../../src/world/creature-sprite";
import { away, expect, home, test, worldName } from "./browser";

const path = "/g/" + away.gardenId;
const shots = process.env.WORLD_GROWTH_VIEWER_SHOTS;

test.beforeEach(async ({ page, world }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  world.on("GET /v1/gardens/" + away.gardenId, { body: {
    gardenId: away.gardenId, creatures: [
      { seed: away.seed, mood: "active", name: "Moss Almanac", stage: 2 },
      { seed: home.seed, mood: "resting", name: null, stage: null },
    ],
  } });
});

test("a visitor compares the same resident across all four stages with the keyboard", async ({ page, world }) => {
  await page.goto(path);
  const actor = page.locator(".habitat-stage").getByRole("button", { name: "Moss Almanac" });
  await actor.focus();
  const open = page.getByRole("button", { name: "See growth stages" });
  const card = page.locator(".habitat-card");
  const cardBox = (await card.boundingBox())!;
  const openBox = (await open.boundingBox())!;
  expect(openBox.y + openBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
  const calls = world.calls.length;
  if (shots) await page.screenshot({ path: shots + "/garden-selection.png" });
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Growth stages for Moss Almanac" });
  const young = dialog.getByRole("radio", { name: "Young" });
  await expect(young).toBeChecked();
  await expect(young).toBeFocused();
  await young.press("ArrowLeft");
  for (const [stage, label] of [[1, "Newborn"], [2, "Young"], [3, "Grown"], [4, "Elder"]] as const) {
    await expect(dialog.getByRole("radio", { name: label })).toBeChecked();
    await expect(dialog.locator("figcaption strong")).toHaveText(stage === 2 ? label : label + " preview");
    await expect(dialog.getByText(stage === 2 ? "Current form" : "Currently young")).toBeVisible();
    const pixels = await dialog.locator("figure canvas").evaluate((canvas: HTMLCanvasElement) =>
      Array.from(canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data));
    expect(Buffer.from(pixels)).toEqual(Buffer.from(creatureSprite(away.seed, stage).frames[0]));
    if (shots && stage === 4) await page.screenshot({ path: shots + "/elder-preview.png" });
    await page.keyboard.press("ArrowRight");
  }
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

test("a narrow garden previews an unmeasured creature and clears it when the garden is withdrawn", async ({ page, world }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.clock.install();
  await page.goto(path);
  const name = worldName(home.seed);
  await page.locator(".roster").getByRole("button", { name }).click();
  await page.getByRole("button", { name: "See growth stages" }).click();
  const dialog = page.getByRole("dialog", { name: "Growth stages for " + name });
  await expect(dialog.getByText("Current stage unknown")).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Newborn" })).toBeChecked();
  await dialog.getByText("Grown", { exact: true }).click();
  await expect(dialog.getByRole("radio", { name: "Grown" })).toBeChecked();
  await expect(dialog.getByText("Current stage unknown")).toBeVisible();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  if (shots) await page.screenshot({ path: shots + "/unmeasured-mobile.png" });
  world.on("GET /v1/gardens/" + away.gardenId, { status: 404, body: { error: { code: "not_found" } } });
  await page.clock.fastForward(60_000);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});
