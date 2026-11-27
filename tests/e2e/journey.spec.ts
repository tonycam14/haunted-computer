import { test, expect, type Page } from "@playwright/test";

// Full keyboard journeys through the real UI on Chromium, WebKit (Safari engine)
// and Firefox. Everything is driven by real keystrokes (page.keyboard) - no
// clicking - which mirrors how a player uses HOLLOW II.
//
// Determinism: every typed line waits until the terminal is accepting input
// (prompt shown, input buffer empty), and the typed text is checked in the echo
// before Enter, so no keystroke can be dropped silently. Assertions wait on
// visible state instead of fixed sleeps.

const SETTINGS_KEY = "hollow2.settings.v1";
// A returning, onboarded player with reduced motion (short cold open, static
// scares) and sound off. Seeded only if absent, so a reload keeps changes.
const RETURNING = { onboarded: true, reducedMotion: true, muted: true };

async function token(page: Page): Promise<string> {
  const res = await page.request.get("/api/test/token");
  expect(res.status(), `test token route: ${await res.text()}`).toBe(200);
  return (await res.json()).token;
}

const prompt = (page: Page) => page.locator("#prompt-line");
const echo = (page: Page) => page.locator("#input-echo");
const ps1 = (page: Page) => page.locator("#ps1");
const output = (page: Page) => page.locator("#output");
const canvas = (page: Page) => page.locator("#game-canvas");
const gameStatus = (page: Page) => page.locator("#game-status");

/** Waits until a typed line would be accepted: prompt shown, nothing buffered. */
async function ready(page: Page) {
  await expect(prompt(page)).toBeVisible();
  await expect(echo(page)).toHaveText("");
}

async function type(page: Page, line: string) {
  await ready(page);
  await page.keyboard.type(line);
  await expect(echo(page)).toHaveText(line);
  await page.keyboard.press("Enter");
}

async function boot(page: Page, { seed = RETURNING as Record<string, unknown> | null } = {}) {
  if (seed) {
    await page.addInitScript(([key, value]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    }, [SETTINGS_KEY, JSON.stringify(seed)] as const);
  }
  await page.goto(`/#token=${await token(page)}`);
  // The cold open honors "press any key". Shift skips it without typing anything.
  await expect.poll(async () => {
    if (await prompt(page).isVisible()) return true;
    await page.keyboard.press("Shift");
    return false;
  }, { timeout: 20_000, intervals: [200] }).toBe(true);
}

/** Boot to the shell prompt (HOLLOW:\>) for an onboarded player. */
async function bootToShell(page: Page) {
  await boot(page);
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
  await ready(page);
}

async function profile(page: Page) {
  const res = await page.request.get("/api/profile", { headers: { "x-session-token": await token(page) } });
  expect(res.ok()).toBe(true);
  return res.json();
}

test("boots to a usable prompt with no console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await bootToShell(page);
  await type(page, "help");
  await expect(output(page)).toContainText("accessible step mode");
  // The bootstrap token must be scrubbed from the visible URL.
  expect(page.url()).not.toContain("token=");
  expect(errors.join("\n")).toBe("");
});

test("first boot: onboarding asks five questions, then the guided intro takes HELP", async ({ page }) => {
  await boot(page, { seed: { reducedMotion: true, muted: true } });
  await expect(ps1(page)).toContainText("Mode?");
  // Mode, scare intensity, reduced motion, readable text, volume.
  for (const answer of ["o", "mild", "y", "n", "0"]) await type(page, answer);
  await expect(output(page)).toContainText("Saved.");
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
  await type(page, "help");
  await expect(output(page)).toContainText("accessible step mode");
  const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "{}"), SETTINGS_KEY);
  expect(saved).toMatchObject({ onboarded: true, intensity: "mild" });
});

test("Number Crunch: launches on canvas, pauses, quits back to the lab", async ({ page }) => {
  await bootToShell(page);
  await type(page, "play 1");
  await expect(canvas(page)).toBeVisible();
  await expect(gameStatus(page)).toContainText("hearts left");
  await page.keyboard.press("Escape");
  await expect(gameStatus(page)).toContainText("Paused");
  await page.keyboard.press("q");
  await expect(canvas(page)).toBeHidden();
  await expect(output(page)).toContainText(/ejected|Progress saved/);
});

test("Missing Directory: solvable by typing, including the code as the clue shows it", async ({ page }) => {
  await bootToShell(page);
  await type(page, "play 2");
  for (const cmd of ["read note.txt", "take lamp", "cd /archive", "use lamp on index",
    "cd /boot", "use 3 1 4 on record", "cd /", "use sector on boot"]) {
    await type(page, cmd);
  }
  await expect(output(page)).toContainText("The disk is whole again");
  await expect(output(page)).toContainText("DISK COMPLETE");
});

