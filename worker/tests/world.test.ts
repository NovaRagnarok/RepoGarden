import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  first,
  second,
  hash,
  error,
  origin,
  observedRoutes,
  observedErrors,
} from "./harness";
import manifest from "../../tests/world/fixtures/manifest.json" with { type: "json" };
import revisions from "../../tests/world/fixtures/revisions.json" with { type: "json" };
import waves from "../../tests/world/fixtures/waves.json" with { type: "json" };
import { encodeLinkProof, WORLD_MODE_HEADER } from "../../src/world/http";

test("world-auth", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const { response } = await f.login();
  await error(response, "forbidden");
  await f.request("/v1/admin/invites/17", "PUT", undefined, f.operator);
  await error((await f.login(undefined, true)).response, "forbidden");
  f.stub.scope = "repo";
  await error((await f.login()).response, "forbidden");
  f.stub.scope = "";
  const verifier = "a".repeat(43),
    make = async () =>
      (
        await f.request("/v1/pairings", "POST", { challenge: hash(verifier) })
      ).json();
  const pair = await make(),
    login = await f.login(pair.id);
  assert.equal(login.response.status, 303);
  assert.equal(login.response.headers.get("location"), "/pair/" + pair.id);
  await error(
    await f.request(login.callback, "GET", undefined, login.cookies),
    "expired_or_used",
  );
  const cookie = login.response.headers.get("set-cookie")!;
  assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
  const browser = { Cookie: cookie.split(";")[0], Origin: origin };
  const redeem = (id: string, v = verifier) =>
    f.request("/v1/pairings/" + id + "/redeem", "POST", { verifier: v });
  await error(await redeem(pair.id), "pairing_pending");
  await error(await redeem(pair.id, "b".repeat(43)), "forbidden");
  const approve = (headers: Record<string, string>) =>
    f.request("/v1/pairings/" + pair.id + "/approve", "POST", {}, headers);
  await error(
    await approve({ ...browser, Origin: "https://else.invalid" }),
    "forbidden",
  );
  assert.equal((await approve(browser)).status, 200);
  await error(await approve(browser), "already_approved");
  const responses = await Promise.all([redeem(pair.id), redeem(pair.id)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 410]);
  const grant = await responses.find((r) => r.status === 200)!.json(),
    cli = { Authorization: "Bearer " + grant.credential };
  assert.equal(
    (await (await f.request("/v1/me", "GET", undefined, cli)).json()).gardenId,
    grant.gardenId,
  );
  assert.equal(
    (await f.request("/v1/me/credential", "DELETE", undefined, cli)).status,
    204,
  );
  await error(
    await f.request("/v1/me", "GET", undefined, cli),
    "unauthenticated",
  );
  const expired = await make();
  f.clock.ms += 300000;
  await error(await redeem(expired.id), "expired_or_used");
  f.stub.login = "renamed";
  await f.mode("closed");
  const renamed = await f.login();
  assert.equal(renamed.response.status, 303);
  assert.equal(
    (
      await (
        await f.request("/v1/me", "GET", undefined, {
          Cookie: renamed.response.headers.get("set-cookie")!.split(";")[0],
        })
      ).json()
    ).gardenId,
    grant.gardenId,
  );
});
const seed = waves.request.fromSeed,
  other = waves.request.toSeed;
