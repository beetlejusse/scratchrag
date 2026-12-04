"use client";
// Public exports for "scratchrag/react": the browser client and the UI components.
// "use client" marks this whole entry as client code for Next.js, so <AskWidget /> can
// be placed straight into a server component such as app/layout.tsx. Nothing here
// touches API keys: the browser only ever talks to the site's own chat route.
export type { AgentEvent, ConversationMessage, Source } from "../core/agent";
export { AskInline, type AskInlineProps } from "./AskInline";
export { AskTurn, type AskTurnProps } from "./AskTurn";
export { AskWidget, type AskWidgetProps } from "./AskWidget";
export {
  conversation,
  type RunTurnOptions,
  runTurn,
  type StreamAskOptions,
  streamAsk,
  type Turn,
  type TurnStatus,
} from "./client";
