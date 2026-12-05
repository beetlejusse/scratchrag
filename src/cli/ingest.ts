// `scratchrag ingest`: first refreshes the learned knowledge files (learn only calls the AI
// when the site, GitHub, blog or documents changed), then builds the index and prints every
// chunk id with its token count and whether its embedding was new or reused. `learn` is the
// same with `relearn`, which rewrites the knowledge files even when nothing changed.
import { relative } from "node:path";
import type { ScratchragConfig } from "../core/config";
import { buildIndex } from "../core/index-file";
import { runLearnStep } from "./learn-command";

export async function ingest(
  config: ScratchragConfig,
  cwd: string,
  options: { relearn?: boolean } = {},
): Promise<void> {
  await runLearnStep(config, cwd, { force: options.relearn ?? false });
  console.log(`\nscratchrag ingest: reading ${config.knowledgeDir}/ ...`);
  const result = await buildIndex(config, { cwd });
  const { index, embeddedIds } = result;
  const embedding = index.embedModel !== null;

  console.log(`${result.docCount} files\n`);
  const width = Math.max(...index.chunks.map((chunk) => chunk.id.length));
  for (const chunk of index.chunks) {
    const status = embedding ? (embeddedIds.has(chunk.id) ? "  new" : "  cached") : "";
    console.log(`  ${chunk.id.padEnd(width)}  ${String(chunk.tokens).padStart(4)} tokens${status}`);
  }

  const totalTokens = index.chunks.reduce((sum, chunk) => sum + chunk.tokens, 0);
  console.log(`\n${index.chunks.length} chunks, ${totalTokens.toLocaleString("en-US")} tokens`);
  if (embedding) {
    console.log(
      `Embeddings: ${embeddedIds.size} new, ${result.cachedCount} cached (${index.embedModel}, ${index.dims} dimensions)`,
    );
  } else {
    console.log(`Embeddings: none, keyword-only (BM25) index: ${result.bm25OnlyReason}`);
  }
  console.log(`Wrote ${relative(cwd, result.indexPath).replace(/\\/g, "/")}\n`);
}
