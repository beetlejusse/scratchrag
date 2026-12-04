// `scratchrag ask "<question>" [--plain] [--verbose]`: a dev command that answers one
// question in the terminal. By default it runs the agent and prints each step (search,
// tool calls) before streaming the answer and its sources. --plain runs the one-call
// RAG pipeline instead, for comparison. Ctrl+C stops the answer cleanly.
import { resolve } from "node:path";
import { type AgentEvent, runAgent } from "../core/agent";
import { answerQuestion } from "../core/answer";
import type { ScratchragConfig } from "../core/config";
import { loadIndex } from "../core/index-file";
import { Retriever } from "../core/retriever";
import type { Hit } from "../core/types";

/** Grey text in a real terminal, plain text when piped to a file. */
const dim = (text: string) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text);

export interface AskOptions {
  plain: boolean;
  verbose: boolean;
}

function describeHit(hit: Hit): string {
  const rank = (label: string, value: number | null) => `${label} ${value ?? "-"}`;
  return `  ${hit.chunk.id.padEnd(34)} ${rank("bm25", hit.bm25Rank)}  ${rank("vector", hit.vectorRank)}`;
}

function describeTool(event: Extract<AgentEvent, { type: "tool" }>): string {
  if (event.name === "read_section") return `reading the ${String(event.args.section)} section`;
  if (event.name === "search_portfolio") return `searching again: "${String(event.args.query)}"`;
  return `${event.name} ${JSON.stringify(event.args)}`;
}

/** The agent: print steps as they happen, stream the answer, then the sources. */
async function askAgent(
  question: string,
  config: ScratchragConfig,
  retriever: Retriever,
  signal: AbortSignal,
) {
  let midAnswer = false;
  const events = runAgent({
    messages: [{ role: "user", content: question }],
    config,
    retriever,
    signal,
    onError: (error) =>
      console.log(dim(`! ${error instanceof Error ? error.message : String(error)}`)),
  });

  for await (const event of events) {
    switch (event.type) {
      case "status":
        console.log(dim(`» ${event.message}`));
        break;
      case "tool":
        console.log(dim(`${midAnswer ? "\n" : ""}» ${describeTool(event)}`));
        midAnswer = false;
        break;
      case "text":
        if (!midAnswer) process.stdout.write("\n");
        midAnswer = true;
        process.stdout.write(event.text);
        break;
      case "sources": {
        const titles = event.sources.map((source) => source.title).join(", ");
        console.log(dim(`\n\n↳ sources: ${titles || "(none)"}`));
        break;
      }
      case "error":
        console.log(`\n${event.message}`);
        break;
      case "done":
        console.log("");
        break;
    }
  }
}

/** The plain one-call pipeline from the previous milestone, kept for comparison. */
async function askPlain(
  question: string,
  config: ScratchragConfig,
  retriever: Retriever,
  signal: AbortSignal,
  verbose: boolean,
) {
  console.log(dim(`» searching ${config.knowledgeDir}/ (plain RAG, no tools)`));
  const answer = await answerQuestion(question, { config, retriever, signal });
  if (verbose) console.log(dim(answer.hits.map(describeHit).join("\n")));
  console.log(dim(`» asking ${config.llm.chatModel}\n`));

  let next = await answer.stream.next();
  while (!next.done) {
    process.stdout.write(next.value);
    next = await answer.stream.next();
  }
  if (!next.value.content.trim()) console.log("(the model returned no text)");
  console.log(dim(`\n\n↳ context: ${answer.hits.map((hit) => hit.chunk.id).join(", ")}\n`));
}

export async function ask(
  config: ScratchragConfig,
  cwd: string,
  question: string,
  options: AskOptions,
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
    console.log("");
    if (options.plain) {
      await askPlain(question, config, retriever, controller.signal, options.verbose);
    } else {
      await askAgent(question, config, retriever, controller.signal);
    }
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
