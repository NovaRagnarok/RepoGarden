import { test, expect } from "@playwright/test";
import fixture from "../fixtures/manifest.json" with { type: "json" };
test("local Worker serves an empty meadow", async ({ request }) => {
  const response = await request.get("/v1/meadow");
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect({ ...manifest, day: fixture.empty.day }).toEqual(fixture.empty);
});
