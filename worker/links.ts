import { github } from "./auth";
import { Context, fail, now, type Owner } from "./context";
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
async function proofKey(c: Context) {
  if (!c.env.PROOF_SECRET) fail("internal_error");
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(c.env.PROOF_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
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
  const mac = await crypto.subtle.sign(
    "HMAC",
    await proofKey(c),
    new TextEncoder().encode(payload),
  );
  const signature = Array.from(new Uint8Array(mac), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    publicRepoId,
    url,
    expiresAt,
    proof: payload + "." + signature,
  };
}
export async function verify(c: Context, owner: Owner, ids: number[]) {
  if (!ids.length) return;
  const proofs = decodeLinkProof(
    c.req.headers.get("World-Link-Proof") ?? "W10",
  );
  const claims: ProofClaims[] = [];
  const key = await proofKey(c);
  for (const proof of proofs) {
    const [payload, signature, ...extra] = proof.split(".");
    if (extra.length || signature?.length !== 64 || /[^0-9a-f]/.test(signature))
      fail("link_unverified");
    const bytes = Uint8Array.from(signature.match(/../g)!, (pair) =>
      parseInt(pair, 16),
    );
    if (
      !(await crypto.subtle.verify(
        "HMAC",
        key,
        bytes,
        new TextEncoder().encode(payload),
      ))
    )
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
