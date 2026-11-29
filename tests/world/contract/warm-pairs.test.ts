import { strict as assert } from "node:assert";
import test from "node:test";
import { warmPairsForBucket, type Resident } from "../../../src/world/meadow";
import fixture from "../fixtures/manifest.json" with { type: "json" };

test("only yesterday's exact wave endpoints can warm a shared bucket", () => {
  const bucket = fixture.populated;
  const [fromSeed, toSeed] = bucket.warmPairs[0];
  const slots = bucket.residents as Resident[];
  const sent = { fromSeed, toSeed, day: "2026-11-28" };
  assert.deepEqual(warmPairsForBucket(bucket.day, slots, [sent, { ...sent, fromSeed: toSeed, toSeed: fromSeed }]), bucket.warmPairs);
  assert.deepEqual(warmPairsForBucket(bucket.day, slots.slice(1), [sent]), []);
  assert.deepEqual(warmPairsForBucket(bucket.day, slots, [{ ...sent, day: bucket.day }]), []);
});
