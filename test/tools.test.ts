// Tests for the agent tools: definitions list the real sections, search_portfolio and
// read_section return <doc> blocks plus their chunks, and every kind of bad call
// (invalid JSON, missing arguments, unknown section, unknown tool) returns an error string.
import { describe, expect, it } from "vitest";
import { defineConfig } from "../src/core/config";
import { Retriever } from "../src/core/retriever";
import { createTools } from "../src/core/tools";
import type { Chunk, RagIndex } from "../src/core/types";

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
    chunk("about#about", "[About]\nAda lives in Lisbon."),
    chunk("projects#tidewatch", "[Projects › Tidewatch]\nTidewatch tracks tide times."),
    chunk("projects#inkwell", "[Projects › Inkwell]\nInkwell is a writing app."),
    chunk("skills#languages", "[Skills › Languages]\nGo and TypeScript."),
  ],
};
const config = defineConfig({ owner: { name: "Ada Quill", email: "ada@example.com" } });
const tools = createTools(new Retriever(index, { onWarning: () => {} }), config);

describe("tool definitions", () => {
  it("offers both tools with the index's sections as the allowed values", () => {
    const names = tools.definitions.map((d) => d.function.name);
    expect(names).toEqual(["search_portfolio", "read_section"]);
    expect(JSON.stringify(tools.definitions)).toContain('"enum":["about","projects","skills"]');
    expect(tools.definitions[0]?.function.description).toContain("Ada Quill's portfolio");
  });
});

describe("search_portfolio", () => {
  it("returns matching chunks as <doc> blocks", async () => {
    const output = await tools.run("search_portfolio", '{"query":"tide times"}');
    expect(output.chunks[0]?.id).toBe("projects#tidewatch");
    expect(output.content).toContain('<doc n="1" id="projects#tidewatch">');
  });

  it("can be limited to one section", async () => {
    const output = await tools.run("search_portfolio", '{"query":"app","section":"projects"}');
    expect(output.chunks.every((c) => c.section === "projects")).toBe(true);
  });

  it('says "No results." instead of returning other sections', async () => {
    const output = await tools.run("search_portfolio", '{"query":"kubernetes","section":"skills"}');
    expect(output).toEqual({ content: "No results.", chunks: [] });
  });
});

describe("read_section", () => {
  it("returns every chunk of the section, in order", async () => {
    const output = await tools.run("read_section", '{"section":"projects"}');
    expect(output.chunks.map((c) => c.id)).toEqual(["projects#tidewatch", "projects#inkwell"]);
    expect(output.content).toContain('<doc n="2" id="projects#inkwell">');
  });
});

describe("bad calls return an error string, never throw", () => {
  it.each([
    ["search_portfolio", "{not json", /not valid JSON/],
    ["search_portfolio", '{"query":""}', /needs \{"query"/],
    [
      "search_portfolio",
      '{"query":"x","section":"blog"}',
      /unknown section "blog".*about, projects, skills/,
    ],
    ["read_section", "{}", /needs \{"section"/],
    ["read_section", '{"section":"hobbies"}', /unknown section "hobbies"/],
    ["delete_everything", "{}", /unknown tool "delete_everything"/],
  ])("%s %s", async (name, args, message) => {
    const output = await tools.run(name, args);
    expect(output.content).toMatch(/^Error: /);
    expect(output.content).toMatch(message);
    expect(output.chunks).toEqual([]);
  });

  it("treats empty arguments as {}", async () => {
    expect((await tools.run("read_section", "")).content).toMatch(/needs \{"section"/);
  });
});
