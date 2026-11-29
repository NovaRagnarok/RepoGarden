import { expect, test } from "@playwright/test";
test("fixture portrait paints both public frame dimensions", async ({ page }) => {
  await page.goto("/");
  const canvas = page.locator("canvas");
  await expect(canvas).toHaveAttribute("aria-label", /.+/);
  expect(await canvas.evaluate(c => [c.width, c.height])).toEqual([24, 12]);
});
