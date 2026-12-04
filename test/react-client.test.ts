// Tests for the browser client: streamAsk end to end against the real handler (and the
// fake LLM), events split at any byte, error responses, network failures, dropped
// connections, aborts; the turn reducer; and the shared memory that makes follow-ups work.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, ConversationMessage } from "../src/core/agent";
import { defineConfig } from "../src/core/config";
import { writeIndex } from "../src/core/index-file";
import type { RagIndex } from "../src/core/types";
import { createChatHandler } from "../src/next/handler";
import {
  applyEvent,
  conversation,
  describeTool,
  MAX_CHARS,
  newTurn,
  runTurn,
  streamAsk,
  type Turn,
} from "../src/react/client";
import { type FakeLlm, type FakeLlmOptions, startFakeLlm } from "./fake-llm";

const realFetch = globalThis.fetch;
const encoder = new TextEncoder();

/** Make fetch() answer with `respond` for site paths like "/api/chat". */
function stubFetch(respond: (url: string, init: RequestInit) => Promise<Response> | Response) {
  const calls: { url: string; body: { messages: ConversationMessage[] } }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (!url.startsWith("/")) return realFetch(input, init); // the agent calling the fake LLM
    // Like the real fetch, refuse to start once already aborted.
    if (init.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return respond(url, init);
  });
  return calls;
}

