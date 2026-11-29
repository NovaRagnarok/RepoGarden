import { TEST_HOME } from "./helpers/test-env";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beginPairing, redeem } from "../lib/world-publish/client";
import { Publication } from "../lib/world-publish/publication";
import {
  active,
  atomic,
  backup,
  chosenFile,
  restore,
  verifyBackupDacl,
  parseWindowsIdentity,
  secret,
  select,
  serviceOrigin,
} from "../lib/world-publish/storage";
import { moodWindow, weeklyMood, windowMood } from "../lib/world-publish/mood";
import { inspectRepoPreskeletonAsync } from "../lib/scanner";
import { generateCreatureFrames } from "../lib/sprite";
import { worldPortrait } from "../world/identity";
import { fixture, worldService } from "./helpers/world-service";

test("the public beta is the default only when world.json is absent", () => {
  const dir = join(TEST_HOME, ".repogarden");
  mkdirSync(dir, { recursive: true });
  const config = join(dir, "world.json");
  const override = process.env.REPOGARDEN_WORLD_TEST_ORIGIN;
  delete process.env.REPOGARDEN_WORLD_TEST_ORIGIN;
  try {
    assert.equal(serviceOrigin(), "https://repogarden.clevercat.app");
    writeFileSync(config, JSON.stringify({ origin: "https://custom.invalid" }));
    assert.equal(serviceOrigin(), "https://custom.invalid");
    writeFileSync(config, "{");
    assert.equal(serviceOrigin(), undefined);
    process.env.REPOGARDEN_WORLD_TEST_ORIGIN = "http://127.0.0.1:1234";
    assert.equal(serviceOrigin(), process.env.REPOGARDEN_WORLD_TEST_ORIGIN);
  } finally {
    rmSync(config, { force: true });
    if (override === undefined) delete process.env.REPOGARDEN_WORLD_TEST_ORIGIN;
    else process.env.REPOGARDEN_WORLD_TEST_ORIGIN = override;
  }
});

const repo = (name: string) => {
  const path = join(TEST_HOME, name);
  execFileSync("git", ["init", "-q", path]);
  execFileSync("git", [
    "-C",
    path,
    "-c",
    "user.name=ACCOUNT_CANARY",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "SUBJECT_CANARY",
  ]);
  return path;
};

