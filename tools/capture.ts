/**
 * capture - produces the README / submission screenshots by driving the real UI
 * with Playwright: the shell, each of the four disks, a scare, lab decay at a
 * high haunt level, and the behind-monitor set-piece.
 *
 * Usage:  npm run capture            (writes assets/screenshots/*.png)
 *         CAPTURE_OUT=dir npm run capture
 * Requires: a built server (npm run build:server) and the Playwright browsers.
 *
 * Every step waits on visible state (prompt ready, canvas shown, status text),
 * not on fixed timers, so the shots are repeatable. This is a dev tool, not part
 * of the shipped game. It runs against a throwaway data dir and never touches
 * the player's saves.
 */
import { chromium, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4333;
const BASE = `http://127.0.0.1:${PORT}`;
const outDir = process.env.CAPTURE_OUT ? resolve(process.env.CAPTURE_OUT) : join(root, "assets", "screenshots");
const VIEWPORT = { width: 1280, height: 800 };
const SETTINGS_KEY = "hollow2.settings.v1";
// An onboarded player with full effects (so scares and decay show) and no sound.
const SETTINGS = { onboarded: true, muted: true, intensity: "full", reducedMotion: false };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(label: string, cond: () => Promise<boolean>, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(100);
  }
  throw new Error(`capture: timed out waiting for ${label}`);
}

async function waitForHealth() {
  await until("the server", async () => {
    try { return (await fetch(`${BASE}/api/health`)).ok; } catch { return false; }
  });
}

function startServer(dataDir: string): ChildProcess {
  return spawn(process.execPath, ["dist/server/index.js"], {
    cwd: root,
    env: { ...process.env, HAUNTED_LAB_NO_BROWSER: "1", HAUNTED_LAB_E2E: "1", HAUNTED_LAB_PORT: String(PORT), HAUNTED_LAB_DATA_DIR: dataDir },
    stdio: "ignore",
  });
}

const visible = (page: Page, sel: string) => page.locator(sel).isVisible();
const text = async (page: Page, sel: string) => (await page.locator(sel).textContent()) ?? "";

/** Types a shell line once the terminal is accepting input. */
async function type(page: Page, line: string) {
  await until("the prompt", async () => (await visible(page, "#prompt-line")) && (await text(page, "#input-echo")) === "");
  await page.keyboard.type(line);
  await until(`"${line}" to echo`, async () => (await text(page, "#input-echo")) === line);
  await page.keyboard.press("Enter");
}

async function shellPrompt(page: Page) {
  await until("the shell prompt", async () => (await visible(page, "#prompt-line")) && (await text(page, "#ps1")) === "HOLLOW:\\>");
}

async function leaveCanvas(page: Page) {
  await page.keyboard.press("Escape");
  await until("the pause screen", async () => (await text(page, "#game-status")).includes("Paused"));
  await page.keyboard.press("q");
  await until("the canvas to close", async () => !(await visible(page, "#game-canvas")));
  await shellPrompt(page);
}

async function scareShown(page: Page, id: string, atMs: number, file: string) {
  // Passed as a string so tsc does not try to resolve the browser module path.
  await page.evaluate(`import("/scare.js").then((m) => { m.playScareById(${JSON.stringify(id)}, 3000); })`);
  await until("the scare", () => visible(page, "#scare"));
  await sleep(atMs);
  await shot(page, file);
  await until("the scare to end", async () => !(await visible(page, "#scare")), 10_000);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(outDir, name) });
  console.log(`capture: ${name}`);
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const dataDir = mkdtempSync(join(tmpdir(), "hcl-capture-"));
  const server = startServer(dataDir);
  const browser = await chromium.launch();
  try {
    await waitForHealth();
    const { token } = (await (await fetch(`${BASE}/api/test/token`)).json()) as { token: string };
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript(([key, value]) => { localStorage.setItem(key, value); }, [SETTINGS_KEY, JSON.stringify(SETTINGS)] as const);
    await page.goto(`${BASE}/#token=${token}`);
    // The cold open honors "press any key"; Shift skips it without typing.
    await until("the cold open to finish", async () => {
      if (await visible(page, "#prompt-line")) return true;
      await page.keyboard.press("Shift");
      return false;
    }, 30_000);
    await shellPrompt(page);

    // 1. The shell, with the disk list.
    await type(page, "disks");
    await sleep(300);
    await shot(page, "01-terminal.png");

    // 2. Number Crunch: let the enemies wander in first.
    await type(page, "play 1");
    await until("Number Crunch", async () => (await text(page, "#game-status")).includes("hearts left"));
    await sleep(2500);
    await shot(page, "02-number-crunch.png");
    await leaveCanvas(page);

    // 3. The Missing Directory, a few commands in.
    await type(page, "clear");
    await type(page, "play 2");
    for (const cmd of ["look", "read note.txt", "take lamp", "cd /archive", "look", "use lamp on index"]) await type(page, cmd);
    await sleep(300);
    await shot(page, "03-missing-directory.png");
    await page.keyboard.press("Escape");
    await shellPrompt(page);

    // 4. Crypt Runner, a few steps toward the first candle.
    await type(page, "play 3");
    await until("Crypt Runner", async () => (await text(page, "#game-status")).includes("Candles"));
    for (let i = 0; i < 5; i++) { await page.keyboard.press("ArrowRight"); await sleep(140); }
    await sleep(1200);
    await shot(page, "04-crypt-runner.png");
    await leaveCanvas(page);

    // 5. Something Below on BEGINNER, where creatures are labeled.
    await type(page, "difficulty beginner");
    await type(page, "play 4");
    await until("the decide phase", async () => (await text(page, "#game-status")).includes("selected."), 20_000);
    await page.keyboard.press("ArrowRight");
    await sleep(500);
    await shot(page, "05-something-below.png");
    await leaveCanvas(page);
    await type(page, "difficulty standard");

    // 6. A scare, mid-reveal.
    await type(page, "clear");
    await scareShown(page, "terminal_face", 1600, "06-scare.png");

    // 7. Lab decay at the peak haunt level (presentation only), with text on screen.
    await type(page, "clear");
    await type(page, "disks");
    await page.evaluate(`import("/experience.js").then((m) => m.applyHaunt(5))`);
    await sleep(2200);
    await shot(page, "07-haunt-decay.png");

    // 8. The behind-monitor set-piece (a peak-haunt scare in the game): the camera
    // has pulled back and the figure is standing beside the monitor.
    await scareShown(page, "behind_monitor", 2300, "08-behind-monitor.png");

    console.log(`capture: wrote screenshots to ${outDir}`);
  } finally {
    await browser.close();
    server.kill();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error("capture failed:", e); process.exit(1); });
