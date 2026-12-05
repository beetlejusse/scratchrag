// Lists the project files learn reads: the site's own content, code, data, documents and
// images. Git decides which files belong to the project (tracked files plus new untracked
// ones, honouring every .gitignore); outside git the folder is walked instead. A cheap first
// cut then drops what never describes a person: dependencies, build output, secrets,
// lockfiles, tool configs, tests, UI kits, and files that are empty or too big.
import { execFile } from "node:child_process";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, relative } from "node:path";
import { promisify } from "node:util";

/** What kind of text a file holds, which decides how its text is extracted. */
export type FileKind =
  | "code"
  | "markdown"
  | "text"
  | "data"
  | "html"
  | "document"
  | "image"
  | "skip";

/** A file in the project worth reading. */
export interface ProjectFile {
  /** Posix path relative to the project root, e.g. "data/projects.ts". */
  path: string;
  /** Size in bytes. */
  size: number;
  kind: FileKind;
}

/** Paths are relative to the project root, as written in the config. */
export interface ListOptions {
  /** The knowledge folder: skipped whole, learned/ included, so learn never reads its own output. */
  knowledgeDir: string;
  /** The index file ingest writes. */
  indexPath: string;
  /** Path prefixes to leave out (config `learn.exclude`), e.g. "content/drafts". */
  exclude: string[];
}

/** Files bigger than this are skipped: no page of a site is 5 MB of facts. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Documents (a resume PDF, slides) may be bigger. */
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

const EXTENSIONS: [FileKind, string[]][] = [
  ["code", ["ts", "tsx", "js", "jsx", "mjs", "cjs", "vue", "svelte", "astro"]],
  ["markdown", ["md", "mdx", "markdown"]],
  ["text", ["txt"]],
  ["data", ["json", "yaml", "yml", "toml", "csv", "tsv"]],
  ["html", ["html", "htm"]],
  ["document", ["pdf", "docx", "pptx", "xlsx", "odt", "odp", "ods", "rtf"]],
  ["image", ["png", "jpg", "jpeg", "webp"]],
];

const KIND_BY_EXTENSION = new Map(
  EXTENSIONS.flatMap(([kind, extensions]) => extensions.map((ext) => [ext, kind] as const)),
);

/** Folders that hold dependencies, build output, caches, editor settings or tests (lowercase). */
const SKIPPED_FOLDERS = new Set([
  "node_modules",
  "bower_components",
  "jspm_packages",
  "dist",
  "build",
  "out",
  "coverage",
  "vendor",
  // Site themes (Hugo): their footers and demo pages name the theme's author, not the owner.
  "themes",
  "examplesite",
  "_site",
  "__pycache__",
  "venv",
  "__tests__",
  "__mocks__",
  "__snapshots__",
  "test",
  "tests",
  "e2e",
  "cypress",
  "playwright-report",
  "test-results",
  "storybook-static",
  // Dot folders are skipped by the hidden-path rule; listed here so the intent is plain.
  ".git",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".vercel",
  ".netlify",
  ".turbo",
  ".cache",
  ".output",
  ".idea",
  ".vscode",
]);

/** Files skipped by exact name, wherever they are. */
const SKIPPED_FILES = new Set([
  // lockfiles
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  // package and workspace manifests
  "package.json",
  "pnpm-workspace.yaml",
  // tool configs
  "biome.json",
  "biome.jsonc",
  "components.json",
  "vercel.json",
  "netlify.toml",
  "turbo.json",
  "nx.json",
  "lerna.json",
  "renovate.json",
  "wrangler.toml",
]);

/** Config files of frameworks, build tools, linters and test runners, by name. */
const TOOL_CONFIGS = [
  // next.config.mjs, tailwind.config.ts, eslint.config.js...
  /^(next|nuxt|astro|svelte|vite|vitest|jest|playwright|cypress|postcss|tailwind|eslint|prettier|babel|stylelint|commitlint|webpack|rollup|tsup|remix|uno|drizzle)\.config\./,
  /^sentry\.(\w+\.)?config\./, // sentry.client.config.ts
  /^scratchrag\.config\./,
  /^[tj]sconfig.*\.json$/, // tsconfig.json, tsconfig.node.json, jsconfig.json
  /^(middleware|instrumentation(-client)?)\.[^.]+$/, // Next.js server hooks
];