test("publish-preview-roundtrip and world-privacy-egress preserve siblings and resolve uncertain writes", async (t) => {
  const service = await worldService();
  t.after(service.close);
  const logs: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { logs.push(JSON.stringify(args)); });
  }
  const { origin, state } = service;
  const pair = await beginPairing(origin);
  const credential = await redeem(origin, pair.id, pair.verifier);
  const session = new Publication(origin, credential);
  const scan = {
    ...(await inspectRepoPreskeletonAsync(repo("PATH_CANARY"))),
    branch: "BRANCH_CANARY",
    lastCommitSha: "SHA_CANARY",
    lastCommitSubject: "SUBJECT_CANARY",
    notes: "NOTES_CANARY",
    blocker: "BLOCKER_CANARY",
    account: "ACCOUNT_CANARY",
    dirtyFiles: [
      {
        filename: "FILES_CANARY",
        code: "M",
        label: "modified",
        staged: false,
        unstaged: true,
        untracked: false,
      },
    ],
    sourceLines: 99999,
  } as Awaited<ReturnType<typeof inspectRepoPreskeletonAsync>>;
  scan.project = { ...scan.project!, key: fixture("identity")[0].projectKey };
  assert.equal(session.confirmed(), undefined);
  await assert.rejects(session.preview(scan), /Fetch/);
  assert.equal(state.requests.length, 2);
  await session.fetch();
  const file = join(session.dir, "confirmed");
  const ok = readFileSync(file);
  for (const bad of ["bad", JSON.stringify({ ...JSON.parse(ok.toString()), gardenId: "different" })]) {
    writeFileSync(file, bad);
    assert.equal(session.confirmed(), undefined);
  }
  writeFileSync(file, ok);
  writeFileSync(join(session.dir, "secret"), Buffer.from(fixture("identity")[0].secretHex, "hex"), {
    mode: 0o600,
  });
  const d = await session.preview(scan);
  const canaries = [
    "ORIGIN",
    "PATH",
    "BRANCH",
    "SHA",
    "SUBJECT",
    "FILES",
    "NOTES",
    "BLOCKER",
    "ACCOUNT",
  ].map((s) => s + "_CANARY");
  canaries.push(scan.project!.key);
  canaries.push(secret(session.dir).toString("hex"), secret(session.dir).toString("base64"));
  const out = chosenFile(join(TEST_HOME, "safe.json"));
  atomic(out, d.bytes, false);
  assert.equal(state.requests.length, 3);
  const sibling = { seed: "f".repeat(64), mood: "resting" as const };
  state.snapshot.creatures.push(sibling);
  state.revision = fixture("revisions").find(
    (v: { code: string }) => v.code === "revision_conflict",
  ).current;
  await assert.rejects(session.publish(d), /revision_conflict/);
  assert.equal(session.confirmed(), undefined);
  await session.fetch();
  const next = await session.preview(scan);
  assert.ok(next.bytes.includes(sibling.seed));
  state.lose = true;
  await assert.rejects(session.publish(next), /unconfirmed/);
  assert.equal(session.confirmed(), undefined);
  assert.equal(await session.fetch(), true);
  const record = state.snapshot.creatures.find((c) => c.seed === d.seed)!;
  assert.deepEqual(Object.keys(record), ["seed", "mood"]);
  const portrait = fixture("portraits")[0];
  assert.equal(record.seed, portrait.seed);
  const rebuilt = worldPortrait(record.seed);
  assert.equal(rebuilt.rgb, portrait.rgb);
  assert.deepEqual(
    rebuilt.frameA.map((row) => row.join("")),
    portrait.frameA,
  );
  assert.deepEqual(
    rebuilt.frameB.map((row) => row.join("")),
    portrait.frameB,
  );
  const link = await session.client.link(17);
  const linked = await session.preview(scan, { link });
  await session.publish(linked);
  const captured = state.requests.at(-1)!;
  assert.equal(captured.body, linked.bytes);
  assert.equal(captured.headers["if-match"], '"' + linked.base.revision + '"');
  assert.deepEqual(
    JSON.parse(Buffer.from(String(captured.headers["world-link-proof"]), "base64url").toString()),
    [link.proof],
  );
  const withdraw = await session.preview({ ...scan, identityReliable: false }, { remove: "one" });
  // Fail only installation of the new cache, after the server has accepted withdrawal.
  const put = session.client.put;
  session.client.put = async (...args) => {
    const result = await put(...args);
    renameSync(file, file + ".old");
    mkdirSync(file);
    return result;
  };
  await assert.rejects(session.publish(withdraw), /unconfirmed/);
  assert.deepEqual(state.snapshot.creatures, [sibling]);
  assert.equal(session.confirmed(), undefined);
  rmSync(file, { recursive: true });
  await session.fetch();
  const exposed = JSON.stringify(state.requests) + readFileSync(out, "utf8") + logs.join("\n");
  for (const canary of canaries) assert.ok(!exposed.includes(canary));
  await session.revoke();
  assert.equal(active(origin), undefined);
});

test("world-identity-v1 preserves both local frames across worktrees, gardens, homes and secret restore", async (t) => {
  const service = await worldService();
  t.after(service.close);
  const main = repo("originless"),
    linked = join(TEST_HOME, "worktree");
  execFileSync("git", ["-C", main, "worktree", "add", "-q", "--detach", linked]);
  const a = await inspectRepoPreskeletonAsync(main),
    b = await inspectRepoPreskeletonAsync(linked);
  const frames = generateCreatureFrames(a.project!.id, 12, 6);
  const cred = { credential: "fixture", expiresAt: 9999999999, gardenId: "a".repeat(32) };
  const session = new Publication(service.origin, cred);
  await session.fetch();
  await assert.rejects(session.preview({ ...a, identityReliable: undefined }), /Rescan/);
  assert.equal(existsSync(join(session.dir, "secret")), false);
  const first = await session.preview(a);
  assert.equal((await session.preview(b)).seed, first.seed);
  const copy = join(TEST_HOME, "backup");
  backup(session.dir, copy);
  assert.throws(() => backup(session.dir, copy));
  if (process.platform !== "win32") assert.equal(statSync(copy).mode & 0o777, 0o600);
  const other = { ...cred, gardenId: "b".repeat(32) };
  select(service.origin, other);
  const switched = new Publication(service.origin, active(service.origin)!);
  await switched.fetch();
  assert.notEqual((await switched.preview(a)).seed, first.seed);
  const second = mkdtempSync(join(tmpdir(), "rg-second-"));
  process.env.HOME = process.env.USERPROFILE = second;
  try {
    select(service.origin, cred);
    const restarted = new Publication(service.origin, cred);
    await restarted.fetch();
    assert.notEqual((await restarted.preview(a)).seed, first.seed);
    try {
      assert.equal(restore(restarted.dir, copy, false), false);
      assert.equal(restore(restarted.dir, copy, true), true);
    } catch (error) {
      if (process.platform !== "win32") throw error;
      const aclFile = join(second, "restore-diagnostic.acl");
      execFileSync("icacls.exe", [copy, "/save", aclFile], { stdio: "ignore", timeout: 30000 });
      const sddl = readFileSync(aclFile, "utf16le").split(/\r?\n/)[1];
      throw new Error(`Private backup restore failed with DACL ${sddl}`, { cause: error });
    }
    if (process.platform === "win32") {
      // Widen only a disposable fixture containing dummy bytes.
      const shared = join(TEST_HOME, "shared-backup");
      atomic(shared, Buffer.alloc(32), false);
      execFileSync("icacls.exe", [shared, "/grant", "*S-1-1-0:R"], { stdio: "ignore" });
      assert.throws(() => restore(restarted.dir, shared, true), /grants access to other accounts/);
    }
    const restored = await restarted.preview(a);
    assert.equal(restored.seed, first.seed);
    await restarted.publish(restored);
    await restarted.publish(await restarted.preview(a, { remove: "all" }));
  } finally {
    process.env.HOME = process.env.USERPROFILE = TEST_HOME;
    rmSync(second, { recursive: true });
  }
  assert.deepEqual(
    generateCreatureFrames((await inspectRepoPreskeletonAsync(main)).project!.id, 12, 6),
    frames,
  );
});

