// Tests for the eval: prefix matching, Hit@k and MRR maths, and eval file validation.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evaluate, firstHitRank, loadEvalCases } from "../src/core/eval";

describe("firstHitRank", () => {
  it("matches ids by prefix and returns a 1-based rank", () => {
    const ids = ["about#about", "projects#paperkite-1", "projects#paperkite-2"];
    expect(firstHitRank(ids, ["projects#paperkite"])).toBe(2);
    expect(firstHitRank(ids, ["contact", "about#about"])).toBe(1);
    expect(firstHitRank(ids, ["skills#languages"])).toBeNull();
  });
});

describe("evaluate", () => {
  it("computes Hit@1, Hit@3, Hit@5 and MRR", async () => {
    const ranked: Record<string, string[]> = {
      first: ["a#x", "b", "c"], // rank 1
      third: ["b", "c", "a#x"], // rank 3
      fifth: ["b", "c", "d", "e", "a#x"], // rank 5
      missing: ["b", "c", "d"], // not found
    };
    const cases = Object.keys(ranked).map((q) => ({ q, expect: ["a#"] }));
    const report = await evaluate(cases, async (q) => ranked[q] ?? []);

    expect(report.results.map((r) => r.rank)).toEqual([1, 3, 5, null]);
    expect(report.hitAt1).toBe(0.25);
    expect(report.hitAt3).toBe(0.5);
    expect(report.hitAt5).toBe(0.75);
    expect(report.mrr).toBeCloseTo((1 + 1 / 3 + 1 / 5 + 0) / 4);
  });
});

describe("loadEvalCases", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "scratchrag-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads a valid eval file", async () => {
    const path = join(dir, "eval.json");
    await writeFile(path, JSON.stringify([{ q: "What is X?", expect: ["projects#x"] }]));
    expect(await loadEvalCases(path)).toEqual([{ q: "What is X?", expect: ["projects#x"] }]);
  });

  it("points out invalid entries", async () => {
    const path = join(dir, "eval.json");
    await writeFile(
      path,
      JSON.stringify([
        { q: "ok", expect: ["a"] },
        { q: "", expect: [] },
      ]),
    );
    await expect(loadEvalCases(path)).rejects.toThrow(/\[1\.q\][\s\S]*\[1\.expect\]/);
  });

  it("explains the format when the file is missing", async () => {
    await expect(loadEvalCases(join(dir, "nope.json"))).rejects.toThrow(/"expect"/);
  });
});
