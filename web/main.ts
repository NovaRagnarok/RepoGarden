import "./styles.css";
import { ContractError, isGardenId } from "../src/world";
import { explanation, request, ResponseError } from "./api";
import { gardenPage } from "./garden";
import { field, meadowScenes } from "./habitat";
import { ownerPage } from "./owner";
import { banner, el, link, note } from "./ui";

async function meadowPage() {
  const bucket = new URLSearchParams(location.search).get("bucket");
  if (bucket !== null && !/^(0|[1-9]\d*)$/.test(bucket)) throw new ContractError("invalid_request");
  const { data, mode } = await request("GET /v1/meadow", "/v1/meadow" + (bucket === null ? "" : "?bucket=" + bucket));
  if (mode === "closed") throw new ContractError("closed");
  const section = el("section", el("h1", "The meadow"), banner(mode));
  if (data.residents.length) {
    section.append(await meadowScenes(data));
  } else {
    section.append(field(), el("h2", "A quiet meadow"), el("p", data.bucketCount
      ? "There are no creatures in this clearing today."
      : "No creatures in the meadow today. Invited publishers can share a project from the RepoGarden Workbench. New creatures arrive at midnight UTC."));
  }
  if (data.bucketCount > 1) {
    const nav = el("nav");
    nav.setAttribute("aria-label", "Clearings");
    if (data.bucket > 0) nav.append(link("Previous clearing", "/?bucket=" + (data.bucket - 1)));
    if (data.bucket + 1 < data.bucketCount) nav.append(link("Next clearing", "/?bucket=" + (data.bucket + 1)));
    section.append(nav);
  }
  return section;
}

async function page() {
  const path = location.pathname;
  if (path === "/") return meadowPage();
  if (path === "/owner") return ownerPage();
  const [, kind, id, extra] = path.split("/");
  if (extra === undefined && kind === "g" && isGardenId(id)) return gardenPage(id);
  if (extra === undefined && kind === "pair" && id) return ownerPage(decodeURIComponent(id));
  throw new ContractError("not_found");
}

const main = document.querySelector("main")!;
let generation = 0;
let expiry: number;
function clear() {
  generation++;
  clearTimeout(expiry);
  main.replaceChildren(note("Opening the garden…"));
  document.title = "Shared garden · RepoGarden";
}

async function refresh() {
  clear();
  const current = generation;
  expiry = window.setTimeout(() => { void refresh(); }, 60_000);
  try {
    const view = await page();
    if (generation !== current) return;
    main.replaceChildren(view);
    document.title = view.querySelector("h1")?.textContent + " · RepoGarden";
  } catch (error) {
    if (generation !== current) return;
    const mode = error instanceof ResponseError ? error.mode : null;
    const code = error instanceof ContractError ? error.code : null;
    main.replaceChildren(el("h1", "Shared garden"));
    if (mode && mode !== code) main.append(banner(mode));
    main.append(note(explanation(error)), link("Try again", location.href));
    if (mode === "closed" || code === "closed") main.append(link("Owner access", "/owner"));
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) clear();
  else void refresh();
});
window.addEventListener("pagehide", clear);
window.addEventListener("pageshow", event => { if (event.persisted) void refresh(); });
window.addEventListener("world-mode-change", () => { void refresh(); });
void refresh();
