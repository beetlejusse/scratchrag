// Test config: Vitest runs every test/**/*.test.ts(x) file in Node; component tests opt
// into a fake browser (happy-dom) with a comment at the top of the file. The suite must
// work offline, so tests talk to a local fake LLM server, never a real API.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    environment: "node",
    passWithNoTests: true,
  },
});
