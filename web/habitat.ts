import { encounter, pairResidents, worldName, worldPortrait } from "../src/world";
import type { Manifest, Resident } from "../src/world";
import layouts from "../tests/world/fixtures/scenes.json" with { type: "json" };
import { landscape } from "./art";
import { el, gardenLink } from "./ui";

class WorldPortrait extends HTMLElement {
  private timer?: number;
  private motion = matchMedia("(prefers-reduced-motion: reduce)");
  private reset = () => {
    clearInterval(this.timer);
    const { frameA, frameB, rgb } = worldPortrait(this.dataset.seed!);
    const canvas = this.querySelector("canvas")!;
    const ctx = canvas.getContext("2d")!;
    const paint = (frame: number[][]) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = rgb;
      frame.forEach((row, y) => row.forEach((on, x) => {
        if (on) ctx.fillRect(x, y, 1, 1);
      }));
    };
    paint(frameA);
    if (!this.motion.matches) {
      let nextB = true;
      this.timer = window.setInterval(() => {
        paint(nextB ? frameB : frameA);
        nextB = !nextB;
      }, 500);
    }
  };
  connectedCallback() {
    this.reset();
    this.motion.addEventListener("change", this.reset);
  }
  disconnectedCallback() {
    clearInterval(this.timer);
    this.motion.removeEventListener("change", this.reset);
  }
}
customElements.define("world-portrait", WorldPortrait);

export function field(props: (string | number)[][] = []) {
  const stage = el("div", landscape(props));
  stage.className = "field";
  return stage;
}

export function actor(seed: string, pose: (number | string)[], arrival = false) {
  const canvas = el("canvas");
  canvas.width = 24;
  canvas.height = 12;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", worldName(seed));
  const sprite = document.createElement("world-portrait");
  sprite.dataset.seed = seed;
  sprite.dataset.facing = String(pose[2]);
  sprite.style.left = Number(pose[0]) / layouts.width * 100 + "%";
  sprite.style.top = Number(pose[1]) / layouts.height * 100 + "%";
  if (arrival) sprite.classList.add("arrival");
  sprite.append(canvas);
  return sprite;
}

function residentLabel(r: Resident) {
  return el("li", worldName(r.seed), " · ", gardenLink(r.gardenId));
}

export async function meadowScenes(manifest: Manifest) {
  const scenes = await Promise.all(pairResidents(manifest.residents).map(async ([a, b]) => {
    if (!b) {
      const stage = field();
      stage.append(actor(a.seed, layouts.solo.resident));
      return el("figure", stage, el("figcaption", el("h2", "A quiet spot"), el("ul", residentLabel(a))));
    }
    const warm = manifest.warmPairs.some(pair => pair.includes(a.seed) && pair.includes(b.seed));
    const result = await encounter(manifest.day, a, b, warm);
    const scene = layouts.scenes[result.scene];
    const pose = scene[warm ? "acknowledged" : "ordinary"];
    const [lead, partner] = result.lead === a.seed ? [a, b] : [b, a];
    const stage = field(pose.props);
    stage.append(actor(lead.seed, pose.lead), actor(partner.seed, pose.partner));
    const caption = el("figcaption", el("h2", scene.name));
    if (lead.gardenId === partner.gardenId) {
      caption.append(el("p", worldName(lead.seed), " and ", worldName(partner.seed), " from ", gardenLink(lead.gardenId), "."));
    } else {
      caption.append(el("ul", residentLabel(lead), residentLabel(partner)));
    }
    if (warm) caption.append(el("p", "A wave from yesterday carries into today."));
    return el("figure", stage, caption);
  }));
  const collection = el("div", ...scenes);
  collection.className = "collection";
  return collection;
}
