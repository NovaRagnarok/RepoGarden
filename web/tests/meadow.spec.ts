import { build } from "vite";
import { createHash } from "node:crypto";
import type { Locator } from "@playwright/test";
import { creatureMotion } from "../creature-identity";
import { presentationGoldens } from "../../tests/world/fixtures/creature-presentation";
import { creatureSprite } from "../../src/world/creature-sprite";
import { expect, test, home, away, manifests, worldName, gardenName } from "./browser";
import portraits from "./creatures.json" with { type: "json" };
import encounters from "../../tests/world/fixtures/encounters.json" with { type: "json" };
import layouts from "../../tests/world/fixtures/scenes.json" with { type: "json" };
import membership from "../../tests/world/fixtures/membership.json" with { type: "json" };
import { habitatLayout, habitatPosition } from "../habitat-motion";
import type { Resident } from "../../src/world/meadow";

test("world-encounter-goldens · built membership vectors, permutations and rollover", async ({ page }) => {
  // The Worker selects buckets. Exercise that portable code in a browser build
  // without shipping a membership generator or a test endpoint to visitors.
  const output = await build({
    configFile: false, logLevel: "silent", build: {
      write: false, lib: { entry: new URL("../../src/world/meadow.ts", import.meta.url).pathname, name: "vectors", formats: ["iife"] }
    }
  });
  const bundle = Array.isArray(output) ? output[0] : output;
  if (!("output" in bundle)) throw new Error("Missing browser bundle");
  await page.goto("/");
  await page.addScriptTag({ content: bundle.output[0].code });
  for (const vector of membership.cases) {
    const residents = membership.residents.slice(0, vector.n);
    for (const input of [residents, [...residents].reverse()]) {
      expect(await page.evaluate(async ({ day, slots }) => {
        const buckets: Resident[][] = await Reflect.get(window, "vectors").buildBuckets(day, slots);
        return buckets.map(bucket => bucket.map(r => parseInt(r.seed, 16)));
      }, { day: vector.day, slots: input })).toEqual(vector.buckets);
    }
  }
});

test("world-encounter-goldens · all six compositions, facing, props and warm poses", async ({ page, world }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  for (const v of encounters) {
    const scene = layouts.scenes[v.result.scene];
    const pose = scene[v.warm ? "acknowledged" : "ordinary"];
    const seeds = v.result.lead === v.a.seed ? [v.a.seed, v.b.seed] : [v.b.seed, v.a.seed];
    const order = Number(pose.lead[0]) < Number(pose.partner[0]) ? [0, 1] : [1, 0];
    const anchors = [pose.lead, pose.partner];
    const group = { seeds: order.map(i => seeds[i]),
      pose: order.map(i => ({ y: Number(anchors[i][1]) - 30, facing: anchors[i][2] as "left" | "right" })) };
    for (const pair of [[v.a,v.b],[v.b,v.a]]) {
      const residents = (pair as Resident[]).map(resident => ({ ...resident, stage: 4 as const }));
      world.manifest = { ...world.manifest, day: v.day, residents, warmPairs: v.warm ? [[v.a.seed,v.b.seed]] : [] };
      await page.goto("/");
      const stage = page.locator(".habitat-stage");
      const actors = stage.locator(".habitat-actor");
      await expect(actors).toHaveCount(2);
      const scale = page.viewportSize()!.width >= 800 ? 3 : 2;
      const width = Math.ceil(await stage.evaluate(node => node.clientWidth) / scale);
      const { routes } = habitatLayout([group], width, scale);
      // Sample the same beat for both actors while the pair is together.
      const time = (600 + 320 - routes.get(seeds[0])!.phase) * 40;
      await page.clock.setSystemTime(time);
      await page.clock.runFor(16);
      for (const seed of seeds) {
        const sprite = stage.locator(`world-portrait[data-seed="${seed}"]`);
        const route = routes.get(seed)!;
        const point = habitatPosition(route, time);
        const button = sprite.locator("..");
        await expect(button).toHaveCSS("transform", `matrix(1, 0, 0, 1, ${point.x * scale}, ${point.y * scale})`);
        await expect(sprite).toHaveAttribute("data-facing", route.restFacing);
      }
      for (const [kind] of pose.props) {
        const prop = stage.locator<HTMLCanvasElement>(`canvas[data-prop="${kind}"]`);
        await expect(prop).toBeVisible();
        expect(await prop.evaluate(canvas =>
          canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.some((value, i) => i % 4 === 3 && value > 0)
        )).toBe(true);
      }
      await actors.first().focus();
      await expect(page.locator(".habitat-card")).toContainText(scene.name);
      if (v.warm) await expect(page.getByText("One of these creatures waved to the other yesterday.")).toBeVisible();
    }
  }
});

async function pixels(canvas: Locator) {
  return canvas.evaluate(node => {
    const c = node as HTMLCanvasElement;
    return Array.from(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data);
  });
}

function pixelHash(bytes: number[]) {
  return createHash("sha256").update(Uint8Array.from(bytes)).digest("hex");
}

