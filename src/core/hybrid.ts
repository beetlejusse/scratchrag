// Hybrid ranking helpers. Reciprocal Rank Fusion (RRF) merges ranked lists using only
// positions, so BM25 scores and cosine scores never need to share a scale. Maximal
// Marginal Relevance (MMR) then picks results one at a time, trading relevance against
// similarity to what is already picked, so near-duplicate chunks do not crowd the top.

export interface Scored {
  /** Item position in the shared chunk array. */
  index: number;
  score: number;
}

/** The usual RRF constant: it stops the very top ranks from dominating. */
export const RRF_K = 60;

/**
 * Fuse ranked lists (each a list of item indexes, best first) with
 * score(d) = Σ 1 / (RRF_K + rank), where rank starts at 1.
 */
export function rrf(rankings: readonly number[][], k = RRF_K): Scored[] {
  const scores = new Map<number, number>();
  for (const ranking of rankings) {
    ranking.forEach((index, position) => {
      scores.set(index, (scores.get(index) ?? 0) + 1 / (k + position + 1));
    });
  }
  return [...scores]
    .map(([index, score]) => ({ index, score }))
    .sort((x, y) => y.score - x.score || x.index - y.index);
}

/**
 * Pick `k` items from `candidates` (best first). Each step takes the item with the
 * highest   lambda * relevance - (1 - lambda) * (max similarity to items already picked).
 * lambda = 1 is pure relevance; lower values favour variety.
 *
 * Relevance is min-max scaled: the best candidate gets 1, the weakest 0. RRF scores are
 * flat (neighbouring ranks differ by under 2%, and rank 20 still scores 76% of rank 1),
 * so without this spread a tiny difference in similarity would reorder strong results.
 */
export function mmr(
  candidates: readonly Scored[],
  similarity: (a: number, b: number) => number,
  k: number,
  lambda: number,
): Scored[] {
  const scores = candidates.map((c) => c.score);
  const best = Math.max(...scores);
  const worst = Math.min(...scores);
  const relevanceOf = (score: number) => (best === worst ? 1 : (score - worst) / (best - worst));

  const remaining = [...candidates];
  const picked: Scored[] = [];

  while (picked.length < k && remaining.length > 0) {
    let choice = 0;
    let choiceValue = Number.NEGATIVE_INFINITY;

    remaining.forEach((candidate, position) => {
      const relevance = relevanceOf(candidate.score);
      const redundancy = Math.max(0, ...picked.map((p) => similarity(candidate.index, p.index)));
      const value = lambda * relevance - (1 - lambda) * redundancy;
      if (value > choiceValue) {
        choice = position;
        choiceValue = value;
      }
    });
    picked.push(...remaining.splice(choice, 1));
  }
  return picked;
}

/** Word overlap: |A ∩ B| / |A ∪ B|. The MMR similarity when there are no embeddings. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / (a.size + b.size - shared);
}
