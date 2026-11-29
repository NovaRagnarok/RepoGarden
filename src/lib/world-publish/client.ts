import { createHash, randomBytes } from "node:crypto";
import { ContractError, encodeSnapshot, statusByCode } from "../../world/snapshot";
import {
  encodeLinkProof,
  isErrorBody,
  isWorldMode,
  WORLD_MODE_HEADER,
  routes,
  type ResponseBody,
  type Route,
} from "../../world/http";
import { select, type Credential } from "./storage";

export type ReportMode = (mode: ResponseBody<"GET /v1/me">["mode"]) => void;

async function request<R extends Route>(
  origin: string,
  route: R,
  options: {
    reportMode?: ReportMode;
    id?: string;
    bearer?: string;
    body?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<ResponseBody<R>> {
  const [method, path] = route.split(" ");
  const res = await fetch(origin + path.replace(":id", encodeURIComponent(options.id ?? "")), {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      ...(options.bearer && { Authorization: "Bearer " + options.bearer }),
      ...(options.body && { "Content-Type": "application/json" }),
      ...options.headers,
    },
    body: options.body,
  });
  const mode = res.headers.get(WORLD_MODE_HEADER);
  if (!isWorldMode(mode)) throw Error("Unrecognized garden response.");
  options.reportMode?.(mode);
  const value: unknown = res.status === 204 ? undefined : await res.json();
  if (!res.ok) {
    if (isErrorBody(value) && statusByCode[value.error.code] === res.status)
      throw new ContractError(value.error.code);
    throw Error("Unrecognized garden response.");
  }
  if (!routes[route].response(value)) throw Error("Unrecognized garden response.");
  if (
    path.endsWith("/snapshot") &&
    routes["GET /v1/me/snapshot"].response(value) &&
    res.headers.get("ETag") !== '"' + value.revision + '"'
  )
    throw Error("Invalid revision.");
  return value as ResponseBody<R>;
}
export async function beginPairing(origin: string, reportMode?: ReportMode) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const result = await request(origin, "POST /v1/pairings", {
    reportMode,
    body: JSON.stringify({ challenge }),
  });
  if (!/^[\w-]+$/.test(result.id) || result.approvalUrl !== origin + "/pair/" + result.id)
    throw Error("Invalid approval address.");
  return { ...result, verifier };
}
export async function redeem(origin: string, id: string, verifier: string, reportMode?: ReportMode) {
  const cred = await request(origin, "POST /v1/pairings/:id/redeem", {
    id,
    reportMode,
    body: JSON.stringify({ verifier }),
  });
  select(origin, cred);
  return cred;
}
export function ownerClient(origin: string, credential: Credential, reportMode?: ReportMode) {
  const bearer = credential.credential;
  return {
    fetch: () => request(origin, "GET /v1/me/snapshot", { bearer, reportMode }),
    revoke: () => request(origin, "DELETE /v1/me/credential", { bearer, reportMode }),
    link: async (publicRepoId: number) => {
      if (!Number.isSafeInteger(publicRepoId) || publicRepoId <= 0)
        throw Error("Enter a numeric repository ID.");
      const result = await request(origin, "POST /v1/me/link-check", {
        bearer,
        reportMode,
        body: JSON.stringify({ publicRepoId }),
      });
      if (
        publicRepoId !== result.publicRepoId ||
        !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(result.url)
      )
        throw Error("Invalid link.");
      return result;
    },
    put: async (body: string, revision: number, proof?: string) => {
      const result = await request(origin, "PUT /v1/me/snapshot", {
        bearer,
        reportMode,
        body,
        headers: {
          "If-Match": '"' + revision + '"',
          ...(proof && { "World-Link-Proof": encodeLinkProof([proof]) }),
        },
      });
      if (Buffer.from(encodeSnapshot(result.snapshot)).toString() !== body)
        throw Error("Unconfirmed snapshot.");
      return result;
    },
  };
}
