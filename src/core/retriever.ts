// Retriever: the search box. It runs keyword search (BM25) and meaning search (vectors)
// side by side, fuses the two rankings with RRF, then uses MMR so near-duplicate chunks
// do not crowd the results. If the embedding API fails it falls back to BM25 alone, and
// if nothing matches at all it returns the "about" section so answers stay grounded.
import { BM25 } from "./bm25";
import type { ScratchragConfig } from "./config";
import { jaccard, mmr, rrf, type Scored } from "./hybrid";
import { embed } from "./llm";
import { type AliasMap, DEFAULT_ALIASES, mergeAliases, tokenize } from "./tokenize";
import type { Chunk, Hit, RagIndex } from "./types";
import { dot, l2normalize, topK } from "./vector";

/** "hybrid" is the full pipeline; "bm25" and "vector" run one method alone (for eval). */
export type SearchMode = "hybrid" | "bm25" | "vector";

export interface RetrieverOptions {
  /** Extra aliases on top of the built-in ones. */
  aliases?: Record<string, string>;
  /** Turns a question into a vector with the index's embedding model. Without it: BM25 only. */
  embedQuery?: (text: string) => Promise<number[]>;
  /** Default number of hits. Default 5. */
  k?: number;
  /** Candidates each method contributes before fusing. Default 20. */
  candidates?: number;
  /** MMR balance: 1 = pure relevance, lower = more variety. Default 0.7. */
  mmrLambda?: number;
  /** Section returned when nothing matches at all. Default "about". */
  fallbackSection?: string;
  /** Called when search quietly degrades (e.g. the embedding API failed). Default console.warn. */
  onWarning?: (message: string) => void;
}

export interface SearchOptions {
  /** How many hits to return. */
  k?: number;
  /** Only return chunks from this section, e.g. "projects". */
  section?: string;
  mode?: SearchMode;
}

/**
 * The text BM25 indexes for a chunk. `chunk.text` already starts with the heading
 * path ("[Projects › Bodhi]"), so adding it once more counts it twice: a cheap title boost.
 */
export function searchableText(chunk: Chunk): string {
  return `${chunk.headingPath.join(" ")}\n${chunk.text}`;
}

/** How many recent query embeddings to remember. */
const QUERY_CACHE_SIZE = 200;

export class Retriever {
  readonly chunks: Chunk[];
  private readonly aliases: AliasMap;
  private readonly bm25: BM25;
  private readonly tokenSets: Set<string>[];
  /** One normalized vector per chunk, or null when the index has no embeddings. */
  private readonly vectors: number[][] | null;
  private readonly queryVectors = new Map<string, Promise<number[]>>();
  private readonly settings: Required<Omit<RetrieverOptions, "aliases" | "embedQuery">>;
  private readonly embedQuery: ((text: string) => Promise<number[]>) | undefined;

  constructor(index: RagIndex, options: RetrieverOptions = {}) {
    this.chunks = index.chunks;
    this.aliases = mergeAliases(DEFAULT_ALIASES, options.aliases);

    const tokenized = this.chunks.map((chunk) => tokenize(searchableText(chunk), this.aliases));
    this.bm25 = new BM25(tokenized);
    this.tokenSets = tokenized.map((tokens) => new Set(tokens));

    const hasVectors =
      index.dims > 0 && this.chunks.every((chunk) => chunk.embedding?.length === index.dims);
    this.vectors = hasVectors ? this.chunks.map((chunk) => chunk.embedding ?? []) : null;

    this.embedQuery = options.embedQuery;
    this.settings = {
      k: options.k ?? 5,
      candidates: options.candidates ?? 20,
      mmrLambda: options.mmrLambda ?? 0.7,
      fallbackSection: options.fallbackSection ?? "about",
      onWarning: options.onWarning ?? ((message) => console.warn(`[scratchrag] ${message}`)),
    };
  }

