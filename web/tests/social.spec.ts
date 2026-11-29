import { expect, test, home, away, gardenName, worldName, wire, pathOf } from "./browser";
import errors from "../../tests/world/fixtures/errors.json" with { type: "json" };
import waves from "../../tests/world/fixtures/waves.json" with { type: "json" };
import { WORLD_MODE_HEADER } from "../../src/world/http";

const target = "/v1/gardens/" + away.gardenId;
const publicGarden = {
  gardenId: away.gardenId, creatures: [{ seed: away.seed, mood: "resting", linked: true }]
};
const snapshot = { revision: 3, snapshot: { schemaVersion: 1, creatures: [{ seed: home.seed, mood: "unknown" }] } };

test("world-browser-egress · anonymous navigation, motion, return, withdrawal and empty meadow", async ({ page, world }) => {
  await page.clock.install();
  world.on("GET " + target, { body: publicGarden });
  await page.goto("/");
  await expect(page.getByRole("img")).toHaveCount(2);
  await page.clock.runFor(1100);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("link", { name: gardenName(away.gardenId) }).click();
  await expect(page.getByText("Mood: resting")).toBeVisible();
  const github = page.getByRole("link", { name: "View on GitHub" });
  await expect(github).toHaveAttribute("href", target + "/links/" + away.seed);
  await github.hover();
  await page.clock.runFor(1100);
  world.on("GET " + target, { status: 404, body: { error: { code: "not_found" } } });
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("img")).toHaveCount(0);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByText("This part of the garden is unavailable.")).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(0);
  world.manifest = { ...world.manifest, residents: [], bucketCount: 0 };
  await page.goBack();
  await expect(page.getByText(/Invited publishers/)).toBeVisible();
  const api = world.calls.filter(r => pathOf(r).startsWith("/v1/")).map(pathOf);
  expect(api).toEqual(["/v1/meadow",target,target,"/v1/meadow"]);
  expect(world.failures).toEqual([]);
});

test("world-browser-egress · only following a public link opens its resolver", async ({ page, world }) => {
  world.on("GET " + target, { body: publicGarden });
  const resolver = target + "/links/" + away.seed;
  await page.goto("/g/" + away.gardenId);
  const github = page.getByRole("link", { name: "View on GitHub" });
  await github.focus();
  expect(world.calls.some(r => pathOf(r) === resolver)).toBe(false);
  world.followedLink = resolver;
  world.on("GET " + resolver, { status: 404, body: { error: { code: "not_found" } } });
  await github.click();
  expect(world.calls.filter(r => pathOf(r) === resolver && r.isNavigationRequest())).toHaveLength(1);
});

test("world-mode-banners · paused browse, 60 second expiry, closure and failed revalidation", async ({ page, world }) => {
  await page.clock.install();
  world.mode = "read_only";
  await page.goto("/");
  await expect(page.getByText(/Publishing and waves are paused/)).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(2);
  world.mode = "closed";
  world.on("GET /v1/meadow", { status: 503, body: { error: { code: "closed" } } });
  await page.clock.fastForward(60_000);
  await expect(page.getByText("The shared garden is closed.")).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(0);
  world.mode = "open";
  world.on("GET " + target, { body: publicGarden });
  await page.goto("/g/" + away.gardenId);
  await expect(page.getByRole("img")).toHaveCount(1);
  world.on("GET " + target, { status: 503, body: { error: { code: "upstream_unavailable" } } });
  await page.clock.fastForward(60_000);
  await expect(page.getByRole("img")).toHaveCount(0);
  await expect(page.getByText(/reach a service/)).toBeVisible();
});

