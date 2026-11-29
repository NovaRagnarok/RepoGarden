import { ContractError, gardenName, worldName } from "../src/world";
import type { ResponseBody } from "../src/world";
import { request, ResponseError } from "./api";
import { action, banner, el, gardenLink, link, note } from "./ui";
import { moderation, wave } from "./social";

type Owner = ResponseBody<"GET /v1/me">;

export function signIn(pair?: string) {
  return link("Sign in with GitHub", "/auth/github/start" + (pair ? "?pair=" + encodeURIComponent(pair) : ""));
}

async function inbox(me: Owner) {
  const section = el("section", el("h2", "Waves"));
  const rows = el("ul");
  rows.className = "inbox";
  const status = note();
  let before: number | null = null;
  const load = async () => {
    const page = await request("GET /v1/me/inbox", "/v1/me/inbox" + (before ? "?before=" + before : ""));
    for (const item of page.data.items) {
      const row = el("li", el("p", worldName(item.fromSeed), " from ", gardenLink(item.fromGardenId),
        " waved to ", worldName(item.toSeed), "."), el("time", item.day));
      if (me.mode === "open") row.append(wave("Wave back", item.toSeed, item.fromGardenId, item.fromSeed));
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

export async function ownerPage(pair?: string) {
  const section = el("section");
  let me: Owner;
  try {
    me = (await request("GET /v1/me", "/v1/me")).data;
  } catch (error) {
    if (!(error instanceof ContractError) || error.code !== "unauthenticated") throw error;
    section.append(el("h1", pair ? "Pair your Workbench" : "Your garden"));
    if (error instanceof ResponseError) section.append(banner(error.mode));
    section.append(signIn(pair));
    return section;
  }
  section.append(el("h1", pair ? "Pair your Workbench" : gardenName(me.gardenId)), banner(me.mode));
  const status = note();
  if (pair) {
    section.append(el("p", "Allow the Workbench that opened this pairing to manage ", gardenLink(me.gardenId), "?"));
    if (me.mode === "open") {
      const approve = action("Approve", async () => {
        await request("POST /v1/pairings/:id/approve", "/v1/pairings/" + encodeURIComponent(pair) + "/approve", { body: {} });
        status.textContent = "Paired. Return to your Workbench.";
        approve.hidden = true;
      }, status);
      section.append(approve);
    }
    section.append(status);
    return section;
  }

  if (me.mode !== "closed") {
    section.append(link("Open your garden", "/g/" + me.gardenId),
      el("p", "New creatures enter the meadow at midnight UTC."));
    try {
      section.append(await inbox(me));
    } catch (error) {
      if (error instanceof ContractError && error.code === "closed") throw error;
      section.append(el("h2", "Waves"), note("Couldn't open your waves. Reload to try again."));
    }
  }
  const revoke = action("Sign out", async () => {
    await request("DELETE /v1/me/credential", "/v1/me/credential");
    location.replace("/owner");
  }, status);
  const remove = action("Withdraw garden", async button => {
    const { data: copy } = await request("GET /v1/me/snapshot", "/v1/me/snapshot");
    if (!button.isConnected || !confirm("Withdraw " + gardenName(me.gardenId) + "? This deletes the shared garden, its waves and its sign-ins.")) return;
    await request("DELETE /v1/me/garden", "/v1/me/garden", { headers: { "If-Match": '"' + copy.revision + '"' } });
    location.replace("/owner");
  }, status);
  section.append(el("section", el("h2", "Garden access"), revoke, remove, status));
  return section;
}
