// Ink-level integration tests for WorkbenchScreen. The harness import MUST
// stay first: WorkbenchScreen persists notes/memory under ~/.repogarden, and
// helpers/test-env.ts (pulled in by the harness) repoints HOME at a temp dir
// before any persistence module loads.
import { renderScreen, waitFor, type InkHarness } from "./helpers/ink-harness";

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";

import type { RepoCreature } from "../lib/creature";
import { buildDemoCreatures } from "../lib/demo-roster";
import { readEvents } from "../lib/events";
import { loadMemory } from "../lib/memory";
import { createNote, getNotePath, loadNotes, saveNoteBody, setActive } from "../lib/notes";
import type { ScannedRepo } from "../lib/scanner-types";
import { inferVibe } from "../lib/vibe";
import { ReadyShell } from "../screens/ReadyShell";
import { WorkbenchScreen } from "../screens/WorkbenchScreen";
import { TEST_HOME } from "./helpers/test-env";

const CREATURE = buildDemoCreatures()[0];
const BEHIND_CREATURE = {
  ...CREATURE,
  scan: {
    ...CREATURE.scan,
    isDirty: false,
    ahead: 0,
    behind: 2,
  },
};

const SIZE = { columns: 100, rows: 32 };
const SMALL = { columns: 80, rows: 24 };

const creatureForPersistenceTest = (id: string) => ({
  ...CREATURE,
  id,
  scan: {
    ...CREATURE.scan,
    id,
    name: id,
    path: join(TEST_HOME, "repos", id),
  },
});

// NOTE on ordering: WorkbenchScreen remembers the last-used mode in a
// module-level variable (session-scoped, intentionally not persisted), so a
// test that leaves the screen in NOTES mode would make the next mount default
// to NOTES. The mode-toggle test below flips back to PORTRAIT before
// unmounting; keep that invariant if more tests are added here.

test("WorkbenchScreen mounts in PORTRAIT mode with portrait sections", async () => {
  let closed = 0;
  const harness = renderScreen(
    <WorkbenchScreen creature={CREATURE} onClose={() => (closed += 1)} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes(CREATURE.scan.name), {
      onTimeout: () => harness.lastFrame()
    });

    const frame = harness.lastFrame();
    // Header identity block.
    assert.match(frame, new RegExp(`branch ${CREATURE.scan.branch}`));
    assert.ok(frame.includes(`~/work/${CREATURE.scan.name}`), "tildified repo path renders");
    // Mode toggle badges.
    assert.match(frame, /PORTRAIT/);
    assert.match(frame, /NOTES/);
    // Portrait section navigation ("1 overview · 2 actions · …" strip) and
    // the health score badge ("NN% · LABEL").
    assert.match(frame, /1 overview/);
    assert.match(frame, /2 actions/);
    assert.match(frame, /6 commits/);
    assert.match(frame, /\d+% · /);
    // Portrait footer hint (also proves we're in portrait mode, not notes).
    assert.match(frame, /1-6 section/);
    assert.equal(closed, 0);
  } finally {
    harness.unmount();
  }
});

for (const size of [SMALL, SIZE]) {
  test(`resume cue and folder handoff are obvious at ${size.columns}×${size.rows}`, async () => {
    let opens = 0;
    const harness = renderScreen(
      <WorkbenchScreen
        creature={CREATURE}
        onClose={() => {}}
        onOpenFolder={() => {
          opens += 1;
          return true;
        }}
        usageBarDisabled
      />,
      size
    );
    try {
      await waitFor(() => harness.lastFrame().includes("next move"), {
        onTimeout: () => harness.lastFrame()
      });
      const frame = harness.lastFrame();
      assert.match(frame, /next move [—·] \S+/);
      assert.equal(frame.match(/next move [—·]/g)?.length, 1);
      assert.match(frame, /o open folder · p copy path/);
      assert.doesNotMatch(frame, /switch checkout/);
      for (const line of frame.split("\n")) {
        assert.ok(line.length <= size.columns, `line wider than terminal: ${JSON.stringify(line)}`);
      }

      harness.press("o");
      await waitFor(() => harness.lastFrame().includes("folder opened"), {
        onTimeout: () => harness.lastFrame()
      });
      assert.equal(opens, 1);
    } finally {
      harness.unmount();
    }
  });
}

