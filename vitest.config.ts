import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/e2e/**", "node_modules/**"],
    environment: "node",
    globals: false,
    // Strips ambient AWS_* / HAUNTED_LAB_* so tests never reach real Bedrock.
    setupFiles: ["tests/setup-env.ts"],
  },
});
