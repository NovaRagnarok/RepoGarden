import { strict as assert } from "node:assert";
import test from "node:test";
import { isErrorBody } from "../../../src/world/http";
import errors from "../fixtures/errors.json" with { type: "json" };

test("common errors accept only the defined code", () => {
  for (const v of errors) assert.ok(isErrorBody(v.body));
  assert.equal(isErrorBody({ error: { code: "revision_conflict" } }), false);
  assert.equal(isErrorBody({ error: { code: "not_found", currentRevision: 1 } }), false);
  assert.equal(isErrorBody({ error: { code: "private" } }), false);
});
