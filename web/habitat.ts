import { encounter, pairResidents, worldName, worldPortrait } from "../src/world";
import type { Manifest } from "../src/world";
import layouts from "../tests/world/fixtures/scenes.json" with { type: "json" };
import { habitatProp, landscape, paintLandscape } from "./art";
import { habitatLayout, habitatPosition, type Facing, type HabitatGroup, type Point } from "./habitat-motion";
import { el, gardenLink, link } from "./ui";

const SCALE = 2;

type Creature = {
  seed: string;
  name: string;
  state?: "public" | "hidden" | "waiting" | "visiting";
  status?: string;
  gardenId?: string;
  github?: string;
  control?: HTMLElement;
};

type Meeting = {
  seeds: [string, string];
  name?: string;
  warm?: boolean;
  pose?: typeof layouts.scenes[number]["ordinary"];
};

class WorldPortrait extends HTMLElement {
  private paintFrame?: (second: boolean) => void;
  private previous?: boolean;

  setCreature(creature: Creature) {
    const canvas = el("canvas");
    canvas.width = 24;
    canvas.height = 12;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", creature.name);
    this.dataset.seed = creature.seed;
    this.append(canvas);

    const ctx = canvas.getContext("2d")!;
    const { frameA, frameB, rgb } = worldPortrait(creature.seed);
    this.paintFrame = second => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = rgb;
      const frame = second ? frameB : frameA;
      frame.forEach((row, y) => row.forEach((on, x) => {
        if (on) ctx.fillRect(x, y, 1, 1);
      }));
    };
    this.showFrame(false);
  }

  showFrame(second: boolean) {
    if (second === this.previous) return;
    this.previous = second;
    this.paintFrame?.(second);
  }
}
customElements.define("world-portrait", WorldPortrait);

function place(node: HTMLElement, point: Point) {
  const transform = `translate(${point.x * SCALE}px, ${point.y * SCALE}px)`;
  if (node.style.transform !== transform) node.style.transform = transform;
}

class HabitatScene extends HTMLElement {
  private ground = landscape();
  private stage = el("div", this.ground);
  private card = el("div");
  private roster = el("details");
  private motion = matchMedia("(prefers-reduced-motion: reduce)");
  private resize = new ResizeObserver(() => this.layout());
  private frame = 0;
  private idleStart = 0;
  private width = 0;
  private plan = habitatLayout([], 164);
  private groups: HabitatGroup[] = [];
  private actors = new Map<string, { button: HTMLButtonElement; sprite: WorldPortrait; creature: Creature }>();
  private props: { stamp: HTMLCanvasElement; anchor: string; x: number; y: number; wave: boolean }[] = [];
  private meetings = new Map<string, Meeting>();
  private selected?: string;

  connectedCallback() {
    this.stage.className = "habitat-stage";
    this.card.className = "habitat-card";
    this.card.id = "creature-details";
    this.card.hidden = true;
    this.roster.className = "habitat-roster";
    this.append(this.stage, this.roster);
    this.stage.onclick = event => { if (event.target === this.ground) this.dismiss(); };
    this.stage.onkeydown = event => {
      if (event.key !== "Escape" || !this.selected) return;
      this.actors.get(this.selected)?.button.focus();
      this.dismiss();
      event.stopPropagation();
    };
    this.resize.observe(this.stage);
    this.motion.addEventListener("change", this.resume);
    document.addEventListener("visibilitychange", this.resume);
    this.layout();
    this.resume();
  }

  disconnectedCallback() {
    this.resize.disconnect();
    this.motion.removeEventListener("change", this.resume);
    document.removeEventListener("visibilitychange", this.resume);
    cancelAnimationFrame(this.frame);
  }

  setResidents(creatures: readonly Creature[], meetings: readonly Meeting[]) {
    this.dismiss();
    this.stage.replaceChildren(this.ground);
    this.actors.clear();
    this.meetings.clear();
    this.groups = [];
    this.props = [];

    for (const meeting of meetings) {
      const { pose, seeds } = meeting;
      const order = pose && Number(pose.lead[0]) > Number(pose.partner[0]) ? [1, 0] : [0, 1];
      const ordered = order.map(i => seeds[i]);
      const anchors = pose && [pose.lead, pose.partner];
      this.groups.push({
        seeds: ordered,
        pose: anchors && order.map(i => ({ y: Number(anchors[i][1]) - 30, facing: anchors[i][2] as Facing })),
      });
      for (const seed of seeds) this.meetings.set(seed, meeting);
      for (const [kind, x, y] of pose?.props ?? []) {
        const wave = kind === "wave";
        const stamp = habitatProp(String(kind));
        const middle = (Number(pose!.lead[0]) + Number(pose!.partner[0])) / 2;
        this.props.push({
          stamp, wave, anchor: wave ? seeds[0] : ordered[0],
          x: wave ? 0 : Math.max(-20, Math.min(20, Math.round((Number(x) - middle) / 2))),
          y: wave ? -14 : Math.max(-16, Number(y) - 28),
        });
        this.stage.append(stamp);
      }
    }

    const list = el("ul");
    for (const creature of creatures) {
      const { seed, name, state, status, gardenId, control } = creature;
      if (!this.meetings.has(seed)) this.groups.push({ seeds: [seed], edge: state === "hidden" || state === "waiting" ? true : undefined });
      const sprite = new WorldPortrait();
      sprite.setCreature(creature);
      const button = el("button", sprite);
      button.type = "button";
      button.className = "habitat-actor";
      button.dataset.state = state ?? "";
      button.setAttribute("aria-label", name);
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", "creature-details");
      button.onfocus = button.onclick = () => this.select(seed);
      this.actors.set(seed, { button, sprite, creature });
      this.stage.append(button);

      const row = el("li", el("strong", name));
      if (status) row.append(el("span", status));
      if (gardenId) row.append(gardenLink(gardenId));
      if (control) row.append(control);
      list.append(row);
    }
    this.roster.replaceChildren(el("summary", `Creatures (${creatures.length})`), list);
    this.roster.hidden = !creatures.length;
    this.layout(true);
  }

