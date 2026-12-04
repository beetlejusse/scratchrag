// Tests for the index file: buildIndex() writes valid JSON with one chunk per line and
// fails clearly on an empty folder; loadIndex() reads it back, checks it and caches it.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineConfig } from "../src/core/config";
import {
  buildIndex,
  loadIndex,
  readIndexFile,
  serializeIndex,
  writeIndex,
} from "../src/core/index-file";
import type { RagIndex } from "../src/core/types";
import { magnitude } from "../src/core/vector";
import { type FakeLlm, startFakeLlm } from "./fake-llm";

const config = defineConfig({ owner: { name: "Test Owner", email: "owner@example.com" } });

describe("buildIndex", () => {
  let cwd = "";
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "scratchrag-"));
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it("writes a BM25-only index of every chunk", async () => {
    await mkdir(join(cwd, "knowledge"));
    await writeFile(join(cwd, "knowledge", "about.md"), "---\nsection: about\n---\n# About\nHi.");
    await writeFile(join(cwd, "knowledge", "skills.md"), "# Skills\n## Languages\nGo, TypeScript");

    const result = await buildIndex(config, { cwd });
    expect(result.docCount).toBe(2);
    expect(result.indexPath).toBe(join(cwd, "data", "scratchrag-index.json"));

    const written = JSON.parse(await readFile(result.indexPath, "utf8")) as RagIndex;
    expect(written).toMatchObject({ version: 1, embedModel: null, dims: 0 });
    expect(written.chunks.map((c) => c.id)).toEqual(["about#about", "skills#languages"]);
    expect(written).toEqual(result.index);
  });

  it("fails clearly when the knowledge folder has no Markdown files", async () => {
    await mkdir(join(cwd, "knowledge"));
    await expect(buildIndex(config, { cwd })).rejects.toThrow(/No Markdown files found/);
  });
});

describe("serializeIndex", () => {
  it("puts one chunk per line and round-trips through JSON.parse", () => {
    const index: RagIndex = {
      version: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      embedModel: null,
      dims: 0,
      chunks: [
        {
          id: "a#a",
          docId: "a",
          section: "a",
          title: "A",
          headingPath: ["A"],
          text: "[A]\nx",
          tokens: 2,
          hash: "h1",
        },
        {
          id: "b#b",
          docId: "b",
          section: "b",
          title: "B",
          headingPath: ["B"],
          text: "[B]\ny",
          tokens: 2,
          hash: "h2",
        },
      ],
    };
    const json = serializeIndex(index);
    expect(JSON.parse(json)).toEqual(index);
    expect(json.split("\n").filter((line) => line.includes('"hash"'))).toHaveLength(2);
  });
});

describe("loadIndex", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "scratchrag-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const index: RagIndex = {
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    embedModel: null,
    dims: 0,
    chunks: [],
  };

  it("reads an index back and reuses the same instance", async () => {
    const path = join(dir, "index.json");
    await writeIndex(path, index);
    const first = await loadIndex(path);
    expect(first).toEqual(index);
    expect(await loadIndex(path)).toBe(first);
  });

  it("tells you to run ingest when the file is missing", async () => {
    await expect(loadIndex(join(dir, "missing.json"))).rejects.toThrow(/scratchrag ingest/);
  });

  it("rejects an index with another format version", async () => {
    const path = join(dir, "old.json");
    await writeFile(path, JSON.stringify({ ...index, version: 0 }));
    await expect(readIndexFile(path)).rejects.toThrow(/format version 0, expected 1/);
  });

  it("does not cache a failed load", async () => {
    const path = join(dir, "later.json");
    await expect(loadIndex(path)).rejects.toThrow();
    await writeIndex(path, index);
    expect(await loadIndex(path)).toEqual(index);
  });
});

describe("buildIndex with embeddings", () => {
  let cwd = "";
  let fake: FakeLlm;
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "scratchrag-"));
    await mkdir(join(cwd, "knowledge"));
    await writeFile(join(cwd, "knowledge", "about.md"), "# About\nJuno builds offline-first apps.");
    await writeFile(join(cwd, "knowledge", "skills.md"), "# Skills\nTypeScript and Go.");
    fake = await startFakeLlm();
  });
  afterEach(async () => {
    await fake.close();
    await rm(cwd, { recursive: true, force: true });
  });

  const withApi = (model = "test-embed") =>
    defineConfig({
      owner: { name: "Test Owner", email: "owner@example.com" },
      llm: { baseUrl: fake.baseUrl, apiKey: "test-key" },
      embeddings: { model },
    });

  it("embeds every chunk with normalized, quantized vectors", async () => {
    const result = await buildIndex(withApi(), { cwd });
    expect(result.embeddedIds).toEqual(new Set(["about#about", "skills#skills"]));
    expect(result.cachedCount).toBe(0);
    expect(result.index).toMatchObject({ embedModel: "test-embed", dims: 4 });

    for (const chunk of result.index.chunks) {
      const vector = chunk.embedding ?? [];
      expect(magnitude(vector)).toBeCloseTo(1, 4);
      expect(vector.every((x) => Number(x.toFixed(5)) === x)).toBe(true);
    }
  });

  it("reuses every embedding on a second build", async () => {
    await buildIndex(withApi(), { cwd });
    const second = await buildIndex(withApi(), { cwd });
    expect(fake.requests).toHaveLength(1);
    expect(second.embeddedIds.size).toBe(0);
    expect(second.cachedCount).toBe(2);
    expect(second.index.chunks.every((c) => c.embedding?.length === 4)).toBe(true);
  });

  it("re-embeds only the chunk whose text changed", async () => {
    await buildIndex(withApi(), { cwd });
    await writeFile(join(cwd, "knowledge", "skills.md"), "# Skills\nTypeScript, Go and Rust.");
    const second = await buildIndex(withApi(), { cwd });
    expect(second.embeddedIds).toEqual(new Set(["skills#skills"]));
    expect(fake.requests[1]?.body.input).toEqual(["[Skills]\nTypeScript, Go and Rust."]);
  });

  it("re-embeds everything when the model changes", async () => {
    await buildIndex(withApi("model-a"), { cwd });
    const second = await buildIndex(withApi("model-b"), { cwd });
    expect(second.embeddedIds.size).toBe(2);
    expect(second.index.embedModel).toBe("model-b");
  });

  it('builds a BM25-only index with no API key or with model "none"', async () => {
    const noKey = await buildIndex(defineConfig({ ...withApi(), llm: { baseUrl: fake.baseUrl } }), {
      cwd,
    });
    expect(noKey.bm25OnlyReason).toMatch(/no API key/);
    expect(noKey.index).toMatchObject({ embedModel: null, dims: 0 });

    const none = await buildIndex(withApi("none"), { cwd });
    expect(none.bm25OnlyReason).toMatch(/"none"/);
    expect(none.index.chunks.some((c) => c.embedding)).toBe(false);
    expect(fake.requests).toHaveLength(0);
  });

  it("fails clearly on a bad API key", async () => {
    await fake.close();
    fake = await startFakeLlm({ failWith: { status: 401, body: '{"error":"API key not valid"}' } });
    await expect(buildIndex(withApi(), { cwd })).rejects.toThrow(
      /HTTP 401[\s\S]*Check the API key/,
    );
  });
});
