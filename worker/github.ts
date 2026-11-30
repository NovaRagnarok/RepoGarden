import { base64, fail, now, Failure, type Env } from "./context";
import { isRepoId } from "../src/world/snapshot";

export class UpstreamError extends Failure {
  constructor(
    readonly status: number,
    readonly retryAt: number,
  ) {
    super("upstream_unavailable");
  }
}
function retryAt(headers: Headers) {
  const retry = headers.get("Retry-After")?.trim() ?? "";
  const reset = headers.get("X-RateLimit-Reset")?.trim() ?? "";
  const time = now();
  const after = /^\d+$/.test(retry)
    ? time + Number(retry)
    : Math.ceil(Date.parse(retry) / 1000);
  return Math.max(
    Number.isSafeInteger(after) && after > time ? after : 0,
    /^\d+$/.test(reset) && Number.isSafeInteger(Number(reset)) && Number(reset) > time
      ? Number(reset)
      : 0,
  );
}

export async function github(url: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/json");
  headers.set("User-Agent", "RepoGarden");
  headers.set("Cache-Control", "no-cache, no-store");
  headers.set("X-GitHub-Api-Version", "2022-11-28");
  const response = await fetch(url, {
    ...init,
    headers,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const limited = [403, 429].includes(response.status);
    throw new UpstreamError(
      response.status,
      limited ? retryAt(response.headers) : 0,
    );
  }
  return response;
}

export const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function contributorStats(response: Response) {
  if (response.status === 204) return { commits: 0, contributors: 0 };
  if (response.status !== 200) return null;
  const rows = await response.json<unknown>();
  if (!Array.isArray(rows)) return null;
  let commits = 0;
  const humans = new Set<number>();
  for (const value of rows) {
    const row = object(value);
    if (!row || !isCount(row.total)) return null;
    commits += row.total;
    if (!Number.isSafeInteger(commits)) return null;
    if (row.author === null) continue;
    const author = object(row.author);
    if (!author || !isRepoId(author.id) || typeof author.login !== "string" ||
        !author.login || typeof author.type !== "string" || !author.type) return null;
    if (author.type === "User" && !author.login.toLowerCase().endsWith("[bot]"))
      humans.add(author.id);
  }
  return { commits, contributors: humans.size };
}

export async function tagCount(response: Response) {
  if (response.status !== 200) return null;
  const rows = await response.json<unknown>();
  if (!Array.isArray(rows) || rows.length > 10) return null;
  return rows.every((value) => {
    const name = object(value)?.name;
    return typeof name === "string" && name.length > 0;
  }) ? rows.length : null;
}
export class InactiveInstallation extends Error {
  constructor(readonly suspended: boolean) {
    super("Inactive installation");
  }
}
export async function installationToken(env: Env, id: number, owner: number) {
  const encode = (value: unknown) =>
    base64(new TextEncoder().encode(JSON.stringify(value)).buffer);
  const body =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now() - 60, exp: now() + 540, iss: env.GITHUB_APP_ID });
  const pem = env.GITHUB_APP_PRIVATE_KEY.replaceAll("\\n", "\n");
  const match =
    /^-----BEGIN PRIVATE KEY-----([\s\S]+)-----END PRIVATE KEY-----\s*$/.exec(
      pem,
    );
  if (!match) fail("internal_error");
  const der = Uint8Array.from(atob(match[1].replace(/\s/g, "")), (c) =>
    c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = base64(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      new TextEncoder().encode(body),
    ),
  );
  const authorization = "Bearer " + body + "." + signature;
  const url = `https://api.github.com/app/installations/${id}`;
  // Poll the installation itself so missed suspension and deletion deliveries converge.
  const status = await github(url, {
    headers: { Authorization: authorization },
  }).catch((error) => {
    if (error instanceof UpstreamError && error.status === 404)
      throw new InactiveInstallation(false);
    throw error;
  });
  const binding = await status.json<{
    id: number;
    app_id: number;
    account: { type: string; id: number };
    suspended_at: string | null;
  }>();
  if (
    binding.id !== id ||
    String(binding.app_id) !== env.GITHUB_APP_ID ||
    binding.account?.id !== owner ||
    binding.account.type !== "User"
  )
    fail("upstream_unavailable");
  if (binding.suspended_at) throw new InactiveInstallation(true);
  const result = await (
    await github(url + "/access_tokens", {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ permissions: { metadata: "read" } }),
    })
  ).json<{ token: string }>();
  return result.token || fail("upstream_unavailable");
}
export async function* pages(path: string, bearer: string) {
  const base = new URL(path, "https://api.github.com");
  base.searchParams.set("per_page", "100");
  let next: URL | null = base;
  const seen = new Set<string>();
  while (next) {
    if (
      next.origin !== base.origin ||
      next.pathname !== base.pathname ||
      seen.has(next.href)
    )
      fail("upstream_unavailable");
    seen.add(next.href);
    const response = await github(next.href, {
      headers: { Authorization: "Bearer " + bearer },
    });
    yield await response.json<Record<string, unknown>>();
    const link = response.headers
      .get("Link")
      ?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    next = link ? new URL(link, base) : null;
  }
}
