import { ContractError, gardenName, worldName } from "../src/world";
import type { ResponseBody } from "../src/world";
import { signInMessage } from "../src/world/http";
import { isClosedError, request, ResponseError } from "./api";
import { habitat } from "./habitat";
import { lineage, stageLabels } from "./lineage";
import { action, banner, el, gardenLink, link, note, pagePlate } from "./ui";
import { moderation, wave } from "./social";
import { gardenShare } from "./share";

const consent =
  "Choose which repositories from your personal GitHub account to add. " +
  "Visitors see generated names for private repositories.";

const gardenIntro = [
  "Each repository you choose becomes a creature. Visitors see up to 50 creatures in your garden. They can also appear in the shared meadow.",
  "RepoGarden reads repository details such as names, visibility and last push dates. It never reads your code.",
  "Choose the repositories on GitHub. You can change your selection there later.",
  "Visitors see names and links for public repositories. Private repositories get generated names and no links.",
  "You can hide creatures, disconnect GitHub or withdraw your garden.",
];

type Owner = ResponseBody<"GET /v1/me">;
const introduced = new Set<string>();

function showGrowthIntro(gardenId: string, notices: HTMLElement) {
  if (introduced.has(gardenId)) return;
  introduced.add(gardenId);
  const key = "repogarden:growth-intro:" + gardenId;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch {
    // Seen for this page when persistent browser storage is unavailable.
  }
  notices.prepend(el("p", "Your creatures have a new look. As they grow, their shapes change and they keep their faces and colors."));
}

async function showPromotions(
  scene: ReturnType<typeof habitat>,
  announcements: HTMLElement,
  creatures: readonly (Owner["inventory"][number] & { name: string })[],
) {
  for (const { seed, name, stage, unseenStage } of creatures) {
    if (!scene.isConnected || document.hidden) return;
    if (stage === null || stage !== unseenStage) continue;
    try {
      const { data, mode } = await request(
        "POST /v1/me/creatures/:s/acknowledge-stage",
        "/v1/me/creatures/" + seed + "/acknowledge-stage",
        { body: { stage } },
      );
      if (!scene.isConnected || document.hidden || mode === "closed") return;
      if (data.acknowledged) {
        announcements.append(el("li", name + " reached the " + stageLabels[stage].toLowerCase() + " stage."));
        scene.showEvolution(seed);
      }
    } catch {
      // A later owner read can try again if the stage is still unseen.
    }
  }
}

const stateLabels = {
  public: "In your public garden",
  waiting: "Waiting for a slot",
  hidden: "Hidden",
};

function copyBadge(gardenId: string, seed: string, feedback: HTMLElement) {
  const garden = new URL("/g/" + gardenId, location.origin).href;
  const markdown = `[![${worldName(seed)}](${garden}/${seed}/badge.png)](${garden})`;
  return action("Copy badge", async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      feedback.textContent = "Markdown copied.";
      feedback.scrollIntoView({ block: "nearest" });
    } catch {
      const snippet = el("textarea");
      snippet.readOnly = true;
      snippet.value = markdown;
      feedback.replaceChildren(el("label", "Copy the selected Markdown.", snippet));
      snippet.focus();
      snippet.select();
    }
  }, feedback);
}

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
      return pagePlate(el("h1", "My garden"), banner(mode), ...(message ? [note(message)] : []), signIn(false));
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
        "Choose your personal GitHub account to connect your repositories.",
      ),
    );
  if (me.retrying)
    notices.append(
      note(
        "Couldn't read your repositories from GitHub. RepoGarden will try again.",
      ),
    );
  const actions = el("div");
  actions.className = "owner-actions";
  const sections = el("div");
  sections.className = "owner-sections";
  let scene: ReturnType<typeof habitat> | undefined;
  let roster: (Owner["inventory"][number] & { name: string })[] = [];
  if (me.connected) {
    const repoNames = me.inventory.length
      ? await request("GET /v1/me/repository-names", "/v1/me/repository-names")
          .then(({ data }) => data)
          .catch(() => ({ available: false, names: [] }))
      : { available: true, names: [] };
    const names = new Map(repoNames.names.map(({ seed, name }) => [seed, name]));
    roster = me.inventory.map((r) => ({ ...r, name: names.get(r.seed) ?? worldName(r.seed) }));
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
      const control = button && el("div", button, feedback);
      if (control && me.publicGarden && r.state === "public")
        feedback.before(" ", copyBadge(me.gardenId, r.seed, feedback));
      return { ...r, detail: () => lineage(r.seed, r.stage), status: stateLabels[r.state], control };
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
        if (!confirm("Disconnect GitHub? This removes all creatures from your public garden.")) return;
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
      sections.append(el("section", el("h2", "Waves"), note("Couldn't load your waves. Reload to try again.")));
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
            "? This deletes the garden and its waves and signs you out.",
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
  const growthIntro = el("div");
  growthIntro.className = "growth-intro";
  const announcements = el("ul");
  announcements.className = "growth-announcements";
  announcements.setAttribute("role", "log");
  announcements.setAttribute("aria-label", "Creature growth");
  const panel = el("section", notices, growthIntro, announcements, summaryRow, sections);
  panel.className = "owner-panel plate";
  const garden = scene;
  garden.setContent(heading, panel, {
    onConnect() {
      if (!roster.length || me.mode === "closed") return;
      showGrowthIntro(me.gardenId, growthIntro);
      void showPromotions(garden, announcements, roster);
    },
  });
  return scene;
}
