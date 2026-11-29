import { build } from "vite";
import type { Page } from "@playwright/test";
import { expect, test, home, away, manifests, worldName, gardenName } from "./browser";
import portraits from "../../tests/world/fixtures/portraits.json" with { type: "json" };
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
    for (const residents of [[v.a,v.b],[v.b,v.a]]) {
      world.manifest = { ...world.manifest, day: v.day, residents: residents as Resident[], warmPairs: v.warm ? [[v.a.seed,v.b.seed]] : [] };
      await page.goto("/");
      const stage = page.locator(".habitat-stage");
      const actors = stage.locator(".habitat-actor");
      await expect(actors).toHaveCount(2);
      const scale = page.viewportSize()!.width >= 800 ? 3 : 2;
      const width = Math.ceil(await stage.evaluate(node => node.clientWidth) / scale);
      const { routes } = habitatLayout([group], width);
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
      if (v.warm) await expect(page.getByText("A wave from yesterday carries into today.")).toBeVisible();
    }
  }
});

async function pixels(page: Page, name: string) {
  return page.getByRole("img", { name, exact: true }).evaluate(canvas => {
    const c = canvas as HTMLCanvasElement;
    const p = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    return Array.from({ length: c.height }, (_, y) => Array.from({ length: c.width }, (_, x) =>
      Array.from(p.slice((y*c.width+x)*4,(y*c.width+x+1)*4)).join(",")));
  });
}

test("world-portrait-pixels · RGBA, accessible names, 500 ms frames and live reduced motion", async ({ page, world }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  world.on("GET /v1/gardens/" + home.gardenId, { body: { gardenId: home.gardenId,
    creatures: portraits.map(p => ({ seed: p.seed, mood: "unknown", name: null })) } });
  await page.goto("/g/" + home.gardenId);
  async function frames(key: "frameA" | "frameB") {
    for (const p of portraits) {
      const rgb = p.rgb.slice(1).match(/../g)!.map(x => parseInt(x,16)).join(",") + ",255";
      expect(await pixels(page,p.name)).toEqual(p[key].map(row => [...row].map(bit => bit === "1" ? rgb : "0,0,0,0")));
    }
  }
  await frames("frameA");
  await page.clock.runFor(480);
  await frames("frameA");
  await page.clock.runFor(37);
  await frames("frameB");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.runFor(500);
  await frames("frameA");
  await page.clock.runFor(500);
  await frames("frameA");
});

test("world-small-populations · empty, solo, one garden and filtered clearing", async ({ page, world }) => {
  world.manifest = { ...world.manifest, residents: [], bucketCount: 0 };
  await page.goto("/");
  await expect(page.getByText("No creatures in the meadow yet.")).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(0);
  await expect(page.locator(".brand canvas")).toBeVisible();
  await expect(page.getByRole("link", { name: "Your garden" })).toHaveAttribute("href", "/owner");
  world.manifest = { ...world.manifest, residents: [home as Resident], bucketCount: 1 };
  await page.reload();
  await expect(page.getByRole("img", { name: worldName(home.seed) })).toBeVisible();
  await page.locator(".habitat-stage").getByRole("button", { name: worldName(home.seed) }).focus();
  await expect(page.getByRole("link", { name: gardenName(home.gardenId) })).toHaveAttribute("href", "/g/" + home.gardenId);
  world.manifest.residents.push({ ...away, gardenId: home.gardenId } as Resident);
  world.manifest.warmPairs = [];
  await page.reload();
  await expect(page.getByRole("img")).toHaveCount(2);
  await page.locator(".habitat-stage").getByRole("button", { name: worldName(home.seed) }).focus();
  await expect(page.locator(".habitat-card a")).toHaveCount(1);
  await expect(page.getByText("A wave from yesterday carries into today.")).toHaveCount(0);
  world.manifest = { ...world.manifest, bucketCount: 2, residents: [] };
  await page.reload();
  await expect(page.getByText(/no creatures in this clearing/i)).toBeVisible();
  await expect(page.getByRole("link", { name: "Your garden" })).toHaveAttribute("href", "/owner");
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
