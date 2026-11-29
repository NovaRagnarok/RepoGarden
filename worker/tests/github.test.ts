import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { fixture, first, origin, error } from "./harness";
import { repo, installation } from "../../tests/world/github-fixture";
import { bindings } from "../../tests/world/github-fixture";
type Fixture = Awaited<ReturnType<typeof fixture>>;

const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
async function installReturn(f: Fixture, response: Response, id: number) {
  const url = new URL(response.headers.get("location")!);
  assert.equal(url.pathname, "/apps/fixture-app/installations/new");
  return f.request(
    "/auth/github/callback?state=" +
      url.searchParams.get("state") +
      "&code=install&installation_id=" +
      id,
    "GET",
    undefined,
    { Cookie: cookies(response) },
  );
}
async function hook(
  f: Fixture,
  event: string,
  payload: unknown,
  id = randomUUID(),
) {
  const body = JSON.stringify(payload);
  return f.request("/webhooks/github", "POST", body, {
    "x-github-delivery": id,
    "x-github-event": event,
    "x-hub-signature-256":
      "sha256=" +
      createHmac("sha256", bindings.GITHUB_WEBHOOK_SECRET)
        .update(body)
        .digest("hex"),
  });
}

async function waitForSync(f: Fixture) {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (
      await f.db
        .prepare(
          "SELECT 1 FROM installations WHERE installation_id=117 AND lease IS NULL AND due_at>?",
        )
        .bind(f.clock.ms / 1000)
        .first()
    )
      return;
    await setTimeout(20);
  }
  assert.fail("Installation sync did not finish");
}

test(
  "signed additions import publicly without a poll and duplicate deliveries share one sync",
  { timeout: 15000 },
  async (t) => {
    const f = await fixture(t);
    await f.mode("open");
    const provider = f.stub.stub;
    provider.repositories = () => [];
    const login = await f.login();
    const me = await (
      await f.request("/v1/me", "GET", undefined, {
        Cookie: cookies(login.response),
      })
    ).json();
    const roster = async () =>
      (await f.request("/v1/gardens/" + me.gardenId)).json();
    assert.deepEqual((await roster()).creatures, []);

    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let listings = 0;
    provider.beforePage = async () => {
      listings++;
      entered.resolve();
      await release.promise;
    };
    const added = repo(17);
    provider.repositories = () => [added];
    const selection = {
      installation: { id: 117 },
      action: "added",
      repositories_added: [added],
    };
    const delivery = randomUUID();
    try {
      assert.equal(
        (await hook(f, "installation_repositories", selection, delivery))
          .status,
        204,
      );
      await entered.promise;
      assert.equal(
        (await hook(f, "installation_repositories", selection, delivery))
          .status,
        204,
      );
      assert.deepEqual((await roster()).creatures, []);
    } finally {
      release.resolve();
    }
    await waitForSync(f);
    assert.deepEqual(
      (await roster()).creatures.map((r) => r.name),
      ["sprout"],
    );
    assert.equal(listings, 1);
  },
);

test(
  "removal wins over a kicked sync and reconciliation waits for its lease",
  { timeout: 15000 },
  async (t) => {
    const f = await fixture(t);
    await f.mode("open");
    const login = await f.login();
    const me = await (
      await f.request("/v1/me", "GET", undefined, {
        Cookie: cookies(login.response),
      })
    ).json();
    const roster = async () =>
      (await f.request("/v1/gardens/" + me.gardenId)).json();
    assert.equal((await roster()).creatures.length, 1);

    const firstPage = Promise.withResolvers<void>(),
      releaseFirst = Promise.withResolvers<void>();
    const secondPage = Promise.withResolvers<void>(),
      releaseSecond = Promise.withResolvers<void>();
    const provider = f.stub.stub;
    let listings = 0;
    const added = repo(17, 21, true);
    provider.repositories = () => [repo(17), added];
    provider.beforePage = async () => {
      if (++listings === 1) {
        firstPage.resolve();
        await releaseFirst.promise;
      } else {
        secondPage.resolve();
        await releaseSecond.promise;
      }
    };
    try {
      assert.equal(
        (
          await hook(f, "installation_repositories", {
            installation: { id: 117 },
            action: "added",
            repositories_added: [added],
          })
        ).status,
        204,
      );
      await firstPage.promise;
      const lease = () =>
        f.db.prepare("SELECT lease FROM installations").first("lease");
      const originalLease = await lease();
      provider.repositories = () => [added];
      assert.equal(
        (
          await hook(f, "installation_repositories", {
            installation: { id: 117 },
            action: "removed",
            repositories_removed: [{ id: 17 }],
          })
        ).status,
        204,
      );
      assert.equal(await lease(), originalLease);
      assert.deepEqual((await roster()).creatures, []);
      releaseFirst.resolve();
      await secondPage.promise;
      assert.deepEqual((await roster()).creatures, []);
    } finally {
      releaseFirst.resolve();
      releaseSecond.resolve();
    }
    await waitForSync(f);
    assert.deepEqual(
      (await roster()).creatures.map((r) => r.name),
      [null],
    );
    assert.equal(listings, 2);
  },
);

