// `scratchrag init`: adds the assistant to a Next.js App Router site in one go. It checks
// the project, asks for the owner's name, email and API key, creates the new files (config,
// chat route, knowledge templates, env files) without ever overwriting one, makes small
// safe edits to existing ones (build script, next.config, root layout, .gitignore), then
// builds the index so the site answers straight away. Anything it cannot edit safely is
// printed as a step to do by hand.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { CONFIG_NAMES, findConfigFile, loadConfigFile } from "./config-file";
import { loadEnvFiles } from "./env";
import { isGitIgnored } from "./git";
import { ingest } from "./ingest";
import {
  addIngestToBuild,
  addTracingIncludes,
  addWidgetToLayout,
  ignoresEnvLocal,
  newNextConfig,
  tracingEntry,
} from "./project-edits";
import { gatherAnswers, type InitAnswers, KEY_URL, terminalPrompter } from "./questions";
import {
  configFile,
  ENV_EXAMPLE,
  evalFile,
  INLINE_LINES,
  KNOWLEDGE_README,
  knowledgeFiles,
  routeFile,
  WIDGET_LINES,
} from "./templates";

const KNOWLEDGE_DIR = "knowledge";
const INDEX_PATH = "data/scratchrag-index.json";

/** What init needs to know about the site. Paths are relative to `root`. */
export interface Project {
  root: string;
  /** "app" or "src/app". */
  appDir: string;
  typescript: boolean;
  layoutFile: string | null;
  nextConfigFile: string | null;
}

/** Check that `root` is a Next.js App Router project and find its files. */
export function detectProject(root: string): Project {
  const packagePath = join(root, "package.json");
  if (!existsSync(packagePath)) {
    throw new Error(`No package.json in ${root}. Run this in your Next.js project folder.`);
  }
  const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  if (!pkg.dependencies?.next && !pkg.devDependencies?.next) {
    throw new Error(`"next" is not in package.json. scratchrag init sets up Next.js sites.`);
  }

  const appDir = ["app", "src/app"].find((dir) => existsSync(join(root, dir)));
  if (!appDir) {
    throw new Error(
      "No app/ or src/app/ folder found. scratchrag needs the Next.js App Router (the Pages Router is not supported).",
    );
  }

  const firstExisting = (names: string[]) => names.find((n) => existsSync(join(root, n))) ?? null;
  return {
    root,
    appDir,
    typescript: existsSync(join(root, "tsconfig.json")),
    layoutFile: firstExisting(["tsx", "jsx", "js", "ts"].map((ext) => `${appDir}/layout.${ext}`)),
    nextConfigFile: firstExisting(
      ["ts", "mjs", "js", "cjs", "mts"].map((ext) => `next.config.${ext}`),
    ),
  };
}

/** True when an API key is already set in the environment, .env.local or .env. */
export function hasApiKey(root: string): boolean {
  if (process.env.LLM_API_KEY?.trim()) return true;
  return [".env.local", ".env"].some((name) => {
    const path = join(root, name);
    if (!existsSync(path)) return false;
    const values = parseEnv(readFileSync(path, "utf8")) as Record<string, string>;
    return Boolean(values.LLM_API_KEY?.trim());
  });
}

export interface InitReport {
  created: string[];
  edited: string[];
  unchanged: string[];
  /** Steps init could not do safely, to print for the user. */
  todo: string[];
}

