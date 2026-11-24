// The Missing Directory - in-game command parser (pure; no DOM, no OS access).
//
// This is a reducer over the shipped JSON map. It NEVER executes a shell, reads a
// real file, launches a process, or touches the network. Only the allowlisted
// commands run; anything else gets a helpful parser message.
//
// Integrity: invalid grammar and exploration never cost integrity. Only the
// explicitly marked hazards do (wrong record code, the VOID, the corrupted file),
// and each warns on first selection and needs a repeat to proceed. A warning
// arms only the very next command: anything but the exact repeat disarms it.

export const ALIASES = {
  LS: "DIR", CAT: "READ", OPEN: "READ", GET: "TAKE", GRAB: "TAKE",
  INV: "INVENTORY", I: "INVENTORY", "?": "HELP", QUIT: "EXIT",
};

export function createTerminalState(content) {
  return {
    cwd: content.start, inventory: [], codes: [], integrity: content.integrity,
    completed: false, failed: false, hintsUsed: 0, hintStep: null, armedHazards: [],
  };
}

const up = (s) => String(s).toUpperCase();

function visibleObjects(content, state) {
  const dir = content.directories[state.cwd];
  return [...(dir ? dir.objects : []), ...state.inventory];
}

function resolveObject(content, state, token) {
  const t = up(token);
  for (const id of visibleObjects(content, state)) {
    const o = content.objects[id];
    if (o && (up(o.id) === t || o.aliases.some((a) => up(a) === t))) return id;
  }
  return null;
}

// `armed` holds the arm key the PREVIOUS command left behind (runCommand clears
// state.armedHazards before every command, so a warning lasts one command).
function hazard(content, state, hazardKey, armId, armed) {
  const hz = content.hazards[hazardKey];
  if (!armed.includes(armId)) {
    state.armedHazards = [armId];
    return { output: `WARNING: ${hz.description} Repeat the command to proceed.` };
  }
  state.integrity = Math.max(0, state.integrity - hz.integrityCost);
  if (state.integrity === 0) state.failed = true;
  return { output: `${hz.description} Integrity ${state.integrity}/${content.integrity}.`, integrityLost: true };
}

function nextStep(content, state) {
  for (const step of content.puzzle) {
    if (step.grantsCode && state.codes.includes(step.grantsCode)) continue;
    if (step.grantsItem && state.inventory.includes(step.grantsItem)) continue;
    if (step.completesDisk && state.completed) continue;
    return step;
  }
  return null;
}

function applyStep(state, step) {
  if (step.grantsItem) state.inventory.push(step.grantsItem);
  if (step.grantsCode) state.codes.push(step.grantsCode);
  if (step.completesDisk) state.completed = true;
  return { output: step.reveals, progressed: true };
}

