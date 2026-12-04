// Vector maths for meaning search. An embedding is a list of numbers that captures
// what a text means; similar texts get vectors pointing the same way. We store every
// vector normalized to length 1, so cosine similarity is just the dot product.
//
// Search is exact brute force: compare the query with every chunk. For a few hundred
// chunks that is ~200k multiplications (well under a millisecond), so an approximate
// nearest-neighbour (ANN) index or vector database would add complexity for nothing.

/** Sum of element-wise products. */
export function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

/** Length (Euclidean norm) of a vector. */
export function magnitude(v: readonly number[]): number {
  return Math.sqrt(dot(v, v));
}

/** Scale a vector to length 1. A zero vector stays zero. */
export function l2normalize(v: readonly number[]): number[] {
  const length = magnitude(v);
  return length === 0 ? v.map(() => 0) : v.map((x) => x / length);
}

/** Cosine similarity: 1 = same direction, 0 = unrelated, -1 = opposite. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  const lengths = magnitude(a) * magnitude(b);
  return lengths === 0 ? 0 : dot(a, b) / lengths;
}

/** Round every value to `decimals` places to shrink the JSON index. */
export function quantize(v: readonly number[], decimals = 5): number[] {
  const factor = 10 ** decimals;
  // `|| 0` turns -0 into 0 so the JSON never contains "-0".
  return v.map((x) => Math.round(x * factor) / factor || 0);
}

export interface VectorResult {
  /** Position of the vector in the array that was searched. */
  index: number;
  /** Dot product with the query; equals cosine when both are normalized. */
  score: number;
}

/** Exact top-k by dot product. Expects `query` and `vectors` to be normalized. */
export function topK(
  query: readonly number[],
  vectors: readonly number[][],
  k: number,
): VectorResult[] {
  return vectors
    .map((vector, index) => ({ index, score: dot(query, vector) }))
    .sort((x, y) => y.score - x.score || x.index - y.index)
    .slice(0, k);
}
