import { TEST_HOME } from "../../../src/__tests__/helpers/test-env";
import { localWorld } from "../integration/local-world";
import { active, gardenDir, originDir, save, select } from "../../../src/lib/world-publish/storage";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import test from "node:test";

// Install the tarball with its locked runtime dependencies from the checkout's
// populated pnpm store. A clean prefix must work without registry access.
function install(tarball: string) {
  const prefix = join(TEST_HOME, "prefix");
  mkdirSync(prefix);
  copyFileSync(tarball, join(prefix, "cli.tgz"));
  const pkg = JSON.parse(
    execFileSync("tar", ["-xOzf", tarball, "package/package.json"], { encoding: "utf8" }),
  );
  const lock = readFileSync("pnpm-lock.yaml", "utf8");
  const dependencies = Object.keys(pkg.dependencies)
    .map((name) => {
      const version = lock.match(
        new RegExp("\n      " + name + ":\n        specifier: [^\n]+\n        version: ([^\n]+)"),
      )?.[1];
      assert.ok(version, name);
      return "      " + name + ": " + version;
    })
    .join("\n");
  const ref = pkg.name + "@file:cli.tgz";
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(tarball)).digest("base64");
  const fixtureLock =
    lock.slice(0, lock.indexOf("importers:")) +
    "importers:\n  .:\n    dependencies:\n      '" +
    pkg.name +
    "':\n        specifier: file:cli.tgz\n        version: file:cli.tgz\n\n" +
    lock
      .slice(lock.indexOf("packages:"))
      .replace(
        "packages:",
        "packages:\n  '" +
          ref +
          "':\n    resolution: {integrity: " +
          integrity +
          ", tarball: file:cli.tgz}\n    hasBin: true",
      )
      .replace("snapshots:", "snapshots:\n  '" + ref + "':\n    dependencies:\n" + dependencies);
  writeFileSync(
    join(prefix, "package.json"),
    JSON.stringify({
      private: true,
      packageManager: pkg.packageManager,
      dependencies: { [pkg.name]: "file:cli.tgz" },
    }),
  );
  writeFileSync(join(prefix, "pnpm-lock.yaml"), fixtureLock);
  const store = readFileSync("node_modules/.modules.yaml", "utf8").match(
    /["']?storeDir["']?:\s*["']?([^"'\s,]+)/,
  )?.[1];
  assert.ok(store);
  const pnpm = process.env.npm_execpath;
  assert.ok(pnpm, "Run pnpm world:test:pack");
  execFileSync(
    process.execPath,
    [
      pnpm,
      "install",
      "--offline",
      "--ignore-scripts",
      "--frozen-lockfile",
      "--store-dir",
      dirname(store),
    ],
    { cwd: prefix },
  );
  return join(prefix, "node_modules/.bin/repogarden");
}

test("installed CLI at 80×24 pairs, publishes displayed bytes and withdraws", async (t) => {
  const tarball = process.env.WORLD_TEST_TARBALL;
  assert.ok(tarball);
  const bin = install(tarball);
  const service = await localWorld();
  t.after(service.close);
  const state = join(TEST_HOME, ".repogarden"),
    root = join(TEST_HOME, "repos"),
    path = join(root, "sprout");
  mkdirSync(state, { recursive: true });
  mkdirSync(root);
  execFileSync("git", ["init", "-q", path]);
  execFileSync("git", [
    "-C",
    path,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "initial",
  ]);
  const tree = () =>
    execFileSync("git", ["--no-optional-locks", "-C", path, "status", "--porcelain=v1"], {
      encoding: "utf8",
    });
  const before = tree();
  writeFileSync(
    join(state, "tui.json"),
    JSON.stringify({ scanRoots: [root], reducedMotion: true, observer: { enabled: false } }),
  );
  const trap = join(TEST_HOME, "connections.cjs"),
    attempts = join(TEST_HOME, "attempts");
  writeFileSync(
    trap,
    `const net=require('node:net'), fs=require('node:fs'), connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
const o=Array.isArray(args[0])?args[0][0]:args[0];
fs.appendFileSync(process.env.ATTEMPTS,'attempt\\n');
if (!o || o.host!=='127.0.0.1' || String(o.port)!==process.env.PERMITTED_PORT) throw Error('Connection blocked');
return connect.apply(this,args);
};`,
  );
  const count = () => (existsSync(attempts) ? readFileSync(attempts, "utf8").length : 0);
  async function launch(offline: boolean) {
    const child = spawn("script", ["-qefc", 'stty cols 80 rows 24; exec "$PACKED_CLI"', "/dev/null"], {
      env: {
        ...process.env,
        TERM: "xterm-256color",
        PACKED_CLI: bin,
        REPOGARDEN_WORLD_TEST_ORIGIN: service.origin,
        REPOGARDEN_DISABLE_GITHUB: "1",
        REPOGARDEN_DISABLE_OBSERVER: "1",
        NODE_OPTIONS: "--require=" + trap,
        ATTEMPTS: attempts,
        PERMITTED_PORT: offline ? "" : new URL(service.origin).port,
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += stripVTControlCharacters(chunk.toString());
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const see = async (label: string) => {
      for (let i = 0; i < 200 && !output.includes(label); i++) await delay(50);
      assert.ok(output.includes(label), label + " missing from " + output.slice(-4000));
    };
    const press = async (key: string, label: string) => {
      output = "";
      child.stdin.write(key);
      await see(label);
    };
    const stop = () => {
      child.kill("SIGTERM");
    };
    t.after(stop);
    await see("↵ resume");
    await see("sprout");
    // Ink paints the initial frame before the input effect subscribes. Resume
    // only while still in the garden, until the Workbench owns the terminal.
    for (let i=0;i<20 && !output.includes("w publish");i++) {
      child.stdin.write("\r");
      await delay(150);
    }
    await see("w publish");
    await press("w", "Publish to the shared garden");
    return { press, stop, output: () => output };
  }
  const cred = { credential: "fixture", gardenId: "a".repeat(32), expiresAt: 9999999999 };
  for (const kind of ["fresh", "paired", "expired", "empty-cache", "stale-cache"]) {
    rmSync(originDir(service.origin), { recursive: true, force: true });
    if (kind !== "fresh")
      select(service.origin, { ...cred, expiresAt: kind === "expired" ? 1 : cred.expiresAt });
    if (["paired", "expired", "stale-cache"].includes(kind))
      save(join(gardenDir(service.origin, cred.gardenId), "confirmed"), {
        origin: service.origin,
        gardenId: cred.gardenId,
        revision: kind === "stale-cache" ? 99 : 0,
        snapshot: { schemaVersion: 1, creatures: [] },
      });
    const ui = await launch(true);
    if (["paired", "expired", "stale-cache"].includes(kind)) await ui.press("v", "Exact outgoing JSON");
    await ui.press("\x1b", "w publish");
    ui.stop();
  }
  assert.equal(count(), 0);
  assert.deepEqual(service.writes, []);
  rmSync(originDir(service.origin), { recursive: true, force: true });
  const ui = await launch(false);
  await service.mode("open");
  await ui.press("a", "/pair/");
  const db = await service.db();
  const pairing = await db.prepare("SELECT id FROM pairings").first<string>("id");
  assert.ok(pairing);
  const owner = await service.login(17, pairing);
  const approval = await service.request("/v1/pairings/" + pairing + "/approve", {
    method: "POST", headers: owner.headers, body: "{}"
  });
  assert.equal(approval.status, 200);
  await ui.press("r", "Fetch my garden");
  assert.ok(active(service.origin));
  await ui.press("f", "Exact outgoing JSON");
  const copy = JSON.parse(
    readFileSync(join(gardenDir(service.origin, active(service.origin)!.gardenId), "confirmed"), "utf8"),
  );
  assert.equal(copy.revision, 0);
  const seed = ui
    .output()
    .replace(/\s/g, "")
    .match(/"seed":"([a-f0-9]{64})"/)?.[1];
  assert.ok(seed, ui.output());
  await ui.press("p", "Garden updated");
  assert.equal(
    service.writes.at(-1),
    JSON.stringify({ schemaVersion: 1, creatures: [{ seed, mood: "unknown" }] }),
  );
  const publicRoster = async () => {
    const res = await service.request("/v1/gardens/" + owner.id);
    assert.equal(res.status, 200);
    return (await res.json()).creatures;
  };
  assert.deepEqual(await publicRoster(), [{ seed, mood: "unknown", linked: false }]);
  await service.mode("read_only");
  await ui.press("f", "Fetched. Review this new draft.");
  assert.ok(ui.output().includes("last reported read only"));
  await ui.press("x", '{"schemaVersion":1,"creatures":[]}');
  await ui.press("p", "Garden updated");
  assert.deepEqual(await publicRoster(), []);
  assert.equal(await db.prepare("SELECT count(*) n FROM creatures").first("n"), 0);
  assert.equal(tree(), before);
  ui.stop();
});