test("webhook kicks honor Retry-After and resume when due", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  await f.login();
  const provider = f.stub.stub;
  let listings = 0;
  provider.beforePage = async () => {
    listings++;
  };
  provider.failPage = 1;
  const settingsChanged = (action: string) =>
    hook(f, "installation", { installation: { id: 117 }, action });
  assert.equal((await settingsChanged("created")).status, 204);
  await waitForSync(f);
  const due = () =>
    f.db.prepare("SELECT due_at FROM installations").first("due_at");
  const retryAt = f.clock.ms / 1000 + 3600;
  assert.equal(await due(), retryAt);

  provider.failPage = 0;
  assert.equal((await settingsChanged("new_permissions_accepted")).status, 204);
  assert.equal(await due(), retryAt);
  assert.equal(listings, 1);
  f.clock.ms += 3600000;
  assert.equal((await settingsChanged("new_permissions_accepted")).status, 204);
  await waitForSync(f);
  assert.equal(listings, 2);

  const madePrivate = repo(17, 17, true);
  provider.repositories = () => [madePrivate];
  assert.equal(
    (
      await hook(f, "repository", {
        installation: { id: 117 },
        action: "privatized",
        repository: madePrivate,
      })
    ).status,
    204,
  );
  await waitForSync(f);
  assert.equal(listings, 3);
});

