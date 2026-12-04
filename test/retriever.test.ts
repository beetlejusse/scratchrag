// Tests for the Retriever: BM25 behaviour (heading boost, k, section filter, aliases),
// hybrid search with a fake embedder, MMR, and the fallbacks (embedding failure ->
// BM25 only; nothing matches -> the "about" section).
import { describe, expect, it, vi } from "vitest";
import { Retriever } from "../src/core/retriever";
import type { Chunk, RagIndex } from "../src/core/types";
import { l2normalize } from "../src/core/vector";

function chunk(id: string, headingPath: string[], body: string, embedding?: number[]): Chunk {
  const [docId = ""] = id.split("#");
  const text = `[${headingPath.join(" › ")}]\n${body}`;
  const base = { id, docId, section: docId, title: docId, headingPath, text, tokens: 0, hash: id };
  return embedding ? { ...base, embedding: l2normalize(embedding) } : base;
}

function indexOf(chunks: Chunk[]): RagIndex {
  const dims = chunks[0]?.embedding?.length ?? 0;
  return { version: 1, createdAt: "", embedModel: dims ? "fake" : null, dims, chunks };
}

const ids = (hits: { chunk: Chunk }[]) => hits.map((h) => h.chunk.id);

describe("Retriever with BM25 only", () => {
  const chunks = [
    chunk(
      "about#about",
      ["About"],
      "Juno built Loomstat, Paperkite and a few other tools over the years.",
    ),
    chunk("projects#loomstat", ["Projects", "Loomstat"], "A privacy-friendly analytics tool."),
    chunk(
      "projects#paperkite",
      ["Projects", "Paperkite"],
      "An offline-first notes app using PostgreSQL.",
    ),
    chunk("skills#languages", ["Skills", "Languages"], "TypeScript, Go and SQL."),
    chunk("contact#contact", ["Contact"], "Email Juno about projects."),
    chunk("skills#tools", ["Skills", "Tools"], "Docker and GitHub Actions."),
  ];
  const retriever = new Retriever(indexOf(chunks));

  it("ranks the chunk whose heading names the topic first", async () => {
    expect(ids(await retriever.search("Tell me about Loomstat"))[0]).toBe("projects#loomstat");
  });

  it("returns hits best first with 1-based BM25 ranks", async () => {
    const hits = await retriever.search("projects", { mode: "bm25", k: 10 });
    expect(hits.map((h) => h.bm25Rank)).toEqual(hits.map((_, i) => i + 1));
    expect(hits.every((h) => h.vectorRank === null)).toBe(true);
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i]?.score).toBeLessThanOrEqual(hits[i - 1]?.score ?? Number.POSITIVE_INFINITY);
    }
  });

  it("returns 5 hits by default and respects k", async () => {
    expect(await retriever.search("juno skills projects tools typescript")).toHaveLength(5);
    expect(await retriever.search("juno skills projects tools typescript", { k: 2 })).toHaveLength(
      2,
    );
  });

  it("filters by section", async () => {
    const hits = await retriever.search("tools", { section: "skills" });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.chunk.section === "skills")).toBe(true);
  });

  it("falls back to the about section when nothing matches", async () => {
    const hits = await retriever.search("kubernetes");
    expect(ids(hits)).toEqual(["about#about"]);
    expect(hits[0]).toMatchObject({ score: 0, bm25Rank: null, vectorRank: null });
  });

  it("does not fall back to about when a section filter finds nothing", async () => {
    expect(await retriever.search("kubernetes", { section: "projects" })).toEqual([]);
  });

  it("returns [] in bm25 mode when nothing matches", async () => {
    expect(await retriever.search("what is it?", { mode: "bm25" })).toEqual([]);
  });

  it("applies user aliases to chunks and queries", async () => {
    expect(ids(await retriever.search("pg", { mode: "bm25" }))).toEqual([]);
    const withAlias = new Retriever(indexOf(chunks), { aliases: { pg: "postgresql" } });
    expect(ids(await withAlias.search("pg"))[0]).toBe("projects#paperkite");
    expect(withAlias.queryTokens("pg")).toEqual(["postgresql"]);
  });
});

