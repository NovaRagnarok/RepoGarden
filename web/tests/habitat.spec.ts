import { createHash } from "node:crypto";
import { test as unit } from "@playwright/test";
import { expect, test, worldName, home, away } from "./browser";
import { habitatCreatureSize, habitatLayout, habitatPosition, type HabitatGroup } from "../habitat-motion";

const seeds = Array.from({ length: 50 }, (_, i) =>
  createHash("sha256").update("habitat-fixture-" + i).digest("hex"));
const groups = seeds.map(seed => ({ seeds: [seed] }));

unit("seeded homes and paths repeat at the same viewport and time", () => {
  const first = habitatLayout(groups, 164);
  const second = habitatLayout([...groups].reverse(), 164);
  const time = Date.UTC(2026, 10, 29, 12, 30);
  expect(first).toEqual(second);
  expect(new Set([...first.routes.values()].map(({ home }) => `${home.x},${home.y}`)).size).toBe(50);
  for (const [seed, route] of first.routes) {
    expect(habitatPosition(route, time)).toEqual(habitatPosition(second.routes.get(seed)!, time));
    expect(habitatPosition(route, time, true)).toMatchObject(route.home);
  }
  expect([...first.routes.values()].some(route =>
    habitatPosition(route, time).x !== habitatPosition(route, time + 3500).x)).toBe(true);
});

unit("48 meadow residents scatter across the grass with clear resting targets", () => {
  const pairs = Array.from({ length: 24 }, (_, i) => ({ seeds: seeds.slice(i * 2, i * 2 + 2) }));
  const desktop = habitatLayout(pairs, 426, 3);
  const phone = habitatLayout(pairs, 180, 2);
  expect(desktop.height * 3).toBeLessThan(800);
  expect(phone.height * 2).toBeGreaterThan(desktop.height * 3);
  expect(phone.height * 2).toBeLessThan(1600);
  for (const [layout, width, scale] of [[desktop, 426, 3], [phone, 180, 2]] as const) {
    const routes = [...layout.routes.values()];
    const rows = new Set(routes.map(({ home }) => Math.round(home.y / 4)));
    const columns = new Map<number, number>();
    const size = habitatCreatureSize / scale;
    expect(rows.size).toBeGreaterThan(30);
    expect(layout.meetingSpots.size).toBe(24);
    for (const [i, { home, destination }] of routes.entries()) {
      const column = Math.round(home.x / 3);
      columns.set(column, (columns.get(column) ?? 0) + 1);
      for (const point of [home, destination]) {
        expect(point.x - size / 2).toBeGreaterThanOrEqual(0);
        expect(point.x + size / 2).toBeLessThanOrEqual(width);
        expect(point.y - size).toBeGreaterThanOrEqual(0);
        expect(point.y).toBeLessThan(layout.height);
      }
      expect(routes.slice(i + 1).some(({ home: other }) =>
        Math.abs(home.x - other.x) < size && Math.abs(home.y - other.y) < size)).toBe(false);
    }
    expect(Math.max(...columns.values())).toBeLessThanOrEqual(5);
  }
});

unit("partners walk inward, stop together and turn back with room for both targets", () => {
  const group: HabitatGroup = { seeds: seeds.slice(0, 2) };
  const { routes } = habitatLayout([group], 164);
  const [left, right] = group.seeds.map(seed => routes.get(seed)!);
  const beat = (n: number) => (600 + n * 10 - left.phase) * 40;
  const atHome = habitatPosition(left, beat(0));
  const together = habitatPosition(left, beat(30));
  expect(habitatPosition(left, beat(16)).facing).toBe("right");
  expect(habitatPosition(left, beat(46)).facing).toBe("left");
  expect(habitatPosition(left, beat(58)).x).toBe(atHome.x);
  expect(together).toMatchObject({ meeting: true });
  expect(together.x).toBeGreaterThan(atHome.x);
  const partner = habitatPosition(right, beat(30));
  expect(partner.meeting).toBe(true);
  expect(partner.x - together.x).toBeGreaterThanOrEqual(22);
});

const projects = [
  "Lantern", "Typesetter", "Birch Map", "Moss Calendar", "Cedar Log",
  "Firefly", "Wayfinder", "Rain Gauge", "Pond Notes", "Pebble", "Seed Library",
];

test.use({ hasTouch: true });

