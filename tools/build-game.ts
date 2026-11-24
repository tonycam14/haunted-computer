/**
 * build:game - exports the Godot project using the pinned Web export preset.
 *
 * Stub: wires to Godot's headless export once an export_presets.cfg Web preset
 * and installed export templates are present. Phase 0 established that the Godot
 * project loads; the Web export preset and template installation are packaging
 * work (Phase 5).
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const gameDir = join(__dirname, "..", "game");

function main() {
  const presets = join(gameDir, "export_presets.cfg");
  if (!existsSync(presets)) {
    console.error(
      "build:game: no export_presets.cfg yet.\n" +
        "Create a 'Web' preset in the Godot editor (Project > Export) and install\n" +
        "the matching export templates, then run:\n" +
        `  godot --headless --path "${gameDir}" --export-release "Web" ../web-shell/game/index.html`,
    );
    process.exit(1);
  }
  console.log("build:game: export_presets.cfg present. Run the Godot export command above.");
}

main();