test("existing personal installation imports into the upgraded garden; disconnect and reconnect use the same URL", async (t) => {
  const garden = "1".padStart(32, "0"),
    other = "2".padStart(32, "0");
  const f = await fixture(t, async (db) => {
    await db.batch([
      db.prepare("UPDATE settings SET mode='open'"),
      db.prepare("INSERT INTO invites VALUES(17)"),
      db
        .prepare("INSERT INTO gardens(id,github_id) VALUES(?,17),(?,18)")
        .bind(garden, other),
      db.prepare("INSERT INTO blocks VALUES(?,?)").bind(garden, other),
      db
        .prepare(
          "INSERT INTO reports(reporter,target,reason,created_at) VALUES(?,?,'abuse',1)",
        )
        .bind(garden, other),
    ]);
  });
  for (const table of ["blocks", "reports", "invites"])
    assert.equal(
      await f.db.prepare("SELECT count(*) n FROM " + table).first("n"),
      1,
    );
  const provider = f.stub.stub;
  provider.repositories = (owner) => owner === 17 ? [repo(17), repo(17, 18, true)] : [repo(owner)];
  let login = await f.login();
  assert.equal(login.response.headers.get("location"), "/owner");
  const owner = { Cookie: cookies(login.response), Origin: origin };
  const roster = async () => (await f.request("/v1/gardens/" + garden)).json();
  const first = await roster();
  assert.equal(first.creatures.length, 2);
  assert.deepEqual(
    first.creatures.map((r) => r.name).sort(),
    [null, "sprout"].sort(),
  );
  assert.equal(
    (await (await f.request("/v1/me", "GET", undefined, owner)).json())
      .settingsUrl,
    "https://github.com/settings/installations/117",
  );
  assert.equal(
    (await f.request(login.callback, "GET", undefined, login.cookies)).headers.get("location"),
    "/owner?signin=expired",
  );
  assert.equal(
    (await f.request("/v1/me/installation", "DELETE", undefined, owner)).status,
    204,
  );
  assert.deepEqual((await roster()).creatures, []);
  login = await f.login();
  assert.equal(login.response.headers.get("location"), "/owner");
  assert.deepEqual(await roster(), first);
  const namesPath = "/v1/me/repository-names";
  const currentOwner = { Cookie: cookies(login.response), Origin: origin };
  f.stub.id = 19;
  const otherOwner = { Cookie: cookies((await f.login()).response), Origin: origin };
  f.stub.id = 17;
  provider.pageSize = 1;
  const names = () => f.request(namesPath, "GET", undefined, currentOwner);
  const privateSeed = first.creatures.find((r) => r.name === null).seed;
  const allowed = await names();
  assert.equal(allowed.headers.get("Cache-Control"), "no-store, no-transform");
  assert.equal(allowed.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.deepEqual(await allowed.json(), {
    available: true,
    names: [
      { seed: first.creatures.find((r) => r.name === "sprout").seed, name: "sprout" },
      { seed: privateSeed, name: "PRIVATE_SENTINEL" },
    ],
  });
  await error(await f.request(namesPath), "unauthenticated");
  for (const headers of [
    { ...currentOwner, Origin: "https://other.invalid" },
    { ...currentOwner, "Sec-Fetch-Site": "same-site" },
  ]) {
    await error(await f.request(namesPath, "GET", undefined, headers), "forbidden");
  }
  const otherNames = await (await f.request(namesPath, "GET", undefined, otherOwner)).json();
  assert.equal(otherNames.available, true);
  assert.deepEqual(otherNames.names.map((r) => r.name), ["sprout"]);
  assert.doesNotMatch(await (await f.request("/v1/me", "GET", undefined, currentOwner)).text(), /PRIVATE_SENTINEL/);
  provider.publicRepo = (id) => repo(17, id, true);
  const privateRoster = await roster();
  assert.ok(privateRoster.creatures.every((r) => r.name === null));
  provider.failPage = 2;
  assert.deepEqual(await (await names()).json(), { available: false, names: [] });
  await f.refresh();
  for (const path of [
    "/",
    "/owner",
    "/g/" + garden,
    "/assets/fixture.js",
    "/v1/meadow",
    "/v1/gardens/" + garden,
    ...privateRoster.creatures.map(
      (r) => "/v1/gardens/" + garden + "/links/" + r.seed,
    ),
  ]) {
    const response = await f.request(path);
    assert.doesNotMatch(
      (await response.text()) + JSON.stringify([...response.headers]),
      /PRIVATE_SENTINEL|installation_id|public_repo_id/,
    );
  }
  assert.doesNotMatch(f.runtimeLogs.join(""), /PRIVATE_SENTINEL/);
  for (const { name } of (
    await f.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*'",
      )
      .all()
  ).results) {
    assert.doesNotMatch(
      JSON.stringify(
        (await f.db.prepare('SELECT * FROM "' + name + '"').all()).results,
      ),
      /PRIVATE_SENTINEL/,
    );
  }
  for (const creature of privateRoster.creatures)
    assert.equal(
      (await f.request("/v1/gardens/" + garden + "/links/" + creature.seed))
        .status,
      404,
    );
});

test("install intent verifies the current user, app, personal owner and installation id", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const provider = f.stub.stub;
  provider.installations = () => [
    installation(99),
    { ...installation(17), account: { type: "Organization", id: 17 } },
    { ...installation(17), app_id: 404 },
  ];
  const rejected = await f.login();
  assert.equal(
    (await installReturn(f, rejected.response, 117)).headers.get("location"),
    "/owner?account=mismatch",
  );
  provider.installations = () => [];
  const absent = await f.login();
  provider.installations = () => [installation(17)];
  assert.equal(
    (await installReturn(f, absent.response, 999)).headers.get("location"),
    "/owner?account=mismatch",
  );
  provider.installations = () => [];
  const mismatch = await f.login();
  f.stub.id = 18;
  assert.equal(
    (await installReturn(f, mismatch.response, 117)).headers.get("location"),
    "/owner?account=mismatch",
  );
  assert.equal(
    await f.db.prepare("SELECT count(*) n FROM tracked_repos").first("n"),
    0,
  );
  f.stub.id = 17;
  const fresh = await f.login();
  provider.installations = () => [installation(17)];
  assert.equal(
    (await installReturn(f, fresh.response, 117)).headers.get("location"),
    "/owner",
  );
  assert.equal(
    await f.db.prepare("SELECT count(*) n FROM tracked_repos").first("n"),
    1,
  );
  assert.equal((await installReturn(f, fresh.response, 117)).headers.get("location"), "/owner?signin=expired");
});

