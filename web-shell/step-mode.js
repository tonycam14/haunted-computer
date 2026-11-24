// Accessible step mode for Number Crunch and Crypt Runner (pure, no DOM).
//
// For players who cannot use the real-time canvas. Each typed command advances
// ONE logical player step, then the deterministic enemies take exactly one step
// interval. Everything is described in plain text (position, the four nearby
// cells, enemies, goals), so it works with a screen reader or a braille display.
// Step-mode runs are recorded with score mode "step", separate from real time.
import { tileDisplay, tileMatchesRule, ruleLabel } from "./game-core.js";
import * as CE from "./crunch-engine.js";
import * as CR from "./crypt-engine.js";

const ENEMY_NAMES = { sheet_ghost: "Sheet Ghost", pumpkin_stalker: "Pumpkin Stalker", bandage_beast: "Bandage Beast" };

const DIRS = {
  N: [0, -1], NORTH: [0, -1], UP: [0, -1], U: [0, -1],
  S: [0, 1], SOUTH: [0, 1], DOWN: [0, 1], D: [0, 1],
  E: [1, 0], EAST: [1, 0], RIGHT: [1, 0], R: [1, 0],
  W: [-1, 0], WEST: [-1, 0], LEFT: [-1, 0], L: [-1, 0],
};

export const STEP_COMMANDS = {
  crunch: ["N", "S", "E", "W", "EAT", "POWER", "WAIT", "LOOK", "MAP", "HELP", "EXIT"],
  crypt: ["N", "S", "E", "W", "WAIT", "LOOK", "MAP", "HELP", "EXIT"],
};

