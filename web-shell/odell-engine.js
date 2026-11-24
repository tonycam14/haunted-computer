// Something Below (Odell Lake) - pure, deterministic engine.
//
// Scoring follows the published table for MECC's Odell Lake (1986). Art, code
// and text are original. You are one of six fish species, and each encounter
// presents a lake creature. You pick one of FIVE actions -
//   EAT, CHASE (away), IGNORE, SHALLOW (escape), DEEP (escape)
// - and the outcome comes from the species x creature x action scoring table.
// A cell is a point value (+20/+15/+10/+3/0/-3/-5) or "end" (you are killed).
// There is a ~10% "unprecedented event" chance, as in the published rules. If
// the timer runs out with no choice, it counts as IGNORE. After every five moves
// you become a different species.
//
// The HOLLOW II haunt overlay sits on top: any harmful outcome feeds the shape
// below (the lurker), which rises. A strongly positive outcome lets it settle.
// You win by surviving `encountersToSurvive` encounters; you fail on an "end"
// cell OR when the lurker reaches `lurkerMax`. Either failure triggers deep_mouth.
import { SeededRng } from "./game-core.js";

export const ACTIONS = ["eat", "chase", "ignore", "shallow", "deep"];

export function createOdellRun(content, opts = {}) {
  const seed = (opts.seed ?? 1) >>> 0;
  const rng = new SeededRng(seed);
  // Scoring mode assigns the species randomly (per the published rules). A caller may force one.
  const species = opts.speciesId
    ? content.species.find((s) => s.id === opts.speciesId)
    : content.species[rng.nextInt(0, content.species.length - 1)];

  const s = {
    content, seed, rng,
    species,
    score: 0,
    lurker: 0,                 // 0 = quiet; grows toward lurkerMax
    encounter: 0,
    needed: content.encountersToSurvive,
    status: "playing",         // playing | won | failed
    message: `You are a ${species.name}.`,
    current: null,             // { id, ...creatureData }
    lastOutcome: null,         // for the renderer: {action, points, end, good}
    caughtBy: null,
  };
  nextCreature(s);
  return s;
}

// The creatures this species can actually meet are the columns present in its
// matrix row (keeps encounters ecologically valid).
function creaturePool(s) {
  return Object.keys(s.content.matrix[s.species.id]);
}

function nextCreature(s) {
  const pool = creaturePool(s);
  let id = pool[s.rng.nextInt(0, pool.length - 1)];
  if (s.current && pool.length > 1) {
    let guard = 0;
    while (id === s.current.id && guard++ < 8) id = pool[s.rng.nextInt(0, pool.length - 1)];
  }
  s.current = { id, ...s.content.creatures[id] };
}

export function actionLabel(content, action) {
  return content.actionLabels[action] ?? action.toUpperCase();
}

export function lurkerDescription(s) {
  const stages = s.content.lurkerStages;
  return stages[Math.min(stages.length - 1, s.lurker)];
}

// Creatures that cannot attack. If one of these "kills" you (only possible
// through an unprecedented event), the shape below is what takes you.
const HARMLESS = new Set(["animal_plankton", "insects_larvae", "mass_of_algae", "bottom_organisms"]);

// Food that may secretly be an angler's bait (a fly, or a baited chub).
const BAIT = new Set(["insects_larvae", "chub"]);

function outcomeLine(s, action, cell, creatureId) {
  const t = s.content.outcomeText;
  if (cell === "end") {
    if (action === "eat" && BAIT.has(creatureId)) return t.hooked;   // only reachable via an unprecedented event
    if (HARMLESS.has(creatureId)) return t.taken;                    // the shape below
    return action === "eat" ? t.end_eat : t.end_generic;
  }
  // +10/+15/+20 are the "right" reads; 0..+9 neither helps nor hurts (the same
  // split as the good/neutral/bad events in choose()).
  const grade = cell >= 10 ? "good" : cell >= 0 ? "neutral" : "bad";
  return t[`${action}_${grade}`] ?? (grade === "good" ? "A good choice." : grade === "neutral" ? "It makes no difference." : "A poor choice.");
}

/**
 * Resolves one decision. Returns events for the renderer/sound.
 * action: one of ACTIONS (caller lowercases). Invalid input is a no-op.
 */
