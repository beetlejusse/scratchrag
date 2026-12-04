// A fake OpenAI-compatible API for tests: a real HTTP server on 127.0.0.1, so the code
// under test uses real fetch, but nothing leaves the machine and no API key is needed.
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRequest {
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

export interface FakeFailure {
  status: number;
  body: string;
  headers?: Record<string, string>;
}

export interface FakeLlmOptions {
  /** Turns each input text into a vector. Default: a small deterministic vector. */
  embed?: (text: string) => number[];
  /** Answer requests with this error instead. */
  failWith?: FakeFailure;
  /** With failWith: fail only the first N requests, then answer normally. */
  failTimes?: number;
  /** Fail just the requests this returns a failure for (e.g. one model). */
  failWhen?: (body: Record<string, unknown>) => FakeFailure | undefined;
  /** Return embedding results in reverse order (each still tagged with its index). */
  reverseOrder?: boolean;
  /**
   * What a chat request streams back, given its body and its 1-based number among chat
   * requests: text pieces, or tool calls. Default: ["Hello", " there."].
   */
  chat?: (body: Record<string, unknown>, callNumber: number) => FakeReply;
  /** Finish reason sent after the last chat piece. Default "stop". */
  finishReason?: string;
  /** Send this exact text as the chat response body instead (for malformed streams). */
  rawChat?: string;
  /** Wait this long between chat pieces, to test stopping mid-stream. */
  delayMs?: number;
}

export interface FakeLlm {
  baseUrl: string;
  requests: FakeRequest[];
  close: () => Promise<void>;
}

/** A deterministic 4-dimensional "embedding" derived from the text's characters. */
export function charVector(text: string): number[] {
  const v = [0, 0, 0, 0];
  for (let i = 0; i < text.length; i++) {
    const slot = i % 4;
    v[slot] = (v[slot] ?? 0) + text.charCodeAt(i);
  }
  return v;
}

export interface FakeToolCall {
  id?: string;
  name: string;
  arguments: string;
  extra_content?: unknown;
}

/** Text pieces, or tool calls streamed in one of two provider styles. */
export type FakeReply =
  | string[]
  | {
      toolCalls: FakeToolCall[];
      /** "fragments": OpenAI style, indexed, arguments split over several chunks.
       *  "whole": Gemini style, one chunk per call, with no index. */
      style?: "fragments" | "whole";
    };

/** The SSE chunks for one reply. */
function replyChunks(reply: FakeReply, finishReason: string | undefined): unknown[] {
  const chunk = (delta: unknown, finish: string | null = null) => ({
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  if (Array.isArray(reply)) {
    return [...reply.map((piece) => chunk({ content: piece })), chunk({}, finishReason ?? "stop")];
  }

  const chunks: unknown[] = [];
  reply.toolCalls.forEach((call, index) => {
    const extra = call.extra_content === undefined ? {} : { extra_content: call.extra_content };
    if (reply.style === "whole") {
      const whole = {
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
        ...extra,
      };
      chunks.push(chunk({ tool_calls: [whole] }));
      return;
    }
    // Fragments: the name first, then the arguments in three pieces.
    const third = Math.ceil(call.arguments.length / 3);
    const head = {
      index,
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: "" },
      ...extra,
    };
    chunks.push(chunk({ tool_calls: [head] }));
    for (let i = 0; i < call.arguments.length; i += third) {
      chunks.push(
        chunk({
          tool_calls: [{ index, function: { arguments: call.arguments.slice(i, i + third) } }],
        }),
      );
    }
  });
  chunks.push(chunk({}, finishReason ?? "tool_calls"));
  return chunks;
}

/** Stream a chat reply the way OpenAI-compatible APIs do: SSE chunks, then [DONE]. */
async function streamChat(
  res: ServerResponse,
  body: Record<string, unknown>,
  callNumber: number,
  options: FakeLlmOptions,
): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream" });
  if (options.rawChat !== undefined) {
    res.end(options.rawChat);
    return;
  }
  const reply = options.chat ? options.chat(body, callNumber) : ["Hello", " there."];
  for (const payload of replyChunks(reply, options.finishReason)) {
    if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    if (res.destroyed) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
  res.end("data: [DONE]\n\n");
}

export async function startFakeLlm(options: FakeLlmOptions = {}): Promise<FakeLlm> {
  const requests: FakeRequest[] = [];
  const embedText = options.embed ?? charVector;

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (part: Buffer) => {
      raw += part.toString();
    });
    req.on("end", () => {
      const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
      const path = req.url ?? "";
      requests.push({ path, headers: req.headers, body });

      const failAll = options.failTimes === undefined || requests.length <= options.failTimes;
      const failure = options.failWhen?.(body) ?? (failAll ? options.failWith : undefined);
      if (failure) {
        res.writeHead(failure.status, { "content-type": "application/json", ...failure.headers });
        res.end(failure.body);
        return;
      }
      if (req.method === "POST" && path.endsWith("/embeddings")) {
        const input = Array.isArray(body.input) ? (body.input as string[]) : [];
        const data = input.map((text, index) => ({
          object: "embedding",
          index,
          embedding: embedText(text),
        }));
        if (options.reverseOrder) data.reverse();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data, model: body.model }));
        return;
      }
      if (req.method === "POST" && path.endsWith("/chat/completions")) {
        const chatCalls = requests.filter((r) => r.path.endsWith("/chat/completions")).length;
        void streamChat(res, body, chatCalls, options);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections(); // don't wait for streams a test abandoned
        server.close(() => resolve());
      }),
  };
}
