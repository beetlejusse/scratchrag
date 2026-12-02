// Tests for the chunker: token budget, overlap, split boundaries, stable ids,
// contextual headers and content hashes.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { chunkDoc, estimateTokens, slugify, splitText } from "../src/core/chunker";
import type { MarkdownDoc } from "../src/core/types";

function doc(sections: MarkdownDoc["sections"], extra: Partial<MarkdownDoc> = {}): MarkdownDoc {
  return { docId: "projects", title: "Projects", section: "projects", sections, ...extra };
}

/** One paragraph of `count` numbered sentences, about 10 tokens each. */
function sentences(count: number): string {
  return Array.from({ length: count }, (_, i) => `Sentence ${i + 1} says something useful.`).join(
    " ",
  );
}

/** The chunk text after its "[header]\n" line. */
function bodyOf(text: string): string {
  return text.slice(text.indexOf("\n") + 1);
}

describe("slugify", () => {
  it("lowercases, folds accents and joins words with dashes", () => {
    expect(slugify("Backend and Data")).toBe("backend-and-data");
    expect(slugify("Café & Crème!")).toBe("cafe-creme");
    expect(slugify("Next.js / React")).toBe("next-js-react");
    expect(slugify("!!!")).toBe("section");
  });
});

describe("splitText", () => {
  it("keeps text that fits", () => {
    expect(splitText("short text", 10)).toEqual(["short text"]);
  });

  it("prefers paragraph boundaries and packs paragraphs together", () => {
    const paragraph = "word ".repeat(80).trim(); // about 100 tokens
    const text = [paragraph, paragraph, paragraph].join("\n\n");
    const pieces = splitText(text, 250);
    expect(pieces).toEqual([`${paragraph}\n\n${paragraph}`, paragraph]);
  });

  it("falls back to sentence boundaries inside one long paragraph", () => {
    const pieces = splitText(sentences(30), 50);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece).toMatch(/^Sentence \d+/);
      expect(piece).toMatch(/useful\.$/);
      expect(estimateTokens(piece)).toBeLessThanOrEqual(50);
    }
  });

  it("splits a list on lines before sentences", () => {
    const list = Array.from({ length: 20 }, (_, i) => `- item ${i} with a few words`).join("\n");
    for (const piece of splitText(list, 40)) {
      expect(piece.split("\n").every((line) => line.startsWith("- item"))).toBe(true);
    }
  });

  it("hard-wraps a single word that is longer than the budget", () => {
    const pieces = splitText("x".repeat(100), 10);
    expect(pieces).toHaveLength(3);
    expect(pieces.join("")).toBe("x".repeat(100));
  });
});

describe("chunkDoc", () => {
  it("makes one chunk with a contextual header for a section that fits", () => {
    const [chunk, ...rest] = chunkDoc(
      doc([{ headingPath: ["Projects", "Bodhi"], body: "Bodhi is a reading app." }], {
        url: "/projects",
      }),
    );
    expect(rest).toHaveLength(0);
    expect(chunk).toMatchObject({
      id: "projects#bodhi",
      docId: "projects",
      section: "projects",
      title: "Projects",
      url: "/projects",
      headingPath: ["Projects", "Bodhi"],
      text: "[Projects › Bodhi]\nBodhi is a reading app.",
    });
    expect(chunk?.tokens).toBe(estimateTokens(chunk?.text ?? ""));
  });

  it("stores the SHA-1 of the chunk text", () => {
    const [chunk] = chunkDoc(doc([{ headingPath: ["A"], body: "text" }]));
    const expected = createHash("sha1").update("[A]\ntext").digest("hex");
    expect(chunk?.hash).toBe(expected);
  });

  it("respects the token budget, header included, and numbers split chunks", () => {
    const chunks = chunkDoc(doc([{ headingPath: ["Projects", "Bodhi"], body: sentences(200) }]));
    expect(chunks.length).toBeGreaterThan(3);
    chunks.forEach((chunk, i) => {
      expect(chunk.id).toBe(`projects#bodhi-${i + 1}`);
      expect(chunk.text.startsWith("[Projects › Bodhi]\n")).toBe(true);
      expect(chunk.tokens).toBeLessThanOrEqual(320);
    });
  });

  it("respects a custom budget on awkward input", () => {
    const body = [sentences(20), `- ${"y".repeat(900)}`, sentences(5)].join("\n\n");
    const chunks = chunkDoc(doc([{ headingPath: ["A"], body }]), {
      maxTokens: 60,
      overlapTokens: 10,
    });
    for (const chunk of chunks) expect(chunk.tokens).toBeLessThanOrEqual(60);
  });

  it("carries about 48 tokens of overlap into the next chunk, starting at a sentence", () => {
    const chunks = chunkDoc(doc([{ headingPath: ["A"], body: sentences(200) }]));
    for (let i = 1; i < chunks.length; i++) {
      const overlap = bodyOf(chunks[i]?.text ?? "").split("\n")[0] ?? "";
      expect(estimateTokens(overlap)).toBeLessThanOrEqual(48);
      expect(estimateTokens(overlap)).toBeGreaterThanOrEqual(24);
      expect(overlap).toMatch(/^Sentence \d+/);
      expect(chunks[i - 1]?.text.endsWith(overlap)).toBe(true);
    }
  });

  it("starts the overlap at a word when no sentence boundary is near", () => {
    const body = "word ".repeat(400).trim(); // no sentence punctuation at all
    const chunks = chunkDoc(doc([{ headingPath: ["A"], body }]));
    const overlap = bodyOf(chunks[1]?.text ?? "").split("\n")[0] ?? "";
    expect(overlap).toMatch(/^word( word)+$/);
    expect(estimateTokens(overlap)).toBeGreaterThan(40);
  });

  it("gives the same ids on every run", () => {
    const input = doc([
      { headingPath: ["Projects"], body: "intro" },
      { headingPath: ["Projects", "Bodhi"], body: sentences(100) },
    ]);
    expect(chunkDoc(input).map((c) => c.id)).toEqual(chunkDoc(input).map((c) => c.id));
  });

  it("adds the parent heading when two sections share a slug", () => {
    const chunks = chunkDoc(
      doc([
        { headingPath: ["Projects", "Bodhi", "Stack"], body: "TypeScript" },
        { headingPath: ["Projects", "Ferngrid", "Stack"], body: "Python" },
      ]),
    );
    expect(chunks.map((c) => c.id)).toEqual(["projects#stack", "projects#ferngrid-stack"]);
  });

  it("labels text before the first heading with the document title", () => {
    const [chunk] = chunkDoc(doc([{ headingPath: [], body: "preamble" }]));
    expect(chunk?.id).toBe("projects#intro");
    expect(chunk?.text).toBe("[Projects]\npreamble");
  });
});
