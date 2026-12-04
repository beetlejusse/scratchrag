// Draws one exchange: the question (optional), each step in muted text
// ("» searching portfolio"), the answer as it streams with a blinking cursor, then
// "↳ sources: …". Emails and domains in the answer become links. AskInline and AskWidget
// both use it, so answers look the same everywhere.
import { Fragment } from "react";
import type { Turn } from "./client";
import { linkify, safeHref } from "./linkify";

export interface AskTurnProps {
  turn: Turn;
  /** Show the question above the answer. AskInline leaves it to the terminal. */
  showQuestion?: boolean;
}

export function AskTurn({ turn, showQuestion = false }: AskTurnProps) {
  const streaming = turn.status === "streaming";
  return (
    // aria-busy lets screen readers wait for the whole answer instead of every piece.
    <div className="scratchrag-turn" aria-busy={streaming}>
      {showQuestion && (
        <p className="scratchrag-question">
          <span aria-hidden="true">&gt; </span>
          {turn.question}
        </p>
      )}
      {turn.steps.map((step) => (
        <p key={step.id} className="scratchrag-step">
          <span aria-hidden="true">» </span>
          {step.text}
        </p>
      ))}
      {(turn.answer || streaming) && (
        <p className="scratchrag-answer">
          <Linkified text={turn.answer} />
          {streaming && <span className="scratchrag-cursor" aria-hidden="true" />}
        </p>
      )}
      {turn.error && (
        <p className="scratchrag-error" role="alert">
          {turn.error}
        </p>
      )}
      {turn.status === "stopped" && <p className="scratchrag-step">» stopped</p>}
      {turn.sources.length > 0 && (
        <p className="scratchrag-sources">
          <span aria-hidden="true">↳ </span>sources:{" "}
          {turn.sources.map((source, i) => {
            const href = source.url ? safeHref(source.url) : null;
            return (
              <Fragment key={source.id}>
                {i > 0 && ", "}
                {href ? <a href={href}>{source.title}</a> : source.title}
              </Fragment>
            );
          })}
        </p>
      )}
    </div>
  );
}

function Linkified({ text }: { text: string }) {
  let offset = 0;
  return linkify(text).map((part) => {
    const key = offset;
    offset += part.text.length;
    if (!part.href) return <Fragment key={key}>{part.text}</Fragment>;
    const external = part.href.startsWith("http");
    return (
      <a
        key={key}
        href={part.href}
        {...(external && { target: "_blank", rel: "noopener noreferrer" })}
      >
        {part.text}
      </a>
    );
  });
}