const projectCheckoutFixture = () => {
  const id = "workbench-project";
  const identity = { id, key: "example.invalid/fixture/cedar", label: "cedar" };
  const home: ScannedRepo = {
    ...CREATURE.scan,
    id: "workbench-project-home",
    name: "cedar-home",
    path: join(TEST_HOME, "repos", "cedar-home"),
    branch: "main",
    isDirty: false,
    ahead: 0,
    lastCommitAt: "2020-01-01T00:00:00.000Z",
  };
  const linked: ScannedRepo = {
    ...home,
    id: "workbench-project-linked",
    name: "cedar-fix",
    path: join(TEST_HOME, "repos", "_worktrees", "cedar-fix"),
    branch: "fix-branch",
    isDirty: true,
    lastCommitAt: new Date().toISOString(),
  };
  const project = (members: ScannedRepo[], liveliest = linked): RepoCreature => ({
    id,
    scan: { ...liveliest, name: identity.label },
    memory: {},
    vibe: inferVibe({ repo: liveliest }),
    project: { identity, home, availableHome: home, liveliest, members, aliases: members },
  });
  return { id, home, linked, project };
};

test("project checkout resumes the awake worktree and switches state, handoff paths, and project notes together", async () => {
  const { id, home, linked, project } = projectCheckoutFixture();
  const creature = project([home, linked]);
  const initialNotes = loadNotes(id);
  const saved = saveNoteBody(id, initialNotes, initialNotes.index.active, "Keep the shared plan here.");
  assert.equal(saved.outcome, "durable");
  const opened: string[] = [];
  const copied: string[] = [];
  const Host = () => {
    const [active, setActive] = useState<RepoCreature>();
    return active ? (
      <WorkbenchScreen
        creature={active}
        onClose={() => setActive(undefined)}
        onOpenFolder={({ path }) => { opened.push(path); return true; }}
        onCopyPath={(path) => { copied.push(path); return true; }}
      />
    ) : (
      <ReadyShell
        creatures={[creature]}
        initialFocusId={id}
        rootsLabel="~/repos"
        onOpenWorkbench={setActive}
        view="garden"
        usageBarDisabled
      />
    );
  };
  assert.equal(creature.vibe.vibe, "awake");
  assert.equal(inferVibe({ repo: home }).vibe, "sleepy");
  const harness = renderScreen(<Host />, SMALL);
  const visible = (text: string) =>
    waitFor(() => harness.lastFrame().includes(text), { onTimeout: () => harness.lastFrame() });
  try {
    await visible("↵ resume");
    harness.press("enter");
    await visible("next move — cedar-fix ·");
    assert.match(harness.lastFrame(), /branch fix-branch · .* · dirty · last commit just now/);
    assert.match(harness.lastFrame(), /checkout 2\/2 · cedar-fix · \[\/\] switch checkout/);
    harness.press("o");
    await visible("folder opened");
    harness.press("p");
    await visible("path copied");

    harness.press("[");
    await visible("next move — cedar-home ·");
    assert.match(harness.lastFrame(), /branch main · .* · clean · last commit \d+y ago/);
    assert.equal(harness.lastFrame().match(/next move —/g)?.length, 1);
    harness.press("o");
    await visible("folder opened");
    harness.press("p");
    await visible("path copied");
    assert.deepEqual(opened, [linked.path, home.path]);
    assert.deepEqual(copied, [linked.path, home.path]);

    harness.press("3");
    await visible("Keep the shared plan here.");
    harness.press("]");
    await visible("checkout 2/2");
    assert.match(harness.lastFrame(), /Keep the shared plan here\./);
    assert.equal(loadNotes(id).bodies[initialNotes.index.active], "Keep the shared plan here.");
  } finally {
    harness.unmount();
  }
});

test("project checkout stays reachable beyond the terminal rows and falls back to home when removed", async () => {
  const { home, linked, project } = projectCheckoutFixture();
  const others = Array.from({ length: SMALL.rows + 1 }, (_, index) => ({
    ...home,
    id: `extra-${index + 1}`,
    name: `extra-${index + 1}`,
    path: join(TEST_HOME, "repos", `extra-${index + 1}`),
  }));
  const members = [home, linked, ...others];
  const opened: string[] = [];
  const screen = (current: RepoCreature) => (
    <WorkbenchScreen
      creature={current}
      onClose={() => {}}
      onOpenFolder={({ path }) => { opened.push(path); return true; }}
    />
  );
  const harness = renderScreen(screen(project(members)), SMALL);
  const selected = (position: number, checkout: ScannedRepo, count = members.length) =>
    waitFor(() => harness.lastFrame().includes(`checkout ${position}/${count} · ${checkout.name}`), {
      onTimeout: () => harness.lastFrame(),
    });
  try {
    await selected(2, linked);
    for (const [index, checkout] of others.entries()) {
      harness.press("]");
      await selected(index + 3, checkout);
    }
    assert.match(harness.lastFrame(), /next move — extra-25 ·/);
    harness.rerender(screen(project(members.slice(0, -1))));
    await selected(1, home, members.length - 1);
    assert.match(harness.lastFrame(), /next move — cedar-home ·/);
    harness.press("o");
    await waitFor(() => opened.length === 1);
    assert.deepEqual(opened, [home.path]);
    harness.rerender(screen(project(members)));
    await selected(1, home);
  } finally {
    harness.unmount();
  }
});

