import { renderScreen, waitFor } from "./helpers/ink-harness";
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { WorkbenchScreen } from "../screens/WorkbenchScreen";
import { buildDemoCreatures } from "../lib/demo-roster";
import { gardenDir, originDir, save, select } from "../lib/world-publish/storage";

test("world-offline-startup opens and cancels the 80×24 Workbench without requests", async (t) => {
  const origin = "http://127.0.0.1:1";
  process.env.REPOGARDEN_WORLD_TEST_ORIGIN = origin;
  const trap = t.mock.method(globalThis, "fetch", () => {
    throw Error("Unexpected world request");
  });
  const creature = buildDemoCreatures()[0];
  creature.scan = {
    ...creature.scan,
    project: { id: "project", key: "fixture", label: "project" },
    identityReliable: true,
  };
  const gardenId = "a".repeat(32),
    dir = gardenDir(origin, gardenId);
  for (const state of ["fresh", "paired", "expired", "empty-cache", "stale-cache"]) {
    rmSync(originDir(origin), { recursive: true, force: true });
    if (state !== "fresh")
      select(origin, {
        gardenId,
        credential: "fixture",
        expiresAt: state === "expired" ? 1 : 9999999999,
      });
    if (["expired", "paired", "stale-cache"].includes(state))
      save(join(dir, "confirmed"), {
        origin,
        gardenId,
        revision: state === "stale-cache" ? 9 : 0,
        snapshot: { schemaVersion: 1, creatures: [] },
      });
    const screen = renderScreen(<WorkbenchScreen creature={creature} onClose={() => {}} />, {
      columns: 80,
      rows: 24,
    });
    try {
      const see = (text: string) =>
        waitFor(() => screen.lastFrame().includes(text), { onTimeout: screen.lastFrame });
      await see("w publish");
      screen.press("w");
      await see("Publish to the shared garden");
      if (state === "empty-cache") await see("Fetch my garden");
      if (["paired", "expired", "stale-cache"].includes(state)) {
        screen.press("v");
        await see("Exact outgoing JSON");
        screen.press("t");
        await see("frame B");
        screen.press("j");
        await see("Formatted JSON");
        screen.press("x");
        await see("withdraw one");
      }
      screen.press("escape");
      await see("w publish");
    } finally {
      screen.unmount();
    }
  }
  assert.equal(trap.mock.callCount(), 0);
});