test("Missing Directory: a hazard warns first, and only an immediate repeat bites", async ({ page }) => {
  await bootToShell(page);
  await type(page, "play 2");
  await type(page, "cd /archive");
  await type(page, "read corrupt.dat");
  await expect(output(page)).toContainText("WARNING");
  await type(page, "status");                     // any other command disarms the warning
  await expect(output(page)).toContainText("Integrity 3/3");
  await type(page, "read corrupt.dat");           // warns again, still no cost
  await type(page, "status");
  await expect(output(page)).not.toContainText("Integrity 2/3");
  await type(page, "read corrupt.dat");
  await type(page, "read corrupt.dat");           // the immediate repeat costs one
  await expect(output(page)).toContainText("Integrity 2/3");
  await page.keyboard.press("Escape");            // leave the disk
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
});

test("Missing Directory: invalid grammar never costs integrity", async ({ page }) => {
  await bootToShell(page);
  await type(page, "play 2");
  for (const junk of ["rm -rf /", "sudo reboot", "wibble", "exec /bin/sh"]) await type(page, junk);
  await type(page, "status");
  await expect(output(page)).toContainText("Integrity 3/3");
  await page.keyboard.press("Escape");
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
});

test("Crypt Runner: renders a crypt and collects a candle", async ({ page }) => {
  await bootToShell(page);
  await type(page, "play 3");
  await expect(canvas(page)).toBeVisible();
  await expect(gameStatus(page)).toContainText("Candles 0 of");
  // Map 1 spawns at the left of the top row; its first candle is nine steps right.
  for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowRight");
  await expect(gameStatus(page)).toContainText("Candles 1 of");
  await page.keyboard.press("Escape");
  await page.keyboard.press("q");
  await expect(canvas(page)).toBeHidden();
});

test("Something Below (disk 4): the menu box moves by keyboard, pauses and quits", async ({ page }) => {
  await bootToShell(page);
  await type(page, "play 4");
  await expect(canvas(page)).toBeVisible();
  await expect(gameStatus(page)).toContainText("Eat selected.", { timeout: 15_000 });
  await page.keyboard.press("ArrowRight");
  await expect(gameStatus(page)).toContainText("Chase away selected.");
  await page.keyboard.press("ArrowDown");
  await expect(gameStatus(page)).toContainText("escape selected.");
  await page.keyboard.press("Escape");
  await expect(gameStatus(page)).toContainText("Paused");
  await page.keyboard.press("q");
  await expect(canvas(page)).toBeHidden();
  await expect(output(page)).toContainText(/ejected|Progress saved/);
});

test("a failed run plays exactly one scare, Esc reaches the aftermath, haunt rises by one", async ({ page }) => {
  await bootToShell(page);
  const before = (await profile(page)).hauntLevel as number;
  await type(page, "play 2");
  await type(page, "cd /archive");
  for (let i = 0; i < 3; i++) {                   // three bites of the corrupted file
    await type(page, "read corrupt.dat");
    await type(page, "read corrupt.dat");
  }
  const scare = page.locator("#scare");
  await expect(scare).toBeVisible();
  await page.waitForTimeout(500);                 // skips are ignored for the first 400 ms
  await page.keyboard.press("Escape");
  await expect(scare).toBeHidden();
  await expect(output(page)).toContainText("RETRY to try again");
  const after = (await profile(page)).hauntLevel as number;
  expect(after).toBe(Math.min(5, before + 1));
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
});

/** A saved run whose ending was shown but never reached the server. */
async function seedEndedRun(page: Page, gameId: string, state: Record<string, unknown>) {
  const headers = { "x-session-token": await token(page) };
  const run = await page.request.post("/api/runs", { headers, data: { gameId, seed: 1, contentVersion: 1 } });
  expect(run.status()).toBe(200);
  const { runId } = await run.json();
  const snap = await page.request.put(`/api/runs/${runId}/snapshot`, {
    headers, data: { expectedRevision: 0, schemaVersion: 1, logicalTick: 0, phase: "playing", state },
  });
  expect(snap.status()).toBe(200);
}

/** Records whether the scare overlay is ever shown from now on. */
async function watchScares(page: Page) {
  await page.evaluate(() => {
    const el = document.getElementById("scare")!;
    (window as any).__scareSeen = false;
    new MutationObserver(() => { if (!el.classList.contains("hidden")) (window as any).__scareSeen = true; })
      .observe(el, { attributes: true, attributeFilter: ["class"] });
  });
}