test("paged queue survives pushes, failures and restart; hide promotes immediately and webhook removal invalidates a running poll", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const provider = f.stub.stub;
  provider.pageSize = 4;
  let repos = Array.from({ length: 52 }, (_, i) => ({
    ...repo(17, 1 + i, true),
    pushed_at: new Date(1700000000000 + i * 100000).toISOString(),
  }));
  provider.repositories = () => repos;
  const login = await f.login();
  const owner = { Cookie: cookies(login.response), Origin: origin };
  const me = async () =>
    (await f.request("/v1/me", "GET", undefined, owner)).json();
  const inventory = (await me()).inventory;
  assert.equal(inventory.filter((r) => r.state === "public").length, 50);
  const meadow = async () => {
    const first = await (await f.request("/v1/meadow?bucket=0")).json();
    const second = await (await f.request("/v1/meadow?bucket=1")).json();
    assert.equal(first.bucketCount, 2);
    assert.equal(second.bucketCount, 2);
    assert.ok(first.residents.length <= 48 && second.residents.length <= 48);
    return [...first.residents, ...second.residents].map((r) => r.seed).sort();
  };
  const initialSeeds = inventory.slice(0, 50).map((r) => r.seed).sort();
  assert.deepEqual(await meadow(), initialSeeds);
  const publicIds = await f.db
    .prepare(
      "SELECT repo_id FROM tracked_repos JOIN creatures USING(seed) ORDER BY ordinal",
    )
    .all();
  assert.deepEqual(
    publicIds.results.map((r) => r.repo_id),
    Array.from({ length: 50 }, (_, i) => 52 - i),
  );
  repos.reverse();
  repos[51].pushed_at = new Date().toISOString();
  await f.refresh();
  await f.rollback();
  assert.deepEqual((await me()).inventory, inventory);
  provider.failPage = 2;
  await f.refresh();
  assert.equal(
    await f.db
      .prepare("SELECT count(*) n FROM creatures WHERE mood='unknown'")
      .first("n"),
    50,
  );
  assert.deepEqual((await me()).inventory, inventory);
  provider.failPage = 0;
  f.clock.ms += 86400000;
  assert.deepEqual(await meadow(), initialSeeds);
  assert.equal(
    (
      await f.request(
        "/v1/me/creatures/" + inventory[0].seed,
        "PUT",
        { hidden: true },
        owner,
      )
    ).status,
    204,
  );
  assert.equal((await me()).inventory[50].state, "public");
  assert.deepEqual(await meadow(), inventory.slice(1, 51).map((r) => r.seed).sort());
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  provider.beforePage = async () => {
    entered.resolve();
    await release.promise;
  };
  const pending = f.refresh();
  await entered.promise;
  const payload = {
    installation: { id: 117 },
    action: "removed",
    repositories_removed: [{ id: 11 }],
  };
  const id = randomUUID();
  repos = repos.filter((r) => r.id !== 11);
  try {
    assert.equal(
      (await hook(f, "installation_repositories", payload, id)).status,
      204,
    );
  } finally {
    release.resolve();
  }
  await pending;
  assert.equal((await me()).inventory.length, 51);
  const afterRemoval = (await me()).inventory;
  assert.deepEqual(await meadow(), afterRemoval.filter((r) => r.state === "public").map((r) => r.seed).sort());
  await hook(f, "installation_repositories", payload, id);
  await f.refresh();
  await f.rollback();
  assert.equal((await me()).inventory.length, 51);
  await hook(f, "installation", {
    installation: { id: 117 },
    action: "suspend",
  });
  assert.equal(
    await f.db.prepare("SELECT count(*) n FROM creatures").first("n"),
    0,
  );
  await hook(f, "github_app_authorization", {
    action: "revoked",
    sender: { id: 17 },
  });
  await error(
    await f.request("/v1/me", "GET", undefined, owner),
    "unauthenticated",
  );
  assert.equal(
    await f.db.prepare("SELECT count(*) n FROM installations").first("n"),
    0,
  );
});

