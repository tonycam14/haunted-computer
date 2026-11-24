/**
 * Zod schemas for all shipped content JSON. Content is validated on load so a
 * malformed disk fails fast with a clear error rather than corrupting a run.
 * Spec section 4: "data-driven and validated on load".
 *
 * Every object schema is strict: an unknown field is an error, never silently
 * stripped (the API serves the parsed content, so a stripped field would vanish
 * from the browser without a trace). Cross-references inside a file are checked
 * with superRefine so a typo in an id fails here instead of mid-run.
 */
import { z } from "zod";
import { isMultiple, isPrime } from "../game/rules.js";
import { BOARD_CELLS } from "../game/board.js";

export const GAME_IDS = ["number-crunch", "missing-directory", "crypt-runner", "odell-lake"] as const;
export const GameIdEnum = z.enum(GAME_IDS);
export type GameId = z.infer<typeof GameIdEnum>;

/** A line the player reads at a glance (product rule: at most 90 characters). */
const Line = z.string().min(1).max(90);

function issue(ctx: z.RefinementCtx, path: Array<string | number>, message: string): void {
  ctx.addIssue({ code: "custom", path, message });
}

// --- Number Crunch ---

export const RuleSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("multiples"), k: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("primes") }),
  z.strictObject({ kind: z.literal("expression"), target: z.number().int() }),
]);

/** Tiles the generator may place: the board minus the 2 cells it keeps empty. */
export const BOARD_TILE_BUDGET = BOARD_CELLS - 2;

export const BoardConfigSchema = z
  .strictObject({
    minValid: z.number().int().min(1),
    maxValid: z.number().int().min(1),
    minInvalid: z.number().int().min(0),
    valueMin: z.number().int(),
    valueMax: z.number().int(),
  })
  .superRefine((b, ctx) => {
    if (b.minValid > b.maxValid) issue(ctx, ["maxValid"], `minValid (${b.minValid}) exceeds maxValid (${b.maxValid})`);
    if (b.valueMin > b.valueMax) issue(ctx, ["valueMax"], `valueMin (${b.valueMin}) exceeds valueMax (${b.valueMax})`);
    // The generator may draw up to maxValid valid tiles, so the guarantee needs
    // maxValid + minInvalid to fit; this also implies minValid + minInvalid fits.
    if (b.maxValid + b.minInvalid > BOARD_TILE_BUDGET) {
      issue(ctx, ["minInvalid"], `maxValid + minInvalid (${b.maxValid + b.minInvalid}) exceeds ${BOARD_TILE_BUDGET} tiles`);
    }
  });

export const EnemySpecSchema = z.strictObject({
  type: z.enum(["sheet_ghost", "pumpkin_stalker", "bandage_beast"]),
  count: z.number().int().min(1).max(3),
});

export const NumberCrunchStageSchema = z
  .strictObject({
    index: z.number().int().min(0),
    rule: RuleSchema,
    board: BoardConfigSchema,
    enemies: z.array(EnemySpecSchema),
  })
  .superRefine((st, ctx) => {
    // Plain-number rules draw from valueMin..valueMax; the range must hold both
    // a right and a wrong answer or the generator falls back to fixed values.
    if (st.rule.kind === "expression" || st.board.valueMin > st.board.valueMax) return;
    const rule = st.rule;
    const ok = (v: number) => (rule.kind === "multiples" ? isMultiple(v, rule.k) : isPrime(v));
    let hasValid = false;
    let hasInvalid = false;
    for (let v = st.board.valueMin; v <= st.board.valueMax && !(hasValid && hasInvalid); v++) {
      if (ok(v)) hasValid = true;
      else hasInvalid = true;
    }
    if (!hasValid || !hasInvalid) issue(ctx, ["board"], "value range must contain both valid and invalid values for the rule");
  });

export const NumberCrunchSchema = z
  .strictObject({
    gameId: z.literal("number-crunch"),
    contentVersion: z.number().int().positive(),
    title: z.string(),
    fragmentId: z.string(),
    stages: z.array(NumberCrunchStageSchema).length(3),
  })
  .superRefine((c, ctx) => {
    c.stages.forEach((st, i) => {
      if (st.index !== i) issue(ctx, ["stages", i, "index"], `stage index ${st.index} should be ${i}`);
    });
  });

