# scratchrag demo

A Next.js playground for scratchrag. Its content is the portfolio of Juno Marlow,
a fictional developer: every name, company, project and link in `knowledge/` is
made up.

- `knowledge/*.md`: the five knowledge files that get ingested.
- `knowledge/eval.json`: retrieval eval questions, each with the chunk id
  prefixes a correct answer should come from.

Run it from the repo root:

```sh
pnpm --filter scratchrag-demo dev
```
