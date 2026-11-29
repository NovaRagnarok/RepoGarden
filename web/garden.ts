import { ContractError, gardenName, worldName } from "../src/world";
import type { ResponseBody } from "../src/world";
import { isClosedError, request, type Mode } from "./api";
import { actor, field } from "./habitat";
import { signIn } from "./owner";
import { moderation, pickCreature, wave } from "./social";
import { action, banner, el, link, note } from "./ui";

type Garden = ResponseBody<"GET /v1/gardens/:G">;

function visitorControls(garden: Garden, mode: Mode, stages: Map<string, HTMLElement>) {
  const controls = el("section");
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
    const { data } = await request("GET /v1/me/snapshot", "/v1/me/snapshot");
    const safety = moderation(garden.gardenId, () => location.reload());
    if (!data.snapshot.creatures.length || !garden.creatures.length) {
      controls.replaceChildren(el("p", "Both gardens need a creature for a visit."), safety);
      return;
    }
    const from = pickCreature("Your creature", data.snapshot.creatures);
    const to = pickCreature("Visit", garden.creatures);
    const visit = el("div");
    const arrive = action("Bring creature here", async () => {
      const host = to.select.value;
      const guest = from.select.value;
      for (const [seed, stage] of stages) {
        for (const sprite of Array.from(stage.querySelectorAll("world-portrait"))) sprite.remove();
        stage.append(actor(seed, [seed === host ? 62 : 48, 32, "left"]));
      }
      stages.get(host)!.append(actor(guest, [29, 32, "right"], true));
      visit.replaceChildren(note(worldName(guest) + " is here with " + worldName(host) + "."));
      if (mode !== "read_only" && owner.mode === "open") visit.append(wave("Wave", guest, garden.gardenId, host));
    }, status);
    controls.replaceChildren(el("h2", "Bring a creature"), from.label, to.label, arrive, visit, status, safety);
  }, status);
  controls.append(enter, status);
  return controls;
}

export async function gardenPage(id: string) {
  const { data, mode } = await request("GET /v1/gardens/:G", "/v1/gardens/" + id);
  if (data.gardenId !== id) throw new ContractError("not_found");
  if (mode === "closed") throw new ContractError("closed");
  const root = el("section", el("h1", gardenName(id)), banner(mode));
  const collection = el("div");
  collection.className = "collection";
  const stages = new Map<string, HTMLElement>();
  for (const creature of data.creatures) {
    const stage = field();
    stage.append(actor(creature.seed, [48, 32, "right"]));
    stages.set(creature.seed, stage);
    const caption = el("figcaption", el("h2", worldName(creature.seed)), el("p", "Mood: " + creature.mood));
    if (creature.linked) caption.append(link("View on GitHub", "/v1/gardens/" + id + "/links/" + creature.seed));
    collection.append(el("figure", stage, caption));
  }
  if (!stages.size) root.append(field(), el("p", "There are no creatures in this garden yet."));
  root.append(collection, visitorControls(data, mode, stages));
  return root;
}
