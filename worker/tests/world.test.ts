import test from "node:test";
import assert from "node:assert/strict";
import {fixture,first,second,origin,error} from "./harness";
import manifest from "../../tests/world/fixtures/manifest.json" with { type: "json" };
import waves from "../../tests/world/fixtures/waves.json" with { type: "json" };
const seed=waves.request.fromSeed,other=waves.request.toSeed;
test("world-operations and wave inbox", async (t) => {
  const f = await fixture(t);
  await error(await f.request("/"), "closed");
  await error(await f.request("/assets/fixture.js"), "closed");
  await error(await f.request("/assets/fixture.ttf"), "closed");
  const ownerAccess = await f.request("/owner");
  assert.equal(ownerAccess.status, 200);
  assert.match(ownerAccess.headers.get("content-type")!, /text\/html/);
  const form = await ownerAccess.text();
  assert.match(form, /<form method="post" action="\/auth\/github\/start">/);
  assert.doesNotMatch(form, /(?:src=|href="\/assets|url\()/);
  await f.mode("open");
  const empty = await (await f.request("/v1/meadow")).json();
  assert.deepEqual({ ...empty, day: manifest.empty.day }, manifest.empty);
  for (const path of [
    "/",
    "/owner",
    "/g/" + first,
    "/assets/fixture.js",
  ])
    assert.equal((await f.request(path)).status, 200);
  const a = await f.seedOwner(first, 17),
    b = await f.seedOwner(second, 18);
  for(const [id,s] of [[first,seed],[second,other]]) await f.db.prepare("INSERT INTO creatures VALUES(?,?,'active',NULL)").bind(s,id).run();
  const wave = () => f.request("/v1/waves", "POST", waves.request, a);
  for (const expected of [waves.created, waves.duplicate]) {
    const r = await wave();
    assert.deepEqual(await r.json(), expected.body);
    assert.equal(r.status, expected.status);
  }
  const inbox = async () =>
    (await f.request("/v1/me/inbox", "GET", undefined, b)).json();
  assert.deepEqual(await inbox(), waves.inbox);
  await error(
    await f.request(
      "/v1/waves",
      "POST",
      { ...waves.request, toGardenId: first },
      a,
    ),
    "invalid_target",
  );
  const block = "/v1/me/blocks/" + first;
  assert.equal((await f.request(block, "PUT", undefined, b)).status, 204);
  assert.deepEqual((await inbox()).items, []);
  await error(await wave(), "not_found");
  for (const [viewer, target] of [
    [a, second],
    [b, first],
  ] as const)
    await error(
      await f.request("/v1/gardens/" + target, "GET", undefined, viewer),
      "not_found",
    );
  assert.equal((await f.request("/v1/gardens/" + first)).status, 200);
  assert.equal((await f.request(block, "DELETE", undefined, b)).status, 204);
  assert.equal(
    (
      await f.request(
        "/v1/reports",
        "POST",
        { gardenId: first, reason: "privacy" },
        b,
      )
    ).status,
    202,
  );
  f.clock.ms += 86400000;
  await error(await wave(), "day_changed");
  assert.deepEqual((await (await f.request("/v1/meadow")).json()).warmPairs, [
    [seed, other],
  ]);
  await f.mode("read_only");
  const hide = "/v1/admin/gardens/" + first + "/visibility";
  await f.request(hide, "PUT", { hidden: true }, f.operator);
  await error(await f.request("/v1/gardens/" + first), "not_found");
  await f.request(hide, "PUT", { hidden: false }, f.operator);
  assert.equal(
    (await (await f.request("/v1/meadow")).json()).residents.length,
    1,
  );
  await f.mode("closed");
  await error(await f.request("/v1/gardens/" + first), "closed");
  await error(await f.request("/g/" + first), "closed");
  assert.equal((await f.request("/owner")).status, 200);
  assert.equal((await f.request("/v1/me/garden","DELETE",undefined,a)).status,204);
  await f.rollback();
  await error(await f.request("/v1/meadow"), "closed");
  await f.mode("open");
  await error(await f.request("/v1/gardens/" + first), "not_found");
  await error(
    await f.request("/v1/me", "GET", undefined, a),
    "unauthenticated",
  );
});

test("operator authentication and invite write failures", async (t) => {
  const f = await fixture(t);
  for (const candidate of ["", "Bearer x", "Bearer operat0r"]) {
    const headers = candidate ? { Authorization: candidate } : {};
    await error(
      await f.request("/v1/admin/mode", "GET", undefined, headers),
      "unauthenticated",
    );
  }

  await f.mode("open");
  assert.equal(
    (await f.request("/v1/admin/mode", "GET", undefined, f.operator)).status,
    200,
  );
  assert.equal(
    (await f.request("/v1/admin/invites/17", "DELETE", undefined, f.operator))
      .status,
    204,
  );
  await f.db
    .prepare(
      "CREATE TRIGGER broken_invite BEFORE INSERT ON invites BEGIN SELECT RAISE(ABORT,'fault injection'); END",
    )
    .run();
  await error(
    await f.request("/v1/admin/invites/17", "PUT", undefined, f.operator),
    "internal_error",
  );
});

test("waves enforce daily limits and preserve paginated receipts", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const clients = [];
  for (let n = 1; n <= 22; n++) {
    const garden = n.toString(16).padStart(32, "0"),
      resident = n.toString(16).padStart(64, "0");
    const headers = await f.seedOwner(garden, n);
    await f.db
      .prepare("INSERT INTO creatures VALUES(?,?,'unknown',NULL)")
      .bind(resident, garden)
      .run();
    clients.push({ garden, resident, headers });
  }
  const send = (from: (typeof clients)[number], to: (typeof clients)[number]) =>
    f.request(
      "/v1/waves",
      "POST",
      {
        fromSeed: from.resident,
        toSeed: to.resident,
        toGardenId: to.garden,
        day: waves.request.day,
      },
      from.headers,
    );
  for (const peer of clients.slice(1)) {
    assert.equal((await send(peer, clients[0])).status, 201);
  }
  for (const peer of clients.slice(1, 21)) {
    assert.equal((await send(clients[0], peer)).status, 201);
  }
  await error(await send(clients[0], clients[21]), "rate_limited");
  const dup = await send(clients[0], clients[1]);
  assert.equal(dup.status, 200);
  const receipt = await dup.json();
  await f.db
    .prepare("DELETE FROM creatures WHERE seed=?")
    .bind(clients[1].resident)
    .run();
  await f.db
    .prepare("INSERT INTO creatures VALUES(?,?,'unknown',NULL)")
    .bind(clients[1].resident, clients[1].garden)
    .run();
  assert.deepEqual(await (await send(clients[0], clients[1])).json(), receipt);
  assert.deepEqual(
    (
      await (
        await f.request("/v1/me/inbox", "GET", undefined, clients[1].headers)
      ).json()
    ).items,
    [],
  );
  // A retraction removed one of the 21 inbox records. Add a new sender for the cursor boundary.
  const extra = await f.seedOwner("f".repeat(32), 999);
  await f.db
    .prepare("INSERT INTO creatures VALUES(?,?,'unknown',NULL)")
    .bind("f".repeat(64), "f".repeat(32))
    .run();
  assert.equal(
    (
      await send(
        { garden: "f".repeat(32), resident: "f".repeat(64), headers: extra },
        clients[0],
      )
    ).status,
    201,
  );
  const inbox = async (query = "") =>
    (
      await f.request(
        "/v1/me/inbox" + query,
        "GET",
        undefined,
        clients[0].headers,
      )
    ).json();
  const page = await inbox();
  assert.equal(page.items.length, 20);
  assert.equal(page.nextBefore, page.items.at(-1).waveId);
  const last = await inbox("?before=" + page.nextBefore);
  assert.equal(last.items.length, 1);
  assert.equal(last.nextBefore, null);
  assert.ok(last.items[0].waveId < page.nextBefore);
});

test("world-auth and report limits have bounded windows", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  for (let i = 0; i < 20; i++)
    assert.equal((await f.request("/auth/github/start","POST",undefined,{Origin:origin})).status, 302);
  await error(await f.request("/auth/github/start","POST",undefined,{Origin:origin}), "rate_limited");
  f.clock.ms += 300_000;
  assert.equal((await f.request("/auth/github/start","POST",undefined,{Origin:origin})).status, 302);
  const a = await f.seedOwner(first, 17);
  await f.seedOwner(second, 18);
  const report = () =>
    f.request("/v1/reports", "POST", { gardenId: second, reason: "abuse" }, a);
  for (let i = 0; i < 10; i++) assert.equal((await report()).status, 202);
  await error(await report(), "rate_limited");
  assert.equal(
    await f.db.prepare("SELECT count(*) n FROM reports").first("n"),
    1,
  );
});

