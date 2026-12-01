import { resolve } from "node:path";
import { test as unit, type Locator } from "@playwright/test";
import { activeShare, weatherFor } from "../weather";
import { expect, home, test } from "./browser";

test.use({ timezoneId: "America/Los_Angeles" });

unit("active share counts known moods and the weather changes at one and two thirds", () => {
  expect(activeShare([])).toBeNull();
  expect(activeShare([{ mood: "unknown" }])).toBeNull();
  expect(activeShare([{ mood: "active" }, { mood: "unknown" }, { mood: "resting" }])).toBe(0.5);
  for (const [share, sky] of [
    [0, "drizzle"], [1 / 3, "drizzle"], [0.34, "cloudy"], [null, "cloudy"],
    [0.66, "cloudy"], [2 / 3, "sunny"], [1, "sunny"],
  ] as const) {
    for (const day of ["2026-11-30", "2026-12-01", "2026-12-31", "2027-01-01"]) {
      expect(weatherFor(share, day)).toEqual({ sky, snow: day.startsWith("2026-12") });
    }
  }
});

async function colorsIn(canvas: Locator, colors: number[]) {
  return canvas.evaluate((node, wanted) => {
    const c = node as HTMLCanvasElement;
    const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    const pixels = new Set<number>();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]) pixels.add(data[i] * 65536 + data[i + 1] * 256 + data[i + 2]);
    }
    return wanted.map(color => pixels.has(color));
  }, colors);
}

const readFrame = (node: Element) => (node as HTMLCanvasElement).toDataURL();

for (const [scene, activeCount, day, skyColor] of [
  ["sunny", 5, "2026-11-30", 0x73c4ce],
  ["cloudy", 3, "2026-11-30", 0x91c6ce],
  ["drizzle", 1, "2026-11-30", 0x8daebd],
  ["snow", 3, "2026-12-01", 0x91c6ce],
] as const) {
  test(`${scene} paints the sky and grass behind the meadow's creatures`, async ({ page, world }) => {
    world.manifest.day = day;
    world.manifest.warmPairs = [];
    world.manifest.residents = [12, 21, 32, 42, 53, 202].map((n, i) => ({
      gardenId: String(i + 1).padStart(32, "0"), seed: n.toString(16).padStart(64, "0"),
      stage: 3, mood: i < activeCount ? "active" : "resting",
    }));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    const stage = page.locator(".habitat-stage");
    await expect(stage.getByRole("button")).toHaveCount(6);
    // Sample actual sky, dew and snowcap pixels in the scenery.
    expect(await colorsIn(stage.locator(".landscape"), [skyColor, 0xe2f2db, 0xf3f5e7]))
      .toEqual([true, scene === "drizzle", scene === "snow"]);
    const particles = stage.locator(".precipitation");
    if (scene === "drizzle" || scene === "snow") {
      expect(await colorsIn(particles, [0xd2e5df, 0xf1f5e8])).toEqual([scene === "drizzle", scene === "snow"]);
      await expect(particles).toHaveCSS("pointer-events", "none");
    } else {
      await expect(particles).toHaveCount(0);
    }
    if (process.env.WORLD_WEATHER_SHOTS && scene !== "cloudy") {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: resolve(process.env.WORLD_WEATHER_SHOTS, scene + ".png") });
    }
    await stage.getByRole("button").first().click();
    await expect(stage.locator(".habitat-card")).toBeVisible();
  });
}

test("the world share sets the sky even when every resident in this clearing is resting", async ({ page, world }) => {
  world.manifest = { ...world.manifest, day: "2026-11-30", bucketCount: 2, activeShare: 0.9 };
  for (const resident of world.manifest.residents) resident.mood = "resting";
  await page.goto("/");
  expect(await colorsIn(page.locator(".landscape"), [0x73c4ce, 0x8daebd])).toEqual([true, false]);
});

test("a garden on December 1 UTC has static snow with reduced motion and resumes when motion is enabled", async ({ page, world }) => {
  const day = new Date("2026-12-01T00:01:00Z");
  await page.clock.install({ time: day });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const resident = { seed: home.seed, mood: "resting", stage: 1, name: null };
  world.on("GET /v1/gardens/" + home.gardenId, { body: { gardenId: home.gardenId, creatures: [resident] } });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/g/" + home.gardenId);
  const stage = page.locator(".habitat-stage");
  expect(await colorsIn(stage.locator(".landscape"), [0x8daebd, 0xf3f5e7])).toEqual([true, true]);
  const particles = stage.locator(".precipitation");
  const frame = () => particles.evaluate(readFrame);
  const still = await frame();
  await page.clock.runFor(500);
  expect(await frame()).toBe(still);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(async () => (await frame()) !== still).toBe(true);
  const moving = await frame();
  await expect.poll(async () => (await frame()) !== moving).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(async () => (await frame()) === still).toBe(true);
  await page.clock.runFor(500);
  expect(await frame()).toBe(still);
});

test("drizzle stops drawing when the tab is hidden and returns on visibility", async ({ page, world }) => {
  world.manifest.day = "2026-11-30";
  for (const resident of world.manifest.residents) resident.mood = "resting";
  await page.clock.install();
  await page.goto("/");
  const rain = page.locator(".precipitation");
  const original = await rain.elementHandle();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const paused = await original.evaluate(readFrame);
  await page.clock.runFor(500);
  expect(await original.evaluate(readFrame)).toBe(paused);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const restored = await rain.evaluate(readFrame);
  await page.clock.runFor(500);
  expect(await rain.evaluate(readFrame)).not.toBe(restored);
});