export function choose(s, action) {
  if (s.status !== "playing") return [];
  if (!ACTIONS.includes(action)) { s.message = "Choose EAT, CHASE, IGNORE, SHALLOW or DEEP."; return [{ type: "invalid" }]; }

  const row = s.content.matrix[s.species.id][s.current.id];
  let cell = row[action];
  const events = [];

  // ~10% unprecedented event: the lake does something it never has. We model it
  // as flipping this resolution's sign/severity, as the published rules' "different
  // outcome" - a safe choice may bite, or a doomed one may spare you.
  let unprecedented = false, reprieve = false;
  if (s.rng.next() < s.content.unprecedentedChance) {
    unprecedented = true;
    if (cell === "end") { cell = 5; reprieve = true; }                 // a reprieve
    else if (typeof cell === "number") cell = cell >= 10 ? -5 : "end"; // or a surprise
  }

  s.encounter += 1;
  const isEnd = cell === "end";
  const points = isEnd ? 0 : cell;
  const good = !isEnd && points >= 10;
  s.lastOutcome = { action, points, end: isEnd, good, unprecedented, reprieve };

  if (!isEnd) s.score = Math.max(0, s.score + points);
  const creatureId = s.current.id;
  s.message = (unprecedented ? s.content.outcomeText.unprecedented + " " : "") + outcomeLine(s, action, cell, creatureId);
  events.push({ type: isEnd ? "end" : good ? "good" : points < 0 ? "bad" : "neutral", action, points });

  // Haunt overlay: harm feeds the shape below; a strong read settles it.
  if (isEnd || points < 0) { s.lurker += 1; events.push({ type: "lurker_grow", stage: s.lurker }); }
  else if (good && s.lurker > 0) { s.lurker -= 1; events.push({ type: "lurker_recede" }); }

  // End conditions.
  if (isEnd || s.lurker >= s.content.lurkerMax) {
    s.status = "failed";
    s.caughtBy = isEnd ? "killed" : "lurker";
    if (!isEnd) s.message += " " + s.content.outcomeText.taken;
    events.push({ type: "caught" }, { type: "failed" });
    return events;
  }
  if (s.encounter >= s.needed) {
    s.status = "won";
    events.push({ type: "won" });
    return events;
  }
  // Every N moves you become a different species (published rules), then meet a
  // creature from the new species' food chain.
  if (s.encounter % s.content.speciesSwitchEvery === 0) {
    const others = s.content.species.filter((sp) => sp.id !== s.species.id);
    s.species = others[s.rng.nextInt(0, others.length - 1)];
    events.push({ type: "species_change", to: s.species.id });
  }
  nextCreature(s);
  return events;
}

/**
 * The timer ran out with no choice made. Per the published rules this counts as IGNORE.
 */
export function timeOut(s) {
  if (s.status !== "playing") return [];
  const events = choose(s, "ignore");
  s.message = "You hesitate. " + s.message;
  return [{ type: "timeout" }, ...events];
}

/**
 * Maps a resolved outcome to the animation scripts that act it out, in order.
 * Pure, so the presentation contract is testable without a canvas.
 *   consume | bite_fail | drive_off | chase_fail | pass | escape_up | escape_down
 *   killed | killed_up | killed_down | hooked | reprieve | taken_below
 */
export function outcomeScript(outcome, creatureId, caughtBy = null) {
  if (outcome.end) {
    if (outcome.action === "eat" && BAIT.has(creatureId)) return ["hooked"];
    if (HARMLESS.has(creatureId)) return ["taken_below"];
    if (outcome.action === "shallow") return ["killed_up"];
    if (outcome.action === "deep") return ["killed_down"];
    return ["killed"];
  }
  if (outcome.reprieve) return ["reprieve"];
  const byAction = {
    eat: outcome.points >= 0 ? "consume" : "bite_fail",
    chase: outcome.points >= 10 ? "drive_off" : "chase_fail",
    ignore: "pass",
    shallow: "escape_up",
    deep: "escape_down",
  };
  const steps = [byAction[outcome.action]];
  if (caughtBy === "lurker") steps.push("taken_below");   // the shape below reached you
  return steps;
}

export function bestAction(s) {
  // For a HINT/step mode: the highest-scoring action for the current matchup.
  const row = s.content.matrix[s.species.id][s.current.id];
  let best = "ignore", bestVal = -Infinity;
  for (const a of ACTIONS) {
    const v = row[a] === "end" ? -100 : row[a];
    if (v > bestVal) { bestVal = v; best = a; }
  }
  return best;
}

export function progress(s) {
  return { encounter: s.encounter, needed: s.needed, lurker: s.lurker, lurkerMax: s.content.lurkerMax, score: s.score };
}

// ---------- persistence ----------
export function snapshot(s) {
  const { content: _c, rng: _r, ...rest } = s;
  const copy = JSON.parse(JSON.stringify(rest));
  copy.rngState = s.rng.state;
  copy.schemaVersion = 2;
  return copy;
}

export function restore(content, snap) {
  const s = { ...JSON.parse(JSON.stringify(snap)), content };
  s.rng = new SeededRng(0); s.rng.state = snap.rngState;
  s.species = content.species.find((sp) => sp.id === snap.species?.id) ?? content.species[0];
  s.current = snap.current ? { ...content.creatures[snap.current.id], ...snap.current } : null;
  delete s.rngState; delete s.schemaVersion;
  return s;
}
