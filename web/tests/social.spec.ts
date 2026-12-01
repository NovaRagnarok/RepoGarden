import { expect, test, home, away, gardenName, worldName, pathOf } from "./browser";
import waves from "../../tests/world/fixtures/waves.json" with { type: "json" };
import { WORLD_MODE_HEADER } from "../../src/world/http";

const target = "/v1/gardens/" + away.gardenId;
const publicGarden = {
  gardenId: away.gardenId, creatures: [{ seed: away.seed, mood: "resting", name:"sprout", stage: null }]
};
const inventory={retrying:false,connected:true,publicGarden:false,settingsUrl:"https://github.com/settings/installations/17",inventory:[{seed:home.seed,state:"public",stage:null,unseenStage:null}]};

test("world-browser-egress · anonymous navigation, motion, return, withdrawal and empty meadow", async ({ page, world }) => {
  await page.clock.install();
  world.on("GET " + target, { body: publicGarden });
  await page.goto("/");
  await expect(page.getByRole("img")).toHaveCount(2);
  await page.clock.runFor(1100);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".habitat-stage").getByRole("button", { name: worldName(away.seed) }).focus();
  const gardenTitle = gardenName(away.gardenId) + "'s garden";
  const gardenLink = page.getByRole("link", { name: "Visit " + gardenTitle, exact: true });
  await expect(gardenLink).toHaveAttribute("href", "/g/" + away.gardenId);
  await gardenLink.click();
  const heading = page.getByRole("heading", { name: gardenTitle, exact: true });
  await expect(heading).toBeInViewport({ ratio: 1 });
  expect((await heading.boundingBox())!.y).toBeLessThan((await page.locator(".habitat-stage").boundingBox())!.y + 24);
  await page.locator(".habitat-stage").getByRole("button", { name: "sprout" }).focus();
  await expect(page.locator(".habitat-card")).toContainText("Mood: resting");
  await expect(page.locator(".habitat-card")).toContainText("Resting: no push in the last 7 days");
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
  await expect(page.getByText("No creatures in the meadow yet.")).toBeVisible();
  const api = world.calls.filter(r => pathOf(r).startsWith("/v1/")).map(pathOf);
  expect(api).toEqual(["/v1/meadow",target,target,"/v1/meadow"]);
  expect(world.failures).toEqual([]);
});

test("creature cards explain active mood and leave unknown mood alone", async ({ page, world }) => {
  world.on("GET " + target, { body: { ...publicGarden, creatures: [
    { seed: away.seed, mood: "unknown", name: "sprout", stage: null },
    { seed: home.seed, mood: "active", name: "fern", stage: null },
  ] } });
  await page.goto("/g/" + away.gardenId);
  const stage = page.locator(".habitat-stage");
  const card = stage.locator(".habitat-card");
  await stage.getByRole("button", { name: "fern" }).focus();
  await expect(card.locator("p")).toHaveText(["Mood: active", "Active: pushed in the last 7 days"]);
  await stage.getByRole("button", { name: "sprout" }).focus();
  await expect(card.locator("p")).toHaveText(["Mood: unknown"]);
});

test("world-browser-egress · only following a public link opens its resolver", async ({ page, world }) => {
  world.on("GET " + target, { body: publicGarden });
  const resolver = target + "/links/" + away.seed;
  await page.goto("/g/" + away.gardenId);
  const github = page.getByRole("link", { name: "View on GitHub" });
  await page.locator(".habitat-stage").getByRole("button", { name: "sprout" }).focus();
  await page.keyboard.press("Tab");
  await expect(github).toBeFocused();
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
  await expect(page.getByText(/Adding creatures and sending waves are paused/)).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(2);
  world.mode = "closed";
  world.on("GET /v1/meadow", { status: 503, body: { error: { code: "closed" } } });
  await page.clock.fastForward(60_000);
  const closed = page.locator(".page-plate");
  await expect(closed.getByRole("status")).toHaveText("The shared garden is closed.");
  await expect(closed.getByRole("link", { name: "My garden" })).toHaveAttribute("href", "/owner");
  await expect(page.getByRole("img")).toHaveCount(0);
  world.mode = "open";
  world.on("GET " + target, { body: publicGarden });
  await page.goto("/g/" + away.gardenId);
  await expect(page.getByRole("img")).toHaveCount(1);
  world.on("GET " + target, { status: 503, body: { error: { code: "upstream_unavailable" } } });
  await page.clock.fastForward(60_000);
  await expect(page.getByRole("img")).toHaveCount(0);
  await expect(page.locator(".page-plate").getByRole("status")).toHaveText("RepoGarden couldn't get the information it needed. Try again later.");
});

