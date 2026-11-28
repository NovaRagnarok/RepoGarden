// Ink-level integration tests for ReadyShell: real screen, fake TTY streams,
// real keyboard input through Ink's parser. See helpers/ink-harness.tsx for
// the stream contract and helpers/test-env.ts for the env/HOME isolation.
//
// The harness import MUST stay first so its env guards evaluate before any
// app module.
import { renderScreen, waitFor, type InkHarness } from "./helpers/ink-harness";

import test from "node:test";
import assert from "node:assert/strict";

import { useEffect, useState } from "react";

import { useToasts } from "../components/ui/toast-host";
import { buildDemoCreatures } from "../lib/demo-roster";
import { appendEvent } from "../lib/events";
import { ReadyShell, type ReadyView } from "../screens/ReadyShell";
import type { RepoCreature } from "../lib/creature";
import type { GitHubRepoSnapshot } from "../lib/scanner-types";

// Synthetic roster (same fixtures the demo uses) — no real repos scanned.
// The full roster spans all four vibes, which the rooms-view test relies on.
const ROSTER = buildDemoCreatures();
const FIRST_NAME = ROSTER[0].scan.name;
const GITHUB_REPO: GitHubRepoSnapshot = {
  id: 10_001,
  fullName: "octo/catalog-only",
  owner: "octo",
  name: "catalog-only",
  private: false,
  fork: false,
  archived: false,
  disabled: false,
  htmlUrl: "https://github.com/octo/catalog-only",
  cloneUrl: "https://github.com/octo/catalog-only.git",
  sshUrl: "git@github.com:octo/catalog-only.git",
  language: "TypeScript"
};

// Layout cheat sheet (src/lib/responsive-layout.ts):
// - sidebar needs tier "rich" AND columns >= 120 → 120×40 has it, 100×30 not.
// - rooms view falls back to its compact single-vibe mode when the canvas is
//   short (gardenInnerHeight < 2*ROOM_COMPACT_TRIGGER_H = 32 with 3+ vibes),
//   so the divider-label test uses a 140×50 terminal to get real dividers.
// - 80×24 is the "compact" floor (one cell smaller is the resize prompt).
const WIDE = { columns: 120, rows: 40 };
const ROOMS_SIZE = { columns: 140, rows: 50 };
const SMALL = { columns: 80, rows: 24 };

interface ShellHostProps {
  creatures?: RepoCreature[];
  initialView?: ReadyView;
  onViewChange?: (view: ReadyView) => void;
  onQuit?: () => void;
  githubRepos?: GitHubRepoSnapshot[];
  githubCloningFullNames?: readonly string[];
  onCloneGitHubRepo?: (repo: GitHubRepoSnapshot) => void;
}

// ReadyShell's `view` is controlled by the parent (pressing `g` only calls
// onSetView) — mirror the App component in cli-main.tsx with a tiny stateful
// wrapper that owns the view state.
const ShellHost = ({
  creatures = ROSTER,
  initialView = "garden",
  onViewChange,
  onQuit,
  githubRepos,
  githubCloningFullNames,
  onCloneGitHubRepo
}: ShellHostProps) => {
  const [view, setView] = useState<ReadyView>(initialView);
  return (
    <ReadyShell
      creatures={creatures}
      rootsLabel="~/work"
      view={view}
      onSetView={(next) => {
        onViewChange?.(next);
        setView(next);
      }}
      onQuit={onQuit}
      githubRepos={githubRepos}
      githubEnabled={githubRepos !== undefined}
      githubCloningFullNames={githubCloningFullNames}
      onCloneGitHubRepo={onCloneGitHubRepo}
      usageBarDisabled
    />
  );
};

const mountedFrame = (harness: InkHarness): Promise<void> =>
  waitFor(() => harness.lastFrame().includes("REPOGARDEN"), {
    onTimeout: () => harness.lastFrame()
  });

const StickyStatusHost = () => {
  const { push, setSticky } = useToasts();
  useEffect(() => {
    setSticky("config-persistence", "session-only config warning", "warning", 25);
    push("later transient success", "success", 25);
  }, [push, setSticky]);
  return <ShellHost />;
};

test("keyed sticky status returns after newer transient toasts dismiss", async () => {
  const harness = renderScreen(<StickyStatusHost />, WIDE);
  try {
    await mountedFrame(harness);
    await waitFor(
      () => {
        const frame = harness.lastFrame();
        return frame.includes("session-only config warning") &&
          !frame.includes("later transient success");
      },
      { timeoutMs: 1000, onTimeout: () => harness.lastFrame() }
    );
  } finally {
    harness.unmount();
  }
});

