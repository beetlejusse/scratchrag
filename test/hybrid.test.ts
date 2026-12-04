// Tests for RRF fusion, MMR diversification and Jaccard similarity.
import { describe, expect, it } from "vitest";
import { jaccard, mmr, rrf } from "../src/core/hybrid";

describe("rrf", () => {
  it("scores each item by the sum of 1 / (60 + rank)", () => {
    const fused = rrf([
      [1, 2],
      [2, 3],
    ]);
    const score = new Map(fused.map((f) => [f.index, f.score]));
    expect(score.get(2)).toBeCloseTo(1 / 62 + 1 / 61);
    expect(score.get(1)).toBeCloseTo(1 / 61);
    expect(score.get(3)).toBeCloseTo(1 / 62);
  });

  it("puts items found by both lists above items found by one", () => {
    const fused = rrf([
      [10, 20, 30],
      [40, 30, 50],
    ]);
    expect(fused[0]?.index).toBe(30); // rank 3 + rank 2 beats a single rank 1
    expect(fused.map((f) => f.index)).toEqual([30, 10, 40, 20, 50]);
  });

  it("returns [] for empty input", () => {
    expect(rrf([[], []])).toEqual([]);
  });
});

describe("mmr", () => {
  // Items 0 and 1 are near-duplicates; item 2 is different; item 3 is weak.
  const similarity = (a: number, b: number) =>
    (a === 0 && b === 1) || (a === 1 && b === 0) ? 0.95 : 0.1;
  const candidates = [
    { index: 0, score: 1.0 },
    { index: 1, score: 0.95 },
    { index: 2, score: 0.8 },
    { index: 3, score: 0.1 },
  ];

  it("skips a near-duplicate in favour of a diverse item", () => {
    expect(mmr(candidates, similarity, 2, 0.7).map((c) => c.index)).toEqual([0, 2]);
  });

  it("keeps pure relevance order when lambda is 1", () => {
    expect(mmr(candidates, similarity, 4, 1).map((c) => c.index)).toEqual([0, 1, 2, 3]);
  });

  it("does not reorder close RRF ranks over a small similarity difference", () => {
    // 20 candidates with real RRF scores (ranks 1..20 of one list). Like real chunks,
    // they are all a bit alike (0.4); item 1 is slightly more like item 0 (0.5); item 19
    // is unlike everything. Scaling by the best score alone picks item 2 here, because
    // ranks 2 and 3 differ by under 2%. Only item 0 is picked before the second choice,
    // so `a + b` is simply the other item's index.
    const fused = rrf([Array.from({ length: 20 }, (_, i) => i)]);
    const sim = (a: number, b: number) => (a + b === 19 ? 0 : a + b === 1 ? 0.5 : 0.4);
    expect(mmr(fused, sim, 2, 0.7).map((c) => c.index)).toEqual([0, 1]);
  });

  it("returns at most k items and keeps their original scores", () => {
    const picked = mmr(candidates, similarity, 5, 0.7);
    expect(picked).toHaveLength(4);
    expect(picked[0]).toEqual({ index: 0, score: 1.0 });
  });
});

describe("jaccard", () => {
  it("measures word overlap", () => {
    expect(jaccard(new Set(["a", "b"]), new Set(["b", "c"]))).toBeCloseTo(1 / 3);
    expect(jaccard(new Set(["a"]), new Set(["a"]))).toBe(1);
    expect(jaccard(new Set(), new Set())).toBe(0);
  });
});
