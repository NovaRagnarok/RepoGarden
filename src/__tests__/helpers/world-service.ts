import "./test-env";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { canonical } from "../../lib/world-publish/publication";
import { nextRevision, type Snapshot } from "../../world/snapshot";
export const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL("../../../tests/world/fixtures/" + name + ".json", import.meta.url), "utf8"),
  );
export async function worldService() {
  const rows = fixture("http") as { route: string; response: Record<string, unknown>; status: number }[];
  const response = (route: string) => rows.find((row) => row.route === route)!.response;
  const state = {
    mode: "open",
    revision: 0,
    snapshot: { schemaVersion: 1, creatures: [] } as Snapshot,
    lose: false,
    requests: [] as { path: string; headers: Record<string, unknown>; body: string }[],
    challenge: "",
  };
  const server = createServer(async (req, res) => {
    res.setHeader("World-Mode", state.mode);
    let body = "";
    for await (const chunk of req) body += chunk.toString();
    const path = req.url!,
      route = req.method + " " + path;
    state.requests.push({ path, headers: req.headers, body });
    let result: unknown;
    if (route === "POST /v1/pairings") {
      state.challenge = JSON.parse(body).challenge;
      result = { ...response(route), approvalUrl: origin + "/pair/pair1" };
      res.statusCode = 201;
    } else if (route.endsWith("/redeem")) {
      assert.equal(
        createHash("sha256").update(JSON.parse(body).verifier).digest("base64url"),
        state.challenge,
      );
      result = response("POST /v1/pairings/:id/redeem");
    } else {
      assert.equal(req.headers.authorization, "Bearer fixture");
      if (route === "GET /v1/me/snapshot" || route === "PUT /v1/me/snapshot") {
        if (req.method === "PUT") {
          try {
            state.revision = nextRevision(
              req.headers["if-match"] ?? null,
              state.revision,
              body !== canonical(state.snapshot),
            );
          } catch {
            res.writeHead(409);
            res.end(
              JSON.stringify({ error: { code: "revision_conflict", currentRevision: state.revision } }),
            );
            return;
          }
          state.snapshot = JSON.parse(body);
          if (state.lose) {
            state.lose = false;
            res.destroy();
            return;
          }
        }
        result = { revision: state.revision, snapshot: state.snapshot };
        res.setHeader("ETag", '"' + state.revision + '"');
      } else if (route === "DELETE /v1/me/credential") res.statusCode = 204;
      else if (route === "POST /v1/me/link-check") result = response(route);
      else {
        res.statusCode = 404;
      }
    }
    res.end(JSON.stringify(result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  return {
    origin,
    state,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