/** Create and edit the site's files. Never overwrites a file; running it twice is harmless. */
export async function initProject(project: Project, answers: InitAnswers): Promise<InitReport> {
  const report: InitReport = { created: [], edited: [], unchanged: [], todo: [] };
  const at = (file: string) => join(project.root, file);
  const ts = project.typescript;

  async function create(file: string, content: string) {
    if (existsSync(at(file))) {
      report.unchanged.push(`${file} (already exists)`);
      return;
    }
    await mkdir(dirname(at(file)), { recursive: true });
    await writeFile(at(file), content);
    report.created.push(file);
  }

  async function edit(
    file: string,
    change: (text: string) => string | null,
    what: string,
    todo: string,
  ) {
    const before = await readFile(at(file), "utf8");
    const after = change(before);
    if (after === null) report.todo.push(todo);
    else if (after === before) report.unchanged.push(`${file} (already set up)`);
    else {
      await writeFile(at(file), after);
      report.edited.push(`${file}: ${what}`);
    }
  }

  // The config, and the chat route that imports it.
  const existingConfig = CONFIG_NAMES.find((name) => existsSync(at(name)));
  const configName = existingConfig ?? (ts ? "scratchrag.config.ts" : "scratchrag.config.mjs");
  await create(configName, configFile(answers, ts));

  const routeDir = `${project.appDir}/api/chat`;
  const existingRoute = ["ts", "js", "tsx", "jsx"]
    .map((ext) => `${routeDir}/route.${ext}`)
    .find((file) => existsSync(at(file)));
  const up = "../".repeat(routeDir.split("/").length);
  await create(
    existingRoute ?? `${routeDir}/route.${ts ? "ts" : "js"}`,
    routeFile(up + configName.replace(/\.ts$/, "")),
  );

  // The knowledge folder: `learn` fills knowledge/learned/ itself, so only a short guide goes
  // here ("_" files are never part of the bot's knowledge).
  await create(`${KNOWLEDGE_DIR}/_README.md`, KNOWLEDGE_README);

  // The API key goes in .env.local, which must stay out of git.
  await setEnvKey(project.root, answers.apiKey, report);
  if (existsSync(at(".env.example"))) {
    await edit(
      ".env.example",
      (text) => (/^LLM_API_KEY=/m.test(text) ? text : `${text.trimEnd()}\n\n${ENV_EXAMPLE}`),
      "added LLM_API_KEY",
      "",
    );
  } else {
    await create(".env.example", ENV_EXAMPLE);
  }
  await updateGitignore(project.root, report);

  // Edits to the site's own files.
  await edit(
    "package.json",
    addIngestToBuild,
    "the build runs `scratchrag ingest` first",
    "", // addIngestToBuild never gives up
  );
  if (project.nextConfigFile) {
    await edit(
      project.nextConfigFile,
      (text) => addTracingIncludes(text, INDEX_PATH),
      "ships the index with the chat route",
      `Add this inside the config object in ${project.nextConfigFile}:\n    ${tracingEntry(INDEX_PATH)}`,
    );
  } else {
    await create(ts ? "next.config.ts" : "next.config.mjs", newNextConfig(INDEX_PATH, ts));
  }
  const widgetTodo = `Add the chat widget to your root layout:\n    ${WIDGET_LINES.replace(/\n/g, "\n    ")}`;
  if (project.layoutFile) {
    await edit(project.layoutFile, addWidgetToLayout, "added <AskWidget />", widgetTodo);
  } else {
    report.todo.push(widgetTodo);
  }
  return report;
}

/**
 * Save the key in .env.local. With no key, leave a blank `LLM_API_KEY=` to fill in, unless
 * a key is already configured somewhere: .env.local outranks .env, so a blank line there
 * would hide a key kept in .env.
 */
async function setEnvKey(root: string, key: string, report: InitReport): Promise<void> {
  if (!key && hasApiKey(root)) return;
  const path = join(root, ".env.local");
  const line = `LLM_API_KEY=${key}`;
  if (!existsSync(path)) {
    await writeFile(path, `${line}\n`);
    report.created.push(".env.local");
    return;
  }

  const text = await readFile(path, "utf8");
  const current = /^LLM_API_KEY=(.*)$/m.exec(text);
  if (current && (current[1]?.trim() || !key)) {
    report.unchanged.push(".env.local (already has LLM_API_KEY)");
    return;
  }
  const updated = current
    ? text.replace(/^LLM_API_KEY=.*$/m, () => line)
    : `${text.trim() ? `${text.trimEnd()}\n` : ""}${line}\n`;
  await writeFile(path, updated);
  report.edited.push(".env.local: added LLM_API_KEY");
}

/**
 * Keep .env.local and the generated index out of git. Git is asked first, since a parent
 * folder's .gitignore (in a monorepo) may already cover them; otherwise .gitignore is read.
 */
async function updateGitignore(root: string, report: InitReport): Promise<void> {
  const path = join(root, ".gitignore");
  const text = existsSync(path) ? await readFile(path, "utf8") : "";
  const envIgnored = isGitIgnored(root, ".env.local") ?? ignoresEnvLocal(text);
  const indexIgnored = isGitIgnored(root, INDEX_PATH) ?? text.includes(INDEX_PATH);
  const missing = [
    ...(envIgnored ? [] : [".env.local"]),
    ...(indexIgnored ? [] : [`/${INDEX_PATH}`]),
  ];
  if (missing.length === 0) {
    report.unchanged.push(".gitignore (already set up)");
    return;
  }
  const block = `# scratchrag: the API key stays local; the index is rebuilt on every build\n${missing.join("\n")}\n`;
  await writeFile(path, text ? `${text.trimEnd()}\n\n${block}` : block);
  (text ? report.edited : report.created).push(
    text ? `.gitignore: ignores ${missing.join(", ")}` : ".gitignore",
  );
}

