import { routes, type Route, type RequestBody } from "../src/world/http";
import { ContractError, type ErrorCode } from "../src/world/snapshot";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_APP_ID: string;
  GITHUB_APP_SLUG: string;
  GITHUB_APP_PRIVATE_KEY: string;
  GITHUB_WEBHOOK_SECRET: string;
  CREATURE_SEED_SECRET: string;
  OPERATOR_TOKEN: string;
}
export class Failure extends ContractError {
  constructor(
    code: ErrorCode,
    readonly retry?: number,
  ) {
    super(code);
  }
}
export function fail(code: ErrorCode): never {
  throw new Failure(code);
}
export const json = (value: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(value, { status, headers });
export const empty = () => new Response(null, { status: 204 });
export const redirect = (location: string, status: number, cookie?: string) =>
  new Response(null, {
    status,
    headers: {
      Location: location,
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
export const base64 = (bytes: ArrayBufferLike) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export const token = () =>
  base64(crypto.getRandomValues(new Uint8Array(32)).buffer);
export const sha256 = (value: string) =>
  crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
export const digest = async (value: string) => base64(await sha256(value));
export const now = () => Math.floor(Date.now() / 1000);

export class Context {
  url: URL;
  constructor(
    readonly req: Request,
    readonly env: Env,
  ) {
    this.url = new URL(req.url);
  }
  sql(query: string, ...args: unknown[]) {
    return this.env.DB.prepare(query).bind(...args);
  }
  cookie(name: string) {
    return this.req.headers
      .get("cookie")
      ?.split(/;\s*/)
      .find((s) => s.startsWith(name + "="))
      ?.slice(name.length + 1);
  }
  async mode() {
    return (
      (await this.sql("SELECT mode FROM settings").first<
        "open" | "read_only" | "closed"
      >("mode")) ?? fail("internal_error")
    );
  }
  async bytes(limit = 16384) {
    if (Number(this.req.headers.get("content-length")) > limit)
      fail("too_large");
    const reader = this.req.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        fail("too_large");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }
  async body<R extends Route>(
    route: R,
    code: ErrorCode = "invalid_request",
  ): Promise<RequestBody<R>> {
    const bytes = await this.bytes();
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          bytes,
        ),
      );
    } catch {
      fail("invalid_request");
    }
    if (!routes[route].request(value)) fail(code);
    return value as RequestBody<R>;
  }
  async viewer() {
    const secret = this.cookie("session");
    if (!secret) return null;
    const owner = await this.sql(
      "SELECT g.id,g.github_id,c.digest,c.kind FROM credentials c JOIN gardens g ON g.id=c.garden_id WHERE c.digest=? AND c.kind=? AND expires_at>?",
      await digest(secret),
      "session",
      now(),
    ).first<Owner>();
    if (
      owner?.kind === "session" &&
      !["GET", "HEAD"].includes(this.req.method) &&
      this.req.headers.get("origin") !== this.url.origin
    )
      fail("forbidden");
    return owner;
  }
  async owner() {
    return (await this.viewer()) ?? fail("unauthenticated");
  }
  async limit(subject: string, action: string, period: number, max: number) {
    const start = Math.floor(now() / period) * period;
    const hit = await this.sql(
      "INSERT INTO limits VALUES(?,?,?,1) ON CONFLICT DO UPDATE SET count=count+1 WHERE count<? RETURNING count",
      await digest(subject),
      action,
      start,
      max,
    ).first();
    if (!hit) throw new Failure("rate_limited", start + period - now());
  }
}
export interface Owner {
  id: string;
  github_id: number;
  digest: string;
  kind: "session";
}
export const visible = (garden: string, viewer: string) =>
  `NOT EXISTS(SELECT 1 FROM blocks WHERE (blocker=${garden} AND blocked=${viewer}) OR (blocked=${garden} AND blocker=${viewer}))`;
export const accountEligible = (githubId: string) =>
  `NOT EXISTS(SELECT 1 FROM account_blocks WHERE github_id=${githubId})`;
// Shared by the owner response and anonymous banner queries (settings s,
// gardens g, installations i). IS 0 also rejects a missing installation.
export const publicGardenVisibility =
  "s.mode IN ('open','read_only') AND g.hidden=0 AND i.suspended IS 0";
// A failed predicate inserts the existing singleton key. D1 rolls the entire batch back.
export function guard(c: Context, predicate: string, ...args: unknown[]) {
  return c.sql(
    "INSERT INTO settings(id,mode) SELECT 1,'closed' WHERE NOT COALESCE((" +
      predicate +
      "),0)",
    ...args,
  );
}
export function collision(error: unknown) {
  return String(error).includes("settings.id");
}
