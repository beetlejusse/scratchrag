// Shared data shapes passed between the parser, chunker, index file and retriever.
// Types only, no logic. Later milestones add agent types here.

/** One heading section of a Markdown file, before chunking. */
export interface DocSection {
  /** Titles of the enclosing headings, outermost first, e.g. ["Projects", "Bodhi"]. */
  headingPath: string[];
  /** The section's own text, without its heading line. */
  body: string;
}

/** A parsed knowledge file. */
export interface MarkdownDoc {
  /** File path relative to the knowledge folder, without ".md", e.g. "projects". */
  docId: string;
  title: string;
  /** Section name used for filtering, e.g. "projects". Defaults to the docId's folder. */
  section: string;
  url?: string;
  sections: DocSection[];
}

/** The unit of retrieval: a small piece of a document that fits the token budget. */
export interface Chunk {
  /** Stable id: "<docId>#<heading-slug>", plus "-1", "-2"... when a section splits. */
  id: string;
  docId: string;
  section: string;
  title: string;
  url?: string;
  headingPath: string[];
  /** Contextual header plus body, e.g. "[Projects › Bodhi]\nBodhi is...". */
  text: string;
  /** Estimated token count of `text` (characters / 4). */
  tokens: number;
  /** SHA-1 of `text`. Unchanged hash means the embedding can be reused. */
  hash: string;
  /** Normalized, quantized embedding of `text`. Absent in a BM25-only index. */
  embedding?: number[];
}

/** The JSON index file written by ingest and loaded by the server. */
export interface RagIndex {
  version: 1;
  /** ISO timestamp of the build. */
  createdAt: string;
  /** Embedding model used, or null for a BM25-only index. */
  embedModel: string | null;
  /** Embedding vector length, 0 for a BM25-only index. */
  dims: number;
  chunks: Chunk[];
}

/** One search result: a chunk plus how well and where it ranked. */
export interface Hit {
  chunk: Chunk;
  /** Relevance score, higher is better: RRF for hybrid search, else that method's own score. */
  score: number;
  /** 1-based position in the BM25 candidates, or null if BM25 did not rank the chunk. */
  bm25Rank: number | null;
  /** 1-based position in the vector candidates, or null if vector search did not rank it. */
  vectorRank: number | null;
}
