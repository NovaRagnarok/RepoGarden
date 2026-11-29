import { github } from "./github";
export async function destination(id: number, ownerId: number) {
  const repo = await github("https://api.github.com/repositories/" + id)
    .then((r) => r.json<Record<string, unknown>>())
    .catch(() => null);
  const owner = repo?.owner as { type?: string; id?: number } | undefined;
  if (
    repo?.id !== id ||
    repo.private !== false ||
    repo.visibility !== "public" ||
    owner?.type !== "User" ||
    owner.id !== ownerId ||
    typeof repo.full_name !== "string" ||
    !/^[-\w]+\/[\w.-]+$/.test(repo.full_name) ||
    repo.full_name.split("/")[1].match(/^\.{1,2}$/)
  )
    return null;
  const url = "https://github.com/" + repo.full_name;
  return repo.html_url === url
    ? { name: repo.full_name.split("/")[1], url }
    : null;
}
