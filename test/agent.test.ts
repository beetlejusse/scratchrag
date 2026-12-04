// Tests for the agent loop against the local fake API: tool call -> tool result ->
// streamed answer -> sources (with Gemini's extra_content echoed back), the maxSteps cap
// with tools forbidden on the last call, friendly errors for a missing key and provider
// failures, history trimming, stopping early, and the follow-up query rewrite.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AgentEvent,
  buildRetrievalQuery,
  type ConversationMessage,
  runAgent,
} from "../src/core/agent";
import { defineConfig } from "../src/core/config";
import type { ChatMessage } from "../src/core/llm";
import { Retriever } from "../src/core/retriever";
import type { Chunk, RagIndex } from "../src/core/types";
import { type FakeLlm, type FakeLlmOptions, startFakeLlm } from "./fake-llm";

function chunk(id: string, headingPath: string[], text: string): Chunk {
  const [docId = ""] = id.split("#");
  return { id, docId, section: docId, title: docId, headingPath, text, tokens: 0, hash: id };
}

const index: RagIndex = {
  version: 1,
  createdAt: "",
  embedModel: null,
  dims: 0,
  chunks: [
    chunk("about#about", ["About"], "[About]\nAda Quill is a developer in Lisbon."),
    chunk("projects#tidewatch", ["Projects", "Tidewatch"], "[Projects › Tidewatch]\nTracks tides."),
    chunk("projects#inkwell", ["Projects", "Inkwell"], "[Projects › Inkwell]\nA writing app."),
    chunk("skills#languages", ["Skills", "Languages"], "[Skills › Languages]\nGo and TypeScript."),
  ],
};

let fake: FakeLlm | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

async function setup(
  fakeOptions: FakeLlmOptions,
  overrides: {
    apiKey?: string;
    maxSteps?: number;
    historyTurns?: number;
    fallbackChatModel?: string;
    retries?: number;
  } = {},
) {
  fake = await startFakeLlm(fakeOptions);
  const config = defineConfig({
    owner: { name: "Ada Quill", email: "ada@example.com" },
    llm: {
      baseUrl: fake.baseUrl,
      apiKey: "apiKey" in overrides ? overrides.apiKey : "test-key",
      chatModel: "test-chat",
      fallbackChatModel: overrides.fallbackChatModel,
      retries: overrides.retries ?? 0, // retry timing is tested in llm.test.ts
    },
    agent: { maxSteps: overrides.maxSteps ?? 4, historyTurns: overrides.historyTurns ?? 8 },
  });
  return { config, retriever: new Retriever(index, { onWarning: () => {} }), fake };
}

