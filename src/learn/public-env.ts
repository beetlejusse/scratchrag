// Public env values: the ones a site already ships to the browser (NEXT_PUBLIC_*, VITE_*,
// PUBLIC_*...). Sites often keep the owner's email, usernames and links there, so learn
// writes those values into the source it reads: `href={process.env.NEXT_PUBLIC_EMAIL}` then
// reads as the real address. Only names with a public prefix are ever kept or replaced;
// everything else in an env file (API keys, tokens) may be secret and never leaves here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

/** Prefixes that frameworks expose to the browser, so their values are public by design. */
export const PUBLIC_ENV_PREFIXES: readonly string[] = [
  "NEXT_PUBLIC_", // Next.js
  "PUBLIC_", // Astro, SvelteKit
  "VITE_", // Vite (React, Vue, Svelte...)
  "GATSBY_", // Gatsby
  "REACT_APP_", // Create React App
  "NUXT_PUBLIC_", // Nuxt
  "EXPO_PUBLIC_", // Expo
];

/** Env files read from the project root, in order: a later file wins over an earlier one. */
export const ENV_FILES: readonly string[] = [
  ".env",
  ".env.development",
  ".env.production",
  ".env.local",
  ".env.development.local",
  ".env.production.local",
];

/**
 * Words that mark a key or credential. A public name can hold one by mistake (for example
 * NEXT_PUBLIC_OPENAI_API_KEY or VITE_GITHUB_PAT), and none of them says anything about a
 * person, so such names are dropped too: the assistant must never be able to repeat a key.
 */
const CREDENTIAL_WORDS = new Set(["KEY", "KEYS", "PASS", "PWD", "PAT", "DSN", "PRIVATE"]);
/**
 * Credential words that also count inside a longer word (GITHUBTOKEN, CLIENTSECRET, APIKEY),
 * and webhooks, whose URL is itself the key.
 */
const CREDENTIAL_PARTS = /TOKEN|SECRET|PASSWORD|PASSWD|APIKEY|CREDENTIAL|WEBHOOK/;