function sseBody(...pieces: (string | Uint8Array)[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(typeof piece === "string" ? encoder.encode(piece) : piece);
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const sse = (event: AgentEvent) => `data: ${JSON.stringify(event)}\n\n`;

async function collect(messages: ConversationMessage[], signal?: AbortSignal) {
  const events: AgentEvent[] = [];
  await streamAsk(messages, (event) => events.push(event), signal ? { signal } : {});
  return events;
}

const ask = (content: string): ConversationMessage[] => [{ role: "user", content }];

// ---- A real handler with the fake LLM behind it, for the end-to-end tests ----

const index: RagIndex = {
  version: 1,
  createdAt: "",
  embedModel: null,
  dims: 0,
  chunks: [
    {
      id: "about#about",
      docId: "about",
      section: "about",
      title: "About",
      headingPath: ["About"],
      text: "[About]\nAda Quill is a developer in Lisbon.",
      tokens: 0,
      hash: "a",
    },
  ],
};

let dir = "";
let fake: FakeLlm | undefined;
beforeEach(async () => {
  conversation.clear();
  dir = await mkdtemp(join(tmpdir(), "scratchrag-"));
  await writeIndex(join(dir, "data", "scratchrag-index.json"), index);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await fake?.close();
  fake = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function realServer(options: FakeLlmOptions) {
  fake = await startFakeLlm(options);
  const config = defineConfig({
    owner: { name: "Ada Quill", email: "ada@example.com" },
    llm: { baseUrl: fake.baseUrl, apiKey: "test-key", chatModel: "test-chat", retries: 0 },
  });
  const handler = createChatHandler(config, { cwd: dir, onError: () => {} });
  const calls = stubFetch((url, init) => handler(new Request(`http://localhost${url}`, init)));
  return { calls, fake };
}

describe("streamAsk", () => {
  it("streams the agent's events from the real handler, end to end", async () => {
    const { calls } = await realServer({ chat: () => ["Ada lives ", "in Lisbon."] });
    const events = await collect(ask("Where does Ada live?"));

    expect(calls[0]?.url).toBe("/api/chat");
    expect(calls[0]?.body).toEqual({ messages: ask("Where does Ada live?") });
    expect(events.map((e) => e.type)).toEqual(["status", "text", "text", "sources", "done"]);
    expect(events.at(-2)).toEqual({
      type: "sources",
      sources: [{ id: "about#about", section: "about", title: "About" }],
    });
  });

  it("decodes events split anywhere, even inside a character", async () => {
    const bytes = encoder.encode(
      sse({ type: "text", text: "Projects › Café" }) + sse({ type: "done" }),
    );
    stubFetch(() => sseBody(...Array.from(bytes, (byte) => new Uint8Array([byte]))));
    expect(await collect(ask("hi"))).toEqual([
      { type: "text", text: "Projects › Café" },
      { type: "done" },
    ]);
  });

  it("turns an error response into the server's own message", async () => {
    stubFetch(() =>
      Response.json({ error: "Too many questions. Try again in 9 minutes." }, { status: 429 }),
    );
    expect(await collect(ask("hi"))).toEqual([
      { type: "error", message: "Too many questions. Try again in 9 minutes." },
      { type: "done" },
    ]);
  });

  it("uses a generic message when the error body is not JSON", async () => {
    stubFetch(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    const [error] = await collect(ask("hi"));
    expect(error).toEqual({
      type: "error",
      message: "The assistant is not available right now (HTTP 502).",
    });
  });

  it("reports a network failure instead of throwing", async () => {
    stubFetch(() => Promise.reject(new TypeError("fetch failed")));
    const [error, done] = await collect(ask("hi"));
    expect(error?.type === "error" && error.message).toMatch(/Could not reach/);
    expect(done).toEqual({ type: "done" });
  });

  it("reports a connection that ends before the answer finished", async () => {
    stubFetch(() => sseBody(sse({ type: "text", text: "Ada li" })));
    const events = await collect(ask("hi"));
    expect(events.map((e) => e.type)).toEqual(["text", "error", "done"]);
  });

  it("skips payloads that are not events", async () => {
    stubFetch(() =>
      sseBody(
        ": a comment\n\n",
        "data: [DONE]\n\n",
        'data: {"type":"weird"}\n\n',
        sse({ type: "done" }),
      ),
    );
    expect(await collect(ask("hi"))).toEqual([{ type: "done" }]);
  });

  it("stops quietly, with no error, when aborted mid-answer", async () => {
    const controller = new AbortController();
    stubFetch((_url, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(encoder.encode(sse({ type: "text", text: "Ada " })));
          init.signal?.addEventListener("abort", () =>
            c.error(new DOMException("The operation was aborted.", "AbortError")),
          );
        },
      });
      return new Response(stream);
    });
    const events: AgentEvent[] = [];
    await streamAsk(
      ask("hi"),
      (event) => {
        events.push(event);
        controller.abort(); // the visitor presses stop after the first piece
      },
      { signal: controller.signal },
    );
    expect(events).toEqual([{ type: "text", text: "Ada " }]);
  });
});

describe("applyEvent", () => {
  const play = (...events: AgentEvent[]): Turn => events.reduce(applyEvent, newTurn("q"));

  it("collects steps, answer text and sources, then finishes", () => {
    const turn = play(
      { type: "status", message: "searching portfolio" },
      { type: "tool", name: "read_section", args: { section: "projects" } },
      { type: "text", text: "Ada built " },
      { type: "text", text: "Tidewatch." },
      { type: "sources", sources: [{ id: "p#t", section: "p", title: "Projects › Tidewatch" }] },
    );
    expect(turn.status).toBe("streaming");
    expect(turn.steps).toEqual([
      { id: 0, text: "searching portfolio" },
      { id: 1, text: "reading projects" },
    ]);
    expect(turn.answer).toBe("Ada built Tidewatch.");
    expect(applyEvent(turn, { type: "done" }).status).toBe("done");
  });

  it("keeps the error status when done follows an error", () => {
    const turn = play({ type: "error", message: "busy" }, { type: "done" });
    expect(turn).toMatchObject({ status: "error", error: "busy" });
  });

  it("describes tool calls as readable steps", () => {
    expect(describeTool("search_portfolio", { query: "go experience" })).toBe(
      'searching "go experience"',
    );
    expect(describeTool("read_section", { section: "skills" })).toBe("reading skills");
    expect(describeTool("other_tool", {})).toBe("using other_tool");
  });
});

describe("shared memory", () => {
  it("sends earlier exchanges with a follow-up, on the real server too", async () => {
    const { calls, fake } = await realServer({
      chat: (_body, call) => (call === 1 ? ["Ada lives in Lisbon."] : ["She builds tide apps."]),
    });
    const updates: Turn[] = [];
    await runTurn("Where does Ada live?", { onUpdate: (turn) => updates.push(turn) });
    const second = await runTurn("And what does she build?", { onUpdate: () => {} });

    expect(updates.at(-1)?.status).toBe("done");
    expect(second.answer).toBe("She builds tide apps.");
    expect(calls[1]?.body.messages).toEqual([
      { role: "user", content: "Where does Ada live?" },
      { role: "assistant", content: "Ada lives in Lisbon." },
      { role: "user", content: "And what does she build?" },
    ]);
    // The agent passed that history on to the model.
    const lastChat = fake.requests.filter((r) => r.path.endsWith("/chat/completions")).at(-1);
    expect(JSON.stringify(lastChat?.body)).toContain("Ada lives in Lisbon.");
  });

  it("does not remember a failed or stopped turn", async () => {
    stubFetch(() => sseBody(sse({ type: "error", message: "busy" }), sse({ type: "done" })));
    expect((await runTurn("q1", { onUpdate: () => {} })).status).toBe("error");

    const controller = new AbortController();
    controller.abort();
    expect((await runTurn("q2", { onUpdate: () => {}, signal: controller.signal })).status).toBe(
      "stopped",
    );
    expect(conversation.messages()).toEqual([]);
  });

  it("keeps the last 9 exchanges and cuts long answers to the server's limit", () => {
    for (let i = 1; i <= 12; i++) conversation.remember(`q${i}`, `a${i}`);
    conversation.remember("q13", "x".repeat(5000));

    const messages = conversation.messagesFor("next");
    expect(messages).toHaveLength(19);
    expect(messages[0]).toEqual({ role: "user", content: "q5" });
    expect(messages.at(-2)?.content).toHaveLength(MAX_CHARS);
    expect(messages.at(-1)).toEqual({ role: "user", content: "next" });

    conversation.clear();
    expect(conversation.messagesFor("hi")).toEqual(ask("hi"));
  });
});
