# scratchrag

A RAG agent written from scratch in TypeScript, shipped as one npm package with
subpath exports (`scratchrag`, `scratchrag/next`, `scratchrag/react`). The full
build spec is in `SPEC.md`; read it before starting any milestone.

## Ground rules

These rules apply to every milestone. The point of the project is learning RAG,
so how it is built matters as much as what ships.

1. **From scratch means from scratch.** No LangChain, LlamaIndex, Vercel AI SDK,
   OpenAI SDK, Google GenAI SDK, vector database or search library. The chunker,
   tokenizer, BM25, vector search, ranking, agent loop and SSE parser are
   hand-written.
2. **Allowed runtime dependency: `zod` only** (config validation). Everything
   else uses Node built-ins: `fetch`, `crypto`, `fs`, `util.parseArgs`. `react`
   and `next` are peer dependencies.
3. **External services are APIs, not libraries.** Embeddings and chat come from
   an OpenAI-compatible HTTP API called with plain `fetch`.
4. **Learning mode.** Before writing each module, explain in 3 to 5 plain
   sentences what it does and why. After each milestone, stop, show the test and
   eval output, and wait for approval before starting the next.
5. **One milestone at a time.** Do not scaffold future milestones early. Each
   milestone ends with passing tests.
6. **Nothing personal in the package.** No names, URLs or content about the site
   owner in `scratchrag`. Demo content in `examples/` is fictional.
7. **Small, readable code.** Strict TypeScript, no `any`, pure functions where
   possible, a short comment at the top of each file explaining its job. Prefer
   clarity over cleverness: this code will be read and explained in a blog post.

## Commands

- `pnpm build`: bundle `src/` to `dist/` with tsup (ESM + `.d.ts`).
- `pnpm test`: run Vitest once. Tests must run offline, with no API key.
- `pnpm typecheck`: `tsc --noEmit`.
- `pnpm lint`: Biome lint and format check. `pnpm format` applies fixes.
- `pnpm --filter scratchrag-demo dev`: run the demo Next.js app.

## Toolchain notes

- Node 22.18+. Node 20 is end-of-life, Vitest 5 and tsup 9 need 22.12+, and the CLI
  imports `scratchrag.config.ts` directly using Node's type stripping (22.18+).
- TypeScript is pinned to 6.x: TypeScript 7 ships no compiler API, which tsup's
  `.d.ts` build and Next.js type checking both need.
- `SPEC.md` and `**/knowledge/` are excluded from Biome: the spec stays verbatim,
  and Biome's Markdown formatter breaks frontmatter (it treats `---` as a rule).
