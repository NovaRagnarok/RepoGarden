import { isSeed } from "../src/world/snapshot";

function subSeed(seed: string, trait: string) {
  let hash = 2166136261;
  for (const char of `garden-v1/${seed}/${trait}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

export function creatureMotion(seed: string) {
  if (!isSeed(seed)) throw new RangeError("Expected a public seed");
  return subSeed(seed, "motion");
}
