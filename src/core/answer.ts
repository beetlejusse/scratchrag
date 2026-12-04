// Plain RAG answer: Retrieve the top chunks for a question, Augment the prompt with
// them as <context>, and Generate a streamed reply. One LLM call, no tools; the agent
// loop in the next milestone builds on these same steps.
import type { ScratchragConfig } from "./config";
import { type ChatMessage, type ChatResult, chatStream } from "./llm";
import { buildSystemPrompt, withContext } from "./prompt";
import type { Retriever } from "./retriever";
import type { Hit } from "./types";

export interface AnswerOptions {
  config: ScratchragConfig;
  retriever: Retriever;
  signal?: AbortSignal;
}

export interface RagAnswer {
  /** The chunks the model was given, best first. */
  hits: Hit[];
  /** The exact messages sent to the model (handy for debugging). */
  messages: ChatMessage[];
  /** The reply as it streams; returns the full text at the end. */
  stream: AsyncGenerator<string, ChatResult>;
}

export async function answerQuestion(question: string, options: AnswerOptions): Promise<RagAnswer> {
  const { config, retriever, signal } = options;
  if (!config.llm.apiKey) {
    throw new Error(
      "Answering questions needs an API key. Set llm.apiKey (e.g. from LLM_API_KEY).",
    );
  }

  const hits = await retriever.search(question, { k: config.retrieval.k });
  const messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(config) },
    { role: "user", content: withContext(question, hits) },
  ];
  const stream = chatStream({
    baseUrl: config.llm.baseUrl,
    apiKey: config.llm.apiKey,
    retries: config.llm.retries,
    model: config.llm.chatModel,
    reasoningEffort: config.llm.reasoningEffort,
    messages,
    signal,
  });
  return { hits, messages, stream };
}
