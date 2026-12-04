// The browser side of scratchrag, with no React in it. streamAsk() posts the conversation
// to the chat endpoint and turns the SSE reply back into AgentEvents, using the same
// parser as the server. applyEvent() folds those events into a Turn (steps, answer,
// sources, status) for the components to draw. `conversation` is one memory shared by
// every ask on the page, so a follow-up asked in one place sees questions asked in another.
import type { AgentEvent, ConversationMessage, Source } from "../core/agent";
import { SseParser } from "../core/sse";

export const DEFAULT_ENDPOINT = "/api/chat";

/** Shown when a site passes no suggestions of its own. */
export const DEFAULT_SUGGESTIONS = [
  "what do they work on?",
  "which projects are they proudest of?",
  "how can I get in touch?",
];

/** The server's default limit for one message; longer answers are cut before reuse. */
export const MAX_CHARS = 1000;

/** 9 remembered exchanges plus the new question is 19 messages, under the default of 20. */
const MAX_EXCHANGES = 9;

const EVENT_TYPES = new Set(["status", "tool", "text", "sources", "error", "done"]);

export interface StreamAskOptions {
  /** The chat route. Default "/api/chat". */
  endpoint?: string;
  /** Abort to stop the answer; streamAsk then returns without further events. */
  signal?: AbortSignal;
}

/**
 * Send `messages` to the chat endpoint and call `onEvent` for each event of the answer.
 * Never throws: a failed request, an error status or a dropped connection arrives as an
 * "error" event followed by "done".
 */
export async function streamAsk(
  messages: ConversationMessage[],
  onEvent: (event: AgentEvent) => void,
  options: StreamAskOptions = {},
): Promise<void> {
  const { endpoint = DEFAULT_ENDPOINT, signal } = options;
  const fail = (message: string) => {
    onEvent({ type: "error", message });
    onEvent({ type: "done" });
  };

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
      ...(signal && { signal }),
    });
    if (!res.ok || !res.body) {
      fail(await errorMessage(res));
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder(); // { stream: true } keeps characters split across reads
    const parser = new SseParser();
    let finished = false;
    const emit = (payloads: string[]) => {
      for (const payload of payloads) {
        const event = parseEvent(payload);
        if (!event) continue;
        if (event.type === "done") finished = true;
        onEvent(event);
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      emit(parser.push(decoder.decode(value, { stream: true })));
    }
    emit(parser.push(decoder.decode()));
    emit(parser.end());
    if (!finished) fail("The connection was lost before the answer finished. Please try again.");
  } catch {
    if (signal?.aborted) return; // stopped on purpose: nothing to report
    fail("Could not reach the assistant. Check your connection and try again.");
  }
}

/** The server's own message for an error response, e.g. the 429 "Too many questions...". */
async function errorMessage(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
    return body.error;
  }
  return `The assistant is not available right now (HTTP ${res.status}).`;
}

/** One SSE payload as an AgentEvent, or null for anything else. */
function parseEvent(payload: string): AgentEvent | null {
  try {
    const value: unknown = JSON.parse(payload);
    const known =
      value && typeof value === "object" && "type" in value && EVENT_TYPES.has(String(value.type));
    return known ? (value as AgentEvent) : null;
  } catch {
    return null; // not JSON: skip it
  }
}

// ---- Turns: one question and everything shown for its answer ----

export type TurnStatus = "streaming" | "done" | "error" | "stopped";

export interface Turn {
  id: number;
  question: string;
  /** Progress lines, e.g. "searching portfolio". */
  steps: { id: number; text: string }[];
  answer: string;
  sources: Source[];
  error: string | null;
  status: TurnStatus;
}

let nextTurnId = 1;

export function newTurn(question: string): Turn {
  return {
    id: nextTurnId++,
    question,
    steps: [],
    answer: "",
    sources: [],
    error: null,
    status: "streaming",
  };
}

/** The turn after one more event. Pure: returns a new object. */
export function applyEvent(turn: Turn, event: AgentEvent): Turn {
  switch (event.type) {
    case "status":
      return addStep(turn, event.message);
    case "tool":
      return addStep(turn, describeTool(event.name, event.args));
    case "text":
      return { ...turn, answer: turn.answer + event.text };
    case "sources":
      return { ...turn, sources: event.sources };
    case "error":
      return { ...turn, error: event.message, status: "error" };
    case "done":
      return turn.status === "streaming" ? { ...turn, status: "done" } : turn;
  }
}

function addStep(turn: Turn, text: string): Turn {
  return { ...turn, steps: [...turn.steps, { id: turn.steps.length, text }] };
}

/** A tool call as a progress line, e.g. `searching "go experience"`. */
export function describeTool(name: string, args: Record<string, unknown>): string {
  const arg = (key: string) => {
    const value = args[key];
    return typeof value === "string" ? value : "";
  };
  if (name === "search_portfolio") return `searching "${arg("query")}"`;
  if (name === "read_section") return `reading ${arg("section")}`;
  return `using ${name}`;
}

// ---- Shared memory ----

let memory: ConversationMessage[] = [];

export const conversation = {
  /** What to send for a new question: the remembered exchanges, then the question. */
  messagesFor(question: string): ConversationMessage[] {
    return [...memory, { role: "user", content: question }];
  },
  /** Remember a finished exchange, forgetting the oldest beyond the cap. */
  remember(question: string, answer: string): void {
    memory = [
      ...memory,
      { role: "user" as const, content: question.slice(0, MAX_CHARS) },
      { role: "assistant" as const, content: answer.slice(0, MAX_CHARS) },
    ].slice(-MAX_EXCHANGES * 2);
  },
  /** Forget everything, e.g. when the visitor presses `clear`. */
  clear(): void {
    memory = [];
  },
  /** A copy of what is remembered. */
  messages(): ConversationMessage[] {
    return [...memory];
  },
};

export interface RunTurnOptions extends StreamAskOptions {
  /** Called with the new turn state after every event. */
  onUpdate: (turn: Turn) => void;
}

/**
 * Ask one question with the shared memory, reporting progress through `onUpdate`. A turn
 * that completes is remembered, so the next question can be a follow-up; a stopped or
 * failed one is not.
 */
export async function runTurn(question: string, options: RunTurnOptions): Promise<Turn> {
  const { onUpdate, ...streamOptions } = options;
  let turn = newTurn(question);
  onUpdate(turn);

  const update = (event: AgentEvent) => {
    turn = applyEvent(turn, event);
    onUpdate(turn);
  };
  await streamAsk(conversation.messagesFor(question), update, streamOptions);

  // streamAsk always ends with "done" unless it was aborted.
  if (turn.status === "streaming") {
    turn = { ...turn, status: "stopped" };
    onUpdate(turn);
  }
  if (turn.status === "done" && turn.answer) conversation.remember(question, turn.answer);
  return turn;
}
