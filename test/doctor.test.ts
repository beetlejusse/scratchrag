// Tests for `scratchrag doctor` against the fake API and a throwaway project: a healthy
// setup passes every check; a stale or mismatched index, a missing route or an unignored
// .env.local are flagged; and API errors become advice that never contains the key.
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Check, explain, runChecks } from "../src/cli/doctor";
import { defineConfig } from "../src/core/config";
import { writeIndex } from "../src/core/index-file";
import { LlmApiError } from "../src/core/llm";
import type { RagIndex } from "../src/core/types";
import { type FakeLlm, type FakeLlmOptions, startFakeLlm } from "./fake-llm";

let root = "";
let fake: FakeLlm | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "scratchrag-doctor-"));
});
afterEach(async () => {
  await fake?.close();
  fake = undefined;
  await rm(root, { recursive: true, force: true });
});

async function write(files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
}

const index = (overrides: Partial<RagIndex> = {}): RagIndex => ({
  version: 1,
  createdAt: new Date().toISOString(),
  embedModel: "test-embed",
  dims: 4,
  chunks: [],
  ...overrides,
});

/** A complete, healthy site. */
async function healthySite() {
  await write({
    "knowledge/about.md": "# About\n\nAda.",
    "package.json": `{ "scripts": { "build": "scratchrag ingest && next build" }, "dependencies": { "next": "16" } }`,
    "app/api/chat/route.ts": "export const POST = handler;",
    "app/layout.tsx": "<body>{children}<AskWidget /></body>",
    "next.config.ts": `const nextConfig = { outputFileTracingIncludes: { "/api/chat": ["./data/scratchrag-index.json"] } };`,
    ".env.local": "LLM_API_KEY=test-key\n",
    ".gitignore": ".env*\n",
    "knowledge/learned/_cache.json": JSON.stringify({
      version: 1,
      fingerprint: "f",
      createdAt: "2026-12-01T10:00:00.000Z",
      files: [{ name: "about", title: "About", markdown: "# About\n\nAda." }],
      images: {},
      remote: {},
    }),
  });
  await writeIndex(join(root, "data/scratchrag-index.json"), index());
}

async function check(fakeOptions: FakeLlmOptions = {}, extra: { apiKey?: string } = {}) {
  fake = await startFakeLlm({ chat: () => ["OK"], ...fakeOptions });
  const config = defineConfig({
    owner: { name: "Ada Quill", email: "ada@example.com" },
    llm: {
      baseUrl: fake.baseUrl,
      apiKey: "apiKey" in extra ? extra.apiKey : "test-key",
      chatModel: "test-chat",
      retries: 0,
    },
    embeddings: { model: "test-embed" },
  });
  return runChecks(config, root);
}

const byLabel = (checks: Check[]) =>
  Object.fromEntries(checks.map((c) => [c.label, `${c.status}: ${c.detail}`]));

describe("runChecks", () => {
  it("passes every check on a healthy site, with one real call to each model", async () => {
    await healthySite();
    const checks = await check();
    expect(checks.filter((c) => c.status !== "ok")).toEqual([]);
    expect(byLabel(checks)).toMatchObject({
      knowledge: "ok: 1 files in knowledge/",
      index: "ok: 0 chunks, embeddings from test-embed, up to date",
      "chat model": "ok: test-chat answered",
      embeddings: "ok: test-embed works (4 dimensions)",
      learn: "ok: 1 files in knowledge/learned/, last written 2026-12-01",
    });
    const paths = fake?.requests.map((r) => r.path.split("/").at(-1));
    expect(paths?.sort()).toEqual(["completions", "embeddings"]);
  });

  it("warns when learn has not written anything yet", async () => {
    await healthySite();
    await rm(join(root, "knowledge/learned"), { recursive: true });
    expect(byLabel(await check()).learn).toBe(
      "warn: nothing learned yet: run npx scratchrag learn",
    );
  });

  it("flags a stale index, a keyword-only index and a missing route", async () => {
    await healthySite();
    await rm(join(root, "app/api"), { recursive: true });
    await writeIndex(
      join(root, "data/scratchrag-index.json"),
      index({ embedModel: null, dims: 0, createdAt: "2020-01-01T00:00:00.000Z" }),
    );
    const checks = byLabel(await check());
    expect(checks.index).toMatch(/^warn: .*keyword-only.*API key missing during ingest/);
    expect(checks.route).toMatch(/^fail: .*run npx scratchrag init/);

    await writeIndex(
      join(root, "data/scratchrag-index.json"),
      index({ createdAt: "2020-01-01T00:00:00.000Z" }),
    );
    const now = new Date();
    await utimes(join(root, "knowledge/about.md"), now, now);
    expect(byLabel(await check()).index).toMatch(/^warn: .*older than your knowledge files/);
  });

  it("flags a missing key and skips the model calls", async () => {
    await healthySite();
    const checks = await check({}, { apiKey: undefined });
    expect(byLabel(checks)["API key"]).toMatch(/^fail: LLM_API_KEY is not set/);
    expect(fake?.requests).toHaveLength(0);
  });

  it("explains a missing model, and warns when .env.local could be committed", async () => {
    await healthySite();
    await write({ ".gitignore": "node_modules\n" });
    const checks = byLabel(
      await check({ failWith: { status: 404, body: '{"error":"model not found"}' } }),
    );
    expect(checks["chat model"]).toBe(
      "fail: test-chat was not found: check llm.chatModel in your config",
    );
    expect(checks[".gitignore"]).toMatch(/^fail: .env.local is not ignored/);
  });

  it("accepts the index being rebuilt by a prebuild script", async () => {
    await healthySite();
    await write({
      "package.json": `{ "scripts": { "prebuild": "scratchrag ingest", "build": "next build" }, "dependencies": { "next": "16" } }`,
    });
    expect(byLabel(await check())["build script"]).toBe("ok: rebuilds the index on every build");
  });

  it("notices a missing index and an embedding model with different dimensions", async () => {
    await healthySite();
    await writeIndex(join(root, "data/scratchrag-index.json"), index({ dims: 8 }));
    expect(byLabel(await check()).embeddings).toMatch(/4 dimensions but the index has 8/);

    await rm(join(root, "data"), { recursive: true });
    expect(byLabel(await check()).index).toMatch(/^fail: .*missing: run npx scratchrag ingest/);
  });
});

describe("explain", () => {
  it("turns API errors into advice", () => {
    const error = (status: number, message = "") => new LlmApiError(message, status);
    expect(explain(error(400, "API key not valid"), "m", "llm.chatModel")).toBe(
      "the API key was rejected: check LLM_API_KEY",
    );
    expect(explain(error(403), "m", "x")).toMatch(/key was rejected/);
    expect(explain(error(429), "m", "x")).toMatch(/rate-limited/);
    expect(explain(error(429, "You exceeded your current quota"), "m", "llm.chatModel")).toBe(
      "m is out of quota (free tiers reset daily): try later, or set llm.chatModel to another model",
    );
    expect(explain(error(503), "m", "x")).toBe(
      "m is busy right now (HTTP 503): try again in a minute",
    );
    expect(explain(new Error("first line\nsecond"), "m", "x")).toBe("first line");
  });
});
