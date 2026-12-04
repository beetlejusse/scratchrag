// Tests for `scratchrag init` on throwaway project folders: project detection, the files it
// creates and edits in a create-next-app project, that a second run changes nothing, the
// src/app and JavaScript variants, API-key handling, the knowledge templates themselves,
// and the questions (re-asking on bad answers, flags when there is no terminal).
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectProject, initProject, writeStarterFiles } from "../src/cli/init";
import { gatherAnswers, type Prompter } from "../src/cli/questions";
import { botName, evalFile, knowledgeFiles } from "../src/cli/templates";
import { chunkDoc } from "../src/core/chunker";
import { loadEvalCases } from "../src/core/eval";
import { parseMarkdown } from "../src/core/markdown";

const owner = { name: "Ada Quill", email: "ada@example.com" };
const answers = { ...owner, apiKey: "" };

let root = "";
beforeEach(async () => {
  vi.stubEnv("LLM_API_KEY", "");
  root = await mkdtemp(join(tmpdir(), "scratchrag-init-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function write(files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
}
const read = (file: string) => readFile(join(root, file), "utf8");

/** The files of a fresh create-next-app project that init touches. */
const freshNextApp = () =>
  write({
    "package.json": `{\n  "name": "site",\n  "scripts": { "dev": "next dev", "build": "next build" },\n  "dependencies": { "next": "16.5.0", "react": "19.3.1" }\n}\n`,
    "tsconfig.json": "{}",
    "next.config.ts": `import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n  cacheComponents: true,\n};\n\nexport default nextConfig;\n`,
    "app/layout.tsx": `import "./globals.css";\n\nexport default function RootLayout({ children }: LayoutProps<"/">) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`,
    ".gitignore": "node_modules\n.env*\n",
  });

describe("detectProject", () => {
  it("finds the app folder, the language and the files to edit", async () => {
    await freshNextApp();
    expect(detectProject(root)).toEqual({
      root,
      appDir: "app",
      typescript: true,
      layoutFile: "app/layout.tsx",
      nextConfigFile: "next.config.ts",
    });
  });

  it("explains what is wrong with a folder it cannot set up", async () => {
    expect(() => detectProject(root)).toThrow(/No package.json/);
    await write({ "package.json": `{ "dependencies": { "react": "19" } }` });
    expect(() => detectProject(root)).toThrow(/"next" is not in package.json/);
    await write({ "package.json": `{ "dependencies": { "next": "16" } }`, "pages/index.js": "" });
    expect(() => detectProject(root)).toThrow(/App Router/);
  });
});

describe("initProject", () => {
  it("sets up a create-next-app project", async () => {
    await freshNextApp();
    const report = await initProject(detectProject(root), { ...answers, apiKey: "key-123" });

    expect(report.created).toEqual([
      "scratchrag.config.ts",
      "app/api/chat/route.ts",
      "knowledge/_README.md",
      ".env.local",
      ".env.example",
    ]);
    expect(report.edited.map((line) => line.split(":")[0])).toEqual([
      ".gitignore",
      "package.json",
      "next.config.ts",
      "app/layout.tsx",
    ]);
    expect(report.todo).toEqual([]);

    expect(await read("scratchrag.config.ts")).toContain(
      'owner: { name: "Ada Quill", email: "ada@example.com" }',
    );
    const route = await read("app/api/chat/route.ts");
    expect(route).toContain('import config from "../../../scratchrag.config";');
    expect(route).not.toMatch(/runtime|dynamic/); // not allowed with cacheComponents
    expect(await read(".env.local")).toBe("LLM_API_KEY=key-123\n");
    expect(await read(".gitignore")).toContain("/data/scratchrag-index.json");
    expect(await read(".gitignore")).not.toContain(".env.local"); // `.env*` covers it
    expect(JSON.parse(await read("package.json")).scripts.build).toBe(
      "scratchrag ingest && next build",
    );
    expect(await read("next.config.ts")).toContain("outputFileTracingIncludes");
    expect(await read("app/layout.tsx")).toContain("<AskWidget />");
  });

  it("changes nothing when run a second time", async () => {
    await freshNextApp();
    await initProject(detectProject(root), { ...answers, apiKey: "key-123" });
    const before = await read("app/layout.tsx");

    const again = await initProject(detectProject(root), { ...answers, apiKey: "other-key" });
    expect(again.created).toEqual([]);
    expect(again.edited).toEqual([]);
    expect(await read("app/layout.tsx")).toBe(before);
    expect(await read(".env.local")).toBe("LLM_API_KEY=key-123\n");
  });

  it("leaves knowledge to learn: only a guide, never templates, and never touches own files", async () => {
    await freshNextApp();
    await write({ "knowledge/me.md": "# Me\n\nMine." });
    await initProject(detectProject(root), answers);
    expect(await read("knowledge/_README.md")).toContain("learned/");
    expect(await read("knowledge/me.md")).toBe("# Me\n\nMine.");
    expect(existsSync(join(root, "knowledge/about.md"))).toBe(false);
  });

  it("writes starter files only as a fallback, without overwriting anything", async () => {
    await write({ "knowledge/about.md": "# About\n\nMine." });
    const created = await writeStarterFiles(root, answers);
    expect(created).toEqual([
      "knowledge/skills.md",
      "knowledge/experience.md",
      "knowledge/projects.md",
      "knowledge/contact.md",
      "knowledge/eval.json",
    ]);
    expect(await read("knowledge/about.md")).toBe("# About\n\nMine.");
  });

  it("supports src/app and JavaScript projects, and creates a missing next.config", async () => {
    await write({
      "package.json": `{ "dependencies": { "next": "15.5.0" } }`,
      "src/app/layout.jsx": "export default function L({ children }) { return children; }\n",
    });
    const report = await initProject(detectProject(root), answers);

    expect(await read("scratchrag.config.mjs")).toContain("// @ts-check");
    expect(await read("src/app/api/chat/route.js")).toContain(
      'import config from "../../../../scratchrag.config.mjs";',
    );
    expect(await read("next.config.mjs")).toContain("outputFileTracingIncludes");
    expect(report.todo).toEqual([expect.stringContaining("Add the chat widget")]);
  });

  it("leaves a blank key to fill in, unless a key is already configured", async () => {
    await freshNextApp();
    await initProject(detectProject(root), answers);
    expect(await read(".env.local")).toBe("LLM_API_KEY=\n");
  });

  it("never hides a key kept in .env behind a blank one in .env.local", async () => {
    await freshNextApp();
    await write({ ".env": "LLM_API_KEY=from-dotenv\n" });
    await initProject(detectProject(root), answers);
    expect(existsSync(join(root, ".env.local"))).toBe(false);
  });

  it("fills in an empty LLM_API_KEY line and keeps the rest of .env.local", async () => {
    await freshNextApp();
    await write({ ".env.local": "OTHER=1\nLLM_API_KEY=\n" });
    await initProject(detectProject(root), { ...answers, apiKey: "key-123" });
    expect(await read(".env.local")).toBe("OTHER=1\nLLM_API_KEY=key-123\n");
  });

  it("adds .env.local to a .gitignore that does not cover it", async () => {
    await freshNextApp();
    await write({ ".gitignore": "node_modules\n" });
    await initProject(detectProject(root), answers);
    expect(await read(".gitignore")).toContain("\n.env.local\n/data/scratchrag-index.json\n");
  });
});

describe("templates", () => {
  it("give the bot something true from day one, and nothing from unfilled files", () => {
    const ids = Object.entries(knowledgeFiles(owner)).flatMap(([file, source]) =>
      chunkDoc(parseMarkdown(source, file.replace(/\.md$/, ""))).map((chunk) => chunk.id),
    );
    expect(ids).toEqual(["about#about", "contact#contact"]);
  });

  it("write an eval file that eval accepts", async () => {
    await write({ "eval.json": evalFile(owner) });
    const cases = await loadEvalCases(join(root, "eval.json"));
    expect(cases.map((c) => c.expect[0])).toEqual(["about#about", "contact#contact"]);
  });

  it("derive a bot name from the owner's first name", () => {
    expect(botName("Ada Quill")).toBe("ada-bot");
    expect(botName("  ")).toBe("assistant");
  });
});

describe("gatherAnswers", () => {
  function fakePrompter(replies: string[]): Prompter & { asked: string[] } {
    const asked: string[] = [];
    const next = async (question: string) => {
      asked.push(question);
      return replies.shift() ?? "";
    };
    return { asked, ask: next, askHidden: next, close: () => {} };
  }

  it("asks for what is missing and re-asks until it is valid", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const prompter = fakePrompter(["", "Ada Quill", "not-an-email", "ada@example.com", " key "]);
    const result = await gatherAnswers({ haveKey: false }, prompter);
    expect(result).toEqual({ name: "Ada Quill", email: "ada@example.com", apiKey: "key" });
    expect(prompter.asked).toHaveLength(5);
  });

  it("skips questions answered by flags, and the key when one is configured", async () => {
    const prompter = fakePrompter([]);
    const result = await gatherAnswers({ ...owner, haveKey: true }, prompter);
    expect(result).toEqual({ ...owner, apiKey: "" });
    expect(prompter.asked).toEqual([]);
  });

  it("needs --name and --email without a terminal, and rejects a bad email flag", async () => {
    await expect(gatherAnswers({ haveKey: false }, null)).rejects.toThrow(/--name and --email/);
    await expect(
      gatherAnswers({ name: "Ada", email: "nope", haveKey: false }, null),
    ).rejects.toThrow(/not a valid email/);
  });
});
