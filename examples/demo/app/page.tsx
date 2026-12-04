// Demo home page: a fake terminal where `ask <question>` answers with <AskInline />.
// The floating <AskWidget /> is added once, in the layout.
import { Terminal } from "./terminal";

export default function Home() {
  return (
    <main>
      <h1>juno marlow</h1>
      <p>
        The portfolio of a fictional developer, used to try scratchrag. Type <code>ask</code> and a
        question below, or press Ctrl/Cmd+K for the chat panel.
      </p>
      <Terminal />
    </main>
  );
}