test("resuming a run that already ended in a loss counts it once and plays no second scare", async ({ page }) => {
  await bootToShell(page);
  await seedEndedRun(page, "missing-directory", {
    cwd: "/ARCHIVE", inventory: [], codes: [], integrity: 0, completed: false, failed: true,
    hintsUsed: 0, hintStep: null, armedHazards: [],
  });
  const before = (await profile(page)).hauntLevel as number;
  await watchScares(page);
  await type(page, "resume 2");
  await expect(output(page)).toContainText("already ended in a loss");
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
  expect(await page.evaluate(() => (window as any).__scareSeen)).toBe(false);
  expect((await profile(page)).hauntLevel).toBe(Math.min(5, before + 1));
  // The run is closed now: nothing left to resume, and no second penalty.
  await type(page, "resume 2");
  await expect(output(page)).toContainText("No saved run on that disk");
  expect((await profile(page)).hauntLevel).toBe(Math.min(5, before + 1));
});

test("resuming a run that was already won records its fragment and plays nothing", async ({ page }) => {
  await bootToShell(page);
  await seedEndedRun(page, "odell-lake", { status: "won", score: 42 });
  await watchScares(page);
  await type(page, "resume 4");
  await expect(output(page)).toContainText("already complete");
  await expect(canvas(page)).toBeHidden();
  expect(await page.evaluate(() => (window as any).__scareSeen)).toBe(false);
  expect((await profile(page)).fragments).toContain("frag-odell-lake");
});

test("Step mode: fully playable with typed commands and text descriptions", async ({ page }) => {
  await bootToShell(page);
  await type(page, "step 1");
  await expect(output(page)).toContainText(/You are at column \d, row \d/);
  await type(page, "look");
  await expect(output(page)).toContainText("Costume power");
  await type(page, "map");
  await expect(output(page)).toContainText("@ = you");
  await expect(canvas(page)).toBeHidden();       // never touches the canvas
  await type(page, "exit");
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
});

test("settings: intensity, costume and sound persist across a reload", async ({ page }) => {
  await bootToShell(page);
  await type(page, "intensity off");
  await type(page, "costume mummy");
  await type(page, "sound off");
  // A reload loses the in-memory session, so come back through a fresh link.
  await page.goto(`/?again=1#token=${await token(page)}`);
  await expect.poll(async () => {
    if (await prompt(page).isVisible()) return true;
    await page.keyboard.press("Shift");
    return false;
  }, { timeout: 20_000, intervals: [200] }).toBe(true);
  await type(page, "status");
  await expect(output(page)).toContainText("Intensity OFF");
  await expect(output(page)).toContainText("COSTUME MUMMY");
  await expect(output(page)).toContainText("MUTED");
});

test("a plain reload says the session ended instead of 'backend offline'", async ({ page }) => {
  await bootToShell(page);
  await page.reload();
  await expect.poll(async () => {
    if (await prompt(page).isVisible()) return true;
    await page.keyboard.press("Shift");
    return false;
  }, { timeout: 20_000, intervals: [200] }).toBe(true);
  await expect(output(page)).toContainText("This session has ended");
  await expect(output(page)).not.toContainText("backend offline");
});

// The monitor must fit the window and the terminal must read like a terminal:
// text from the top, prompt inside the screen and above the brand plate, the
// game canvas inside the screen. Short windows matter most (Safari used to size
// the screen from an unclamped height and push the prompt off the bottom).
for (const [w, h] of [[1024, 672], [1280, 560], [800, 600]]) {
  test(`layout fits a ${w}x${h} window: text from the top, prompt and canvas inside the screen`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await bootToShell(page);
    const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
    const [bezel, screen, prompt, brand] = await Promise.all(["#bezel", "#screen", "#prompt-line", "#brand"].map(box));
    const firstLine = await box("#output > div:first-child");
    expect(bezel.y).toBeGreaterThanOrEqual(0);
    expect(bezel.y + bezel.height).toBeLessThanOrEqual(h + 0.5);
    expect(screen.y).toBeGreaterThanOrEqual(bezel.y);
    expect(screen.y + screen.height).toBeLessThanOrEqual(bezel.y + bezel.height + 0.5);
    expect(prompt.y + prompt.height).toBeLessThanOrEqual(screen.y + screen.height + 0.5);
    expect(prompt.y + prompt.height).toBeLessThanOrEqual(brand.y + 0.5);
    expect(firstLine.y - screen.y).toBeLessThan(screen.height * 0.15);   // starts near the top
    await type(page, "play 1");
    await expect(canvas(page)).toBeVisible();
    const c = await box("#game-canvas");
    expect(c.y).toBeGreaterThanOrEqual(screen.y - 0.5);
    expect(c.y + c.height).toBeLessThanOrEqual(screen.y + screen.height + 0.5);
    await page.keyboard.press("Escape");
    await page.keyboard.press("q");
    await expect(canvas(page)).toBeHidden();
  });
}