describe("Retriever with embeddings", () => {
  // Hand-made 3-d "meaning" vectors: [jobs, plants, notes].
  const chunks = [
    chunk("about#about", ["About"], "Juno lives in Porto.", [0.3, 0.3, 0.3]),
    chunk(
      "experience#harbourlight",
      ["Experience", "Harbourlight"],
      "Senior engineer, 2023 to present.",
      [1, 0, 0],
    ),
    chunk(
      "projects#ferngrid",
      ["Projects", "Ferngrid"],
      "A watering system for balcony ferns.",
      [0, 1, 0],
    ),
    chunk("projects#paperkite-1", ["Projects", "Paperkite"], "Offline-first notes app.", [0, 0, 1]),
    chunk(
      "projects#paperkite-2",
      ["Projects", "Paperkite"],
      "Notes sync with a CRDT.",
      [0, 0.05, 1],
    ),
    chunk(
      "projects#loomstat",
      ["Projects", "Loomstat"],
      "Analytics app for static sites.",
      [0, 0.6, 0.6],
    ),
  ];
  const meaning: Record<string, number[]> = {
    "Where does Juno work right now?": [1, 0, 0],
    "What keeps houseplants alive?": [0, 1, 0],
    "Tell me about the notes app": [0, 0.1, 1],
  };
  const embedQuery = vi.fn(async (text: string) => meaning[text] ?? [0, 0, 0]);

  it("finds what keywords miss", async () => {
    const retriever = new Retriever(indexOf(chunks), { embedQuery });
    const question = "What keeps houseplants alive?";

    expect(ids(await retriever.search(question, { mode: "bm25" }))).toEqual([]);
    expect(ids(await retriever.search(question, { mode: "vector" }))[0]).toBe("projects#ferngrid");
    const hybrid = await retriever.search(question);
    expect(ids(hybrid).slice(0, 2)).toContain("projects#ferngrid");
    expect(hybrid.find((h) => h.chunk.id === "projects#ferngrid")?.vectorRank).toBe(1);
  });

  it("uses MMR to keep a near-duplicate out of the top results", async () => {
    const retriever = new Retriever(indexOf(chunks), { embedQuery });
    const top2 = ids(await retriever.search("Tell me about the notes app", { k: 2 }));
    expect(top2).toEqual(["projects#paperkite-1", "projects#loomstat"]);

    // With MMR switched off (pure relevance), both halves of Paperkite take the top 2.
    const noMmr = new Retriever(indexOf(chunks), { embedQuery, mmrLambda: 1 });
    expect(ids(await noMmr.search("Tell me about the notes app", { k: 2 }))).toEqual([
      "projects#paperkite-1",
      "projects#paperkite-2",
    ]);
  });

  it("embeds a repeated question only once", async () => {
    const counting = vi.fn(async (text: string) => meaning[text] ?? [0, 0, 0]);
    const retriever = new Retriever(indexOf(chunks), { embedQuery: counting });
    await retriever.search("Where does Juno work right now?");
    await retriever.search("Where does Juno work right now?", { mode: "vector" });
    expect(counting).toHaveBeenCalledTimes(1);
  });

  it("falls back to BM25 and warns when the embedding API fails", async () => {
    const onWarning = vi.fn();
    const failing = new Retriever(indexOf(chunks), {
      embedQuery: async () => {
        throw new Error("HTTP 503");
      },
      onWarning,
    });
    const hits = await failing.search("offline notes app");
    const keywordHits = await failing.search("offline notes app", { mode: "bm25" });
    expect(ids(hits).sort()).toEqual(ids(keywordHits).sort());
    expect(hits.every((h) => h.vectorRank === null && h.bm25Rank !== null)).toBe(true);
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining("HTTP 503"));
  });

  it("warns and uses BM25 when the query vector has the wrong size", async () => {
    const onWarning = vi.fn();
    const retriever = new Retriever(indexOf(chunks), { embedQuery: async () => [1, 0], onWarning });
    expect((await retriever.search("Ferngrid"))[0]?.chunk.id).toBe("projects#ferngrid");
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining("2 dimensions"));
  });

  it("reports whether the index has embeddings", () => {
    expect(new Retriever(indexOf(chunks)).hasEmbeddings).toBe(true);
    expect(new Retriever(indexOf([chunk("a#a", ["A"], "x")])).hasEmbeddings).toBe(false);
  });
});
