// Finds and imports the user's scratchrag.config file. TypeScript configs are loaded
// directly: Node 22.18+ strips the types itself, so no build step is needed.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseConfig, type ScratchragConfig } from "../core/config";

const CONFIG_NAMES = [
  "scratchrag.config.ts",
  "scratchrag.config.mts",
  "scratchrag.config.js",
  "scratchrag.config.mjs",
];

/** Locate the config: an explicit --config path, or the first known name in `cwd`. */
export function findConfigFile(cwd: string, explicitPath?: string): string {
  if (explicitPath) {
    const path = resolve(cwd, explicitPath);
    if (!existsSync(path)) throw new Error(`Config file not found: ${path}`);
    return path;
  }
  for (const name of CONFIG_NAMES) {
    const path = resolve(cwd, name);
    if (existsSync(path)) return path;
  }
  throw new Error(
    `No scratchrag config found in ${cwd}.\nCreate scratchrag.config.ts, or pass --config <path>.`,
  );
}

/** Import the config file and validate its default export. */
export async function loadConfigFile(path: string): Promise<ScratchragConfig> {
  let mod: { default?: unknown };
  try {
    mod = (await import(pathToFileURL(path).href)) as { default?: unknown };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_UNKNOWN_FILE_EXTENSION") {
      throw new Error(
        `Node ${process.versions.node} cannot load ${path}. TypeScript configs need Node 22.18 or newer.`,
      );
    }
    throw error;
  }
  if (mod.default === undefined) {
    throw new Error(`${path} has no default export. Use: export default defineConfig({ ... })`);
  }
  return parseConfig(mod.default);
}
