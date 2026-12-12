import { statusByCode, isMood, isRepoId, isSeed } from "./snapshot";
import type { ErrorBody } from "./snapshot";

// Small exact JSON shapes shared by clients and the service. Transport metadata
// (cookie and redirect location) stays outside the JSON body.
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
export type Stage = 1 | 2 | 3 | 4;
const stage = (v: unknown): v is Stage => v === 1 || v === 2 || v === 3 || v === 4;
const nullableStage = (v: unknown): v is Stage | null => v === null || stage(v);
export const WORLD_MODE_HEADER = "World-Mode";
export const PUBLIC_GARDEN_CAP = 50;
export const signInMessages = {
  full: "There are no spaces for new gardens right now.",
  restricted: "This GitHub account can't start a garden or connect repositories.",
  paused: "Sign-ups are paused. You can still sign in to an existing garden.",
  expired: "This sign-in is no longer valid. Select Continue with GitHub to try again.",
};
export type SignInRefusal = keyof typeof signInMessages;
export const signInMessage = (reason: string | null) =>
  reason && Object.hasOwn(signInMessages, reason)
    ? signInMessages[reason as SignInRefusal]
    : undefined;
export const isWorldMode = (v: unknown) => v === "open" || v === "read_only" || v === "closed";
export const isGardenId = (v: unknown): v is string => typeof v === "string" && v.length === 32 && !/[^0-9a-f]/.test(v);
const day = (v: unknown): v is string => typeof v === "string" && v.length === 10 &&
  /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const manifestFields = {
  day, version: (v: unknown) => v === 1, bucket: uint, bucketCount: uint,
  residents: list(shape({ gardenId: isGardenId, seed: isSeed, mood: isMood, stage: nullableStage }), 48),
  warmPairs: list((v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && v.every(isSeed))
};
const clearing = shape(manifestFields);
const multiClearing = shape({
  ...manifestFields,
  activeShare: (v: unknown): v is number | null => v === null || (typeof v === "number" && v >= 0 && v <= 1),
});
const manifest = (v: unknown): v is Output<typeof clearing> & { activeShare?: number | null } =>
  clearing(v) || multiClearing(v);
const modeBody = shape({ mode: isWorldMode });
const gardenCap = shape({ gardenCap: isRepoId });
const inventoryState = (v: unknown) => v === "public" || v === "waiting" || v === "hidden";
const hidden = shape({ hidden: bool });
const cursor = (v: unknown): v is number | null => v === null || isRepoId(v);
const route = <I, O>(request: Guard<I>, response: Guard<O>) => ({ request, response });
export const routes = {
  "GET /": route(none, token), "GET /g/:G": route(none, token), "GET /owner": route(none, token),
  "GET /assets/:file": route(none, (v: unknown): v is Uint8Array => v instanceof Uint8Array),
  "POST /auth/github/start": route(none, none), "GET /auth/github/callback": route(none, none),
  "GET /v1/me": route(none, shape({ gardenId: isGardenId, mode: isWorldMode, connected: bool, publicGarden: bool, retrying: bool, settingsUrl: (v: unknown): v is string | null => v === null || typeof v === "string" && /^https:\/\/github\.com\/settings\/installations\/[1-9]\d*$/.test(v),
    inventory: list(shape({seed: isSeed, state: inventoryState, stage: nullableStage, unseenStage: nullableStage})) })),
  "GET /v1/me/repository-names": route(none, shape({
    available: bool, names: list(shape({ seed: isSeed, name: token }))
  })),
  "DELETE /v1/me/session": route(none, none),
  "DELETE /v1/me/installation": route(none, none),
  "PUT /v1/me/creatures/:s": route(hidden, none),
  "POST /v1/me/creatures/:s/acknowledge-stage": route(shape({ stage }), shape({ acknowledged: bool })),
  "DELETE /v1/me/garden": route(none, none),
  "GET /v1/gardens/:G": route(none, shape({ gardenId: isGardenId, creatures: list(shape({ seed: isSeed, mood: isMood, stage: nullableStage, name: (v: unknown): v is string | null => v === null || token(v) }), PUBLIC_GARDEN_CAP) })),
  "GET /v1/gardens/:G/links/:s": route(none, none), "GET /v1/meadow": route(none, manifest),
  "POST /v1/waves": route(shape({ fromSeed: isSeed, toGardenId: isGardenId, toSeed: isSeed, day }), shape({ waveId: isRepoId, day })),
  "GET /v1/me/inbox": route(none, shape({ items: list(shape({ waveId: isRepoId, day, fromGardenId: isGardenId, fromSeed: isSeed, toSeed: isSeed }), 20), nextBefore: cursor })),
  "PUT /v1/me/blocks/:G": route(none, none), "DELETE /v1/me/blocks/:G": route(none, none),
  "POST /v1/reports": route(shape({ gardenId: isGardenId, reason: (v: unknown) => v === "privacy" || v === "abuse" || v === "impersonation" }), shape({ received: yes })),
  "PUT /v1/admin/account-blocks/:githubId": route(none, none), "DELETE /v1/admin/account-blocks/:githubId": route(none, none),
  "GET /v1/admin/garden-cap": route(none, gardenCap), "PUT /v1/admin/garden-cap": route(gardenCap, gardenCap),
  "PUT /v1/admin/gardens/:G/visibility": route(hidden, hidden),
  "GET /v1/admin/mode": route(none, modeBody), "PUT /v1/admin/mode": route(modeBody, modeBody)
};
export type Route = keyof typeof routes;
export type RequestBody<R extends Route> = Output<(typeof routes)[R]["request"]>;
export type ResponseBody<R extends Route> = Output<(typeof routes)[R]["response"]>;
export type Query = {
  "GET /auth/github/callback": { state: string; code: string; installation_id?: string; setup_action?: string } | { state: string; error: string };
  "GET /v1/meadow": { bucket?: number };
  "GET /v1/me/inbox": { before?: number };
};
export function isErrorBody(value: unknown): value is ErrorBody {
  return shape({ error: (error): error is ErrorBody["error"] => {
    if (typeof error !== "object" || error === null || !("code" in error) || typeof error.code !== "string") return false;
    return Object.hasOwn(statusByCode, error.code) && Object.keys(error).length === 1;
  } })(value);
}
