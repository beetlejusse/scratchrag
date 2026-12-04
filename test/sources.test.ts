// Tests for pickSources: sources follow the words of the answer, not the search order;
// one per section, at most two, weak matches dropped, and search order as the fallback
// when the answer matches nothing.
import { describe, expect, it } from "vitest";
import { MIN_SHARE_OF_BEST, pickSources } from "../src/core/sources";
import type { Chunk } from "../src/core/types";

function chunk(id: string, headingPath: string[], text: string, url?: string): Chunk {
  const [docId = ""] = id.split("#");
  const base = { id, docId, section: docId, title: docId, headingPath, text, tokens: 0, hash: id };
  return url ? { ...base, url } : base;
}

const about = chunk(
  "about#about",
  ["About"],
  "Ada Quill is a developer based in Lisbon, Portugal.",
);
const tide = chunk(
  "projects#tidewatch",
  ["Projects", "Tidewatch"],
  "Tidewatch is a tide-chart app for sailors.",
);
const ink = chunk("projects#inkwell", ["Projects", "Inkwell"], "Inkwell is a writing app.");
const contact = chunk(
  "contact#contact",
  ["Contact"],
  "Email ada@example.com. She replies within a week.",
  "/contact",
);

const ids = (sources: { id: string }[]) => sources.map((s) => s.id);

describe("pickSources", () => {
  it("points at the chunk the answer used, even when search ranked it last", () => {
    const sources = pickSources("Ada is based in Lisbon, Portugal.", [[tide, contact, about]]);
    expect(ids(sources)).toEqual(["about#about"]);
  });

  it("names the heading path and keeps the url", () => {
    expect(pickSources("Email her at ada@example.com.", [[about, contact]])).toEqual([
      { id: "contact#contact", section: "contact", title: "Contact", url: "/contact" },
    ]);
  });

  it("gives at most two sources, one per section", () => {
    const answer =
      "Ada is a developer based in Lisbon. She built Tidewatch, a tide-chart app for sailors.";
    const sources = pickSources(answer, [[tide, ink, about, contact]]);
    expect(sources).toHaveLength(2);
    expect(new Set(sources.map((s) => s.section))).toEqual(new Set(["projects", "about"]));
  });

  it(`drops matches under ${MIN_SHARE_OF_BEST * 100}% of the best one`, () => {
    // "app" also appears in Inkwell, but Tidewatch matches the answer far better.
    const sources = pickSources("Tidewatch is a tide-chart app for sailors.", [[ink, tide]]);
    expect(ids(sources)).toEqual(["projects#tidewatch"]);
  });

  it("considers tool results as well as the pre-fetched context", () => {
    expect(ids(pickSources("Inkwell is a writing app.", [[about], [ink]]))).toEqual([
      "projects#inkwell",
    ]);
    expect(ids(pickSources("Ada is based in Lisbon.", [[about], [ink]]))).toEqual(["about#about"]);
  });

  it("falls back to search order when the answer shares no words with any chunk", () => {
    // No tools: the pre-fetched context, in order.
    expect(ids(pickSources("Yes.", [[tide, about, ink]]))).toEqual([
      "projects#tidewatch",
      "about#about",
    ]);
    // Tools: what the newest tool call found, then the earlier ones.
    expect(ids(pickSources("Yes.", [[about], [tide], [contact]]))).toEqual([
      "contact#contact",
      "projects#tidewatch",
    ]);
    // Tools that found nothing: the context again.
    expect(ids(pickSources("Yes.", [[about], []]))).toEqual(["about#about"]);
  });

  it("uses the tokenizer it is given, so aliases can match", () => {
    const go = chunk("skills#languages", ["Skills", "Languages"], "Writes golang daily.");
    const tokenize = (text: string) =>
      text
        .toLowerCase()
        .split(/\W+/)
        .filter(Boolean)
        .map((word) => (word === "golang" ? "go" : word));
    expect(ids(pickSources("She uses Go.", [[about, go]], { tokenize }))).toEqual([
      "skills#languages",
    ]);
  });

  it("returns nothing when there is no evidence at all", () => {
    expect(pickSources("Anything.", [])).toEqual([]);
  });
});
