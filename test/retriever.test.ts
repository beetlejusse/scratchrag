// Tests for the Retriever: heading-path boost, k, section filter, Hit fields,
// user aliases and no-match behaviour.
import { describe, expect, it } from "vitest";
import { Retriever } from "../src/core/retriever";
import type { Chunk, RagIndex } from "../src/core/types";

function chunk(id: string, headingPath: string[], body: string): Chunk {
  const [docId = ""] = id.split("#");
  const text = `[${headingPath.join(" › ")}]\n${body}`;
  return { id, docId, section: docId, title: docId, headingPath, text, tokens: 0, hash: id };
}

function indexOf(chunks: Chunk[]): RagIndex {
  return { version: 1, createdAt: "", embedModel: null, dims: 0, chunks };
}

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

describe("Retriever", () => {
  it("ranks the chunk whose heading names the topic first", () => {
    expect(retriever.search("Tell me about Loomstat")[0]?.chunk.id).toBe("projects#loomstat");
  });

  it("returns hits best first with 1-based BM25 ranks", () => {
    const hits = retriever.search("projects", { k: 10 });
    expect(hits.map((h) => h.bm25Rank)).toEqual(hits.map((_, i) => i + 1));
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i]?.score).toBeLessThanOrEqual(hits[i - 1]?.score ?? Number.POSITIVE_INFINITY);
    }
  });

  it("returns 5 hits by default and respects k", () => {
    expect(retriever.search("juno skills projects tools typescript")).toHaveLength(5);
    expect(retriever.search("juno skills projects tools typescript", { k: 2 })).toHaveLength(2);
  });

  it("filters by section", () => {
    const hits = retriever.search("tools", { section: "skills" });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.chunk.section === "skills")).toBe(true);
  });

  it("returns [] when nothing matches", () => {
    expect(retriever.search("kubernetes")).toEqual([]);
    expect(retriever.search("what is it?")).toEqual([]);
  });

  it("applies user aliases to chunks and queries", () => {
    expect(retriever.search("pg")).toEqual([]);
    const withAlias = new Retriever(indexOf(chunks), { aliases: { pg: "postgresql" } });
    expect(withAlias.search("pg")[0]?.chunk.id).toBe("projects#paperkite");
    expect(withAlias.queryTokens("pg")).toEqual(["postgresql"]);
  });
});
