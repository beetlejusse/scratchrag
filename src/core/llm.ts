// Client for any OpenAI-compatible HTTP API (Gemini, OpenAI, Groq, Ollama...), called
// with plain fetch: no SDK. embed() turns texts into vectors via POST /embeddings in
// batches of 32; chatStream() streams a chat reply from POST /chat/completions as text
// deltas plus any tool calls, rebuilt from their streamed fragments. Busy or temporary
// failures (429, 5xx, network) are retried with backoff before giving up, except a
// used-up quota, which no short wait can fix. Errors carry
// the HTTP status and the start of the response body, so a bad key is easy to diagnose.
import { z } from "zod";
import { SseParser } from "./sse";

export interface ApiSettings {
  baseUrl: string;
  apiKey?: string | undefined;
  /** Retries for busy or temporary failures. Default 2. */
  retries?: number | undefined;
  /** First retry delay in ms; each retry doubles it. Default 1000 (tests use ~1). */
  retryDelayMs?: number | undefined;
}

export class LlmApiError extends Error {
  override name = "LlmApiError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Statuses that usually fix themselves: rate limited, server error, overloaded, timeouts. */
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);

/**
 * True when an error says the plan's quota is used up, rather than "slow down". Gemini and
 * OpenAI both answer "You exceeded your current quota" (OpenAI adds "insufficient_quota").
 * Quotas reset after a minute or a day, so retrying within seconds cannot help: better to
 * fail fast and let the agent switch to its fallback model.
 */
export function isQuotaExhausted(errorText: string): boolean {
  return /exceeded your current quota|insufficient_quota/i.test(errorText);
}

/** Never wait longer than this between retries, whatever the server asks. */
const MAX_RETRY_DELAY_MS = 5000;

/**
 * How long to wait before retry number `attempt` (0-based): the server's Retry-After
 * hint when it sends one, otherwise baseDelay * 2^attempt with ±20% jitter so many
 * clients do not retry in lockstep. Always capped at 5 seconds.
 */
export function retryDelay(
  attempt: number,
  retryAfter: string | null,
  baseDelayMs: number,
): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(ms)) return Math.min(Math.max(ms, 0), MAX_RETRY_DELAY_MS);
  }
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.min(baseDelayMs * 2 ** attempt * jitter, MAX_RETRY_DELAY_MS);
}

/** Wait `ms`, but stop at once (rejecting) if `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path}`;
}

/**
 * POST a JSON body and resolve to the response once it is 2xx. Busy or temporary
 * failures are retried (see retryDelay); anything else throws LlmApiError at once.
 * Retries only happen here, before a reply starts streaming, never in the middle of one.
 */