/**
 * Names that suggest keys or credentials. Never read such data or text files, even if someone
 * committed them (client_secret.json, service-account.json, secrets.yaml). Posts, pages and
 * components are named after their topic (secret-santa.md, credentials-section.tsx), so the
 * rule leaves them alone.
 */
const SECRET_NAME = /secret|credential|service[-_]?account|adminsdk|private[-_]?key/;

/** Repository boilerplate at the project root: about the repo, not about a person. */
const BOILERPLATE =
  /^(license|licence|code[-_]of[-_]conduct|contributing|security|changelog)(\.\w+)?$/;

/** The kind of a file, from its extension; "skip" when learn cannot read it. */
export function classifyFile(path: string): FileKind {
  const name = baseName(path).toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "skip"; // no extension, or a bare dot file such as ".env"
  return KIND_BY_EXTENSION.get(name.slice(dot + 1)) ?? "skip";
}

/**
 * Why learn leaves out the file at `path` (posix, relative to the project root), or null
 * when it should be read. Checks the path only; size limits are applied when listing.
 */
export function skipReason(path: string, options: ListOptions): string | null {
  const file = normalizePath(path);
  const slash = file.lastIndexOf("/");
  const folder = slash === -1 ? "" : file.slice(0, slash);
  const name = file.slice(slash + 1);
  return (
    (folder === "" ? null : folderSkipReason(folder, options)) ??
    configSkipReason(file, options) ??
    fileSkipReason(name, folder)
  );
}

/**
 * The files of the project at `root` that learn should read, sorted by path. Uses
 * `git ls-files` in a repository, otherwise walks the folder. Never follows symlinks.
 */
export async function listProjectFiles(root: string, options: ListOptions): Promise<ProjectFile[]> {
  const folder = await stat(root).catch(() => null);
  if (!folder?.isDirectory()) throw new Error(`Project folder not found: ${root}`);

  const rules = relativeTo(root, options);
  const paths = (await gitFiles(root)) ?? (await walkFiles(root, rules));
  const candidates = paths.filter((path) => skipReason(path, rules) === null);
  const realRoot = await realpath(root);
  const files = await Promise.all(candidates.map((path) => readableFile(root, realRoot, path)));
  return files.filter((file) => file !== null).sort((a, b) => compare(a.path, b.path));
}

/** Why everything inside `folder` is skipped, or null. Also used to prune the walk. */
function folderSkipReason(folder: string, options: ListOptions): string | null {
  for (const segment of folder.split("/")) {
    if (SKIPPED_FOLDERS.has(segment)) return `${segment} folder`;
    if (segment.startsWith(".")) return "hidden folder";
  }
  if (/(^|\/)components\/ui(\/|$)/.test(folder)) return "UI kit";
  return configSkipReason(folder, options);
}

/** The paths the config rules out: the knowledge folder, the index file, `exclude`. */
function configSkipReason(path: string, options: ListOptions): string | null {
  if (isInside(path, options.knowledgeDir)) return "knowledge folder";
  if (path === configPath(options.indexPath)) return "index file";
  if (options.exclude.some((prefix) => isInside(path, prefix))) return "excluded in config";
  return null;
}

/** Rules about the file itself; `name` and `folder` are lowercase. */
function fileSkipReason(name: string, folder: string): string | null {
  if (/^\.env(\.|$)/.test(name)) return "env file";
  if (name.startsWith(".")) return "hidden file";
  const kind = classifyFile(name);
  if (kind === "skip") return "unsupported file type";
  if (SKIPPED_FILES.has(name)) return "lockfile, manifest or tool config";
  if (TOOL_CONFIGS.some((pattern) => pattern.test(name))) return "tool config";
  if (/\.d\.[cm]?ts$/.test(name)) return "type declarations";
  if (/\.min\./.test(name)) return "minified";
  if (/\.(test|spec|stories)\./.test(name)) return "test or story";
  if ((kind === "data" || kind === "text") && SECRET_NAME.test(name)) return "may hold secrets";
  if (folder === "" && BOILERPLATE.test(name)) return "repository boilerplate";
  const path = folder === "" ? name : `${folder}/${name}`;
  if (/(^|\/)lib\/utils\.[^/]+$|(^|\/)hooks\/use-(toast|mobile)\.[^/]+$/.test(path))
    return "UI kit";
  return null;
}

