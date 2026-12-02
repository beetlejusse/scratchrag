// scratchrag config for the demo. Juno Marlow is a fictional person.
import { defineConfig } from "scratchrag";

export default defineConfig({
  owner: { name: "Juno Marlow", email: "juno@example.com" },
  bot: { name: "juno-bot", tone: "friendly, concise, third person" },
  knowledgeDir: "knowledge",
  indexPath: "data/scratchrag-index.json",
});
