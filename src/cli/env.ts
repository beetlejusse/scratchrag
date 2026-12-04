// Loads .env.local and .env from the project folder into process.env before the config
// is imported, so `apiKey: process.env.LLM_API_KEY` works in the CLI just as it does in
// Next.js. Same files and priority as Next.js: real env vars win, then .env.local, then .env.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

/** Load env files that exist; returns the names of the files that were read. */
export function loadEnvFiles(cwd: string): string[] {
  const loaded: string[] = [];
  for (const name of [".env.local", ".env"]) {
    const path = join(cwd, name);
    if (!existsSync(path)) continue;

    const values = parseEnv(readFileSync(path, "utf8")) as Record<string, string>;
    for (const [key, value] of Object.entries(values)) {
      if (process.env[key] === undefined) process.env[key] = value;
    }
    loaded.push(name);
  }
  return loaded;
}
