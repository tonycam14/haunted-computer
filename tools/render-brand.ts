/**
 * render-brand - renders the logo SVGs in assets/brand/ to PNG with headless
 * Chromium, so the PNGs never drift from their SVG sources.
 *
 * Usage:  npm run brand
 * Output: assets/brand/icon-1024.png, logo-1200x800.png (README),
 *         logo-2400x1600.png (3:2, also suitable as a Devpost thumbnail).
 */
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "brand");
const jobs = [
  { svg: "icon.svg", width: 512, height: 512, scale: 2, out: "icon-1024.png" },
  { svg: "logo.svg", width: 1200, height: 800, scale: 1, out: "logo-1200x800.png" },
  { svg: "logo.svg", width: 1200, height: 800, scale: 2, out: "logo-2400x1600.png" },
];

async function main() {
  const browser = await chromium.launch();
  try {
    for (const job of jobs) {
      const svg = readFileSync(join(dir, job.svg), "utf8");
      const page = await browser.newPage({ viewport: { width: job.width, height: job.height }, deviceScaleFactor: job.scale });
      await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
      await page.locator("svg").first().screenshot({ path: join(dir, job.out), omitBackground: true });
      await page.close();
      console.log(`brand: ${job.out}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error("render-brand failed:", e); process.exit(1); });
