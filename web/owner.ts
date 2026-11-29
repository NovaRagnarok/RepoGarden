import { ContractError, gardenName, worldName } from "../src/world";
import type { ResponseBody } from "../src/world";
import { signInMessage } from "../src/world/http";
import { isClosedError, request, ResponseError } from "./api";
import { habitat } from "./habitat";
import { action, banner, el, gardenLink, link, note, pagePlate } from "./ui";
import { moderation, wave } from "./social";
import { gardenShare } from "./share";

const consent =
  "Anyone with a personal GitHub account can start a garden. You choose which repositories join. " +
  "Visitors see generated names for private repositories.";

const gardenIntro = [
  "Each repository you pick becomes a creature in your garden. Visitors see up to 50 of them, in your garden and in the shared meadow.",
  "RepoGarden reads repository metadata only: names, visibility and when you last pushed. It never sees your code.",
  "You choose the repositories on GitHub, and you can change that choice there at any time.",
  "Public repositories show their name and a link. Private ones show only a generated name.",
  "You can hide a creature, disconnect GitHub or withdraw your garden at any time.",
];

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

export function signIn(showConsent = true) {
  const button = el("button", "Continue with GitHub");
  button.className = "button primary";
  const form = el("form", button);
  form.method = "post";
  form.action = "/auth/github/start";
  return el("div", ...(showConsent ? [el("p", consent)] : []), form);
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
      const controls = el("div");
      controls.className = "wave-actions";
      if (me.mode === "open")
        controls.append(wave("Wave back", item.toSeed, item.fromGardenId, item.fromSeed));
      controls.append(moderation(item.fromGardenId, () => window.location.reload()));
      row.append(controls);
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
  const query = new URLSearchParams(location.search);
  const reason = query.get("signin");
  const message = signInMessage(reason);
  let me: Owner;
  try {
    me = (await request("GET /v1/me", "/v1/me")).data;
  } catch (error) {
    if (!(error instanceof ContractError) || error.code !== "unauthenticated")
      throw error;
    const mode = error instanceof ResponseError ? error.mode : "open";
    if (mode === "closed") {
      return pagePlate(el("h1", "Your garden"), banner(mode), ...(message ? [note(message)] : []), signIn(false));
    }
    const plate = el("section",
      el("h1", "Start your garden"),
      ...gardenIntro.map(line => el("p", line)),
      banner(mode),
      ...(message ? [note(message)] : []),
      ...(reason === "full" ? [link("Browse the meadow", "/")] : []),
      signIn(false),
    );
    plate.className = "sign-in-plate";
    const scene = habitat([], { label: "Garden clearing" });
    scene.setContent(null, undefined, { scenePlate: plate });
    return scene;
  }
  const heading = el("h1", gardenName(me.gardenId));
  const notices = document.createDocumentFragment();
  notices.append(banner(me.mode));
  const status = note();
  if (message) notices.append(note(message));
  if (query.has("account"))
    notices.append(
      note(
        "Choose your own GitHub account. Organization repositories come later.",
      ),
    );
  if (me.retrying)
    notices.append(
      note(
        "Couldn't finish reading your repositories. Your garden will retry.",
      ),
    );
  const actions = el("div");
  actions.className = "owner-actions";
  const sections = el("div");
  sections.className = "owner-sections";
  let scene: ReturnType<typeof habitat> | undefined;
  if (me.connected) {
    const repoNames = me.inventory.length
      ? await request("GET /v1/me/repository-names", "/v1/me/repository-names")
          .then(({ data }) => data)
          .catch(() => ({ available: false, names: [] }))
      : { available: true, names: [] };
    const names = new Map(repoNames.names.map(({ seed, name }) => [seed, name]));
    const roster = me.inventory.map((r) => ({ ...r, name: names.get(r.seed) ?? worldName(r.seed) }));
    const creatures = roster.map(r => {
      const feedback = note();
      const button = r.state !== "hidden" || me.mode === "open"
        ? action(r.state === "hidden" ? "Unhide" : "Hide", async () => {
          await request(
            "PUT /v1/me/creatures/:s",
            "/v1/me/creatures/" + r.seed,
            { body: { hidden: r.state !== "hidden" } },
          );
          location.replace("/owner");
        }, feedback)
        : undefined;
      return { ...r, status: stateLabels[r.state], control: button && el("div", button, feedback) };
    });
    scene = habitat(creatures, { label: "Your garden habitat" });
    if (!repoNames.available) notices.append(note("Couldn't load repository names from GitHub."));
  }
  if (me.connected && me.settingsUrl) {
    const settings = link("Change repositories on GitHub", me.settingsUrl);
    settings.className = "button primary";
    actions.append(settings);
  }
  if (me.mode !== "closed") actions.append(link("View public garden", "/g/" + me.gardenId));
  if (me.connected) {
    const disconnect = action(
      "Disconnect GitHub",
      async () => {
        if (!confirm("Remove all creatures from your public garden?")) return;
        await request("DELETE /v1/me/installation", "/v1/me/installation");
        location.replace("/owner");
      },
      status,
    );
    disconnect.className = "quiet";
    actions.append(disconnect);
  }
  if (me.mode !== "closed") {
    try {
      sections.append(await inbox(me));
    } catch (error) {
      if (isClosedError(error)) throw error;
      sections.append(el("section", el("h2", "Waves"), note("Couldn't open your waves. Reload to try again.")));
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
  const access = el("section", el("h2", "Garden access"), revoke, remove, status);
  access.className = "garden-access";
  sections.append(access, gardenShare(me));

  if (!scene) {
    return pagePlate(heading, notices, ...(me.mode === "open" ? [signIn()] : []), actions, sections);
  }

  const summary = el("p", publicGardenSummary(me.inventory));
  summary.className = "garden-status";
  const summaryRow = el("div", summary, actions);
  summaryRow.className = "owner-summary";
  const panel = el("section", notices, summaryRow, sections);
  panel.className = "owner-panel plate";
  scene.setContent(heading, panel);
  return scene;
}