test("garden reads require a valid world mode before showing creatures or visit controls", async ({ page }) => {
  for (const mode of [null, "paused"]) {
    await page.route(target, route => route.fulfill({
      json: publicGarden, headers: mode === null ? {} : { [WORLD_MODE_HEADER]: mode }
    }), { times: 1 });
    await page.goto("/g/" + away.gardenId);
    await expect(page.getByText("Something went wrong in the garden. Try again later.")).toBeVisible();
    await expect(page.getByRole("img")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Visit with a creature" })).toHaveCount(0);
  }
});

test("a closed roster lookup clears the open garden before offering visitor sign-in", async ({ page, world }) => {
  world.owners = true;
  world.on("GET " + target, { body: publicGarden });
  world.on("GET /v1/me", () => {
    world.mode = "closed";
    world.on("GET " + target, { status: 503, body: { error: { code: "closed" } } });
    return { status: 401, body: { error: { code: "unauthenticated" } } };
  });
  await page.goto("/g/" + away.gardenId);
  await expect(page.getByRole("img")).toHaveCount(1);
  await page.getByRole("button", { name: "Visit with a creature" }).click();
  await expect(page.getByText("The shared garden is closed.")).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toHaveCount(0);
});

test("two-gardens · local arrival, explicit wave, duplicate and day change", async ({ page, world }) => {
  world.owners = true;
  await page.clock.setFixedTime(new Date("2026-11-29T12:30:00Z"));
  world.on("GET " + target, { body: publicGarden });
  world.on("GET /v1/me", { body: { gardenId: home.gardenId, mode: "open" } });
  world.on("GET /v1/me/snapshot", { body: snapshot });
  let reply = waves.created as { status: number; body: unknown };
  world.on("POST /v1/waves", r => {
    expect(r.postDataJSON()).toEqual({ ...waves.request, toSeed: away.seed });
    return reply;
  });
  await page.goto("/g/" + away.gardenId);
  await page.getByRole("button", { name: "Visit with a creature" }).click();
  const bring = page.getByRole("button", { name: "Bring creature here" });
  await expect(bring).toBeVisible(); // The private roster read has finished.
  const requestsBeforeArrival = world.calls.length;
  await bring.click();
  await expect(page.getByRole("img", { name: worldName(home.seed) })).toBeVisible();
  expect(world.calls.length).toBe(requestsBeforeArrival);
  await page.getByRole("button", { name: "Wave", exact: true }).click();
  await expect(page.getByText("Wave sent.")).toBeVisible();
  reply = waves.duplicate;
  await bring.click();
  await page.getByRole("button", { name: "Wave", exact: true }).click();
  await expect(page.getByText("You already waved to this garden today.")).toBeVisible();
  reply = { status: 409, body: { error: { code: "day_changed" } } };
  await bring.click();
  await page.getByRole("button", { name: "Wave", exact: true }).click();
  await expect(page.getByText(/new day has begun/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("img")).toHaveCount(1);
  expect(world.calls.filter(r => r.method() !== "GET")).toHaveLength(3);
});

test("two-gardens · inbox receipts, older waves, wave back, report and block", async ({ page, world }) => {
  world.owners = true;
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  world.on("GET /v1/me", { body: { gardenId: away.gardenId, mode: "open" } });
  world.on("GET /v1/me/snapshot", { body: snapshot });
  world.on("GET /v1/me/inbox", { body: { ...waves.inbox, nextBefore: 1 } });
  world.on("GET /v1/me/inbox?before=1", { body: { items: [], nextBefore: null } });
  world.on("POST /v1/waves", r => {
    const item = waves.inbox.items[0];
    expect(r.postDataJSON()).toEqual({ fromSeed: item.toSeed, toGardenId: item.fromGardenId, toSeed: item.fromSeed, day: "2026-11-30" });
    return { status: 201, body: { waveId: 2, day: "2026-11-30" } };
  });
  world.on("POST /v1/reports", r => {
    expect(r.postDataJSON()).toEqual({ gardenId: home.gardenId, reason: "impersonation" });
    return { status: 202, body: { received: true } };
  });
  world.on("PUT /v1/me/blocks/" + home.gardenId, () => {
    world.on("GET /v1/me/inbox", { body: { items: [], nextBefore: null } });
    return { status: 204 };
  });
  await page.goto("/owner");
  await expect(page.getByText(/waved to/)).toBeVisible();
  expect(world.calls.filter(r => r.method() !== "GET")).toHaveLength(0);
  await page.getByRole("button", { name: "Older waves" }).click();
  await expect(page.getByRole("button", { name: "Older waves" })).toHaveCount(0);
  await page.getByRole("button", { name: "Wave back" }).click();
  await expect(page.getByText("Wave sent.")).toBeVisible();
  await page.getByText("Block or report").click();
  await page.getByLabel("Report reason").selectOption("impersonation");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByText("Report received.")).toBeVisible();
  page.once("dialog", d => d.accept());
  await page.getByRole("button", { name: "Block garden" }).click();
  await expect(page.getByText("No waves yet.")).toBeVisible();
});

test("world-pairing · sign-in, named garden, explicit approval and contract errors", async ({ page, world }) => {
  world.owners = true;
  const pairing = wire.find(r => r.route === "POST /v1/pairings/:id/approve")!;
  world.on("GET /v1/me", { status: 401, body: { error: { code: "unauthenticated" } } });
  await page.goto("/pair/pair1");
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toHaveAttribute("href", "/auth/github/start?pair=pair1");
  world.on("GET /v1/me", { body: { gardenId: home.gardenId, mode: "open" } });
  await page.reload();
  await expect(page.getByRole("link", { name: gardenName(home.gardenId) })).toBeVisible();
  expect(world.calls.filter(r => r.method() !== "GET")).toHaveLength(0);
  const explanations = new Set<string>();
  for (const error of errors) {
    if (["closed","read_only"].includes(error.body.error.code)) continue; // revalidated mode cases below
    world.on("POST " + pairing.path, { status: error.status, body: error.body });
    await page.getByRole("button", { name: "Approve" }).click();
    const status = page.getByRole("status");
    await expect(status).toHaveText(/.+/);
    await expect(page.getByRole("button", { name: "Approve" })).toBeEnabled();
    const copy = await status.innerText();
    expect(copy).not.toContain(error.body.error.code);
    explanations.add(copy);
  }
  expect(explanations.size).toBe(errors.length - 2);
  world.on("POST " + pairing.path, r => {
    expect(r.postDataJSON()).toEqual(pairing.request);
    return { body: pairing.response };
  });
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/Paired. Return/)).toBeVisible();
});