const pos = (x, y) => `column ${x + 1}, row ${y + 1}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Speaks an expression tile naturally: "3*4" -> "3 times 4". */
export function spokenTile(tile) {
  if (!tile || !tile.value) return "empty";
  return tileDisplay(tile).replace(/\*/g, " times ").replace(/(\d)-(\d)/g, "$1 minus $2").replace(/\+/g, " plus ");
}

function direction(dx, dy) {
  const ns = dy < 0 ? "north" : dy > 0 ? "south" : "";
  const ew = dx > 0 ? "east" : dx < 0 ? "west" : "";
  return ns && ew ? `${ns}-${ew}` : ns || ew || "here";
}

// ============================================================================
// Number Crunch
// ============================================================================

export function describeCrunch(s) {
  const lines = [];
  const left = CE.remainingValid(s);
  lines.push(`Stage ${s.stageIndex + 1} of 3. ${ruleLabel(s.rule)}. ${plural(left, "answer")} left. Hearts ${s.hearts}. Score ${s.score}.`);
  const here = s.board.tiles[s.player.y * CE.COLS + s.player.x];
  lines.push(`You are at ${pos(s.player.x, s.player.y)}, on ${spokenTile(here)}.`);

  const near = [];
  for (const [name, [dx, dy]] of [["North", [0, -1]], ["East", [1, 0]], ["South", [0, 1]], ["West", [-1, 0]]]) {
    const x = s.player.x + dx, y = s.player.y + dy;
    if (x < 0 || y < 0 || x >= CE.COLS || y >= CE.ROWS) { near.push(`${name}: edge`); continue; }
    let d = spokenTile(s.board.tiles[y * CE.COLS + x]);
    if (CE.isHighlighting(s) && s.board.tiles[y * CE.COLS + x].value && tileMatchesRule(s.board.tiles[y * CE.COLS + x].value, s.rule)) d += " (glowing: valid)";
    const en = s.enemies.find((e) => e.x === x && e.y === y);
    if (en) d += `, ${ENEMY_NAMES[en.type]} here`;
    if (s.traps.some((t) => t.x === x && t.y === y)) d += ", your trap";
    near.push(`${name}: ${d}`);
  }
  lines.push(near.join(". ") + ".");

  for (const e of s.enemies) {
    const dist = Math.abs(e.x - s.player.x) + Math.abs(e.y - s.player.y);
    let line = `${ENEMY_NAMES[e.type]}: ${plural(dist, "step")} away, ${direction(e.x - s.player.x, e.y - s.player.y)}, at ${pos(e.x, e.y)}.`;
    if (e.telegraph) line += " It is about to move toward you.";
    lines.push(line);
  }
  for (const m of s.mutating) {
    lines.push(`Warning: the Bandage Beast is about to rewrite the tile at ${pos(m.cell % CE.COLS, Math.floor(m.cell / CE.COLS))}.`);
  }
  if (CE.isHighlighting(s)) {
    const glow = [];
    s.board.tiles.forEach((t, i) => { if (t.value && tileMatchesRule(t.value, s.rule)) glow.push(pos(i % CE.COLS, Math.floor(i / CE.COLS))); });
    lines.push(`The pumpkin reveals valid tiles at: ${glow.join("; ")}.`);
  }
  const power = CE.abilityStatus(s);
  lines.push(`Costume power (POWER): ${s.costume} ${power === "READY" ? "ready" : power === "USED" ? "used this stage" : `recharging, ${power}`}.`);
  if (CE.isImmune(s)) lines.push("You are briefly protected.");
  if (CE.isPhasing(s)) lines.push("You are out of phase: the next enemy touch passes through you.");
  return lines;
}

export function mapCrunch(s) {
  const rows = [];
  for (let y = 0; y < CE.ROWS; y++) {
    let row = "";
    for (let x = 0; x < CE.COLS; x++) {
      if (s.player.x === x && s.player.y === y) { row += "  @  "; continue; }
      const en = s.enemies.find((e) => e.x === x && e.y === y);
      if (en) { row += "  &  "; continue; }
      const t = s.board.tiles[y * CE.COLS + x];
      row += (t.value ? tileDisplay(t) : ".").padStart(4).padEnd(5);
    }
    rows.push(row);
  }
  return [...rows, "@ = you, & = enemy, . = empty"];
}

// The engines advance in whole 100 ms ticks. Round each step UP to whole ticks so
// an enemy scheduled inside the window always gets its move (one step per command).
const wholeTicks = (ms, tick) => Math.ceil(ms / tick) * tick;
export function crunchStepMs(s) {
  return wholeTicks(CE.ENEMY_INTERVAL[s.difficulty] ?? CE.ENEMY_INTERVAL.standard, CE.TICK_MS);
}
export const CRYPT_STEP_MS = wholeTicks(CR.ENEMY_STEP_MS, CR.TICK_MS);

/** One player action, then one deterministic enemy step interval. */
export function stepCrunch(s, action) {
  if (s.status !== "playing") return [];
  const stageBefore = s.stageIndex;
  let ev = [];
  if (action.type === "move") ev = CE.move(s, action.dx, action.dy);
  else if (action.type === "eat") ev = CE.eat(s);
  else if (action.type === "power") ev = CE.useAbility(s);
  // A stage clear resets the board; enemies do not get a free step on the new board.
  if (s.status === "playing" && s.stageIndex === stageBefore) ev.push(...CE.tick(s, crunchStepMs(s)));
  return ev;
}

// ============================================================================
// Crypt Runner
// ============================================================================

const isSolid = (c) => c === "#";
const isLadder = (c) => c === "H";
const MODE_WORDS = { patrol: "patrolling", warn: "has SEEN you", chase: "is CHASING you" };

function cryptMove(s, dx, dy) {
  const { x, y } = s.player;
  if (dx !== 0) {
    if (isSolid(CR.cell(s, x + dx, y))) return "wall";
    return CR.supported(s, x + dx, y) ? "open floor" : "a drop";
  }
  if (dy < 0) return isLadder(CR.cell(s, x, y)) && isLadder(CR.cell(s, x, y - 1)) ? "ladder up" : "no way up";
  const below = CR.cell(s, x, y + 1);
  if (isLadder(below)) return "ladder down";
  if (!isSolid(below)) return "a drop";
  return "solid floor";
}

function offset(dx, dy) {
  const parts = [];
  if (dx) parts.push(`${Math.abs(dx)} ${dx > 0 ? "right" : "left"}`);
  if (dy) parts.push(`${Math.abs(dy)} ${dy > 0 ? "down" : "up"}`);
  return parts.join(", ") || "right here";
}

export function describeCrypt(s) {
  const lines = [];
  lines.push(`Crypt ${s.mapIndex + 1} of ${s.content.maps.length}. Candles ${s.collected} of ${s.required}. Hearts ${s.hearts}. Score ${s.score}.`);
  lines.push(`You are at ${pos(s.player.x, s.player.y)}${isLadder(CR.cell(s, s.player.x, s.player.y)) ? ", on a ladder" : ""}.`);
  lines.push(`Up (N): ${cryptMove(s, 0, -1)}. Down (S): ${cryptMove(s, 0, 1)}. Left (W): ${cryptMove(s, -1, 0)}. Right (E): ${cryptMove(s, 1, 0)}.`);

  if (s.candles.length) {
    const near = [...s.candles].sort((a, b) =>
      (Math.abs(a.x - s.player.x) + Math.abs(a.y - s.player.y)) - (Math.abs(b.x - s.player.x) + Math.abs(b.y - s.player.y)))[0];
    lines.push(`Nearest candle: ${offset(near.x - s.player.x, near.y - s.player.y)}.`);
  }
  const sealed = s.collected < s.required;
  lines.push(`Exit (${sealed ? "sealed until all candles are lit" : "open"}): ${offset(s.exit.x - s.player.x, s.exit.y - s.player.y)}.`);
  s.enemies.forEach((e, i) => {
    const same = CR.sameSegment(s, e) ? ", on your platform" : "";
    lines.push(`Skeleton ${i + 1} ${MODE_WORDS[e.mode] || e.mode}: ${offset(e.x - s.player.x, e.y - s.player.y)}${same}.`);
  });
  if (CR.isImmune(s)) lines.push("You are briefly protected.");
  return lines;
}

export function mapCrypt(s) {
  const rows = [];
  for (let y = 0; y < s.H; y++) {
    let row = "";
    for (let x = 0; x < s.W; x++) {
      if (s.player.x === x && s.player.y === y) row += "@";
      else if (s.enemies.some((e) => e.x === x && e.y === y)) row += "K";
      else if (s.candles.some((c) => c.x === x && c.y === y)) row += "C";
      else if (s.exit.x === x && s.exit.y === y) row += "X";
      else row += s.grid[y][x];
    }
    rows.push(row);
  }
  return [...rows, "@ you, K skeleton, C candle, X exit, H ladder, # wall"];
}

export function stepCrypt(s, action) {
  if (s.status !== "playing") return [];
  const mapBefore = s.mapIndex;
  let ev = [];
  if (action.type === "move") ev = CR.movePlayer(s, action.dx, action.dy);
  if (s.status === "playing" && s.mapIndex === mapBefore) ev.push(...CR.tick(s, CRYPT_STEP_MS));
  return ev;
}

// ============================================================================
// Command interpreter shared by both games
// ============================================================================

const HELP = {
  crunch: [
    "Step mode: each command is one step, then the enemies take one step.",
    "N S E W move.  EAT eats the tile you stand on.  POWER uses your costume power.",
    "WAIT lets the enemies move.  LOOK describes the board.  MAP prints the grid.  EXIT leaves.",
  ],
  crypt: [
    "Step mode: each command is one step, then the skeletons take one step.",
    "N climbs up a ladder, S climbs down or drops, E and W walk.  WAIT lets the skeletons move.",
    "LOOK describes your surroundings.  MAP prints the crypt.  EXIT leaves.",
  ],
};

/**
 * Runs one typed step-mode command.
 * @returns {{ lines: string[], events: object[], quit?: boolean }}
 */
export function runStepCommand(kind, s, raw) {
  const word = raw.trim().toUpperCase().split(/\s+/)[0] || "";
  const describe = kind === "crunch" ? describeCrunch : describeCrypt;
  const step = kind === "crunch" ? stepCrunch : stepCrypt;
  if (!word) return { lines: [], events: [] };
  if (word === "HELP" || word === "?") return { lines: HELP[kind], events: [] };
  if (word === "LOOK") return { lines: describe(s), events: [] };
  if (word === "MAP") return { lines: kind === "crunch" ? mapCrunch(s) : mapCrypt(s), events: [] };
  if (word === "EXIT" || word === "QUIT") return { lines: ["You step away. This step-mode run ends."], events: [], quit: true };

  let action = null;
  if (DIRS[word]) action = { type: "move", dx: DIRS[word][0], dy: DIRS[word][1] };
  else if (word === "WAIT" || word === "Z") action = { type: "wait" };
  else if (kind === "crunch" && (word === "EAT" || word === "X")) action = { type: "eat" };
  else if (kind === "crunch" && (word === "POWER" || word === "Q")) action = { type: "power" };
  if (!action) return { lines: [`Unknown step command '${word}'. Type HELP.`], events: [] };

  const before = { ...s.player };
  s.message = "";                       // only report what happened on THIS step
  const events = step(s, action);
  const lines = [];
  if (action.type === "move" && before.x === s.player.x && before.y === s.player.y && !events.some((e) => e.type === "hit" || e.type === "enemy_hit")) {
    lines.push("You can't move that way.");
  }
  if (s.message) lines.push(s.message);
  if (s.status === "playing") lines.push(...describe(s));
  return { lines, events };
}