  /** A Retriever wired to the config: query embeddings use the same model as the index. */
  static fromConfig(
    index: RagIndex,
    config: ScratchragConfig,
    options: Pick<RetrieverOptions, "onWarning"> = {},
  ): Retriever {
    const model = index.embedModel;
    let embedQuery: RetrieverOptions["embedQuery"];

    if (model && config.llm.apiKey) {
      embedQuery = async (text) => {
        const [vector] = await embed([text], {
          ...config.llm,
          model,
          dimensions: config.embeddings.dimensions,
          signal: AbortSignal.timeout(10_000),
        });
        return vector ?? [];
      };
    } else if (model) {
      (options.onWarning ?? console.warn)(
        "The index has embeddings but no API key is set, so search uses keywords only.",
      );
    }

    return new Retriever(index, {
      aliases: config.retrieval.aliases,
      k: config.retrieval.k,
      candidates: config.retrieval.candidates,
      mmrLambda: config.retrieval.mmrLambda,
      ...options,
      ...(embedQuery ? { embedQuery } : {}),
    });
  }

  /** True when the index has embeddings, so vector and hybrid search can work. */
  get hasEmbeddings(): boolean {
    return this.vectors !== null;
  }

  /** The search terms a query turns into. Handy for debugging misses. */
  queryTokens(query: string): string[] {
    return tokenize(query, this.aliases);
  }

  /** Rank chunks for a question, best first. */
  async search(query: string, options: SearchOptions = {}): Promise<Hit[]> {
    const { k = this.settings.k, section, mode = "hybrid" } = options;
    const inSection = (result: Scored) =>
      !section || this.chunks[result.index]?.section === section;
    const { candidates } = this.settings;

    const keyword = this.bm25
      .search(this.queryTokens(query), this.chunks.length)
      .filter(inSection)
      .slice(0, candidates);
    if (mode === "bm25") return this.toHits(keyword.slice(0, k), keyword, []);

    const queryVector = await this.queryVector(query);
    const meaning =
      queryVector && this.vectors
        ? topK(queryVector, this.vectors, this.chunks.length).filter(inSection).slice(0, candidates)
        : [];
    if (mode === "vector") return this.toHits(meaning.slice(0, k), [], meaning);

    const fused = rrf([keyword.map((r) => r.index), meaning.map((r) => r.index)]);
    // Nothing matched: fall back to the "about" section, unless the caller asked for a
    // specific section (then an empty result is the honest answer).
    if (fused.length === 0) return section ? [] : this.fallbackHits(k);

    const picked = mmr(fused, (a, b) => this.similarity(a, b), k, this.settings.mmrLambda);
    return this.toHits(picked, keyword, meaning);
  }

  /** Embed the query (cached), or return null and warn when that is not possible. */
  private async queryVector(query: string): Promise<number[] | null> {
    if (!this.vectors || !this.embedQuery) return null;

    let pending = this.queryVectors.get(query);
    if (!pending) {
      pending = this.embedQuery(query).then(l2normalize);
      this.queryVectors.set(query, pending);
      if (this.queryVectors.size > QUERY_CACHE_SIZE) {
        const oldest = this.queryVectors.keys().next().value;
        if (oldest !== undefined) this.queryVectors.delete(oldest);
      }
    }

    try {
      const vector = await pending;
      const dims = this.vectors[0]?.length ?? 0;
      if (vector.length !== dims) {
        throw new Error(`the query vector has ${vector.length} dimensions, the index has ${dims}`);
      }
      return vector;
    } catch (error) {
      this.queryVectors.delete(query);
      const reason = error instanceof Error ? error.message : String(error);
      this.settings.onWarning(`Meaning search unavailable, using keywords only: ${reason}`);
      return null;
    }
  }

  /** How alike two chunks are: cosine of their embeddings, or word overlap without them. */
  private similarity(a: number, b: number): number {
    if (this.vectors) return dot(this.vectors[a] ?? [], this.vectors[b] ?? []);
    return jaccard(this.tokenSets[a] ?? new Set(), this.tokenSets[b] ?? new Set());
  }

  private toHits(picked: Scored[], keyword: Scored[], meaning: Scored[]): Hit[] {
    const rankIn = (list: Scored[], index: number) => {
      const position = list.findIndex((r) => r.index === index);
      return position === -1 ? null : position + 1;
    };
    return picked.map((result) => ({
      chunk: this.chunks[result.index],
      score: result.score,
      bm25Rank: rankIn(keyword, result.index),
      vectorRank: rankIn(meaning, result.index),
    }));
  }

  /** Nothing matched: return the fallback section so the model still has true context. */
  private fallbackHits(k: number): Hit[] {
    return this.chunks
      .filter((chunk) => chunk.section === this.settings.fallbackSection)
      .slice(0, k)
      .map((chunk) => ({ chunk, score: 0, bm25Rank: null, vectorRank: null }));
  }
}
