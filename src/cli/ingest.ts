// `scratchrag ingest`: builds the index and prints every chunk id with its token count.
import { relative } from "node:path";
import type { ScratchragConfig } from "../core/config";
import { buildIndex } from "../core/index-file";

export async function ingest(config: ScratchragConfig, cwd: string): Promise<void> {
  const { index, indexPath, docCount } = await buildIndex(config, { cwd });

  const width = Math.max(...index.chunks.map((chunk) => chunk.id.length));
  console.log(`\nscratchrag ingest: ${docCount} files in ${config.knowledgeDir}/\n`);
  for (const chunk of index.chunks) {
    console.log(`  ${chunk.id.padEnd(width)}  ${String(chunk.tokens).padStart(4)} tokens`);
  }

  const totalTokens = index.chunks.reduce((sum, chunk) => sum + chunk.tokens, 0);
  console.log(
    `\n${index.chunks.length} chunks, ${totalTokens.toLocaleString("en-US")} tokens (BM25-only, no embeddings)`,
  );
  console.log(`Wrote ${relative(cwd, indexPath).replace(/\\/g, "/")}\n`);
}
