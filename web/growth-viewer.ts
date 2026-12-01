import type { Stage } from "../src/world/http";
import { creaturePortrait } from "./creature-art";
import { stageLabels, stagesThroughNext } from "./lineage";
import { el } from "./ui";
import "./growth-viewer.css";

const familyNames = {
  sprout: "Sprout puff",
  mochi: "Meadow mochi",
  dewdrop: "Dewdrop slime",
  bloom: "Bloom folk",
};

function previewPortrait(seed: string, stage: Stage, next: boolean) {
  const { canvas } = creaturePortrait(seed, stage);
  canvas.setAttribute("aria-hidden", "true");
  if (next) {
    const context = canvas.getContext("2d")!;
    context.save();
    context.globalCompositeOperation = "source-in";
    context.fillStyle = "rgb(48 48 48 / 46%)";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.restore();
  }
  return canvas;
}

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

    const { canvas, family } = creaturePortrait(seed, stage);
    const art = el("div", canvas);
    art.setAttribute("aria-hidden", "true");
    const previewLabel = el("strong", stageLabels[stage ?? 3]);
    const current = el("span", stage === null ? "Stage not yet measured" : "Current form");
    current.id = "growth-stage-reading";
    dialog.setAttribute("aria-describedby", current.id);
    const frame = el("figure", art, el("figcaption", previewLabel, current));
    const title = el("div", el("h2", name), el("p", familyNames[family]));
    const heading = el("div", title, close);
    heading.className = "growth-heading";

    dialog.append(heading, frame);
    if (stage === null) {
      close.autofocus = true;
    } else {
      const choices = el("fieldset", el("legend", "Preview a stage"));
      for (const step of stagesThroughNext(stage)) {
        const next = step > stage;
        const label = next ? "Next: " + stageLabels[step] : stageLabels[step];
        const radio = el("input");
        radio.type = "radio";
        radio.name = "growth-stage";
        radio.checked = step === stage;
        radio.autofocus = radio.checked;
        radio.onchange = () => {
          art.replaceChildren(previewPortrait(seed, step, next));
          previewLabel.textContent = step < stage ? label + " preview" : label;
          current.textContent = step === stage ? "Current form" : "Currently " + stageLabels[stage].toLowerCase();
        };
        choices.append(el("label", radio, previewPortrait(seed, step, next), el("span", label)));
      }
      dialog.append(choices);
    }

    dialog.append(el("p", "Creatures can grow as their repositories age and gain commits."));
    container.append(dialog);
    dialog.showModal();
  };
  return container;
}
