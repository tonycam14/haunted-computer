/**
 * package - builds a portable archive for THIS machine's OS/CPU.
 *
 * Spec section 12: native modules (better-sqlite3) must match the target
 * OS/CPU/runtime, so each platform is built on that platform. This script never
 * cross-builds; run it on Windows x64, macOS arm64 and macOS x64 separately.
 *
 * Steps:
 *  1. Download the OFFICIAL standalone Node.js for the same version as the build
 *     machine (Homebrew/distro builds link to system libraries and would not run on
 *     a clean machine) and verify it against nodejs.org's SHASUMS256.txt.
 *  2. Rebuild dist/ from source (so no stale or orphaned output ships), then
 *     stage the compiled server, content, web shell and package files.
 *  3. Install production dependencies with that official Node/npm, so native
 *     binaries match the bundled runtime exactly.
 *  4. Write the launcher, a dependency/license manifest and a README.
 *  5. Archive to build-artifacts/.
 *
 * Network is used at BUILD time only. Players need nothing installed.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync, statSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const nodeVersion = process.version; // e.g. v26.0.0, must match the ABI used for native deps
const platform = process.platform === "win32" ? "win" : process.platform;
const arch = process.arch;
const SUPPORTED = new Set(["darwin-arm64", "darwin-x64", "win-x64"]);
const target = `${platform}-${arch}`;
const name = `HauntedComputerLab-${pkg.version}-${target}`;
const outDir = join(root, "build-artifacts");
const stage = join(outDir, name);
const cache = join(outDir, ".node-cache");

function log(msg: string) { console.log(`package: ${msg}`); }
function fail(msg: string): never { console.error(`package: ERROR ${msg}`); process.exit(1); }

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) fail(`download failed ${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function officialNode(): Promise<string> {
  const ext = platform === "win" ? "zip" : "tar.gz";
  const file = `node-${nodeVersion}-${target}.${ext}`;
  const base = `https://nodejs.org/dist/${nodeVersion}`;
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, file);
  const sums = (await download(`${base}/SHASUMS256.txt`)).toString("utf8");
  const expected = sums.split("\n").find((l) => l.trim().endsWith(` ${file}`))?.split(/\s+/)[0];
  if (!expected) fail(`no checksum for ${file} in SHASUMS256.txt`);
  if (!existsSync(archive)) {
    log(`downloading official ${file}`);
    writeFileSync(archive, await download(`${base}/${file}`));
  }
  const actual = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (actual !== expected) { rmSync(archive); fail(`checksum mismatch for ${file}`); }
  log(`verified sha256 ${actual.slice(0, 16)}...`);

  const unpacked = join(cache, `node-${nodeVersion}-${target}`);
  if (!existsSync(unpacked)) {
    if (platform === "win") execFileSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -Path '${archive}' -DestinationPath '${cache}'`]);
    else execFileSync("tar", ["-xzf", archive, "-C", cache]);
  }
  return unpacked;
}

function licenseManifest(nodeModules: string) {
  const entries: Array<{ name: string; version: string; license: string }> = [];
  const visit = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const d of readdirSync(dir)) {
      if (d.startsWith(".")) continue;
      const p = join(dir, d);
      if (d.startsWith("@")) { visit(p); continue; }
      const pj = join(p, "package.json");
      if (existsSync(pj)) {
        const j = JSON.parse(readFileSync(pj, "utf8"));
        const lic = typeof j.license === "string" ? j.license : j.license?.type ?? "UNKNOWN";
        entries.push({ name: j.name ?? d, version: j.version ?? "?", license: lic });
      }
      visit(join(p, "node_modules"));
    }
  };
  visit(nodeModules);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return entries;
}

async function main() {
  if (!SUPPORTED.has(target)) fail(`unsupported target ${target}. Supported: ${[...SUPPORTED].join(", ")}`);
  // Always ship a fresh compile: a stale dist/ can hold files whose source is gone.
  log("rebuilding dist/ from source");
  rmSync(join(root, "dist"), { recursive: true, force: true });
  execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(root, "tsconfig.json")], {
    cwd: root, stdio: "inherit",
  });
  if (!existsSync(join(root, "dist", "server", "index.js"))) fail("build:server produced no dist/server/index.js");

  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  const nodeDir = await officialNode();
  const nodeBin = platform === "win" ? join(nodeDir, "node.exe") : join(nodeDir, "bin", "node");
  const npmCli = platform === "win"
    ? join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js")
    : join(nodeDir, "lib", "node_modules", "npm", "bin", "npm-cli.js");

  log("staging app files");
  for (const dir of ["dist", "content", "web-shell"]) cpSync(join(root, dir), join(stage, dir), { recursive: true });
  rmSync(join(stage, "dist", "tools"), { recursive: true, force: true });       // dev tooling is not shipped
  cpSync(join(root, "package.json"), join(stage, "package.json"));
  cpSync(join(root, "package-lock.json"), join(stage, "package-lock.json"));
  cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));

  log("installing production dependencies with the bundled Node");
  execFileSync(nodeBin, [npmCli, "ci", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts=false"], {
    cwd: stage, stdio: "inherit", env: { ...process.env, npm_config_update_notifier: "false" },
  });

  log("bundling Node runtime");
  const runtimeDir = join(stage, "runtime");
  mkdirSync(runtimeDir, { recursive: true });
  if (platform === "win") {
    cpSync(nodeBin, join(runtimeDir, "node.exe"));
  } else {
    cpSync(nodeBin, join(runtimeDir, "node"));
    chmodSync(join(runtimeDir, "node"), 0o755);
  }
  cpSync(join(nodeDir, "LICENSE"), join(runtimeDir, "NODE-LICENSE"));

  // Launchers stay in the foreground, print the URL and support Ctrl+C. They
  // clear developer/test switches (HAUNTED_LAB_E2E, a custom data dir or port)
  // so a player's shell environment cannot turn on test-only behavior.
  const devVars = ["HAUNTED_LAB_E2E", "HAUNTED_LAB_DATA_DIR", "HAUNTED_LAB_PORT", "HAUNTED_LAB_HOST", "HAUNTED_LAB_NO_BROWSER"];
  if (platform === "win") {
    writeFileSync(join(stage, "Start Haunted Lab.cmd"),
      '@echo off\r\nsetlocal\r\n' + devVars.map((v) => `set "${v}="\r\n`).join("") +
      'cd /d "%~dp0"\r\n"%~dp0runtime\\node.exe" "%~dp0dist\\server\\index.js"\r\npause\r\n');
  } else {
    const sh = join(stage, "Start Haunted Lab.command");
    writeFileSync(sh, `#!/bin/sh\nunset ${devVars.join(" ")}\ncd "$(dirname "$0")" || exit 1\nexec "./runtime/node" "./dist/server/index.js"\n`);
    chmodSync(sh, 0o755);
  }

  const deps = licenseManifest(join(stage, "node_modules"));
  writeFileSync(join(stage, "THIRD_PARTY_LICENSES.json"), JSON.stringify({
    target, node: nodeVersion, nodeLicense: "MIT (see runtime/NODE-LICENSE)", packages: deps,
  }, null, 2));

  writeFileSync(join(stage, "README.txt"), [
    "THE HAUNTED COMPUTER LAB",
    "",
    platform === "win" ? "Double-click 'Start Haunted Lab.cmd'." : "Double-click 'Start Haunted Lab.command' (or run it from Terminal).",
    "Your browser opens the game. Keep the launcher window open while you play.",
    "Stop with Ctrl+C in that window, or type QUIT in the game.",
    "",
    "Everything runs on this computer. No account and no internet are needed.",
    "Saves are kept in your user app-data folder (type STATUS in the game to see it).",
    "Optional AI flavor (Amazon Bedrock) needs your own key; type SETUP in the game.",
    "",
    "This build is not code-signed. macOS may ask you to allow it in",
    "System Settings > Privacy & Security; Windows SmartScreen may warn the first time.",
    "",
    "License: MIT (see LICENSE). Bundled software: THIRD_PARTY_LICENSES.json.",
    "Disk 4, Something Below, is a tribute to MECC's Odell Lake (1986). It follows",
    "that game's layout, actions and scoring table; its code, art and text are new.",
    "It is not affiliated with or endorsed by MECC or Odell Lake's rights holders.",
    "",
  ].join("\n"));

  // Verify the shipped native module loads under the BUNDLED runtime.
  log("verifying native modules load under the bundled runtime");
  execFileSync(join(runtimeDir, platform === "win" ? "node.exe" : "node"),
    ["-e", "const D=require('better-sqlite3');const d=new D(':memory:');d.exec('create table t(x)');console.log('sqlite ok')"],
    { cwd: stage, stdio: "inherit" });

  log("archiving");
  const archive = join(outDir, platform === "win" ? `${name}.zip` : `${name}.tar.gz`);
  rmSync(archive, { force: true });
  if (platform === "win") execFileSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${stage}' -DestinationPath '${archive}'`]);
  else execFileSync("tar", ["-czf", archive, "-C", outDir, name]);

  const mb = (statSync(archive).size / 1024 / 1024).toFixed(1);
  log(`done: ${archive} (${mb} MB, ${deps.length} packages)`);
}

main().catch((e) => fail(String(e?.stack ?? e)));
