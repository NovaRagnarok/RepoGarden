import { base64, fail, now, Failure, type Env } from "./context";

export class UpstreamError extends Failure {
  constructor(
    readonly status: number,
    readonly retryAt: number,
  ) {
    super("upstream_unavailable");
  }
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
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const limited = [403, 429].includes(response.status);
    throw new UpstreamError(
      response.status,
      limited
        ? Math.max(
            Number(response.headers.get("x-ratelimit-reset")) || 0,
            now() + (Number(response.headers.get("retry-after")) || 0),
          )
        : 0,
    );
  }
  return response;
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