/** Lists files with git; null when git is missing, root is not in a repo, or git lists nothing. */
async function gitFiles(root: string): Promise<string[] | null> {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  try {
    const { stdout } = await promisify(execFile)("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout: 60_000, // a stuck git (network drive, broken install) falls back to the walk
      windowsHide: true,
      env: gitEnv(),
    });
    // A path can appear once per merge stage during a conflict, hence the Set.
    const paths = [...new Set(stdout.split("\0").filter((path) => path !== ""))];
    return paths.length > 0 ? paths : null;
  } catch {
    return null; // git is not installed (ENOENT) or root is not in a repository (exit 128)
  }
}

/** The environment without variables that would point git at another repository (set in hooks). */
function gitEnv(): Record<string, string | undefined> {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  return env;
}

/** Walks the folder without git, never entering skipped folders such as node_modules. */
async function walkFiles(root: string, options: ListOptions, folder = ""): Promise<string[]> {
  const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isFile()) files.push(path);
    else if (entry.isDirectory() && folderSkipReason(normalizePath(path), options) === null) {
      files.push(...(await walkFiles(root, options, path)));
    }
  }
  return files;
}

/**
 * The file's size and kind, or null when it is missing, a symlink, empty or too big, or
 * reached through a linked folder. lstat only looks at the last part of the path, and git
 * lists files through links (a tracked folder replaced by a link, or a Windows junction).
 */
async function readableFile(
  root: string,
  realRoot: string,
  path: string,
): Promise<ProjectFile | null> {
  const full = join(root, path);
  const info = await lstat(full).catch(() => null);
  if (!info?.isFile() || info.size === 0) return null;
  const real = await realpath(full).catch(() => null);
  if (real === null || !samePath(relative(realRoot, real), path)) return null;
  const kind = classifyFile(path);
  const limit = kind === "document" ? MAX_DOCUMENT_BYTES : MAX_FILE_BYTES;
  return info.size <= limit ? { path, size: info.size, kind } : null;
}

/**
 * Turns absolute paths in the options into paths relative to root. One outside the project
 * is kept as written, so a gitignore-style "/content/drafts" still means the project's folder.
 */
function relativeTo(root: string, options: ListOptions): ListOptions {
  const fix = (path: string) => {
    const inside = isAbsolute(path) ? relative(root, path) : path;
    return inside.startsWith("..") || isAbsolute(inside) ? path : inside;
  };
  return {
    knowledgeDir: fix(options.knowledgeDir),
    indexPath: fix(options.indexPath),
    exclude: options.exclude.map(fix),
  };
}

/** Lowercase posix path without "./" or a trailing slash, so rules compare like with like. */
function normalizePath(path: string): string {
  const clean = posix.normalize(path.replaceAll("\\", "/")).replace(/\/+$/, "");
  return clean === "." ? "" : clean.toLowerCase();
}

/**
 * A path written in the config, as a rule: also accepts gitignore habits, so "/content/drafts"
 * (rooted) and "content/drafts/**" both mean the folder content/drafts.
 */
function configPath(path: string): string {
  return normalizePath(path.replace(/[\\/]\*{1,2}$/, "")).replace(/^\/+/, "");
}

/** True when `path` is `folder` or inside it. An empty folder (the root itself) matches nothing. */
function isInside(path: string, folder: string): boolean {
  const prefix = configPath(folder);
  return prefix !== "" && (path === prefix || path.startsWith(`${prefix}/`));
}

/** Same relative path, ignoring separators, case and Unicode normalization (macOS). */
function samePath(a: string, b: string): boolean {
  const key = (path: string) => path.replaceAll("\\", "/").normalize("NFC").toLowerCase();
  return key(a) === key(b);
}

function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** Byte-order comparison: the same order on every machine, whatever its locale. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
