// The questions `scratchrag init` asks: the owner's name, their email, and the API key
// (typed hidden, like a password). Answers given as flags, or a key that is already
// configured, are not asked again, so init can also run without a terminal.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

export interface Prompter {
  ask(question: string): Promise<string>;
  /** Ask without echoing what is typed. */
  askHidden(question: string): Promise<string>;
  close(): void;
}

/** A Prompter on the terminal. Ctrl+C quits. */
export function terminalPrompter(): Prompter {
  let muted = false;
  // readline echoes typing to its output; muting that output hides the key.
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  rl.on("SIGINT", () => {
    rl.close();
    process.stdout.write("\n");
    process.exit(130);
  });

  return {
    ask: (question) => rl.question(question),
    async askHidden(question) {
      process.stdout.write(question);
      muted = true;
      try {
        return await rl.question("");
      } finally {
        muted = false;
        process.stdout.write("\n");
      }
    },
    close: () => rl.close(),
  };
}

export interface InitAnswers {
  name: string;
  email: string;
  /** Empty when the key is already configured or was skipped. */
  apiKey: string;
}

export interface GatherOptions {
  name?: string;
  email?: string;
  /** Skip the key question, e.g. because LLM_API_KEY is already set. */
  haveKey: boolean;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const KEY_URL = "https://aistudio.google.com/apikey";

/** Ask for whatever `options` does not already provide, re-asking until it is valid. */
export async function gatherAnswers(
  options: GatherOptions,
  prompter: Prompter | null,
): Promise<InitAnswers> {
  const needed = (value: string | undefined) => !value?.trim();
  if (!prompter && (needed(options.name) || needed(options.email))) {
    throw new Error("Not running in a terminal: pass --name and --email.");
  }

  let name = options.name?.trim() ?? "";
  while (!name && prompter) {
    name = (await prompter.ask("Your name (the person the bot answers questions about): ")).trim();
  }

  let email = options.email?.trim() ?? "";
  if (email && !EMAIL.test(email)) throw new Error(`"${email}" is not a valid email address.`);
  while (!EMAIL.test(email) && prompter) {
    email = (await prompter.ask("Your email (shown when the bot cannot answer): ")).trim();
    if (!EMAIL.test(email)) console.log("  That doesn't look like an email address.");
  }

  let apiKey = "";
  if (!options.haveKey && prompter) {
    apiKey = (
      await prompter.askHidden(`Gemini API key, free at ${KEY_URL} (Enter to skip): `)
    ).trim();
  }
  return { name, email, apiKey };
}