async function post(
  url: string,
  body: unknown,
  settings: ApiSettings,
  signal?: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`;
  const retries = settings.retries ?? 2;
  const baseDelayMs = settings.retryDelayMs ?? 1000;

  for (let attempt = 0; ; attempt++) {
    const canRetry = attempt < retries;
    let response: Response;
    try {
      response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (canRetry) {
        await sleep(retryDelay(attempt, null, baseDelayMs), signal);
        continue;
      }
      throw new LlmApiError(`Could not reach ${url}: ${(error as Error).message}`);
    }

    if (response.ok) return response;

    // Read the error first: a used-up quota is not worth a retry, however long we wait.
    const text = await response.text().catch(() => "");
    if (canRetry && RETRYABLE_STATUSES.has(response.status) && !isQuotaExhausted(text)) {
      await sleep(retryDelay(attempt, response.headers.get("retry-after"), baseDelayMs), signal);
      continue;
    }

    const hint =
      response.status === 401 || response.status === 403
        ? "\nCheck the API key (llm.apiKey in scratchrag.config.ts)."
        : "";
    const tries = attempt > 0 ? ` (after ${attempt + 1} tries)` : "";
    throw new LlmApiError(
      `${url} returned HTTP ${response.status}${tries}: ${text.slice(0, 300)}${hint}`,
      response.status,
    );
  }
}

// ---------------------------------------------------------------------------
// Embeddings

export interface EmbedOptions extends ApiSettings {
  model: string;
  /** Ask for shorter vectors, if the model supports it. */
  dimensions?: number | undefined;
  signal?: AbortSignal | undefined;
}

export const EMBED_BATCH_SIZE = 32;

const embeddingResponseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().optional(),
      embedding: z.array(z.number()),
    }),
  ),
});

/** Embed texts with an OpenAI-compatible /embeddings endpoint. Returns one vector per text. */
export async function embed(texts: string[], options: EmbedOptions): Promise<number[][]> {
  const url = endpoint(options.baseUrl, "embeddings");
  const vectors: number[][] = [];

  for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
    const batch = texts.slice(start, start + EMBED_BATCH_SIZE);
    const body = {
      model: options.model,
      input: batch,
      ...(options.dimensions ? { dimensions: options.dimensions } : {}),
    };
    const response = await post(url, body, options, options.signal);
    const text = await response.text();

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new LlmApiError(`${url} returned invalid JSON: ${text.slice(0, 300)}`, response.status);
    }
    const parsed = embeddingResponseSchema.safeParse(json);
    if (!parsed.success || parsed.data.data.length !== batch.length) {
      throw new LlmApiError(
        `${url} returned an unexpected embeddings response: ${text.slice(0, 300)}`,
      );
    }
    // Providers may return results out of order; `index` says which input each belongs to.
    const items = parsed.data.data.map((item, position) => ({
      ...item,
      at: item.index ?? position,
    }));
    items.sort((a, b) => a.at - b.at);
    vectors.push(...items.map((item) => item.embedding));
  }
  return vectors;
}

// ---------------------------------------------------------------------------
// Chat

/** A tool call as sent back to the API inside an assistant message. */
export interface WireToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /** Provider data that must be echoed back unchanged (Gemini 3 thought signatures). */
  extra_content?: unknown;
}

/** One part of a multimodal user message: text, or an image as an https or data: URL. */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: WireToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** A tool the model may call, described with a JSON Schema for its arguments. */
export interface ToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** A complete tool call the model made. */
export interface ToolCall {
  id: string;
  name: string;
  /** The arguments as the JSON text the model wrote (may be invalid JSON). */
  arguments: string;
  extraContent?: unknown;
}

export interface ChatOptions extends ApiSettings {
  model: string;
  messages: ChatMessage[];
  /** Tools the model may call. */
  tools?: ToolDefinition[] | undefined;
  /** "auto" lets the model choose; "none" forbids tool calls (used on the last step). */
  toolChoice?: "auto" | "none" | undefined;
  /** Sent as `reasoning_effort` for models that think before answering. */
  reasoningEffort?: string | undefined;
  /** Upper limit on the reply length in tokens (`max_tokens`). Default: the model's own. */
  maxTokens?: number | undefined;
  /** Sampling temperature. Low values (0.2) keep the model close to its material. */
  temperature?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface ChatResult {
  /** The whole reply text. */
  content: string;
  /** Tool calls the model made, in order. Empty for a plain answer. */
  toolCalls: ToolCall[];
  /** Why the model stopped ("stop", "tool_calls", "length"...), or null if never said. */
  finishReason: string | null;
}

/** Turn a tool call back into the shape the API expects in an assistant message. */
export function toWireToolCall(call: ToolCall): WireToolCall {
  return {
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
    ...(call.extraContent !== undefined ? { extra_content: call.extraContent } : {}),
  };
}

const toolCallDeltaSchema = z.object({
  index: z.number().int().optional(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
  extra_content: z.unknown().optional(),
});

export type ToolCallDelta = z.infer<typeof toolCallDeltaSchema>;

/**
 * Rebuilds tool calls from streamed fragments. Fragments are matched to their call by
 * `index` (OpenAI style); without an index, by `id` (Gemini often sends each whole
 * call with an id but no index); with neither, a fragment continues the latest call
 * unless it starts a new named one. Argument pieces are concatenated in order.
 */
export class ToolCallAccumulator {
  private readonly calls: ToolCall[] = [];
  private readonly byIndex = new Map<number, ToolCall>();
  private readonly byId = new Map<string, ToolCall>();

  add(delta: ToolCallDelta): void {
    const call = this.find(delta) ?? this.start(delta);
    if (delta.id && !call.id) {
      call.id = delta.id;
      this.byId.set(delta.id, call);
    }
    if (delta.function?.name && !call.name) call.name = delta.function.name;
    if (delta.function?.arguments) call.arguments += delta.function.arguments;
    if (delta.extra_content !== undefined) call.extraContent = delta.extra_content;
  }

  /** The finished calls. Calls without an id get one, so tool results can refer to them. */
  result(): ToolCall[] {
    return this.calls.map((call, i) => ({
      ...call,
      id: call.id || `call_${i + 1}`,
      arguments: call.arguments || "{}",
    }));
  }

  private find(delta: ToolCallDelta): ToolCall | undefined {
    if (delta.index !== undefined) return this.byIndex.get(delta.index);
    if (delta.id) return this.byId.get(delta.id);
    const latest = this.calls.at(-1);
    // A nameless fragment continues the latest call; a named one starts a new call.
    return delta.function?.name && latest?.name ? undefined : latest;
  }

  private start(delta: ToolCallDelta): ToolCall {
    const call: ToolCall = { id: "", name: "", arguments: "" };
    this.calls.push(call);
    if (delta.index !== undefined) this.byIndex.set(delta.index, call);
    return call;
  }
}

const streamChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            tool_calls: z.array(toolCallDeltaSchema).nullish(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  // Some providers report failures mid-stream as {"error": {...}}.
  error: z.unknown().optional(),
});

interface StreamChunk {
  text: string;
  toolCalls: ToolCallDelta[];
  finishReason: string | null;
}

/** Read one streamed chunk: its text delta, tool-call fragments and finish reason. */
function readChunk(data: string, url: string): StreamChunk {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    throw new LlmApiError(`${url} streamed invalid JSON: ${data.slice(0, 300)}`);
  }
  const parsed = streamChunkSchema.safeParse(json);
  if (!parsed.success) {
    throw new LlmApiError(`${url} streamed an unexpected chunk: ${data.slice(0, 300)}`);
  }
  if (parsed.data.error !== undefined) {
    throw new LlmApiError(`${url} streamed an error: ${data.slice(0, 300)}`);
  }
  const choice = parsed.data.choices?.[0];
  return {
    text: choice?.delta?.content ?? "",
    toolCalls: choice?.delta?.tool_calls ?? [],
    finishReason: choice?.finish_reason ?? null,
  };
}

/**
 * Stream a chat completion. Yields each text delta as it arrives and returns the full
 * reply, including any tool calls, when the stream ends. Stopping early (break, or
 * aborting `signal`) cancels the download, so a closed tab stops the model generating.
 */
export async function* chatStream(options: ChatOptions): AsyncGenerator<string, ChatResult> {
  const url = endpoint(options.baseUrl, "chat/completions");
  const hasTools = options.tools !== undefined && options.tools.length > 0;
  const body = {
    model: options.model,
    messages: options.messages,
    stream: true,
    ...(hasTools ? { tools: options.tools, tool_choice: options.toolChoice ?? "auto" } : {}),
    ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  };
  const response = await post(url, body, options, options.signal);
  if (!response.body) throw new LlmApiError(`${url} returned an empty body`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const toolCalls = new ToolCallAccumulator();
  let content = "";
  let finishReason: string | null = null;
  const finish = (): ChatResult => ({ content, toolCalls: toolCalls.result(), finishReason });

  try {
    while (true) {
      const { done, value } = await reader.read();
      const events = done
        ? [...parser.push(decoder.decode()), ...parser.end()]
        : parser.push(decoder.decode(value, { stream: true }));

      for (const data of events) {
        if (data === "[DONE]") return finish();
        const chunk = readChunk(data, url);
        if (chunk.finishReason) finishReason = chunk.finishReason;
        for (const fragment of chunk.toolCalls) toolCalls.add(fragment);
        if (chunk.text) {
          content += chunk.text;
          yield chunk.text;
        }
      }
      if (done) return finish();
    }
  } finally {
    // Runs on normal end, on error and when the caller stops early: stop downloading.
    await reader.cancel().catch(() => {});
  }
}
