// The files `scratchrag init` creates, as plain functions from the visitor-facing answers
// (name, email) to file contents. Knowledge templates keep their guidance in HTML
// comments, which the parser drops, so an unfilled file teaches the bot nothing wrong;
// only About and Contact start with one true sentence, so the bot works straight away.

export interface Owner {
  name: string;
  email: string;
}

/** "Ada Quill" -> "ada-bot". */
export function botName(name: string): string {
  const first = (name.trim().split(/\s+/)[0] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return first ? `${first}-bot` : "assistant";
}

export function configFile(owner: Owner, typescript: boolean): string {
  const header = typescript ? "" : "// @ts-check\n";
  return `${header}// scratchrag settings: who the bot answers questions about, where your knowledge
// files live, and which AI models write the answers. Created by \`scratchrag init\`.
import { defineConfig } from "scratchrag";

export default defineConfig({
  owner: { name: ${JSON.stringify(owner.name)}, email: ${JSON.stringify(owner.email)} },
  bot: { name: ${JSON.stringify(botName(owner.name))}, tone: "friendly, concise, third person" },
  knowledgeDir: "knowledge",
  indexPath: "data/scratchrag-index.json",
  // Any OpenAI-compatible API works. Without a baseUrl, Google Gemini is used.
  llm: {
    apiKey: process.env.LLM_API_KEY,
    chatModel: "gemini-3.5-flash-lite", // fast, with a generous free daily quota
    fallbackChatModel: "gemini-3.5-flash", // used only when the main model is busy or out of quota
  },
  embeddings: { model: "gemini-embedding-001" }, // or "none" for keyword search only
});
`;
}

/** The chat route. No segment config: POST routes are never cached and run on Node.js. */
export function routeFile(configImport: string): string {
  return `// The chat endpoint: POST /api/chat answers questions about you, streamed as
// Server-Sent Events. Created by \`scratchrag init\`.
import { createChatHandler } from "scratchrag/next";
import config from ${JSON.stringify(configImport)};

export const POST = createChatHandler(config);
`;
}

function knowledgeFile(title: string, body: string): string {
  return `---
title: ${title}
section: ${title.toLowerCase()}
---

# ${title}

${body.trim()}
`;
}

export function knowledgeFiles(owner: Owner): Record<string, string> {
  return {
    "about.md": knowledgeFile(
      "About",
      `
<!--
Introduce yourself in plain sentences, the way you would tell a stranger. Cover:
- what you do, and what you are best at
- where you are based, and whether you work remotely
- what kind of role or projects you are looking for
Use "## Sub-heading" sections for separate topics, e.g. "## Background", "## Outside work".
Comments like this one are ignored by scratchrag: replace the line below with your own.
-->

This is the portfolio of ${owner.name}.`,
    ),
    "skills.md": knowledgeFile(
      "Skills",
      `
<!--
List what you work with, grouped under sub-headings, with a few words of context:

## Languages
TypeScript (daily for 5 years), Go (side projects)...

Concrete beats vague: "built a Postgres-backed API serving 2M requests a day" helps the
bot far more than "experienced with databases". Sections left empty are skipped.
-->`,
    ),
    "experience.md": knowledgeFile(
      "Experience",
      `
<!--
One "## Company — Role" section per job, newest first. For each: the dates, what you did,
what you are proud of, and the tools you used. Freelance work and internships count too.
-->`,
    ),
    "projects.md": knowledgeFile(
      "Projects",
      `
<!--
One "## Project name" section per project: what it does, why you built it, the tech, and
a link. Visitors often ask "what has this person built?", so this file matters most.
-->`,
    ),
    "contact.md": knowledgeFile(
      "Contact",
      `
The best way to reach ${owner.name} is by email at ${owner.email}.

<!--
Add other ways to reach you (GitHub, LinkedIn, a website) and anything visitors should
know first, such as whether you are open to work or how quickly you usually reply.
-->`,
    ),
  };
}

/** A starter retrieval eval: questions plus the chunk ids that should answer them. */
export function evalFile(owner: Owner): string {
  const cases = [
    { q: `Who is ${owner.name}?`, expect: ["about#about"] },
    { q: `How can I contact ${owner.name}?`, expect: ["contact#contact"] },
  ];
  return `[\n${cases.map((c) => `  ${JSON.stringify(c)}`).join(",\n")}\n]\n`;
}

/** The guide `init` puts in the knowledge folder ("_" keeps it out of the bot's knowledge). */
export const KNOWLEDGE_README = `<!-- Not part of the bot's knowledge: files starting with "_" are skipped. -->

# The knowledge folder

Everything in this folder (except files starting with "_") is what your site's assistant knows.

- \`learned/\` is written automatically by \`scratchrag learn\` from your site's files, its public
  env values, GitHub, blog feeds, the live site, documents such as your resume, and images. It is
  refreshed on every build when those change, so edits there would be replaced.
- Add your own \`.md\` files here for anything else the bot should know (one topic per file, with
  \`## \` sections). They are never overwritten.
- \`learned/_learn-report.md\` lists the sources used and any sentence that was removed because
  the sources did not support it.
`;

export const ENV_EXAMPLE = `# scratchrag: the API key of your AI provider (Google Gemini by default).
# Put the real key in .env.local, and in your host's environment variables when deploying.
LLM_API_KEY=
`;

/** Where to put the widget and the terminal command, for the final message. */
export const WIDGET_LINES = `import { AskWidget } from "scratchrag/react";
// inside <body>, after {children}:
<AskWidget />`;

export const INLINE_LINES = `import { AskInline } from "scratchrag/react";
// in your terminal's command handler:
case "ask": return <AskInline question={args.join(" ")} />;`;
