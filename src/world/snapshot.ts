export type Mood = "unknown" | "active" | "resting";

export const statusByCode = {
  invalid_request: 400, unauthenticated: 401, forbidden: 403, not_found: 404,
  day_changed: 409,
  seed_unavailable: 409, expired_or_used: 410, too_large: 413,
  invalid_target: 422,
  rate_limited: 429, internal_error: 500, read_only: 503, closed: 503, upstream_unavailable: 503
} as const;
export type ErrorCode = keyof typeof statusByCode;
export type ErrorBody = { error: { code: ErrorCode } };
export class ContractError extends Error {
  constructor(readonly code: ErrorCode) { super(code); }
}
export const isSeed = (v: unknown): v is string =>
  typeof v === "string" && v.length === 64 && !/[^0-9a-f]/.test(v);
export const isMood = (v: unknown): v is Mood => v === "unknown" || v === "active" || v === "resting";
export const isRepoId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
