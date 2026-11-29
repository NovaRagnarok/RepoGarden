import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { Miniflare, Log, LogLevel, Request } from "miniflare";

const config = JSON.parse(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url)),
);
const built = fileURLToPath(new URL("../../.world/", import.meta.url));
const origin = "https://repogarden.clevercat.app";

export async function serve(env = process.env, outboundService) {
  const bindings = {};
  for (const key of Object.keys(config.vars)) {
    if (!env[key]) throw new Error("Missing " + key);
    bindings[key] = env[key];
  }
  if (!env.WORLD_STATE_DIR) throw new Error("Missing WORLD_STATE_DIR");
  const mf = new Miniflare({
    name: config.name,
    host: "127.0.0.1",
    cf: false,
    outboundService,
    log: new Log(LogLevel.NONE),
    modules: true,
    compatibilityDate: config.compatibility_date,
    scriptPath: join(built, "worker/index.js"),
    bindings,
    d1Databases: { DB: config.d1_databases[0].database_id },
    d1Persist: join(env.WORLD_STATE_DIR, "v3/d1"),
    assets: {
      directory: join(built, "web"),
      binding: "ASSETS",
      workerName: config.name,
    },
  });

  try {
    const worker = await mf.getWorker(config.name);
    // Only the Worker entry point is reachable through nginx.
    const server = createServer(async (req, res) => {
      try {
        if (!req.url.startsWith("/")) {
          res.writeHead(400).end();
          return;
        }
        // This loopback listener trusts the fronting proxy to overwrite CF-Connecting-IP
        // with the client address derived from verified Cloudflare peers. A client-sent
        // value must never pass through because the Worker uses it for rate limiting.
        const headers = {};
        for (const key of [
          "authorization",
          "cf-connecting-ip",
          "content-encoding",
          "content-length",
          "content-type",
          "cookie",
          "if-none-match",
          "origin",
          "x-github-delivery",
          "x-github-event",
          "x-hub-signature-256",
        ]) {
          if (req.headers[key] !== undefined) headers[key] = req.headers[key];
        }
        const request = new Request(origin + req.url, {
          method: req.method,
          headers,
          redirect: "manual",
          body: ["GET", "HEAD"].includes(req.method) ? undefined : req,
          duplex: "half",
        });
        const response = await worker.fetch(request);
        for (const [key, value] of response.headers) res.setHeader(key, value);
        const cookies = response.headers.getSetCookie();
        if (cookies.length) res.setHeader("set-cookie", cookies);
        res.writeHead(response.status);
        if (response.body) await pipeline(response.body, res);
        else res.end();
      } catch {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      }
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(Number(env.PORT ?? 3071), "127.0.0.1", resolve);
    });
    async function scheduled(cron = "0 0 * * *") {
      const result = await worker.scheduled({ cron });
      if (result.outcome !== "ok") throw new Error("Scheduled handler failed");
    }
    let timer,
      stopping = false,
      running;
    function arm() {
      const now = Date.now();
      timer = setTimeout(
        async () => {
          try {
            await (running = scheduled());
          } catch {
            console.error("Shared garden midnight rollover failed");
          } finally {
            if (!stopping) arm();
          }
        },
        86400000 - (now % 86400000),
      );
    }
    arm();
    let polling;
    const pollTimer = setInterval(() => {
      polling ??= scheduled("*/5 * * * *")
        .catch(() => console.error("Garden sync failed"))
        .finally(() => {
          polling = undefined;
        });
    }, 300000);
    return {
      port: server.address().port,
      scheduled,
      async close() {
        stopping = true;
        clearTimeout(timer);
        clearInterval(pollTimer);
        await new Promise((resolve) => server.close(resolve));
        await polling;
        await running?.catch(() => {});
        await mf.dispose();
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

if (import.meta.main) {
  const host = await serve();
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => host.close());
}
