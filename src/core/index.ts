// Public exports for "scratchrag": the framework-free engine (config, ingest,
// retrieval, agent). Modules are added milestone by milestone.
export {
  type AgentEvent,
  type AgentOptions,
  type ConversationMessage,
  runAgent,
  type Source,
} from "./agent";
export {
  ConfigError,
  defineConfig,
  type OnQuestion,
  type ScratchragConfig,
  type ScratchragConfigInput,
} from "./config";
export { type BuildResult, buildIndex, loadIndex } from "./index-file";
export {
  MemoryRateLimiter,
  type MemoryRateLimiterOptions,
  type RateLimiter,
  type RateLimitResult,
} from "./ratelimit";
export {
  Retriever,
  type RetrieverOptions,
  type SearchMode,
  type SearchOptions,
} from "./retriever";
export type { Chunk, DocSection, Hit, MarkdownDoc, RagIndex } from "./types";