test("generated portraits retain aliases and motion through refresh and roster reshuffle", async ({ page, world }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const residents = portraits.map((p, i) => ({ seed: p.seed, mood: "unknown", name: null, stage: [null, 1, 2, 4][i] }));
  const setGarden = () => world.on("GET /v1/gardens/" + home.gardenId, {
    body: { gardenId: home.gardenId, creatures: residents },
  });
  setGarden();
  await page.goto("/g/" + home.gardenId);
  const roster = page.locator(".habitat-roster");
  for (const order of [residents, [...residents].reverse()]) {
    residents.splice(0, residents.length, ...order);
    setGarden();
    await page.reload();
    for (const p of portraits) {
      expect(creatureMotion(p.seed)).toBe(p.motion);
      const actor = page.getByRole("img", { name: p.name, exact: true });
      const thumbnail = roster.getByRole("button", { name: p.name, exact: true }).locator("canvas");
      await expect(actor).toHaveCSS("width", "64px");
      await expect(thumbnail).toHaveCSS("width", "64px");
      const stage = residents.find(r => r.seed === p.seed)!.stage ?? 3;
      expect(await pixels(actor)).toEqual(Array.from(creatureSprite(p.seed, stage as 1 | 2 | 3 | 4).frames[0]));
      expect(await pixels(thumbnail)).toEqual(await pixels(actor));
    }
  }
  const trigger = roster.getByRole("button", { name: portraits[0].name, exact: true });
  await trigger.press("Enter");
  await expect(page.locator(".habitat-card strong")).toHaveText(portraits[0].name);
  await expect(page.locator(".creature-lineage")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  expect(world.calls.map(r => r.url()).filter(url => /atlas|creatures\/v1/i.test(url))).toEqual([]);
});

test("browser canvas matches both canonical frames for all four families and stages", async ({ page, world }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  const garden = "/g/" + home.gardenId;
  for (const stage of [1, 2, 3, 4]) {
    const vectors = presentationGoldens.filter(row => row.stage === stage);
    const creatures = vectors.map(({ seed, family }) => ({ seed, name: family, stage, mood: "resting" }));
    world.on("GET /v1/gardens/" + home.gardenId, { body: { gardenId: home.gardenId, creatures } });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(garden);
    await expect(page.getByRole("img")).toHaveCount(vectors.length);
    for (const { family, frameHashes } of vectors) {
      const canvas = page.getByRole("img", { name: family, exact: true });
      await expect(canvas).toHaveAttribute("data-pose", "rest");
      expect(pixelHash(await pixels(canvas))).toBe(frameHashes[0]);
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const width = await page.locator(".habitat-stage").evaluate(node => Math.ceil(node.clientWidth / 3));
    const { routes } = habitatLayout(creatures.map(({ seed }) => ({ seeds: [seed] })), width, 3);
    for (const { seed, family, frameHashes } of vectors) {
      const route = routes.get(seed)!;
      const time = Array.from({ length: 2400 }, (_, i) => i * 10).find(at =>
        !habitatPosition(route, at).walking &&
        (at + creatureMotion(seed) % 6000) % (1800 + creatureMotion(seed) % 601) < 100)!;
      await page.clock.setSystemTime(time);
      await page.clock.runFor(32);
      const canvas = page.getByRole("img", { name: family, exact: true });
      await expect(canvas).toHaveAttribute("data-pose", "hop");
      expect(pixelHash(await pixels(canvas))).toBe(frameHashes[1]);
    }
  }
});

test("world-small-populations · empty, solo, one garden and filtered clearing", async ({ page, world }) => {
  world.manifest = { ...world.manifest, residents: [], bucketCount: 0 };
  await page.goto("/");
  await expect(page.getByText("No creatures in the meadow yet.")).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(0);
  await expect(page.locator(".brand canvas")).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "My garden" })).toHaveAttribute("href", "/owner");
  world.manifest = { ...world.manifest, residents: [home], bucketCount: 1 };
  await page.reload();
  await expect(page.getByRole("img", { name: worldName(home.seed) })).toBeVisible();
  await page.locator(".habitat-stage").getByRole("button", { name: worldName(home.seed) }).focus();
  await expect(page.getByRole("link", { name: `Visit ${gardenName(home.gardenId)}'s garden`, exact: true })).toHaveAttribute("href", "/g/" + home.gardenId);
  world.manifest.residents.push({ ...away, gardenId: home.gardenId });
  world.manifest.warmPairs = [];
  await page.reload();
  await expect(page.getByRole("img")).toHaveCount(2);
  await page.locator(".habitat-stage").getByRole("button", { name: worldName(home.seed) }).focus();
  await expect(page.locator(".habitat-card a")).toHaveCount(1);
  await expect(page.getByText("One of these creatures waved to the other yesterday.")).toHaveCount(0);
  world.manifest = { ...world.manifest, bucketCount: 2, residents: [] };
  await page.reload();
  await expect(page.getByText(/no creatures in this clearing/i)).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "My garden" })).toHaveAttribute("href", "/owner");
  for (let bucket = 0; bucket < 3; bucket++) {
    world.on("GET /v1/meadow" + (bucket ? "?bucket=" + bucket : ""), {
      body: { ...world.manifest, bucket, bucketCount: 3 },
    });
  }
  await page.reload();
  const previous = page.getByRole("link", { name: "Previous clearing" });
  const next = page.getByRole("link", { name: "Next clearing" });
  await expect(previous).toHaveCount(0);
  await next.click();
  await expect(previous).toBeVisible();
  await next.click();
  await expect(next).toHaveCount(0);
  await previous.click();
  await expect(next).toBeVisible();
  await previous.click();
  await expect(previous).toHaveCount(0);
});