// --- Missing Directory ---

/** Every command the parser implements (web-shell/terminal-engine.js). */
export const MISSING_DIRECTORY_COMMANDS = [
  "HELP", "LOOK", "DIR", "CD", "READ", "TAKE", "USE", "INVENTORY", "STATUS", "HINT", "EXIT",
] as const;

export const DirObjectSchema = z.strictObject({
  id: z.string().min(1),
  aliases: z.array(z.string().min(1)),
  description: z.string(),
  readable: z.boolean().optional(),
  readText: z.string().optional(),
  takeable: z.boolean().optional(),
  hazard: z.boolean().optional(),
  hazardKey: z.string().optional(),
});

export const DirectorySchema = z.strictObject({
  name: z.string(),
  description: z.string(),
  objects: z.array(z.string()),
});

const Code = z.string().regex(/^\d+$/, "codes are digits only");

export const PuzzleStepSchema = z
  .strictObject({
    step: z.number().int().positive(),
    command: z.literal("USE"), // the parser resolves puzzle steps only through USE
    item: z.string().optional(),
    code: Code.optional(),
    target: z.string(),
    reveals: z.string(),
    grantsCode: Code.optional(),
    grantsItem: z.string().optional(),
    completesDisk: z.boolean().optional(),
    /** Progressive hints for this step: place, then object, then the exact action. */
    hints: z.array(Line).min(1),
  })
  .superRefine((p, ctx) => {
    if ((p.item === undefined) === (p.code === undefined)) issue(ctx, [], "a step needs exactly one of item or code");
  });

export const HazardSchema = z.strictObject({
  description: z.string(),
  integrityCost: z.number().int().min(1),
});

export const MissingDirectorySchema = z
  .strictObject({
    gameId: z.literal("missing-directory"),
    contentVersion: z.number().int().positive(),
    title: z.string(),
    fragmentId: z.string(),
    integrity: z.number().int().min(1),
    start: z.string(),
    directories: z.record(z.string(), DirectorySchema),
    objects: z.record(z.string(), DirObjectSchema),
    puzzle: z.array(PuzzleStepSchema).min(1),
    hazards: z.record(z.string(), HazardSchema),
    allowedCommands: z.array(z.enum(MISSING_DIRECTORY_COMMANDS)).min(1),
  })
  .superRefine((c, ctx) => {
    const hasObject = (id: string) => Object.hasOwn(c.objects, id);
    const hasHazard = (key: string) => Object.hasOwn(c.hazards, key);

    if (!Object.hasOwn(c.directories, c.start)) issue(ctx, ["start"], `start directory ${c.start} does not exist`);
    for (const [key, dir] of Object.entries(c.directories)) {
      if (dir.name !== key) issue(ctx, ["directories", key, "name"], `name ${dir.name} should equal its key ${key}`);
      dir.objects.forEach((id, i) => {
        if (!hasObject(id)) issue(ctx, ["directories", key, "objects", i], `object ${id} does not exist`);
      });
    }
    for (const [key, o] of Object.entries(c.objects)) {
      if (o.id !== key) issue(ctx, ["objects", key, "id"], `id ${o.id} should equal its key ${key}`);
      if (o.hazardKey !== undefined && !hasHazard(o.hazardKey)) {
        issue(ctx, ["objects", key, "hazardKey"], `hazard ${o.hazardKey} does not exist`);
      }
      // The parser falls back to "voidUse" for a hazard object without a key.
      if (o.hazard && o.hazardKey === undefined && !hasHazard("voidUse")) {
        issue(ctx, ["objects", key, "hazardKey"], "hazard object has no hazardKey and there is no voidUse hazard");
      }
    }
    c.puzzle.forEach((p, i) => {
      for (const field of ["item", "target", "grantsItem"] as const) {
        const id = p[field];
        if (id !== undefined && !hasObject(id)) issue(ctx, ["puzzle", i, field], `object ${id} does not exist`);
      }
      if (i > 0 && p.step <= c.puzzle[i - 1].step) issue(ctx, ["puzzle", i, "step"], "step numbers must increase");
    });
    // A wrong code on a keypad target costs integrity through the wrongCode hazard.
    if (c.puzzle.some((p) => p.code !== undefined) && !hasHazard("wrongCode")) {
      issue(ctx, ["hazards"], "a code step needs a wrongCode hazard");
    }
  });

