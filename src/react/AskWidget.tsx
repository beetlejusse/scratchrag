// A floating ">_ ask ai" button that opens a terminal-style chat panel; add it once, in
// the root layout. Ctrl/Cmd+K toggles it from anywhere and Esc closes it. Focus moves to
// the input on open and back to the button on close, so it works from the keyboard alone.
// The panel shows suggestion chips until the first question, a stop button while an
// answer streams, and `clear` to start over (which also clears the shared memory).
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { AskTurn } from "./AskTurn";
import {
  conversation,
  DEFAULT_ENDPOINT,
  DEFAULT_SUGGESTIONS,
  MAX_CHARS,
  runTurn,
  type Turn,
} from "./client";
import { Styles } from "./styles";

export interface AskWidgetProps {
  /** The chat route. Default "/api/chat". */
  endpoint?: string;
  /** Questions offered as chips before the first one is asked. */
  suggestions?: string[];
}

export function AskWidget({
  endpoint = DEFAULT_ENDPOINT,
  suggestions = DEFAULT_SUGGESTIONS,
}: AskWidgetProps) {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const controller = useRef<AbortController | null>(null);
  // Bumped by `clear`, so an answer still arriving from before cannot reappear.
  const session = useRef(0);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const id = useId();
  const streaming = turns.at(-1)?.status === "streaming";

  // Shortcuts work anywhere on the page.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); // browsers use Ctrl+K for their own search box
        setOpen((value) => !value);
      } else if (event.key === "Escape") {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Focus follows the panel: into the input on open, back to the button on close.
  useEffect(() => {
    if (open) inputRef.current?.focus();
    else if (wasOpen.current) launcherRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // Keep the newest text in view while it streams.
  useEffect(() => {
    const log = logRef.current;
    if (log && turns.length > 0) log.scrollTop = log.scrollHeight;
  }, [turns]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || streaming) return;
    setInput("");
    const mine = new AbortController();
    controller.current = mine;
    const mySession = session.current;

    await runTurn(text, {
      endpoint,
      signal: mine.signal,
      onUpdate: (turn) => {
        if (session.current !== mySession) return;
        setTurns((all) =>
          all.some((t) => t.id === turn.id)
            ? all.map((t) => (t.id === turn.id ? turn : t))
            : [...all, turn],
        );
      },
    });
    if (controller.current === mine) controller.current = null;
  }

  function stop() {
    controller.current?.abort();
    inputRef.current?.focus(); // the stop button is about to disappear
  }

  function clear() {
    controller.current?.abort();
    session.current++;
    conversation.clear();
    setTurns([]);
    inputRef.current?.focus();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void ask(input);
  }

  return (
    <div className="scratchrag scratchrag-widget">
      <Styles />
      <div
        id={`${id}-panel`}
        className="scratchrag-panel"
        role="dialog"
        aria-labelledby={`${id}-title`}
        hidden={!open}
      >
        <div className="scratchrag-header">
          <span id={`${id}-title`} className="scratchrag-title">
            &gt;_ ask ai
          </span>
          <button type="button" className="scratchrag-button" onClick={clear}>
            clear
          </button>
          <button type="button" className="scratchrag-button" onClick={() => setOpen(false)}>
            close
          </button>
        </div>

        <div ref={logRef} className="scratchrag-log" role="log">
          {turns.map((turn) => (
            <AskTurn key={turn.id} turn={turn} showQuestion />
          ))}
          {turns.length === 0 && suggestions.length > 0 && (
            <div className="scratchrag-chips">
              <p className="scratchrag-step">try asking:</p>
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="scratchrag-chip"
                  onClick={() => void ask(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
        </div>

        <form className="scratchrag-form" onSubmit={onSubmit}>
          <label htmlFor={`${id}-input`} className="scratchrag-sr-only">
            Ask a question
          </label>
          <span className="scratchrag-prompt" aria-hidden="true">
            &gt;
          </span>
          <input
            id={`${id}-input`}
            ref={inputRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            maxLength={MAX_CHARS}
            autoComplete="off"
            placeholder="ask a question…"
          />
          {streaming ? (
            <button type="button" className="scratchrag-button" onClick={stop}>
              stop
            </button>
          ) : (
            <button type="submit" className="scratchrag-button" disabled={!input.trim()}>
              ask
            </button>
          )}
        </form>
      </div>

      <button
        ref={launcherRef}
        type="button"
        className="scratchrag-launcher"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">&gt;_</span> ask ai
      </button>
    </div>
  );
}
