import test from "node:test";
import assert from "node:assert/strict";
import worker from "../index";
import fixture from "../../tests/world/fixtures/manifest.json" with { type: "json" };
test("empty meadow matches the public manifest", async () => {
  const response = await worker.fetch(new Request("https://fixture.invalid/v1/meadow"), {} as never);
  const body = await response.json();
  assert.match(body.day, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual({ ...body, day: fixture.empty.day }, fixture.empty);
});
