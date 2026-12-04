// One ask, rendered in place, for a site with a terminal-style `ask` command:
//   case "ask": return <AskInline question={args.join(" ")} />;
// The request starts on mount and runs once, even under React StrictMode, which mounts,
// unmounts and remounts components in development. With an empty question it shows usage
// and suggested questions instead.
import { useEffect, useRef, useState } from "react";
import { AskTurn } from "./AskTurn";
import { DEFAULT_ENDPOINT, DEFAULT_SUGGESTIONS, runTurn, type Turn } from "./client";
import { Styles } from "./styles";

export interface AskInlineProps {
  question: string;
  /** The chat route. Default "/api/chat". */
  endpoint?: string;
  /** Shown with the usage line when the question is empty. */
  suggestions?: string[];
}

interface Run {
  key: string;
  controller: AbortController;
  abortTimer?: ReturnType<typeof setTimeout>;
}

export function AskInline({
  question,
  endpoint = DEFAULT_ENDPOINT,
  suggestions = DEFAULT_SUGGESTIONS,
}: AskInlineProps) {
  const text = question.trim();
  const [turn, setTurn] = useState<Turn | null>(null);
  const run = useRef<Run | null>(null);

  useEffect(() => {
    if (!text) return;
    const key = `${endpoint} ${text}`;
    const previous = run.current;
    let mine: Run;

    if (previous?.key === key) {
      // StrictMode remounted us: cancel the abort the unmount scheduled, keep the request.
      clearTimeout(previous.abortTimer);
      mine = previous;
    } else {
      const fresh: Run = { key, controller: new AbortController() };
      run.current = fresh;
      mine = fresh;
      void runTurn(text, {
        endpoint,
        signal: fresh.controller.signal,
        onUpdate: (next) => {
          if (run.current === fresh) setTurn(next);
        },
      });
    }

    // Abort a moment later rather than now: a StrictMode remount follows immediately and
    // cancels it, while a real unmount (the terminal was cleared) lets it fire.
    return () => {
      mine.abortTimer = setTimeout(() => mine.controller.abort(), 0);
    };
  }, [text, endpoint]);

  return (
    <div className="scratchrag scratchrag-inline" aria-live="polite">
      <Styles />
      {text ? turn && <AskTurn turn={turn} /> : <Usage suggestions={suggestions} />}
    </div>
  );
}

function Usage({ suggestions }: { suggestions: string[] }) {
  return (
    <>
      <p>usage: ask &lt;question&gt;</p>
      {suggestions.length > 0 && (
        <>
          <p className="scratchrag-step">try:</p>
          <ul className="scratchrag-list">
            {suggestions.map((suggestion) => (
              <li key={suggestion}>ask {suggestion}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
