// scratchrag config for the demo. Juno Marlow is a fictional person.
import { defineConfig } from "scratchrag";

export default defineConfig({
  owner: { name: "Juno Marlow", email: "juno@example.com" },
  bot: { name: "juno-bot", tone: "friendly, concise, third person" },
  knowledgeDir: "knowledge",
  indexPath: "data/scratchrag-index.json",
  // Any OpenAI-compatible API. With LLM_BASE_URL unset, Gemini is used.
  llm: {
    baseUrl: process.env.LLM_BASE_URL,
    apiKey: process.env.LLM_API_KEY,
    chatModel: "gemini-3.5-flash-lite", // fast, with a generous free daily quota
    fallbackChatModel: "gemini-3.5-flash", // used only if the main model is busy or out of quota
  },
  embeddings: { model: "gemini-embedding-001" }, // or "none" for keyword search only
  retrieval: { k: 5, candidates: 20, mmrLambda: 0.7 },
  // The demo's knowledge is hand-written fiction, so automatic learning stays off here.
  learn: { enabled: false },
});