test("world-mood-window freezes at Monday UTC with a one-day delay and respects incomplete evidence", async () => {
  const now = new Date("2026-11-30T00:00:00Z"),
    w = moodWindow(now);
  assert.equal(new Date(w.start).toISOString(), "2026-11-22T00:00:00.000Z");
  assert.equal(new Date(w.end).toISOString(), "2026-11-29T00:00:00.000Z");
  assert.equal(windowMood([w.start], false, w), "active");
  assert.equal(windowMood([w.end, w.start - 1], true, w), "resting");
  assert.equal(windowMood([], false, w), "unknown");
  assert.equal(moodWindow(new Date(+now - 1)).cutoff, w.cutoff - 7 * 86400000);
  const path = repo("weekly"),
    scan = await inspectRepoPreskeletonAsync(path);
  const dir = join(TEST_HOME, "mood-fixture");
  const seed = "a".repeat(64);
  const initial = await weeklyMood(dir, seed, scan.project!.key, path, now);
  assert.equal(await weeklyMood(dir, seed, scan.project!.key, "missing", now), initial);
});

test("Windows backup restore requires a protected DACL with a user grant and permits SYSTEM and Administrators", () => {
  const user = "S-1-5-21-123-456-789-1001";
  const check = (dacl: string) => verifyBackupDacl(Buffer.from("\ufeffbackup\r\n" + dacl + "\r\n", "utf16le"), { sid: user, local: true });
  const allow = "(A;;FA;;;" + user + ")";
  check("D:PAI(D;;FW;;;WD)" + allow);
  const privileged = "(A;;FA;;;SY)(A;;FA;;;BA)";
  check("D:P" + allow + privileged);
  check("D:P" + allow + "(A;;FA;;;S-1-5-18)(A;;FA;;;S-1-5-32-544)");
  assert.throws(() => check("D:P" + privileged), /verify/);
  assert.throws(() => check("D:P" + allow + "(A;;FR;;;AU)"), /other accounts \(AU\)/);
  assert.throws(() => check("D:P" + allow + "(A;;FR;;;WD)"), /other accounts/);
  for (const dacl of ["D:AI" + allow, "D:P" + allow + "(D;ID;FW;;;WD)", "D:P(D;;FW;;;WD)", "D:P" + allow + "garbage", "D:NO_ACCESS_CONTROL"]) {
    assert.throws(() => check(dacl), /verify/);
  }
});

test("Windows backup restore recognizes only the current user's LA or LG alias", () => {
  const admin = "S-1-5-21-123-456-789-500";
  const guest = "S-1-5-21-123-456-789-501";
  const check = (alias: string, sid: string, domain = "runner", machine: string = "RUNNER") => verifyBackupDacl(
    Buffer.from(`backup\r\nD:P(A;;FA;;;${alias})\r\n`, "utf16le"),
    parseWindowsIdentity(`"${domain}\\renamed","${sid}"`, machine),
  );
  check("LA", admin);
  check("LG", guest);
  check(admin, admin, "DOMAIN");
  assert.throws(() => check("LA", admin, "DOMAIN"), /other accounts \(LA\)/);
  assert.throws(() => check("LG", guest, "DOMAIN"), /other accounts \(LG\)/);
  assert.throws(() => check("LA", admin, "runner", ""), /other accounts \(LA\)/);
  assert.throws(() => check("LA", guest), /other accounts \(LA\)/);
  assert.throws(() => check("LG", admin), /other accounts \(LG\)/);
  assert.throws(() => check("LA", "S-1-5-32-500"), /other accounts \(LA\)/);
  assert.throws(() => check("WD", admin), /other accounts \(WD\)/);
});
