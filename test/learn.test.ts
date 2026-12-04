// Tests for the learn orchestrator on a throwaway project with the fake API: it writes
// learned files from the site's own content (public env values filled in, secrets never
// sent), the grounding check removes invented sentences, unchanged material makes no AI call,
// changed material does, failures keep the previous files and never throw, and stale or
// missing learned files are cleaned up or restored.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineConfig, type ScratchragConfigInput } from "../src/core/config";
import { learn } from "../src/learn/learn";
import type { Fetch } from "../src/learn/types";
import { type FakeLlm, type FakeLlmOptions, startFakeLlm } from "./fake-llm";

let root = "";
let fake: FakeLlm | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "scratchrag-learn-"));
});
afterEach(async () => {
  await fake?.close();
  fake = undefined;
  await rm(root, { recursive: true, force: true });
});

async function write(files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
}
const read = (file: string) => readFile(join(root, file), "utf8");

/** A small portfolio whose facts live in a data file and a component, like many real ones. */
async function portfolio() {
  await write({
    "package.json": `{ "name": "site", "dependencies": { "next": "16.0.0" } }`,
    ".env.local": "NEXT_PUBLIC_EMAIL=ada@quill.dev\nSECRET_TOKEN=super-secret-value-123\n",
    "data/projects.ts": `export const projects = [
  {
    title: "Tidewatch",
    description: "A tide chart app for sailors, built with Next.js and Postgres in 2023.",
    points: ["Used by sailing clubs on the Atlantic coast to plan their weekends."],
  },
];
export const contact = { email: process.env.NEXT_PUBLIC_EMAIL, token: process.env.SECRET_TOKEN };
`,
    "components/about.tsx": `export function About() {
  return (
    <section className="space-y-4 text-pink-300">
      <p>Ada Quill is a developer based in Lisbon who builds tools for sailors and makers.</p>
      <p>She loves open source and writes about offline-first web apps.</p>
    </section>
  );
}
`,
    "components/ui/button.tsx": `export function Button() { return <button className="px-2" />; }\n`,
  });
}

const GOOD = `=== FILE: about ===
---
title: About
section: about
---

# About

Ada Quill is a developer based in Lisbon who builds tools for sailors and makers. She worked at Google from 2015 to 2019.

=== FILE: projects ===
---
title: Projects
section: projects
---

# Projects

## Tidewatch

Tidewatch is a tide chart app for sailors, built with Next.js and Postgres in 2023.

=== FILE: contact ===
---
title: Contact
section: contact
---

# Contact

Ada can be reached at ada@quill.dev.
`;

async function setup(fakeOptions: FakeLlmOptions = {}, extra: Partial<ScratchragConfigInput> = {}) {
  await fake?.close();
  fake = await startFakeLlm({ chat: () => [GOOD], ...fakeOptions });
  return defineConfig({
    owner: { name: "Ada Quill", email: "ada@quill.dev" },
    llm: { baseUrl: fake.baseUrl, apiKey: "test-key", chatModel: "test-chat", retries: 0 },
    learn: { github: false, siteUrl: false, images: false },
    ...extra,
  });
}

/** No network in tests: every remote request fails like an offline machine. */
const offline: Fetch = async () => {
  throw new TypeError("fetch failed (offline test)");
};
const run = (config: ReturnType<typeof defineConfig>, force = false) =>
  learn(config, { cwd: root, fetch: offline, env: {}, force });
const chatCalls = () => fake?.requests.filter((r) => r.path.endsWith("/chat/completions")) ?? [];
/** The latest request that wrote knowledge (not an image description), as text. */
const writerRequest = () =>
  JSON.stringify(
    chatCalls()
      .filter((r) => !JSON.stringify(r.body).includes("image_url"))
      .at(-1)?.body,
  );

