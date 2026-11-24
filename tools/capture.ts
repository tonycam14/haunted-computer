/**
 * capture - produces submission media (screenshots) by driving the real UI with
 * Playwright. Captures the signature moments: cold open, the game board, the
 * monitor-lunge scare, the disk-label change, lab decay, and the behind-monitor
 * set-piece. Output goes to build-artifacts/media/.
 *
 * Usage:  npm run capture
 * Requires: a built server (npm run build:server) and the playwright browsers.
 *
 * This is a submission/dev tool, not part of the shipped game.
 */
import { chromium, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4333;
const DATA = "/tmp/hcl-capture";
const outDir = join(root, "build-artifacts", "media");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth(url: string, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error("server did not become healthy");
}

function startServer(): ChildProcess {
  rmSync(DATA, { recursive: true, force: true });
  return spawn("node", ["dist/server/index.js"], {
    cwd: root,
    env: { ...process.env, HAUNTED_LAB_NO_BROWSER: "1", HAUNTED_LAB_E2E: "1", HAUNTED_LAB_PORT: String(PORT), HAUNTED_LAB_DATA_DIR: DATA },
    stdio: "ignore",
  });
}

async function type(page: Page, line: string) {
  for (const ch of line) { await page.keyboard.down(ch); await page.keyboard.up(ch); await sleep(18); }
  await page.keyboard.press("Enter");
  await sleep(140);
}
const shot = (page: Page, name: string) => page.screenshot({ path: join(outDir, name) });

async function main() {
  mkdirSync(outDir, { recursive: true });
  const server = startServer();
  try {
    await waitForHealth(`http://127.0.0.1:${PORT}/api/health`);
    const tokenRes = (await (await fetch(`http://127.0.0.1:${PORT}/api/test/token`)).json()) as { token: string };
    const token = tokenRes.token;

    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1000, height: 760 }, deviceScaleFactor: 2 });
    await page.goto(`http://127.0.0.1:${PORT}/#token=${token}`);
    await page.locator("#screen").focus();

    // Cold open (let it play a couple of seconds, then capture).
    await sleep(2600);
    await shot(page, "01-cold-open.png");

    // Finish onboarding, decline the guided start so we can script beats.
    for (const a of ["o", "full", "n", "n", "6"]) await type(page, a);
    await sleep(300);
    await type(page, "help");
    await shot(page, "02-shell.png");

    // The game board.
    await type(page, "play 1");
    await sleep(900);
    await shot(page, "03-number-crunch.png");
    await page.keyboard.press("Escape"); await sleep(120);
    await page.keyboard.down("q"); await page.keyboard.up("q"); await sleep(400);

    // Lab decay at a high haunt level (drive directly for a clean frame).
    // Passed as strings so tsc does not try to resolve the browser module paths.
    await page.evaluate(`(async () => { const m = await import("/experience.js"); m.applyHaunt(4); })()`);
    await sleep(1600);
    await shot(page, "04-haunt-decay.png");

    // The behind-monitor set-piece, held long so the frame lands mid-reveal.
    await page.evaluate(`(async () => { const m = await import("/scare.js"); m.playScareById("behind_monitor", 15000); })()`);
    await sleep(2300);
    await shot(page, "05-behind-monitor.png");

    await browser.close();
    console.log(`capture: wrote screenshots to ${outDir}`);
  } finally {
    server.kill();
    rmSync(DATA, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error("capture failed:", e); process.exit(1); });