for (const width of [360, 1280]) {
  test(`one shared scene per page at ${width}px`, async ({ page, world }) => {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 860 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const residents = seeds.slice(0, projects.length).map((seed, i) => ({
      seed, gardenId: i % 2 ? home.gardenId : away.gardenId, mood: "resting" as const,
      stage: ([1, 2, 3, 4, null] as const)[i % 5],
    }));
    world.manifest = { ...world.manifest, residents, warmPairs: [[residents[0].seed, residents[1].seed]] };
    world.owners = true;
    world.on("GET /v1/me", { body: {
      gardenId: home.gardenId, mode: "open", retrying: false, connected: true, publicGarden: false,
      settingsUrl: "https://github.com/settings/installations/17",
      inventory: residents.map(({ seed, stage }, i) => ({
        seed, stage, unseenStage: null,
        state: i === 9 ? "waiting" : i === 10 ? "hidden" : "public",
      })),
    } });
    world.on("GET /v1/me/repository-names", { body: {
      available: true, names: residents.map(({ seed }, i) => ({ seed, name: projects[i] })),
    } });
    world.on("GET /v1/me/inbox", { body: { items: [], nextBefore: null } });
    world.on("GET /v1/gardens/" + away.gardenId, { body: {
      gardenId: away.gardenId, creatures: residents.map(({ seed, mood, stage }, i) => ({
        seed, mood, stage, name: i < 5 ? projects[i] : null,
      })),
    } });

    for (const [label, url, firstName] of [
      ["owner", "/owner", projects[0]],
      ["garden", "/g/" + away.gardenId, projects[0]],
      ["meadow", "/", worldName(residents[0].seed)],
    ]) {
      await page.goto(url);
      const scene = page.locator("habitat-scene");
      const actors = scene.locator(".habitat-actor");
      await expect(scene).toHaveCount(1);
      await expect(actors).toHaveCount(projects.length);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const growthShots = process.env.WORLD_GROWTH_SHOTS;
      if (growthShots && label === "owner" && width === 1280)
        await scene.locator(".habitat-stage").screenshot({ path: growthShots + "/owner-mixed.png" });
      const screenshots = process.env.WORLD_HABITAT_SCREENSHOTS;
      if (screenshots) await page.screenshot({ path: screenshots + `/${label}-${width}.png`, fullPage: true });
      const creature = scene.locator(".habitat-stage").getByRole("button", { name: firstName, exact: true });
      const box = (await creature.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      if (width === 360) await creature.tap();
      else await creature.click();
      await expect(scene.locator(".habitat-card strong")).toHaveText(firstName);
      if (label === "owner") {
        for (const [state, status] of [["waiting", "Waiting for a slot"], ["hidden", "Hidden"]]) {
          await scene.locator(`.habitat-actor[data-state="${state}"]`).focus();
          await expect(scene.locator(".habitat-card")).toContainText(status);
        }
      }
      const disclosure = scene.locator(".habitat-roster summary");
      await expect(scene.locator(".habitat-roster").getByRole("listitem")).toHaveCount(projects.length);
      await disclosure.click();
      await expect(scene.locator(".habitat-roster").getByRole("listitem")).toHaveCount(0);
      await disclosure.click();
      await expect(scene.locator(".habitat-roster").getByRole("listitem")).toHaveCount(projects.length);
    }
  });
}

test("50 creatures animate and reduced motion pins every creature at home", async ({ page, world }) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", e => { if (e.type() === "error") errors.push(e.text()); });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  await page.setViewportSize({ width: 360, height: 800 });
  world.owners = true;
  world.on("GET /v1/me", { body: {
    gardenId: home.gardenId, mode: "open", retrying: false, connected: true, publicGarden: false,
    settingsUrl: null,
    inventory: seeds.map(seed => ({ seed, state: "public", stage: 4, unseenStage: null })),
  } });
  world.on("GET /v1/me/inbox", { body: { items: [], nextBefore: null } });
  await page.goto("/owner");
  const actors = page.locator(".habitat-actor");
  const transforms = () => actors.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).style.transform));
  await expect(actors).toHaveCount(50);
  const before = await transforms();
  await page.clock.fastForward(3500);
  expect(await transforms()).not.toEqual(before);
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Deliver the media-query event while the virtual clock is stopped.
  await page.clock.runFor(32);
  const stationary = await transforms();
  await page.clock.fastForward(3500);
  expect(await transforms()).toEqual(stationary);
  await expect(page.locator(".habitat-stage canvas[data-stage='4'][data-pose='rest']")).toHaveCount(50);
  await actors.first().focus();
  await expect(page.locator(".habitat-card").getByRole("button", { name: "Hide" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  expect(errors).toEqual([]);
});

test("48 mixed-stage meadow residents fit a narrow clearing and stay above the ground", async ({ page, world }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const residents = seeds.slice(0, 48).map((seed, i) => ({
    seed, gardenId: i % 2 ? home.gardenId : away.gardenId, mood: "resting" as const,
    stage: ([1, 2, 3, 4, null] as const)[i % 5],
  }));
  world.manifest = { ...world.manifest, residents, warmPairs: [[residents[0].seed, residents[1].seed]] };
  await page.goto("/");
  const stage = page.locator(".habitat-stage");
  await expect(stage.locator(".habitat-actor")).toHaveCount(48);
  const terrain = (await stage.boundingBox())!;
  const bounds = await stage.locator("world-portrait canvas").evaluateAll(nodes =>
    nodes.map(node => {
      const canvas = node as HTMLCanvasElement;
      const box = canvas.getBoundingClientRect();
      const feet = canvas.getContext("2d")!.getImageData(0, 30, 32, 1).data;
      return {
        x: box.x, y: box.y, size: box.width,
        planted: feet.some((value, i) => i % 4 === 3 && value === 255),
        anchor: canvas.closest("button")!.getBoundingClientRect().bottom,
      };
    }));
  for (const [i, box] of bounds.entries()) {
    expect(box.planted).toBe(true);
    expect(box.size).toBe(64);
    expect(box.x).toBeGreaterThanOrEqual(terrain.x);
    expect(box.x + box.size).toBeLessThanOrEqual(terrain.x + terrain.width);
    expect(box.y + 62).toBe(box.anchor);
    expect(bounds.slice(i + 1).every(other =>
      Math.abs(box.x - other.x) >= box.size || Math.abs(box.y - other.y) >= box.size)).toBe(true);
  }
  const shots = process.env.WORLD_GROWTH_SHOTS;
  if (shots) await stage.screenshot({ path: shots + "/meadow.png" });
});
