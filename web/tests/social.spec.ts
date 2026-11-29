import { expect, test, home, away, gardenName, worldName, pathOf } from "./browser";
import waves from "../../tests/world/fixtures/waves.json" with { type: "json" };
import { WORLD_MODE_HEADER } from "../../src/world/http";

const target = "/v1/gardens/" + away.gardenId;
const publicGarden = {
  gardenId: away.gardenId, creatures: [{ seed: away.seed, mood: "resting", name:"sprout" }]
};
const inventory={retrying:false,connected:true,settingsUrl:"https://github.com/settings/installations/17",inventory:[{seed:home.seed,state:"public"}]};

test("world-browser-egress · anonymous navigation, motion, return, withdrawal and empty meadow", async ({ page, world }) => {
  await page.clock.install();
  world.on("GET " + target, { body: publicGarden });
  await page.goto("/");
  await expect(page.getByRole("img")).toHaveCount(2);
  await page.clock.runFor(1100);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: worldName(away.seed) }).focus();
  await page.getByRole("link", { name: gardenName(away.gardenId) }).click();
  await page.getByRole("button", { name: "sprout" }).focus();
  await expect(page.locator(".habitat-card")).toContainText("Mood: resting");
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

test("world-browser-egress · only following a public link opens its resolver", async ({ page, world }) => {
  world.on("GET " + target, { body: publicGarden });
  const resolver = target + "/links/" + away.seed;
  await page.goto("/g/" + away.gardenId);
  const github = page.getByRole("link", { name: "View on GitHub" });
  await page.getByRole("button", { name: "sprout" }).focus();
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
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toHaveCount(0);
});

test("two-gardens · local arrival, explicit wave, duplicate and day change", async ({ page, world }) => {
  world.owners = true;
  await page.clock.setFixedTime(new Date("2026-11-29T12:30:00Z"));
  world.on("GET " + target, { body: publicGarden });
  world.on("GET /v1/me", { body: { ...inventory,gardenId: home.gardenId, mode: "open" } });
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

test("signed-out owner sees the disclosure and GitHub entry",async({page,world})=>{
  world.owners=true;
  world.on("GET /v1/me",{status:401,body:{error:{code:"unauthenticated"}}});
  await page.goto("/owner");
  await expect(page.getByText(/Visitors see generated names for private repositories/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Continue with GitHub"})).toBeVisible();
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
    inventory:[{seed:home.seed,state:"waiting"},{seed:away.seed,state:"hidden"}]}});
  world.on("GET /v1/me/inbox",{body:{items:[],nextBefore:null}});
  await page.goto("/owner?account=mismatch");
  await expect(page.getByText("Choose your own GitHub account. Organization repositories come later.")).toBeVisible();
  await expect(page.getByText(/finish reading your repositories/)).toBeVisible();
  await page.locator(".habitat-roster summary").click();
  await expect(page.getByText(/Waiting for a slot/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Unhide"})).toBeVisible();
});

test("mode change during unhide removes the unavailable action",async({page,world})=>{
  world.owners=true;
  world.on("GET /v1/me",()=>({body:{...inventory,gardenId:home.gardenId,mode:world.mode,inventory:[{seed:home.seed,state:"hidden"}]}}));
  world.on("GET /v1/me/inbox",{body:{items:[],nextBefore:null}});
  world.on("PUT /v1/me/creatures/"+home.seed,()=>{
    world.mode="read_only";
    return {status:503,body:{error:{code:"read_only"}}};
  });
  await page.goto("/owner");
  await page.locator(".habitat-roster summary").click();
  await page.getByRole("button",{name:"Unhide"}).click();
  await expect(page.getByText(/Publishing and waves are paused/)).toBeVisible();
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
      seed:(i+1).toString(16).padStart(64,"0"),state:i<count?"public":"waiting"
    }))}});
    await page.goto("/owner");
    await expect(page.getByText(message,{exact:true})).toBeVisible();
    await expect(page.getByRole("link",{name:"Change repositories on GitHub"})).toHaveAttribute("href",inventory.settingsUrl);
    await expect(page.locator("habitat-scene world-portrait")).toHaveCount(count+waiting);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    if(waiting) {
      await page.locator(".habitat-roster summary").click();
      await expect(page.getByText(/Waiting for a slot/)).toBeVisible();
    }
  }
});
