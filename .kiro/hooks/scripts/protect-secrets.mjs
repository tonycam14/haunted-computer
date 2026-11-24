// PreToolUse guard for the Kiro hooks in ../protect-secrets.json.
//
// Reads the hook payload (JSON) on stdin and exits 2 with a reason on stderr when
// the tool call would write, copy, move or delete a file that may hold secrets:
// .env and .env.* (except .env.example), *.key, *.pem, and credentials files.
// Exit 0 allows the call. Reading such files is not blocked here.
//
//   node .kiro/hooks/scripts/protect-secrets.mjs fs      file-writing tools
//   node .kiro/hooks/scripts/protect-secrets.mjs shell   execute_bash
//
// A payload that is not JSON is allowed (fail-open), so a format change in the
// IDE cannot block every tool call; tests/hooks.test.ts covers the known shapes.
import { basename } from "node:path";

export function isSecretPath(p) {
  if (typeof p !== "string" || p === "") return false;
  const name = basename(p.replace(/^["']|["']$/g, ""));
  if (name === ".env.example") return false;
  if (/^\.env(\..+)?$/.test(name)) return true;
  if (/\.(key|pem)$/i.test(name)) return true;
  return name === "credentials" || name === "credentials.json";
}

/** Every string value in the tool input whose key names a path or file. */
export function pathsIn(toolInput) {
  const out = [];
  const walk = (v, key) => {
    if (typeof v === "string") { if (/path|file|target/i.test(key)) out.push(v); return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, key)); return; }
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(toolInput, "");
  return out;
}

const WRITE_VERBS = new Set(["tee", "cp", "mv", "rm", "truncate", "dd", "install", "ln", "shred", "unlink", "touch"]);
const unquote = (t) => t.replace(/^["']+|["']+$/g, "");

/** True when a shell command writes to, copies, moves or deletes a secret file. */
export function shellTouchesSecret(command) {
  if (typeof command !== "string") return false;
  for (const segment of command.split(/\|\||&&|[|;&\n]/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean).map(unquote);
    // Redirections: "> .env", ">.env", ">> x.pem", "2> .env".
    for (let i = 0; i < tokens.length; i++) {
      const m = /^\d*>>?(.*)$/.exec(tokens[i]);
      if (!m) continue;
      const target = m[1] || tokens[i + 1];
      if (isSecretPath(unquote(target ?? ""))) return true;
    }
    // Skip env assignments and sudo to find the verb.
    let v = 0;
    while (v < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[v]) || tokens[v] === "sudo")) v++;
    const verb = basename(tokens[v] ?? "");
    const args = tokens.slice(v + 1);
    const inPlace = (verb === "sed" || verb === "perl") && args.some((a) => /^-[a-zA-Z]*i/.test(a));
    if ((WRITE_VERBS.has(verb) || inPlace) && args.some((a) => isSecretPath(a.replace(/^of=/, "")))) return true;
  }
  return false;
}

async function main() {
  const mode = process.argv[2];
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let payload;
  try { payload = JSON.parse(raw); } catch { process.exit(0); }
  const input = payload?.tool_input ?? payload?.toolInput ?? payload?.input ?? {};
  const blocked = mode === "shell"
    ? shellTouchesSecret(input.command ?? input.cmd ?? "")
    : pathsIn(input).some(isSecretPath);
  if (blocked) {
    process.stderr.write(
      "Blocked: this would change a file that may hold secrets (.env, .key, .pem, credentials). " +
      "Bedrock keys stay in process memory or in the gitignored .env, which only the user edits. " +
      "Ask the user to make this change.\n",
    );
    process.exit(2);
  }
  process.exit(0);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
