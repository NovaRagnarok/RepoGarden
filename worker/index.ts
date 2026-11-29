import { utcDay, type Manifest } from "../src/world/meadow";
export default {
  async fetch(request: Request, env: { ASSETS: Fetcher; DB: D1Database }) {
    if (request.method === "GET" && new URL(request.url).pathname === "/v1/meadow") {
      const empty: Manifest = { day: utcDay(new Date()), version: 1, bucket: 0, bucketCount: 0, residents: [], warmPairs: [] };
      return Response.json(empty, { headers: { "Cache-Control": "no-store" } });
    }
    return env.ASSETS.fetch(request);
  }
} satisfies ExportedHandler<{ ASSETS: Fetcher; DB: D1Database }>;
