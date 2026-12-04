// A tiny fake terminal, the way a portfolio site might use scratchrag: `ask <question>`
// renders <AskInline />. Every ask shares one memory, so a follow-up typed as a separate
// command ("ask and what has she built?") still knows what came before.
"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { AskInline } from "scratchrag/react";

const SUGGESTIONS = ["where is Juno based?", "what has Juno built?", "does Juno know Go?"];

const HELP = `commands:
  ask <question>   ask the AI about Juno, e.g. ask where is Juno based?
  help             show this list
  clear            clear the screen
press Ctrl/Cmd+K anywhere for the chat panel`;

interface Entry {
  id: number;
  command: string;
}

export function Terminal() {
  const [entries, setEntries] = useState<Entry[]>([{ id: 0, command: "help" }]);
  const [input, setInput] = useState("");
  const nextId = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);

  // Keep the prompt in view as commands are added.
  useEffect(() => {
    if (entries.length > 0) endRef.current?.scrollIntoView({ block: "nearest" });
  }, [entries]);

  function run(event: FormEvent) {
    event.preventDefault();
    const command = input.trim();
    setInput("");
    if (command === "clear") setEntries([]);
    else if (command) setEntries((all) => [...all, { id: nextId.current++, command }]);
  }

  return (
    <section className="terminal" aria-label="Terminal">
      {entries.map((entry) => (
        <div key={entry.id} className="terminal-entry">
          <p>
            <span className="terminal-prompt">$</span> {entry.command}
          </p>
          <Output command={entry.command} />
        </div>
      ))}
      <form onSubmit={run} className="terminal-line">
        <label htmlFor="command" className="sr-only">
          Command
        </label>
        <span className="terminal-prompt" aria-hidden="true">
          $
        </span>
        <input
          id="command"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="type help"
        />
      </form>
      <div ref={endRef} />
    </section>
  );
}

function Output({ command }: { command: string }) {
  const [name = "", ...args] = command.split(/\s+/);
  if (name === "help") return <pre>{HELP}</pre>;
  if (name === "ask") return <AskInline question={args.join(" ")} suggestions={SUGGESTIONS} />;
  return <p>command not found: {name}. Type help.</p>;
}
