// The CSS for AskInline and AskWidget. <Styles /> injects it with React 19's
// <style href precedence>, which hoists it into <head> once per page (server rendering
// included), so sites need no CSS import. Theme it with these variables; each one has a
// fallback, so it looks right with none set:
//   --scratchrag-bg, --scratchrag-fg, --scratchrag-accent, --scratchrag-dim,
//   --scratchrag-border, --scratchrag-font, and optionally --scratchrag-error.
// AskInline inherits the surrounding font and color unless they are set.

export const ASK_CSS = `
.scratchrag {
  --sr-bg: var(--scratchrag-bg, #0d1117);
  --sr-fg: var(--scratchrag-fg, #e6edf3);
  --sr-accent: var(--scratchrag-accent, #3fb950);
  --sr-dim: var(--scratchrag-dim, #8b949e);
  --sr-border: var(--scratchrag-border, #30363d);
  --sr-error: var(--scratchrag-error, #f85149);
  --sr-font: var(--scratchrag-font, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
}
.scratchrag p { margin: 0 0 0.25em; }
.scratchrag a { color: var(--sr-accent); text-decoration: underline; text-underline-offset: 2px; }
.scratchrag :focus-visible { outline: 2px solid var(--sr-accent); outline-offset: 2px; }

.scratchrag-inline { font-family: var(--scratchrag-font, inherit); color: var(--scratchrag-fg, inherit); }
.scratchrag-list { list-style: none; margin: 0; padding: 0 0 0 2ch; }

.scratchrag-question { color: var(--sr-accent); }
.scratchrag-step, .scratchrag-sources { color: var(--sr-dim); }
.scratchrag-answer { white-space: pre-wrap; overflow-wrap: anywhere; }
.scratchrag-error { color: var(--sr-error); }
.scratchrag-cursor {
  display: inline-block; width: 0.55em; height: 1.1em; margin-left: 1px;
  vertical-align: text-bottom; background: currentColor;
  animation: scratchrag-blink 1s steps(1) infinite;
}
@keyframes scratchrag-blink { 50% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .scratchrag-cursor { animation: none; } }

.scratchrag-widget {
  position: fixed; right: 1rem; bottom: 1rem; z-index: 2147483000;
  display: flex; flex-direction: column; align-items: flex-end; gap: 0.5rem;
  font-family: var(--sr-font); font-size: 14px; line-height: 1.5; color: var(--sr-fg);
}
.scratchrag-launcher, .scratchrag-panel {
  background: var(--sr-bg); color: var(--sr-fg); border: 1px solid var(--sr-border);
  border-radius: 8px; box-shadow: 0 8px 24px rgb(0 0 0 / 0.35);
}
.scratchrag-launcher { font: inherit; padding: 0.5rem 0.9rem; cursor: pointer; }
.scratchrag-launcher span { color: var(--sr-accent); }
.scratchrag-panel {
  display: flex; flex-direction: column;
  width: min(28rem, calc(100vw - 2rem)); height: min(32rem, calc(100vh - 6rem));
}
.scratchrag-panel[hidden] { display: none; }
.scratchrag-header {
  display: flex; align-items: center; gap: 0.5rem;
  padding: 0.5rem 0.75rem; border-bottom: 1px solid var(--sr-border);
}
.scratchrag-title { flex: 1; color: var(--sr-accent); }
.scratchrag-log {
  flex: 1; overflow-y: auto; padding: 0.75rem;
  display: flex; flex-direction: column; gap: 0.75rem;
}
.scratchrag-chips { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.scratchrag-chips p { width: 100%; }
.scratchrag-form {
  display: flex; align-items: center; gap: 0.5rem;
  padding: 0.5rem 0.75rem; border-top: 1px solid var(--sr-border);
}
.scratchrag-form:focus-within { box-shadow: inset 0 0 0 1px var(--sr-accent); }
.scratchrag-prompt { color: var(--sr-accent); }
.scratchrag-form input {
  flex: 1; min-width: 0; font: inherit; color: inherit;
  background: transparent; border: none;
}
.scratchrag-form input:focus-visible { outline: none; } /* the row's ring shows focus */
.scratchrag-button, .scratchrag-chip {
  font: inherit; color: var(--sr-dim); background: none; cursor: pointer;
  border: 1px solid var(--sr-border); border-radius: 4px; padding: 0.1rem 0.5rem;
}
.scratchrag-button:hover, .scratchrag-chip:hover { color: var(--sr-fg); border-color: var(--sr-dim); }
.scratchrag-button:disabled { opacity: 0.5; cursor: default; }
.scratchrag-sr-only {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
@media (max-width: 480px) { .scratchrag-widget { right: 0.5rem; bottom: 0.5rem; } }
`;

/** Adds the CSS to the page. React keeps one copy however many components render it. */
export function Styles() {
  return (
    <style href="scratchrag" precedence="medium">
      {ASK_CSS}
    </style>
  );
}
