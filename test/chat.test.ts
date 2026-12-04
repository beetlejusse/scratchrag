// Tests for chatStream() against the local fake API: streamed deltas, the final result,
// the request body, HTTP and mid-stream errors, a stream without [DONE], stopping early,
// and tool calls rebuilt from fragments (indexed, whole calls without index, extra_content).
import { afterEach, describe, expect, it } from "vitest";
import {
  type ChatOptions,
  type ChatResult,
  chatStream,
  LlmApiError,
  ToolCallAccumulator,
  type ToolDefinition,
  toWireToolCall,
} from "../src/core/llm";
import { type FakeLlm, startFakeLlm } from "./fake-llm";

let fake: FakeLlm | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

/** Drain a chat stream: every delta plus the returned result. */
async function collect(
  stream: AsyncGenerator<string, ChatResult>,
): Promise<{ deltas: string[]; result: ChatResult }> {
  const deltas: string[] = [];
  while (true) {
    const next = await stream.next();
    if (next.done) return { deltas, result: next.value };
    deltas.push(next.value);
  }
}

const options = (baseUrl: string, extra: Partial<ChatOptions> = {}): ChatOptions => ({
  baseUrl,
  apiKey: "test-key",
  model: "test-chat",
  retryDelayMs: 1,
  messages: [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hi?" },
  ],
  ...extra,
});

describe("chatStream", () => {
  it("yields each delta and returns the full reply", async () => {
    fake = await startFakeLlm({ chat: () => ["Juno ", "lives ", "in Porto."] });
    const { deltas, result } = await collect(chatStream(options(fake.baseUrl)));

    expect(deltas).toEqual(["Juno ", "lives ", "in Porto."]);
    expect(result).toEqual({
      content: "Juno lives in Porto.",
      toolCalls: [],
      finishReason: "stop",
    });
  });

  it("posts the model, messages and stream: true to /chat/completions", async () => {
    fake = await startFakeLlm();
    await collect(chatStream(options(fake.baseUrl)));

    expect(fake.requests[0]?.path).toBe("/v1/chat/completions");
    expect(fake.requests[0]?.headers.authorization).toBe("Bearer test-key");
    expect(fake.requests[0]?.body).toEqual({
      model: "test-chat",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi?" },
      ],
      stream: true,
    });
  });

  it("passes reasoning_effort through when set", async () => {
    fake = await startFakeLlm();
    await collect(chatStream(options(fake.baseUrl, { reasoningEffort: "low" })));
    expect(fake.requests[0]?.body.reasoning_effort).toBe("low");
  });

  it("sends max_tokens and temperature only when set, and images as content parts", async () => {
    fake = await startFakeLlm();
    const image = { type: "image_url" as const, image_url: { url: "data:image/png;base64,AAAA" } };
    await collect(
      chatStream(
        options(fake.baseUrl, {
          maxTokens: 800,
          temperature: 0,
          messages: [{ role: "user", content: [{ type: "text", text: "What is this?" }, image] }],
        }),
      ),
    );
    const body = fake.requests[0]?.body;
    expect(body?.max_tokens).toBe(800);
    expect(body?.temperature).toBe(0);
    expect(body?.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "What is this?" }, image] },
    ]);

    await collect(chatStream(options(fake.baseUrl)));
    expect(fake.requests[1]?.body).not.toHaveProperty("max_tokens");
    expect(fake.requests[1]?.body).not.toHaveProperty("temperature");
  });

  it("reports the finish reason, e.g. when the reply was cut off", async () => {
    fake = await startFakeLlm({ finishReason: "length" });
    const { result } = await collect(chatStream(options(fake.baseUrl)));
    expect(result.finishReason).toBe("length");
  });

  it("throws an LlmApiError with the status for an HTTP error", async () => {
    fake = await startFakeLlm({ failWith: { status: 429, body: '{"error":"quota exceeded"}' } });
    const error = await collect(chatStream(options(fake.baseUrl))).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmApiError);
    expect((error as LlmApiError).status).toBe(429);
    expect((error as Error).message).toContain("quota exceeded");
  });

  it("throws when the provider streams an error object", async () => {
    fake = await startFakeLlm({
      rawChat: `data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: {"error":{"code":500,"message":"overloaded"}}\n\n`,
    });
    await expect(collect(chatStream(options(fake.baseUrl)))).rejects.toThrow(
      /streamed an error.*overloaded/,
    );
  });

  it("finishes cleanly when the stream ends without [DONE]", async () => {
    fake = await startFakeLlm({
      rawChat: `data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}`,
    });
    const { result } = await collect(chatStream(options(fake.baseUrl)));
    expect(result).toEqual({ content: "Done", toolCalls: [], finishReason: "stop" });
  });

  it("stops downloading when the caller stops early", async () => {
    fake = await startFakeLlm({ chat: () => ["one", "two", "three"], delayMs: 50 });
    const stream = chatStream(options(fake.baseUrl));
    expect((await stream.next()).value).toBe("one");
    expect(await stream.return({ content: "", toolCalls: [], finishReason: null })).toMatchObject({
      done: true,
    });
  });

  it("rejects with an AbortError when the signal is aborted", async () => {
    fake = await startFakeLlm({ chat: () => ["one", "two", "three"], delayMs: 50 });
    const controller = new AbortController();
    const stream = chatStream(options(fake.baseUrl, { signal: controller.signal }));
    await stream.next();
    controller.abort();
    await expect(stream.next()).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("ToolCallAccumulator", () => {
  it("joins indexed fragments, even when two calls interleave", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 0, id: "a", function: { name: "search_portfolio", arguments: '{"que' } });
    acc.add({ index: 1, id: "b", function: { name: "read_section", arguments: '{"section"' } });
    acc.add({ index: 0, function: { arguments: 'ry":"go"}' } });
    acc.add({ index: 1, function: { arguments: ':"projects"}' } });
    expect(acc.result()).toEqual([
      { id: "a", name: "search_portfolio", arguments: '{"query":"go"}' },
      { id: "b", name: "read_section", arguments: '{"section":"projects"}' },
    ]);
  });

  it("keeps whole calls that arrive without an index apart by id", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ id: "x", function: { name: "read_section", arguments: '{"section":"skills"}' } });
    acc.add({ id: "y", function: { name: "read_section", arguments: '{"section":"projects"}' } });
    expect(acc.result().map((c) => [c.id, c.arguments])).toEqual([
      ["x", '{"section":"skills"}'],
      ["y", '{"section":"projects"}'],
    ]);
  });

  it("continues the latest call for a fragment with neither index nor id", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ function: { name: "search_portfolio", arguments: '{"query":' } });
    acc.add({ function: { arguments: '"ferns"}' } });
    acc.add({ function: { name: "read_section", arguments: "{}" } });
    expect(acc.result()).toEqual([
      { id: "call_1", name: "search_portfolio", arguments: '{"query":"ferns"}' },
      { id: "call_2", name: "read_section", arguments: "{}" },
    ]);
  });

  it("preserves extra_content and echoes it back in the wire format", () => {
    const acc = new ToolCallAccumulator();
    const extra = { google: { thought_signature: "sig-123" } };
    acc.add({
      id: "g1",
      function: { name: "read_section", arguments: "{}" },
      extra_content: extra,
    });
    const [call] = acc.result();
    expect(call?.extraContent).toEqual(extra);
    expect(toWireToolCall(call ?? { id: "", name: "", arguments: "" })).toEqual({
      id: "g1",
      type: "function",
      function: { name: "read_section", arguments: "{}" },
      extra_content: extra,
    });
  });
});

