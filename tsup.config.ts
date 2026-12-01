// Build config: bundles the three public entry points (scratchrag, scratchrag/next,
// scratchrag/react) and the CLI to ESM with .d.ts types. Code shared between entries
// is split into common chunks so the core engine is never duplicated.
import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/core/index.ts",
    next: "src/next/index.ts",
    react: "src/react/index.ts",
    cli: "src/cli/index.ts",
  },
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
  splitting: true,
  target: "node22",
});
