import type { Stage } from "../src/world/http";
import { creaturePortrait } from "./creature-art";
import { stageLabels, stages } from "./lineage";
import { el } from "./ui";
import "./growth-viewer.css";

const familyNames = {
  sprout: "Sprout puff",
  mochi: "Meadow mochi",
  dewdrop: "Dewdrop slime",
  bloom: "Bloom folk",
};

export function growthViewer(seed: string, name: string, stage: Stage | null) {
  const open = el("button", "See growth stages");
  open.type = "button";
  open.setAttribute("aria-haspopup", "dialog");
  const container = el("div", open);
  container.className = "growth-entry";

  open.onclick = () => {
    const dialog = el("dialog");
    dialog.className = "growth-viewer";
    dialog.setAttribute("aria-label", "Growth stages for " + name);
    const close = el("button", "Close");
    close.type = "button";
    close.onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    // Let the browser close this dialog before Escape can dismiss the habitat card.
    dialog.onkeydown = event => { if (event.key === "Escape") event.stopPropagation(); };

    const initial = stage ?? 1;
    const { canvas, family } = creaturePortrait(seed, initial);
    const art = el("div", canvas);
    art.setAttribute("aria-hidden", "true");
    const label = (step: Stage) => stage === step ? stageLabels[step] : stageLabels[step] + " preview";
    const previewLabel = el("strong", label(initial));
    const reading = stage === null ? "Current stage unknown" : "Currently " + stageLabels[stage].toLowerCase();
    const current = el("span", stage === initial ? "Current form" : reading);
    current.id = "growth-stage-reading";
    dialog.setAttribute("aria-describedby", current.id);
    const frame = el("figure", art, el("figcaption", previewLabel, current));
    const title = el("div", el("h2", name), el("p", familyNames[family]));
    const heading = el("div", title, close);
    heading.className = "growth-heading";

    const choices = el("fieldset", el("legend", "Preview a stage"));
    for (const step of stages) {
      const radio = el("input");
      radio.type = "radio";
      radio.name = "growth-stage";
      radio.checked = step === initial;
      radio.autofocus = radio.checked;
      const thumb = creaturePortrait(seed, step).canvas;
      thumb.setAttribute("aria-hidden", "true");
      radio.onchange = () => {
        art.replaceChildren(creaturePortrait(seed, step).canvas);
        previewLabel.textContent = label(step);
        current.textContent = stage === step ? "Current form" : reading;
      };
      choices.append(el("label", radio, thumb, el("span", stageLabels[step])));
    }

    dialog.append(heading, frame, choices,
      el("p", "Creatures can grow as their repositories age and gain commits."));
    container.append(dialog);
    dialog.showModal();
  };
  return container;
}
