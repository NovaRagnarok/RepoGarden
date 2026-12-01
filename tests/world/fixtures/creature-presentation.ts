import goldens from "../../../src/world/creature-sprite/goldens.json" with { type: "json" };
import type { Stage } from "../../../src/world/http";

// Use the first pinned seed per family, in every form, on both hosted runtimes.
const families = new Map<string, string>();
for (const { seed, family } of goldens) {
  if (!families.has(family)) families.set(family, seed);
}
export const presentationGoldens = goldens
  .filter(({ seed, family }) => families.get(family) === seed)
  .map(row => ({ ...row, stage: row.stage as Stage }));
