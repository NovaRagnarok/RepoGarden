// The harness import must stay first: it redirects HOME and disables provider
// reads before the production coordinator or any persistence module loads.
import {
  createProductionInput,
  renderInk,
  waitFor,
  type InkHarness,
} from "./helpers/ink-harness";

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

import { TEST_HOME } from "./helpers/test-env";
import { Root, type AppRuntimeOptions } from "../cli-main";
import {
  TUI_CONFIG_SCHEMA_VERSION,
  type TuiConfig,
} from "../lib/config";

process.env.REPOGARDEN_NO_UPDATE_CHECK = "1";

const SIZE = { columns: 120, rows: 40 };
const READY_MARKER = "⌂ home";

const FIXTURE_CONFIG: TuiConfig = {
  schemaVersion: TUI_CONFIG_SCHEMA_VERSION,
  themeId: "high-contrast",
  scanRoots: [],
  view: "garden",
  reducedMotion: true,
  usageBarDisabled: true,
  observer: { enabled: false },
  gardenPaginate: true,
  gardenDensity: "comfortable",
  bellOnVibeChange: false,
  github: {
    enabled: false,
    includePrivate: false,
    affiliations: ["owner"],
    cacheTtlMinutes: 30,
    cloneProtocol: "ssh",
  },
};

const FIXTURE_RUNTIME: AppRuntimeOptions = {
  bootScanDelayMs: 40,
  minBootPresentationMs: 0,
  scheduleStartupPrune: () => undefined,
};

const frameContext = (harness: InkHarness): (() => string) =>
  () => harness.lastFrame();

test("production coordinator replaces stale screens and handles wrapped terminal input", async () => {
  const input = createProductionInput();
  const harness = renderInk(
    <Root initialConfig={FIXTURE_CONFIG} appRuntime={FIXTURE_RUNTIME} />,
    { ...SIZE, input }
  );

  try {
    await waitFor(() => harness.lastFrame().includes("HABITAT WAKEUP"), {
      onTimeout: frameContext(harness),
    });
    await waitFor(() => harness.lastFrame().includes("FIRST RUN"), {
      onTimeout: frameContext(harness),
    });
    assert.doesNotMatch(harness.lastFrame(), /HABITAT WAKEUP|waking up local state/);

    // Use the real onboarding handler to seed the synthetic roster and enter
    // ready state without scanning any filesystem repository.
    harness.press("d");
    await waitFor(() => harness.lastFrame().includes(READY_MARKER), {
      onTimeout: frameContext(harness),
    });
    assert.doesNotMatch(harness.lastFrame(), /FIRST RUN|choose where your repos live/);

    harness.press("?");
    await waitFor(() => harness.lastFrame().includes("keyboard shortcuts"), {
      onTimeout: frameContext(harness),
    });
    assert.ok(!harness.lastFrame().includes(READY_MARKER), "ready chrome must not remain under help");

    // A mouse report split after ESC must be recombined and stripped by the
    // production wrapper. It must neither close Help nor leak printable tail
    // bytes into Ink as keyboard input.
    harness.writeInput("\x1b");
    harness.writeInput("[<0;42;7M");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.match(harness.lastFrame(), /keyboard shortcuts/);
    assert.doesNotMatch(harness.lastFrame(), /<0;42;7M/);

    // A genuinely bare ESC takes the production wrapper's pending-prefix
    // timeout path, reaches Ink, and returns to the coordinator's ready phase.
    harness.press("escape");
    await waitFor(
      () => harness.lastFrame().includes(READY_MARKER) &&
        !harness.lastFrame().includes("keyboard shortcuts"),
      { onTimeout: frameContext(harness) }
    );

    harness.press("s");
    await waitFor(() => harness.lastFrame().includes("SETTINGS"), {
      onTimeout: frameContext(harness),
    });
    assert.ok(!harness.lastFrame().includes(READY_MARKER), "ready chrome must not remain under settings");
    harness.press("escape");
    await waitFor(
      () => harness.lastFrame().includes(READY_MARKER) &&
        !harness.lastFrame().includes("SETTINGS"),
      { onTimeout: frameContext(harness) }
    );

    harness.press("U");
    await waitFor(() => harness.lastFrame().includes("claude / codex plan windows"), {
      onTimeout: frameContext(harness),
    });
    assert.ok(!harness.lastFrame().includes(READY_MARKER), "ready chrome must not remain under usage");
    harness.press("escape");
    await waitFor(
      () => harness.lastFrame().includes(READY_MARKER) &&
        !harness.lastFrame().includes("claude / codex plan windows"),
      { onTimeout: frameContext(harness) }
    );
  } finally {
    harness.unmount();
  }
});

test("completed subtree inventory gives one warning line and masks details in Help", async () => {
  const fixture = mkdtempSync(join(TEST_HOME, "repogarden-help-"));
  const root = join(fixture, "long-parent-".repeat(7));
  mkdirSync(root);
  const one = join(root, "one");
  const two = join(root, "two");
  const clone = join(root, "clone");
  const blocked = join(root, "private-folder");
  for (const path of [one, two, clone, blocked]) mkdirSync(path);
  for (const path of [one, two, clone]) {
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: path });
  }
  execFileSync("git", ["remote", "add", "origin", "https://git.example.test/team/one.git"], { cwd: one });
  execFileSync("git", ["remote", "add", "origin", "git@git.example.test:team/one"], { cwd: clone });
  const harness = renderInk(
    <Root
      initialConfig={{ ...FIXTURE_CONFIG, scanRoots: [root] }}
      appRuntime={{
        ...FIXTURE_RUNTIME,
        scanFileSystem: {
          readDirectory: (path) => {
            if (path === blocked) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
            return readdirSync(path);
          },
        },
      }}
    />,
    { columns: 80, rows: 24 }
  );
  const warning = "1 folder couldn't be read · ? for details";
  try {
    await waitFor(() => harness.lastFrame().includes(warning), { onTimeout: frameContext(harness) });
    assert.equal(harness.lastFrame().split("\n").filter((line) => line.includes(warning)).length, 1);
    assert.doesNotMatch(harness.lastFrame(), /private-folder/);
    assert.match(harness.output(), /found 2 creatures/);
    harness.press("?");
    await waitFor(() => harness.lastFrame().includes("private-folder"), { onTimeout: frameContext(harness) });
    assert.ok(harness.lastFrame().split("\n").some((line) =>
      line.includes("~/…") && line.includes("private-folder")
    ));
    harness.press("escape");
    await waitFor(() => harness.lastFrame().includes(warning), { onTimeout: frameContext(harness) });
    harness.press("m");
    await waitFor(() => harness.lastFrame().includes("mask"), { onTimeout: frameContext(harness) });
    harness.press("?");
    await waitFor(() => harness.lastFrame().includes("Folders that couldn't be read"), { onTimeout: frameContext(harness) });
    assert.doesNotMatch(harness.lastFrame(), /private-folder/);
  } finally {
    harness.unmount();
    rmSync(fixture, { recursive: true, force: true });
  }
});
