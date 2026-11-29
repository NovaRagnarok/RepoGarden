import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
const persistence = mkdtempSync(join(tmpdir(), "repogarden-d1-"));
const flags = '--local --config worker/wrangler.jsonc --persist-to "' + persistence + '"';
export default defineConfig({
  testDir: "./integration", workers: 1, use: { launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"], executablePath: process.env.WORLD_TEST_CHROMIUM }, baseURL: "http://127.0.0.1:8877" },
  webServer: {
    // Open only this temporary integration database. Production migrations start closed.
    cwd: "../..", command: "pnpm exec wrangler d1 migrations apply DB " + flags + ` && pnpm exec wrangler d1 execute DB ${flags} --command "UPDATE settings SET mode='open' WHERE id=1" && pnpm exec wrangler dev ` + flags + " --port 8877 --ip 127.0.0.1",
    env: { WRANGLER_SEND_METRICS: "false" }, url: "http://127.0.0.1:8877/v1/meadow"
  }
});