  private layout(force = false) {
    const width = Math.floor(this.stage.clientWidth / SCALE);
    if (!width || (!force && width === this.width)) return;
    this.width = width;
    this.plan = habitatLayout(this.groups, this.width);
    paintLandscape(this.ground, this.width, this.plan.height);
    this.ground.style.width = `${this.width * SCALE}px`;
    this.stage.style.setProperty("--habitat-foreground", String(this.plan.height + 1));
    this.draw(performance.now());
    if (this.selected) this.anchorCard(this.selected);
  }

  private draw = (now: number) => {
    if (!this.width || document.hidden) return;
    const time = Date.now();
    const still = this.motion.matches;
    const second = !still && Math.floor((now - this.idleStart) / 500) % 2 === 1;
    for (const [seed, route] of this.plan.routes) {
      const actor = this.actors.get(seed)!;
      const point = habitatPosition(route, time, still);
      place(actor.button, point);
      const depth = String(point.y);
      if (actor.button.style.zIndex !== depth) actor.button.style.zIndex = depth;
      if (actor.sprite.dataset.facing !== point.facing) actor.sprite.dataset.facing = point.facing;
      actor.sprite.showFrame(second);
    }
    for (const { stamp, anchor, x, y, wave } of this.props) {
      const spot = wave ? habitatPosition(this.plan.routes.get(anchor)!, time, still) : this.plan.meetingSpots.get(anchor)!;
      stamp.hidden = wave && !still && !("meeting" in spot && spot.meeting);
      if (!stamp.hidden) place(stamp, { x: spot.x + x, y: spot.y + y });
    }
  };

  private resume = () => {
    cancelAnimationFrame(this.frame);
    if (document.hidden) return;
    this.idleStart = performance.now();
    this.draw(this.idleStart);
    if (!this.motion.matches) this.frame = requestAnimationFrame(this.tick);
  };

  private tick = (now: number) => {
    this.draw(now);
    if (!document.hidden) this.frame = requestAnimationFrame(this.tick);
  };

  private dismiss() {
    if (this.selected) this.actors.get(this.selected)?.button.setAttribute("aria-expanded", "false");
    this.selected = undefined;
    this.card.hidden = true;
  }

  private select(seed: string) {
    if (this.selected === seed) return;
    this.dismiss();
    this.selected = seed;
    const { button, creature } = this.actors.get(seed)!;
    button.setAttribute("aria-expanded", "true");
    const heading = el("strong", creature.name);
    this.card.replaceChildren(heading);
    if (creature.status) this.card.append(el("p", creature.status));
    if (creature.gardenId) this.card.append(gardenLink(creature.gardenId));
    if (creature.github) this.card.append(link("View on GitHub", creature.github));
    const meeting = this.meetings.get(seed);
    if (meeting?.name) {
      const partner = this.actors.get(meeting.seeds.find(id => id !== seed)!)!.creature;
      this.card.append(el("p", meeting.name + " with " + partner.name + "."));
    }
    if (meeting?.warm) this.card.append(el("p", "A wave from yesterday carries into today."));
    button.after(this.card);
    this.card.hidden = false;
    this.anchorCard(seed);
  }

  private anchorCard(seed: string) {
    const point = habitatPosition(this.plan.routes.get(seed)!, Date.now(), this.motion.matches);
    const y = point.y * SCALE;
    const cardHeight = this.card.offsetHeight;
    const limit = this.plan.height * SCALE - cardHeight - 8;
    const below = y + 14;
    const above = y - cardHeight - 34;
    this.card.style.setProperty("--card-x", point.x * SCALE + "px");
    this.card.style.top = Math.max(8, Math.min(limit, below <= limit ? below : above)) + "px";
  }
}

customElements.define("habitat-scene", HabitatScene);

export function habitat(creatures: readonly Creature[], opts: { label: string; meetings?: readonly Meeting[] }) {
  const scene = new HabitatScene();
  scene.setAttribute("role", "group");
  scene.setAttribute("aria-label", opts.label);
  scene.setResidents(creatures, opts.meetings ?? []);
  return scene;
}

export async function meadowHabitat(manifest: Manifest) {
  const pairs = await Promise.all(pairResidents(manifest.residents).map(async ([a, b]) => {
    if (!b) return null;
    const warm = manifest.warmPairs.some(pair => pair.includes(a.seed) && pair.includes(b.seed));
    const result = await encounter(manifest.day, a, b, warm);
    const scene = layouts.scenes[result.scene];
    return {
      seeds: result.lead === a.seed ? [a.seed, b.seed] : [b.seed, a.seed],
      name: scene.name,
      warm,
      pose: scene[warm ? "acknowledged" : "ordinary"],
    } satisfies Meeting;
  }));
  const creatures = manifest.residents.map(r => ({ ...r, name: worldName(r.seed), status: "Mood: " + r.mood }));
  return habitat(creatures, { label: "Meadow habitat", meetings: pairs.filter(pair => pair !== null) });
}
