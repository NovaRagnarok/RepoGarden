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
async function admitted(f: Fixture) {
  await f.mode("open");
  await f.request("/v1/admin/invites/17", "PUT", undefined, f.operator);
}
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
    await admitted(f);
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
    await admitted(f);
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
  await admitted(f);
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

test("existing personal installation imports into the invited garden; disconnect and reconnect use the same URL", async (t) => {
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
  await error(
    await f.request(login.callback, "GET", undefined, login.cookies),
    "expired_or_used",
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
  await f.request("/v1/admin/invites/19", "PUT", undefined, f.operator);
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
  await error((await f.login()).response, "forbidden");
  await admitted(f);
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
  await error(await installReturn(f, fresh.response, 117), "expired_or_used");
});

test("paged queue survives pushes, failures and restart; hide promotes immediately and webhook removal invalidates a running poll", async (t) => {
  const f = await fixture(t);
  await admitted(f);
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
      await admitted(f);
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
  await admitted(f);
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
  await error(
    await f.request(
      "/auth/github/callback?code=fake&state=" + state + "&installation_id=117",
      "GET",
      undefined,
      { Cookie: "oauth=wrong" },
    ),
    "expired_or_used",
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
  await admitted(f);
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
  await admitted(f);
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
  await admitted(f);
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
      await admitted(f);
      await f.request("/v1/admin/invites/18", "PUT", undefined, f.operator);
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
      await error((await pendingA()).response, "expired_or_used");
      assert.equal(
        (await f.login()).response.headers.get("location"),
        "/owner",
      );
    },
  );
}
