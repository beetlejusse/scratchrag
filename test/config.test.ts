// Tests for the config schema: defaults, validation and readable error messages.
import { describe, expect, it } from "vitest";
import { ConfigError, defineConfig, GEMINI_BASE_URL, parseConfig } from "../src/core/config";

const owner = { name: "Test Owner", email: "owner@example.com" };

describe("config", () => {
  it("fills in defaults for optional fields", () => {
    const config = defineConfig({ owner });
    expect(config.knowledgeDir).toBe("knowledge");
    expect(config.indexPath).toBe("data/scratchrag-index.json");
    expect(config.bot.name).toBe("assistant");
  });

  it("keeps values the user set", () => {
    const config = defineConfig({ owner, bot: { name: "helper-bot" }, knowledgeDir: "content" });
    expect(config.bot).toEqual({ name: "helper-bot", tone: "friendly, concise, third person" });
    expect(config.knowledgeDir).toBe("content");
  });

  it("reports every problem with its path", () => {
    const bad = { owner: { name: "", email: "not-an-email" } };
    expect(() => parseConfig(bad)).toThrow(ConfigError);
    try {
      parseConfig(bad);
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("owner.name");
      expect(message).toContain("owner.email");
    }
  });

  it("defaults the llm, embeddings and retrieval blocks", () => {
    const config = defineConfig({ owner });
    expect(config.llm).toEqual({
      baseUrl: GEMINI_BASE_URL,
      apiKey: undefined,
      chatModel: "gemini-3.5-flash-lite",
      retries: 2,
    });
    expect(config.embeddings).toEqual({ model: "gemini-embedding-001" });
    expect(config.retrieval).toEqual({ k: 5, candidates: 20, mmrLambda: 0.7, aliases: {} });
    expect(config.agent).toEqual({ maxSteps: 4, historyTurns: 8 });
  });

  it("defaults the request limits from the spec", () => {
    expect(defineConfig({ owner }).limits).toEqual({
      maxMessages: 20,
      maxChars: 1000,
      perIp: { max: 20, windowMs: 600_000 },
    });
  });

  it("accepts an onQuestion function and rejects anything else", () => {
    const onQuestion = () => {};
    expect(defineConfig({ owner, onQuestion }).onQuestion).toBe(onQuestion);
    expect(() => parseConfig({ owner, onQuestion: "log" })).toThrow(
      /onQuestion: must be a function/,
    );
  });

  it("treats empty env values as unset", () => {
    const config = defineConfig({ owner, llm: { baseUrl: "", apiKey: "  " } });
    expect(config.llm).toEqual({
      baseUrl: GEMINI_BASE_URL,
      apiKey: undefined,
      chatModel: "gemini-3.5-flash-lite",
      retries: 2,
    });
  });

  it("rejects a malformed base URL and an out-of-range mmrLambda", () => {
    expect(() =>
      parseConfig({ owner, llm: { baseUrl: "not a url" }, retrieval: { mmrLambda: 2 } }),
    ).toThrow(/llm\.baseUrl[\s\S]*retrieval\.mmrLambda/);
  });

  it("rejects a missing owner", () => {
    expect(() => parseConfig({})).toThrow(/owner/);
  });
});