test("daily freeze serves the 49-resident membership vector", async (t) => {
  const f = await fixture(t);
  const { default: membership } = await import(
    "../../tests/world/fixtures/membership.json",
    { with: { type: "json" } }
  );
  const vector = membership.cases.find((row) => row.n === 49)!;
  const residents = membership.residents.slice(0, vector.n);
  const owners = [...new Set(residents.map((r) => r.gardenId))];
  for (const [i, id] of owners.entries()) await f.seedOwner(id, i + 1);
  await f.db.batch([
    ...residents.map((r) =>
      f.db
        .prepare("INSERT INTO creatures VALUES(?,?,?,NULL)")
        .bind(r.seed, r.gardenId, r.mood),
    ),
  ]);
  f.clock.ms = Date.parse(vector.day + "T12:00:00Z");
  await f.mode("open");
  const outputs = await Promise.all(
    vector.buckets.map(async (_, bucket) => {
      const response = await f.request("/v1/meadow?bucket=" + bucket);
      const body = await response.json();
      assert.equal(body.bucketCount, 2);
      return body.residents.map((r: { seed: string }) => parseInt(r.seed, 16));
    }),
  );
  assert.deepEqual(outputs, vector.buckets);
  const bucketZero = new Set(vector.buckets[0]);
  const bucket = async (index: number) => {
    const response = await f.request("/v1/meadow?bucket=" + index);
    assert.equal(response.status, 200);
    return response.json();
  };
  for (const base of [0, 1]) {
    await f.db.prepare("DELETE FROM creatures WHERE seed NOT IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(base===0?residents.filter(r=>bucketZero.has(parseInt(r.seed,16))).map(r=>r.seed):[])).run();
    assert.deepEqual((await bucket(1)).residents, []);
    assert.equal((await bucket(1)).bucketCount, 2);
    assert.equal(
      (await bucket(0)).residents.length,
      base === 0 ? bucketZero.size : 0,
    );
  }
  f.clock.ms += 86400000;
  assert.equal((await bucket(0)).bucketCount, 0);
  await error(await f.request("/v1/meadow?bucket=1"), "not_found");
});

test("meadow upgrade admits existing and newly promoted creatures into today's clearings", async (t) => {
  const seeds = [1, 2, 3, 4, 5].map((i) => i.toString().padStart(64, "0"));
  const day = "2026-11-29";
  const f = await fixture(t, async (db) => {
    await db.batch([
      db.prepare("UPDATE settings SET mode='open',manifest_day=?,manifest_bucket_count=2").bind(day),
      db.prepare("INSERT INTO gardens(id,github_id,hidden) VALUES(?,17,0),(?,18,1)").bind(first, second),
      db.prepare("INSERT INTO creatures VALUES(?,?,'unknown',NULL),(?,?,'active',NULL),(?,?,'unknown',NULL)")
        .bind(seeds[0], first, seeds[1], first, seeds[2], second),
      db.prepare("INSERT INTO manifest_members VALUES(?,1,0,?,?,'unknown')").bind(day, first, seeds[0]),
      db.prepare("INSERT INTO invites VALUES(17)"),
      db.prepare("INSERT INTO installations(garden_id,installation_id) VALUES(?,117)").bind(first),
      db.prepare("INSERT INTO tracked_repos VALUES(?,4,?,0,1,0,4,'resting'),(?,5,?,0,1,1,5,'unknown')")
        .bind(first, seeds[3], first, seeds[4]),
    ]);
  }, "0004");
  for (const [bucket, expected] of [[0, [seeds[1], seeds[3]]], [1, [seeds[0]]]] as const) {
    const data = await (await f.request("/v1/meadow?bucket=" + bucket)).json();
    assert.equal(data.day, day);
    assert.equal(data.bucketCount, 2);
    assert.deepEqual(data.residents.map((r) => r.seed), expected);
  }
});

test("malformed UTF-8 fails before report validation", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const owner = await f.seedOwner(first, 17);
  const bytes = new TextEncoder().encode(
    JSON.stringify({ gardenId: second, reason: "abuse" }),
  );
  bytes[bytes.length - 3] = 0xff;
  await error(
    await f.request("/v1/reports", "POST", bytes, owner),
    "invalid_request",
  );
});
