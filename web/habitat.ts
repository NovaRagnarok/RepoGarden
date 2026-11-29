import { encounter, pairResidents, worldName } from "../src/world";
import type { Manifest } from "../src/world";
import layouts from "../tests/world/fixtures/scenes.json" with { type: "json" };
import { creaturePortrait, habitatProp, landscape, paintLandscape } from "./art";
import { habitatLayout, habitatPosition, type Facing, type HabitatGroup, type Point } from "./habitat-motion";
import { contentColumn, el, gardenLink, link } from "./ui";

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
    const { canvas, paint } = creaturePortrait(creature.seed);
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", creature.name);
    this.dataset.seed = creature.seed;
    this.append(canvas);
    this.paintFrame = paint;
    this.previous = false;
    return canvas;
  }

  showFrame(second: boolean) {
    if (second === this.previous) return;
    this.previous = second;
    this.paintFrame?.(second);
  }
}
customElements.define("world-portrait", WorldPortrait);

function place(node: HTMLElement, point: Point, scale: number) {
  const transform = `translate(${point.x * scale}px, ${point.y * scale}px)`;
  if (node.style.transform !== transform) node.style.transform = transform;
}

class HabitatScene extends HTMLElement {
  private ground = landscape();
  private stage = el("div", this.ground);
  private card = el("div");
  private roster = el("details");
  private zoom = matchMedia("(min-width: 800px)");
  private viewportChanged = () => this.layout();
  private motion = matchMedia("(prefers-reduced-motion: reduce)");
  private resize = new ResizeObserver(() => this.layout());
  private frame = 0;
  private idleStart = 0;
  private width = 0;
  private scale = 0;
  private inset = 0;
  private plan = habitatLayout([], 164);
  private groups: HabitatGroup[] = [];
  private actors = new Map<string, { button: HTMLButtonElement; rosterButton: HTMLButtonElement; sprite: WorldPortrait; creature: Creature }>();
  private props: { stamp: HTMLCanvasElement; anchor: string; x: number; y: number; wave: boolean }[] = [];
  private meetings = new Map<string, Meeting>();
  private selected?: string;
  private returnFocus?: HTMLButtonElement;

  setContent(heading: HTMLHeadingElement, beforeRoster?: Node, afterRoster?: Node) {
    heading.className = "title-plate plate";
    this.append(this.stage, contentColumn(
      heading, ...(beforeRoster ? [beforeRoster] : []), this.roster, ...(afterRoster ? [afterRoster] : []),
    ));
  }

  connectedCallback() {
    this.stage.className = "habitat-stage";
    this.card.className = "habitat-card";
    this.card.id = "creature-details";
    this.card.hidden = true;
    this.roster.className = "habitat-roster roster";
    this.stage.onclick = event => { if (event.target === this.ground) this.dismiss(); };
    this.onkeydown = event => {
      if (event.key !== "Escape" || !this.selected) return;
      const trigger = this.returnFocus ?? this.actors.get(this.selected)?.button;
      trigger?.focus({ preventScroll: !this.returnFocus });
      this.dismiss();
      event.stopPropagation();
    };
    this.resize.observe(this.stage);
    window.addEventListener("resize", this.viewportChanged);
    this.motion.addEventListener("change", this.resume);
    document.addEventListener("visibilitychange", this.resume);
    this.layout();
    this.resume();
  }

