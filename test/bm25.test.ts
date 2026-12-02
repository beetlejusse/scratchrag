// Tests for BM25: the idf formula, rare terms beating common ones, length
// normalisation, repeated query terms, k, and no-match behaviour.
import { describe, expect, it } from "vitest";
import { BM25 } from "../src/core/bm25";

const docs = [
  ["juno", "build", "paperkite", "note", "app"], // 0
  ["juno", "build", "ferngrid", "plant"], // 1
  ["juno", "write", "newsletter"], // 2
  ["juno", "juno", "juno", "copperline", "dashboard"], // 3
];

describe("BM25", () => {
  it("computes idf = ln(1 + (N - df + 0.5) / (df + 0.5))", () => {
    const bm25 = new BM25(docs);
    expect(bm25.idf("paperkite")).toBeCloseTo(Math.log(1 + 3.5 / 1.5));
    expect(bm25.idf("juno")).toBeCloseTo(Math.log(1 + 0.5 / 4.5));
    expect(bm25.idf("missing")).toBeCloseTo(Math.log(1 + 4.5 / 0.5));
  });

  it("ranks a rare term above a common one", () => {
    const results = new BM25(docs).search(["juno", "paperkite"], 4);
    expect(results[0]?.index).toBe(0);
    expect(results).toHaveLength(4);
  });

  it("returns [] when no term matches", () => {
    expect(new BM25(docs).search(["kubernetes"], 5)).toEqual([]);
    expect(new BM25(docs).search([], 5)).toEqual([]);
    expect(new BM25([]).search(["juno"], 5)).toEqual([]);
  });

  it("prefers the shorter document when term counts are equal", () => {
    const bm25 = new BM25([
      ["go", "a", "b", "c", "d", "e", "f", "g"],
      ["go", "a"],
    ]);
    expect(bm25.search(["go"], 2).map((r) => r.index)).toEqual([1, 0]);
  });

  it("gives diminishing returns for repeated terms", () => {
    const bm25 = new BM25([["go"], ["go", "go"], ["go", "go", "go", "go"], ["x"]]);
    const byDoc = new Map(bm25.search(["go"], 3).map((r) => [r.index, r.score]));
    const one = byDoc.get(0) ?? 0;
    const two = byDoc.get(1) ?? 0;
    const four = byDoc.get(2) ?? 0;
    expect(two).toBeGreaterThan(one);
    expect(four - two).toBeLessThan(2 * (two - one));
  });

  it("counts a repeated query term once", () => {
    const bm25 = new BM25(docs);
    expect(bm25.search(["ferngrid", "ferngrid"], 1)).toEqual(bm25.search(["ferngrid"], 1));
  });

  it("returns at most k results, best first, ties broken by position", () => {
    const results = new BM25(docs).search(["build"], 1);
    expect(results).toHaveLength(1);
    expect(results[0]?.index).toBe(1); // docs 0 and 1 both match; 1 is shorter
  });
});
