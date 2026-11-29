import { renderScreen, waitFor } from "./helpers/ink-harness";
import test from "node:test";
import assert from "node:assert/strict";
import { WorkbenchScreen } from "../screens/WorkbenchScreen";
import { buildDemoCreatures } from "../lib/demo-roster";
test("Workbench opens offline and the retired publish key leaves the portrait open", async (t) => {
  const trap = t.mock.method(globalThis, "fetch", () => {
    throw Error("Unexpected network request");
  });
  const screen = renderScreen(
    <WorkbenchScreen creature={buildDemoCreatures()[0]} onClose={() => {}} />,
    { columns: 80, rows: 24 },
  );
  try {
    await waitFor(() => screen.lastFrame().includes("open folder"), {
      onTimeout: screen.lastFrame,
    });
    screen.press("w");
    screen.press("n");
    await waitFor(() => !screen.lastFrame().includes("open folder"), {
      onTimeout: screen.lastFrame,
    });
    assert.doesNotMatch(screen.lastFrame(), /publish|pair your/i);
    assert.equal(trap.mock.callCount(), 0);
  } finally {
    screen.unmount();
  }
});
