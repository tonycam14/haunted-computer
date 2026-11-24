/**
 * Loads and validates all shipped content JSON from the content/ directory.
 * Throws a descriptive error on the first invalid file.
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  NumberCrunchSchema,
  MissingDirectorySchema,
  CryptRunnerSchema,
  OdellLakeSchema,
  PersonaSchema,
  ScareCatalogSchema,
  type NumberCrunchContent,
  type MissingDirectoryContent,
  type CryptRunnerContent,
  type OdellLakeContent,
  type PersonaContent,
  type ScareCatalogContent,
} from "./schemas.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the project root by walking up until a directory containing both
 * `content/` and `package.json` is found. This works whether the module runs
 * from source (`server/content/`) or from the compiled output (`dist/server/content/`).
 */
function findContentRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, "content", "games", "number-crunch.json");
    if (existsSync(candidate)) return join(dir, "content");
    dir = join(dir, "..");
  }
  // Fallback to the historical relative location.
  return join(__dirname, "..", "..", "content");
}

const CONTENT_ROOT = findContentRoot();

function readJson(relativePath: string): unknown {
  const full = join(CONTENT_ROOT, relativePath);
  const raw = readFileSync(full, "utf8");
  return JSON.parse(raw);
}

export interface LoadedContent {
  numberCrunch: NumberCrunchContent;
  missingDirectory: MissingDirectoryContent;
  cryptRunner: CryptRunnerContent;
  odellLake: OdellLakeContent;
  persona: PersonaContent;
  scares: ScareCatalogContent;
}

export function loadAllContent(): LoadedContent {
  return {
    numberCrunch: NumberCrunchSchema.parse(readJson("games/number-crunch.json")),
    missingDirectory: MissingDirectorySchema.parse(readJson("games/missing-directory.json")),
    cryptRunner: CryptRunnerSchema.parse(readJson("games/crypt-runner.json")),
    odellLake: OdellLakeSchema.parse(readJson("games/odell-lake.json")),
    persona: PersonaSchema.parse(readJson("persona/caretaker.json")),
    scares: ScareCatalogSchema.parse(readJson("scares/catalog.json")),
  };
}

export { CONTENT_ROOT };