// --- Crypt Runner ---

export const CRYPT_CELL_TYPES = ["solid", "ladder", "candle", "exit", "spawn", "enemy_patrol", "empty"] as const;

export const CryptMapSchema = z
  .strictObject({
    index: z.number().int().min(0),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    rows: z.array(z.string()),
  })
  .superRefine((m, ctx) => {
    if (m.rows.length !== m.height) issue(ctx, ["rows"], `${m.rows.length} rows, height is ${m.height}`);
    m.rows.forEach((r, y) => {
      if (r.length !== m.width) issue(ctx, ["rows", y], `row is ${r.length} wide, width is ${m.width}`);
    });
  });

export const CryptRunnerSchema = z
  .strictObject({
    gameId: z.literal("crypt-runner"),
    contentVersion: z.number().int().positive(),
    title: z.string(),
    fragmentId: z.string(),
    requiredCandles: z.number().int().positive(),
    legend: z.record(z.string().length(1), z.enum(CRYPT_CELL_TYPES)),
    maps: z.array(CryptMapSchema).min(1),
  })
  .superRefine((c, ctx) => {
    c.maps.forEach((m, i) => {
      if (m.index !== i) issue(ctx, ["maps", i, "index"], `map index ${m.index} should be ${i}`);
      m.rows.forEach((r, y) => {
        for (const ch of r) {
          if (!Object.hasOwn(c.legend, ch)) issue(ctx, ["maps", i, "rows", y], `character '${ch}' is not in the legend`);
        }
      });
      for (const ch of ["S", "E"]) {
        const n = m.rows.join("").split(ch).length - 1;
        if (n !== 1) issue(ctx, ["maps", i, "rows"], `needs exactly one '${ch}', found ${n}`);
      }
    });
  });

// --- Odell Lake / Something Below ---
// Scoring follows the published table for MECC's Odell Lake (1986):
// 6 player species x 11 creatures each x 5 actions.
// A matrix cell is a point value (number) or the literal "end" (death).

export const OdellActionEnum = z.enum(["eat", "chase", "ignore", "shallow", "deep"]);

export const OdellSpeciesSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
});

export const OdellCreatureSchema = z.strictObject({
  name: z.string(),
  position: z.enum(["surface", "mid", "deep", "above"]),
});

const OdellCell = z.union([z.number().int(), z.literal("end")]);
// An enum-keyed record requires every action and rejects any other key.
const OdellRow = z.record(OdellActionEnum, OdellCell);

/** Every line web-shell/odell-engine.js reads from outcomeText. */
export const OdellOutcomeTextSchema = z.strictObject({
  eat_good: Line,
  eat_neutral: Line,
  eat_bad: Line,
  chase_good: Line,
  chase_neutral: Line,
  chase_bad: Line,
  ignore_good: Line,
  ignore_neutral: Line,
  ignore_bad: Line,
  shallow_good: Line,
  shallow_neutral: Line,
  shallow_bad: Line,
  deep_good: Line,
  deep_neutral: Line,
  deep_bad: Line,
  end_eat: Line,
  end_generic: Line,
  unprecedented: Line,
  hooked: Line,
  taken: Line,
});

