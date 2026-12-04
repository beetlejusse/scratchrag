// `scratchrag ask "<question>" [--verbose]`: a dev command that answers one question in
// the terminal with the plain RAG pipeline. It prints the chunks it found, streams the
// reply as it arrives, and lists the chunks it used. Ctrl+C stops the answer cleanly.
import { resolve } from "node:path";
import { answerQuestion } from "../core/answer";
import type { ScratchragConfig } from "../core/config";
import { loadIndex } from "../core/index-file";
import { Retriever } from "../core/retriever";
import type { Hit } from "../core/types";

/** Grey text in a real terminal, plain text when piped to a file. */
const dim = (text: string) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text);

function describeHit(hit: Hit): string {
  const rank = (label: string, value: number | null) => `${label} ${value ?? "-"}`;
  return `  ${hit.chunk.id.padEnd(34)} ${rank("bm25", hit.bm25Rank)}  ${rank("vector", hit.vectorRank)}`;
}

export async function ask(
  config: ScratchragConfig,
  cwd: string,
  question: string,
  options: { verbose: boolean },
): Promise<void> {
  if (!question.trim()) throw new Error('Usage: scratchrag ask "<question>"');

  const index = await loadIndex(resolve(cwd, config.indexPath));
  const retriever = Retriever.fromConfig(index, config, {
    onWarning: (message) => console.log(dim(`! ${message}`)),
  });

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);

  try {
    console.log(dim(`\n» searching ${config.knowledgeDir}/`));
    const answer = await answerQuestion(question, { config, retriever, signal: controller.signal });
    if (options.verbose) console.log(dim(answer.hits.map(describeHit).join("\n")));
    console.log(dim(`» asking ${config.llm.chatModel}\n`));

    let next = await answer.stream.next();
    while (!next.done) {
      process.stdout.write(next.value);
      next = await answer.stream.next();
    }
    const result = next.value;

    if (!result.content.trim()) console.log("(the model returned no text)");
    if (result.finishReason === "length")
      console.log(dim("\n(the answer was cut off at the length limit)"));
    console.log(dim(`\n\n↳ context: ${answer.hits.map((hit) => hit.chunk.id).join(", ")}\n`));
  } catch (error) {
    if (controller.signal.aborted) {
      console.log(dim("\n(stopped)\n"));
      return;
    }
    throw error;
  } finally {
    process.off("SIGINT", stop);
  }
}
