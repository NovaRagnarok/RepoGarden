import "./styles.css";
import { ContractError, isGardenId } from "../src/world";
import { creaturePortrait } from "./creature-art";
import { explanation, request, ResponseError } from "./api";
import { gardenPage } from "./garden";
import { meadowHabitat } from "./habitat";
import { ownerPage } from "./owner";
import { banner, el, link, note, pagePlate } from "./ui";

async function meadowPage() {
  const bucket = new URLSearchParams(location.search).get("bucket");
  if (bucket !== null && !/^(0|[1-9]\d*)$/.test(bucket)) throw new ContractError("invalid_request");
  const { data, mode } = await request("GET /v1/meadow", "/v1/meadow" + (bucket === null ? "" : "?bucket=" + bucket));
  if (mode === "closed") throw new ContractError("closed");
  const scene = await meadowHabitat(data);
  const details = el("section");
  details.className = "meadow-details plate";
  if (!data.residents.length) {
    details.append(el("h2", "A quiet meadow"), el("p", data.bucketCount
      ? "There are no creatures in this clearing today."
      : "No creatures in the meadow yet."));
  }
  details.append(link("My garden", "/owner"));
  if (data.bucketCount > 1) {
    const nav = el("nav");
    nav.className = "clearings";
    nav.setAttribute("aria-label", "Clearings");
    if (data.bucket > 0) nav.append(link("Previous clearing", "/?bucket=" + (data.bucket - 1)));
    if (data.bucket + 1 < data.bucketCount) nav.append(link("Next clearing", "/?bucket=" + (data.bucket + 1)));
    details.append(nav);
  }
  scene.setContent(el("h1", "The meadow"), banner(mode), {
    scenePlate: el("p", "Each creature represents a GitHub repository. Open a creature to find its garden."),
    afterRoster: details,
  });
  return scene;
}

async function page() {
  const path = location.pathname;
  if (path === "/") return meadowPage();
  if (path === "/owner") return ownerPage();
  const [, kind, id, extra] = path.split("/");
  if (extra === undefined && kind === "g" && isGardenId(id)) return gardenPage(id);
  throw new ContractError("not_found");
}

const main = document.querySelector("main")!;
const mark = el("span", creaturePortrait("ca".padStart(64, "0"), null).canvas);
mark.className = "portrait";
mark.setAttribute("aria-hidden", "true");
document.querySelector(".brand")!.prepend(mark);
const [, meadowNav, ownerNav] = document.querySelectorAll("header nav a");
if (location.pathname === "/") meadowNav.setAttribute("aria-current", "page");
if (location.pathname === "/owner") ownerNav.setAttribute("aria-current", "page");
if (location.pathname === "/") main.dataset.route = "meadow";
let generation = 0;
let expiry: number;
function clear() {
  generation++;
  clearTimeout(expiry);
  main.replaceChildren(pagePlate(note("Opening the garden…")));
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
    const links = el("div", link("Try again", location.href));
    links.className = "status-links";
    if (mode === "closed" || code === "closed") links.append(link("My garden", "/owner"));
    main.replaceChildren(pagePlate(
      el("h1", "Shared garden"),
      ...(mode && mode !== code ? [banner(mode)] : []),
      note(explanation(error)),
      links,
    ));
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
