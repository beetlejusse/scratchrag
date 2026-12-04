// Retrieval eval: a quiz with known answers. Each case in eval.json lists the chunk id
// prefixes a good answer should come from; a hit means a retrieved id starts with one
// of them. Reports Hit@1, Hit@3, Hit@5 and MRR, plus the rank of every question.
import { readFile } from "node:fs/promises";
import { z } from "zod";

const evalFileSchema = z
  .array(
    z.object({
      q: z.string().min(1),
      expect: z.array(z.string().min(1)).min(1),
    }),
  )
  .min(1);

export type EvalCase = z.infer<typeof evalFileSchema>[number];

/** How many results each question looks at. Ranks below this count as "not found". */
export const EVAL_DEPTH = 10;

export interface CaseResult {
  q: string;
  expect: string[];
  /** 1-based rank of the first matching chunk, or null if none was in the results. */
  rank: number | null;
  /** The ids search returned, best first. */
  ids: string[];
}

export interface EvalReport {
  hitAt1: number;
  hitAt3: number;
  hitAt5: number;
  /** Mean reciprocal rank: the average of 1/rank (0 when not found). 1.0 = always first. */
  mrr: number;
  results: CaseResult[];
}

/** Rank of the first id that starts with any expected prefix. */
export function firstHitRank(ids: string[], expected: string[]): number | null {
  const position = ids.findIndex((id) => expected.some((prefix) => id.startsWith(prefix)));
  return position === -1 ? null : position + 1;
}

/**
 * Run every case through `search` (which resolves to ranked chunk ids) and score it.
 * Questions run one after another to stay polite to rate-limited APIs.
 */
export async function evaluate(
  cases: EvalCase[],
  search: (question: string) => Promise<string[]>,
): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const ids = await search(c.q);
    results.push({ q: c.q, expect: c.expect, rank: firstHitRank(ids, c.expect), ids });
  }

  const count = Math.max(results.length, 1);
  const hitAt = (k: number) => results.filter((r) => r.rank !== null && r.rank <= k).length / count;
  const mrr = results.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / count;

  return { hitAt1: hitAt(1), hitAt3: hitAt(3), hitAt5: hitAt(5), mrr, results };
}

/** Read and validate an eval file. */
export async function loadEvalCases(path: string): Promise<EvalCase[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `No eval file at ${path}\nCreate it as a JSON list: [{ "q": "a question", "expect": ["docId#heading"] }]`,
      );
    }
    throw error;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Eval file is not valid JSON: ${path}`);
  }

  const result = evalFileSchema.safeParse(data);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - [${i.path.join(".")}] ${i.message}`);
    throw new Error(`Invalid eval file ${path}:\n${problems.join("\n")}`);
  }
  return result.data;
}