test("Workbench keeps repository updates in the user's external git workflow", async () => {
  const harness = renderScreen(
    <WorkbenchScreen creature={BEHIND_CREATURE} onClose={() => {}} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame()
    });

    harness.press("2");
    await waitFor(() => harness.lastFrame().includes("update from your terminal"), {
      onTimeout: () => harness.lastFrame()
    });
    const frame = harness.lastFrame();
    assert.match(frame, /normal git workflow outside RepoGarden/);
    assert.doesNotMatch(frame, /u pull|press u to pull|fast-forward only/);

    // `u` used to arm an in-workbench pull. It is intentionally inert now:
    // RepoGarden may report behind state, but never updates the repository.
    harness.press("u");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.doesNotMatch(harness.lastFrame(), /press u again to pull|pulling…/);
  } finally {
    harness.unmount();
  }
});

test("Workbench command palette exposes no repository-mutating pull action", async () => {
  const harness = renderScreen(
    <WorkbenchScreen creature={CREATURE} onClose={() => {}} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame()
    });
    harness.press("2", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes("ctrl+1 portrait"), {
      onTimeout: () => harness.lastFrame()
    });
    harness.press("p", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes(`palette · ${CREATURE.scan.name}`), {
      onTimeout: () => harness.lastFrame()
    });
    assert.doesNotMatch(harness.lastFrame(), /pull from remote/);

    harness.press("escape");
    await waitFor(() => !harness.lastFrame().includes(`palette · ${CREATURE.scan.name}`), {
      onTimeout: () => harness.lastFrame()
    });
    harness.press("1", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame()
    });
  } finally {
    // Keep the session-scoped default deterministic even if an assertion
    // above fails while NOTES or its palette is active.
    harness.press("escape");
    await new Promise((resolve) => setTimeout(resolve, 30));
    harness.press("1", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    harness.unmount();
  }
});

test("Esc closes the workbench via onClose", async () => {
  let closed = 0;
  const harness = renderScreen(
    <WorkbenchScreen creature={CREATURE} onClose={() => (closed += 1)} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes(CREATURE.scan.name), {
      onTimeout: () => harness.lastFrame()
    });

    // A bare ESC byte through Ink's parser: Ink buffers the lone \x1b as a
    // possible escape-sequence prefix and auto-flushes it as an "escape"
    // keypress after its internal 20ms pending-input timer — no follow-up
    // byte needed. (cli-main's 30ms mouse-filter flush is a separate layer
    // the harness bypasses.) waitFor absorbs the flush delay.
    harness.press("escape");
    await waitFor(() => closed === 1, { onTimeout: () => harness.lastFrame() });
    assert.equal(closed, 1);
  } finally {
    harness.unmount();
  }
});

test("ctrl+2 switches PORTRAIT → NOTES and ctrl+1 switches back", async () => {
  const harness = renderScreen(
    <WorkbenchScreen creature={CREATURE} onClose={() => {}} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame()
    });

    // ctrl+digit has no legacy terminal byte — the harness encodes it as the
    // kitty CSI-u sequence (\x1b[50;5u), which Ink parses to
    // input "2" + key.ctrl, matching WorkbenchScreen's ctrl+2 binding.
    harness.press("2", { ctrl: true });
    // Notes-mode footer hint replaces the portrait one.
    await waitFor(() => harness.lastFrame().includes("ctrl+1 portrait"), {
      onTimeout: () => harness.lastFrame()
    });
    const notesFrame = harness.lastFrame();
    // Note count badge ("1 NOTE") next to the toggle, and the default
    // "scratch" note's tab. (The full notes footer hint is truncate-end
    // clipped at 100 columns, so assert on the stable leading part only.)
    assert.match(notesFrame, /1 NOTE/);
    assert.match(notesFrame, /• scratch/);
    assert.doesNotMatch(notesFrame, /1-6 section/);
    // Empty fixture note → the editor placeholder shows.
    assert.match(notesFrame, /start typing\. auto-saves on idle\./);

    // ctrl+1 returns to PORTRAIT (and resets the module-level last-used mode
    // so later-mounted workbenches still default to portrait).
    harness.press("1", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame()
    });
    assert.match(harness.lastFrame(), /2 actions/);
  } finally {
    harness.unmount();
  }
});

