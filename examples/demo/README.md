# scratchrag demo

A Next.js playground for scratchrag. Its content is the portfolio of Juno Marlow,
a fictional developer: every name, company, project and link in `knowledge/` is
made up.

- `knowledge/*.md`: the five knowledge files that get ingested.
- `knowledge/eval.json`: retrieval eval questions, each with the chunk id
  prefixes a correct answer should come from.

- `app/terminal.tsx`: a small fake terminal where `ask <question>` renders `<AskInline />`.
- `app/layout.tsx`: adds `<AskWidget />` (Ctrl/Cmd+K) to every page.
- `app/api/chat/route.ts`: the chat endpoint both of them call.

Run it from the repo root (after `pnpm build`, with `LLM_API_KEY` in `.env.local`):

```sh
pnpm --filter scratchrag-demo dev
```

Then type `ask where is Juno based?` and a follow-up such as `ask and what has she built?`.
