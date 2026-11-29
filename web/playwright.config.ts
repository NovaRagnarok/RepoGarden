import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: { baseURL },
  webServer: {
    command: "pnpm exec vite preview --config web/vite.config.ts --host 127.0.0.1 --port 4173 --strictPort",
    cwd: "..",
    url: baseURL,
    timeout: 60_000,
    reuseExistingServer: !process.env.CI
  }
});
