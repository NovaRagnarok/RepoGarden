import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { localWorld } from "./local-world";

test("world-browser-egress · a real anonymous visit uses only built assets and public reads", async ({ browser }) => {
  test.setTimeout(90_000);
  const world = await localWorld();
  const context = await browser.newContext({ serviceWorkers: "block", reducedMotion: "reduce" });
  try {
    await world.mode("open");
    const owner = await world.login(17);
    const seed=owner.seed;
    await world.tomorrow();
    const manifest = JSON.parse(await readFile(".world/web/.vite/manifest.json", "utf8"))["index.html"];
    const allowed = new Set(["/", "/g/" + owner.id, "/v1/meadow", "/v1/gardens/" + owner.id,
      ...[manifest.file, ...manifest.css, ...manifest.assets].map(file => "/" + file)]);
    const violations: string[] = [], publicReads: string[] = [];
    await context.routeWebSocket("**/*", socket => { violations.push(socket.url()); socket.close(); });
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== world.origin || request.method() !== "GET" || !allowed.has(url.pathname + url.search)) {
        violations.push(request.url());
        return route.abort();
      }
      if (url.pathname.startsWith("/v1/")) publicReads.push(url.pathname);
      return route.continue();
    });
    context.on("requestfailed", req => violations.push(req.url()));
    context.on("request", req => { if (req.redirectedFrom()) violations.push(req.url()); });
    const page = await context.newPage();
    const browserErrors: string[] = [];
    page.on("pageerror", error => browserErrors.push(error.message));
    page.on("console", message => { if (message.type() === "error") browserErrors.push(message.text()); });
    await page.goto(world.origin);
    await expect(page.getByRole("img")).toHaveCount(1);
    await expect(page.getByRole("img")).toHaveAttribute("data-pose", "rest");
    await page.locator(".habitat-actor").focus();
    await page.locator('.habitat-card a[href="/g/' + owner.id + '"]').click();
    await expect(page.getByRole("img")).toHaveAttribute("data-pose", "rest");
    await page.locator(".habitat-actor").focus();
    const link = page.getByRole("link", { name: "View on GitHub" });
    await link.hover();
    await expect(link).toHaveAttribute("href", "/v1/gardens/" + owner.id + "/links/" + seed);
    expect(publicReads).toEqual(["/v1/meadow", "/v1/gardens/" + owner.id]);
    expect(await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter(font => font.status === "loaded").map(font => font.family).sort();
    })).toEqual(["Atkinson", "Pixelify"]);
    expect(browserErrors).toEqual([]);
    expect(violations).toEqual([]);
  } finally { await context.close(); await world.close(); }
});

test("closed signed-out owner form loads without assets and submits to GitHub sign-in", async ({ page }) => {
  const world = await localWorld();
  try {
    await world.mode("closed");
    const manifest = JSON.parse(await readFile(".world/web/.vite/manifest.json", "utf8"))["index.html"];
    for (const file of [manifest.file, ...manifest.css, ...manifest.assets]) {
      expect((await world.request("/" + file)).status, file).toBe(503);
    }
    expect((await world.request("/")).status).toBe(503);
    const requests: string[] = [];
    page.on("request", req => requests.push(req.method() + " " + req.url()));
    await page.setViewportSize({ width: 360, height: 780 });
    const response = await page.goto(world.origin + "/owner");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Your garden" })).toBeVisible();
    const form = page.locator("form");
    await expect(form).toHaveAttribute("method", "post");
    await expect(form).toHaveAttribute("action", "/auth/github/start");
    await expect(page.locator("main")).toHaveCSS("background-color", "rgb(255, 243, 215)");
    await expect(form.locator("button")).toHaveCSS("background-color", "rgb(162, 62, 44)");
    expect(requests).toEqual(["GET " + world.origin + "/owner"]);
    let submitted = false;
    await page.route(world.origin + "/auth/github/start", async route => {
      expect(route.request().method()).toBe("POST");
      const oauth = await route.fetch({ maxRedirects: 0 });
      expect(oauth.status()).toBe(302);
      expect(new URL(oauth.headers()["location"]).origin).toBe("https://github.com");
      submitted = true;
      await route.fulfill({ status: 204 });
    });
    await form.locator("button").click();
    expect(submitted).toBe(true);
    expect(requests).toEqual(["GET " + world.origin + "/owner", "POST " + world.origin + "/auth/github/start"]);
  } finally {
    await world.close();
  }
});
