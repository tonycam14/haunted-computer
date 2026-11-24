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
    // The browser arcade does not need the Godot build, so this is a skip, not a
    // failure: `npm run build` must succeed on a machine without Godot.
    console.log(
      "build:game: skipped (no game/export_presets.cfg). The web arcade does not need it.\n" +
        "To build the Godot lab: create a 'Web' preset in the Godot editor (Project > Export),\n" +
        "install the matching export templates, then run:\n" +
        `  godot --headless --path "${gameDir}" --export-release "Web" ../web-shell/game/index.html`,
    );
    return;
  }
  console.log("build:game: export_presets.cfg present. Run the Godot export command above.");
}

main();
