// BM25 keyword index (Okapi BM25). Scores how well each document matches a query:
// rare words count more than common ones (idf), repeats help but with diminishing
// returns (k1), and long documents are penalised a little (b). An inverted index
// (term -> documents containing it) means a search only touches matching documents.

export interface BM25Params {
  /** How quickly repeated terms stop adding score. */
  k1: number;
  /** How much document length matters: 0 = not at all, 1 = fully. */
  b: number;
}

export const DEFAULT_BM25_PARAMS: BM25Params = { k1: 1.2, b: 0.75 };

export interface BM25Result {
  /** Position of the document in the array passed to the constructor. */
  index: number;
  score: number;
}

interface Posting {
  doc: number;
  /** Term frequency: how many times the term appears in this document. */
  tf: number;
}

export class BM25 {
  private readonly postings = new Map<string, Posting[]>();
  private readonly docLengths: number[];
  private readonly avgDocLength: number;

  constructor(
    docs: string[][],
    private readonly params: BM25Params = DEFAULT_BM25_PARAMS,
  ) {
    this.docLengths = docs.map((tokens) => tokens.length);
    const totalLength = this.docLengths.reduce((sum, length) => sum + length, 0);
    this.avgDocLength = docs.length > 0 ? totalLength / docs.length : 0;

    docs.forEach((tokens, doc) => {
      const counts = new Map<string, number>();
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      for (const [term, tf] of counts) {
        const list = this.postings.get(term) ?? [];
        list.push({ doc, tf });
        this.postings.set(term, list);
      }
    });
  }

  /** Number of documents in the index. */
  get size(): number {
    return this.docLengths.length;
  }

  /** Inverse document frequency: high for rare terms, near zero for terms in every document. */
  idf(term: string): number {
    const df = this.postings.get(term)?.length ?? 0;
    return Math.log(1 + (this.size - df + 0.5) / (df + 0.5));
  }

  /** The top `k` documents for the query, best first. Returns [] when nothing matches. */
  search(queryTokens: string[], k: number): BM25Result[] {
    const { k1, b } = this.params;
    const scores = new Map<number, number>();

    // Each distinct query term counts once, even if the question repeats it.
    for (const term of new Set(queryTokens)) {
      const postings = this.postings.get(term);
      if (!postings) continue;
      const idf = this.idf(term);

      for (const { doc, tf } of postings) {
        const lengthRatio = (this.docLengths[doc] ?? 0) / this.avgDocLength;
        const saturation = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * lengthRatio));
        scores.set(doc, (scores.get(doc) ?? 0) + idf * saturation);
      }
    }

    return [...scores]
      .map(([index, score]) => ({ index, score }))
      .sort((x, y) => y.score - x.score || x.index - y.index)
      .slice(0, k);
  }
}