const waitForNotesEditor = async (harness: InkHarness) => {
  await waitFor(() => harness.lastFrame().includes("ctrl+1 portrait"), {
    onTimeout: () => harness.lastFrame(),
  });
  // Ink can paint the notes footer before the editor focus effect runs.
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
};

test("failed explicit saves keep tab, palette, mode, and close transitions retryable", async () => {
  const creature = creatureForPersistenceTest("workbench-body-write-fail");
  const initial = loadNotes(creature.id);
  const created = createNote(creature.id, initial, "retry note");
  const activeId = created.state.index.active;
  const bodyPath = getNotePath(creature.id, activeId);
  rmSync(bodyPath, { force: true });
  mkdirSync(bodyPath, { recursive: true });
  writeFileSync(join(bodyPath, ".keep"), "", "utf8");

  let closed = 0;
  const harness = renderScreen(
    <WorkbenchScreen creature={creature} onClose={() => (closed += 1)} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("2", { ctrl: true });
    await waitForNotesEditor(harness);

    harness.press("x");
    await waitFor(() => harness.lastFrame().includes("│ x"), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("s", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes("not saved · local note write failed"), {
      onTimeout: () => harness.lastFrame(),
    });
    assert.match(harness.lastFrame(), /unsaved|not saved/);
    assert.deepEqual(readEvents({ repoId: creature.id }), []);

    const indexPath = join(TEST_HOME, ".repogarden", "projects", creature.id, "notes.json");
    harness.writeInput("\x1b[1;5D");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(JSON.parse(readFileSync(indexPath, "utf8")).active, activeId);

    harness.press("p", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.doesNotMatch(harness.lastFrame(), /palette ·/);

    harness.press("1", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.match(harness.lastFrame(), /ctrl\+1 portrait/);
    assert.doesNotMatch(harness.lastFrame(), /1-6 section/);

    harness.press("escape");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(closed, 0);
    assert.match(harness.lastFrame(), /not saved · local note write failed/);
  } finally {
    rmSync(bodyPath, { recursive: true, force: true });
    writeFileSync(bodyPath, "", "utf8");
    harness.press("s", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    harness.press("1", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    harness.unmount();
  }
});

test("index-write failure stays dirty and Ctrl+S retries the index write", async () => {
  const creature = creatureForPersistenceTest("workbench-index-write-fail");
  const initial = loadNotes(creature.id);
  const activeId = initial.index.active;
  const project = join(TEST_HOME, ".repogarden", "projects", creature.id);
  const indexPath = join(project, "notes.json");
  rmSync(indexPath, { force: true });
  mkdirSync(indexPath, { recursive: true });
  writeFileSync(join(indexPath, ".keep"), "", "utf8");

  const harness = renderScreen(
    <WorkbenchScreen creature={creature} onClose={() => {}} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("2", { ctrl: true });
    await waitForNotesEditor(harness);

    harness.press("y");
    await waitFor(() => harness.lastFrame().includes("│ y"), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("s", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes("partially saved"), {
      onTimeout: () => harness.lastFrame(),
    });
    assert.match(harness.lastFrame(), /index update failed · ctrl\+s to retry/);
    assert.equal(readFileSync(getNotePath(creature.id, activeId), "utf8"), "y");
    assert.deepEqual(readEvents({ repoId: creature.id }), []);

    rmSync(indexPath, { recursive: true, force: true });
    writeFileSync(indexPath, JSON.stringify(initial.index, null, 2), "utf8");
    harness.press("s", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes("saved · line"), {
      onTimeout: () => harness.lastFrame(),
    });

    assert.match(harness.lastFrame(), /saved ·/);
    assert.notEqual(
      JSON.parse(readFileSync(indexPath, "utf8")).notes[activeId].updatedAt,
      initial.index.notes[activeId].updatedAt
    );
    assert.equal(readEvents({ repoId: creature.id })[0]?.kind, "note-edited");
  } finally {
    rmSync(indexPath, { recursive: true, force: true });
    writeFileSync(indexPath, JSON.stringify(initial.index, null, 2), "utf8");
    harness.press("1", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    harness.unmount();
  }
});

test("idle autosave reports a body-write failure and keeps the editor unsaved", async () => {
  const creature = creatureForPersistenceTest("workbench-autosave-fail");
  const initial = loadNotes(creature.id);
  const activeId = initial.index.active;
  const bodyPath = getNotePath(creature.id, activeId);
  rmSync(bodyPath, { force: true });
  mkdirSync(bodyPath, { recursive: true });
  writeFileSync(join(bodyPath, ".keep"), "", "utf8");

  const harness = renderScreen(
    <WorkbenchScreen creature={creature} onClose={() => {}} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("2", { ctrl: true });
    await waitForNotesEditor(harness);
    harness.press("z");

    await waitFor(() => harness.lastFrame().includes("not saved · local note write failed"), {
      timeoutMs: 2_500,
      onTimeout: () => harness.lastFrame(),
    });
    assert.deepEqual(readEvents({ repoId: creature.id }), []);
  } finally {
    rmSync(bodyPath, { recursive: true, force: true });
    writeFileSync(bodyPath, "", "utf8");
    harness.press("s", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    harness.press("1", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    harness.unmount();
  }
});

test("blocker success waits for the durable legacy-memory mirror and can be retried", async () => {
  const creature = creatureForPersistenceTest("workbench-blocker-mirror-fail");
  const initial = loadNotes(creature.id);
  createNote(creature.id, initial, "blocker");
  const memoryPath = join(TEST_HOME, ".repogarden", "projects", `${creature.id}.json`);
  mkdirSync(memoryPath, { recursive: true });

  const harness = renderScreen(
    <WorkbenchScreen creature={creature} onClose={() => {}} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(() => harness.lastFrame().includes("1-6 section"), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("2", { ctrl: true });
    await waitForNotesEditor(harness);
    harness.press("b");
    await waitFor(() => harness.lastFrame().includes("│ b"), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("s", { ctrl: true });

    await waitFor(
      () => harness.lastFrame().includes("note saved · blocker status not updated"),
      { onTimeout: () => harness.lastFrame() }
    );
    const beforeRetry = readEvents({ repoId: creature.id });
    assert.equal(beforeRetry.filter((event) => event.kind === "note-edited").length, 1);
    assert.equal(beforeRetry.filter((event) => event.kind === "blocker-added").length, 0);

    rmSync(memoryPath, { recursive: true, force: true });
    harness.press("s", { ctrl: true });
    await waitFor(
      () =>
        readEvents({ repoId: creature.id }).some((event) => event.kind === "blocker-added") &&
        harness.lastFrame().includes("blocker set"),
      { onTimeout: () => harness.lastFrame() }
    );
    assert.match(harness.lastFrame(), /blocker set/);
  } finally {
    rmSync(memoryPath, { recursive: true, force: true });
    harness.press("1", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    harness.unmount();
  }
});

test("saving a non-blocker note does not retry a failed blocker mirror", async () => {
  const creature = creatureForPersistenceTest("workbench-non-blocker-does-not-retry-mirror");
  const initial = loadNotes(creature.id);
  const scratchId = initial.index.active;
  const created = createNote(creature.id, initial, "blocker");
  const blockerSaved = saveNoteBody(creature.id, created.state, created.id, "still blocked");
  assert.equal(blockerSaved.outcome, "durable");
  setActive(creature.id, blockerSaved.state, scratchId);

  const memoryPath = join(TEST_HOME, ".repogarden", "projects", `${creature.id}.json`);
  mkdirSync(memoryPath, { recursive: true });
  const harness = renderScreen(
    <WorkbenchScreen creature={creature} onClose={() => {}} usageBarDisabled />,
    SIZE
  );
  try {
    await waitFor(
      () => harness.lastFrame().includes("note saved · blocker status not updated"),
      { onTimeout: () => harness.lastFrame() }
    );
    harness.press("2", { ctrl: true });
    await waitFor(() => harness.lastFrame().includes("ctrl+1 portrait"), {
      onTimeout: () => harness.lastFrame(),
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    rmSync(memoryPath, { recursive: true, force: true });
    harness.press("s", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 160));

    assert.equal(loadMemory(creature.id).currentBlocker, undefined);
    assert.equal(readEvents({ repoId: creature.id }).some((event) => event.kind === "blocker-added"), false);
    assert.doesNotMatch(harness.lastFrame(), /blocker status saved|blocker set · stuck/);
  } finally {
    rmSync(memoryPath, { recursive: true, force: true });
    harness.press("1", { ctrl: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    harness.unmount();
  }
});
