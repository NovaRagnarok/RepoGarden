import { build } from "vite";
import type { Page } from "@playwright/test";
import { expect, test, home, away, manifests, worldName, gardenName } from "./browser";
import portraits from "../../tests/world/fixtures/portraits.json" with { type: "json" };
import encounters from "../../tests/world/fixtures/encounters.json" with { type: "json" };
import layouts from "../../tests/world/fixtures/scenes.json" with { type: "json" };
import membership from "../../tests/world/fixtures/membership.json" with { type: "json" };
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
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const v of encounters) {
    const scene = layouts.scenes[v.result.scene];
    const pose = scene[v.warm ? "acknowledged" : "ordinary"];
    for (const residents of [[v.a,v.b],[v.b,v.a]]) {
      world.manifest = { ...world.manifest, day: v.day, residents: residents as Resident[], warmPairs: v.warm ? [[v.a.seed,v.b.seed]] : [] };
      await page.goto("/");
      await expect(page.getByRole("heading", { name: scene.name })).toBeVisible();
      const actors = page.locator("world-portrait");
      await expect(actors).toHaveCount(2);
      await expect(actors.first()).toHaveAttribute("data-seed", v.result.lead);
      for (const [index, anchor] of [pose.lead, pose.partner].entries()) {
        const position = await actors.nth(index).evaluate(a => [parseFloat(a.style.left) * .96, parseFloat(a.style.top) * .48, a.dataset.facing]);
        expect(position[0] as number).toBeCloseTo(Number(anchor[0]), 3);
        expect(position[1] as number).toBeCloseTo(Number(anchor[1]), 3);
        expect(position[2]).toBe(anchor[2]);
      }
      // Each authored prop leaves visible pixels at its pinned anchor.
      for (const [,x,y] of pose.props) {
        const hasInk = await page.locator<HTMLCanvasElement>(".landscape").evaluate((c, [x,y]) => {
          const pixels = c.getContext("2d")!.getImageData(x - 3, y - 3, 7, 3).data;
          const propColors = ["36,60,61", "72,117,92", "127,165,113", "120,88,72", "170,128,98",
            "72,132,139", "130,189,171", "239,196,131", "245,229,162", "140,158,142"];
          for (let i = 0; i < pixels.length; i += 4) if (propColors.includes(pixels.slice(i,i+3).join(","))) return true;
          return false;
        }, [Number(x),Number(y)]);
        expect(hasInk).toBe(true);
      }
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
  await page.clock.runFor(499);
  await frames("frameA");
  await page.clock.runFor(1);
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
  world.manifest = { ...world.manifest, residents: [home as Resident], bucketCount: 1 };
  await page.reload();
  await expect(page.getByRole("img", { name: worldName(home.seed) })).toBeVisible();
  await expect(page.getByRole("link", { name: gardenName(home.gardenId) })).toHaveAttribute("href", "/g/" + home.gardenId);
  world.manifest.residents.push({ ...away, gardenId: home.gardenId } as Resident);
  world.manifest.warmPairs = [];
  await page.reload();
  await expect(page.getByRole("img")).toHaveCount(2);
  await expect(page.locator("figcaption a")).toHaveCount(1);
  await expect(page.getByText(/visit|wave/i)).toHaveCount(0);
  world.manifest = { ...world.manifest, bucketCount: 2, residents: [] };
  await page.reload();
  await expect(page.getByText(/no creatures in this clearing/i)).toBeVisible();
  world.manifest = { ...manifests.empty, bucket: 1, bucketCount: 2, version: 1, residents: [], warmPairs: [] };
  await page.getByRole("link", { name: "Next clearing" }).click();
  await expect(page.getByRole("link", { name: "Previous clearing" })).toBeVisible();
});
