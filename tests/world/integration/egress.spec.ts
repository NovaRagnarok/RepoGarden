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
    const seed = "a".repeat(64);
    const checked = await world.request("/v1/me/link-check", {
      method: "POST", headers: owner.headers, body: JSON.stringify({ publicRepoId: 17 })
    });
    expect(checked.status).toBe(200);
    const { proof } = await checked.json();
    const publish = await world.request("/v1/me/snapshot", {
      method: "PUT", headers: { ...owner.headers, "If-Match": '"0"', "World-Link-Proof": Buffer.from(JSON.stringify([proof])).toString("base64url") },
      body: JSON.stringify({ schemaVersion: 1, creatures: [{ seed, mood: "unknown", publicRepoId: 17 }] })
    });
    expect(publish.status).toBe(200);
    await world.tomorrow();
    const manifest = JSON.parse(await readFile(".world/web/.vite/manifest.json", "utf8"))["index.html"];
    const allowed = new Set(["/", "/g/" + owner.id, "/v1/meadow", "/v1/gardens/" + owner.id,
      ...[manifest.file, ...manifest.css].map(file => "/" + file)]);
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
    await page.goto(world.origin);
    await expect(page.getByRole("img")).toHaveCount(1);
    await page.locator('figure a[href="/g/' + owner.id + '"]').click();
    const link = page.getByRole("link", { name: "View on GitHub" });
    await link.hover();
    await expect(link).toHaveAttribute("href", "/v1/gardens/" + owner.id + "/links/" + seed);
    expect(publicReads).toEqual(["/v1/meadow", "/v1/gardens/" + owner.id]);
    expect(violations).toEqual([]);
  } finally { await context.close(); await world.close(); }
});