export function runCommand(content, state, input) {
  if (state.failed || state.completed) {
    return { output: state.completed ? "The disk is whole. Nothing more to do." : "The terminal is dead." };
  }
  const parts = input.trim().split(/\s+/);
  if (!parts[0]) return { output: "" };   // a blank line is not a command; an armed warning stays
  const armed = state.armedHazards ?? [];
  state.armedHazards = [];                // only the exact repeat, right now, re-arms or fires
  const cmd = ALIASES[up(parts[0])] || up(parts[0]);
  const args = parts.slice(1);
  if (!content.allowedCommands.includes(cmd)) {
    return { output: `Unknown command '${parts[0]}'. Type HELP for the command list.` };
  }

  switch (cmd) {
    case "HELP":
      return { output: `Commands: ${content.allowedCommands.join(", ")}.\nAliases: LS=DIR  CAT/OPEN=READ  GET/GRAB=TAKE  INV/I=INVENTORY  ?=HELP  QUIT=EXIT\nUSE <item or code> ON <object>.  TAB completes names.` };
    case "LOOK":
      return { output: content.directories[state.cwd]?.description || "Nothing here." };
    case "DIR": {
      const dir = content.directories[state.cwd];
      const subs = Object.keys(content.directories).filter((d) => d !== "/" && d !== state.cwd && d.lastIndexOf("/") === 0);
      return { output: `${state.cwd}\n  dirs: ${subs.join("  ") || "(none)"}\n  objs: ${dir.objects.join("  ") || "(none)"}` };
    }
    case "CD": {
      if (!args[0]) return { output: "CD where? Try: CD /ARCHIVE" };
      let t = args[0] === ".." ? "/" : "/" + up(args[0].replace(/^\//, ""));
      if (t === "/") t = "/";
      if (!content.directories[t]) return { output: `No such directory: ${args[0]}` };
      state.cwd = t;
      return { output: `Now in ${t}.` };
    }
    case "READ": {
      if (!args[0]) return { output: "READ what?" };
      const id = resolveObject(content, state, args[0]);
      if (!id) return { output: `No such object: ${args[0]}` };
      const o = content.objects[id];
      if (o.hazard) return hazard(content, state, o.hazardKey || "voidUse", `read:${id}`, armed);
      return { output: o.readable && o.readText ? o.readText : o.description };
    }
    case "TAKE": {
      if (!args[0]) return { output: "TAKE what?" };
      const id = resolveObject(content, state, args[0]);
      if (!id) return { output: `No such object: ${args[0]}` };
      const o = content.objects[id];
      if (!o.takeable) return { output: `You cannot take the ${o.id}.` };
      if (state.inventory.includes(id)) return { output: `You already have the ${o.id}.` };
      state.inventory.push(id);
      return { output: `Taken: ${o.id}.`, progressed: true };
    }
    case "INVENTORY":
      return { output: `Items: ${state.inventory.join(", ") || "(none)"}. Codes: ${state.codes.join(", ") || "(none)"}.` };
    case "STATUS":
      return { output: `Integrity ${state.integrity}/${content.integrity}. Location ${state.cwd}.` };
    case "HINT": {
      // Follows progress: the hints of the next unsolved step, escalating from
      // place, to object, to the exact action. Never alters the ending.
      const step = nextStep(content, state);
      if (!step) return { output: "The disk is whole." };
      // Snapshots from before per-step hints only ever used the first step's hints.
      if ((state.hintStep ?? content.puzzle[0].step) !== step.step) state.hintsUsed = 0;
      state.hintStep = step.step;
      const h = Math.min(state.hintsUsed, step.hints.length - 1);
      state.hintsUsed = Math.min(state.hintsUsed + 1, step.hints.length);
      return { output: step.hints[h] };
    }
    case "EXIT":
      state.failed = true; state.exited = true;
      return { output: "Leaving the terminal." };
    case "USE":
      return handleUse(content, state, args, armed);
  }
  return { output: `Unknown command '${parts[0]}'.` };
}

function handleUse(content, state, args, armed) {
  const onIdx = args.findIndex((a) => up(a) === "ON");
  const left = onIdx >= 0 ? args.slice(0, onIdx) : args.slice(0, 1);
  const right = onIdx >= 0 ? args[onIdx + 1] : args[1];
  if (!left.length || !right) return { output: "USE what on what? Try: USE LAMP ON INDEX" };

  const targetId = resolveObject(content, state, right);
  if (!targetId) return { output: `No such target: ${right}` };
  const target = content.objects[targetId];
  if (target.hazard) return hazard(content, state, target.hazardKey || "voidUse", `use:${targetId}`, armed);

  const step = nextStep(content, state);
  if (!step) return { output: "The disk is already whole." };

  // A code may be typed the way the clue shows it ("3 1 4") or joined ("314").
  if (left.every((t) => /^\d+$/.test(t))) {
    const code = left.join("");
    if (step.code && step.target === targetId && code === step.code) return applyStep(state, step);
    const known = content.puzzle.find((p) => p.code === code);
    if (known) {
      // The right code at the wrong time is never punished.
      if (known.target !== targetId) return { output: "That code does nothing here." };
      const solved = content.puzzle.indexOf(known) < content.puzzle.indexOf(step);
      return { output: solved ? "That lock is already open." : "The keypad stays dark. Something else must come first." };
    }
    const isKeypad = content.puzzle.some((p) => p.code && p.target === targetId);
    // Armed per code: only repeating the same wrong code costs integrity.
    if (isKeypad) return hazard(content, state, "wrongCode", `wrongcode:${targetId}:${code}`, armed);
    return { output: "That code does nothing here." };
  }
  const itemId = resolveObject(content, state, left[0]);
  if (!itemId || !state.inventory.includes(itemId)) return { output: `You need to TAKE the ${left[0]} first.` };
  if (step.item === itemId && step.target === targetId) return applyStep(state, step);
  return { output: `Using the ${itemId} on the ${targetId} does nothing.` };
}

// Tab completion: command names for the first word, then visible names/directories.
export function complete(content, state, head, word) {
  const w = up(word);
  const first = head.trim() === "";
  const pool = first
    ? [...content.allowedCommands, ...Object.keys(ALIASES)]
    : [...visibleObjects(content, state), ...Object.keys(content.directories), "ON"];
  const seen = new Set();
  return pool.filter((p) => up(p).startsWith(w) && !seen.has(p) && seen.add(p));
}
