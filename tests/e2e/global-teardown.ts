import { rmSync } from "node:fs";
import { tmpdir } from "node:os";

// Removes the per-run temp data dir created in playwright.config.ts.
export default function globalTeardown() {
  const dir = process.env.HCL_E2E_DATA_DIR;
  if (dir && dir.startsWith(tmpdir()) && dir.includes("hcl-e2e-")) rmSync(dir, { recursive: true, force: true });
}