  disconnectedCallback() {
    this.resize.disconnect();
    window.removeEventListener("resize", this.viewportChanged);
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
      const { seed, name, state, status } = creature;
      if (!this.meetings.has(seed)) this.groups.push({ seeds: [seed], edge: state === "hidden" || state === "waiting" ? true : undefined });
      const sprite = new WorldPortrait();
      const spriteCanvas = sprite.setCreature(creature);
      const button = el("button", sprite);
      button.type = "button";
      button.className = "habitat-actor";
      button.dataset.state = state ?? "";
      button.setAttribute("aria-label", name);
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", "creature-details");
      button.onfocus = button.onclick = () => this.select(seed);
      this.stage.append(button);

      const caption = el("span", el("strong", name));
      if (state && state !== "visiting" && status) caption.append(el("span", status));
      const stillPortrait = el("canvas");
      stillPortrait.width = spriteCanvas.width;
      stillPortrait.height = spriteCanvas.height;
      stillPortrait.getContext("2d")!.drawImage(spriteCanvas, 0, 0);
      const portrait = el("span", stillPortrait);
      portrait.className = "portrait";
      portrait.setAttribute("aria-hidden", "true");
      const rosterButton = el("button", portrait, caption);
      rosterButton.type = "button";
      rosterButton.setAttribute("aria-expanded", "false");
      rosterButton.setAttribute("aria-controls", "creature-details");
      rosterButton.onclick = () => {
        button.focus();
        this.select(seed);
        this.returnFocus = rosterButton;
        this.card.scrollIntoView({ block: "nearest" });
      };
      this.actors.set(seed, { button, rosterButton, sprite, creature });
      list.append(el("li", rosterButton));
    }
    if (!this.roster.firstChild) this.roster.open = true;
    this.roster.replaceChildren(el("summary", "Creatures ", el("span", `(${creatures.length})`)), list);
    this.roster.hidden = !creatures.length;
    this.layout(true);
  }

  private layout(force = false) {
    const scale = this.zoom.matches ? 3 : 2;
    const width = Math.ceil(this.stage.clientWidth / scale);
    if (!width) return;
    const planChanged = force || width !== this.width;
    if (planChanged) this.plan = habitatLayout(this.groups, width);
    const inset = Math.max(0, Math.round(innerHeight * 0.65 / scale) - this.plan.height);
    if (!planChanged && scale === this.scale && inset === this.inset) return;
    this.width = width;
    this.scale = scale;
    this.inset = inset;
    paintLandscape(this.ground, width, this.plan.height, inset);
    this.ground.style.width = `${width * scale}px`;
    this.stage.style.setProperty("--zoom", `${scale}px`);
    this.stage.style.setProperty("--scene-inset", `${inset * scale}px`);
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
      place(actor.button, point, this.scale);
      const depth = String(point.y);
      if (actor.button.style.zIndex !== depth) actor.button.style.zIndex = depth;
      if (actor.sprite.dataset.facing !== point.facing) actor.sprite.dataset.facing = point.facing;
      actor.sprite.showFrame(second);
    }
    for (const { stamp, anchor, x, y, wave } of this.props) {
      const spot = wave ? habitatPosition(this.plan.routes.get(anchor)!, time, still) : this.plan.meetingSpots.get(anchor)!;
      stamp.hidden = wave && !still && !("meeting" in spot && spot.meeting);
      if (!stamp.hidden) place(stamp, { x: spot.x + x, y: spot.y + y }, this.scale);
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
    if (this.selected) {
      const { button, rosterButton } = this.actors.get(this.selected)!;
      button.setAttribute("aria-expanded", "false");
      rosterButton.setAttribute("aria-expanded", "false");
    }
    this.selected = undefined;
    this.returnFocus = undefined;
    this.card.hidden = true;
  }

  private select(seed: string) {
    if (this.selected === seed) return;
    this.dismiss();
    this.selected = seed;
    const { button, rosterButton, creature } = this.actors.get(seed)!;
    button.setAttribute("aria-expanded", "true");
    rosterButton.setAttribute("aria-expanded", "true");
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
    if (creature.control) this.card.append(creature.control);
    button.after(this.card);
    this.card.hidden = false;
    this.anchorCard(seed);
  }

  private anchorCard(seed: string) {
    const point = habitatPosition(this.plan.routes.get(seed)!, Date.now(), this.motion.matches);
    const y = (point.y + this.inset) * this.scale;
    const cardHeight = this.card.offsetHeight;
    const limit = this.stage.clientHeight - cardHeight - 8;
    const below = y + 14;
    const above = y - cardHeight - 42;
    this.card.style.setProperty("--card-x", point.x * this.scale + "px");
    this.card.style.top = Math.max(8, Math.min(limit, above >= 8 ? above : below)) + "px";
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
