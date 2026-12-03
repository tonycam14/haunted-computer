/**
 * serve-static - serves a built Pages site on 127.0.0.1, for local preview and
 * for the browser-build e2e journeys.
 *
 * The site is mounted under a sub-path (default /haunted-computer/), the way
 * GitHub Pages serves a project site, so a root-absolute URL fails here as well
 * as in production. Responses are no-store. Only files inside the site folder
 * are ever read.
 *
 * Usage:  tsx tools/serve-static.ts [dir=pages-dist] [--port 4319] [--base /haunted-computer/]
 */
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
const siteRoot = resolve(positional[0] ?? "pages-dist");
const port = Number(arg("--port", "4319"));
let base = arg("--base", "/haunted-computer/");
if (!base.startsWith("/")) base = `/${base}`;
if (!base.endsWith("/")) base = `${base}/`;

const server = createServer((req, res) => {
  const send = (code: number, text: string, headers: Record<string, string> = {}) => {
    res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers });
    res.end(req.method === "HEAD" ? undefined : text);
  };
  if (req.method !== "GET" && req.method !== "HEAD") return send(405, "method not allowed", { Allow: "GET, HEAD" });
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
  } catch {
    return send(400, "bad request");
  }
  if (pathname === base.slice(0, -1)) return send(301, "moved", { Location: base });
  if (!pathname.startsWith(base)) return send(404, "not found");
  let rel = pathname.slice(base.length);
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  const file = resolve(join(siteRoot, rel));
  if (file !== siteRoot && !file.startsWith(siteRoot + sep)) return send(404, "not found");
  let size: number;
  try {
    const st = statSync(file);
    if (!st.isFile()) return send(404, "not found");
    size = st.size;
  } catch {
    return send(404, "not found");
  }
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Content-Length": String(size),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`serve-static: http://127.0.0.1:${port}${base} -> ${siteRoot}`);
});