export const OdellLakeSchema = z
  .strictObject({
    gameId: z.literal("odell-lake"),
    contentVersion: z.number().int().positive(),
    title: z.string(),
    fragmentId: z.string(),
    encountersToSurvive: z.number().int().positive(),
    lurkerMax: z.number().int().positive(),
    unprecedentedChance: z.number().min(0).max(1),
    speciesSwitchEvery: z.number().int().positive(),
    actions: z.array(OdellActionEnum).length(5),
    actionLabels: z.record(OdellActionEnum, z.string()),
    // At least two: every speciesSwitchEvery moves the player becomes ANOTHER species.
    species: z.array(OdellSpeciesSchema).min(2),
    creatures: z.record(z.string(), OdellCreatureSchema),
    matrix: z.record(z.string(), z.record(z.string(), OdellRow)),
    lurkerStages: z.array(z.string()).min(1),
    outcomeText: OdellOutcomeTextSchema,
  })
  .superRefine((c, ctx) => {
    if (new Set(c.actions).size !== c.actions.length) issue(ctx, ["actions"], "actions must be distinct");
    const speciesIds = c.species.map((s) => s.id);
    if (new Set(speciesIds).size !== speciesIds.length) issue(ctx, ["species"], "species ids must be distinct");
    const creatureIds = Object.keys(c.creatures);

    for (const sp of speciesIds) {
      const row = Object.hasOwn(c.matrix, sp) ? c.matrix[sp] : undefined;
      if (!row) {
        issue(ctx, ["matrix", sp], `no matrix row for species ${sp}`);
        continue;
      }
      // A species meets every creature except its own kind.
      for (const cr of creatureIds) {
        if (cr !== sp && !Object.hasOwn(row, cr)) issue(ctx, ["matrix", sp, cr], `missing creature ${cr}`);
      }
      for (const cr of Object.keys(row)) {
        if (cr === sp) issue(ctx, ["matrix", sp, cr], "a species does not meet its own kind");
        else if (!Object.hasOwn(c.creatures, cr)) issue(ctx, ["matrix", sp, cr], `creature ${cr} does not exist`);
      }
    }
    for (const sp of Object.keys(c.matrix)) {
      if (!speciesIds.includes(sp)) issue(ctx, ["matrix", sp], `species ${sp} does not exist`);
    }
  });

// --- Persona ---

const ToneEnum = z.enum(["whisper", "teasing", "solemn"]);

export const PersonaSchema = z
  .strictObject({
    contentVersion: z.number().int().positive(),
    name: z.string(),
    personality: z.string(),
    tones: z.array(ToneEnum).min(1),
    // Pools are never empty: the offline fallback picks from them directly.
    // Keys use the same alphabet as the API's eventKind.
    fallbacks: z.record(
      z.string().regex(/^[a-z0-9_-]+$/),
      z.array(z.strictObject({ line: Line, tone: ToneEnum })).min(1),
    ),
    // Index = haunt level; entry 0 is intentionally empty (no whisper at level 0).
    boot_whispers: z.array(z.string().max(90)).optional(),
    endings: z.strictObject({ release: z.string().min(1), seal: z.string().min(1) }),
  })
  .superRefine((p, ctx) => {
    // failure_taunt is the universal fallback; each disk has its own failure pool.
    for (const kind of ["failure_taunt", ...GAME_IDS.map((g) => `failure_${g}`)]) {
      if (!Object.hasOwn(p.fallbacks, kind)) issue(ctx, ["fallbacks", kind], `missing fallback pool ${kind}`);
    }
  });

// --- Scares ---

export const ScareSchema = z.strictObject({
  id: z.string().min(1),
  triggerFit: z.array(GameIdEnum).min(1),
  highHauntOnly: z.boolean(),
  repeatedFailuresOnly: z.boolean().optional(),
  cooldownSubstitute: z.boolean().optional(),
  sequence: z.string(),
  quiet: z.string(),
  durationMs: z.number().int().positive(),
});

export const ScareCatalogSchema = z
  .strictObject({
    contentVersion: z.number().int().positive(),
    cooldownSeconds: z.number().int().positive(),
    scares: z.array(ScareSchema).min(1),
  })
  .superRefine((c, ctx) => {
    const ids = c.scares.map((s) => s.id);
    if (new Set(ids).size !== ids.length) issue(ctx, ["scares"], "scare ids must be distinct");
    // Exactly one scare per failed run: every game needs one that is always eligible.
    for (const g of GAME_IDS) {
      const always = c.scares.some((s) => s.triggerFit.includes(g) && !s.highHauntOnly && !s.repeatedFailuresOnly);
      if (!always) issue(ctx, ["scares"], `no always-eligible scare for ${g}`);
    }
  });

export type NumberCrunchContent = z.infer<typeof NumberCrunchSchema>;
export type MissingDirectoryContent = z.infer<typeof MissingDirectorySchema>;
export type CryptRunnerContent = z.infer<typeof CryptRunnerSchema>;
export type OdellLakeContent = z.infer<typeof OdellLakeSchema>;
export type PersonaContent = z.infer<typeof PersonaSchema>;
export type ScareCatalogContent = z.infer<typeof ScareCatalogSchema>;
