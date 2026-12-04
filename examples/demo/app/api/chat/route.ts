// The demo's chat endpoint: POST /api/chat streams the agent's answer as Server-Sent Events.
// No route segment config is needed: POST routes are never cached and run on Node.js by
// default (and Next.js apps with cacheComponents reject `runtime` and `dynamic` exports).
import { createChatHandler } from "scratchrag/next";
import config from "@/scratchrag.config";

export const POST = createChatHandler(config);
