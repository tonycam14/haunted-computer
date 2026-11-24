import { defineConfig, devices } from "@playwright/test";

// Local browser journeys against a real server on a dedicated port + temp data
// dir, so e2e never touches the player's saves. WebKit covers Safari's engine.
const PORT = 4318;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  // Keyboard-driven journeys through a boot cinematic are timing-sensitive, and
  // running 21 of them back to back on one worker puts the machine under load.
  // A couple of retries absorb the occasional slow navigation; each test passes
  // reliably in isolation.
  retries: 2,
  reporter: [["list"]],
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
    command: "node dist/server/index.js",
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      HAUNTED_LAB_NO_BROWSER: "1",
      HAUNTED_LAB_E2E: "1",
      HAUNTED_LAB_PORT: String(PORT),
      HAUNTED_LAB_DATA_DIR: "/tmp/hcl-e2e-data",
    },
  },
});
