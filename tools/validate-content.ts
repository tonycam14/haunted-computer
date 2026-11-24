/**
 * validate:content - loads and validates all shipped content, then runs the
 * deterministic content checks the spec requires (A04 crypt reachability and
 * soft-locks, A02 board constraints over 1000 seeds per stage).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { ZodType } from "zod";
import { loadAllContent, CONTENT_ROOT } from "../server/content/loader.js";
import {
  NumberCrunchSchema,
  MissingDirectorySchema,
  CryptRunnerSchema,
  OdellLakeSchema,
  PersonaSchema,
  ScareCatalogSchema,
} from "../server/content/schemas.js";
import { parseCryptMap, validateCryptMap } from "../server/game/crypt.js";
import { generateBoard, countValid, BOARD_CELLS, EXPRESSION_OPERAND_RANGE } from "../server/game/board.js";
import { tileMatchesRule } from "../server/game/rules.js";

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

/** Every content file and the schema that guards it (same pairing as the loader). */
const SCHEMA_FOR: Record<string, ZodType> = {
  "games/number-crunch.json": NumberCrunchSchema,
  "games/missing-directory.json": MissingDirectorySchema,
  "games/crypt-runner.json": CryptRunnerSchema,
  "games/odell-lake.json": OdellLakeSchema,
  "persona/caretaker.json": PersonaSchema,
  "scares/catalog.json": ScareCatalogSchema,
};

function jsonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return jsonFiles(full);
    return e.name.endsWith(".json") ? [relative(CONTENT_ROOT, full).split(sep).join("/")] : [];
  });
}

function main() {
  // Every JSON file under content/ must have a schema, and every schema a file.
  const onDisk = jsonFiles(CONTENT_ROOT).sort();
  for (const file of onDisk) {
    const schema = SCHEMA_FOR[file];
    if (!schema) fail(`content/${file} has no schema (add it to server/content/schemas.ts and the loader)`);
    const parsed = schema.safeParse(JSON.parse(readFileSync(join(CONTENT_ROOT, file), "utf8")));
    if (!parsed.success) fail(`content/${file} failed schema validation: ${parsed.error.message}`);
  }
  for (const file of Object.keys(SCHEMA_FOR)) {
    if (!onDisk.includes(file)) fail(`content/${file} is missing`);
  }

  let content;
  try {
    content = loadAllContent();
  } catch (err) {
    fail(`content failed schema validation: ${(err as Error).message}`);
  }
  console.log(`✓ all ${onDisk.length} content files passed strict Zod schema validation`);

  // Crypt reachability and soft-locks (A04).
  for (const m of content.cryptRunner.maps) {
    const map = parseCryptMap(m.rows, m.width, m.height);
    const result = validateCryptMap(map);
    if (result.missing.length > 0) {
      fail(`crypt map ${m.index} unreachable: ${JSON.stringify(result.missing)}`);
    }
    if (result.softLocks.length > 0) {
      const cells = result.softLocks.map((p) => `(${p.x},${p.y})`).join(" ");
      fail(`crypt map ${m.index} soft-locks: from ${cells} the spawn, a candle or the exit is unreachable`);
    }
    if (map.candles.length < content.cryptRunner.requiredCandles) {
      fail(`crypt map ${m.index} has ${map.candles.length} candles, needs ${content.cryptRunner.requiredCandles}`);
    }
  }
  console.log(`✓ all ${content.cryptRunner.maps.length} crypt maps are fully reachable with no soft-locks`);

  // Number Crunch board constraints with each stage's real config (A02).
  const sampleSeeds = 1000;
  for (const stage of content.numberCrunch.stages) {
    const cfg = stage.board;
    for (let seed = 0; seed < sampleSeeds; seed++) {
      const where = `stage ${stage.index} seed ${seed}`;
      const board = generateBoard(seed, stage.rule, cfg);
      if (board.tiles.length !== BOARD_CELLS) fail(`${where}: ${board.tiles.length} cells`);
      const valid = countValid(board, stage.rule);
      const invalid = board.tiles.filter((t) => t.value !== null && !t.valid).length;
      if (valid < cfg.minValid || valid > cfg.maxValid) fail(`${where}: valid=${valid} outside ${cfg.minValid}..${cfg.maxValid}`);
      if (invalid < cfg.minInvalid) fail(`${where}: invalid=${invalid} below ${cfg.minInvalid}`);
      const start = board.tiles[board.playerStart.y * board.cols + board.playerStart.x];
      if (start.value !== null) fail(`${where}: player starts on a tile`);
      board.tiles.forEach((t, i) => {
        if (t.value === null) {
          if (t.valid) fail(`${where}: empty cell ${i} flagged valid`);
          return;
        }
        if (t.valid !== tileMatchesRule(t.value, stage.rule)) fail(`${where}: cell ${i} valid flag disagrees with the rule`);
        if (t.value.type === "int") {
          if (!Number.isInteger(t.value.value) || t.value.value < cfg.valueMin || t.value.value > cfg.valueMax) {
            fail(`${where}: cell ${i} value ${t.value.value} outside ${cfg.valueMin}..${cfg.valueMax}`);
          }
        } else {
          const { a, op, b } = t.value.expr;
          const [lo, hi] = EXPRESSION_OPERAND_RANGE[op];
          if (![a, b].every((n) => Number.isInteger(n) && n >= lo && n <= hi)) {
            fail(`${where}: cell ${i} expression ${a}${op}${b} has an operand outside ${lo}..${hi}`);
          }
        }
      });
    }
  }
  console.log(
    `✓ Number Crunch boards satisfy constraints across ${sampleSeeds} seeds x ${content.numberCrunch.stages.length} stages`,
  );

  console.log("\nContent validation passed.");
}

main();
