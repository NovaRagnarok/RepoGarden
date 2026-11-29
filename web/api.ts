import { ContractError, isErrorBody, isWorldMode, routes, WORLD_MODE_HEADER } from "../src/world";
import type { ErrorCode, RequestBody, ResponseBody, Route } from "../src/world";
import { signInMessages } from "../src/world/http";

export type Mode = ResponseBody<"GET /v1/me">["mode"];

const messages: Record<ErrorCode, string> = {
  invalid_request: "RepoGarden couldn't read the request.",
  unauthenticated: "Sign in to use your garden.",
  forbidden: "This account can't do that.",
  not_found: "This part of the garden is unavailable.",
  day_changed: "The garden day changed. Reload to wave again.",
  seed_unavailable: "That creature is no longer here.",
  expired_or_used: signInMessages.expired,
  too_large: "This request is too large.",
  invalid_target: "You cannot do that with this garden.",
  rate_limited: "You've reached the limit for now. Try again later.",
  internal_error: "RepoGarden couldn't finish that. Try again later.",
  read_only: "Adding creatures and sending waves are paused. You can still browse.",
  closed: "The shared garden is closed.",
  upstream_unavailable: "RepoGarden couldn't get the information it needed. Try again later."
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
