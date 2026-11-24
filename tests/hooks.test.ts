import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
// @ts-expect-error - plain ESM helper with no type declarations
import { isSecretPath, shellTouchesSecret, pathsIn } from "../.kiro/hooks/scripts/protect-secrets.mjs";

// The protect-secrets PreToolUse hooks: secret files are blocked (exit 2),
// everything else, including .env.example and reading, is allowed (exit 0).
const SCRIPT = ".kiro/hooks/scripts/protect-secrets.mjs";
const runHook = (mode: "fs" | "shell", payload: unknown) =>
  spawnSync("node", [SCRIPT, mode], { input: typeof payload === "string" ? payload : JSON.stringify(payload) }).status;

describe("protect-secrets hook", () => {
  it("recognizes secret paths and leaves ordinary files alone", () => {
    for (const p of ["/r/.env", "/r/.env.local", "/r/.env.production", ".env", "certs/site.pem", "id.KEY", "/r/aws/credentials", "c/credentials.json"]) {
      expect(isSecretPath(p), p).toBe(true);
    }
    for (const p of ["/r/.env.example", "web-shell/app.js", "server/config.ts", "README.md", "tests/env.test.ts", "web-shell/keyboard.js", "/r/environment.md", ""]) {
      expect(isSecretPath(p), p).toBe(false);
    }
  });

  it("finds paths in nested tool input without reading file contents", () => {
    expect(pathsIn({ path: "a.ts", text: "never commit .env" })).toEqual(["a.ts"]);
    expect(pathsIn({ files: [{ filePath: "x/.env" }] })).toEqual(["x/.env"]);
  });

  it("blocks shell commands that write, copy, move or delete secret files", () => {
    for (const c of [
      "echo KEY=1 > .env", "printf x >> .env.local", "echo x 2>.env", "cp a.txt .env", "mv tmp .env", "rm -f .env",
      "sed -i '' s/a/b/ .env", "cat foo | tee server.pem", "sudo tee /etc/x.key", "touch .env.production", "dd if=/dev/zero of=.env",
    ]) {
      expect(shellTouchesSecret(c), c).toBe(true);
    }
  });

  it("allows reading and unrelated shell commands", () => {
    for (const c of [
      "cat .env.example", "cp .env.example /tmp/x", "git check-ignore -v .env", "grep -n env server/config.ts",
      "npx vitest run > /tmp/out.log", "ls -a", "test -f .env && echo yes", "npm run build:server 2>&1 | tail -3",
      "sed -n 1,5p server/config.ts", "rm -rf /tmp/hcl-e2e-data",
    ]) {
      expect(shellTouchesSecret(c), c).toBe(false);
    }
  });

  it("exits 2 to block and 0 to allow, and fails open on a malformed payload", () => {
    expect(runHook("fs", { tool_name: "fs_write", tool_input: { path: "/r/.env", text: "x" } })).toBe(2);
    expect(runHook("fs", { tool_name: "str_replace", tool_input: { path: "/r/web-shell/app.js" } })).toBe(0);
    expect(runHook("fs", { tool_name: "fs_write", tool_input: { path: "/r/.env.example" } })).toBe(0);
    expect(runHook("shell", { tool_name: "execute_bash", tool_input: { command: "echo k > .env" } })).toBe(2);
    expect(runHook("shell", { tool_name: "execute_bash", tool_input: { command: "npx vitest run" } })).toBe(0);
    expect(runHook("fs", "not json")).toBe(0);
  });

  it("is wired to the documented hook format (timeout at hook level, anchored matchers)", () => {
    const cfg = JSON.parse(readFileSync(".kiro/hooks/protect-secrets.json", "utf8"));
    for (const h of cfg.hooks) {
      expect(h.trigger).toBe("PreToolUse");
      expect(h.matcher.startsWith("^") && h.matcher.endsWith("$")).toBe(true);
      expect(typeof h.timeout).toBe("number");
      expect(h.action.timeout).toBeUndefined();
      expect(h.action.command).toContain(SCRIPT);
    }
  });
});
