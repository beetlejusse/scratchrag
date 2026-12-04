// Agent tools: actions the model can take besides answering. search_portfolio runs the
// hybrid search with the model's own wording (and optionally one section);
// read_section returns every chunk of a section, for "list everything" questions.
// Arguments are validated, and a bad call returns an error message the model can read
// and correct; a tool never throws.
import { z } from "zod";
import type { ScratchragConfig } from "./config";
import type { ToolDefinition } from "./llm";
import { formatDocs } from "./prompt";
import type { Retriever } from "./retriever";
import type { Chunk } from "./types";

export interface ToolOutput {
  /** What the model reads: <doc> blocks, "No results.", or "Error: ...". */
  content: string;
  /** The chunks behind the content, used to pick sources. */
  chunks: Chunk[];
}

export interface AgentTools {
  definitions: ToolDefinition[];
  /** Run a tool by name with the JSON arguments the model wrote. Never throws. */
  run: (name: string, argumentsJson: string) => Promise<ToolOutput>;
}

const searchArgsSchema = z.object({
  query: z.string().trim().min(1),
  section: z.string().optional(),
});

const readSectionArgsSchema = z.object({
  section: z.string().min(1),
});

const failure = (message: string): ToolOutput => ({ content: `Error: ${message}`, chunks: [] });

export function createTools(retriever: Retriever, config: ScratchragConfig): AgentTools {
  const sections = [...new Set(retriever.chunks.map((chunk) => chunk.section))].sort();
  const owner = config.owner.name;
  const unknownSection = (section: string) =>
    failure(`unknown section "${section}". Valid sections: ${sections.join(", ")}.`);

  const definitions: ToolDefinition[] = [
    {
      type: "function",
      function: {
        name: "search_portfolio",
        description: `Search ${owner}'s portfolio for facts. Use it when the context does not answer the question, with different or more specific words than the visitor used.`,
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "What to look for, in plain words." },
            section: {
              type: "string",
              enum: sections,
              description: "Optional: only search this section.",
            },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_section",
        description: `Read every entry in one section of ${owner}'s portfolio. Use it for questions that ask for a complete list, such as "list all projects".`,
        parameters: {
          type: "object",
          properties: { section: { type: "string", enum: sections } },
          required: ["section"],
        },
      },
    },
  ];

  async function searchPortfolio(args: unknown): Promise<ToolOutput> {
    const parsed = searchArgsSchema.safeParse(args);
    if (!parsed.success) return failure('search_portfolio needs {"query": "..."}.');
    const { query, section } = parsed.data;
    if (section && !sections.includes(section)) return unknownSection(section);

    const hits = await retriever.search(query, {
      k: config.retrieval.k,
      ...(section && { section }),
    });
    const chunks = hits.map((hit) => hit.chunk);
    return { content: chunks.length > 0 ? formatDocs(chunks) : "No results.", chunks };
  }

  function readSection(args: unknown): ToolOutput {
    const parsed = readSectionArgsSchema.safeParse(args);
    if (!parsed.success) return failure('read_section needs {"section": "..."}.');
    const { section } = parsed.data;
    if (!sections.includes(section)) return unknownSection(section);

    const chunks = retriever.chunks.filter((chunk) => chunk.section === section);
    return { content: formatDocs(chunks), chunks };
  }

  async function run(name: string, argumentsJson: string): Promise<ToolOutput> {
    let args: unknown;
    try {
      args = JSON.parse(argumentsJson || "{}");
    } catch {
      return failure(`the arguments for ${name} are not valid JSON.`);
    }
    try {
      if (name === "search_portfolio") return await searchPortfolio(args);
      if (name === "read_section") return readSection(args);
      return failure(`unknown tool "${name}". Available tools: search_portfolio, read_section.`);
    } catch (error) {
      return failure(`${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { definitions, run };
}
