import "./helpers/test-env";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import {
  addDiscoveredCreature, creatureMembers, enrichScans, refreshCreaturesLight, refreshOneCreature,
} from "../lib/creature";
import { appendEvent, loadScanSnapshot, readEvents, saveEventsMeta, saveScanSnapshot } from "../lib/events";
import { loadMemory, loadProjectHome } from "../lib/memory";
import { createNote, deleteNote, getNotePath, loadNotes, renameNote, saveNoteBody, setActive } from "../lib/notes";
import { loadScanCache } from "../lib/scan-cache";
import { inspectRepo, inspectRepoPreskeletonAsync, scanRoots, scanRootsProgressive } from "../lib/scanner";
import { createGardenModel } from "../garden/model";
import { generateCreatureFrames } from "../lib/sprite";
import type { ScannedRepo } from "../lib/scanner-types";

const withHome = async (run: (workspace: string, state: string) => Promise<void>) => {
  const tmp = mkdtempSync(join(realpathSync.native(tmpdir()), "repogarden-projects-"));
  const home = join(tmp, "home");
  mkdirSync(home);
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    await run(join(tmp, "workspace"), join(home, ".repogarden"));
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const init = (path: string, origin?: string) => {
  mkdirSync(path, { recursive: true });
  git(path, "init", "--quiet", "--initial-branch=main");
  git(path, "config", "user.name", "Fixture");
  git(path, "config", "user.email", "fixture@example.test");
  git(path, "commit", "--allow-empty", "-m", "initial");
  if (origin) git(path, "remote", "add", "origin", origin);
  return path;
};

const restart = (source: string, ...args: string[]): unknown =>
  JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source, ...args], {
    cwd: process.cwd(), encoding: "utf8",
  }));

const layout = (scans: ScannedRepo[]) => enrichScans(scans, { reconcile: false }).map((creature) => {
  const { id } = creature;
  const model = createGardenModel({
    creatures: [creature], innerWidth: 36, canvasH: 20, focusIndex: 0, placementMode: "organic",
    theme: {
      foreground: "#fff", background: "#000", muted: "#555", mutedForeground: "#777",
      primary: "#8cf", accent: "#fff", success: "#9c8", warning: "#ec8", error: "#e89", info: "#8ce",
    },
  });
  const { frameA, charW, charH } = model.scene.sprites.get(id)!;
  assert.deepEqual(frameA, generateCreatureFrames(id, charW, charH).frameA);
  return { id, name: creature.scan.name, frames: generateCreatureFrames(id, 10, 6) };
});

