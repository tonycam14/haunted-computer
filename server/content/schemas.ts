/**
 * Zod schemas for all shipped content JSON. Content is validated on load so a
 * malformed disk fails fast with a clear error rather than corrupting a run.
 * Spec section 4: "data-driven and validated on load".
 */
import { z } from "zod";

// --- Number Crunch ---

export const RuleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("multiples"), k: z.number().int().positive() }),
  z.object({ kind: z.literal("primes") }),
  z.object({ kind: z.literal("expression"), target: z.number().int() }),
]);

export const BoardConfigSchema = z.object({
  minValid: z.number().int().min(1),
  maxValid: z.number().int().min(1),
  minInvalid: z.number().int().min(0),
  valueMin: z.number().int(),
  valueMax: z.number().int(),
});

export const EnemySpecSchema = z.object({
  type: z.enum(["sheet_ghost", "pumpkin_stalker", "bandage_beast"]),
  count: z.number().int().min(1).max(3),
});

export const NumberCrunchStageSchema = z.object({
  index: z.number().int().min(0),
  rule: RuleSchema,
  board: BoardConfigSchema,
  enemies: z.array(EnemySpecSchema),
});

export const NumberCrunchSchema = z.object({
  gameId: z.literal("number-crunch"),
  contentVersion: z.number().int().positive(),
  title: z.string(),
  fragmentId: z.string(),
  stages: z.array(NumberCrunchStageSchema).length(3),
});

// --- Missing Directory ---

export const DirObjectSchema = z.object({
  id: z.string(),
  aliases: z.array(z.string()),
  description: z.string(),
  readable: z.boolean().optional(),
  readText: z.string().optional(),
  takeable: z.boolean().optional(),
  hazard: z.boolean().optional(),
  hazardKey: z.string().optional(),
});

export const DirectorySchema = z.object({
  name: z.string(),
  description: z.string(),
  objects: z.array(z.string()),
});

export const PuzzleStepSchema = z.object({
  step: z.number().int().positive(),
  command: z.string(),
  item: z.string().optional(),
  code: z.string().optional(),
  target: z.string(),
  reveals: z.string(),
  grantsCode: z.string().optional(),
  grantsItem: z.string().optional(),
  completesDisk: z.boolean().optional(),
});

export const MissingDirectorySchema = z.object({
  gameId: z.literal("missing-directory"),
  contentVersion: z.number().int().positive(),
  title: z.string(),
  fragmentId: z.string(),
  integrity: z.number().int().min(1),
  start: z.string(),
  directories: z.record(z.string(), DirectorySchema),
  objects: z.record(z.string(), DirObjectSchema),
  puzzle: z.array(PuzzleStepSchema),
  hazards: z.record(
    z.string(),
    z.object({ description: z.string(), integrityCost: z.number().int().min(1) }),
  ),
  hints: z.array(z.string()),
  allowedCommands: z.array(z.string()),
});

// --- Crypt Runner ---

export const CryptMapSchema = z.object({
  index: z.number().int().min(0),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  rows: z.array(z.string()),
});

export const CryptRunnerSchema = z.object({
  gameId: z.literal("crypt-runner"),
  contentVersion: z.number().int().positive(),
  title: z.string(),
  fragmentId: z.string(),
  requiredCandles: z.number().int().positive(),
  legend: z.record(z.string(), z.string()),
  maps: z.array(CryptMapSchema),
});

// --- Odell Lake / Something Below ---
// Authentic MECC model: 6 player species x 11 creatures x 5 actions.
// A matrix cell is a point value (number) or the literal "end" (death).

export const OdellActionEnum = z.enum(["eat", "chase", "ignore", "shallow", "deep"]);

export const OdellSpeciesSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const OdellCreatureSchema = z.object({
  name: z.string(),
  position: z.enum(["surface", "mid", "deep", "above"]),
});

const OdellCell = z.union([z.number().int(), z.literal("end")]);
const OdellRow = z.record(OdellActionEnum, OdellCell);

export const OdellLakeSchema = z.object({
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
  species: z.array(OdellSpeciesSchema).min(1),
  creatures: z.record(z.string(), OdellCreatureSchema),
  matrix: z.record(z.string(), z.record(z.string(), OdellRow)),
  lurkerStages: z.array(z.string()).min(1),
  outcomeText: z.record(z.string(), z.string()),
});

// --- Persona ---

export const PersonaSchema = z.object({
  contentVersion: z.number().int().positive(),
  name: z.string(),
  personality: z.string(),
  tones: z.array(z.enum(["whisper", "teasing", "solemn"])),
  fallbacks: z.record(
    z.string(),
    z.array(z.object({ line: z.string().max(90), tone: z.enum(["whisper", "teasing", "solemn"]) })),
  ),
  bootWhispers: z.array(z.string()).optional(),
  boot_whispers: z.array(z.string()).optional(),
  endings: z.object({ release: z.string(), seal: z.string() }),
});

// --- Scares ---

export const ScareSchema = z.object({
  id: z.string(),
  triggerFit: z.array(z.string()),
  highHauntOnly: z.boolean(),
  repeatedFailuresOnly: z.boolean().optional(),
  cooldownSubstitute: z.boolean().optional(),
  sequence: z.string(),
  quiet: z.string(),
  durationMs: z.number().int().positive(),
});

export const ScareCatalogSchema = z.object({
  contentVersion: z.number().int().positive(),
  cooldownSeconds: z.number().int().positive(),
  scares: z.array(ScareSchema),
});

export type NumberCrunchContent = z.infer<typeof NumberCrunchSchema>;
export type MissingDirectoryContent = z.infer<typeof MissingDirectorySchema>;
export type CryptRunnerContent = z.infer<typeof CryptRunnerSchema>;
export type OdellLakeContent = z.infer<typeof OdellLakeSchema>;
export type PersonaContent = z.infer<typeof PersonaSchema>;
export type ScareCatalogContent = z.infer<typeof ScareCatalogSchema>;