for (const action of [
  "hide",
  "suspend",
  "uninstall",
  "revoke",
  "disconnect",
] as const) {
  test(
    action + " during a poll survives stale completion, replay and restart",
    async (t) => {
      const f = await fixture(t);
      await f.mode("open");
      const login = await f.login();
      const headers = { Cookie: cookies(login.response), Origin: origin };
      const me = await (
        await f.request("/v1/me", "GET", undefined, headers)
      ).json();
      const seed = me.inventory[0].seed;
      const entered = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      f.stub.stub.beforePage = async () => {
        entered.resolve();
        await release.promise;
      };
      const pending = f.refresh();
      await entered.promise;
      const delivery = randomUUID();
      const withdraw = () =>
        action === "hide"
          ? f.request(
              "/v1/me/creatures/" + seed,
              "PUT",
              { hidden: true },
              headers,
            )
          : action === "disconnect"
            ? f.request("/v1/me/installation", "DELETE", undefined, headers)
            : action === "revoke"
              ? hook(
                  f,
                  "github_app_authorization",
                  { action: "revoked", sender: { id: 17 } },
                  delivery,
                )
              : hook(
                  f,
                  "installation",
                  {
                    action: action === "suspend" ? "suspend" : "deleted",
                    installation: { id: 117 },
                  },
                  delivery,
                );
      try {
        assert.equal((await withdraw()).status, 204);
      } finally {
        release.resolve();
      }
      await pending;
      await withdraw();
      f.stub.stub.suspended = action === "suspend";
      await f.refresh();
      await f.rollback();
      assert.deepEqual(
        (await (await f.request("/v1/gardens/" + me.gardenId)).json())
          .creatures,
        [],
      );
      assert.equal(
        (await f.request("/v1/gardens/" + me.gardenId + "/links/" + seed))
          .status,
        404,
      );
      if (action === "suspend") {
        f.stub.stub.suspended = false;
        await hook(f, "installation", {
          action: "unsuspend",
          installation: { id: 117 },
        });
        await waitForSync(f);
        assert.equal(
          (await (await f.request("/v1/gardens/" + me.gardenId)).json())
            .creatures.length,
          1,
        );
      }
    },
  );
}

test("cancel, misplaced callbacks and retired writers cannot import", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  assert.equal(
    (await f.login(true)).response.headers.get("location"),
    "/owner",
  );
  const start = await f.request("/auth/github/start", "POST", undefined, {
    Origin: origin,
  });
  const state = new URL(start.headers.get("location")!).searchParams.get(
    "state",
  );
  assert.equal(
    (await f.request(
      "/auth/github/callback?code=fake&state=" + state + "&installation_id=117",
      "GET",
      undefined,
      { Cookie: "oauth=wrong" },
    )).headers.get("location"),
    "/owner?signin=expired",
  );
  await error(
    await f.request("/auth/github/start", "POST", undefined, {
      Origin: "https://elsewhere.invalid",
    }),
    "forbidden",
  );
  assert.equal(
    await f.db.prepare("SELECT count(*) n FROM installations").first("n"),
    0,
  );
  const owner = await f.seedOwner(first, 17);
  for (const [path, method] of [
    ["/pair/old", "GET"],
    ["/v1/pairings", "POST"],
    ["/v1/pairings/old/approve", "POST"],
    ["/v1/pairings/old/redeem", "POST"],
    ["/v1/me/credential", "DELETE"],
    ["/v1/me/snapshot", "GET"],
    ["/v1/me/snapshot", "PUT"],
    ["/v1/me/link-check", "POST"],
  ])
    assert.equal(
      (await f.request(path, method, undefined, owner)).status,
      404,
      path,
    );
});

test("paused modes withdraw without promotion; reselect and unhide retain the seed and join the end", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const all = Array.from({ length: 52 }, (_, i) => repo(17, i + 1, true));
  let selected = all;
  f.stub.stub.repositories = () => selected;
  const owner = { Cookie: cookies((await f.login()).response), Origin: origin };
  const inventory = async () =>
    (await (await f.request("/v1/me", "GET", undefined, owner)).json())
      .inventory;
  const initial = await inventory();
  const hide = (seed: string, hidden: boolean) =>
    f.request("/v1/me/creatures/" + seed, "PUT", { hidden }, owner);
  for (const mode of ["read_only", "closed"]) {
    await f.mode(mode);
    assert.equal((await hide(initial[0].seed, true)).status, 204);
    await error(await hide(initial[0].seed, false), mode);
    await f.refresh();
    assert.equal(
      (await inventory()).filter((r) => r.state === "public").length,
      49,
    );
  }
  selected = all.slice(1);
  await f.refresh();
  await f.mode("open");
  selected = all;
  await f.refresh();
  const after = await inventory();
  assert.deepEqual(after.at(-1), { seed: initial[0].seed, state: "hidden" });
  assert.equal((await hide(initial[0].seed, false)).status, 204);
  assert.deepEqual((await inventory()).at(-1), {
    seed: initial[0].seed,
    state: "waiting",
  });
});