test("project identity groups network transports and originless worktrees before every progressive frame", async () => {
  await withHome(async (workspace, state) => {
    const left = join(workspace, "left");
    const right = join(workspace, "right");
    const main = init(join(left, "main"), "ssh://git@git.example.test/Division/Team/RePo.git");
    const scp = init(join(right, "long-scp-checkout"), "git@git.example.test:division/team/repo.git");
    const https = init(join(right, "long-https-checkout"), "https://user:never-save-me@GIT.example.test/Division/Team/Repo.git/");
    const namespace = init(join(left, "namespace"), "git@git.example.test:division/other/repo.git");
    const host = init(join(right, "host"), "git@other.example.test:division/team/repo.git");
    const local = init(join(left, "local-main"));
    const linked = join(right, "linked");
    git(local, "worktree", "add", "-b", "linked", linked);

    const configInclude = join(main, ".git", "origin.inc");
    git(main, "config", "--file", configInclude, "remote.origin.url", "ssh://git@git.example.test/Division/Team/RePo.git");
    git(main, "config", "--unset", "remote.origin.url");
    git(main, "config", "include.path", "./origin.inc");

    const cacheFile = join(state, "scan-cache.json");
    const frames = new Map<string, ScannedRepo>();
    const record = (scan: ScannedRepo) => {
      assert.ok(scan.project, "a frame already knows its project");
      frames.set(scan.path, scan);
      const grouped = enrichScans([...frames.values()], { reconcile: false });
      assert.deepEqual(new Set(grouped.map(({ id }) => id)), new Set([...frames.values()].map(({ project }) => project!.id)));
      assert.equal(grouped.length, new Set(grouped.map(({ id }) => id)).size);
    };
    const cold = await scanRootsProgressive([left, right], {
      onRepoSkeleton: record, onRepoStatus: record, onRepo: record, onRepoExtras: record,
    }, 4, { cacheFile });
    const roster = enrichScans(cold.repos, { coverage: cold.coverage });
    const network = roster.find(({ project }) => project?.members.some(({ path }) => path === main))!;
    assert.equal(roster.length, 4);
    assert.equal(network.scan.name, "repo");
    assert.deepEqual(network.project!.members.map(({ path }) => path).sort(), [main, scp, https].sort());
    assert.equal(network.project!.home.path, main);
    assert.equal(roster.find(({ scan }) => scan.path === namespace)?.id === network.id, false);
    assert.equal(roster.find(({ scan }) => scan.path === host)?.id === network.id, false);
    const originless = roster.find(({ project }) => project?.members.some(({ path }) => path === linked))!;
    assert.equal(originless.project!.home.path, local);
    assert.equal(originless.scan.name, "local-main");
    assert.equal(inspectRepo(linked).project!.id, originless.id);
    assert.deepEqual(layout(scanRoots([right, left]).repos), layout(cold.repos));

    frames.clear();
    const warm = await scanRootsProgressive([right, left], { onRepoSkeleton: record }, 4, { cacheFile });
    assert.deepEqual(layout(warm.repos), layout(cold.repos));
    assert.doesNotMatch(readFileSync(cacheFile, "utf8"), /never-save-me|ssh:\/\/|https:\/\/user/);
    assert.doesNotMatch(readFileSync(join(state, "project-homes.json"), "utf8"), /never-save-me/);

    rmSync(main, { recursive: true });
    const restarted = await scanRootsProgressive([right, left], {}, 4, { cache: false });
    const after = enrichScans(restarted.repos, { coverage: restarted.coverage });
    const remaining = after.find(({ id }) => id === network.id)!;
    assert.equal(remaining.scan.name, network.scan.name);
    assert.equal(remaining.project!.home.path, main);
    assert.equal(remaining.project!.availableHome.path, scp);
    assert.deepEqual(layout(restarted.repos), layout(cold.repos));
    assert.deepEqual(restart(`
      import { enrichScans } from "./src/lib/creature.ts";
      import { scanRoots } from "./src/lib/scanner.ts";
      const [id, ...roots] = process.argv.slice(1);
      const creature = enrichScans(scanRoots(roots).repos, { reconcile: false }).find((row) => row.id === id);
      console.log(JSON.stringify([creature.id, creature.scan.name, creature.project.home.path]));
    `, network.id, right, left), [network.id, network.scan.name, main]);
  });
});

test("project identity preserves service ports and groups single-component network origins", async () => {
  await withHome(async (workspace) => {
    const origins = [
      ["https-default", "https://git.example.test:443/Team/Repo.git", "git.example.test/team/repo"],
      ["http-default", "http://git.example.test:80/team/repo.git", "git.example.test/team/repo"],
      ["ssh-default", "ssh://git@git.example.test:22/team/repo.git", "git.example.test/team/repo"],
      ["https-8443", "https://git.example.test:8443/team/repo.git", "git.example.test:8443/team/repo"],
      ["https-9443", "https://git.example.test:9443/team/repo.git", "git.example.test:9443/team/repo"],
      ["ssh-single", "ssh://git@git.example.test/Standalone.git", "git.example.test/standalone"],
      ["scp-single", "git@git.example.test:standalone.git", "git.example.test/standalone"],
    ];
    for (const [name, remote] of origins) init(join(workspace, name), remote);

    const scanned = await scanRootsProgressive([workspace], {}, 4, { cache: false });
    const keys = new Map(scanned.repos.map((scan) => [scan.name, scan.project?.key]));
    assert.deepEqual(keys, new Map(origins.map(([name, , key]) => [name, key])));
    const roster = enrichScans(scanned.repos, { reconcile: false });
    assert.deepEqual(roster.map((row) => row.project!.members.length).sort(), [1, 1, 2, 3]);
  });
});

test("project identity invalidates a warm cache when origin changes at the same HEAD", async () => {
  await withHome(async (workspace, state) => {
    const repo = init(join(workspace, "checkout"), "https://git.example.test/team/first.git");
    const cacheFile = join(state, "scan-cache.json");
    const [first] = (await scanRootsProgressive([workspace], {}, 4, { cacheFile })).repos;
    const config = join(repo, ".git", "config");
    renameSync(config, config + ".saved");
    const [unreadable] = (await scanRootsProgressive([workspace], {}, 4, { cacheFile })).repos;
    assert.deepEqual(unreadable.project, first.project);
    assert.equal(first.identityReliable, true);
    assert.equal(unreadable.identityReliable, false);
    renameSync(config + ".saved", config);

    git(repo, "remote", "set-url", "origin", "git@git.example.test:team/second");
    writeFileSync(join(repo, "untracked.txt"), "only fresh inspection can see this");
    const [after] = (await scanRootsProgressive([workspace], {}, 4, { cacheFile })).repos;
    assert.equal(after.lastCommitSha, first.lastCommitSha);
    assert.notEqual(after.project!.id, first.project!.id);
    assert.equal(after.project!.label, "second");
    assert.equal(after.isDirty, true);
    assert.deepEqual(loadScanCache(cacheFile)[repo].scan.project, after.project);
  });
});

