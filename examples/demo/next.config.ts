// Next.js config for the scratchrag demo playground.
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The chat route reads the index from disk at runtime. Next.js cannot see that read,
  // so this tells it to ship the file with the route (otherwise Vercel leaves it out).
  outputFileTracingIncludes: {
    "/api/chat": ["./data/scratchrag-index.json"],
  },
};

export default nextConfig;
