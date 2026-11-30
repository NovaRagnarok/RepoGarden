import { build } from "vite";
import { createHash } from "node:crypto";
import type { Locator } from "@playwright/test";
import { creatureFor } from "../creature-identity";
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
      const residents = (pair as Resident[]).map(resident => ({ ...resident, stage: null }));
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

test("catalog portraits survive a cold atlas load, reload and roster reshuffle", async ({ page, world }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const residents = portraits.map(p => ({ seed: p.seed, mood: "unknown", name: null, stage: null }));
  const setGarden = () => world.on("GET /v1/gardens/" + home.gardenId, {
    body: { gardenId: home.gardenId, creatures: residents },
  });
  const atlasRequested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/assets/atlas-*.png", async route => {
    atlasRequested.resolve();
    await release.promise;
    await route.fallback();
  });
  setGarden();
  await page.goto("/g/" + home.gardenId, { waitUntil: "domcontentloaded" });
  await atlasRequested.promise;
  const roster = page.locator(".habitat-roster");
  try {
    await expect(roster.locator("canvas")).toHaveCount(portraits.length);
    await expect(page.locator("canvas[data-catalog][data-pose]")).toHaveCount(0);
  } finally {
    release.resolve();
  }
  const verify = async () => {
    await expect(page.locator(".brand canvas")).toHaveAttribute("data-pose", "rest");
    for (const p of portraits) {
      const actor = page.getByRole("img", { name: p.name, exact: true });
      const thumb = roster.getByRole("button", { name: p.name, exact: true }).locator("canvas");
      for (const canvas of [actor, thumb]) {
        await expect(canvas).toHaveAttribute("data-pose", "rest");
        await expect(canvas).toHaveAttribute("data-catalog", p.id);
        expect(pixelHash(await pixels(canvas))).toBe(p.sha256);
      }
    }
  };
  await verify();
  residents.reverse();
  await page.reload();
  await verify();
  const trigger = roster.getByRole("button", { name: portraits[0].name, exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".habitat-card strong")).toHaveText(portraits[0].name);
  await page.keyboard.press("Escape");
  await expect(page.locator(".habitat-card")).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("portraits retry a failed atlas decode on the next garden refresh", async ({ page, world }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  const portrait = portraits[0];
  const url = "/g/" + home.gardenId;
  world.on("GET /v1/gardens/" + home.gardenId, { body: {
    gardenId: home.gardenId, creatures: [{ seed: portrait.seed, mood: "resting", name: null, stage: null }],
  } });
  const releaseFailure = Promise.withResolvers<void>();
  const atlas = /\/atlas-.*\.png$/;
  await page.route(atlas, async route => {
    await releaseFailure.promise;
    await route.abort();
  }, { times: 1 });
  const failed = page.waitForEvent("console", message =>
    message.type() === "error" && message.text().includes("Creature atlas failed to decode"));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const actor = page.locator(".habitat-stage").getByRole("img", { name: portrait.name, exact: true });
  try {
    await expect(actor).toHaveCount(1);
  } finally {
    releaseFailure.resolve();
  }
  await failed;
  await expect(actor).not.toHaveAttribute("data-pose", "rest");
  // Refresh the view in the same document, so the module-level cache is reused.
  await page.clock.fastForward(60_000);
  await expect(actor).toHaveAttribute("data-pose", "rest");
  expect(pixelHash(await pixels(actor))).toBe(portrait.sha256);
  expect(world.calls.filter(request => atlas.test(request.url()))).toHaveLength(2);
});

test("appending art leaves v1 seed identities and resting pixels intact", async ({ page }) => {
  const output = await build({
    configFile: "web/vite.config.ts", logLevel: "silent",
    plugins: [{
      name: "append-test-creatures", enforce: "pre",
      transform(code, id) {
        // The standalone test bundle embeds the same PNG for an in-page pixel comparison.
        if (id.endsWith("/creature-art.ts")) return code.replace("atlas.png?no-inline", "atlas.png?inline");
        if (!id.endsWith("/assets/creatures/v1/manifest.json")) return;
        const catalog = JSON.parse(code);
        for (const family of ["sprout", "mochi", "dewdrop", "bloom"]) {
          catalog.sprites.push({ ...catalog.sprites[0], id: family + "-97" });
        }
        return JSON.stringify(catalog);
      },
    }],
    build: { write: false, lib: {
      entry: new URL("../creature-art.ts", import.meta.url).pathname, name: "appendedCatalog", formats: ["iife"],
    } },
  });
  const bundle = Array.isArray(output) ? output[0] : output;
  if (!("output" in bundle)) throw new Error("Missing browser bundle");
  await page.goto("/");
  await page.addScriptTag({ content: bundle.output[0].code });
  await page.evaluate(seeds => {
    const renderer = Reflect.get(window, "appendedCatalog") as typeof import("../creature-art");
    const results = document.createElement("div");
    results.id = "appended-catalog";
    results.append(...seeds.map(seed => renderer.creaturePortrait(seed).canvas));
    document.body.append(results);
  }, portraits.map(p => p.seed));
  for (const [i, p] of portraits.entries()) {
    const canvas = page.locator("#appended-catalog canvas").nth(i);
    await expect(canvas).toHaveAttribute("data-pose", "rest");
    await expect(canvas).toHaveAttribute("data-catalog", p.id);
    expect(pixelHash(await pixels(canvas))).toBe(p.sha256);
  }
});