test("world-mode-banners · closed owner can cancel or confirm withdrawal and sign out", async ({ page, world }) => {
  world.owners = true;
  world.mode = "closed";
  world.on("GET /v1/me", { body: { gardenId: home.gardenId, mode: "closed" } });
  world.on("GET /v1/me/snapshot", { body: snapshot });
  world.on("DELETE /v1/me/garden", r => {
    expect(r.headers()["if-match"]).toBe('"3"');
    world.on("GET /v1/me", { status: 401, body: { error: { code: "unauthenticated" } } });
    return { status: 204 };
  });
  await page.goto("/owner");
  await expect(page.getByText("The shared garden is closed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const withdraw = page.getByRole("button", { name: "Withdraw garden" });
  const cancelled = page.waitForEvent("dialog").then(dialog => dialog.dismiss());
  await Promise.all([cancelled, withdraw.click()]);
  await expect(withdraw).toBeEnabled();
  expect(world.calls.filter(r => r.method() === "DELETE")).toHaveLength(0);
  const confirmed = page.waitForEvent("dialog").then(dialog => dialog.accept());
  await Promise.all([confirmed, withdraw.click()]);
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
  await expect(page.getByText("The shared garden is closed.")).toBeVisible();

  world.on("GET /v1/me", { body: { gardenId: away.gardenId, mode: "closed" } });
  world.on("DELETE /v1/me/credential", () => {
    world.on("GET /v1/me", { status: 401, body: { error: { code: "unauthenticated" } } });
    return { status: 204 };
  });
  await page.reload();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
});

test("world-mode-banners · mode changes on a mutation refresh controls without a retry", async ({ page, world }) => {
  world.owners = true;
  world.on("GET /v1/me", () => ({ body: { gardenId: home.gardenId, mode: world.mode } }));
  for (const mode of ["read_only", "closed"] as const) {
    world.mode = "open";
    const error = errors.find(e => e.body.error.code === mode)!;
    world.on("POST /v1/pairings/pair1/approve", () => {
      world.mode = mode;
      return { status: error.status, body: error.body };
    });
    await page.goto("/pair/pair1");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await expect(page.getByText(mode === "closed" ? "The shared garden is closed." : /Publishing and waves are paused/)).toBeVisible();
  }
  expect(world.calls.filter(r => r.method() === "POST")).toHaveLength(2);
});
