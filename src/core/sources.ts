// Picks the sources shown under an answer. Every chunk the model saw (the pre-fetched
// context plus any tool results) is a candidate. Once the answer is complete, the
// candidates are ranked by BM25 with the answer itself as the query, so the label points
// at the chunks whose words the answer actually used, not at whatever search ranked
// first. If the answer shares no words with any candidate, retrieval order is used.
import { BM25 } from "./bm25";
import { searchableText } from "./retriever";
import { tokenize } from "./tokenize";
import type { Chunk } from "./types";

/** A source shown under an answer. */
export interface Source {
  id: string;
  section: string;
  /** Heading path, e.g. "Projects › Paperkite". */
  title: string;
  url?: string;
}

/** A chunk is a source only if it scores at least this share of the best match. */
export const MIN_SHARE_OF_BEST = 0.5;

export interface PickSourcesOptions {
  /** Turns text into search terms. Pass the retriever's, so aliases match. */
  tokenize?: (text: string) => string[];
  /** At most this many sources, one per section. Default 2. */
  max?: number;
}

/**
 * The sources for `answer`. `evidence[0]` is the pre-fetched context and the rest are
 * tool results, in the order the tools ran.
 */
export function pickSources(
  answer: string,
  evidence: Chunk[][],
  options: PickSourcesOptions = {},
): Source[] {
  const { max = 2, tokenize: toTokens = (text: string) => tokenize(text) } = options;
  const [prefetched = [], ...fromTools] = evidence;
  const toolChunks = [...fromTools].reverse().flat();

  // Search order, for when the answer matches nothing: if the model went looking with a
  // tool, what it found (newest first); otherwise the pre-fetched context.
  const bySearch = toolChunks.length > 0 ? toolChunks : prefetched;

  const candidates = uniqueById([...toolChunks, ...prefetched]);
  const bm25 = new BM25(candidates.map((chunk) => toTokens(searchableText(chunk))));
  const ranked = bm25.search(toTokens(answer), candidates.length);
  const best = ranked[0]?.score ?? 0;
  const byAnswer = ranked
    .filter((result) => result.score >= best * MIN_SHARE_OF_BEST)
    .flatMap((result) => candidates[result.index] ?? []);

  return onePerSection(byAnswer.length > 0 ? byAnswer : bySearch, max);
}

function uniqueById(chunks: Chunk[]): Chunk[] {
  const seen = new Set<string>();
  return chunks.filter((chunk) => !seen.has(chunk.id) && seen.add(chunk.id));
}

function onePerSection(chunks: Chunk[], max: number): Source[] {
  const sources: Source[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    if (sources.length === max) break;
    if (seen.has(chunk.section)) continue;
    seen.add(chunk.section);
    sources.push({
      id: chunk.id,
      section: chunk.section,
      title: chunk.headingPath.length > 0 ? chunk.headingPath.join(" › ") : chunk.title,
      ...(chunk.url && { url: chunk.url }),
    });
  }
  return sources;
}