const snapshot = (creatures: unknown[]) => ({ schemaVersion: 1, creatures });
test("world-public-link", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const owner = await f.seedOwner(first, 17);
  const check = async () =>
    (
      await f.request("/v1/me/link-check", "POST", { publicRepoId: 17 }, owner)
    ).json();
  const put = (proof: string) =>
    f.request(
      "/v1/me/snapshot",
      "PUT",
      snapshot([{ seed, mood: "active", publicRepoId: 17 }]),
      {
        ...owner,
        "If-Match": '"0"',
        "World-Link-Proof": encodeLinkProof([proof]),
      },
    );
  const proof = await check();
  const [payload, signature] = proof.proof.split(".");
  for (const invalid of [
    signature.slice(1),
    "g" + signature.slice(1),
    (signature[0] === "0" ? "1" : "0") + signature.slice(1),
  ]) {
    await error(await put(payload + "." + invalid), "link_unverified");
  }
  f.stub.full_name = "example/renamed";
  await error(await put(proof.proof), "link_unverified");
  assert.equal((await put((await check()).proof)).status, 200);
  const path = "/v1/gardens/" + first + "/links/" + seed;
  assert.equal(
    (await f.request(path)).headers.get("location"),
    "https://github.com/example/renamed",
  );
  f.stub.private = true;
  await error(await f.request(path), "not_found");
  f.stub.private = false;
  f.stub.owner.id++;
  await error(await f.request(path), "not_found");
  f.stub.owner.id--;
  f.stub.owner.type = "Organization";
  await error(await f.request(path), "not_found");
  f.stub.owner.type = "User";
  f.stub.outage = true;
  await error(await f.request(path), "upstream_unavailable");
  const unlinked = await f.request(
    "/v1/me/snapshot",
    "PUT",
    snapshot([{ seed, mood: "active" }]),
    { ...owner, "If-Match": '"1"' },
  );
  assert.equal(unlinked.status, 200);
  await error(await f.request(path), "not_found");
});
test("world-worker-policy and conditional revisions", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const owner = await f.seedOwner(first, 17),
    b = await f.seedOwner(second, 18);
  const put = (body: unknown, tag: string | null, extra = {}) =>
    f.request("/v1/me/snapshot", "PUT", body, {
      ...owner,
      ...(tag ? { "If-Match": tag } : {}),
      ...extra,
    });
  await f.db
    .prepare("UPDATE gardens SET revision=3 WHERE id=?")
    .bind(first)
    .run();
  const body = snapshot([{ seed, mood: "active" }]);
  for (const row of revisions) {
    const res = await put(row.changed ? body : snapshot([]), row.header);
    if (row.code) {
      if (row.code === "revision_conflict")
        assert.deepEqual(await res.json(), {
          error: { code: row.code, currentRevision: 3 },
        });
      else await error(res, row.code);
    } else assert.equal((await res.json()).revision, row.next);
  }
  await error(await put("x".repeat(16385), '"4"'), "too_large");
  await error(
    await put(body, '"4"', { "Content-Encoding": "gzip" }),
    "unsupported_media",
  );
  await error(await put(JSON.stringify(body) + " ", '"4"'), "invalid_snapshot");
  await error(
    await put(snapshot(Array(11).fill({ seed, mood: "unknown" })), '"4"'),
    "invalid_snapshot",
  );
  await error(
    await f.request("/v1/me/snapshot", "PUT", body, {
      ...b,
      "If-Match": '"0"',
    }),
    "seed_unavailable",
  );
  f.clock.ms += 86400000;
  const read = async () => (await f.request("/v1/meadow")).json();
  assert.equal((await read()).residents[0].seed, seed);
  const results = await Promise.all([
    put(snapshot([]), '"4"'),
    put(snapshot([]), '"4"'),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await put(body, '"5"')).status, 200);
  assert.deepEqual((await read()).residents, []);
  const fresh = await (
    await f.request("/v1/me/snapshot", "GET", undefined, owner)
  ).json();
  assert.deepEqual(fresh, { revision: 6, snapshot: body });
  for (let revision = 6; revision < 15; revision++)
    assert.equal(
      (
        await put(
          snapshot([{ seed, mood: revision % 2 ? "active" : "resting" }]),
          '"' + revision + '"',
        )
      ).status,
      200,
    );
  await error(await put(body, '"15"'), "rate_limited");
  assert.equal((await put(snapshot([]), '"15"')).status, 200);
});
test("world-operations and wave inbox", async (t) => {
  const f = await fixture(t);
  await error(await f.request("/"), "closed");
  await error(await f.request("/assets/fixture.js"), "closed");
  await f.mode("open");
  const empty = await (await f.request("/v1/meadow")).json();
  assert.deepEqual({ ...empty, day: manifest.empty.day }, manifest.empty);
  for (const path of [
    "/",
    "/owner",
    "/pair/pair1",
    "/g/" + first,
    "/assets/fixture.js",
  ])
    assert.equal((await f.request(path)).status, 200);
  const a = await f.seedOwner(first, 17),
    b = await f.seedOwner(second, 18);
  for (const [owner, s] of [
    [a, seed],
    [b, other],
  ] as const)
    assert.equal(
      (
        await f.request(
          "/v1/me/snapshot",
          "PUT",
          snapshot([{ seed: s, mood: "active" }]),
          { ...owner, "If-Match": '"0"' },
        )
      ).status,
      200,
    );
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
  await error(
    await f.request("/v1/pairings", "POST", { challenge: hash("x") }),
    "read_only",
  );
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
  assert.equal(
    (await f.request("/v1/me/garden", "DELETE", undefined, a)).status,
    428,
  );
  assert.equal(
    (
      await f.request("/v1/me/garden", "DELETE", undefined, {
        ...a,
        "If-Match": '"1"',
      })
    ).status,
    204,
  );
  await f.rollback();
  await error(await f.request("/v1/meadow"), "closed");
  await f.mode("open");
  await error(await f.request("/v1/gardens/" + first), "not_found");
  await error(
    await f.request("/v1/me", "GET", undefined, a),
    "unauthenticated",
  );
});

