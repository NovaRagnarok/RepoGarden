import { defineConfig } from "@playwright/test";

// The fixture context serves the actual Vite output and intercepts every API
// request. No shared port, running Worker, browser account or GitHub is needed.
export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4173",
    serviceWorkers: "block",
    launchOptions: { executablePath: process.env.WORLD_TEST_CHROMIUM }
  }
});
