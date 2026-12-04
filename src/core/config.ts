// Config schema for scratchrag.config.ts, validated with zod. defineConfig() checks
// the user's config when it loads, fills in defaults and reports every problem by path.
// The schema grows milestone by milestone as features need new settings.
import { z } from "zod";

const ownerSchema = z.object({
  name: z.string().min(1),
  email: z.email(),
});

const botSchema = z.object({
  name: z.string().min(1).default("assistant"),
  tone: z.string().min(1).default("friendly, concise, third person"),
});

/** Gemini's OpenAI-compatible endpoint: the default, because it has a free tier. */
export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";

const llmSchema = z.object({
  /** Base URL of any OpenAI-compatible API. An empty string (unset env var) means the default. */
  baseUrl: z
    .union([z.literal(""), z.url()])
    .optional()
    .transform((url) => url || GEMINI_BASE_URL),
  /** API key, read from an env var. Never shipped to the browser or written to the index. */
  apiKey: z
    .string()
    .optional()
    .transform((key) => key?.trim() || undefined),
  /**
   * Model that writes the answers. Flash-lite by default: its free tier allows far more
   * requests a day than gemini-3.5-flash (20), and it is plenty for short grounded answers.
   */
  chatModel: z.string().min(1).default("gemini-3.5-flash-lite"),
  /** Optional backup model, used when the main one is busy or out of quota. */
  fallbackChatModel: z.string().min(1).optional(),
  /** How many times to retry a busy or temporary API error (429, 5xx, network) before giving up. */
  retries: z.number().int().min(0).max(5).default(2),
  /** Optional `reasoning_effort` for thinking models, e.g. "low". Passed through as-is. */
  reasoningEffort: z.string().min(1).optional(),
});

const embeddingsSchema = z.object({
  /** Embedding model name, or "none" for a keyword-only (BM25) index. */
  model: z.string().min(1).default("gemini-embedding-001"),
  /** Ask the model for shorter vectors (e.g. 768) to shrink the index, if it supports that. */
  dimensions: z.number().int().positive().optional(),
});

const retrievalSchema = z.object({
  /** How many chunks a search returns. */
  k: z.number().int().positive().default(5),
  /** How many candidates each search method contributes before fusing. */
  candidates: z.number().int().positive().default(20),
  /** MMR balance between relevance (1) and variety (0). */
  mmrLambda: z.number().min(0).max(1).default(0.7),
  /** Extra spellings to merge, e.g. { "gcp": "googlecloud" }. Added to the built-in ones. */
  aliases: z.record(z.string(), z.string()).default({}),
});

const agentSchema = z.object({
  /** Most LLM calls one question may use (tool calls included). Caps cost per question. */
  maxSteps: z.number().int().min(1).max(8).default(4),
  /** How many earlier messages of the conversation the model sees, for follow-ups. */
  historyTurns: z.number().int().min(0).max(40).default(8),
});

const limitsSchema = z.object({
  /** Most messages one request may carry (the conversation so far plus the new question). */
  maxMessages: z.number().int().positive().default(20),
  /** Most characters in one message. */
  maxChars: z.number().int().positive().default(1000),
  /** Questions allowed per visitor IP address within a sliding time window. */
  perIp: z
    .object({
      max: z.number().int().positive().default(20),
      windowMs: z.number().int().positive().default(600_000),
    })
    .prefault({}),
});

/** Called after each answered question. Lets a site log questions; scratchrag stores nothing. */
export type OnQuestion = (question: string, answer: string) => void | Promise<void>;

// `.prefault({})` runs an omitted block through its schema as `{}`, so each field's own
// default applies (unlike `.default()`, which would need the whole block spelled out).
export const configSchema = z.object({
  /** The person the bot answers questions about. */
  owner: ownerSchema,
  /** The bot's name and tone of voice, used to build its system prompt. */
  bot: botSchema.prefault({}),
  /** Folder of Markdown knowledge files, relative to the project root. */
  knowledgeDir: z.string().min(1).default("knowledge"),
  /** Where ingest writes the JSON index, relative to the project root. */
  indexPath: z.string().min(1).default("data/scratchrag-index.json"),
  /** Where the AI API lives and how to authenticate. */
  llm: llmSchema.prefault({}),
  /** Which embedding model turns text into vectors for meaning search. */
  embeddings: embeddingsSchema.prefault({}),
  /** Search settings. */
  retrieval: retrievalSchema.prefault({}),
  /** Agent loop settings. */
  agent: agentSchema.prefault({}),
  /** Request limits for the chat endpoint. */
  limits: limitsSchema.prefault({}),
  /** Optional, opt-in question log hook (see OnQuestion). */
  onQuestion: z
    .custom<OnQuestion>((value) => typeof value === "function", "must be a function")
    .optional(),
});

/** The config as written by the user: fields with defaults are optional. */
export type ScratchragConfigInput = z.input<typeof configSchema>;
/** The config after validation, with every default filled in. */
export type ScratchragConfig = z.output<typeof configSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Validate an unknown value as a scratchrag config. Throws ConfigError listing every issue. */
export function parseConfig(input: unknown): ScratchragConfig {
  const result = configSchema.safeParse(input);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `  - ${path}: ${issue.message}`;
  });
  throw new ConfigError(`Invalid scratchrag config:\n${problems.join("\n")}`);
}

/** Declare a scratchrag config with type checking. Validates immediately. */
export function defineConfig(config: ScratchragConfigInput): ScratchragConfig {
  return parseConfig(config);
}