test("missed lifecycle delivery is recovered by the installation status poll", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  await f.login();
  f.stub.stub.suspended = true;
  await f.refresh();
  assert.equal(
    await f.db.prepare("SELECT count(*) AS n FROM creatures").first("n"),
    0,
  );
  f.stub.stub.suspended = false;
  await f.refresh();
  assert.equal(
    await f.db.prepare("SELECT count(*) AS n FROM creatures").first("n"),
    1,
  );
  f.stub.stub.deleted = true;
  await f.refresh();
  assert.equal(
    await f.db.prepare("SELECT count(*) AS n FROM installations").first("n"),
    0,
  );
});

test("complete poll restores reselected repositories after a missed addition and preserves owner hides", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const selected = [repo(17, 21, true), repo(17, 22, true)];
  let upstream = selected;
  f.stub.stub.repositories = () => upstream;
  const headers = {
    Cookie: cookies((await f.login()).response),
    Origin: origin,
  };
  const read = async () =>
    (await (await f.request("/v1/me", "GET", undefined, headers)).json())
      .inventory;
  const [visible, hidden] = await read();
  assert.equal(
    (
      await f.request(
        "/v1/me/creatures/" + hidden.seed,
        "PUT",
        { hidden: true },
        headers,
      )
    ).status,
    204,
  );
  upstream = [];
  await hook(f, "installation_repositories", {
    installation: { id: 117 },
    action: "removed",
    repositories_removed: selected,
  });
  await waitForSync(f);
  assert.deepEqual(await read(), []);
  // The owner selected both again before polling. GitHub's addition delivery was missed.
  upstream = selected;
  await f.refresh();
  assert.deepEqual(await read(), [visible, { ...hidden, state: "hidden" }]);
});

for (const action of ["disconnect", "revocation", "withdrawal"] as const) {
  test(
    action + " invalidates only the affected owner's pending callbacks",
    async (t) => {
      const f = await fixture(t);
      await f.mode("open");
      const a = await f.login();
      const headers = { Cookie: cookies(a.response), Origin: origin };
      const pendingA = await f.startLogin();
      const pendingB = await f.startLogin();
      f.stub.id = 18;
      f.stub.stub.installations = () => [];
      const installB = await f.login();
      f.stub.stub.installations = (id) => [installation(id)];
      const result =
        action === "revocation"
          ? await hook(f, "github_app_authorization", {
              action: "revoked",
              sender: { id: 17 },
            })
          : await f.request(
              action === "withdrawal" ? "/v1/me/garden" : "/v1/me/installation",
              "DELETE",
              undefined,
              headers,
            );
      assert.equal(result.status, 204);
      assert.equal(
        (await installReturn(f, installB.response, 118)).headers.get(
          "location",
        ),
        "/owner",
      );
      assert.equal(
        (await pendingB()).response.headers.get("location"),
        "/owner",
      );
      f.stub.id = 17;
      assert.equal((await pendingA()).response.headers.get("location"), "/owner?signin=expired");
      assert.equal(
        (await f.login()).response.headers.get("location"),
        "/owner",
      );
    },
  );
}

test("a first-time owner imports public and private repositories and joins today's meadow", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  f.stub.stub.repositories = () => [repo(17), repo(17, 18, true)];
  const { response } = await f.login();
  assert.equal(response.headers.get("location"), "/owner");
  const headers = { Cookie: cookies(response) };
  const { gardenId } = await (await f.request("/v1/me", "GET", undefined, headers)).json();
  const { creatures } = await (await f.request("/v1/gardens/" + gardenId)).json();
  assert.equal(creatures.length, 2);
  assert.deepEqual(creatures.map((r) => r.name).sort(), [null, "sprout"].sort());
  const privateSeed = creatures.find((r) => r.name === null).seed;
  await error(await f.request("/v1/gardens/" + gardenId + "/links/" + privateSeed), "not_found");
  const { residents, day } = await (await f.request("/v1/meadow")).json();
  assert.equal(day, "2026-11-29");
  assert.deepEqual(residents.map((r) => r.seed).sort(), creatures.map((r) => r.seed).sort());
  assert.equal(await f.db.prepare("SELECT count(*) n FROM invites").first("n"), 0);
});

