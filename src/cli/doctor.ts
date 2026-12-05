// `scratchrag doctor`: checks a setup end to end and says how to fix each problem: the
// knowledge folder, the index (present, newer than the knowledge files, built with the
// configured embedding model), the API key, one real call to the chat and embedding
// models, and the Next.js wiring. API errors become plain advice; the key is never printed.
import { existsSync, readFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ScratchragConfig } from "../core/config";
import { readIndexFile } from "../core/index-file";
import { chatStream, embed, isQuotaExhausted, LlmApiError, RETRYABLE_STATUSES } from "../core/llm";
import type { RagIndex } from "../core/types";
import { lastLearned } from "../learn/learn";
import { findConfigFile, loadConfigFile } from "./config-file";
import { loadEnvFiles } from "./env";
import { isGitIgnored } from "./git";
import { ignoresEnvLocal } from "./project-edits";
import { KEY_URL } from "./questions";

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  label: string;
  status: CheckStatus;
  detail: string;
}

const ok = (label: string, detail: string): Check => ({ label, status: "ok", detail });
const warn = (label: string, detail: string): Check => ({ label, status: "warn", detail });
const fail = (label: string, detail: string): Check => ({ label, status: "fail", detail });

/** Run every check against a loaded config. */
export async function runChecks(config: ScratchragConfig, cwd: string): Promise<Check[]> {
  const checks: Check[] = [];
  const knowledgeDir = resolve(cwd, config.knowledgeDir);

  // Knowledge files, and when they last changed.
  const markdown = await listMarkdown(knowledgeDir);
  if (markdown === null) checks.push(fail("knowledge", `${config.knowledgeDir}/ not found`));
  else if (markdown.length === 0) {
    checks.push(fail("knowledge", `no .md files in ${config.knowledgeDir}/`));
  } else checks.push(ok("knowledge", `${markdown.length} files in ${config.knowledgeDir}/`));
  const newestEdit = markdown?.reduce((latest, file) => Math.max(latest, file.mtimeMs), 0) ?? 0;

  // The index.
  let index: RagIndex | null = null;
  try {
    index = await readIndexFile(resolve(cwd, config.indexPath));
    checks.push(indexCheck(index, config, newestEdit));
  } catch {
    checks.push(fail("index", `${config.indexPath} is missing: run npx scratchrag ingest`));
  }

  // The API key, then one real call to each model.
  const { llm } = config;
  if (!llm.apiKey) {
    checks.push(
      fail("API key", `LLM_API_KEY is not set: add it to .env.local (free key: ${KEY_URL})`),
    );
  } else {
    checks.push(ok("API key", "LLM_API_KEY is set"));
    checks.push(await chatCheck(config));
    if (config.embeddings.model !== "none") checks.push(await embeddingCheck(config, index));
  }

  if (config.learn.enabled) checks.push(await learnCheck(config, cwd));
  checks.push(...siteChecks(config, cwd));
  return checks;
}

/** Whether learn has written knowledge files yet, and when. */
async function learnCheck(config: ScratchragConfig, cwd: string): Promise<Check> {
  const last = await lastLearned(cwd, config.knowledgeDir);
  if (!last || last.files === 0) {
    return warn("learn", "nothing learned yet: run npx scratchrag learn");
  }
  const day = last.createdAt.slice(0, 10);
  return ok("learn", `${last.files} files in ${config.knowledgeDir}/learned/, last written ${day}`);
}

function indexCheck(index: RagIndex, config: ScratchragConfig, newestEdit: number): Check {
  const wanted = config.embeddings.model === "none" ? null : config.embeddings.model;
  const search = index.embedModel ? `embeddings from ${index.embedModel}` : "keyword-only";
  const summary = `${index.chunks.length} chunks, ${search}`;

  if (index.embedModel !== wanted) {
    const why = wanted && !index.embedModel ? " (was the API key missing during ingest?)" : "";
    return warn(
      "index",
      `${summary}, but the config uses ${wanted ?? "none"}${why}: run npx scratchrag ingest`,
    );
  }
  if (Date.parse(index.createdAt) < newestEdit) {
    return warn("index", `${summary}, older than your knowledge files: run npx scratchrag ingest`);
  }
  return ok("index", `${summary}, up to date`);
}

async function chatCheck(config: ScratchragConfig): Promise<Check> {
  const { llm } = config;
  try {
    const stream = chatStream({
      baseUrl: llm.baseUrl,
      apiKey: llm.apiKey,
      retries: llm.retries,
      model: llm.chatModel,
      messages: [{ role: "user", content: "Reply with the word OK." }],
    });
    for await (const _ of stream) {
      // Only whether the model answers matters, not what it says.
    }
    return ok("chat model", `${llm.chatModel} answered`);
  } catch (error) {
    return fail("chat model", explain(error, llm.chatModel, "llm.chatModel"));
  }
}

async function embeddingCheck(config: ScratchragConfig, index: RagIndex | null): Promise<Check> {
  const model = config.embeddings.model;
  try {
    const [vector = []] = await embed(["scratchrag doctor"], {
      ...config.llm,
      model,
      dimensions: config.embeddings.dimensions,
    });
    if (index && index.dims > 0 && index.dims !== vector.length) {
      return fail(
        "embeddings",
        `${model} gives ${vector.length} dimensions but the index has ${index.dims}: run npx scratchrag ingest`,
      );
    }
    return ok("embeddings", `${model} works (${vector.length} dimensions)`);
  } catch (error) {
    return fail("embeddings", explain(error, model, "embeddings.model"));
  }
}

