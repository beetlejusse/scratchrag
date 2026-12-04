// The agent loop. For each question it (1) builds a search query, adding the previous
// question when this one looks like a follow-up, (2) pre-fetches the top chunks into
// <context>, then (3) streams the model's answer. When the model calls a tool, the
// loop runs it, hands back the result and asks again, up to agent.maxSteps LLM calls;
// the last call forbids tools so it must answer. If the chat model is still busy after
// its retries, the loop switches to llm.fallbackChatModel. Progress is reported as AgentEvents.
import type { ScratchragConfig } from "./config";
import {
  type ChatMessage,
  type ChatResult,
  chatStream,
  LlmApiError,
  RETRYABLE_STATUSES,
  toWireToolCall,
} from "./llm";
import { buildSystemPrompt, stripPromptTags, withContext } from "./prompt";
import type { Retriever } from "./retriever";
import { pickSources, type Source } from "./sources";
import { createTools } from "./tools";
import type { Chunk } from "./types";

export type { Source };

/** A message from the visitor's side of the conversation. */
export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export type AgentEvent =
  /** A step the visitor can see, e.g. "searching portfolio". */
  | { type: "status"; message: string }
  /** The model called a tool. */
  | { type: "tool"; name: string; args: Record<string, unknown> }
  /** A piece of the answer. */
  | { type: "text"; text: string }
  /** Where the answer came from: up to 2 chunks, one per section, matched to the answer. */
  | { type: "sources"; sources: Source[] }
  /** A visitor-safe error message (details go to onError). */
  | { type: "error"; message: string }
  | { type: "done" };

export interface AgentOptions {
  /** The conversation so far; the last message is the visitor's new question. */
  messages: ConversationMessage[];
  config: ScratchragConfig;
  retriever: Retriever;
  signal?: AbortSignal;
  /** Receives the real error behind an error event, for server logs. Default console.error. */
  onError?: (error: unknown) => void;
}

// Words that usually point back to something said earlier.
const PRONOUNS =
  /\b(it|its|that|this|these|those|he|him|his|she|her|hers|they|them|their|theirs)\b/i;

/**
 * The text to search for. A short question (6 words or fewer) or one with a pronoun is
 * probably a follow-up ("and his skills?"), so the previous question is added to it.
 */
export function buildRetrievalQuery(messages: ConversationMessage[]): string {
  const questions = messages.filter((m) => m.role === "user").map((m) => m.content.trim());
  const latest = questions.at(-1) ?? "";
  const previous = questions.at(-2);
  if (!previous) return latest;

  const isShort = latest.split(/\s+/).filter(Boolean).length <= 6;
  return isShort || PRONOUNS.test(latest) ? `${previous} ${latest}` : latest;
}

class MissingApiKeyError extends Error {
  override name = "MissingApiKeyError";
}

/** A busy or temporary API failure that a different model might not have. */
function isBusy(error: unknown): boolean {
  return (
    error instanceof LlmApiError &&
    error.status !== undefined &&
    RETRYABLE_STATUSES.has(error.status)
  );
}

/** A message that is safe to show a visitor, whatever went wrong. */
function friendlyError(error: unknown, config: ScratchragConfig): string {
  if (error instanceof MissingApiKeyError) {
    return "This assistant is not set up yet: no API key is configured.";
  }
  if (error instanceof LlmApiError && (error.status === 429 || error.status === 503)) {
    return "The AI service is busy right now. Please try again in a moment.";
  }
  return `Sorry, something went wrong while answering. You can also email ${config.owner.email}.`;
}

function parseArgs(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Answer the latest question in `messages`, streaming AgentEvents. Always ends with "done". */
export async function* runAgent(options: AgentOptions): AsyncGenerator<AgentEvent> {
  const { config, retriever, signal } = options;
  const onError = options.onError ?? ((error: unknown) => console.error("[scratchrag]", error));

  try {
    const latest = options.messages.at(-1);
    if (latest?.role !== "user" || !latest.content.trim()) {
      yield { type: "error", message: "Please ask a question." };
      yield { type: "done" };
      return;
    }
    if (!config.llm.apiKey) throw new MissingApiKeyError("llm.apiKey is not set");

    yield { type: "status", message: "searching portfolio" };
    const hits = await retriever.search(buildRetrievalQuery(options.messages), {
      k: config.retrieval.k,
    });
    const tools = createTools(retriever, config);
    const evidence: Chunk[][] = [hits.map((hit) => hit.chunk)];

    const history = options.messages
      .slice(0, -1)
      .slice(-config.agent.historyTurns)
      .map((m): ChatMessage => ({ role: m.role, content: stripPromptTags(m.content) }));
    const messages: ChatMessage[] = [
      { role: "system", content: buildSystemPrompt(config, { tools: true }) },
      ...history,
      { role: "user", content: withContext(latest.content, hits) },
    ];

    let answer = "";
    let model = config.llm.chatModel;
    for (let step = 1; step <= config.agent.maxSteps; step++) {
      const lastStep = step === config.agent.maxSteps;
      const open = (chatModel: string) =>
        chatStream({
          baseUrl: config.llm.baseUrl,
          apiKey: config.llm.apiKey,
          retries: config.llm.retries,
          model: chatModel,
          reasoningEffort: config.llm.reasoningEffort,
          messages,
          tools: tools.definitions,
          toolChoice: lastStep ? "none" : "auto",
          signal,
        });

      // The first next() sends the request, so this is where a busy model shows up.
      let stream = open(model);
      let next: IteratorResult<string, ChatResult>;
      try {
        next = await stream.next();
      } catch (error) {
        const fallback = config.llm.fallbackChatModel;
        if (!fallback || model === fallback || !isBusy(error) || signal?.aborted) throw error;
        onError(error); // log why we switched; the visitor never sees it
        model = fallback; // and stay on it for the rest of this question
        stream = open(model);
        next = await stream.next();
      }
      while (!next.done) {
        answer += next.value;
        yield { type: "text", text: next.value };
        next = await stream.next();
      }
      const { content, toolCalls } = next.value;
      if (toolCalls.length === 0 || lastStep) break;

      // Record the model's tool request, run each tool, and hand the results back.
      messages.push({
        role: "assistant",
        content: content || null,
        tool_calls: toolCalls.map(toWireToolCall),
      });
      for (const call of toolCalls) {
        yield { type: "tool", name: call.name, args: parseArgs(call.arguments) };
        const output = await tools.run(call.name, call.arguments);
        evidence.push(output.chunks);
        messages.push({ role: "tool", tool_call_id: call.id, content: output.content });
      }
    }

    if (answer) {
      const tokenize = (text: string) => retriever.queryTokens(text);
      yield { type: "sources", sources: pickSources(answer, evidence, { tokenize }) };
    } else {
      const { name, email } = config.owner;
      yield {
        type: "text",
        text: `I couldn't find an answer to that. You can email ${name} at ${email}.`,
      };
    }
  } catch (error) {
    if (signal?.aborted) return; // the visitor left: nothing to report
    onError(error);
    yield { type: "error", message: friendlyError(error, config) };
  }
  yield { type: "done" };
}
