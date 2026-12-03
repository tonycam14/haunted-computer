import { test, expect, type Page } from "@playwright/test";
// Keyboard journeys through the GitHub Pages build (pages-dist): static files
// under /haunted-computer/ and no backend. Every /api call is answered in the
// page by web-shell/local-api.js, and progress lives in localStorage. Each test
// gets a fresh browser context, so a fresh, empty storage.
//
// Same rules as journey.spec.ts: real keystrokes, waits on visible state, no
// fixed sleeps except the scare's documented 400 ms skip guard.
const SETTINGS_KEY = "hollow2.settings.v1";
const LAB_KEY = "hollow2.lab.v1";
const RETURNING = { onboarded: true, reducedMotion: true, muted: true };

const prompt = (page: Page) => page.locator("#prompt-line");
const echo = (page: Page) => page.locator("#input-echo");
const ps1 = (page: Page) => page.locator("#ps1");
const output = (page: Page) => page.locator("#output");
const canvas = (page: Page) => page.locator("#game-canvas");
const gameStatus = (page: Page) => page.locator("#game-status");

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
/** Seeds storage keys only if absent, so a reload keeps whatever the game wrote. */
async function seed(page: Page, entries: Record<string, unknown>) {
  await page.addInitScript((pairs) => {
    for (const [k, v] of pairs) if (!localStorage.getItem(k)) localStorage.setItem(k, v);
  }, Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)] as [string, string]));
}
/** Waits past the cold open ("press any key"; Shift skips it without typing). */
async function waitForPrompt(page: Page) {
  await expect.poll(async () => {
    if (await prompt(page).isVisible()) return true;
    await page.keyboard.press("Shift");
    return false;
  }, { timeout: 20_000, intervals: [200] }).toBe(true);
}
async function bootToShell(page: Page) {
  await seed(page, { [SETTINGS_KEY]: RETURNING });
  await page.goto("./");
  await waitForPrompt(page);
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
  await ready(page);
}
const storedHaunt = (page: Page) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "{}").profile?.hauntLevel ?? 0, LAB_KEY);

test("boots with no backend: no console errors, no CSP violations, no request off the page's origin", async ({ page, baseURL }) => {
  const errors: string[] = [];
  const offOrigin: string[] = [];
  const origin = new URL(baseURL!).origin;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol !== "data:" && (u.origin !== origin || u.pathname.includes("/api/"))) offOrigin.push(r.url());
  });
  await page.addInitScript(() => {
    (window as any).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as any).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await bootToShell(page);
  await type(page, "status");
  await expect(output(page)).toContainText("MODE OFFLINE");
  await expect(output(page)).toContainText("Data: this browser's local storage");
  for (const disk of ["1", "3", "4"]) {
    await type(page, `play ${disk}`);
    await expect(canvas(page)).toBeVisible();
    await expect(gameStatus(page)).not.toHaveText("", { timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(gameStatus(page)).toContainText("Paused");
    await page.keyboard.press("q");
    await expect(canvas(page)).toBeHidden();
    await expect(ps1(page)).toHaveText("HOLLOW:\\>");
  }
  expect(await page.evaluate(() => (window as any).__csp)).toEqual([]);
  expect(offOrigin).toEqual([]);
  expect(errors.join("\n")).toBe("");
});

test("first boot asks four questions (no Bedrock mode), and SETUP says live flavor is desktop-only", async ({ page }) => {
  await seed(page, { [SETTINGS_KEY]: { reducedMotion: true, muted: true } });
  await page.goto("./");
  await waitForPrompt(page);
  await expect(ps1(page)).toContainText("Scare intensity?");
  for (const answer of ["mild", "y", "n", "0"]) await type(page, answer);
  await expect(output(page)).toContainText("Saved.");
  await expect(output(page)).not.toContainText("Bedrock flavor >");
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
  await type(page, "setup");
  await expect(output(page)).toContainText("only in the downloadable version");
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
});

test("a failed run plays one scare, and the higher haunt level survives a reload", async ({ page }) => {
  await bootToShell(page);
  expect(await storedHaunt(page)).toBe(0);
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
  expect(await storedHaunt(page)).toBe(1);

  await page.reload();
  await waitForPrompt(page);
  await type(page, "status");
  await expect(output(page)).toContainText("HAUNT 1/5");
  await expect(output(page)).not.toContainText("session has ended");
});

test("a saved run resumes after a reload", async ({ page }) => {
  await bootToShell(page);
  await type(page, "play 2");
  await type(page, "take lamp");
  await type(page, "cd /archive");
  await expect(ps1(page)).toContainText("/ARCHIVE");
  await page.keyboard.press("Escape");            // saves and leaves
  await expect(ps1(page)).toHaveText("HOLLOW:\\>");
  await expect(output(page)).toContainText(/ejected|Progress saved/);

  await page.reload();
  await waitForPrompt(page);
  await type(page, "resume 2");
  await expect(output(page)).toContainText("Resuming your saved session");
  await expect(ps1(page)).toContainText("/ARCHIVE");
  await type(page, "inventory");
  await expect(output(page)).toContainText("LAMP");
});

test("RESET STORY clears the haunt kept in this browser", async ({ page }) => {
  await seed(page, {
    [LAB_KEY]: { v: 1, seq: 0, profile: { hauntLevel: 3, recentScares: [], fragments: [], lastFullScareAt: 0, consecutiveFailures: 0, witnessed: [] }, runs: {}, events: {}, scores: [] },
  });
  await bootToShell(page);
  await type(page, "status");
  await expect(output(page)).toContainText("HAUNT 3/5");
  await type(page, "reset");
  await type(page, "story");
  await type(page, "yes");
  await expect(output(page)).toContainText("The haunting recedes.");
  expect(await storedHaunt(page)).toBe(0);
  await type(page, "status");
  await expect(output(page)).toContainText("HAUNT 0/5");
});
