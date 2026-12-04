// Tests for the plain RAG answer against the fake API: the retrieved chunks reach the
// model inside <context>, the system prompt comes first, the reply streams back, and a
// missing API key fails before any request.
import { afterEach, describe, expect, it } from "vitest";
import { answerQuestion } from "../src/core/answer";
import { defineConfig } from "../src/core/config";
import type { ChatMessage } from "../src/core/llm";
import { Retriever } from "../src/core/retriever";
import type { Chunk, RagIndex } from "../src/core/types";
import { type FakeLlm, startFakeLlm } from "./fake-llm";

function chunk(id: string, text: string): Chunk {
  const [docId = ""] = id.split("#");
  return { id, docId, section: docId, title: docId, headingPath: [], text, tokens: 0, hash: id };
}

const index: RagIndex = {
  version: 1,
  createdAt: "",
  embedModel: null,
  dims: 0,
  chunks: [
    chunk("about#about", "[About]\nAda Quill is a developer based in Lisbon."),
    chunk("projects#tidewatch", "[Projects › Tidewatch]\nTidewatch tracks tide times."),
  ],
};

let fake: FakeLlm | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

const configFor = (baseUrl: string, apiKey?: string) =>
  defineConfig({
    owner: { name: "Ada Quill", email: "ada@example.com" },
    llm: { baseUrl, apiKey, chatModel: "test-chat" },
  });

describe("answerQuestion", () => {
  it("sends the system prompt and the retrieved context, and streams the reply", async () => {
    fake = await startFakeLlm({ chat: () => ["Tidewatch ", "tracks tides."] });
    const config = configFor(fake.baseUrl, "test-key");
    const retriever = new Retriever(index, { onWarning: () => {} });

    const answer = await answerQuestion("What is Tidewatch?", { config, retriever });
    expect(answer.hits[0]?.chunk.id).toBe("projects#tidewatch");

    let text = "";
    for await (const delta of answer.stream) text += delta;
    expect(text).toBe("Tidewatch tracks tides.");

    const sent = fake.requests[0]?.body.messages as ChatMessage[];
    expect(fake.requests[0]?.body.model).toBe("test-chat");
    expect(sent).toHaveLength(2);
    expect(sent[0]?.role).toBe("system");
    expect(sent[0]?.content).toContain("Ada Quill");
    expect(sent[1]?.role).toBe("user");
    expect(sent[1]?.content).toContain('<doc n="1" id="projects#tidewatch">');
    expect(sent[1]?.content).toMatch(/Question: What is Tidewatch\?$/);
    expect(sent).toEqual(answer.messages);
  });

  it("fails with a friendly message and no request when there is no API key", async () => {
    fake = await startFakeLlm();
    const retriever = new Retriever(index, { onWarning: () => {} });
    await expect(
      answerQuestion("Hi", { config: configFor(fake.baseUrl), retriever }),
    ).rejects.toThrow(/needs an API key/);
    expect(fake.requests).toHaveLength(0);
  });
});
