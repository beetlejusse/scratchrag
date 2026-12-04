// `scratchrag eval [--verbose]`: runs <knowledgeDir>/eval.json against the index and
// prints Hit@1/3/5 and MRR for each search method (bm25, vector, hybrid), then every
// question that missed the top 3 together with the 3 chunk ids that came back instead.
import { join, resolve } from "node:path";
import type { ScratchragConfig } from "../core/config";
import {
  type CaseResult,
  EVAL_DEPTH,
  type EvalReport,
  evaluate,
  loadEvalCases,
} from "../core/eval";
import { loadIndex } from "../core/index-file";
import { Retriever, type SearchMode } from "../core/retriever";

const percent = (value: number) => `${(value * 100).toFixed(1)}%`.padStart(7);

function printTable(rows: { name: string; report: EvalReport }[]): void {
  console.log(
    `  ${"method".padEnd(8)}  ${["Hit@1", "Hit@3", "Hit@5"].map((h) => h.padStart(7)).join("")}      MRR`,
  );
  for (const { name, report } of rows) {
    const hits = [report.hitAt1, report.hitAt3, report.hitAt5].map(percent).join("");
    console.log(`  ${name.padEnd(8)}  ${hits}    ${report.mrr.toFixed(3)}`);
  }
}

function printCase(result: CaseResult): void {
  const passed = result.rank !== null && result.rank <= 3;
  const where = result.rank === null ? `not in the top ${EVAL_DEPTH}` : `rank ${result.rank}`;
  console.log(`  ${passed ? "✓" : "✗"} ${result.q}`);
  console.log(`      expected  ${result.expect.join(" or ")}  (${where})`);
  console.log(`      top 3     ${result.ids.slice(0, 3).join(", ") || "(no matches)"}`);
}

export async function runEval(
  config: ScratchragConfig,
  cwd: string,
  options: { verbose: boolean },
): Promise<void> {
  const index = await loadIndex(resolve(cwd, config.indexPath));
  const evalPath = join(resolve(cwd, config.knowledgeDir), "eval.json");
  const cases = await loadEvalCases(evalPath);

  // Collect warnings instead of printing one per question.
  const warnings = new Set<string>();
  const retriever = Retriever.fromConfig(index, config, {
    onWarning: (message) => warnings.add(message),
  });

  const modes: SearchMode[] = retriever.hasEmbeddings ? ["bm25", "vector", "hybrid"] : ["bm25"];
  const rows: { name: string; report: EvalReport }[] = [];
  for (const mode of modes) {
    const search = async (q: string) =>
      (await retriever.search(q, { mode, k: EVAL_DEPTH })).map((hit) => hit.chunk.id);
    rows.push({ name: mode, report: await evaluate(cases, search) });
  }

  console.log(`\nscratchrag eval: ${cases.length} questions, ${index.chunks.length} chunks\n`);
  printTable(rows);
  if (!retriever.hasEmbeddings) {
    console.log("\n(The index has no embeddings, so only keyword search was measured.)");
  }
  for (const warning of warnings) console.log(`\n! ${warning}`);

  for (const { name, report } of rows) {
    const shown = options.verbose
      ? report.results
      : report.results.filter((r) => r.rank === null || r.rank > 3);
    if (shown.length === 0) {
      console.log(`\n${name}: every expected chunk was in the top 3.`);
      continue;
    }
    console.log(
      options.verbose ? `\n${name}, every question:` : `\n${name} misses (not in the top 3):`,
    );
    for (const result of shown) printCase(result);
  }
  console.log("");
}