test("racing callbacks share the last garden spot and an existing owner can return", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const cap = (gardenCap: number) => f.request("/v1/admin/garden-cap", "PUT", { gardenCap }, f.operator);
  assert.equal((await cap(1)).status, 200);
  const count = () => f.db.prepare("SELECT count(*) n FROM gardens").first("n");
  async function race(accounts: [number, number]) {
    const callbacks = [await f.startLogin(), await f.startLogin()];
    const both = Promise.withResolvers<void>();
    let arrived = 0;
    f.stub.beforeGrant = async () => {
      if (++arrived === 2) both.resolve();
      await both.promise;
    };
    try {
      return await Promise.all(callbacks.map((callback, i) => callback(accounts[i])));
    } finally {
      f.stub.beforeGrant = async () => {};
    }
  }
  const raced = await race([17, 18]);
  assert.deepEqual(raced.map(({ response }) => response.headers.get("location")).sort(), [
    "/owner", "/owner?signin=full",
  ]);
  assert.equal(await count(), 1);
  const winner = raced[0].response.headers.get("location") === "/owner" ? 17 : 18;
  const loser = winner === 17 ? 18 : 17;
  const loginAs = async (account: number) => (await (await f.startLogin())(account)).response;
  const original = await f.db.prepare("SELECT id FROM gardens WHERE github_id=?").bind(winner).first("id");
  const headers = { Cookie: cookies(await loginAs(winner)), Origin: origin };
  const owner = await (await f.request("/v1/me", "GET", undefined, headers)).json();
  assert.equal(owner.gardenId, original);
  assert.equal((await f.request("/v1/me/garden", "DELETE", undefined, headers)).status, 204);
  const [a, b] = await race([loser, loser]);
  for (const { response } of [a, b]) {
    const result = await f.request("/v1/me", "GET", undefined, { Cookie: cookies(response) });
    assert.equal(result.status, 200);
  }
  assert.equal(await count(), 1);
  assert.equal((await cap(2)).status, 200);
  assert.equal((await loginAs(winner)).headers.get("location"), "/owner");
  assert.equal(await count(), 2);
  assert.equal((await cap(1)).status, 200);
  assert.equal(await count(), 2);
});

