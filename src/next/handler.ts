// createChatHandler(config) builds the POST handler for a chat route (e.g. Next.js
// app/api/chat/route.ts). Per request: rate limit by IP first, then validate the body,
// then run the agent and stream its events as Server-Sent Events. It only uses the
// standard Request/Response, so it does not import Next.js at all.
import { resolve } from "node:path";
import { z } from "zod";
import { type AgentEvent, runAgent } from "../core/agent";
import type { ScratchragConfig } from "../core/config";
import { loadIndex } from "../core/index-file";
import { MemoryRateLimiter, type RateLimiter } from "../core/ratelimit";
import { Retriever } from "../core/retriever";

export interface ChatHandlerOptions {
  /** Replace the in-memory limiter, e.g. with a shared store. */
  rateLimiter?: RateLimiter;
  /** Folder that config paths are relative to. Default process.cwd(). */
  cwd?: string;
  /** Server-side error log. Default console.error. Visitors never see these details. */
  onError?: (error: unknown) => void;
}

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  // Stops nginx-style proxies from buffering the stream into one late chunk.
  "X-Accel-Buffering": "no",
};

/** The visitor's IP: the first entry of x-forwarded-for (set by the hosting platform). */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip")?.trim() || "unknown";
}

function jsonError(status: number, error: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error }, { status, headers });
}

/** The request body schema, built from the configured limits. */
function bodySchema(config: ScratchragConfig) {
  const { maxMessages, maxChars } = config.limits;
  const message = z.object({
    // Only these two roles: a visitor can never inject a "system" message.
    role: z.enum(["user", "assistant"]),
    content: z.string().max(maxChars),
  });
  return z.object({
    messages: z
      .array(message)
      .min(1)
      .max(maxMessages)
      .refine((messages) => {
        const last = messages.at(-1);
        return last?.role === "user" && last.content.trim().length > 0;
      }, "the last message must be a non-empty user message"),
  });
}

export function createChatHandler(
  config: ScratchragConfig,
  options: ChatHandlerOptions = {},
): (req: Request) => Promise<Response> {
  const limiter = options.rateLimiter ?? new MemoryRateLimiter(config.limits.perIp);
  const onError = options.onError ?? ((error: unknown) => console.error("[scratchrag]", error));
  const schema = bodySchema(config);
  // Requests are capped well before parsing: 20 messages of 1,000 chars is ~20 KB of JSON.
  const maxBodyChars = config.limits.maxMessages * (config.limits.maxChars + 100) + 1000;

  // Load the index and build the Retriever once per server instance, then reuse it.
  let retriever: Promise<Retriever> | undefined;
  const getRetriever = () => {
    retriever ??= loadIndex(resolve(options.cwd ?? process.cwd(), config.indexPath)).then((index) =>
      Retriever.fromConfig(index, config, { onWarning: (m) => onError(new Error(m)) }),
    );
    retriever.catch(() => {
      retriever = undefined; // try again on the next request
    });
    return retriever;
  };

  return async function handleChat(req: Request): Promise<Response> {
    // 1. Rate limit before doing any work.
    const limit = await limiter.check(clientIp(req));
    if (!limit.allowed) {
      const seconds = String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000)));
      return jsonError(429, "Too many questions. Please wait a little and try again.", {
        "Retry-After": seconds,
      });
    }

    // 2. Validate the body.
    const raw = await req.text().catch(() => "");
    if (raw.length > maxBodyChars) return jsonError(413, "Request too large.");
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return jsonError(400, "Request body must be JSON.");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
      return jsonError(400, `Invalid request: ${where}${issue?.message ?? "bad body"}`);
    }
    const { messages } = parsed.data;

    // 3. Load the index (cached after the first request).
    let ready: Retriever;
    try {
      ready = await getRetriever();
    } catch (error) {
      onError(error);
      return jsonError(500, "The assistant is not available right now.");
    }

    // 4. Run the agent and stream its events as SSE. A closed tab aborts req.signal,
    //    which stops the model; it also cancels this stream, which stops the agent.
    const events = runAgent({ messages, config, retriever: ready, signal: req.signal, onError });
    const encoder = new TextEncoder();
    let answer = "";

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await events.next();
        if (next.done) {
          controller.close();
          return;
        }
        const event: AgentEvent = next.value;
        if (event.type === "text") answer += event.text;
        if (event.type === "done")
          notifyQuestion(config, messages.at(-1)?.content ?? "", answer, onError);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      },
      async cancel() {
        await events.return(undefined);
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  };
}

/** Call the site's optional onQuestion hook without ever letting it break the answer. */
function notifyQuestion(
  config: ScratchragConfig,
  question: string,
  answer: string,
  onError: (error: unknown) => void,
): void {
  if (!config.onQuestion) return;
  try {
    Promise.resolve(config.onQuestion(question, answer)).catch(onError);
  } catch (error) {
    onError(error);
  }
}