test("garden reads require a valid world mode before showing creatures or visit controls", async ({ page }) => {
  for (const mode of [null, "paused"]) {
    await page.route(target, route => route.fulfill({
      json: publicGarden, headers: mode === null ? {} : { [WORLD_MODE_HEADER]: mode }
    }), { times: 1 });
    await page.goto("/g/" + away.gardenId);
    await expect(page.getByText("RepoGarden couldn't finish that. Try again later.")).toBeVisible();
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
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toHaveCount(0);
});

test("two-gardens · local arrival, explicit wave, duplicate and day change", async ({ page, world }) => {
  world.owners = true;
  await page.clock.setFixedTime(new Date("2026-11-29T12:30:00Z"));
  world.on("GET " + target, { body: publicGarden });
  world.on("GET /v1/me", { body: {
    ...inventory, gardenId: home.gardenId, mode: "open",
    inventory: [{ ...inventory.inventory[0], stage: 1 }, { seed: "f".repeat(64), state: "public", stage: 4, unseenStage: null }],
  } });
  let reply = waves.created as { status: number; body: unknown };
  world.on("POST /v1/waves", r => {
    expect(r.postDataJSON()).toEqual({ ...waves.request, toSeed: away.seed });
    return reply;
  });
  await page.goto("/g/" + away.gardenId);
  await page.getByRole("button", { name: "Visit with a creature" }).click();
  const bring = page.getByRole("button", { name: "Bring creature here" });
  await expect(bring).toBeVisible(); // The private roster read has finished.
  await page.getByRole("combobox", { name: "Your creature" }).selectOption(home.seed);
  await page.getByRole("combobox", { name: "Creature to visit", exact: true }).selectOption(away.seed);
  const requestsBeforeArrival = world.calls.length;
  await bring.click();
  const guest = page.getByRole("img", { name: worldName(home.seed) });
  await expect(guest).toBeVisible();
  await expect(guest).toHaveAttribute("data-stage", "1");
  await expect(page.getByRole("img", { name: "sprout" })).toHaveAttribute("data-stage", "3");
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
  await expect(page.getByText(/The garden day changed/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("img")).toHaveCount(1);
  expect(world.calls.filter(r => r.method() !== "GET")).toHaveLength(3);
});

test("two-gardens · inbox receipts, older waves, wave back, report and block", async ({ page, world }) => {
  world.owners = true;
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  world.on("GET /v1/me", { body: { ...inventory,gardenId: away.gardenId, mode: "open" } });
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

test("signed-out owner sees the landscape, disclosure and GitHub entry", async ({ page, world }) => {
  world.owners = true;
  world.on("GET /v1/me", { status: 401, body: { error: { code: "unauthenticated" } } });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/owner");
  const scene = page.getByRole("group", { name: "Garden clearing" });
  await expect(scene.locator(".landscape")).toBeVisible();
  await expect(scene.locator(".habitat-actor")).toHaveCount(0);
  const plate = scene.locator(".scene-plate");
  await expect(plate.getByRole("heading", { name: "Start your garden" })).toBeVisible();
  await expect(plate.locator("p")).toHaveText([
    "Each repository you choose becomes a creature. Visitors see up to 50 creatures in your garden. They can also appear in the shared meadow.",
    "RepoGarden reads repository details such as names, visibility and last push dates. It never reads your code.",
    "Choose the repositories on GitHub. You can change your selection there later.",
    "Visitors see names and links for public repositories. Private repositories get generated names and no links.",
    "You can hide creatures, disconnect GitHub or withdraw your garden.",
  ]);
  await expect(plate).toBeInViewport({ ratio: 1 });
  const form = plate.locator("form");
  await expect(form).toHaveAttribute("method", "post");
  await expect(form).toHaveAttribute("action", "/auth/github/start");
  const button = form.getByRole("button", { name: "Continue with GitHub" });
  await expect(button).toBeVisible();
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test("sign-in refusals show the reason and let a visitor browse when full", async ({ page, world }) => {
  world.owners = true;
  world.on("GET /v1/me", { status: 401, body: { error: { code: "unauthenticated" } } });
  await page.goto("/owner?signin=full");
  await expect(page.getByText("There are no spaces for new gardens right now.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Browse the meadow" })).toHaveAttribute("href", "/");
  await page.goto("/owner?signin=restricted");
  await expect(page.getByText(/This GitHub account can't start a garden or connect repositories/)).toBeVisible();
  world.mode = "read_only";
  await page.goto("/owner?signin=paused");
  await expect(page.getByText(/Sign-ups are paused/)).toBeVisible();
  await page.goto("/owner?signin=expired");
  await expect(page.getByText(/This sign-in is no longer valid/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
});
test("world-mode-banners · closed owner can cancel or confirm withdrawal and sign out", async ({ page, world }) => {
  world.owners = true;
  world.mode = "closed";
  world.on("GET /v1/me", { body: { ...inventory,gardenId: home.gardenId, mode: "closed" } });
  world.on("DELETE /v1/me/garden", r => {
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
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  await expect(page.getByText("The shared garden is closed.")).toBeVisible();

  world.on("GET /v1/me", { body: { ...inventory,gardenId: away.gardenId, mode: "closed" } });
  world.on("DELETE /v1/me/session", () => {
    world.on("GET /v1/me", { status: 401, body: { error: { code: "unauthenticated" } } });
    return { status: 204 };
  });
  await page.reload();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
});

test("owner sees a partial import retry, a waiting creature and an account refusal",async({page,world})=>{
  world.owners=true;
  world.on("GET /v1/me",{body:{...inventory,mode:"open",gardenId:home.gardenId,retrying:true,
    inventory:[{seed:home.seed,state:"waiting",stage:null,unseenStage:null},{seed:away.seed,state:"hidden",stage:null,unseenStage:null}]}});
  world.on("GET /v1/me/inbox",{body:{items:[],nextBefore:null}});
  await page.goto("/owner?account=mismatch");
  await expect(page.getByText("Choose your personal GitHub account to connect your repositories.")).toBeVisible();
  await expect(page.getByText(/Couldn't read your repositories from GitHub/)).toBeVisible();
  await expect(page.locator(".habitat-roster").getByText(/Waiting for a slot/)).toBeVisible();
  await page.locator('.habitat-actor[data-state="hidden"]').focus();
  await expect(page.getByRole("button",{name:"Unhide"})).toBeVisible();
});

test("mode change during unhide removes the unavailable action",async({page,world})=>{
  world.owners=true;
  world.on("GET /v1/me",()=>({body:{...inventory,gardenId:home.gardenId,mode:world.mode,inventory:[{seed:home.seed,state:"hidden",stage:null,unseenStage:null}]}}));
  world.on("GET /v1/me/inbox",{body:{items:[],nextBefore:null}});
  world.on("PUT /v1/me/creatures/"+home.seed,()=>{
    world.mode="read_only";
    return {status:503,body:{error:{code:"read_only"}}};
  });
  await page.goto("/owner");
  await page.locator('.habitat-actor[data-state="hidden"]').focus();
  await page.getByRole("button",{name:"Unhide"}).click();
  await expect(page.getByText(/Adding creatures and sending waves are paused/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Unhide"})).toHaveCount(0);
});

test("owner summary counts public creatures up to the 50-slot cap",async({page,world})=>{
  world.owners=true;
  await page.setViewportSize({width:390,height:844});
  world.on("GET /v1/me/inbox",{body:{items:[],nextBefore:null}});
  for(const [count,waiting,message] of [
    [0,0,"No creatures yet. Choose repositories on GitHub."],
    [1,0,"One creature is in your public garden."],
    [2,0,"Two creatures are in your public garden."],
    [11,0,"11 creatures are in your public garden."],
    [50,1,"50 creatures are in your public garden."],
  ] as const) {
    world.on("GET /v1/me",{body:{...inventory,gardenId:home.gardenId,mode:"open",inventory:Array.from({length:count+waiting},(_,i)=>({
      seed:(i+1).toString(16).padStart(64,"0"),state:i<count?"public":"waiting",stage:null,unseenStage:null
    }))}});
    await page.goto("/owner");
    await expect(page.getByText(message,{exact:true})).toBeVisible();
    await expect(page.getByRole("link",{name:"Change repositories on GitHub"})).toHaveAttribute("href",inventory.settingsUrl);
    await expect(page.locator("habitat-scene world-portrait")).toHaveCount(count+waiting);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    if(waiting) {
      await expect(page.locator(".habitat-roster").getByText(/Waiting for a slot/)).toBeVisible();
    }
  }
});

test("owner selects a waiting creature by keyboard, reviews it, and changes visibility", async ({ page, world }) => {
  world.owners = true;
  let state = "waiting";
  world.on("GET /v1/me", () => ({ body: {
    ...inventory, gardenId: home.gardenId, mode: world.mode,
    inventory: [{ seed: home.seed, state, stage: null, unseenStage: null }],
  } }));
  world.on("GET /v1/me/inbox", { body: { items: [], nextBefore: null } });
  world.on("PUT /v1/me/creatures/" + home.seed, request => {
    const hidden = state !== "hidden";
    expect(request.postDataJSON()).toEqual({ hidden });
    state = hidden ? "hidden" : "public";
    return { status: 204 };
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/owner");
  const card = page.locator(".habitat-card");
  const roster = page.locator(".habitat-roster button");
  await page.locator(".habitat-roster summary").focus();
  await page.keyboard.press("Tab");
  await expect(roster).toBeFocused();
  await expect(roster).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(card).toContainText("Waiting for a slot");
  await page.keyboard.press("Tab");
  await expect(card.getByRole("button", { name: "Hide", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(roster).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(roster).toContainText("Hidden");
  await expect(page.getByText("No creatures are public right now.")).toBeVisible();
  await roster.press("Enter");
  await card.getByRole("button", { name: "Unhide" }).click();
  await expect(roster).toContainText("In your public garden");
  await expect(page.getByText("One creature is in your public garden.")).toBeVisible();

  world.mode = "read_only";
  await page.reload();
  await expect(page.getByText(/Adding creatures and sending waves are paused/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Withdraw garden" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect GitHub" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await roster.press("Enter");
  await card.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(roster).toContainText("Hidden");
  await roster.press("Enter");
  await expect(card.getByRole("button", { name: "Unhide" })).toHaveCount(0);
});

test("disconnect confirmation leaves a disconnected owner the consent form and access controls", async ({ page, world }) => {
  world.owners = true;
  let connected = true;
  world.on("GET /v1/me", () => ({ body: {
    ...inventory, gardenId: home.gardenId, mode: "open", connected,
    inventory: connected ? inventory.inventory : [], settingsUrl: null,
  } }));
  world.on("GET /v1/me/inbox", { body: { items: [], nextBefore: null } });
  world.on("DELETE /v1/me/installation", () => {
    connected = false;
    return { status: 204 };
  });
  await page.goto("/owner");
  await expect(page.getByText("One creature is in your public garden.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Change repositories on GitHub" })).toHaveCount(0);
  const publicLink = page.getByRole("link", { name: "View public garden" });
  await expect(publicLink).toHaveAttribute("href", "/g/" + home.gardenId);
  await expect(page.getByText("No waves yet.")).toBeVisible();
  const disconnect = page.getByRole("button", { name: "Disconnect GitHub" });
  page.once("dialog", dialog => dialog.dismiss());
  await disconnect.click();
  await expect(disconnect).toBeEnabled();
  expect(world.calls.filter(request => request.method() === "DELETE")).toHaveLength(0);
  page.once("dialog", dialog => dialog.accept());
  await disconnect.click();
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  await expect(page.locator("form")).toHaveAttribute("method", "post");
  await expect(page.locator("form")).toHaveAttribute("action", "/auth/github/start");
  await expect(page.locator(".habitat-actor")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Withdraw garden" })).toBeVisible();
  expect(world.calls.filter(request => request.method() === "DELETE").map(pathOf)).toEqual(["/v1/me/installation"]);
});

test("visitor can browse an empty garden, open the sign-in prompt and reach their own waves", async ({ page, world }) => {
  world.owners = true;
  world.on("GET " + target, { body: { ...publicGarden, creatures: [] } });
  world.on("GET /v1/me", { status: 401, body: { error: { code: "unauthenticated" } } });
  await page.goto("/g/" + away.gardenId);
  await expect(page.getByText("There are no creatures in this garden yet.")).toBeVisible();
  await expect(page.locator(".landscape")).toBeVisible();
  await expect(page.getByText("Visit with a creature from your public garden.", { exact: true })).toBeVisible();
  expect(world.calls.some(request => pathOf(request) === "/v1/me")).toBe(false);
  await page.getByRole("button", { name: "Visit with a creature" }).click();
  await expect(page.getByText("Sign in to bring one of your creatures.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();

  world.on("GET /v1/me", { body: { ...inventory, gardenId: away.gardenId, mode: "open" } });
  world.on("GET /v1/me/inbox", { body: { items: [], nextBefore: null } });
  await page.reload();
  await page.getByRole("button", { name: "Visit with a creature" }).click();
  await expect(page.getByText("This is your garden.")).toBeVisible();
  await page.getByRole("link", { name: "Open your waves" }).click();
  await expect(page).toHaveURL("/owner");
  await expect(page.getByText("No waves yet.")).toBeVisible();
});

test("opening, fetch failure and retry use the shared status plate", async ({ page, world }) => {
  let finish: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  world.on("GET /v1/meadow", async () => {
    await waiting;
    return { status: 503, body: { error: { code: "upstream_unavailable" } } };
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const plate = page.locator(".page-plate");
  await expect(plate.getByRole("status")).toHaveText("Opening the garden…");
  await expect(plate).toHaveCSS("background-color", "rgb(255, 243, 215)");
  await expect(plate.getByRole("status")).toHaveCSS("font-family", "Atkinson, sans-serif");
  finish!();
  await expect(plate.getByRole("status")).toContainText("couldn't get the information it needed");
  const retry = plate.getByRole("link", { name: "Try again" });
  world.on("GET /v1/meadow", { body: world.manifest });
  await retry.click();
  await expect(page.getByRole("img")).toHaveCount(2);
  await page.goto("/g/00000000000000000000000000000000");
  await expect(plate.getByRole("status")).toHaveText("This part of the garden is unavailable.");
});

test("visitor can report and block from a garden's visitor panel", async ({ page, world }) => {
  world.owners = true;
  world.on("GET " + target, { body: publicGarden });
  world.on("GET /v1/me", { body: { ...inventory, gardenId: home.gardenId, mode: "open" } });
  world.on("POST /v1/reports", request => {
    expect(request.postDataJSON()).toEqual({ gardenId: away.gardenId, reason: "privacy" });
    return { status: 202, body: { received: true } };
  });
  world.on("PUT /v1/me/blocks/" + away.gardenId, () => {
    world.on("GET " + target, { status: 404, body: { error: { code: "not_found" } } });
    return { status: 204 };
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/g/" + away.gardenId);
  await page.getByRole("button", { name: "Visit with a creature" }).click();
  const moderation = page.locator(".visitor-panel").getByText("Block or report");
  expect((await moderation.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await moderation.click();
  await page.getByLabel("Report reason").selectOption("privacy");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByText("Report received.")).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Block garden" }).click();
  await expect(page.getByText("This part of the garden is unavailable.")).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(0);
});