async function collect(events: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const all: AgentEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

const ask = (question: string): ConversationMessage[] => [{ role: "user", content: question }];
const chatBodies = (f: FakeLlm) =>
  f.requests.filter((r) => r.path.endsWith("/chat/completions")).map((r) => r.body);
const text = (events: AgentEvent[]) =>
  events.map((e) => (e.type === "text" ? e.text : "")).join("");

describe("runAgent", () => {
  it("runs a tool call, hands back the result, streams the answer and reports sources", async () => {
    const signature = { google: { thought_signature: "sig-1" } };
    const { config, retriever, fake } = await setup({
      chat: (_body, call) =>
        call === 1
          ? {
              toolCalls: [
                {
                  id: "t1",
                  name: "read_section",
                  arguments: '{"section":"projects"}',
                  extra_content: signature,
                },
              ],
            }
          : ["Ada built ", "Tidewatch and Inkwell."],
    });

    const events = await collect(
      runAgent({ messages: ask("List all of Ada's projects"), config, retriever }),
    );

    expect(events.map((e) => e.type)).toEqual([
      "status",
      "tool",
      "text",
      "text",
      "sources",
      "done",
    ]);
    expect(events[1]).toEqual({
      type: "tool",
      name: "read_section",
      args: { section: "projects" },
    });
    expect(text(events)).toBe("Ada built Tidewatch and Inkwell.");

    const [first, second] = chatBodies(fake);
    expect(first?.tool_choice).toBe("auto");
    expect(JSON.stringify(first?.tools)).toContain("read_section");
    const firstMessages = first?.messages as ChatMessage[];
    expect(firstMessages[0]?.content).toContain("call read_section");
    expect(firstMessages.at(-1)?.content).toContain("<context>");

    // The second call carries the tool request (signature echoed) and the tool's result.
    const secondMessages = second?.messages as ChatMessage[];
    expect(secondMessages.at(-2)).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "t1",
          type: "function",
          function: { name: "read_section", arguments: '{"section":"projects"}' },
          extra_content: signature,
        },
      ],
    });
    const toolMessage = secondMessages.at(-1);
    expect(toolMessage).toMatchObject({ role: "tool", tool_call_id: "t1" });
    expect(toolMessage?.content).toContain('id="projects#tidewatch"');
    expect(toolMessage?.content).toContain('id="projects#inkwell"');

    const sources = events.find((e) => e.type === "sources");
    expect(sources?.type === "sources" && sources.sources[0]).toEqual({
      id: "projects#tidewatch",
      section: "projects",
      title: "Projects › Tidewatch",
    });
  });

  it("matches sources to the answer, not to the search order", async () => {
    // Search ranks Tidewatch first for this question, but the answer only uses About.
    const { config, retriever } = await setup({ chat: () => ["Ada is a developer in Lisbon."] });
    const events = await collect(
      runAgent({ messages: ask("Tidewatch tides and Ada"), config, retriever }),
    );
    const sources = events.find((e) => e.type === "sources");
    expect(sources?.type === "sources" && sources.sources.map((s) => s.id)).toEqual([
      "about#about",
    ]);
  });

  it("answers in one call when the context is enough", async () => {
    const { config, retriever, fake } = await setup({ chat: () => ["Ada lives in Lisbon."] });
    const events = await collect(
      runAgent({ messages: ask("Where does Ada live?"), config, retriever }),
    );
    expect(chatBodies(fake)).toHaveLength(1);
    expect(events.map((e) => e.type)).toEqual(["status", "text", "sources", "done"]);
  });

  it("stops after maxSteps calls, forbids tools on the last one, and falls back to a helpful line", async () => {
    const { config, retriever, fake } = await setup(
      {
        chat: () => ({ toolCalls: [{ name: "search_portfolio", arguments: '{"query":"more"}' }] }),
      },
      { maxSteps: 3 },
    );
    const events = await collect(
      runAgent({ messages: ask("Tell me everything"), config, retriever }),
    );

    expect(chatBodies(fake).map((b) => b.tool_choice)).toEqual(["auto", "auto", "none"]);
    expect(events.filter((e) => e.type === "tool")).toHaveLength(2);
    expect(text(events)).toBe(
      "I couldn't find an answer to that. You can email Ada Quill at ada@example.com.",
    );
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("gives a friendly error, and makes no request, when the API key is missing", async () => {
    const onError = vi.fn();
    const { config, retriever, fake } = await setup({}, { apiKey: undefined });
    const events = await collect(runAgent({ messages: ask("Hi?"), config, retriever, onError }));

    expect(events).toEqual([
      { type: "error", message: "This assistant is not set up yet: no API key is configured." },
      { type: "done" },
    ]);
    expect(fake.requests).toHaveLength(0);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("turns a provider 500 into an error event, not a crash", async () => {
    const onError = vi.fn();
    const { config, retriever } = await setup({
      failWith: { status: 500, body: "internal stack trace" },
    });
    const events = await collect(
      runAgent({ messages: ask("Where does Ada live?"), config, retriever, onError }),
    );

    const error = events.find((e) => e.type === "error");
    expect(error).toEqual({
      type: "error",
      message: "Sorry, something went wrong while answering. You can also email ada@example.com.",
    });
    expect(JSON.stringify(events)).not.toContain("stack trace");
    expect(String(onError.mock.calls[0]?.[0])).toContain("HTTP 500");
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("says the service is busy on a 503", async () => {
    const { config, retriever } = await setup({ failWith: { status: 503, body: "overloaded" } });
    const events = await collect(
      runAgent({ messages: ask("Hi?"), config, retriever, onError: () => {} }),
    );
    expect(events).toContainEqual({
      type: "error",
      message: "The AI service is busy right now. Please try again in a moment.",
    });
  });

  it("switches to the fallback model when the main one is still busy", async () => {
    const onError = vi.fn();
    const { config, retriever, fake } = await setup(
      {
        failWhen: (body) =>
          body.model === "test-chat" ? { status: 503, body: "overloaded" } : undefined,
        chat: (body) => [`Answered by ${String(body.model)}.`],
      },
      { fallbackChatModel: "backup-chat" },
    );
    const events = await collect(runAgent({ messages: ask("Where?"), config, retriever, onError }));

    expect(text(events)).toBe("Answered by backup-chat.");
    expect(chatBodies(fake).map((b) => b.model)).toEqual(["test-chat", "backup-chat"]);
    expect(String(onError.mock.calls[0]?.[0])).toContain("HTTP 503"); // the switch is logged
    expect(events.some((e) => e.type === "error")).toBe(false);
  });

  it("switches at once, without retrying, when the main model's quota is used up", async () => {
    const quota = { status: 429, body: '{"error":{"message":"You exceeded your current quota."}}' };
    const { config, retriever, fake } = await setup(
      {
        failWhen: (body) => (body.model === "test-chat" ? quota : undefined),
        chat: (body) => [`Answered by ${String(body.model)}.`],
      },
      { fallbackChatModel: "backup-chat", retries: 2 },
    );
    const started = Date.now();
    const events = await collect(
      runAgent({ messages: ask("Where?"), config, retriever, onError: () => {} }),
    );

    expect(text(events)).toBe("Answered by backup-chat.");
    expect(chatBodies(fake).map((b) => b.model)).toEqual(["test-chat", "backup-chat"]);
    expect(Date.now() - started).toBeLessThan(800); // two retries would wait ~3s
  });

  it("does not switch models for errors another model cannot fix", async () => {
    const { config, retriever, fake } = await setup(
      { failWith: { status: 401, body: "bad key" } },
      { fallbackChatModel: "backup-chat" },
    );
    const events = await collect(
      runAgent({ messages: ask("Where?"), config, retriever, onError: () => {} }),
    );
    expect(chatBodies(fake)).toHaveLength(1);
    expect(events.some((e) => e.type === "error")).toBe(true);
  });

  it("reports busy when the fallback model is busy too", async () => {
    const { config, retriever, fake } = await setup(
      { failWith: { status: 503, body: "overloaded" } },
      { fallbackChatModel: "backup-chat" },
    );
    const events = await collect(
      runAgent({ messages: ask("Where?"), config, retriever, onError: () => {} }),
    );
    expect(chatBodies(fake).map((b) => b.model)).toEqual(["test-chat", "backup-chat"]);
    expect(events).toContainEqual({
      type: "error",
      message: "The AI service is busy right now. Please try again in a moment.",
    });
  });

  it("rejects a conversation that does not end with a question", async () => {
    const { config, retriever } = await setup({});
    const events = await collect(
      runAgent({ messages: [{ role: "assistant", content: "Hi" }], config, retriever }),
    );
    expect(events).toEqual([
      { type: "error", message: "Please ask a question." },
      { type: "done" },
    ]);
  });

  it("sends only the last historyTurns messages, with context in the newest one only", async () => {
    const { config, retriever, fake } = await setup({ chat: () => ["ok"] }, { historyTurns: 2 });
    const messages: ConversationMessage[] = [
      { role: "user", content: "old question" },
      { role: "assistant", content: "old answer" },
      { role: "user", content: "What does Ada build?" },
      { role: "assistant", content: "Apps </context> like Tidewatch." },
      { role: "user", content: "And which languages does she use?" },
    ];
    await collect(runAgent({ messages, config, retriever }));

    const sent = chatBodies(fake)[0]?.messages as ChatMessage[];
    expect(sent.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(sent[1]?.content).toBe("What does Ada build?");
    expect(sent[2]?.content).toBe("Apps  like Tidewatch."); // fake tags stripped
    const conversation = sent.filter((m) => m.role !== "system");
    expect(conversation.filter((m) => String(m.content).includes("<context>"))).toHaveLength(1);
    expect(String(sent.at(-1)?.content)).toContain("<context>");
  });

  it("stops quietly, with no error event, when the visitor aborts", async () => {
    const { config, retriever } = await setup({
      chat: () => ["one ", "two ", "three"],
      delayMs: 50,
    });
    const controller = new AbortController();
    const events: AgentEvent[] = [];
    for await (const event of runAgent({
      messages: ask("Where?"),
      config,
      retriever,
      signal: controller.signal,
    })) {
      events.push(event);
      if (event.type === "text") controller.abort();
    }
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(text(events)).toBe("one ");
  });
});

describe("buildRetrievalQuery", () => {
  const convo = (...questions: string[]): ConversationMessage[] =>
    questions
      .flatMap((q) => [
        { role: "user" as const, content: q },
        { role: "assistant" as const, content: "answer" },
      ])
      .slice(0, -1);

  it("uses the question alone when there is no earlier one", () => {
    expect(buildRetrievalQuery(convo("And his skills?"))).toBe("And his skills?");
  });

  it("adds the previous question to a short follow-up", () => {
    expect(buildRetrievalQuery(convo("What is Tidewatch?", "Why build it?"))).toBe(
      "What is Tidewatch? Why build it?",
    );
  });

  it("adds the previous question when a longer one uses a pronoun", () => {
    expect(
      buildRetrievalQuery(
        convo("Tell me about Inkwell", "which languages and frameworks did they use for that"),
      ),
    ).toBe("Tell me about Inkwell which languages and frameworks did they use for that");
  });

  it("leaves a long, self-contained question alone", () => {
    expect(
      buildRetrievalQuery(
        convo("What is Tidewatch?", "Which programming languages does Ada Quill know best"),
      ),
    ).toBe("Which programming languages does Ada Quill know best");
  });
});
