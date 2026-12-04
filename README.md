# scratchrag

An AI assistant for your Next.js portfolio. Write a few Markdown files about yourself,
and visitors can ask questions ("what has she built?", "is he open to work?") and get
streamed answers grounded in what you wrote, with sources.

It is a retrieval-augmented generation (RAG) agent written from scratch in TypeScript: no
LangChain, no vector database, no AI SDKs. The chunker, tokenizer, BM25, vector search,
ranking, agent loop and SSE parser are all hand-written. The only runtime dependency is
`zod`.

> **Status:** early (0.x). The API may still change between minor versions.

## Quick start

In a Next.js App Router project:

```sh
npm install scratchrag
npx scratchrag init
```

`init` asks for your name, your email and an API key (a free
[Gemini key](https://aistudio.google.com/apikey) works), then sets everything up:

- creates `scratchrag.config.ts`, the chat route `app/api/chat/route.ts`, and a
  `knowledge/` folder with one template per topic (about, skills, experience, projects,
  contact);
- saves the key in `.env.local` and makes sure git ignores it;
- adds `<AskWidget />` to your root layout, makes `npm run build` rebuild the index, and
  adds one line to `next.config` so the index is deployed with the route;
- builds the index.

It never overwrites a file. If one of your files looks unusual, it prints the lines to add
by hand instead of guessing.

Then:

1. Write about yourself in `knowledge/*.md`. The comments in each file say what to add.
   Run `npx scratchrag ingest` after editing.
2. Run `npm run dev` and press Ctrl/Cmd+K.
3. When you deploy, add `LLM_API_KEY` to your host's environment variables (on Vercel:
   Settings, then Environment Variables). Without it, the live site cannot answer.

If anything is off, `npx scratchrag doctor` checks the whole setup, makes one real call to
each model, and says how to fix each problem.

**Requirements:** Node.js 22.18 or newer (also on your host), Next.js 15+ with the App
Router, React 19.

## Commands

| Command                    | What it does                                                                |
| -------------------------- | --------------------------------------------------------------------------- |
| `npx scratchrag init`      | Set up a Next.js site (see above)                                           |
| `npx scratchrag ingest`    | Rebuild the index from `knowledge/`; unchanged files reuse their embeddings |
| `npx scratchrag doctor`    | Check the setup and the API key                                             |
| `npx scratchrag eval`      | Score search against `knowledge/eval.json` (Hit@1/3/5, MRR)                 |
| `npx scratchrag ask "<q>"` | Answer one question in the terminal                                         |

## Package layout

| Import             | What it gives you                            |
| ------------------ | -------------------------------------------- |
| `scratchrag`       | Config, ingest, retrieval and the agent loop |
| `scratchrag/next`  | A Next.js App Router `POST` handler          |
| `scratchrag/react` | `AskInline`, `AskWidget` and `streamAsk()`   |

## Setting it up by hand

This is what `init` does, if you prefer to do it yourself:

1. Put `LLM_API_KEY` in `.env.local` (and in your host's environment variables).
2. Rebuild the index on every build: make your build script
   `"build": "scratchrag ingest && next build"`.
3. Create `app/api/chat/route.ts`:

   ```ts
   import { createChatHandler } from "scratchrag/next";
   import config from "../../../scratchrag.config";

   export const POST = createChatHandler(config);
   ```

   No `runtime` or `dynamic` export is needed: POST routes are never cached and run on
   Node.js by default. (Apps with `cacheComponents` enabled reject those exports.)

4. Tell Next.js to ship the index with the route. It is read at runtime, so the
   bundler cannot see it; without this, Vercel deploys the route without it:

   ```ts
   // next.config.ts
   const nextConfig = {
     outputFileTracingIncludes: { "/api/chat": ["./data/scratchrag-index.json"] },
   };
   ```

## What the endpoint does

- **Request:** `POST { "messages": [{ "role": "user" | "assistant", "content": "..." }] }`,
  ending with the visitor's question. Limits come from `limits` in the config
  (default: 20 messages, 1,000 characters each).
- **Response:** a `text/event-stream` of `data: <json>` events: `status`, `tool`,
  `text` (pieces of the answer), `sources`, `error` and finally `done`.
- **Errors:** `400` bad body, `413` body too large, `429` rate-limited (with
  `Retry-After`), `500` index missing. Details go to the server log only.
- **Rate limit:** 20 questions per IP per 10 minutes by default, keyed on the first
  `x-forwarded-for` address. The limiter lives in memory, so on serverless hosts each
  running instance counts separately: the real limit is per instance. Pass
  `createChatHandler(config, { rateLimiter })` to use a shared store instead.
- **Busy AI service:** 429/5xx/network errors are retried twice (about 1 s, then 2 s)
  before the answer starts. A used-up quota is not retried, since no short wait fixes it.
  If `llm.fallbackChatModel` is set, it takes over when the main model stays busy or is out
  of quota.
- **Models:** `init` sets `gemini-3.5-flash-lite` as the main model and
  `gemini-3.5-flash` as the backup. On Gemini's free tier, `gemini-3.5-flash` allows only
  20 requests a day, so it is better kept as the backup.
- **Question log (opt-in):** set `onQuestion(question, answer)` in the config to record
  questions yourself. scratchrag never stores visitor data.

## Adding the ask UI

`scratchrag/react` has two components that talk to that endpoint. Both are client
components, so they can go straight into server components such as `app/layout.tsx`.
They inject their own styles, so there is no CSS file to import.

- **A floating chat panel** on every page. Add it once, inside `<body>` in
  `app/layout.tsx`:

  ```tsx
  import { AskWidget } from "scratchrag/react";

  <AskWidget suggestions={["what do they build?", "how can I get in touch?"]} />
  ```

  Ctrl/Cmd+K toggles it and Esc closes it. It shows suggestion chips before the first
  question, a stop button while an answer streams, and `clear` to start over.

- **An `ask` command** for a terminal-style site. Render one `AskInline` per command:

  ```tsx
  case "ask":
    return <AskInline question={args.join(" ")} />;
  ```

  The steps show in muted text (`» searching portfolio`), the answer streams with a
  cursor, then `↳ sources: …`. An empty question prints usage and suggestions.

Every ask on a page shares one memory, so a follow-up works across separate commands and
the panel. It keeps the last 9 exchanges and cuts remembered answers to 1,000 characters,
which fits the endpoint's default `limits`. If you lower `limits.maxMessages` or
`limits.maxChars`, long conversations can be rejected. `clear` in the panel, or
`conversation.clear()`, resets it. Both components take `endpoint` (default
`/api/chat`).

**Theming.** Set these CSS variables anywhere above the components, for example on
`:root`:

| Variable              | Default          | Used for                                          |
| --------------------- | ---------------- | ------------------------------------------------- |
| `--scratchrag-bg`     | `#0d1117`        | Panel and button background                       |
| `--scratchrag-fg`     | `#e6edf3`        | Text (AskInline uses the page's color unless set) |
| `--scratchrag-accent` | `#3fb950`        | Prompt, questions, links, focus rings             |
| `--scratchrag-dim`    | `#8b949e`        | Steps and sources                                 |
| `--scratchrag-border` | `#30363d`        | Borders                                           |
| `--scratchrag-font`   | system monospace | Font (AskInline uses the page's font unless set)  |
| `--scratchrag-error`  | `#f85149`        | Error messages                                    |

**Your own UI.** `streamAsk(messages, onEvent, { endpoint, signal })` posts a
conversation and calls `onEvent` for each event of the answer. It never throws: network
failures, error responses and dropped connections arrive as an `error` event, then `done`.

## Development

Requires Node 22.18+ and pnpm.

```sh
pnpm install
pnpm build       # bundle to dist/
pnpm test        # run the test suite (offline, no API key)
pnpm typecheck
pnpm lint
```

`examples/demo` is a Next.js playground with fictional portfolio content:

```sh
pnpm --filter scratchrag-demo dev
```
