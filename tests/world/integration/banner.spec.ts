import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { bannerSeeds, extraSeeds } from "../fixtures/banner";
import { localWorld } from "./local-world";

test("README share uses the anonymous image and offers selectable Markdown at 360px", async ({ page, context }) => {
  const world = await localWorld();
  try {
    const id = "cb".repeat(16);
    const emptyId = "ce".repeat(16);
    const session = "banner-test-session";
    const db = await world.db();
    await world.mode("open");
    await db.batch([
      db.prepare("INSERT INTO gardens(id,github_id) VALUES(?,17),(?,19)").bind(id, emptyId),
      db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117),(?,119)").bind(id, emptyId),
      db.prepare("INSERT INTO credentials VALUES(?,?,'session',?)").bind(
        createHash("sha256").update(session).digest("base64url"), id, Math.floor(world.time / 1000) + 3600,
      ),
      ...[...bannerSeeds, ...extraSeeds].reverse().map(seed =>
        db.prepare("INSERT INTO creatures(seed,garden_id,mood) VALUES(?,?,'resting')").bind(seed, id)),
    ]);
    await context.addCookies([{ url: world.origin, name: "session", value: session }]);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: world.origin });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });

    const garden = world.origin + "/g/" + id;
    const imageUrl = garden + "/banner.png";
    const preview = page.waitForResponse(response => response.url() === imageUrl);
    await page.goto(world.origin + "/owner");
    const heading = page.getByRole("heading", { name: "Add your garden to a GitHub README" });
    await expect(heading).toBeVisible();
    const image = page.getByRole("img", { name: "My RepoGarden" });
    await expect(image).toHaveAttribute("src", imageUrl);
    const link = page.getByRole("link", { name: "My RepoGarden" });
    await expect(link).toHaveAttribute("href", garden);
    const anonymous = await world.request("/g/" + id + "/banner.png", { headers: { Accept: "image/png" } });
    expect(anonymous.status).toBe(200);
    expect(await (await preview).body()).toEqual(Buffer.from(await anonymous.arrayBuffer()));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    for (const control of [link, page.getByRole("button", { name: "Copy Markdown" })]) {
      const box = await control.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }

    const markdown = `[![My RepoGarden](${imageUrl})](${garden})`;
    const snippet = page.getByRole("textbox", { name: "README Markdown" });
    const copy = page.getByRole("button", { name: "Copy Markdown" });
    await expect(snippet).toHaveValue(markdown);
    await copy.click();
    await expect(page.getByText("Markdown copied.", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(markdown);

    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: () => Promise.reject(new Error("Clipboard denied")),
      });
    });
    await copy.click();
    await expect(page.getByText("Copy the selected Markdown.", { exact: true })).toBeVisible();
    await expect(snippet).toBeFocused();
    expect(await snippet.evaluate((field: HTMLTextAreaElement) =>
      field.value.slice(field.selectionStart, field.selectionEnd))).toBe(markdown);

    await page.goto(garden);
    const seeds = bannerSeeds.slice(0, 6);
    for (const seed of seeds)
      await expect(page.locator(`world-portrait[data-seed="${seed}"] canvas[data-pose="rest"]`)).toBeAttached();
    const differingPixels = await page.evaluate(async ({ seeds, imageUrl, emptyUrl }) => {
      const image = async (url: string) => {
        const png = new Image();
        png.src = url;
        await png.decode();
        return png;
      };
      const canvas = () => {
        const surface = document.createElement("canvas");
        surface.width = 640;
        surface.height = 96;
        const ctx = surface.getContext("2d")!;
        ctx.imageSmoothingEnabled = false;
        return ctx;
      };
      const actual = canvas(), expected = canvas();
      actual.drawImage(await image(imageUrl), 0, 0);
      expected.drawImage(await image(emptyUrl), 0, 0);
      const row = [];
      let nativeWidth = 0;
      for (const seed of seeds) {
        const rest = document.querySelector<HTMLCanvasElement>(`world-portrait[data-seed="${seed}"] canvas`)!;
        const pixels = rest.getContext("2d")!.getImageData(0, 0, 32, 32).data;
        let left = 32, right = 0;
        for (let p = 3; p < pixels.length; p += 4) {
          if (pixels[p] === 0) continue;
          const x = (p >> 2) % 32;
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
        const width = right - left + 1;
        const total = nativeWidth + (row.length ? 2 : 0) + width;
        if (total > 188) break;
        nativeWidth = total;
        row.push({ rest, left, width });
      }
      let x = 124 + Math.floor((188 - nativeWidth) / 2);
      for (const { rest, left, width } of row) {
        expected.drawImage(rest, left, 0, width, 32, x * 2, 28, width * 2, 64);
        x += width + 2;
      }
      // The empty garden has its own title. Compare the creature field only.
      const a = actual.getImageData(248, 28, 392, 68).data;
      const b = expected.getImageData(248, 28, 392, 68).data;
      return a.reduce((count, value, i) => count + Number(value !== b[i]), 0);
    }, { seeds, imageUrl, emptyUrl: world.origin + "/g/" + emptyId + "/banner.png" });
    expect(differingPixels).toBe(0);

    await world.mode("read_only");
    await page.goto(world.origin + "/owner");
    await expect(heading).toBeVisible();
    await world.admin("gardens/" + id + "/visibility", { hidden: true });
    await page.reload();
    await expect(page.getByRole("button", { name: "Withdraw garden" })).toBeVisible();
    await expect(heading).toHaveCount(0);
    await world.admin("gardens/" + id + "/visibility", { hidden: false });
    await world.mode("closed");
    await page.reload();
    await expect(page.getByRole("button", { name: "Withdraw garden" })).toBeVisible();
    await expect(heading).toHaveCount(0);
    await world.mode("open");
    await db.prepare("DELETE FROM installations WHERE garden_id=?").bind(id).run();
    await page.reload();
    await expect(page.getByRole("button", { name: "Withdraw garden" })).toBeVisible();
    await expect(heading).toHaveCount(0);
  } finally {
    await page.close();
    await world.close();
  }
});