test("legacy project reads and edits colliding notes and blockers through their original stores", async () => {
  await withHome(async (workspace, state) => {
    const origin = "https://git.example.test/team/legacy.git";
    const home = init(join(workspace, "a"), origin);
    const other = init(join(workspace, "secondary-checkout"), origin);
    const scans = scanRoots([workspace]).repos;
    const homeId = scans.find(({ path }) => path === home)!.id;
    const otherId = scans.find(({ path }) => path === other)!.id;
    const projects = join(state, "projects");
    const stamp = "2026-01-01T00:00:00.000Z";
    const meta = (id: string) => ({ id, name: id, createdAt: stamp, updatedAt: stamp });
    const fixture = (id: string, label: string, damaged: boolean) => {
      const dir = join(projects, id);
      mkdirSync(join(dir, "notes"), { recursive: true });
      writeFileSync(join(dir, "notes", "scratch.md"), `${label} scratch`);
      if (!damaged) writeFileSync(join(dir, "notes", "blocker.md"), `${label} blocker`);
      writeFileSync(join(dir, "notes.json"), damaged ? "{ broken" : JSON.stringify({
        version: 1, active: "scratch", order: ["scratch", "blocker"],
        notes: { scratch: meta("scratch"), blocker: meta("blocker") },
      }));
      writeFileSync(join(projects, `${id}.json`), JSON.stringify({ currentBlocker: `${label} blocker` }));
      appendEvent({ ts: stamp, repoId: id, repoName: label, kind: "note-created", payload: { noteId: "scratch" } });
    };
    fixture(homeId, "home", false);
    fixture(otherId, "other", true);
    saveEventsMeta({ seeded: true, seededAt: stamp });
    saveScanSnapshot(Object.fromEntries(scans.map((scan) => [
      scan.id, { vibe: "stuck", branch: scan.branch, latestCommitSha: scan.lastCommitSha },
    ])));
    const [creature] = enrichScans(scans, { coverage: [] });
    const id = creature.id;
    assert.equal(loadProjectHome(id)?.home.id, homeId);
    assert.equal(readEvents({ kinds: ["repo-added"] }).length, 0);
    assert.deepEqual(new Set(readEvents({ repoId: id, limit: 2 }).map(({ repoId }) => repoId)), new Set([homeId, otherId]));

    let notes = loadNotes(id);
    const key = (body: string) => notes.index.order.find((noteId) => notes.bodies[noteId] === body)!;
    const disk = (path: string) => readFileSync(path, "utf8");
    const homeNote = key("home scratch");
    const otherNote = key("other scratch");
    assert.ok(homeNote && otherNote);
    assert.notEqual(homeNote, otherNote);
    assert.match(notes.index.notes[otherNote].name, /secondary-checkout/);
    const homePath = getNotePath(id, homeNote);
    const otherPath = getNotePath(id, otherNote);
    assert.equal(homePath, join(projects, homeId, "notes", "scratch.md"));
    assert.equal(otherPath, join(projects, otherId, "notes", "scratch.md"));
    notes = setActive(id, notes, otherNote);
    assert.equal(loadNotes(id).index.active, otherNote);

    const edited = saveNoteBody(id, notes, otherNote, "other version", "legacy");
    assert.equal(edited.outcome, "durable");
    notes = edited.state;
    assert.equal(disk(homePath), "home scratch");
    assert.equal(disk(otherPath), "other version");
    notes = renameNote(id, notes, otherNote, "other renamed", "legacy");
    assert.match(disk(join(projects, otherId, "notes.json")), /other renamed/);
    assert.doesNotMatch(disk(join(projects, homeId, "notes.json")), /other renamed/);

    // Make the atomic body target fail without changing the saved content.
    renameSync(otherPath, otherPath + ".saved");
    mkdirSync(otherPath);
    const failed = saveNoteBody(id, notes, otherNote, "must not save", "legacy");
    assert.equal(failed.outcome, "failed");
    assert.equal(failed.state, notes);
    assert.equal(disk(otherPath + ".saved"), "other version");
    rmSync(otherPath, { recursive: true });
    renameSync(otherPath + ".saved", otherPath);
    assert.equal(disk(homePath), "home scratch");

    const oldHomeBlocker = key("home blocker");
    const oldOtherBlocker = key("other blocker");
    assert.ok(oldHomeBlocker && oldOtherBlocker);
    const revisedHome = saveNoteBody(id, notes, oldHomeBlocker, "updated home blocker", "legacy");
    assert.equal(revisedHome.outcome, "durable");
    const revisedOther = saveNoteBody(id, revisedHome.state, oldOtherBlocker, "updated other blocker", "legacy");
    assert.equal(revisedOther.outcome, "durable");
    assert.equal(loadMemory(homeId).currentBlocker, "updated home blocker");
    assert.equal(loadMemory(otherId).currentBlocker, "updated other blocker");
    assert.equal(disk(join(projects, homeId, "notes", "blocker.md")), "updated home blocker");
    assert.equal(existsSync(join(projects, otherId, "notes", "blocker.md")), false);
    const renamedNearBlocker = renameNote(id, revisedOther.state, otherNote, "blocker", "legacy");
    assert.match(renamedNearBlocker.index.notes[otherNote].name, /^blocker 2 /);
    assert.equal(renamedNearBlocker.bodies[oldOtherBlocker], "updated other blocker");
    assert.equal(loadMemory(otherId).currentBlocker, "updated other blocker");
    assert.equal(readEvents({ repoId: id, kinds: ["note-edited"] }).length, 2);
    assert.equal(readEvents({ repoId: id, kinds: ["note-created"] }).length, 2);

    // A new process starts from storage alone while the original checkout is gone.
    rmSync(home, { recursive: true });
    const [reopened] = enrichScans(scanRoots([workspace]).repos, { coverage: [] });
    assert.equal(reopened.id, id);
    assert.equal(reopened.project!.home.id, homeId);
    assert.equal(reopened.project!.availableHome.path, other);
    assert.deepEqual(restart(`
      import { loadNotes } from "./src/lib/notes.ts";
      const state = loadNotes(process.argv[1]);
      console.log(JSON.stringify([state.index.active, state.bodies[state.index.active]]));
    `, id), [otherNote, "other version"]);
    notes = loadNotes(id);
    assert.equal(notes.index.active, otherNote);
    assert.equal(notes.bodies[homeNote], "home scratch");
    assert.equal(notes.bodies[otherNote], "other version");
    assert.equal(notes.bodies[oldOtherBlocker], "updated other blocker");
    const created = createNote(id, notes, "new project note", "legacy");
    assert.equal(existsSync(getNotePath(id, created.id)), true);
    assert.equal(getNotePath(id, created.id).startsWith(join(projects, homeId, "notes")), true);
    assert.ok(!deleteNote(id, created.state, created.id).index.notes[created.id]);
    assert.equal(disk(homePath), "home scratch");
    assert.equal(disk(otherPath), "other version");
    assert.equal(existsSync(join(projects, id)), false);
    assert.equal(readEvents({ kinds: ["repo-added"] }).length, 0);
  });
});

