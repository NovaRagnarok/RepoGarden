import { ContractError, gardenName, PUBLIC_GARDEN_CAP, worldName } from "../src/world";
import type { ResponseBody } from "../src/world";
import { isClosedError, request, ResponseError } from "./api";
import { actor, field } from "./habitat";
import { action, banner, el, gardenLink, link, note } from "./ui";
import { moderation, wave } from "./social";

const consent =
  "Choose repositories on GitHub to fill your garden. The public garden has " +
  PUBLIC_GARDEN_CAP + " slots. Public creatures join the meadow right away. " +
  "Visitors see generated names for private repositories.";

type Owner = ResponseBody<"GET /v1/me">;
const stateLabels = {
  public: "In your public garden",
  waiting: "Waiting for a slot",
  hidden: "Hidden",
};

function publicGardenSummary(inventory: Owner["inventory"]) {
  if (!inventory.length)
    return "No creatures yet. Choose repositories on GitHub.";
  const count = inventory.filter(
    (creature) => creature.state === "public",
  ).length;
  if (!count) return "No creatures are public right now.";
  if (count === 1)
    return "One creature is in your public garden.";
  return (
    (count === 2 ? "Two" : String(count)) +
    " creatures are in your public garden."
  );
}

export function signIn() {
  const form = el("form", el("button", "Continue with GitHub"));
  form.method = "post";
  form.action = "/auth/github/start";
  return el("div", el("p", consent), form);
}

async function inbox(me: Owner) {
  const section = el("section", el("h2", "Waves"));
  const rows = el("ul");
  rows.className = "inbox";
  const status = note();
  let before: number | null = null;
  const load = async () => {
    const page = await request(
      "GET /v1/me/inbox",
      "/v1/me/inbox" + (before ? "?before=" + before : ""),
    );
    for (const item of page.data.items) {
      const row = el(
        "li",
        el(
          "p",
          worldName(item.fromSeed),
          " from ",
          gardenLink(item.fromGardenId),
          " waved to ",
          worldName(item.toSeed),
          ".",
        ),
        el("time", item.day),
      );
      if (me.mode === "open")
        row.append(
          wave("Wave back", item.toSeed, item.fromGardenId, item.fromSeed),
        );
      row.append(moderation(item.fromGardenId, () => window.location.reload()));
      rows.append(row);
    }
    before = page.data.nextBefore;
    more.hidden = before === null;
    if (!rows.children.length) status.textContent = "No waves yet.";
  };
  const more = action("Older waves", load, status);
  await load();
  section.append(rows, more, status);
  return section;
}

export async function ownerPage() {
  const section = el("section");
  let me: Owner;
  try {
    me = (await request("GET /v1/me", "/v1/me")).data;
  } catch (error) {
    if (!(error instanceof ContractError) || error.code !== "unauthenticated")
      throw error;
    section.append(el("h1", "Your garden"));
    if (error instanceof ResponseError) section.append(banner(error.mode));
    section.append(signIn());
    return section;
  }
  section.append(el("h1", gardenName(me.gardenId)), banner(me.mode));
  const status = note();
  const query = new URLSearchParams(location.search);
  if (query.has("account"))
    section.append(
      note(
        "Choose your own GitHub account. Organization repositories come later.",
      ),
    );
  if (me.retrying)
    section.append(
      note(
        "Couldn't finish reading your repositories. Your garden will retry.",
      ),
    );
  if (!me.connected && me.mode === "open") section.append(signIn());
  if (me.connected) {
    const repoNames = me.inventory.length
      ? await request("GET /v1/me/repository-names", "/v1/me/repository-names")
          .then(({ data }) => data)
          .catch(() => ({ available: false, names: [] }))
      : { available: true, names: [] };
    const names = new Map(repoNames.names.map(({ seed, name }) => [seed, name]));
    const roster = me.inventory.map((r) => ({ ...r, name: names.get(r.seed) ?? worldName(r.seed) }));
    if (roster.length) {
      const stage = field();
      stage.classList.add("owner-field");
      const residents = el("ul");
      residents.setAttribute("aria-label", "Your creatures");
      for (const [i, creature] of roster.entries()) {
        const sprite = actor(creature.seed, [48, 32, i % 2 ? "left" : "right"]);
        sprite.setAttribute("aria-hidden", "true");
        residents.append(el(
          "li",
          sprite,
          el("strong", creature.name),
          el("span", stateLabels[creature.state]),
        ));
      }
      stage.append(residents);
      section.append(stage);
      if (!repoNames.available) section.append(note("Couldn't load repository names from GitHub."));
    }
    section.append(el("p", publicGardenSummary(me.inventory)));
    if (me.settingsUrl)
      section.append(link("Change repositories on GitHub", me.settingsUrl));
    for (const r of roster) {
      const row = el("p", r.name, " ");
      row.className = "owner-creature-control";
      if (r.state !== "hidden" || me.mode === "open")
        row.append(
          action(
            r.state === "hidden" ? "Unhide" : "Hide",
            async () => {
              await request(
                "PUT /v1/me/creatures/:s",
                "/v1/me/creatures/" + r.seed,
                { body: { hidden: r.state !== "hidden" } },
              );
              location.replace("/owner");
            },
            status,
          ),
        );
      section.append(row);
    }
    section.append(
      action(
        "Disconnect GitHub",
        async () => {
          if (!confirm("Remove all creatures from your public garden?")) return;
          await request("DELETE /v1/me/installation", "/v1/me/installation");
          location.replace("/owner");
        },
        status,
      ),
    );
  }
  if (me.mode !== "closed") {
    section.append(link("View public garden", "/g/" + me.gardenId));
    try {
      section.append(await inbox(me));
    } catch (error) {
      if (isClosedError(error)) throw error;
      section.append(
        el("h2", "Waves"),
        note("Couldn't open your waves. Reload to try again."),
      );
    }
  }
  const revoke = action(
    "Sign out",
    async () => {
      await request("DELETE /v1/me/session", "/v1/me/session");
      location.replace("/owner");
    },
    status,
  );
  const remove = action(
    "Withdraw garden",
    async (button) => {
      if (
        !button.isConnected ||
        !confirm(
          "Withdraw " +
            gardenName(me.gardenId) +
            "? This deletes the shared garden, its waves and its sign-ins.",
        )
      )
        return;
      await request("DELETE /v1/me/garden", "/v1/me/garden");
      location.replace("/owner");
    },
    status,
  );
  section.append(
    el("section", el("h2", "Garden access"), revoke, remove, status),
  );
  return section;
}