test("ReadyShell mounts in garden view with chrome, view badges, and sidebar repo names", async () => {
  const harness = renderScreen(<ShellHost />, WIDE);
  try {
    await mountedFrame(harness);
    await waitFor(() => harness.lastFrame().includes(FIRST_NAME), {
      onTimeout: () => harness.lastFrame()
    });

    const frame = harness.lastFrame();
    // Header chrome.
    assert.match(frame, /a little local habitat/);
    assert.match(frame, /where your repos live/);
    // View toggle badges (GARDEN active styling is color-only and stripped,
    // but all three labels must be present).
    assert.match(frame, /GARDEN/);
    assert.match(frame, /ROOMS/);
    assert.match(frame, /JOURNAL/);
    // Sidebar: panel title with the roster count + the home row + repo names.
    assert.match(frame, new RegExp(`creatures · ${ROSTER.length}`));
    assert.match(frame, /⌂ home/);
    assert.ok(frame.includes(FIRST_NAME), `sidebar should list ${FIRST_NAME}`);
    // Garden footer hint.
    assert.match(frame, /↑↓ move · ↵ resume · o folder/);
  } finally {
    harness.unmount();
  }
});

test("pressing g cycles view garden → rooms → journal → github → garden", async () => {
  const seen: ReadyView[] = [];
  const harness = renderScreen(<ShellHost onViewChange={(v) => seen.push(v)} />, WIDE);
  try {
    await mountedFrame(harness);

    // garden → rooms. Rooms keeps the garden-style footer, so key off the
    // recorded onSetView call plus the frame staying alive.
    harness.press("g");
    await waitFor(() => seen.length === 1, { onTimeout: () => harness.lastFrame() });
    assert.equal(seen[0], "rooms");

    // rooms → journal. Journal swaps the footer hint line.
    harness.press("g");
    await waitFor(() => harness.lastFrame().includes("↵ enter journal"), {
      onTimeout: () => harness.lastFrame()
    });
    assert.deepEqual(seen, ["rooms", "journal"]);

    // journal → github. Catalog footer exposes GitHub actions.
    harness.press("g");
    await waitFor(() => harness.lastFrame().includes("↵ clone"), {
      onTimeout: () => harness.lastFrame()
    });
    assert.deepEqual(seen, ["rooms", "journal", "github"]);

    // github → garden. Footer reverts to the garden hint.
    harness.press("g");
    await waitFor(
      () => {
        const frame = harness.lastFrame();
        return frame.includes("↑↓ move · ↵ resume · o folder") && !frame.includes("enter journal");
      },
      { onTimeout: () => harness.lastFrame() }
    );
    assert.deepEqual(seen, ["rooms", "journal", "github", "garden"]);
  } finally {
    harness.unmount();
  }
});

test("github catalog keeps clone explicit when the focused target is idle", async () => {
  const cloned: string[] = [];
  const harness = renderScreen(
    <ShellHost
      creatures={[]}
      initialView="github"
      githubRepos={[GITHUB_REPO]}
      onCloneGitHubRepo={(repo) => cloned.push(repo.fullName)}
    />,
    WIDE
  );
  try {
    await mountedFrame(harness);
    await waitFor(() => harness.lastFrame().includes(GITHUB_REPO.fullName), {
      onTimeout: () => harness.lastFrame()
    });
    assert.match(harness.lastFrame(), /↵ clone/);

    harness.press("return");
    await waitFor(() => cloned.length === 1, { onTimeout: () => harness.lastFrame() });
    assert.deepEqual(cloned, [GITHUB_REPO.fullName]);
  } finally {
    harness.unmount();
  }
});

test("github catalog labels an in-flight clone and suppresses repeat activation", async () => {
  let cloneCalls = 0;
  const harness = renderScreen(
    <ShellHost
      creatures={[]}
      initialView="github"
      githubRepos={[GITHUB_REPO]}
      githubCloningFullNames={[GITHUB_REPO.fullName]}
      onCloneGitHubRepo={() => {
        cloneCalls += 1;
      }}
    />,
    WIDE
  );
  try {
    await mountedFrame(harness);
    await waitFor(
      () =>
        harness.lastFrame().includes("cloning…") &&
        harness.lastFrame().includes("clone in progress…"),
      { onTimeout: () => harness.lastFrame() }
    );

    harness.press("return");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(cloneCalls, 0);
  } finally {
    harness.unmount();
  }
});

