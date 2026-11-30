import { readFile } from "node:fs/promises";
import { expect, test as base } from "@playwright/test";
import type { Request } from "@playwright/test";
import { gardenName, worldName } from "../../src/world/identity";
import { routes, WORLD_MODE_HEADER } from "../../src/world/http";
import type { ResponseBody } from "../../src/world/http";
import type { Mode } from "../api";
import manifests from "../../tests/world/fixtures/manifest.json" with { type: "json" };
import wire from "../../tests/world/fixtures/http.json" with { type: "json" };

const output = new URL("../../.world/web/", import.meta.url);
const origin = "http://127.0.0.1:4173";
const populated = manifests.populated;
if (!routes["GET /v1/meadow"].response(populated))
  throw new Error("Invalid meadow fixture");
const defaultManifest: ResponseBody<"GET /v1/meadow"> = populated;
export const [home, away] = defaultManifest.residents;
export { expect, gardenName, worldName, manifests, wire };
export const pathOf = (r: Request) => new URL(r.url()).pathname + new URL(r.url()).search;
type Reply = { status?: number; body?: unknown };
type Handler = (r: Request) => Reply | Promise<Reply>;
export class GardenFixture {
  public manifest = structuredClone(defaultManifest);
  public mode: Mode = "open";
  public owners = false;
  public followedLink = "";
  readonly calls: Request[] = [];
  readonly failures: string[] = [];
  readonly redirects: string[] = [];
  readonly sockets: string[] = [];
  readonly beacons: string[] = [];
  readonly handlers = new Map<string, Handler>();
  readonly violations: string[] = [];
  on(methodAndPath: string, response: Reply | Handler) {
    this.handlers.set(methodAndPath, typeof response === "function" ? response : () => response);
  }
}

export const test = base.extend<{ world: GardenFixture }>({
  world: [async ({ context }, use) => {
    const world = new GardenFixture();
    const manifest = JSON.parse(await readFile(new URL(".vite/manifest.json", output), "utf8")) as
      Record<string, { file: string; css?: string[]; assets?: string[] }>;
    const assets = new Set(Object.values(manifest).flatMap(e => [e.file, ...e.css ?? [], ...e.assets ?? []]).map(path => "/" + path));
    await context.exposeBinding("__recordBeacon", (_source, url: string) => { world.beacons.push(url); });
    await context.addInitScript(() => {
      const send = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = (url, data) => {
        void Reflect.get(window, "__recordBeacon")(String(url));
        return send(url, data);
      };
    });
    context.on("request", r => {
      world.calls.push(r);
      if (r.redirectedFrom()) world.redirects.push(r.url());
    });
    context.on("requestfailed", r => world.failures.push(r.url()));
    await context.routeWebSocket("**/*", ws => { world.sockets.push(ws.url()); ws.close(); });
    await context.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      const get = req.method() === "GET";
      if (url.origin === origin) {
        if (get && req.isNavigationRequest() && (path === "/" || /^\/g\/[a-f0-9]{32}$/.test(path) ||
          (world.owners && path === "/owner"))) {
          return route.fulfill({ path: new URL("index.html", output).pathname, contentType: "text/html" });
        }
        if (get && assets.has(path) && !url.search) return route.fulfill({ path: new URL(path.slice(1), output).pathname });
        const handler = world.handlers.get(req.method() + " " + pathOf(req));
        const publicRead = get && (/^\/v1\/gardens\/[a-f0-9]{32}$/.test(pathOf(req)) || /^\/v1\/meadow(?:\?bucket=\d+)?$/.test(pathOf(req)));
        const ownerNames = world.owners && get && path === "/v1/me/repository-names";
        const allowedOwner = world.owners && handler;
        if (publicRead || ownerNames || allowedOwner || (get && world.followedLink === path)) {
          let reply: Reply;
          if (handler) reply = await handler(req);
          else if (path === "/v1/meadow") reply = { body: world.manifest };
          else if (ownerNames) reply = { body: { available: true, names: [] } };
          else reply = { status: 404, body: { error: { code: "not_found" } } };
          return route.fulfill({
            status: reply.status ?? 200, headers: { [WORLD_MODE_HEADER]: world.mode, "Cache-Control": "no-store", "Content-Type": "application/json" },
            body: JSON.stringify(reply.body)
          });
        }
      }
      world.violations.push(req.method() + " " + req.url());
      await route.abort();
    });
    await use(world);
    expect(world.violations, "Undeclared browser requests").toEqual([]);
    expect(world.redirects, "Unexpected redirects").toEqual([]);
    expect(world.sockets, "WebSocket attempts").toEqual([]);
    expect(world.beacons, "Beacon attempts").toEqual([]);
    // Routing skips interception on a redirect hop. Check the event stream too.
    expect(world.calls.filter(r => new URL(r.url()).origin !== origin).map(r => r.url())).toEqual([]);
  }, { auto: true }]
});
