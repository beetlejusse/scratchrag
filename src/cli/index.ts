#!/usr/bin/env node
// CLI entry point: `scratchrag <command>`. Parses arguments with util.parseArgs,
// loads .env files and the user's config, then runs the command. Expected errors print
// one line, no stack.
import { parseArgs } from "node:util";
import { ask } from "./ask";
import { findConfigFile, loadConfigFile } from "./config-file";
import { runDoctor } from "./doctor";
import { loadEnvFiles } from "./env";
import { runEval } from "./eval";
import { ingest } from "./ingest";
import { runInit } from "./init";

const HELP = `Usage: scratchrag <command> [options]

Commands:
  init              Set up this Next.js site: config, chat route, then learn and index
  ingest            Refresh the learned knowledge (when sources changed), then write the index
  learn             Rewrite the learned knowledge from your site, GitHub, blog and documents now
  doctor            Check the setup and the API key, and say how to fix problems
  eval              Score retrieval against <knowledgeDir>/eval.json
  ask "<question>"  Answer one question in the terminal with the agent (dev tool)

Options:
  --config <path>   Config file (default: ./scratchrag.config.ts)
  --name <name>     init: the person the bot answers questions about
  --email <email>   init: the email shown when the bot cannot answer
  --yes             init: never prompt (the key comes from LLM_API_KEY, if set)
  --plain           ask: one-call RAG without tools, for comparison
  --verbose         eval: show every question; ask --plain: show each chunk's ranks
  -h, --help        Show this help`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      name: { type: "string" },
      email: { type: "string" },
      yes: { type: "boolean" },
      verbose: { type: "boolean" },
      plain: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  const command = positionals[0];
  if (values.help || !command) {
    console.log(HELP);
    return 0;
  }

  const cwd = process.cwd();
  const loadConfig = () => {
    loadEnvFiles(cwd); // before the config is imported, so it can read process.env
    return loadConfigFile(findConfigFile(cwd, values.config));
  };

  switch (command) {
    case "init":
      return runInit(cwd, { name: values.name, email: values.email, yes: values.yes ?? false });
    case "doctor":
      return runDoctor(cwd, values.config);
    case "ingest":
      await ingest(await loadConfig(), cwd);
      return 0;
    case "learn":
      await ingest(await loadConfig(), cwd, { relearn: true });
      return 0;
    case "ask":
      await ask(await loadConfig(), cwd, positionals.slice(1).join(" "), {
        plain: values.plain ?? false,
        verbose: values.verbose ?? false,
      });
      return 0;
    case "eval":
      await runEval(await loadConfig(), cwd, { verbose: values.verbose ?? false });
      return 0;
    default:
      console.error(`Unknown command "${command}".\n\n${HELP}`);
      return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`\nscratchrag: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
