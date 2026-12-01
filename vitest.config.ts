// Test config: Vitest runs every test/**/*.test.ts file in Node. The suite must
// work offline, so tests talk to a local fake LLM server, never a real API.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    passWithNoTests: true,
  },
});