describe("chatStream with tools", () => {
  const tools: ToolDefinition[] = [
    {
      type: "function",
      function: {
        name: "read_section",
        description: "Read a section.",
        parameters: { type: "object" },
      },
    },
  ];

  it("sends tools and tool_choice, and returns calls rebuilt from fragments", async () => {
    fake = await startFakeLlm({
      chat: () => ({
        toolCalls: [{ id: "c1", name: "read_section", arguments: '{"section":"projects"}' }],
      }),
    });
    const { deltas, result } = await collect(
      chatStream(options(fake.baseUrl, { tools, toolChoice: "auto" })),
    );

    expect(fake.requests[0]?.body.tools).toEqual(tools);
    expect(fake.requests[0]?.body.tool_choice).toBe("auto");
    expect(deltas).toEqual([]);
    expect(result.finishReason).toBe("tool_calls");
    expect(result.toolCalls).toEqual([
      { id: "c1", name: "read_section", arguments: '{"section":"projects"}' },
    ]);
  });

  it("handles Gemini-style whole calls with an id, no index and a thought signature", async () => {
    const extra = { google: { thought_signature: "sig" } };
    fake = await startFakeLlm({
      chat: () => ({
        style: "whole",
        toolCalls: [
          {
            id: "g1",
            name: "read_section",
            arguments: '{"section":"about"}',
            extra_content: extra,
          },
          { id: "g2", name: "read_section", arguments: '{"section":"skills"}' },
        ],
      }),
    });
    const { result } = await collect(chatStream(options(fake.baseUrl, { tools })));
    expect(result.toolCalls).toEqual([
      { id: "g1", name: "read_section", arguments: '{"section":"about"}', extraContent: extra },
      { id: "g2", name: "read_section", arguments: '{"section":"skills"}' },
    ]);
  });

  it("omits tools and tool_choice when there are no tools", async () => {
    fake = await startFakeLlm();
    await collect(chatStream(options(fake.baseUrl)));
    expect(fake.requests[0]?.body).not.toHaveProperty("tools");
    expect(fake.requests[0]?.body).not.toHaveProperty("tool_choice");
  });
});
