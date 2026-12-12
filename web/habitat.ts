import { encounter, pairResidents, worldName } from "../src/world";
import type { ResponseBody, Stage } from "../src/world/http";
import layouts from "../tests/world/fixtures/scenes.json" with { type: "json" };
import { habitatProp, landscape, paintLandscape, Precipitation } from "./art";
import { creaturePortrait, type CreaturePose } from "./creature-art";
import { habitatCreatureSize, habitatCreatureTop, habitatLayout, habitatPosition, type Facing, type HabitatGroup, type Point } from "./habitat-motion";
import { contentColumn, el, gardenLink, gardenTitle, link } from "./ui";
import { activeShare, weatherFor, type Weather } from "./weather";

type Manifest = ResponseBody<"GET /v1/meadow">;

type Creature = {
  seed: string;
  name: string;
  stage: Stage | null;
  detail?: () => HTMLElement;
  state?: "public" | "hidden" | "waiting" | "visiting";
  status?: string;
  mood?: Manifest["residents"][number]["mood"];
  gardenId?: string;
  github?: string;
  control?: HTMLElement;
};

const moodDetails = {
  active: "Active: pushed in the last 7 days",
  resting: "Resting: no push in the last 7 days",
  unknown: null,
};

type Meeting = {
  seeds: [string, string];
  name?: string;
  warm?: boolean;
  pose?: typeof layouts.scenes[number]["ordinary"];
};

class WorldPortrait extends HTMLElement {
  private paintFrame?: (pose: CreaturePose) => void;
  private previous: CreaturePose = "rest";
  private motion = 0;

  setCreature(creature: Creature) {
    const { canvas, paint, family, motion } = creaturePortrait(creature.seed, creature.stage);
    this.dataset.family = family;
    this.motion = motion;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", creature.name);
    this.dataset.seed = creature.seed;
    this.append(canvas);
    this.paintFrame = paint;
  }

  showFrame(time: number, still: boolean, walking: boolean) {
    const period = walking ? 320 : 1800 + this.motion % 601;
    const hop = !still && (time + this.motion % 6000) % period < (walking ? 160 : 140);
    const pose: CreaturePose = hop ? "hop" : "rest";
    if (pose === this.previous) return;
    this.previous = pose;
    this.paintFrame?.(pose);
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
  private precipitation?: Precipitation;
  private card = el("div");
  private roster = el("details");
  private zoom = matchMedia("(min-width: 800px)");
  private viewportChanged = () => this.layout();
  private motion = matchMedia("(prefers-reduced-motion: reduce)");
  private resize = new ResizeObserver(() => this.layout());
  private frame = 0;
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
  private cardHeight = 0;
  private plateBottom = 0;
  private scenePlate?: HTMLElement;
  private onConnect?: () => void;

  constructor(private readonly weather?: Weather) {
    super();
    if (weather?.snow || weather?.sky === "drizzle")
      this.precipitation = new Precipitation(weather.snow);
  }

  setContent(heading: HTMLHeadingElement | null, beforeRoster?: Node, options: {
    scenePlate?: HTMLElement;
    afterRoster?: Node;
    onConnect?: () => void;
  } = {}) {
    const { scenePlate, afterRoster } = options;
    this.onConnect = options.onConnect;
    if (heading) heading.className = "title-plate plate";
    if (scenePlate) {
      scenePlate.classList.add("scene-plate", "plate");
      this.scenePlate = scenePlate;
      this.append(scenePlate);
    }
    this.append(this.stage, contentColumn(
      ...(heading ? [heading] : []), ...(beforeRoster ? [beforeRoster] : []),
      this.roster, ...(afterRoster ? [afterRoster] : []),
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
    if (this.scenePlate) this.resize.observe(this.scenePlate);
    window.addEventListener("resize", this.viewportChanged);
    this.motion.addEventListener("change", this.resume);
    document.addEventListener("visibilitychange", this.resume);
    this.layout();
    this.resume();
    this.onConnect?.();
    this.onConnect = undefined;
  }

  disconnectedCallback() {
    this.resize.disconnect();
    window.removeEventListener("resize", this.viewportChanged);
    this.motion.removeEventListener("change", this.resume);
    document.removeEventListener("visibilitychange", this.resume);
    cancelAnimationFrame(this.frame);
  }

  showEvolution(seed: string) {
    const actor = this.actors.get(seed);
    if (!actor || this.motion.matches) return;
    const effect = el("span");
    effect.className = "evolution-sparks";
    effect.setAttribute("aria-hidden", "true");
    window.setTimeout(() => effect.remove(), 1400);
    actor.sprite.append(effect);
  }

  setResidents(creatures: readonly Creature[], meetings: readonly Meeting[]) {
    this.dismiss();
    this.stage.replaceChildren(this.ground);
    if (this.precipitation) this.stage.append(this.precipitation.canvas);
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
          // Keep the prop in the gap while the larger portraits close in.
          x: wave ? 0 : Math.max(-2, Math.min(2, Math.round((Number(x) - middle) / 8))),
          y: Math.max(-16, Number(y) - 28),
        });
        this.stage.append(stamp);
      }
    }

