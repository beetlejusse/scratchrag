// Heading-aware recursive chunker: turns parsed sections into retrieval-sized chunks.
// A section that fits the token budget becomes one chunk; a bigger one is split at
// paragraphs, then lines, then sentences, then words, and packed back up greedily,
// with a little overlap between neighbours. Every chunk starts with its heading path.
import { createHash } from "node:crypto";
import type { Chunk, DocSection, MarkdownDoc } from "./types";

export interface ChunkOptions {
  /** Maximum tokens per chunk, contextual header included. */
  maxTokens: number;
  /** Tokens of the previous piece repeated at the start of the next one. */
  overlapTokens: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { maxTokens: 320, overlapTokens: 48 };

const CHARS_PER_TOKEN = 4;

/** Rough token estimate: about 4 characters per token for English text. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** "Backend and Data!" -> "backend-and-data". Accents are folded: "Café" -> "cafe". */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

// Split boundaries from gentlest to harshest. Each level only runs on text that the
// previous level could not make small enough.
const SEPARATORS = [
  { split: /\n\s*\n/, join: "\n\n" }, // paragraphs
  { split: /\n/, join: "\n" }, // lines and bullets
  { split: /(?<=[.!?])\s+/, join: " " }, // sentences
  { split: /\s+/, join: " " }, // words
];

/** Split text into pieces of at most `budget` tokens, preferring the gentlest boundary. */
export function splitText(text: string, budget: number, level = 0): string[] {
  if (estimateTokens(text) <= budget) return [text];

  const separator = SEPARATORS[level];
  if (!separator) return hardWrap(text, budget);

  const parts = text
    .split(separator.split)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const pieces = parts.flatMap((part) => splitText(part, budget, level + 1));
  return pack(pieces, budget, separator.join);
}

/** Greedily join neighbouring pieces while the result still fits the budget. */
function pack(pieces: string[], budget: number, joiner: string): string[] {
  const packed: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const candidate = current ? current + joiner + piece : piece;
    if (estimateTokens(candidate) <= budget) {
      current = candidate;
    } else {
      if (current) packed.push(current);
      current = piece;
    }
  }
  if (current) packed.push(current);
  return packed;
}

/** Last resort for a single "word" longer than the budget, such as a long URL. */
function hardWrap(text: string, budget: number): string[] {
  const size = budget * CHARS_PER_TOKEN;
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
  return pieces;
}

/**
 * The end of `text`, at most `maxChars` long. Starts at a sentence when one begins in
 * the first half of the tail (so we keep at least half the overlap), else at a word.
 */
function tailOf(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const tail = text.slice(-maxChars);

  const sentenceEnd = /[.!?]\s+(?=\S)/.exec(tail);
  if (sentenceEnd && sentenceEnd.index < maxChars / 2) {
    return tail.slice(sentenceEnd.index + sentenceEnd[0].length);
  }
  const firstSpace = tail.search(/\s/);
  return firstSpace === -1 ? tail : tail.slice(firstSpace).trimStart();
}

/** Split one section's body into chunk bodies, each prefixed with overlap from the last. */
function chunkBodies(body: string, bodyBudget: number, overlapTokens: number): string[] {
  if (estimateTokens(body) <= bodyBudget) return [body];

  // Leave room for the overlap so overlap + piece still fits the budget.
  const joiner = "\n";
  const pieces = splitText(body, Math.max(1, bodyBudget - overlapTokens));
  const overlapChars = overlapTokens * CHARS_PER_TOKEN - joiner.length;

  return pieces.map((piece, i) => {
    const previous = pieces[i - 1];
    return previous ? tailOf(previous, overlapChars) + joiner + piece : piece;
  });
}

function sha1(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/** Pick a slug for a section that is unique within its document. */
function uniqueSlug(path: string[], used: Set<string>): string {
  const leaf = path.length > 0 ? slugify(path.at(-1) ?? "") : "intro";
  // On a clash (two "## Stack" sections), include the parent heading.
  let slug = used.has(leaf) ? slugify(path.slice(-2).join(" ")) : leaf;
  for (let n = 2; used.has(slug); n++) slug = `${leaf}-${n}`;
  used.add(slug);
  return slug;
}

/** Turn a parsed document into chunks with stable ids, contextual headers and hashes. */
export function chunkDoc(doc: MarkdownDoc, options: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const usedSlugs = new Set<string>();
  return doc.sections.flatMap((section: DocSection) => {
    const slug = uniqueSlug(section.headingPath, usedSlugs);
    const label = section.headingPath.length > 0 ? section.headingPath : [doc.title];
    const header = `[${label.join(" › ")}]\n`;
    const bodyBudget = options.maxTokens - estimateTokens(header);
    const bodies = chunkBodies(section.body, bodyBudget, options.overlapTokens);

    return bodies.map((body, i): Chunk => {
      const text = header + body;
      const chunk: Chunk = {
        id: bodies.length === 1 ? `${doc.docId}#${slug}` : `${doc.docId}#${slug}-${i + 1}`,
        docId: doc.docId,
        section: doc.section,
        title: doc.title,
        headingPath: section.headingPath,
        text,
        tokens: estimateTokens(text),
        hash: sha1(text),
      };
      if (doc.url) chunk.url = doc.url;
      return chunk;
    });
  });
}