test("rooms view paints vibe divider labels with counts", async () => {
  const harness = renderScreen(<ShellHost initialView="rooms" />, ROOMS_SIZE);
  try {
    await mountedFrame(harness);

    // The chrome's vibe summary row (Ink-rendered) shows per-vibe counts.
    const byVibe = new Map<string, number>();
    for (const creature of ROSTER) {
      byVibe.set(creature.vibe.vibe, (byVibe.get(creature.vibe.vibe) ?? 0) + 1);
    }
    assert.ok(byVibe.size >= 2, "fixture roster should span multiple vibes");
    for (const [vibe, count] of byVibe) {
      await waitFor(() => harness.lastFrame().includes(`${count} ${vibe}`), {
        onTimeout: () => harness.lastFrame()
      });
    }

    // The room dividers themselves are painted by the garden engine's
    // direct-stdout painter (src/garden/engine.ts), NOT by Ink — they never
    // appear in lastFrame(). The engine writes to the harness's fake stdout
    // though, so assert against the combined output(). Divider label format:
    // "<vibe> · <descriptor> · <count>" (long) or "<vibe> · <count>" (short),
    // optionally with a " · page/pages" suffix — see formatShelfDividerLabel
    // in src/lib/garden-layout.ts.
    for (const [vibe, count] of byVibe) {
      const divider = new RegExp(`${vibe} · (?:[a-z ]+ · )?${count}`);
      await waitFor(() => divider.test(harness.output()), {
        onTimeout: () => harness.lastFrame()
      });
    }
  } finally {
    harness.unmount();
  }
});

test("journal view: Esc toggles two-pane focus between event pane and sidebar", async () => {
  // Seed the (HOME-isolated) journal store: with zero events JournalView
  // renders only its empty-state panel, whose pane-focus indication is
  // border-color-only and invisible after ANSI stripping. With events
  // present, the header's controls row spells the focus owner out in text.
  appendEvent({
    ts: new Date(Date.now() - 60_000).toISOString(),
    repoId: ROSTER[0].id,
    repoName: FIRST_NAME,
    kind: "commit",
    payload: { subject: "seeded test commit" }
  });
  appendEvent({
    ts: new Date().toISOString(),
    repoId: ROSTER[1].id,
    repoName: ROSTER[1].scan.name,
    kind: "note-created",
    payload: { name: "scratch" }
  });

  const harness = renderScreen(<ShellHost initialView="journal" />, WIDE);
  try {
    await mountedFrame(harness);

    // The event timeline pane renders the seeded events.
    await waitFor(() => harness.lastFrame().includes("2 events"), {
      onTimeout: () => harness.lastFrame()
    });

    // Two-pane focus model (CHANGELOG 0.9.1): the focus owner is announced
    // by JournalView's OWN hint row — "↑↓/jk events" when the event pane has
    // the keyboard, "↑↓/jk repo" when the sidebar does. (ReadyShell's static
    // journal footer mentions both "enter journal" and "esc back to sidebar"
    // regardless of focus, so it can't be used as the signal.)
    const paneFocused = () => harness.lastFrame().includes("↑↓/jk events");
    const sidebarFocused = () => harness.lastFrame().includes("↑↓/jk repo");

    // Pane focus + the virtual "home" sidebar row are applied by an effect
    // on journal entry, one frame after first paint — wait for both.
    await waitFor(() => paneFocused(), { onTimeout: () => harness.lastFrame() });
    await waitFor(() => /›\s*⌂\s*home/.test(harness.lastFrame()), {
      onTimeout: () => harness.lastFrame()
    });

    // While the PANE owns focus, ↓ must not move the sidebar cursor.
    harness.press("down");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.match(harness.lastFrame(), /›\s*⌂\s*home/);
    assert.ok(paneFocused());

    // Esc flips keyboard focus to the sidebar.
    harness.press("escape");
    await waitFor(() => sidebarFocused(), { onTimeout: () => harness.lastFrame() });

    // Now ↓ walks the sidebar: home → first creature gets the focus cursor.
    // (Use .some(): once the selection lands, the journal panel title also
    // mentions the repo name — "journal · <repo>" — without a cursor.)
    harness.press("down");
    await waitFor(
      () =>
        harness
          .lastFrame()
          .split("\n")
          .some((row) => row.includes(FIRST_NAME) && row.includes("›")),
      { onTimeout: () => harness.lastFrame() }
    );
    // Scoping followed the sidebar selection.
    assert.match(harness.lastFrame(), new RegExp(`journal · ${FIRST_NAME}`));

    // Esc again hands focus back to the event pane.
    harness.press("escape");
    await waitFor(() => paneFocused(), { onTimeout: () => harness.lastFrame() });
  } finally {
    harness.unmount();
  }
});

