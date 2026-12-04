// The edits `scratchrag init` makes to files the site already has: the build script, the
// Next.js config and the root layout. Each is a pure function from the old text to the
// new text. Two rules keep them safe: running one twice changes nothing, and when a file
// does not look as expected it returns null instead of guessing, so init can print the
// lines to add by hand.

/** Make `npm run build` rebuild the index first. Returns the new package.json text. */
export function addIngestToBuild(packageJson: string): string {
  const pkg = JSON.parse(packageJson) as { scripts?: Record<string, string> };
  const build = pkg.scripts?.build;
  if (build?.includes("scratchrag ingest")) return packageJson;

  pkg.scripts = {
    ...pkg.scripts,
    build: build ? `scratchrag ingest && ${build}` : "scratchrag ingest && next build",
  };
  const indent = /^([ \t]+)"/m.exec(packageJson)?.[1] ?? "  ";
  return `${JSON.stringify(pkg, null, indent)}\n`;
}

/** The next.config entry that ships the index file with the chat route. */
export function tracingEntry(indexPath: string): string {
  return `outputFileTracingIncludes: { "/api/chat": ["./${indexPath}"] },`;
}

// The config object of the usual next.config shapes: `const nextConfig = {` (with or
// without a NextConfig type), `module.exports = {` and `export default {`.
const NEXT_CONFIG_OBJECT =
  /const\s+nextConfig\s*(?::\s*NextConfig)?\s*=\s*\{|module\.exports\s*=\s*\{|export\s+default\s+\{/;

/** Add the tracing entry to next.config, or null if it cannot be done safely. */
export function addTracingIncludes(source: string, indexPath: string): string | null {
  if (source.includes(indexPath)) return source;
  if (source.includes("outputFileTracingIncludes")) return null; // merge it by hand
  const match = NEXT_CONFIG_OBJECT.exec(source);
  if (!match) return null;

  const at = match.index + match[0].length;
  const entry = `\n  // Ships scratchrag's index with the chat route, which reads it at runtime.\n  ${tracingEntry(indexPath)}`;
  return source.slice(0, at) + entry + source.slice(at);
}

/** A whole next.config file, for sites that have none. */
export function newNextConfig(indexPath: string, typescript: boolean): string {
  const entry = `  // Ships scratchrag's index with the chat route, which reads it at runtime.\n  ${tracingEntry(indexPath)}`;
  return typescript
    ? `import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n${entry}\n};\n\nexport default nextConfig;\n`
    : `/** @type {import("next").NextConfig} */\nconst nextConfig = {\n${entry}\n};\n\nexport default nextConfig;\n`;
}

const WIDGET_IMPORT = `import { AskWidget } from "scratchrag/react";`;

/** Put <AskWidget /> at the end of <body> and import it, or null if <body> is unclear. */
export function addWidgetToLayout(source: string): string | null {
  if (source.includes("AskWidget")) return source;
  if (source.split("</body>").length !== 2) return null; // no </body>, or more than one

  const at = source.indexOf("</body>");
  const lineStart = source.lastIndexOf("\n", at) + 1;
  const indent = /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? "";
  const widget = `${indent}  <AskWidget />\n`;
  const onItsOwnLine = source.slice(lineStart, at).trim() === "";

  const withWidget = onItsOwnLine
    ? source.slice(0, lineStart) + widget + source.slice(lineStart)
    : `${source.slice(0, at)}\n${widget}${indent}${source.slice(at)}`;
  return addImport(withWidget, WIDGET_IMPORT);
}

// One import statement, single- or multi-line, with or without a semicolon.
const IMPORT_STATEMENT = /^import\s[^;]*?["'][^"'\n]+["'];?[ \t]*$/gm;

/** Add `line` after the last import (or at the top, after any directive). */
export function addImport(source: string, line: string): string {
  const imports = [...source.matchAll(IMPORT_STATEMENT)];
  const last = imports.at(-1);
  if (last) {
    const end = last.index + last[0].length;
    return `${source.slice(0, end)}\n${line}${source.slice(end)}`;
  }
  const directive = /^(["'])use [a-z]+\1;?[ \t]*\n/.exec(source);
  const at = directive ? directive[0].length : 0;
  return `${source.slice(0, at)}${line}\n${source.slice(at)}`;
}

/** True when .gitignore already keeps .env.local out of git. */
export function ignoresEnvLocal(gitignore: string): boolean {
  const patterns = new Set([".env*", ".env.local", ".env*.local", ".env.*", "*.local"]);
  return gitignore
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\//, ""))
    .some((line) => patterns.has(line));
}
