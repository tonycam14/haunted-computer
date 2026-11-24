import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Local browser journeys against a real server on a dedicated port and a fresh
// temp data dir for every run, so e2e never touches the player's saves and no
// state leaks between runs. WebKit covers Safari's engine.
//
// The journeys wait on visible state (prompt ready, text present) instead of
// fixed sleeps, so they run with no retries: a failure is a real failure.
const PORT = 4318;
// Worker processes inherit the main process's env, so they all see one dir.
const DATA_DIR = (process.env.HCL_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), "hcl-e2e-")));

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  globalTeardown: "./tests/e2e/global-teardown.ts",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    headless: true,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: {
    // `npm run test:e2e` builds first (pretest:e2e).
    command: "node dist/server/index.js",
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      HAUNTED_LAB_NO_BROWSER: "1",
      HAUNTED_LAB_E2E: "1",
      HAUNTED_LAB_PORT: String(PORT),
      HAUNTED_LAB_DATA_DIR: DATA_DIR,
    },
  },
});
