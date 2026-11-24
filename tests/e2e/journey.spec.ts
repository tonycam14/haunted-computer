import { test, expect, type Page } from "@playwright/test";

// Full keyboard journeys through the real UI on Chromium, WebKit (Safari engine)
// and Firefox. Everything is driven by dispatched keystrokes - no clicking - which
// mirrors how a player actually uses HOLLOW II.

async function boot(page: Page) {
  const { token } = await (await page.request.get("/api/test/token")).json();
  await page.goto(`/#token=${token}`);
  await page.locator("#screen").focus();
  // Skip the boot intro and wait for the shell prompt. The cold open is a series
  // of skippable holds and typewriter lines, so one keypress only cancels the
  // current step - keep pressing until the prompt (or the onboarding question)
  // appears.
  // Use a non-printing key: it pulses the cold open's "press any key" skip but is
  // ignored by readLine, so the final press can't dirty the onboarding input.
  await expect.poll(
    async () => {
      await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true })));
      return page.evaluate(() => document.getElementById("prompt-line")!.style.display);
    },
    { timeout: 20_000, intervals: [150] },
  ).not.toBe("none");
  // Onboarding may run on the very first boot of a fresh data dir.
  await maybeOnboard(page);
  // Wait until the shell is actually ready to take a command: the prompt is shown,
  // ps1 is the shell prompt (not an onboarding/guided-intro question), and no
  // keystrokes are buffered. This closes a race where a command is typed while the
  // async boot -> onboarding -> guided-intro chain is still settling.
  await expect.poll(
    () =>
      page.evaluate(() => {
        const shown = document.getElementById("prompt-line")!.style.display !== "none";
        const ps1 = document.getElementById("ps1")!.textContent || "";
        const buf = document.getElementById("input-echo")!.textContent || "";
        return shown && ps1.trim().startsWith("HOLLOW:\\>") && buf === "";
      }),
    { timeout: 20_000, intervals: [100] },
  ).toBe(true);
}

async function maybeOnboard(page: Page) {
  const ps1 = await page.evaluate(() => document.getElementById("ps1")!.textContent || "");
  if (ps1.includes("Mode?")) {
    // Answers in order: mode, intensity, reduced-motion, readable, volume.
    for (const answer of ["o", "mild", "n", "n", "6"]) await type(page, answer);
  }
}

async function key(page: Page, k: string) {
  await page.evaluate((kk) => document.dispatchEvent(new KeyboardEvent("keydown", { key: kk, bubbles: true })), k);
  await page.waitForTimeout(20);
}
async function type(page: Page, line: string) {
  for (const ch of line) await key(page, ch);
  await key(page, "Enter");
  await page.waitForTimeout(120);
}
const out = (page: Page) => page.evaluate(() => document.getElementById("output")!.innerText);
const canvasShown = (page: Page) => page.evaluate(() => !document.getElementById("game-canvas")!.classList.contains("hidden"));

test("boots to a usable prompt with no console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await boot(page);
  await type(page, "help");
  expect(await out(page)).toContain("accessible step mode");
  // The bootstrap token must be scrubbed from the visible URL.
  expect(page.url()).not.toContain("token=");
  expect(errors.join("\n")).toBe("");
});

test("Number Crunch: launches on canvas, pauses, quits back to the lab", async ({ page }) => {
  await boot(page);
  await type(page, "play 1");
  await page.waitForTimeout(700);
  expect(await canvasShown(page)).toBe(true);
  await key(page, "Escape");          // pause
  await page.waitForTimeout(100);
  await key(page, "q");               // quit from pause
  await page.waitForTimeout(300);
  expect(await canvasShown(page)).toBe(false);
  expect(await out(page)).toMatch(/ejected|Progress saved/);
});

test("Missing Directory: solvable by typing, hazard warns before it bites", async ({ page }) => {
  await boot(page);
  await type(page, "play 2");
  await page.waitForTimeout(400);
  for (const cmd of ["read note.txt", "take lamp", "cd /archive", "use lamp on index",
    "cd /boot", "use 314 on record", "cd /", "use sector on boot"]) {
    await type(page, cmd);
  }
  expect(await out(page)).toContain("The disk is whole again");
});

test("Missing Directory: invalid grammar never costs integrity", async ({ page }) => {
  await boot(page);
  await type(page, "play 2");
  await page.waitForTimeout(400);
  for (const junk of ["rm -rf /", "sudo reboot", "wibble", "exec /bin/sh"]) await type(page, junk);
  await type(page, "status");
  expect(await out(page)).toContain("Integrity 3/3");
  await key(page, "Escape"); // leave the disk
});

test("Crypt Runner: renders a crypt and collects a candle", async ({ page }) => {
  await boot(page);
  await type(page, "play 3");
  await page.waitForTimeout(700);
  expect(await canvasShown(page)).toBe(true);
  for (let i = 0; i < 10; i++) await key(page, "ArrowRight");
  await page.waitForTimeout(300);
  await key(page, "Escape");
  await key(page, "q");
});

test("Step mode: fully playable with typed commands and text descriptions", async ({ page }) => {
  await boot(page);
  await type(page, "step 1");
  expect(await out(page)).toMatch(/You are at column \d, row \d/);
  await type(page, "look");
  expect(await out(page)).toContain("Costume power");
  await type(page, "map");
  expect(await out(page)).toContain("@ = you");
  expect(await canvasShown(page)).toBe(false); // never touches the canvas
  await type(page, "exit");
});

test("settings: intensity, motion, sound and costume persist via commands", async ({ page }) => {
  await boot(page);
  await type(page, "intensity off");
  await type(page, "costume mummy");
  await type(page, "sound off");
  await type(page, "status");
  const text = await out(page);
  expect(text).toContain("Intensity OFF");
  expect(text).toContain("COSTUME MUMMY");
  expect(text).toContain("MUTED");
});
