#!/usr/bin/env node
// CLI entry point: `scratchrag <command>`. Parses arguments with util.parseArgs,
// loads the user's config and runs the command. Expected errors print one line, no stack.
import { parseArgs } from "node:util";
import { findConfigFile, loadConfigFile } from "./config-file";
import { runEval } from "./eval";
import { ingest } from "./ingest";

const HELP = `Usage: scratchrag <command> [options]

Commands:
  ingest            Parse the knowledge folder and write the index file
  eval              Score retrieval against <knowledgeDir>/eval.json

Options:
  --config <path>   Config file (default: ./scratchrag.config.ts)
  --verbose         eval: show every question, not just the misses
  -h, --help        Show this help`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      verbose: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  const command = positionals[0];
  if (values.help || !command) {
    console.log(HELP);
    return 0;
  }

  const cwd = process.cwd();
  const loadConfig = () => loadConfigFile(findConfigFile(cwd, values.config));

  switch (command) {
    case "ingest":
      await ingest(await loadConfig(), cwd);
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
