# scratchrag

A retrieval-augmented generation (RAG) agent written from scratch in TypeScript.
Drop it into a Next.js site, point it at a folder of Markdown files, and visitors
get streamed answers grounded in that content.

No LangChain, no vector database, no AI SDKs: the chunker, tokenizer, BM25,
vector search, ranking, agent loop and SSE parser are all hand-written. The only
runtime dependency is `zod`.

> **Status:** early development (Phase 1). Not yet published to npm.

## Package layout

| Import             | What it gives you                            |
| ------------------ | -------------------------------------------- |
| `scratchrag`       | Config, ingest, retrieval and the agent loop |
| `scratchrag/next`  | A Next.js App Router `POST` handler          |
| `scratchrag/react` | `AskInline` and `AskWidget` components       |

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
