import { github } from "./auth";
import { Context, base64, fail, now, type Owner } from "./context";
import { decodeLinkProof, type ProofClaims } from "../src/world/http";
export async function destination(id: number, ownerId: number) {
  const repo = await github("https://api.github.com/repositories/" + id);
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
  return repo.html_url === url ? url : null;
}
async function sign(c: Context, payload: string) {
  if (!c.env.PROOF_SECRET) fail("internal_error");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(c.env.PROOF_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
  );
}
export async function check(c: Context, owner: Owner, publicRepoId: number) {
  await c.limit(owner.id, "link", 3600, 50);
  const url =
      (await destination(publicRepoId, owner.github_id)) ??
      fail("link_unverified"),
    expiresAt = now() + 300;
  const payload = btoa(
    JSON.stringify({
      gardenId: owner.id,
      publicRepoId,
      url,
      expiresAt,
    } satisfies ProofClaims),
  );
  return {
    publicRepoId,
    url,
    expiresAt,
    proof: payload + "." + (await sign(c, payload)),
  };
}
export async function verify(c: Context, owner: Owner, ids: number[]) {
  if (!ids.length) return;
  const proofs = decodeLinkProof(
    c.req.headers.get("World-Link-Proof") ?? "W10",
  );
  const claims: ProofClaims[] = [];
  for (const proof of proofs) {
    const [payload, signature, ...extra] = proof.split(".");
    if (extra.length || signature !== (await sign(c, payload)))
      fail("link_unverified");
    const claim = JSON.parse(atob(payload)) as ProofClaims;
    if (claim.gardenId === owner.id && claim.expiresAt > now())
      claims.push(claim);
  }
  for (const id of ids) {
    const claim = claims.find((p) => p.publicRepoId === id);
    if (!claim || claim.url !== (await destination(id, owner.github_id)))
      fail("link_unverified");
  }
}
