import { ContractError, statusByCode, encodeSnapshot, isMood, isRepoId, isSeed } from "./snapshot";
import type { ErrorBody, Snapshot } from "./snapshot";

// Small exact JSON shapes shared by clients and the service. Transport metadata
// (cookie, ETag, proof and redirect location) stays outside the JSON body.
type Guard<T> = (value: unknown) => value is T;
type Output<G> = G extends Guard<infer T> ? T : never;
function shape<S extends Record<string, Guard<unknown>>>(fields: S): Guard<{ [K in keyof S]: Output<S[K]> }> {
  return (v): v is { [K in keyof S]: Output<S[K]> } => typeof v === "object" && v !== null &&
    !Array.isArray(v) && Object.keys(v).length === Object.keys(fields).length &&
    Object.entries(fields).every(([key, check]) => Object.hasOwn(v, key) && check(Reflect.get(v, key)));
}
function list<T>(check: Guard<T>, max = Infinity): Guard<T[]> {
  return (v): v is T[] => Array.isArray(v) && v.length <= max && v.every(check);
}
const none = (v: unknown): v is undefined => v === undefined;
const token = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const bool = (v: unknown): v is boolean => typeof v === "boolean";
const yes = (v: unknown): v is true => v === true;
const uint = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const WORLD_MODE_HEADER = "World-Mode";
export const isWorldMode = (v: unknown) => v === "open" || v === "read_only" || v === "closed";
export const isGardenId = (v: unknown): v is string => typeof v === "string" && v.length === 32 && !/[^0-9a-f]/.test(v);
const day = (v: unknown): v is string => typeof v === "string" && v.length === 10 &&
  /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const snapshot = (v: unknown): v is Snapshot => {
  try { encodeSnapshot(v); return true; } catch { return false; }
};
const manifest = shape({
  day, version: (v: unknown) => v === 1, bucket: uint, bucketCount: uint,
  residents: list(shape({ gardenId: isGardenId, seed: isSeed, mood: isMood }), 48),
  warmPairs: list((v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && v.every(isSeed))
});
const modeBody = shape({ mode: isWorldMode });
const ownerCopy = shape({ revision: uint, snapshot });
const hidden = shape({ hidden: bool });
const cursor = (v: unknown): v is number | null => v === null || isRepoId(v);
const route = <I, O>(request: Guard<I>, response: Guard<O>) => ({ request, response });
export const routes = {
  "GET /": route(none, token), "GET /g/:G": route(none, token), "GET /owner": route(none, token),
  "GET /pair/:id": route(none, token), "GET /assets/:file": route(none, (v: unknown): v is Uint8Array => v instanceof Uint8Array),
  "GET /auth/github/start": route(none, none), "GET /auth/github/callback": route(none, none),
  "POST /v1/pairings": route(shape({ challenge: (v: unknown): v is string => token(v) && v.length === 43 && !/[^A-Za-z0-9_-]/.test(v) }),
    shape({ id: token, approvalUrl: token, expiresAt: uint })),
  "POST /v1/pairings/:id/approve": route(shape({}), shape({ approved: yes })),
  "POST /v1/pairings/:id/redeem": route(shape({ verifier: (v: unknown): v is string => token(v) &&
    v.length >= 43 && v.length <= 128 && !/[^A-Za-z0-9._~-]/.test(v) }), shape({ credential: token, gardenId: isGardenId, expiresAt: uint })),
  "GET /v1/me": route(none, shape({ gardenId: isGardenId, mode: isWorldMode })),
  "DELETE /v1/me/credential": route(none, none),
  "GET /v1/me/snapshot": route(none, ownerCopy),
  "POST /v1/me/link-check": route(shape({ publicRepoId: isRepoId }), shape({ publicRepoId: isRepoId, url: token, proof: token, expiresAt: uint })),
  "PUT /v1/me/snapshot": route(snapshot, ownerCopy), "DELETE /v1/me/garden": route(none, none),
  "GET /v1/gardens/:G": route(none, shape({ gardenId: isGardenId, creatures: list(shape({ seed: isSeed, mood: isMood, linked: bool }), 10) })),
  "GET /v1/gardens/:G/links/:s": route(none, none), "GET /v1/meadow": route(none, manifest),
  "POST /v1/waves": route(shape({ fromSeed: isSeed, toGardenId: isGardenId, toSeed: isSeed, day }), shape({ waveId: isRepoId, day })),
  "GET /v1/me/inbox": route(none, shape({ items: list(shape({ waveId: isRepoId, day, fromGardenId: isGardenId, fromSeed: isSeed, toSeed: isSeed }), 20), nextBefore: cursor })),
  "PUT /v1/me/blocks/:G": route(none, none), "DELETE /v1/me/blocks/:G": route(none, none),
  "POST /v1/reports": route(shape({ gardenId: isGardenId, reason: (v: unknown) => v === "privacy" || v === "abuse" || v === "impersonation" }), shape({ received: yes })),
  "PUT /v1/admin/invites/:githubId": route(none, none), "DELETE /v1/admin/invites/:githubId": route(none, none),
  "PUT /v1/admin/gardens/:G/visibility": route(hidden, hidden),
  "GET /v1/admin/mode": route(none, modeBody), "PUT /v1/admin/mode": route(modeBody, modeBody)
};
export type Route = keyof typeof routes;
export type RequestBody<R extends Route> = Output<(typeof routes)[R]["request"]>;
export type ResponseBody<R extends Route> = Output<(typeof routes)[R]["response"]>;
export type Query = {
  "GET /auth/github/start": { pair?: string };
  "GET /auth/github/callback": { state: string; code: string } | { state: string; error: string };
  "GET /v1/meadow": { bucket?: number };
  "GET /v1/me/inbox": { before?: number };
};
export interface SnapshotHeaders { "If-Match": string; "World-Link-Proof"?: string }
export interface ProofClaims { gardenId: string; publicRepoId: number; url: string; expiresAt: number }
// Each token is opaque to clients. Only the service authenticates its claims.
export function encodeLinkProof(proofs: string[]): string {
  if (!proofList(proofs)) throw new ContractError("invalid_request");
  return btoa(JSON.stringify(proofs)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
const proofList = list((v: unknown): v is string => token(v) && !/[^!-~]/.test(v), 10);
export function decodeLinkProof(header: string): string[] {
  try {
    const value: unknown = JSON.parse(atob(header.replaceAll("-", "+").replaceAll("_", "/")));
    if (proofList(value) && encodeLinkProof(value) === header) return value;
  } catch { /* malformed transport envelope */ }
  throw new ContractError("invalid_request");
}

export function isErrorBody(value: unknown): value is ErrorBody {
  return shape({ error: (error): error is ErrorBody["error"] => {
    if (typeof error !== "object" || error === null || !("code" in error) || typeof error.code !== "string") return false;
    if (error.code === "revision_conflict") {
      return shape({ code: (v: unknown) => v === "revision_conflict", currentRevision: uint })(error);
    }
    return Object.hasOwn(statusByCode, error.code) && Object.keys(error).length === 1;
  } })(value);
}
