import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPages, contentFiles, CSP, MARKER, versionImports, type PagesBuild } from "../tools/build-pages.js";
import { loadAllContent } from "../server/content/loader.js";
// @ts-expect-error plain JS module shared with the browser
import { CONTENT_FILES } from "../web-shell/local-api.js";

// The GitHub Pages build: static files only, served under /haunted-computer/,
// with no backend, no token and no credential anywhere in it.
const tmp = mkdtempSync(join(tmpdir(), "haunted-pages-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let build: PagesBuild;
const read = (rel: string) => readFileSync(join(build.outDir, rel), "utf8");
beforeAll(() => { build = buildPages(join(tmp, "site")); });

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

describe("build-pages", () => {
  it("ships only the web shell, validated content and two marker files", () => {
    const shell = readdirSync("web-shell").filter((f) => /\.(js|css|html)$/.test(f));
    const content = CONTENT_FILES.map((id: string) => `content/${id}.json`);
    expect(build.files).toEqual([...shell, ...content, ".nojekyll", MARKER].sort());
    expect(build.files.some((f) => /\.ts$|server|\.env|\.pem|\.key/.test(f))).toBe(false);
  });

  it("marks the page as the browser runtime, with a strict same-origin CSP and no inline styles", () => {
    const html = read("index.html");
    expect(html).toContain('<meta name="hollow-runtime" content="browser" />');
    expect(html).toContain(`<meta name="hollow-build" content="${build.buildId}" />`);
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
    expect(CSP).toContain("connect-src 'self'");
    expect(CSP).not.toContain("unsafe");
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<link"));
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/(src|href)="\//);
    expect(html).toContain(`src="app.js?v=${build.buildId}"`);
  });

  it("versions every module import, and each one resolves to a shipped file", () => {
    for (const f of build.files.filter((x) => x.endsWith(".js"))) {
      for (const [, spec] of read(f).matchAll(SPECIFIER)) {
        expect(spec, `${f}: ${spec}`).toMatch(new RegExp(`^\\./[a-z0-9-]+\\.js\\?v=${build.buildId}$`));
        expect(existsSync(join(build.outDir, spec.slice(2).split("?")[0])), `${f}: ${spec}`).toBe(true);
      }
    }
  });

  it("writes content exactly as the server's schemas parse it", () => {
    const expected = contentFiles(loadAllContent());
    for (const [id, c] of Object.entries(expected)) expect(JSON.parse(read(`content/${id}.json`))).toEqual(c);
  });

  it("gives the same build id for the same input", () => {
    expect(buildPages(join(tmp, "again")).buildId).toBe(build.buildId);
  });

  it("refuses to clear a folder it did not build", () => {
    const other = join(tmp, "not-a-build");
    mkdirSync(other);
    writeFileSync(join(other, "keep.txt"), "mine");
    expect(() => buildPages(other)).toThrow(/refusing to delete/);
    expect(readFileSync(join(other, "keep.txt"), "utf8")).toBe("mine");
  });

  it("rewrites static and dynamic relative imports only", () => {
    const src = `import { a } from "./a.js";\nimport "./b.js";\nexport * from './c.js';\nconst d = import("./d.js");\nconst s = "./e.js";`;
    expect(versionImports(src, "X")).toBe(
      `import { a } from "./a.js?v=X";\nimport "./b.js?v=X";\nexport * from './c.js?v=X';\nconst d = import("./d.js?v=X");\nconst s = "./e.js";`,
    );
  });
});
