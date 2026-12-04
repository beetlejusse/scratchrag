// Finds and imports the user's scratchrag.config file. TypeScript configs are loaded
// directly: Node 22.18+ strips the types itself, so no build step is needed.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseConfig, type ScratchragConfig } from "../core/config";

export const CONFIG_NAMES = [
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

/**
 * Import `path`, hiding one harmless Node warning. Next.js apps have no "type": "module"
 * in package.json, so Node notices the config's `import`/`export`, loads it as ESM anyway,
 * and warns about the guesswork. Every other warning still prints.
 */
async function importQuietly(path: string): Promise<{ default?: unknown }> {
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    // Called as emitWarning(warning, { code }) or emitWarning(warning, type, code).
    const [options, code] = rest;
    const warningCode =
      options && typeof options === "object" && "code" in options ? options.code : code;
    if (warningCode === "MODULE_TYPELESS_PACKAGE_JSON") return;
    (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return (await import(pathToFileURL(path).href)) as { default?: unknown };
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** Import the config file and validate its default export. */
export async function loadConfigFile(path: string): Promise<ScratchragConfig> {
  let mod: { default?: unknown };
  try {
    mod = await importQuietly(path);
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