test("catalog motion plants feet, closes only eye boxes and lifts a step in both directions", async ({ page, world }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  const p = portraits[0];
  const { motion } = creatureFor(p.seed);
  world.on("GET /v1/gardens/" + home.gardenId, { body: { gardenId: home.gardenId,
    creatures: [{ seed: p.seed, mood: "unknown", name: null, stage: null }] } });
  await page.goto("/g/" + home.gardenId);
  const stage = page.locator(".habitat-stage");
  const canvas = page.getByRole("img", { name: p.name, exact: true });
  const sprite = canvas.locator("..");
  const scale = page.viewportSize()!.width >= 800 ? 3 : 2;
  const width = Math.ceil(await stage.evaluate(node => node.clientWidth) / scale);
  const route = habitatLayout([{ seeds: [p.seed] }], width, scale).routes.get(p.seed)!;
  const findTime = (predicate: (t: number, point: ReturnType<typeof habitatPosition>) => boolean) => {
    for (let time = 24_000; time < 72_000; time += 16) {
      if ([time - 16, time, time + 16].every(t => predicate(t + motion % 6000, habitatPosition(route, t)))) {
        return time;
      }
    }
    throw new Error("No matching motion beat");
  };
  const show = async (pose: string, predicate: Parameters<typeof findTime>[0]) => {
    await page.clock.setSystemTime(findTime(predicate));
    await page.clock.runFor(16);
    await expect(canvas).toHaveAttribute("data-pose", pose);
    return pixels(canvas);
  };
  const rest = await show("rest", (t, point) => !point.walking && t % 6000 > 120 && t % 1000 < 480);
  expect(pixelHash(rest)).toBe(p.sha256);
  const idle = await show("idle", (t, point) => !point.walking && t % 1000 >= 520);
  expect(idle).not.toEqual(rest);
  expect(idle.slice((p.footRow - 1) * 32 * 4)).toEqual(rest.slice((p.footRow - 1) * 32 * 4));
  const blink = await show("blink", (t, point) => !point.walking && t % 6000 >= 20 && t % 6000 < 100);
  const closed: number[] = [];
  for (let i = 0; i < rest.length; i += 4) {
    if (blink.slice(i, i + 4).join() === rest.slice(i, i + 4).join()) continue;
    const x = i / 4 % 32, y = Math.floor(i / 4 / 32);
    const eye = p.eyes.findIndex(([ex, ey, w, h]) => x >= ex && x < ex + w && y >= ey && y < ey + h);
    expect(eye).toBeGreaterThanOrEqual(0);
    if (rest.slice(i, i + 4).every(n => n === 255)) closed.push(eye);
  }
  expect(closed.sort()).toEqual([0, 1]);
  for (const facing of ["left", "right"]) {
    const step = await show("step", (t, point) =>
      point.walking && point.facing === facing && t % 320 >= 20 && t % 320 < 140);
    await expect(sprite).toHaveAttribute("data-facing", facing);
    await expect(canvas).toHaveCSS("transform", facing === "left" ? "matrix(-1, 0, 0, 1, 0, 0)" : "none");
    expect(step).toEqual([...rest.slice(32 * 4), ...Array<number>(32 * 4).fill(0)]);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.runFor(32);
  await expect(canvas).toHaveAttribute("data-pose", "rest");
  await expect(sprite).toHaveAttribute("data-facing", route.restFacing);
  expect(await pixels(canvas)).toEqual(rest);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.clock.runFor(32);
  await show("step", (t, point) => point.walking && t % 320 >= 20 && t % 320 < 140);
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