/** Values shaped like a key, token or password, whatever the name holding them says. */
const SECRET_VALUES = [
  // GitHub, GitLab, Slack, OpenAI-style, Stripe, Hugging Face and npm tokens
  /^(gh[pousr]_|github_pat_|glpat-|xox[abposr]-|sk-|[rs]k_(live|test)_|hf_|npm_)[\w-]{16,}$/,
  /^(AKIA|ASIA)[0-9A-Z]{16}$/, // AWS access key id
  /^AIza[\w-]{30,}$/, // Google API key
  /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/, // a JSON Web Token (Supabase and Firebase keys)
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^[a-z][\w+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i, // a URL with a password: postgres://user:pass@host
];

/**
 * Build metadata changes on every build (a commit, a build time, a deploy id). Learn only
 * calls the AI again when its material changes, so such values must never reach it.
 */
const VOLATILE_WORDS = new Set(["BUILD", "COMMIT", "SHA", "DEPLOYMENT", "BRANCH", "TIMESTAMP"]);
/**
 * Vercel exposes its system variables with each framework's prefix (NEXT_PUBLIC_VERCEL_URL,
 * VITE_VERCEL_ENV...). Most change per deployment; these stay the same.
 */
const STABLE_VERCEL_NAMES = new Set([
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_GIT_PROVIDER",
  "VERCEL_GIT_REPO_OWNER",
  "VERCEL_GIT_REPO_SLUG",
]);

/** How deep `$NAME` references may nest in env files before learn gives up (loops). */
const MAX_REFERENCE_DEPTH = 8;

/** True when `name` starts with a public prefix, e.g. NEXT_PUBLIC_EMAIL (not GITHUB_TOKEN). */
export function isPublicEnvName(name: string): boolean {
  return (
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&
    PUBLIC_ENV_PREFIXES.some((prefix) => name.startsWith(prefix) && name.length > prefix.length)
  );
}

/**
 * The public env values of the project at `root`: from its env files, then from `env`
 * (default `process.env`, where hosts like Vercel keep them), which wins over every file.
 * `$NAME` and `${NAME}` in the files are expanded as Next.js and Vite do, from public values
 * only. Never returns empty values, names or values that look like credentials, or build
 * metadata that changes on every build. Keys are sorted, so the result is the same on every run.
 */
export function readPublicEnv(
  root: string,
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const fromFiles = usableValues(ENV_FILES.map((file) => readEnvFile(join(root, file))));
  const fromEnv = usableValues([env]);
  const raw = new Map([...fromFiles, ...fromEnv]);

  // The final value of one name. The process env is taken as is; file values may refer to others.
  const resolve = (name: string, depth: number): string | null => {
    const value = raw.get(name);
    if (value === undefined || depth > MAX_REFERENCE_DEPTH) return null;
    const final = fromEnv.has(name)
      ? value
      : expandReferences(value, (other) => resolve(other, depth + 1));
    return final !== null && final.trim() !== "" && isShareableValue(final) ? final.trim() : null;
  };

  const values: [string, string][] = [];
  for (const name of raw.keys()) {
    const value = resolve(name, 0);
    if (value !== null) values.push([name, value]);
  }
  return Object.fromEntries(values.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// One reference to an env value: process.env.NAME, process.env["NAME"] (or 'NAME', `NAME`),
// import.meta.env.NAME or import.meta.env["NAME"]. Group 1 holds a dotted NAME, group 3 a
// bracketed one (group 2 is its quote, \x60 is a backtick).
const NAME = String.raw`[A-Za-z_]\w*`;
const REFERENCE = String.raw`(?:process\.env|import\.meta\.env)(?:\.(${NAME})|\[\s*(["'\x60])(${NAME})\2\s*\])`;

/** A reference that is a whole template substitution: `mailto:${process.env.NEXT_PUBLIC_EMAIL}`. */
const TEMPLATE_REFERENCE = new RegExp(String.raw`\$\{\s*${REFERENCE}\s*\}`, "g");
/** Any other reference, not glued to a longer name such as `myprocess.env`. */
const PLAIN_REFERENCE = new RegExp(String.raw`(?<![\w$.])${REFERENCE}`, "g");

/**
 * Writes known public values into source code. Each reference becomes a JSON string literal
 * (`process.env.NEXT_PUBLIC_EMAIL || "x"` → `"me@x.dev" || "x"`); inside a template literal
 * the value is written in place (`mailto:${process.env.NEXT_PUBLIC_EMAIL}` → `mailto:me@x.dev`),
 * so URLs built from usernames come out whole. Unknown and non-public names stay as they are,
 * and so do names or values that look like credentials or build metadata.
 */
export function substitutePublicEnv(source: string, values: Record<string, string>): string {
  const lookup = (dotted?: string, bracketed?: string): string | undefined => {
    const name = dotted ?? bracketed ?? "";
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    return value !== undefined && isUsableName(name) && isShareableValue(value) ? value : undefined;
  };
  return source
    .replace(TEMPLATE_REFERENCE, (match, dotted?: string, _quote?: string, bracketed?: string) => {
      const value = lookup(dotted, bracketed);
      return value === undefined ? match : escapeTemplateText(value);
    })
    .replace(PLAIN_REFERENCE, (match, dotted?: string, _quote?: string, bracketed?: string) => {
      const value = lookup(dotted, bracketed);
      return value === undefined ? match : JSON.stringify(value);
    });
}

/** A public name that is neither a credential nor build metadata: the only names learn uses. */
function isUsableName(name: string): boolean {
  if (!isPublicEnvName(name)) return false;
  const upper = name.toUpperCase();
  const words = upper.split("_");
  if (words.some((word) => CREDENTIAL_WORDS.has(word) || VOLATILE_WORDS.has(word))) return false;
  if (CREDENTIAL_PARTS.test(upper)) return false;
  const prefix = PUBLIC_ENV_PREFIXES.find((candidate) => name.startsWith(candidate)) ?? "";
  const rest = upper.slice(prefix.length);
  return !rest.startsWith("VERCEL_") || STABLE_VERCEL_NAMES.has(rest);
}

/** False for a value shaped like a key, token or password. */
function isShareableValue(value: string): boolean {
  return !SECRET_VALUES.some((pattern) => pattern.test(value));
}

/** The non-empty values of usable names in each layer; a later layer wins. */
function usableValues(layers: Record<string, string | undefined>[]): Map<string, string> {
  const values = new Map<string, string>();
  for (const layer of layers) {
    for (const [name, value] of Object.entries(layer)) {
      const trimmed = value?.trim() ?? "";
      if (trimmed !== "" && isUsableName(name)) values.set(name, trimmed);
    }
  }
  return values;
}

/** `\$` (a literal dollar sign), `${NAME}`, `${NAME:-fallback}` or `$NAME` inside an env value. */
const VALUE_REFERENCE = /\\\$|\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}|\$([A-Za-z_]\w*)/g;

/**
 * Expands the `$NAME` references in an env file value, the way Next.js and Vite do. `lookup`
 * only knows public values, so a value that refers to anything else (a secret, a name that is
 * not set) comes back null and is dropped, rather than read or left half-filled.
 */
function expandReferences(value: string, lookup: (name: string) => string | null): string | null {
  let complete = true;
  const expanded = value.replace(
    VALUE_REFERENCE,
    (_match, braced?: string, fallback?: string, bare?: string) => {
      const name = braced ?? bare;
      if (name === undefined) return "$"; // an escaped \$
      const found = lookup(name) ?? fallback ?? null;
      if (found === null) complete = false;
      return found ?? "";
    },
  );
  return complete ? expanded : null;
}

/** Parses one env file; a missing or unreadable file counts as empty. */
function readEnvFile(path: string): Record<string, string | undefined> {
  try {
    // A byte-order mark (Windows Notepad) would otherwise glue itself to the first name.
    return parseEnv(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return {};
  }
}

/** Escapes a value for the text part of a template literal: backslashes, backticks, "${". */
function escapeTemplateText(value: string): string {
  return value.replace(/\\|`|\$\{/g, (special) => `\\${special}`);
}