test("subtree inventory reconciles visible membership, path cache and member snapshots across failures and restart", async () => {
  await withHome(async (workspace, state) => {
    const root = join(workspace, "root");
    const whole = join(workspace, "whole-root");
    const healthy = join(workspace, "healthy-root");
    const blocked = join(root, "blocked");
    const deleted = init(join(root, "readable-sibling"));
    const prefixed = init(join(root, "blocked-sibling"));
    const origin = "https://git.example.test/org/shared.git";
    const retained = init(join(blocked, "retained"), origin);
    const overlapping = join(blocked, "overlapping-root");
    const overlapDeleted = init(join(overlapping, "prunes-within-overlap"));
    const present = init(join(healthy, "new-evidence"), origin);
    const failedRootMember = init(join(whole, "held"));
    const failures = Array.from({ length: 10 }, (_, index) =>
      join(root, `extra-unreadable-${index}`));
    const heldPastDisplayCap = init(join(failures.at(-1)!, "held-beyond-cap"));
    for (const path of failures) mkdirSync(path, { recursive: true });
    const roots = [root, whole, healthy, overlapping];
    const cacheFile = join(state, "scan-cache.json");
    const baseline = await scanRootsProgressive(roots, {}, 4, { cacheFile });
    const initial = enrichScans(baseline.repos, { coverage: baseline.coverage });
    assert.equal(initial.length, 6);

    rmSync(deleted, { recursive: true });
    rmSync(prefixed, { recursive: true });
    rmSync(overlapDeleted, { recursive: true });
    const noAccess = new Set([blocked, whole, ...failures]);
    const fileSystem = {
      readDirectory: (path: string) => {
        if (noAccess.has(path)) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        return readdirSync(path);
      },
    };

    const partial = await scanRootsProgressive(roots, {}, 4, {
      cacheFile, fileSystem, previous: creatureMembers(initial),
    });
    const assertStores = (result: typeof partial, paths: string[]) => {
      const creatures = enrichScans(result.repos, { coverage: result.coverage });
      const expected = paths.sort();
      assert.deepEqual(creatureMembers(creatures).map(({ path }) => path).sort(), expected);
      assert.deepEqual(Object.keys(loadScanCache(cacheFile)).sort(), expected);
      assert.deepEqual(Object.values(loadScanSnapshot()).flatMap(({ members }) => Object.keys(members ?? {})).sort(), expected);
      return creatures;
    };
    const survivors = [retained, present, failedRootMember, heldPastDisplayCap];
    assert.equal(assertStores(partial, survivors).length, 3);
    assert.equal(partial.errors.length, 8);
    assert.equal(partial.omittedErrorCount, 4);
    assert.deepEqual(partial.coverage!.find(({ root }) => root === whole)?.failedSubtrees, [whole]);
    assert.ok(partial.coverage!.flatMap(({ failedSubtrees }) => failedSubtrees).includes(failures.at(-1)!));

    // No in-memory baseline after restarting, just the persisted stores.
    const restarted = await scanRootsProgressive([...roots].reverse(), {}, 4, { cacheFile, fileSystem });
    assertStores(restarted, survivors);
    assert.equal(readEvents({ kinds: ["repo-added"] }).length, initial.length);

    rmSync(retained, { recursive: true });
    const recovered = await scanRootsProgressive(roots, {}, 4, { cacheFile });
    assertStores(recovered, [present, failedRootMember, heldPastDisplayCap]);
    assert.equal(readEvents({ kinds: ["repo-added"] }).length, initial.length);
  });
});

