import { defineConfig } from "@playwright/test";

const PORT = process.env.E2E_PORT ?? "8798";
const base = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  fullyParallel: false,
  reporter: "list",
  use: {
    baseURL: base,
    viewport: { width: 1600, height: 900 },
    colorScheme: "dark",
  },
  // No `channel`: headless runs use the cached chromium_headless_shell-1255, the build of
  // @playwright/test 1.65.2. Never `npx playwright install`.
  projects: [{ name: "chromium" }],
  webServer: {
    command: "node e2e/serve-fixture.mjs",
    url: base + "/api/state",
    timeout: 60_000,
    reuseExistingServer: false,
    env: { E2E_PORT: PORT },
  },
});