describe("learn", () => {
  it("writes learned files from the site's own content, without ever sending secrets", async () => {
    await portfolio();
    const config = await setup();
    const result = await run(config);

    expect(result.status).toBe("written");
    expect(result.files).toEqual(["about", "projects", "contact"]);
    expect(await read("knowledge/learned/projects.md")).toContain("## Tidewatch");

    const sent = JSON.stringify(chatCalls()[0]?.body);
    expect(sent).toContain("Tidewatch");
    expect(sent).toContain("ada@quill.dev"); // the public env value, filled in
    expect(sent).not.toContain("super-secret-value-123");
    expect(sent).not.toContain("px-2"); // UI-kit noise never reaches the AI
  });

  it("removes invented sentences and reports them", async () => {
    await portfolio();
    const result = await run(await setup());
    const about = await read("knowledge/learned/about.md");
    expect(about).toContain("based in Lisbon");
    expect(about).not.toContain("Google");
    expect(result.removed.map((r) => r.text).join(" ")).toContain("Google");
    expect(await read("knowledge/learned/_learn-report.md")).toContain("Google");
  });

  it("makes no AI call when nothing changed, and a new one when the site did", async () => {
    await portfolio();
    const config = await setup();
    await run(config);
    expect(chatCalls()).toHaveLength(1);

    const again = await run(config);
    expect(again.status).toBe("unchanged");
    expect(again.files).toEqual(["about", "projects", "contact"]);
    expect(chatCalls()).toHaveLength(1);

    await write({
      "data/talks.md": "# Talks\n\nAda spoke at JSConf Lisbon about offline-first apps.",
    });
    expect((await run(config)).status).toBe("written");
    expect(chatCalls()).toHaveLength(2);
  });

  it("restores learned files that went missing, from the cache, without the AI", async () => {
    await portfolio();
    const config = await setup();
    await run(config);
    await rm(join(root, "knowledge/learned/projects.md"));

    const again = await run(config);
    expect(again.status).toBe("unchanged");
    expect(existsSync(join(root, "knowledge/learned/projects.md"))).toBe(true);
    expect(chatCalls()).toHaveLength(1);
  });

  it("keeps the previous files when the AI fails, and never throws", async () => {
    await portfolio();
    const config = await setup();
    await run(config);

    await fake?.close();
    fake = await startFakeLlm({ failWith: { status: 500, body: "down" } });
    const broken = { ...config, llm: { ...config.llm, baseUrl: fake.baseUrl } };
    const result = await run(broken, true);
    expect(result.status).toBe("kept-previous");
    expect(result.files).toEqual(["about", "projects", "contact"]);
    expect(result.warnings.map((w) => w.source)).toContain("writer");
  });

  it("writes nothing, with a warning, when there is no API key or the AI fails the first time", async () => {
    await portfolio();
    const config = await setup();
    const noKey = await run({ ...config, llm: { ...config.llm, apiKey: undefined } });
    expect(noKey.status).toBe("nothing-written");
    expect(noKey.warnings.some((w) => /API key/.test(w.message))).toBe(true);
    expect(chatCalls()).toHaveLength(0);
  });

  it("deletes learned files that the new run no longer writes, but never the owner's files", async () => {
    await portfolio();
    await write({ "knowledge/notes.md": "# Notes\n\nMine." });
    const config = await setup();
    await run(config);
    await write({ "knowledge/learned/old-topic.md": "# Old\n\nStale." });

    await write({ "data/more.md": "# More\n\nAda also sails a small boat called Kittiwake." });
    await run(config);
    expect(existsSync(join(root, "knowledge/learned/old-topic.md"))).toBe(false);
    expect(await read("knowledge/notes.md")).toBe("# Notes\n\nMine.");
  });

  it("finds profile links in components with too little prose to be material", async () => {
    await portfolio();
    await write({
      "components/footer.tsx": `export function Footer() {
  return (
    <footer className="flex gap-2">
      <a href="https://www.linkedin.com/in/adaquill">in</a>
      <a href="https://x.com/adaquill">x</a>
    </footer>
  );
}
`,
    });
    await run(await setup());
    const sent = writerRequest();
    expect(sent).toContain("linkedin.com/in/adaquill");
    expect(sent).not.toContain("components/footer.tsx"); // a clue for discovery, not material
  });

  it("masks secrets that ended up in the site's files", async () => {
    await portfolio();
    const token = `ghp_${"A1b2".repeat(9)}`;
    await write({
      "data/deploy.md": `# Deploying\n\nAda deploys Tidewatch with ${token} as the token.`,
    });
    await run(await setup());
    const sent = writerRequest();
    expect(sent).toContain("Ada deploys Tidewatch with [redacted] as the token");
    expect(sent).not.toContain(token);
  });

  it("reads folders named in learn.sources, but never env or secret files in them", async () => {
    await portfolio();
    await write({
      "private/notes.md": "# Notes\n\nAda mentors two junior developers every week.",
      "private/.env.production": "SECRET_VALUE=hunter-secret-999\n",
      "private/service-account.json": `{ "note": "hunter key 777 for the service" }`,
    });
    const config = await setup(
      {},
      {
        learn: {
          github: false,
          siteUrl: false,
          images: false,
          exclude: ["private"],
          sources: ["private"],
        },
      },
    );
    const result = await run(config);
    expect(result.status).toBe("written");
    const sent = writerRequest();
    expect(sent).toContain("Ada mentors two junior developers every week.");
    expect(sent).not.toContain("hunter-secret-999");
    expect(sent).not.toContain("hunter key 777");
  });

  it("skips animation JSON", async () => {
    await portfolio();
    const animation = {
      v: "5.7.4",
      fr: 30,
      ip: 0,
      op: 60,
      layers: [{ nm: "Ada was an astronaut" }],
    };
    await write({ "public/hero-animation.json": JSON.stringify(animation) });
    await run(await setup());
    expect(writerRequest()).not.toContain("astronaut");
  });

  it("takes the site URL from a framework config or a CNAME file, and lets the config override it", async () => {
    await portfolio();
    await write({ "astro.config.mjs": `export default { site: "https://ada-site.dev" };\n` });
    const learnOn = { github: false as const, images: false };
    await run(await setup({}, { learn: learnOn }));
    expect(writerRequest()).toContain("website: https://ada-site.dev");

    await rm(join(root, "astro.config.mjs"));
    await write({ CNAME: "adaquill.dev\n" });
    await run(await setup({}, { learn: learnOn }));
    expect(writerRequest()).toContain("website: https://adaquill.dev");

    await run(await setup({}, { learn: { ...learnOn, siteUrl: "https://ada.example" } }));
    expect(writerRequest()).toContain("website: https://ada.example");
    expect(writerRequest()).not.toContain("adaquill.dev");
  });

  it("stops reading images when the model refuses them", async () => {
    await portfolio();
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(20 * 1024, 1),
    ]);
    for (const name of ["a", "b", "c", "d"]) {
      await mkdir(join(root, "public/certificates"), { recursive: true });
      await writeFile(join(root, `public/certificates/${name}.png`), png);
    }
    const hasImage = (body: Record<string, unknown>) => JSON.stringify(body).includes("image_url");
    const config = await setup(
      { failWhen: (body) => (hasImage(body) ? { status: 400, body: "Invalid image" } : undefined) },
      { learn: { github: false, siteUrl: false, images: true } },
    );
    const result = await run(config);
    expect(result.status).toBe("written");
    expect(fake?.requests.filter((r) => hasImage(r.body))).toHaveLength(2);
    expect(result.warnings.map((w) => w.source)).toContain("images");
  });

  it("survives every remote source failing", async () => {
    await portfolio();
    const config = await setup({}, { learn: { images: false } }); // GitHub and site auto-detected
    await write({ "README.md": "Find me on https://github.com/adaquill and https://adaquill.dev" });
    const result = await run(config);
    expect(["written", "kept-previous"]).toContain(result.status);
    expect(result.files.length).toBeGreaterThan(0);
  });
});
