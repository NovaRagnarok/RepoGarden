import { action, el, note } from "./ui";

export function gardenShare({ gardenId, publicGarden }: {
  gardenId: string;
  publicGarden: boolean;
}) {
  if (!publicGarden) return document.createDocumentFragment();

  const garden = new URL("/g/" + gardenId, location.origin);
  const imageUrl = garden.href + "/banner.png";
  const alt = "My RepoGarden";
  const image = el("img");
  image.alt = alt;
  image.width = 640;
  image.height = 96;
  image.referrerPolicy = "no-referrer";
  image.src = imageUrl;
  const preview = el("a", image);
  preview.href = garden.href;
  preview.className = "share-preview";

  const snippet = el("textarea");
  snippet.readOnly = true;
  snippet.rows = 3;
  snippet.value = `[![${alt}](${imageUrl})](${garden.href})`;
  const label = el("label", "README Markdown", snippet);
  const status = note();
  const copy = action("Copy Markdown", async () => {
    status.textContent = "";
    try {
      await navigator.clipboard.writeText(snippet.value);
      status.textContent = "Markdown copied.";
    } catch {
      snippet.focus();
      snippet.select();
      status.textContent = "Copy the selected Markdown.";
    }
  }, status);

  const section = el("section", el("h2", "Add your garden to a GitHub README"), preview, label, copy, status);
  section.className = "garden-share";
  return section;
}
