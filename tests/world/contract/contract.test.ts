import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import {
  deriveWorldSeed, gardenName, worldName, worldPortrait, encodeSnapshot, decodeSnapshot,
  nextRevision, routes, statusByCode, WORLD_MODE_HEADER, isWorldMode, encodeLinkProof, decodeLinkProof,
  buildBuckets, pairResidents, encounter, utcDay
} from "../../../src/world";
import identities from "../fixtures/identity.json" with { type: "json" };
import portraits from "../fixtures/portraits.json" with { type: "json" };
import snapshots from "../fixtures/snapshots.json" with { type: "json" };
import revisions from "../fixtures/revisions.json" with { type: "json" };
import wire from "../fixtures/http.json" with { type: "json" };
import errors from "../fixtures/errors.json" with { type: "json" };
import membership from "../fixtures/membership.json" with { type: "json" };
import encounters from "../fixtures/encounters.json" with { type: "json" };
import manifest from "../fixtures/manifest.json" with { type: "json" };
import waves from "../fixtures/waves.json" with { type: "json" };
import scenes from "../fixtures/scenes.json" with { type: "json" };

test("world-identity-v1 matches HMAC across worktrees, secrets and originless keys", async () => {
  for (const v of identities) assert.equal(await deriveWorldSeed(Buffer.from(v.secretHex, "hex"), v.projectKey), v.seed);
  assert.equal(identities[0].seed, identities[1].seed);
  assert.notEqual(identities[0].seed, identities[2].seed);
});
test("world-privacy-egress freezes both frames, RGB and names across private inputs", () => {
  for (const v of portraits) {
    for (const theme of ["arcade", "private-theme"]) {
      const local = { seed: v.seed, theme, origin: theme, commits: theme.length, path: theme, files: [theme], vibe: theme, notes: theme };
      const portrait = worldPortrait(local.seed);
      assert.equal(portrait.rgb, v.rgb);
      assert.deepEqual(portrait.frameA.map(r => r.join("")), v.frameA);
      assert.deepEqual(portrait.frameB.map(r => r.join("")), v.frameB);
      assert.equal(worldName(local.seed), v.name);
      assert.equal(gardenName(v.gardenId), v.gardenName);
    }
  }
});
test("portable dependency boundary allows only named pure sprite and name helpers", () => {
  const dir = new URL("../../../src/world/", import.meta.url);
  const files = readdirSync(dir);
  const allowed = new Map([["../lib/privacy", ["fakeName"]], ["../lib/sprite", ["generateCreatureFrames", "pickSpriteColors"]]]);
  for (const file of files.filter(f => f.endsWith(".ts"))) {
    const source = readFileSync(new URL(file, dir), "utf8");
    assert.doesNotMatch(source, /\b(creatureCharSize|normalizedCreatureMass|ScannedRepo|require|theme|vibe)\b|import\s*\(/);
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    for (const node of ast.statements) {
      if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue;
      const path = (node.moduleSpecifier as ts.StringLiteral).text;
      if (path.startsWith("./") && files.includes(path.slice(2) + ".ts")) continue;
      const names = ts.isImportDeclaration(node) && node.importClause?.namedBindings;
      assert.ok(names && ts.isNamedImports(names) && !node.importClause?.name, path);
      for (const name of names.elements) assert.ok(allowed.get(path)?.includes((name.propertyName ?? name.name).text), path);
    }
  }
});
test("canonical snapshot bytes and rejection codes", () => {
  for (const { value, utf8 } of snapshots.valid) {
    assert.equal(Buffer.from(encodeSnapshot({ ...value, creatures: [...value.creatures].reverse() })).toString(), utf8);
    assert.deepEqual(decodeSnapshot(Buffer.from(utf8)), value);
  }
  for (const v of snapshots.invalid) {
    const body = v.hex ? Buffer.from(v.hex, "hex") : Buffer.from(v.utf8 ?? " ".repeat(v.repeatSpace!));
    assert.throws(() => decodeSnapshot(body, v.encoding), { code: v.code }, v.name);
  }
});
test("revision preconditions precede no-op writes", () => {
  for (const v of revisions) {
    if (v.code) assert.throws(() => nextRevision(v.header, v.current, v.changed), { code: v.code });
    else assert.equal(nextRevision(v.header, v.current, v.changed), v.next);
  }
});
test("every v1 response carries the current World-Mode, including errors", () => {
  assert.equal(WORLD_MODE_HEADER, "World-Mode");
  for (const value of ["open", "read_only", "closed"]) assert.ok(isWorldMode(value));
  for (const value of [null, undefined, "", "OPEN", "paused", "read_only "]) assert.equal(isWorldMode(value), false);
  for (const row of wire.filter(row => row.path.startsWith("/v1/"))) {
    const mode = row.responseHeaders?.[WORLD_MODE_HEADER];
    assert.ok(isWorldMode(mode), row.route);
    if (row.response && typeof row.response === "object" && "mode" in row.response) {
      assert.equal(mode, row.response.mode);
    }
  }
  for (const row of errors) {
    const mode = row.headers[WORLD_MODE_HEADER];
    const { code } = row.body.error;
    assert.ok(isWorldMode(mode), code);
    if (code === "closed" || code === "read_only") {
      assert.equal(mode, code);
      assert.equal(row.status, 503);
    }
  }
});

test("HTTP route, proof, manifest, wave and common error fixtures", () => {
  assert.deepEqual(wire.map(v => v.route).sort(), Object.keys(routes).sort());
  for (const v of wire) {
    const route = routes[v.route as keyof typeof routes];
    assert.ok(route.request(v.request), v.route);
    assert.ok(route.response(v.assetHex ? Buffer.from(v.assetHex, "hex") : v.response), v.route);
    if (v.requestUtf8) assert.deepEqual(decodeSnapshot(Buffer.from(v.requestUtf8)), v.request);
    const proof = v.requestHeaders?.["World-Link-Proof"];
    if (proof) {
      assert.deepEqual(decodeLinkProof(proof), ["fixture-proof"]);
      assert.equal(encodeLinkProof(["fixture-proof"]), proof);
    }
  }
  assert.throws(() => decodeLinkProof("e30"), { code: "invalid_request" });
  assert.deepEqual(Object.fromEntries(errors.map(v => [v.body.error.code, v.status])), statusByCode);
  for (const m of Object.values(manifest)) assert.ok(routes["GET /v1/meadow"].response(m));
  assert.ok(routes["POST /v1/waves"].request(waves.request));
  assert.deepEqual(waves.duplicate.body, waves.created.body);
  assert.ok(routes["GET /v1/me/inbox"].response(waves.inbox));
});
test("world-encounter-goldens freeze membership across permutations and UTC rollover", async () => {
  assert.equal(utcDay(new Date("2026-11-29T20:00:00-04:00")), "2026-11-30");
  for (const v of membership.cases) {
    const residents = membership.residents.slice(0, v.n) as Parameters<typeof buildBuckets>[1];
    for (const input of [residents, [...residents].reverse()]) {
      const buckets = await buildBuckets(v.day, input);
      assert.deepEqual(buckets.map(bucket => bucket.map(r => parseInt(r.seed, 16))), v.buckets);
    }
  }
});
test("world-encounter-goldens assign all six scenes and both variants independently of pair order", async () => {
  assert.equal(new Set(encounters.map(v => [v.result.scene, v.warm].join())).size, 12);
  for (const v of encounters) {
    const [a,b] = [v.a,v.b] as Parameters<typeof pairResidents>[0];
    assert.deepEqual(await encounter(v.day, a, b, v.warm), v.result);
    assert.deepEqual(await encounter(v.day, b, a, v.warm), v.result);
    const scene = scenes.scenes[v.result.scene];
    assert.equal(scene.scene, v.result.scene);
    assert.ok(scene[v.warm ? "acknowledged" : "ordinary"].props.length);
  }
});
test("visible slots re-pair after removal, with real same-owner and solo fallbacks", () => {
  const [a, b, c] = membership.residents as Parameters<typeof pairResidents>[0];
  const visitor = { ...c, gardenId: "f".repeat(32) };
  assert.deepEqual(pairResidents([a,b,visitor]), [[a,visitor],[b,null]]);
  assert.deepEqual(pairResidents([a,b]), [[a,b]]);
  assert.deepEqual(pairResidents([b]), [[b,null]]);
  assert.deepEqual(pairResidents([]), []);
});
test("world release builds assets before remote migrations and deployment", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL("../../../" + name, import.meta.url), "utf8"));
  const config = read("worker/wrangler.jsonc");
  assert.equal(config.main, "index.ts");
  assert.deepEqual(config.assets, { directory: "../.world/web", binding: "ASSETS", run_worker_first: true });
  assert.equal(config.d1_databases[0].binding, "DB");
  assert.equal(config.d1_databases[0].migrations_dir, "migrations");
  assert.equal(read("package.json").scripts["world:deploy"],
    "pnpm world:build && wrangler d1 migrations apply DB --remote --config worker/wrangler.jsonc && wrangler deploy --config worker/wrangler.jsonc");
});
