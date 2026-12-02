// Tests for the config schema: defaults, validation and readable error messages.
import { describe, expect, it } from "vitest";
import { ConfigError, defineConfig, parseConfig } from "../src/core/config";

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

  it("rejects a missing owner", () => {
    expect(() => parseConfig({})).toThrow(/owner/);
  });
});
