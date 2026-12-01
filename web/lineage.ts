import type { Stage } from "../src/world/http";
import { creaturePortrait } from "./creature-art";
import { el } from "./ui";

const stages = [1, 2, 3, 4] as const;
export const stageLabels = { 1: "Newborn", 2: "Young", 3: "Grown", 4: "Elder" };

export function stagesThroughNext(stage: Stage) {
  return stages.slice(0, stage + 1);
}

export function lineage(seed: string, stage: Stage | null) {
  if (stage === null) return el("p", "Unclassified");

  const forms = el("ol");
  forms.className = "creature-lineage";
  forms.setAttribute("aria-label", "Growth stages");
  for (const form of stagesThroughNext(stage)) {
    const { canvas } = creaturePortrait(seed, form);
    canvas.setAttribute("aria-hidden", "true");
    const item = el("li", canvas, el("span", stageLabels[form]));
    if (form === stage) item.setAttribute("aria-current", "step");
    if (form > stage) {
      item.className = "next-form";
      item.append(el("span", "Next"));
    }
    forms.append(item);
  }
  return forms;
}