test("mode changes during a publish roll back revision, roster and quota", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  const owner = await f.seedOwner(first, 17);
  const link = await (
    await f.request("/v1/me/link-check", "POST", { publicRepoId: 17 }, owner)
  ).json();
  f.stub.beforeRepo = () => f.mode("read_only");
  const res = await f.request(
    "/v1/me/snapshot",
    "PUT",
    snapshot([{ seed, mood: "active", publicRepoId: 17 }]),
    {
      ...owner,
      "If-Match": '"0"',
      "World-Link-Proof": encodeLinkProof([link.proof]),
    },
  );
  await error(res, "read_only");
  assert.equal(res.headers.get(WORLD_MODE_HEADER), "read_only");
  assert.deepEqual(
    await (await f.request("/v1/me/snapshot", "GET", undefined, owner)).json(),
    { revision: 0, snapshot: snapshot([]) },
  );
  assert.equal(
    await f.db
      .prepare("SELECT COUNT(*) n FROM limits WHERE action='publish'")
      .first("n"),
    0,
  );
});
test("world-operations errors and admin routes complete the HTTP fixture", async (t) => {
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
  const { default: http } = await import(
    "../../tests/world/fixtures/http.json",
    { with: { type: "json" } }
  );
  const { default: errors } = await import(
    "../../tests/world/fixtures/errors.json",
    { with: { type: "json" } }
  );
  assert.deepEqual([...observedRoutes].sort(), http.map((r) => r.route).sort());
  assert.deepEqual(
    [...observedErrors].sort(),
    errors.map((r) => r.body.error.code).sort(),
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

test("world-auth, pairing and report limits have bounded windows", async (t) => {
  const f = await fixture(t);
  await f.mode("open");
  for (let i = 0; i < 15; i++)
    assert.equal(
      (await f.request("/v1/pairings", "POST", { challenge: hash("test") }))
        .status,
      201,
    );
  await error(
    await f.request("/v1/pairings", "POST", { challenge: hash("test") }),
    "rate_limited",
  );
  for (let i = 0; i < 20; i++)
    assert.equal((await f.request("/auth/github/start")).status, 302);
  await error(await f.request("/auth/github/start"), "rate_limited");
  f.clock.ms += 300_000;
  assert.equal((await f.request("/auth/github/start")).status, 302);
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
    for (const id of owners) {
      const keep =
        base === 0
          ? residents
              .filter(
                (r) =>
                  r.gardenId === id && bucketZero.has(parseInt(r.seed, 16)),
              )
              .map(({ seed, mood }) => ({ seed, mood }))
          : [];
      const response = await f.request(
        "/v1/me/snapshot",
        "PUT",
        snapshot(keep),
        { Authorization: "Bearer " + id, "If-Match": '"' + base + '"' },
      );
      assert.equal(response.status, 200);
    }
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
