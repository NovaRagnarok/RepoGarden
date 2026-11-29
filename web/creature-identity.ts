import { isSeed } from "../src/world/snapshot";

const families = ["sprout", "mochi", "dewdrop", "bloom"] as const;
const v1FamilyCount = 96;

function subSeed(seed: string, trait: string) {
  let hash = 2166136261;
  for (const char of `garden-v1/${seed}/${trait}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

export function creatureFor(seed: string) {
  if (!isSeed(seed)) throw new RangeError("Expected a public seed");
  // V1 always selects the original 96 IDs per family, even when art is appended.
  const family = families[subSeed(seed, "family") % families.length];
  const individual = 1 + subSeed(seed, "individual") % v1FamilyCount;
  return {
    id: `${family}-${String(individual).padStart(2, "0")}`,
    motion: subSeed(seed, "motion"),
  };
}