/** An API error as advice. Messages never contain the key. */
export function explain(error: unknown, model: string, setting: string): string {
  if (error instanceof LlmApiError && error.status !== undefined) {
    const { status, message } = error;
    if (status === 404) return `${model} was not found: check ${setting} in your config`;
    if (status === 401 || status === 403 || (status === 400 && /api key/i.test(message))) {
      return "the API key was rejected: check LLM_API_KEY";
    }
    if (status === 429) {
      return isQuotaExhausted(message)
        ? `${model} is out of quota (free tiers reset daily): try later, or set ${setting} to another model`
        : "rate-limited right now: try again in a minute";
    }
    if (RETRYABLE_STATUSES.has(status)) {
      return `${model} is busy right now (HTTP ${status}): try again in a minute`;
    }
  }
  const text = error instanceof Error ? error.message : String(error);
  return (text.split("\n")[0] ?? text).slice(0, 200);
}

/** Checks for the Next.js side, when this is a Next.js project. */
function siteChecks(config: ScratchragConfig, cwd: string): Check[] {
  const read = (file: string) =>
    existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), "utf8") : null;
  const firstExisting = (files: string[]) => files.find((file) => existsSync(join(cwd, file)));

  const pkgText = read("package.json");
  const pkg = pkgText
    ? (JSON.parse(pkgText) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      })
    : null;
  const checks: Check[] = [];

  // Ask git when possible: a parent folder's .gitignore may be the one that covers it.
  const envIgnored = isGitIgnored(cwd, ".env.local") ?? ignoresEnvLocal(read(".gitignore") ?? "");
  if (read(".env.local") !== null && !envIgnored) {
    checks.push(
      fail(".gitignore", ".env.local is not ignored: add it, or your key could be committed"),
    );
  }
  if (!pkg?.dependencies?.next && !pkg?.devDependencies?.next) return checks;

  const appDir = ["app", "src/app"].find((dir) => existsSync(join(cwd, dir))) ?? "app";
  const exts = ["ts", "js", "tsx", "jsx"];
  const route = firstExisting(exts.map((ext) => `${appDir}/api/chat/route.${ext}`));
  checks.push(
    route
      ? ok("route", route)
      : fail("route", `no ${appDir}/api/chat/route.ts: run npx scratchrag init`),
  );

  const nextConfig = firstExisting(
    ["ts", "mjs", "js", "cjs", "mts"].map((e) => `next.config.${e}`),
  );
  checks.push(
    nextConfig && read(nextConfig)?.includes(config.indexPath)
      ? ok("next.config", "ships the index with the chat route")
      : warn(
          "next.config",
          `outputFileTracingIncludes is missing ${config.indexPath}: hosts like Vercel will deploy the route without it`,
        ),
  );

  // `"build": "scratchrag ingest && next build"` or `"prebuild": "scratchrag ingest"`.
  const buildScripts = `${pkg.scripts?.prebuild ?? ""} ${pkg.scripts?.build ?? ""}`;
  checks.push(
    buildScripts.includes("scratchrag ingest")
      ? ok("build script", "rebuilds the index on every build")
      : warn("build script", `does not run scratchrag ingest: deploys won't rebuild the index`),
  );

  const layout = firstExisting(exts.map((ext) => `${appDir}/layout.${ext}`));
  checks.push(
    layout && read(layout)?.includes("AskWidget")
      ? ok("widget", `<AskWidget /> is in ${layout}`)
      : warn("widget", `<AskWidget /> is not in the root layout (fine if you only use AskInline)`),
  );
  return checks;
}

/** Every .md file under `dir` with its modification time, or null if `dir` is missing. */
async function listMarkdown(dir: string): Promise<{ mtimeMs: number }[] | null> {
  if (!existsSync(dir)) return null;
  const names = (await readdir(dir, { recursive: true })).filter((name) => name.endsWith(".md"));
  return Promise.all(names.map((name) => stat(join(dir, name))));
}

const ICONS: Record<CheckStatus, string> = { ok: "✓", warn: "!", fail: "✗" };

/** The `scratchrag doctor` command. Returns the exit code: 1 if anything failed. */
export async function runDoctor(cwd: string, configPath?: string): Promise<number> {
  console.log("\nscratchrag doctor\n");
  let config: ScratchragConfig;
  try {
    loadEnvFiles(cwd);
    config = await loadConfigFile(findConfigFile(cwd, configPath));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  ✗ config         ${message.replace(/\n/g, " ")}\n`);
    return 1;
  }

  const checks = [ok("config", "valid"), ...(await runChecks(config, cwd))];
  for (const check of checks) {
    console.log(`  ${ICONS[check.status]} ${check.label.padEnd(13)}  ${check.detail}`);
  }

  const failed = checks.filter((check) => check.status === "fail").length;
  const warned = checks.filter((check) => check.status === "warn").length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  console.log(
    failed + warned === 0
      ? "\nEverything looks good.\n"
      : `\n${plural(failed, "problem")}, ${plural(warned, "warning")}.\n`,
  );
  return failed > 0 ? 1 : 0;
}