    const list = el("ul");
    for (const creature of creatures) {
      const { seed, name, state, status } = creature;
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
      this.stage.append(button);

      const caption = el("span", el("strong", name));
      if (state && state !== "visiting" && status) caption.append(el("span", status));
      const portrait = el("span", creaturePortrait(seed, creature.stage).canvas);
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
    const planChanged = force || width !== this.width || scale !== this.scale;
    if (planChanged) this.plan = habitatLayout(this.groups, width, scale);
    // Keep the top plate above the first possible creature position.
    const plate = this.scenePlate;
    const plateBottom = plate ? plate.offsetTop + plate.offsetHeight : 0;
    const clearance = plate && this.actors.size
      ? Math.ceil((plateBottom + habitatCreatureSize) / scale) - habitatCreatureTop
      : 0;
    const sceneHeight = Math.max(innerHeight * 0.65, plate ? plateBottom + 24 : 0);
    const inset = Math.max(0, clearance, Math.round(sceneHeight / scale) - this.plan.height);
    const plateMoved = this.plateBottom !== plateBottom;
    this.plateBottom = plateBottom;
    if (!planChanged && scale === this.scale && inset === this.inset) {
      if (this.selected && plateMoved) this.draw();
      return;
    }
    this.width = width;
    this.scale = scale;
    this.inset = inset;
    paintLandscape(this.ground, width, this.plan.height, inset, this.weather);
    this.precipitation?.resize(width, inset + 46, scale);
    this.ground.style.width = `${width * scale}px`;
    this.stage.style.setProperty("--zoom", `${scale}px`);
    this.stage.style.setProperty("--scene-inset", `${inset * scale}px`);
    this.stage.style.setProperty("--habitat-foreground", String(this.plan.height + 1));
    if (this.selected) this.cardHeight = this.card.scrollHeight + 2;
    this.draw();
  }

  private draw = () => {
    if (!this.width || document.hidden) return;
    const time = Date.now();
    const still = this.motion.matches;
    this.precipitation?.draw(still ? 0 : time);
    for (const [seed, route] of this.plan.routes) {
      const actor = this.actors.get(seed)!;
      const point = habitatPosition(route, time, still);
      place(actor.button, point, this.scale);
      const depth = String(point.y);
      if (actor.button.style.zIndex !== depth) actor.button.style.zIndex = depth;
      if (actor.sprite.dataset.facing !== point.facing) actor.sprite.dataset.facing = point.facing;
      actor.sprite.showFrame(time, still, point.walking);
      if (seed === this.selected) this.anchorCard(point);
    }
    for (const { stamp, anchor, x, y, wave } of this.props) {
      const spot = wave ? habitatPosition(this.plan.routes.get(anchor)!, time, still) : this.plan.meetingSpots.get(anchor)!;
      stamp.hidden = wave && !still && !("meeting" in spot && spot.meeting);
      if (stamp.hidden) continue;
      const rise = wave ? -Math.ceil(habitatCreatureSize / this.scale) - 3 : y;
      place(stamp, { x: spot.x + x, y: spot.y + rise }, this.scale);
    }
  };

  private resume = () => {
    cancelAnimationFrame(this.frame);
    if (document.hidden) return;
    this.draw();
    if (!this.motion.matches) this.frame = requestAnimationFrame(this.tick);
  };

  private tick = () => {
    this.draw();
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
    if (creature.mood) {
      const detail = moodDetails[creature.mood];
      this.card.append(el("p", "Mood: " + creature.mood));
      if (detail) this.card.append(el("p", detail));
    }
    if (creature.gardenId) this.card.append(gardenLink(creature.gardenId, "Visit " + gardenTitle(creature.gardenId)));
    if (creature.github) this.card.append(link("View on GitHub", creature.github));
    const meeting = this.meetings.get(seed);
    if (meeting?.name) {
      const partner = this.actors.get(meeting.seeds.find(id => id !== seed)!)!.creature;
      this.card.append(el("p", meeting.name + " with " + partner.name + "."));
    }
    if (meeting?.warm) this.card.append(el("p", "One of these creatures waved to the other yesterday."));
    if (creature.detail) this.card.append(creature.detail());
    if (creature.control) this.card.append(creature.control);
    button.after(this.card);
    this.card.hidden = false;
    this.cardHeight = this.card.scrollHeight + 2;
    this.anchorCard(habitatPosition(this.plan.routes.get(seed)!, Date.now(), this.motion.matches));
  }

  private anchorCard(point: Point) {
    const y = (point.y + this.inset) * this.scale;
    const above = y - habitatCreatureSize - 8;
    const below = y + 8;
    const roomAbove = above - this.plateBottom - 8;
    const roomBelow = (this.plan.height + this.inset) * this.scale - 24 - below;
    const useAbove = roomAbove >= this.cardHeight || (roomBelow < this.cardHeight && roomAbove > roomBelow);
    const height = Math.max(0, Math.min(this.cardHeight, useAbove ? roomAbove : roomBelow));
    const x = point.x * this.scale + "px";
    const top = (useAbove ? above - height : below) + "px";
    if (this.card.style.getPropertyValue("--card-x") !== x) this.card.style.setProperty("--card-x", x);
    if (this.card.style.maxHeight !== height + "px") this.card.style.maxHeight = height + "px";
    if (this.card.style.top !== top) this.card.style.top = top;
  }
}

customElements.define("habitat-scene", HabitatScene);

export function habitat(creatures: readonly Creature[], opts: { label: string; meetings?: readonly Meeting[]; weather?: Weather }) {
  const scene = new HabitatScene(opts.weather);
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
  const creatures = manifest.residents.map(r => ({ ...r, name: worldName(r.seed) }));
  const share = manifest.activeShare === undefined ? activeShare(manifest.residents) : manifest.activeShare;
  return habitat(creatures, {
    label: "Meadow habitat", meetings: pairs.filter(pair => pair !== null), weather: weatherFor(share, manifest.day),
  });
}
