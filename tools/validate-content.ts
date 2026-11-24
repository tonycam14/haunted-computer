/**
 * validate:content - loads and validates all shipped content, then runs the
 * deterministic content checks the spec requires (A04 crypt reachability,
 * A02 board constraints over a sample of seeds).
 */
import { loadAllContent } from "../server/content/loader.js";
import { parseCryptMap, validateCryptMap } from "../server/game/crypt.js";
import { generateBoard, countValid, DEFAULT_BOARD_CONFIG } from "../server/game/board.js";

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function main() {
  let content;
  try {
    content = loadAllContent();
  } catch (err) {
    fail(`content failed schema validation: ${(err as Error).message}`);
  }
  console.log("✓ all content passed Zod schema validation");

  // Crypt reachability (A04).
  for (const m of content.cryptRunner.maps) {
    const map = parseCryptMap(m.rows, m.width, m.height);
    const result = validateCryptMap(map);
    if (!result.ok) {
      fail(`crypt map ${m.index} unreachable: ${JSON.stringify(result.missing)}`);
    }
    if (map.candles.length < content.cryptRunner.requiredCandles) {
      fail(`crypt map ${m.index} has ${map.candles.length} candles, needs ${content.cryptRunner.requiredCandles}`);
    }
  }
  console.log(`✓ all ${content.cryptRunner.maps.length} crypt maps are fully reachable`);

  // Number Crunch board constraints over a seed sample (A02).
  const sampleSeeds = 500;
  for (const stage of content.numberCrunch.stages) {
    for (let seed = 0; seed < sampleSeeds; seed++) {
      const board = generateBoard(seed, stage.rule, stage.board);
      const valid = countValid(board, stage.rule);
      const invalid = board.tiles.filter((t) => t.value !== null && !t.valid).length;
      if (valid < stage.board.minValid || valid > stage.board.maxValid) {
        fail(`stage ${stage.index} seed ${seed}: valid=${valid} out of range`);
      }
      if (invalid < DEFAULT_BOARD_CONFIG.minInvalid) {
        fail(`stage ${stage.index} seed ${seed}: invalid=${invalid} below minimum`);
      }
    }
  }
  console.log(`✓ Number Crunch boards satisfy constraints across ${sampleSeeds} seeds x ${content.numberCrunch.stages.length} stages`);

  console.log("\nContent validation passed.");
}

main();
