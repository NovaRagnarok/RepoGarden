export type Mood = "unknown" | "active" | "resting";
export interface Creature { seed: string; mood: Mood; publicRepoId?: number }
export interface Snapshot { schemaVersion: 1; creatures: Creature[] }

export const statusByCode = {
  invalid_request: 400, unauthenticated: 401, forbidden: 403, not_found: 404,
  revision_conflict: 409, pairing_pending: 409, already_approved: 409, day_changed: 409,
  seed_unavailable: 409, expired_or_used: 410, too_large: 413, unsupported_media: 415,
  invalid_snapshot: 422, invalid_target: 422, link_unverified: 422, precondition_required: 428,
  rate_limited: 429, internal_error: 500, read_only: 503, closed: 503, upstream_unavailable: 503
} as const;
export type ErrorCode = keyof typeof statusByCode;
export type ErrorBody = { error:
  | { code: "revision_conflict"; currentRevision: number }
  | { code: Exclude<ErrorCode, "revision_conflict">; currentRevision?: never }
};
export class ContractError extends Error {
  constructor(readonly code: ErrorCode) { super(code); }
}
export const isSeed = (v: unknown): v is string =>
  typeof v === "string" && v.length === 64 && !/[^0-9a-f]/.test(v);
export const isMood = (v: unknown): v is Mood => v === "unknown" || v === "active" || v === "resting";
export const isRepoId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const record = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k));
function invalid(): never { throw new ContractError("invalid_snapshot"); }

export function encodeSnapshot(value: unknown): Uint8Array {
  if (!record(value, ["schemaVersion", "creatures"]) || value.schemaVersion !== 1 ||
      !Array.isArray(value.creatures) || value.creatures.length > 10) invalid();
  const seeds = new Set<string>();
  const links = new Set<number>();
  const creatures: Creature[] = [];
  for (const item of value.creatures) {
    if (!record(item, ["seed", "mood", "publicRepoId"])) invalid();
    const { seed, mood, publicRepoId } = item;
    if (!isSeed(seed) || !isMood(mood) || seeds.has(seed)) invalid();
    seeds.add(seed);
    const creature: Creature = { seed, mood };
    if ("publicRepoId" in item) {
      if (!isRepoId(publicRepoId) || links.has(publicRepoId)) invalid();
      links.add(publicRepoId);
      creature.publicRepoId = publicRepoId;
    }
    creatures.push(creature);
  }
  creatures.sort((a, b) => a.seed < b.seed ? -1 : 1);
  return new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, creatures }));
}

export function decodeSnapshot(bytes: Uint8Array, contentEncoding: string | null = null): Snapshot {
  if (contentEncoding && contentEncoding.toLowerCase() !== "identity") throw new ContractError("unsupported_media");
  if (bytes.length > 16384) throw new ContractError("too_large");
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)); }
  catch { throw new ContractError("invalid_request"); }
  const canonical = encodeSnapshot(value);
  if (canonical.length !== bytes.length || !canonical.every((b, i) => bytes[i] === b)) invalid();
  return value as Snapshot;
}

export function parseIfMatch(header: string | null): number {
  if (header === null) throw new ContractError("precondition_required");
  if (!/^"[0-9]+"$/.test(header) || !header.endsWith('"')) throw new ContractError("invalid_request");
  const revision = Number(header.slice(1, -1));
  if (!Number.isSafeInteger(revision)) throw new ContractError("invalid_request");
  return revision;
}

/** Check the base before equality so even a stale identical write conflicts. */
export function nextRevision(header: string | null, current: number, changed: boolean): number {
  if (parseIfMatch(header) !== current) throw new ContractError("revision_conflict");
  const next = current + Number(changed);
  if (!Number.isSafeInteger(next)) throw new ContractError("internal_error");
  return next;
}