test("blocking wins over in-flight admission, installation binding and inventory sync", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const block = (id: number, method = "PUT") =>
    f.request("/v1/admin/account-blocks/" + id, method, undefined, f.operator);
  const loginAs = async (id: number) => (await (await f.startLogin())(id)).response;
  const ownerHeaders = (response: Response) => ({ Cookie: cookies(response), Origin: origin });

  const grantEntered = Promise.withResolvers<void>();
  const releaseGrant = Promise.withResolvers<void>();
  f.stub.beforeGrant = async () => {
    grantEntered.resolve();
    await releaseGrant.promise;
  };
  const admission = loginAs(19);
  await grantEntered.promise;
  try {
    assert.equal((await block(19)).status, 204);
  } finally {
    releaseGrant.resolve();
  }
  const refused = await admission;
  assert.equal(refused.headers.get("location"), "/owner?signin=restricted");
  assert.equal(refused.headers.get("set-cookie"), null);
  assert.equal((await loginAs(19)).headers.get("location"), "/owner?signin=restricted");

  const provider = f.stub.stub;
  provider.installations = () => [];
  const installIntent = await loginAs(18);
  provider.installations = (id) => [installation(id)];
  f.stub.id = 18;
  const grantReturning = Promise.withResolvers<void>();
  const releaseInstall = Promise.withResolvers<void>();
  f.stub.beforeGrant = async () => {
    grantReturning.resolve();
    await releaseInstall.promise;
  };
  const returning = installReturn(f, installIntent, 118);
  await grantReturning.promise;
  try {
    assert.equal((await block(18)).status, 204);
    assert.equal((await block(18, "DELETE")).status, 204);
  } finally {
    releaseInstall.resolve();
  }
  assert.equal((await returning).headers.get("location"), "/owner?signin=expired");
  f.stub.beforeGrant = async () => {};

  const headers = ownerHeaders(await loginAs(17));
  const me = await (await f.request("/v1/me", "GET", undefined, headers)).json();
  const [creature] = me.inventory;
  const listing = Promise.withResolvers<void>();
  const releaseListing = Promise.withResolvers<void>();
  provider.beforePage = async () => {
    listing.resolve();
    await releaseListing.promise;
  };
  const syncing = f.refresh();
  await listing.promise;
  try {
    assert.equal((await block(17)).status, 204);
  } finally {
    releaseListing.resolve();
  }
  await syncing;
  const publicPath = "/v1/gardens/" + me.gardenId;
  const visibility = (hidden: boolean) => f.request(
    "/v1/admin/gardens/" + me.gardenId + "/visibility", "PUT", { hidden }, f.operator,
  );
  await error(await f.request(publicPath), "not_found");
  await error(await f.request(publicPath + "/links/" + creature.seed), "not_found");
  await error(await visibility(false), "forbidden");
  const { residents } = await (await f.request("/v1/meadow")).json();
  assert.ok(residents.every((r) => r.gardenId !== me.gardenId));
  assert.equal(await f.db.prepare("SELECT count(*) n FROM creatures WHERE garden_id=?").bind(me.gardenId).first("n"), 0);
  const sender = await f.seedOwner(first, 20);
  const seed = "1".repeat(64);
  await f.db.prepare("INSERT INTO creatures VALUES(?,?,'active',NULL)").bind(seed, first).run();
  await error(await f.request("/v1/waves", "POST", {
    fromSeed: seed, toSeed: creature.seed, toGardenId: me.gardenId, day: "2026-11-29",
  }, sender), "not_found");

  const blockedOwner = await loginAs(17);
  assert.equal(blockedOwner.headers.get("location"), "/owner?signin=restricted");
  assert.equal((await block(17)).status, 204);
  const access = await (await f.request("/v1/me", "GET", undefined, ownerHeaders(blockedOwner))).json();
  assert.equal(access.gardenId, me.gardenId);
  assert.equal(access.connected, false);
  assert.deepEqual(access.inventory, []);
  assert.equal((await block(17, "DELETE")).status, 204);
  assert.equal((await block(17, "DELETE")).status, 204);
  await error(await f.request(publicPath), "not_found");
  assert.equal((await visibility(false)).status, 200);
  assert.deepEqual((await (await f.request(publicPath)).json()).creatures, []);
  assert.equal((await loginAs(17)).headers.get("location"), "/owner");
  assert.equal((await (await f.request(publicPath)).json()).creatures[0].seed, creature.seed);

  assert.equal((await block(17)).status, 204);
  await f.mode("closed");
  const withdrawal = ownerHeaders(await loginAs(17));
  assert.equal((await f.request("/v1/me/garden", "DELETE", undefined, withdrawal)).status, 204);
  await f.mode("open");
  assert.equal((await loginAs(17)).headers.get("location"), "/owner?signin=restricted");
});

test("paused modes refuse new gardens and preserve existing-owner sign-in and cleanup", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const { response } = await f.login();
  const original = await (await f.request("/v1/me", "GET", undefined, { Cookie: cookies(response) })).json();
  for (const mode of ["read_only", "closed"]) {
    await f.mode(mode);
    const refusal = await (await f.startLogin())(18);
    assert.equal(refusal.response.headers.get("location"), "/owner?signin=paused");
    assert.equal(refusal.response.headers.get("set-cookie"), null);
    const returning = await f.login();
    assert.equal(returning.response.headers.get("location"), "/owner");
    const headers = { Cookie: cookies(returning.response), Origin: origin };
    const me = await (await f.request("/v1/me", "GET", undefined, headers)).json();
    assert.equal(me.gardenId, original.gardenId);
    if (mode === "closed") {
      assert.match(await (await f.request("/owner?signin=paused")).text(), /Sign-ups are paused/);
      assert.match(await (await f.request("/owner?signin=expired")).text(), /This sign-in is no longer valid/);
      assert.equal((await f.request("/v1/me/installation", "DELETE", undefined, headers)).status, 204);
      assert.equal((await f.request("/v1/me/garden", "DELETE", undefined, headers)).status, 204);
    }
  }
});
