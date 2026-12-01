import { ContractError, utcDay, worldName } from "../src/world";
import type { ResponseBody } from "../src/world";
import { isClosedError, request, type Mode } from "./api";
import { habitat } from "./habitat";
import { growthViewer } from "./growth-viewer";
import { signIn } from "./owner";
import { moderation, pickCreature, wave } from "./social";
import { action, banner, el, gardenTitle, link, note } from "./ui";
import { activeShare, weatherFor } from "./weather";

type Garden = ResponseBody<"GET /v1/gardens/:G">;

type Guest = Pick<ResponseBody<"GET /v1/me">["inventory"][number], "seed" | "stage">;

function gardenCreature({ seed, stage }: Guest, name = worldName(seed)) {
  return { seed, stage, name, detail: () => growthViewer(seed, name, stage) };
}

function visitorControls(garden: Garden, mode: Mode, bring: (guest: Guest, host: string, gardenId: string) => void) {
  const controls = el("div");
  const status = note();
  // Anonymous browsing never probes the private session. The visitor opens
  // their own roster explicitly, including when arriving by a direct link.
  const enter = action("Visit with a creature", async () => {
    let owner: ResponseBody<"GET /v1/me">;
    try {
      owner = (await request("GET /v1/me", "/v1/me")).data;
    } catch (error) {
      if (isClosedError(error) || !(error instanceof ContractError) || error.code !== "unauthenticated") throw error;
      controls.replaceChildren(el("p", "Sign in to bring one of your creatures."), signIn());
      return;
    }
    if (owner.mode === "closed") throw new ContractError("closed");
    if (owner.gardenId === garden.gardenId) {
      controls.replaceChildren(el("p", "This is your garden."), link("Open your waves", "/owner"));
      return;
    }
    const roster = owner.inventory.filter(r=>r.state==="public");
    const safety = moderation(garden.gardenId, () => location.reload());
    if (!roster.length || !garden.creatures.length) {
      controls.replaceChildren(el("p", "Each garden needs a public creature for a visit."), safety);
      return;
    }
    const from = pickCreature("Your creature", roster);
    const to = pickCreature("Creature to visit", garden.creatures);
    const visit = el("div");
    const arrive = action("Bring creature here", async () => {
      const host = to.select.value;
      const guest = from.select.value;
      const resident = roster.find(({ seed }) => seed === guest);
      if (!resident) return;
      bring(resident, host, owner.gardenId);
      visit.replaceChildren(note(worldName(guest) + " is here with " + worldName(host) + "."));
      if (mode !== "read_only" && owner.mode === "open") visit.append(wave("Wave", guest, garden.gardenId, host));
    }, status);
    controls.replaceChildren(el("h2", "Bring a creature"), from.label, to.label, arrive, visit, status, safety);
  }, status);
  const hint = el("p", "Visit with a creature from your public garden.");
  hint.id = "visit-hint";
  enter.setAttribute("aria-describedby", hint.id);
  const invitation = el("div", enter, hint);
  invitation.className = "visit-invitation";
  controls.append(invitation, status);
  return controls;
}

export async function gardenPage(id: string) {
  const { data, mode } = await request("GET /v1/gardens/:G", "/v1/gardens/" + id);
  if (data.gardenId !== id) throw new ContractError("not_found");
  if (mode === "closed") throw new ContractError("closed");
  const creatures = data.creatures.map(creature => ({
    ...gardenCreature(creature, creature.name ?? undefined),
    mood: creature.mood,
    github: creature.name ? "/v1/gardens/" + id + "/links/" + creature.seed : undefined,
  }));
  const scene = habitat(creatures, {
    label: "Garden habitat", weather: weatherFor(activeShare(creatures), utcDay(new Date())),
  });
  const controls = visitorControls(data, mode, (guest, host, gardenId) => {
    scene.setResidents(
      [...creatures, { ...gardenCreature(guest), gardenId, state: "visiting", status: "Visiting" }],
      [{ seeds: [guest.seed, host] }],
    );
  });
  const panel = el("section");
  panel.className = "visitor-panel plate";
  if (!creatures.length) panel.append(el("p", "There are no creatures in this garden yet."));
  panel.append(controls);
  const beforeRoster = document.createDocumentFragment();
  beforeRoster.append(banner(mode), panel);
  scene.setContent(null, beforeRoster, { scenePlate: el("h1", gardenTitle(id)) });
  return scene;
}