export interface InitFlags {
  name?: string;
  email?: string;
  /** Never prompt: take everything from flags and the environment. */
  yes: boolean;
}

/** The `scratchrag init` command. Returns the exit code. */
export async function runInit(cwd: string, flags: InitFlags): Promise<number> {
  const project = detectProject(cwd);
  console.log("\nscratchrag init: adding an AI assistant to this Next.js site\n");

  const haveKey = hasApiKey(cwd);
  const prompter = flags.yes || !process.stdin.isTTY ? null : terminalPrompter();
  let answers: InitAnswers;
  try {
    answers = await gatherAnswers({ name: flags.name, email: flags.email, haveKey }, prompter);
  } finally {
    prompter?.close();
  }

  const report = await initProject(project, answers);
  printReport(report);

  // Learn about the owner and build the index now, so the site can answer straight away.
  let indexed = true;
  try {
    loadEnvFiles(cwd);
    const config = await loadConfigFile(findConfigFile(cwd));
    await ingest(config, cwd, { relearn: true });
  } catch (error) {
    indexed = false;
    const message = error instanceof Error ? error.message : String(error);
    console.log(
      `\nCould not build the index yet: ${message}\nFix that, then run: npx scratchrag ingest\n`,
    );
  }

  // Nothing learned (no API key yet, or nothing found)? Starter files keep the bot useful.
  if (!hasKnowledgeFiles(cwd)) {
    const created = await writeStarterFiles(cwd, answers);
    for (const file of created)
      console.log(`  created  ${file} (a starter file: learn found nothing yet)`);
  }

  printNextSteps(haveKey || answers.apiKey !== "");
  return indexed ? 0 : 1;
}

/** True when the knowledge folder (learned/ included) holds at least one knowledge file. */
function hasKnowledgeFiles(root: string): boolean {
  const dir = join(root, KNOWLEDGE_DIR);
  if (!existsSync(dir)) return false;
  return readdirSync(dir, { recursive: true }).some((entry) => {
    const name = String(entry).replace(/\\/g, "/").split("/").at(-1) ?? "";
    return name.endsWith(".md") && !name.startsWith("_");
  });
}

/**
 * Write the starter knowledge files (about and contact hold one true sentence each; the
 * others only guidance in comments) without overwriting anything. Returns what was created.
 */
export async function writeStarterFiles(root: string, owner: InitAnswers): Promise<string[]> {
  const created: string[] = [];
  const files = { ...knowledgeFiles(owner), "eval.json": evalFile(owner) };
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, KNOWLEDGE_DIR, name);
    if (existsSync(path)) continue;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    created.push(`${KNOWLEDGE_DIR}/${name}`);
  }
  return created;
}

function printReport(report: InitReport): void {
  for (const file of report.created) console.log(`  created  ${file}`);
  for (const file of report.edited) console.log(`  edited   ${file}`);
  for (const file of report.unchanged) console.log(`  kept     ${file}`);
  if (report.todo.length > 0) {
    console.log("\nCould not do these safely, please do them by hand:");
    for (const step of report.todo) console.log(`  - ${step}`);
  }
}

function printNextSteps(haveKey: boolean): void {
  const steps = [
    ...(haveKey
      ? []
      : [
          `Paste your API key into .env.local (free Gemini key: ${KEY_URL}),\n     then run: npx scratchrag learn`,
        ]),
    'Start your site (npm run dev) and press Ctrl+K, or click ">_ ask ai".',
    "Nothing to write by hand: knowledge/learned/ is refreshed on every build from your site,\n     GitHub, blog and resume. Add your own .md files in knowledge/ for anything else.",
    "When you deploy, add LLM_API_KEY to your host's environment variables (e.g. Vercel).",
  ];
  console.log("Next steps:");
  steps.forEach((step, i) => {
    console.log(`  ${i + 1}. ${step}`);
  });
  console.log(
    `\nOptional, for a terminal-style site with an \`ask\` command:\n    ${INLINE_LINES.replace(/\n/g, "\n    ")}`,
  );
  console.log("\nCheck your setup any time with: npx scratchrag doctor\n");
}
