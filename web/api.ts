import { ContractError, isErrorBody, isWorldMode, routes, WORLD_MODE_HEADER } from "../src/world";
import type { ErrorCode, RequestBody, ResponseBody, Route } from "../src/world";

export type Mode = ResponseBody<"GET /v1/me">["mode"];

const messages: Record<ErrorCode, string> = {
  invalid_request: "That request could not be read.",
  unauthenticated: "Sign in to use your garden.",
  forbidden: "This action needs an invited account.",
  not_found: "This part of the garden is unavailable.",
  revision_conflict: "Your garden has changed. Reload before trying again.",
  pairing_pending: "Pairing is still waiting for approval.",
  already_approved: "This pairing was already approved.",
  day_changed: "A new day has begun. Reload before waving.",
  seed_unavailable: "That creature is no longer here.",
  expired_or_used: "This pairing has ended. Start another in the Workbench.",
  too_large: "There is too much in this request.",
  unsupported_media: "The garden could not read this format.",
  invalid_snapshot: "The garden could not read this collection of creatures.",
  invalid_target: "You cannot do that with this garden.",
  link_unverified: "This repository link could not be verified.",
  precondition_required: "Reload to get the current garden first.",
  rate_limited: "You've reached the limit for now. Try again later.",
  internal_error: "Something went wrong in the garden. Try again later.",
  read_only: "Publishing and waves are paused. You can still look around.",
  closed: "The shared garden is closed.",
  upstream_unavailable: "The garden couldn't reach a service it needs. Try again later."
};

export class ResponseError extends ContractError {
  constructor(code: ErrorCode, readonly mode: Mode) { super(code); }
}

export function isClosedError(error: unknown) {
  return (error instanceof ResponseError && error.mode === "closed") ||
    (error instanceof ContractError && error.code === "closed");
}

export function explanation(error: unknown) {
  return error instanceof ContractError ? messages[error.code] : "Couldn't reach the garden. Please try again.";
}

export async function request<R extends Route>(route: R, path: string, options: {
  body?: RequestBody<R>; headers?: Record<string, string>
} = {}): Promise<{ data: ResponseBody<R>; status: number; mode: Mode }> {
  const method = route.split(" ")[0];
  const response = await fetch(path, {
    method, cache: "no-store", credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { ...(options.body === undefined ? {} : { "Content-Type": "application/json" }), ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const mode = response.headers.get(WORLD_MODE_HEADER);
  if (!isWorldMode(mode)) throw new ContractError("internal_error");
  const data: unknown = response.status === 204 ? undefined : await response.json();
  if (!response.ok) throw new ResponseError(isErrorBody(data) ? data.error.code : "internal_error", mode);
  if (!routes[route].response(data)) throw new ContractError("internal_error");
  return { data: data as ResponseBody<R>, status: response.status, mode };
}
