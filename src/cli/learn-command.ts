// The CLI side of `learn`: runs it with progress lines, prints a short summary (files
// written, unsupported sentences removed, warnings), and removes the starter templates that
// older versions of `init` created, but only while they are exactly as created: learned
// files replace them, and anything the owner edited is never touched.
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ScratchragConfig } from "../core/config";
import { LEARNED_DIR, type LearnResult, learn } from "../learn/learn";
import { evalFile, knowledgeFiles } from "./templates";

/** Grey text in a real terminal, plain text when piped to a file. */
const dim = (text: string) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[0m` : text);

/** Run learn when it is enabled. Never throws: a failure only means older knowledge stays. */
export async function runLearnStep(
  config: ScratchragConfig,
  cwd: string,
  options: { force: boolean },
): Promise<LearnResult | null> {
  if (!config.learn.enabled) return null;
  console.log(`\nscratchrag learn: reading everything that describes ${config.owner.name} ...`);

  let result: LearnResult;
  try {
    result = await learn(config, {
      cwd,
      force: options.force,
      log: (line) => console.log(dim(line)),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(
      `! learn failed: ${message}\n  The knowledge files from the last run (if any) are kept.`,
    );
    return null;
  }

  printSummary(result, config);
  if (result.files.length > 0) await removeStarterTemplates(config, cwd);
  return result;
}

function printSummary(result: LearnResult, config: ScratchragConfig): void {
  const where = `${config.knowledgeDir}/${LEARNED_DIR}/`;
  const files = result.files.map((name) => `${name}.md`).join(", ");
  switch (result.status) {
    case "written":
      console.log(`Wrote ${result.files.length} files to ${where}: ${files}`);
      if (result.removed.length > 0) {
        console.log(
          `Removed ${result.removed.length} sentence(s) the sources did not support (see ${where}_learn-report.md)`,
        );
      }
      break;
    case "unchanged":
      console.log(
        `Nothing changed since the last run: kept ${result.files.length} files in ${where}`,
      );
      break;
    case "kept-previous":
      console.log(`! Could not write new files, so the previous ones were kept: ${files}`);
      break;
    case "nothing-written":
      console.log("! Could not write knowledge files yet (see the warnings below).");
      break;
  }

  const shown = result.warnings.slice(0, 6);
  for (const warning of shown) console.log(dim(`  ! ${warning.source}: ${warning.message}`));
  if (result.warnings.length > shown.length) {
    console.log(dim(`  ! …and ${result.warnings.length - shown.length} more warnings`));
  }
  if (result.dropped.length > 0) {
    console.log(
      dim(`  ${result.dropped.length} piece(s) of material left out to stay within size limits`),
    );
  }
}

/** Delete init's starter files that are still exactly as init wrote them. */
async function removeStarterTemplates(config: ScratchragConfig, cwd: string): Promise<void> {
  const dir = resolve(cwd, config.knowledgeDir);
  const starters: Record<string, string> = {
    ...knowledgeFiles(config.owner),
    "eval.json": evalFile(config.owner),
  };
  for (const [name, content] of Object.entries(starters)) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const current = (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
    if (current !== content) continue; // edited by the owner: keep it
    await rm(path, { force: true });
    console.log(dim(`  removed the unedited starter file ${config.knowledgeDir}/${name}`));
  }
}
