/**
 * build-pages - builds the browser-only version of HOLLOW II for GitHub Pages.
 *
 * Pages serves static files only, so this build runs with no backend: the meta
 * tag `hollow-runtime=browser` makes web-shell/core.js answer every /api call in
 * the page (web-shell/local-api.js) and keep progress in browser storage. There
 * is no session token, no Bedrock and no credential anywhere in the output.
 *
 * Usage:  npm run build:pages            (writes pages-dist/)
 *         PAGES_OUT=dir npm run build:pages
 *
 * Output:
 *   index.html       runtime + build meta tags and a strict Content-Security-Policy
 *                    (same-origin scripts, styles and connections only)
 *   *.js, styles.css the web shell; every module URL carries ?v=<build id>, so a
 *                    new deploy never mixes with modules Pages' cache still holds
 *   content/*.json   game content, validated by the server's zod schemas
 *   .nojekyll        serve the files as they are
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadAllContent, type LoadedContent } from "../server/content/loader.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_SHELL = join(root, "web-shell");
/** Written into every build so a rebuild only ever deletes its own output. */
export const MARKER = ".hollow-pages-build";

export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** The content files the browser runtime fetches, keyed by local-api.js CONTENT_FILES ids. */
export function contentFiles(c: LoadedContent): Record<string, unknown> {
  return {
    "number-crunch": c.numberCrunch,
    "missing-directory": c.missingDirectory,
    "crypt-runner": c.cryptRunner,
    "odell-lake": c.odellLake,
    persona: c.persona,
    scares: c.scares,
  };
}

// Relative module specifiers: `from "./x.js"`, `import "./x.js"`, `import("./x.js")`.
const MODULE_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.\/[A-Za-z0-9_-]+\.js)\2/g;
const ROOT_ABSOLUTE_IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']\//;

export function versionImports(source: string, buildId: string): string {
  return source.replace(MODULE_SPECIFIER, (_m, head: string, q: string, spec: string) => `${head}${q}${spec}?v=${buildId}${q}`);
}

function prepareOutDir(outDir: string): void {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    if (!existsSync(join(outDir, MARKER))) {
      throw new Error(`build-pages: ${outDir} is not empty and is not a previous build; refusing to delete it`);
    }
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(join(outDir, "content"), { recursive: true });
}

export interface PagesBuild {
  outDir: string;
  buildId: string;
  files: string[];
}

export function buildPages(outDir: string): PagesBuild {
  const shellFiles = readdirSync(WEB_SHELL).filter((f) => /\.(js|css|html)$/.test(f)).sort();
  const sources = new Map(shellFiles.map((f) => [f, readFileSync(join(WEB_SHELL, f), "utf8")]));
  const content = contentFiles(loadAllContent());   // throws if any content fails its schema

  for (const [f, src] of sources) {
    if (f.endsWith(".js") && ROOT_ABSOLUTE_IMPORT.test(src)) {
      throw new Error(`build-pages: ${f} has a root-absolute import; Pages serves the site under a sub-path`);
    }
  }

  // The build id is a hash of everything shipped: same input, same id.
  const hash = createHash("sha256");
  for (const [f, src] of sources) hash.update(`${f}\0${src}\0`);
  for (const [id, c] of Object.entries(content)) hash.update(`${id}\0${JSON.stringify(c)}\0`);
  const buildId = hash.digest("hex").slice(0, 12);

  prepareOutDir(outDir);
  const files: string[] = [];
  const out = (rel: string, data: string) => {
    writeFileSync(join(outDir, rel), data);
    files.push(rel);
  };

  for (const [f, src] of sources) {
    if (f === "index.html") continue;
    out(f, f.endsWith(".js") ? versionImports(src, buildId) : src);
  }

  const html = sources.get("index.html");
  if (!html) throw new Error("build-pages: web-shell/index.html is missing");
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
    `<meta name="hollow-runtime" content="browser" />`,
    `<meta name="hollow-build" content="${buildId}" />`,
    `<meta name="description" content="A haunted classroom computer, four original disks, and a lonely Caretaker who asks you to stay. Keyboard only." />`,
  ].map((l) => `    ${l}`).join("\n");
  const page = html
    .replace(/(<meta charset="UTF-8" \/>)/, `$1\n${head}`)
    .replace('href="styles.css"', `href="styles.css?v=${buildId}"`)
    .replace('src="app.js"', `src="app.js?v=${buildId}"`);
  if (!page.includes(`app.js?v=${buildId}`) || !page.includes("hollow-runtime")) {
    throw new Error("build-pages: index.html did not have the expected script, style or charset tags");
  }
  out("index.html", page);

  for (const [id, c] of Object.entries(content)) out(`content/${id}.json`, JSON.stringify(c));
  out(".nojekyll", "");
  out(MARKER, "Generated by tools/build-pages.ts. Safe to delete.\n");
  return { outDir, buildId, files: files.sort() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outDir = resolve(process.env.PAGES_OUT ?? join(root, "pages-dist"));
  const b = buildPages(outDir);
  console.log(`build-pages: ${b.files.length} files, build ${b.buildId} -> ${b.outDir}`);
}
