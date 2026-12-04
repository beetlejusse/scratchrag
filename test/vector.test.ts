// Tests for the vector maths: cosine of identical, orthogonal and opposite vectors,
// normalization, quantization and top-k order.
import { describe, expect, it } from "vitest";
import { cosine, dot, l2normalize, magnitude, quantize, topK } from "../src/core/vector";

describe("cosine", () => {
  it("is 1 for identical, 0 for orthogonal and -1 for opposite vectors", () => {
    expect(cosine([1, 2, 3], [1, 2, 3])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 5])).toBeCloseTo(0);
    expect(cosine([1, 2], [-1, -2])).toBeCloseTo(-1);
  });

  it("ignores length, only direction matters", () => {
    expect(cosine([1, 1], [10, 10])).toBeCloseTo(1);
  });

  it("is 0 when either vector is all zeros", () => {
    expect(cosine([0, 0], [1, 2])).toBe(0);
  });
});

describe("l2normalize", () => {
  it("scales to length 1 so dot equals cosine", () => {
    const a = l2normalize([3, 4]);
    const b = l2normalize([1, 7]);
    expect(a).toEqual([0.6, 0.8]);
    expect(magnitude(a)).toBeCloseTo(1);
    expect(dot(a, b)).toBeCloseTo(cosine([3, 4], [1, 7]));
  });

  it("leaves a zero vector as zeros", () => {
    expect(l2normalize([0, 0])).toEqual([0, 0]);
  });
});

describe("quantize", () => {
  it("rounds to 5 decimals by default and never produces -0", () => {
    expect(quantize([0.123456789, -0.000001, 1])).toEqual([0.12346, 0, 1]);
    expect(Object.is(quantize([-0.000001])[0], -0)).toBe(false);
    expect(quantize([0.126], 2)).toEqual([0.13]);
  });
});

describe("topK", () => {
  it("returns the most similar vectors first", () => {
    const vectors = [[0, 1], l2normalize([1, 1]), [1, 0], [-1, 0]];
    const results = topK([1, 0], vectors, 3);
    expect(results.map((r) => r.index)).toEqual([2, 1, 0]);
    expect(results[0]?.score).toBeCloseTo(1);
  });
});
