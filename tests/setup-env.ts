/**
 * Runs before every test file (vitest setupFiles).
 *
 * AppConfig reads the ambient environment, so an exported HAUNTED_LAB_MODE=live
 * plus a Bedrock key would make "offline" tests call real Bedrock. Remove every
 * AWS_* and HAUNTED_LAB_* variable (and BEDROCK_MODEL_ID) first. Then point the
 * data directory at a throwaway folder so a test that forgets to choose one
 * never touches the player's real saves.
 */
import { afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const name of Object.keys(process.env)) {
  if (name.startsWith("AWS_") || name.startsWith("HAUNTED_LAB_") || name === "BEDROCK_MODEL_ID") {
    delete process.env[name];
  }
}
process.env.NODE_ENV = "test";

const fallbackDataDir = mkdtempSync(join(tmpdir(), "haunted-default-"));
process.env.HAUNTED_LAB_DATA_DIR = fallbackDataDir;

afterAll(() => {
  rmSync(fallbackDataDir, { recursive: true, force: true });
});