test("project checkout uses the liveliest member and tracks branch and HEAD against that member", async () => {
  await withHome(async (workspace) => {
    const main = init(join(workspace, "main"));
    const other = join(workspace, "other");
    git(main, "worktree", "add", "-b", "other", other);
    git(other, "commit", "--allow-empty", "-m", "other history");
    const previous = enrichScans([inspectRepo(main)]);
    const id = previous[0].id;
    const watched = () => readEvents({ repoId: id, kinds: ["repo-added", "branch-switched", "commit"] });
    const original = watched();

    writeFileSync(join(other, "untracked.txt"), "awake");
    const added = addDiscoveredCreature(previous, other);
    assert.equal(added.length, 1);
    assert.equal(added[0].id, id);
    assert.equal(added[0].vibe.vibe, "awake");
    assert.equal(added[0].project!.liveliest.path, other);
    assert.equal(added[0].project!.availableHome.path, main);
    assert.deepEqual(watched(), original);

    rmSync(join(other, "untracked.txt"));
    writeFileSync(join(main, "untracked.txt"), "now the home is awake");
    const changed = refreshCreaturesLight(added);
    assert.equal(changed[0].project!.liveliest.path, main);
    assert.deepEqual(watched(), original);

    git(other, "switch", "-c", "real-switch");
    git(other, "commit", "--allow-empty", "-m", "real new commit");
    const refreshed = refreshOneCreature(changed, other);
    assert.equal(refreshed.length, 1);
    const events = watched();
    assert.equal(events.filter(({ kind }) => kind === "branch-switched").length, 1);
    assert.ok(events.some(({ kind, payload }) => kind === "commit" && payload.subject === "real new commit"));
    assert.equal(events.filter(({ kind }) => kind === "repo-added").length, 1);
    assert.equal(loadScanSnapshot()[id].members?.[other].branch, "real-switch");
    assert.equal(loadScanSnapshot()[id].members?.[main].branch, "main");
    assert.deepEqual(refreshed[0].project!.members.map(({ path }) => basename(path)), ["main", "other"]);
  });
});

test("project identity reliability distinguishes absent, readable and failed origins", async () => {
  await withHome(async (workspace) => {
    const repo = init(workspace);
    assert.equal((await inspectRepoPreskeletonAsync(repo)).identityReliable, true);
    git(repo, "remote", "add", "origin", "https://example.test/fixture.git");
    const prior = await inspectRepoPreskeletonAsync(repo);
    assert.equal(prior.identityReliable, true);
    const failed = await inspectRepoPreskeletonAsync(repo, new Map([[join(repo, ".git"),
      Promise.resolve({ ok: false, code: 128, stdout: "", stderr: "read failed" })]]), prior);
    assert.equal(failed.identityReliable, false);
    assert.deepEqual(failed.project, prior.project);
  });
});
