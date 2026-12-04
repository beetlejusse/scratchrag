// The JSON index file: buildIndex() parses the knowledge folder, chunks every
// document, embeds the chunks whose text changed since the last build, and writes
// { version, createdAt, embedModel, dims, chunks } to disk. loadIndex() reads it back
// once per process. With no API key or embeddings.model "none", the index is BM25-only.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chunkDoc } from "./chunker";
import type { ScratchragConfig } from "./config";
import { embed } from "./llm";
import { readKnowledgeDir } from "./markdown";
import type { Chunk, RagIndex } from "./types";
import { l2normalize, quantize } from "./vector";

export const INDEX_VERSION = 1;

export interface BuildResult {
  index: RagIndex;
  /** Absolute path the index was written to. */
  indexPath: string;
  /** Number of knowledge files that were read. */
  docCount: number;
  /** Ids of chunks sent to the embedding API in this build. */
  embeddedIds: Set<string>;
  /** Number of chunks whose embedding was reused from the previous index. */
  cachedCount: number;
  /** Why the index has no embeddings, when it has none. */
  bm25OnlyReason?: string;
}

/**
 * Serialize with one chunk per line: readable, diff-friendly, and still compact once
 * chunks carry long embedding vectors.
 */
export function serializeIndex(index: RagIndex): string {
  const { chunks, ...header } = index;
  const lines = chunks.map((chunk) => `    ${JSON.stringify(chunk)}`);
  const headerJson = JSON.stringify(header).slice(0, -1); // drop the closing "}"
  return `${headerJson},\n  "chunks": [\n${lines.join(",\n")}\n  ]\n}\n`;
}

export async function writeIndex(path: string, index: RagIndex): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, serializeIndex(index), "utf8");
}

/** Why this build cannot embed, or undefined when it can. */
function bm25OnlyReason(config: ScratchragConfig): string | undefined {
  if (config.embeddings.model === "none") return 'embeddings.model is "none"';
  if (!config.llm.apiKey) return "no API key (set llm.apiKey, e.g. from LLM_API_KEY)";
  return undefined;
}

/**
 * Embeddings from the previous index, keyed by chunk text hash. Only reused when the
 * model (and requested size) are the same, since vectors from different models do not mix.
 */
async function previousEmbeddings(
  path: string,
  config: ScratchragConfig,
): Promise<Map<string, number[]>> {
  const cache = new Map<string, number[]>();
  const previous = await readIndexFile(path).catch(() => null); // no or broken index: start fresh
  const { model, dimensions } = config.embeddings;
  if (!previous || previous.embedModel !== model) return cache;
  if (dimensions && previous.dims !== dimensions) return cache;

  for (const chunk of previous.chunks) {
    if (chunk.embedding) cache.set(chunk.hash, chunk.embedding);
  }
  return cache;
}

/** Give every chunk an embedding, calling the API only for text it has not seen before. */
async function embedChunks(
  chunks: Chunk[],
  config: ScratchragConfig,
  indexPath: string,
): Promise<{ chunks: Chunk[]; embeddedIds: Set<string>; dims: number }> {
  const cache = await previousEmbeddings(indexPath, config);
  const missing = chunks.filter((chunk) => !cache.has(chunk.hash));

  if (missing.length > 0) {
    const vectors = await embed(
      missing.map((chunk) => chunk.text),
      { ...config.llm, model: config.embeddings.model, dimensions: config.embeddings.dimensions },
    );
    missing.forEach((chunk, i) => {
      // Normalize so cosine = dot product later, then round to keep the file small.
      cache.set(chunk.hash, quantize(l2normalize(vectors[i] ?? [])));
    });
  }

  const embedded = chunks.map((chunk) => ({ ...chunk, embedding: cache.get(chunk.hash) ?? [] }));
  const dims = embedded[0]?.embedding.length ?? 0;
  if (embedded.some((chunk) => chunk.embedding.length !== dims)) {
    throw new Error(
      `Embeddings in ${indexPath} have different sizes (the model output size changed?).\nDelete the index file and run ingest again.`,
    );
  }
  return { chunks: embedded, embeddedIds: new Set(missing.map((chunk) => chunk.id)), dims };
}

/** Parse, chunk and (when possible) embed the knowledge folder, then write the index file. */
export async function buildIndex(
  config: ScratchragConfig,
  options: { cwd?: string } = {},
): Promise<BuildResult> {
  const cwd = options.cwd ?? process.cwd();
  const knowledgeDir = resolve(cwd, config.knowledgeDir);
  const indexPath = resolve(cwd, config.indexPath);

  const docs = await readKnowledgeDir(knowledgeDir);
  if (docs.length === 0) {
    throw new Error(`No Markdown files found in ${knowledgeDir}. Add at least one .md file.`);
  }
  const chunks = docs.flatMap((doc) => chunkDoc(doc));
  const base = { version: INDEX_VERSION, createdAt: new Date().toISOString() } as const;

  const reason = bm25OnlyReason(config);
  if (reason) {
    const index: RagIndex = { ...base, embedModel: null, dims: 0, chunks };
    await writeIndex(indexPath, index);
    return {
      index,
      indexPath,
      docCount: docs.length,
      embeddedIds: new Set(),
      cachedCount: 0,
      bm25OnlyReason: reason,
    };
  }

  const embedded = await embedChunks(chunks, config, indexPath);
  const index: RagIndex = {
    ...base,
    embedModel: config.embeddings.model,
    dims: embedded.dims,
    chunks: embedded.chunks,
  };
  await writeIndex(indexPath, index);
  return {
    index,
    indexPath,
    docCount: docs.length,
    embeddedIds: embedded.embeddedIds,
    cachedCount: chunks.length - embedded.embeddedIds.size,
  };
}

/** Read and check an index file, without caching. */
export async function readIndexFile(path: string): Promise<RagIndex> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Index file not found: ${path}\nRun \`scratchrag ingest\` first.`);
    }
    throw error;
  }

  let data: Partial<RagIndex>;
  try {
    data = JSON.parse(raw) as Partial<RagIndex>;
  } catch {
    throw new Error(`Index file is not valid JSON: ${path}\nRe-run \`scratchrag ingest\`.`);
  }
  if (data.version !== INDEX_VERSION || !Array.isArray(data.chunks)) {
    throw new Error(
      `Index file ${path} has format version ${String(data.version)}, expected ${INDEX_VERSION}.\nRe-run \`scratchrag ingest\`.`,
    );
  }
  return data as RagIndex;
}

const loaded = new Map<string, Promise<RagIndex>>();

/** Load an index once per process; later calls with the same path reuse it. */
export function loadIndex(path: string): Promise<RagIndex> {
  const key = resolve(path);
  let pending = loaded.get(key);
  if (!pending) {
    pending = readIndexFile(key);
    loaded.set(key, pending);
    // A failed load is not cached, so the next call tries again.
    pending.catch(() => loaded.delete(key));
  }
  return pending;
}