test("q calls onQuit", async () => {
  let quits = 0;
  const harness = renderScreen(<ShellHost onQuit={() => (quits += 1)} />, WIDE);
  try {
    await mountedFrame(harness);
    harness.press("q");
    await waitFor(() => quits === 1, { onTimeout: () => harness.lastFrame() });
    assert.equal(quits, 1);
  } finally {
    harness.unmount();
  }
});

test("small terminal (80×24): ReadyShell renders without throwing and keeps chrome labels", async () => {
  const seen: ReadyView[] = [];
  const harness = renderScreen(<ShellHost onViewChange={(v) => seen.push(v)} />, SMALL);
  try {
    await mountedFrame(harness);
    const frame = harness.lastFrame();
    // Compact tier: no sidebar, but the chrome must survive the squeeze
    // (regression class: flexShrink collapsing labels, 0.9.1).
    assert.match(frame, /REPOGARDEN/);
    assert.match(frame, /GARDEN/);
    assert.match(frame, /ROOMS/);
    assert.match(frame, /JOURNAL/);
    assert.match(frame, /↑↓ move · ↵ resume · o folder/);
    // Sanity: no rendered line exceeds the terminal width.
    for (const line of frame.split("\n")) {
      assert.ok(line.length <= SMALL.columns, `line wider than terminal: ${JSON.stringify(line)}`);
    }
    // Keyboard input still routes in the compact layout.
    harness.press("g");
    await waitFor(() => seen.length === 1, { onTimeout: () => harness.lastFrame() });
    assert.deepEqual(seen, ["rooms"]);
  } finally {
    harness.unmount();
  }
});

test("project checkout focus follows a project across member additions, removals, and reordered pages", async () => {
  const [alpha, fixture] = ROSTER;
  const id = "project-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const identity = { id, label: fixture.scan.name, key: "example.test/team/project" };
  const main = { ...fixture.scan, project: identity };
  const linked = { ...fixture.scan, id: "linked-checkout", path: "/fixture/linked", project: identity };
  const memberCreature = (members: typeof main[], liveliest = main): RepoCreature => ({
    ...fixture, id, scan: liveliest,
    project: {
      identity, home: main, availableHome: main, liveliest, members, aliases: [main, linked],
    },
  });
  const seen: Array<string | null> = [];
  const opened: RepoCreature[] = [];
  const shell = (creatures: RepoCreature[]) => (
    <ReadyShell
      creatures={creatures}
      onOpenHelp={(id) => seen.push(id)}
      onOpenWorkbench={(creature) => opened.push(creature)}
      usageBarDisabled
    />
  );
  const harness = renderScreen(shell([alpha, memberCreature([main])]), SMALL);
  try {
    await mountedFrame(harness);
    harness.press("down");
    await waitFor(() => harness.lastFrame().includes(fixture.scan.name));
    harness.press("?");
    await waitFor(() => seen.length === 1);
    assert.equal(seen[0], id);

    const others = Array.from({ length: 25 }, (_, index) => ({
      ...alpha, id: `other-project-${index}`, scan: { ...alpha.scan, name: `other ${index}` },
    }));
    harness.rerender(shell([alpha, ...others, memberCreature([main, linked], linked)]));
    await waitFor(() => /page [2-9][0-9]*\//.test(harness.lastFrame()), {
      onTimeout: () => harness.lastFrame(),
    });
    harness.press("?");
    await waitFor(() => seen.length === 2);
    assert.equal(seen[1], id);
    harness.press("enter");
    await waitFor(() => opened.length === 1);
    assert.equal(opened[0].project?.liveliest.path, linked.path);

    harness.rerender(shell([memberCreature([main]), alpha]));
    await waitFor(() => !/page [2-9][0-9]*\//.test(harness.lastFrame()));
    harness.press("enter");
    await waitFor(() => opened.length === 2);
    assert.equal(opened[1].id, id);
    assert.deepEqual(opened[1].project?.members.map(({ path }) => path), [main.path]);
  } finally {
    harness.unmount();
  }
});
