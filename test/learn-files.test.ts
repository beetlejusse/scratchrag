// Tests for listProjectFiles and its rules, on small throwaway sites of different shapes
// (Next.js with a UI kit, an Astro blog, plain HTML, Jekyll data files): which files are
// kept, which are skipped and why, git versus a plain walk, size limits, and sorted posix
// paths. Every name and value in the fixtures is fictional.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyFile,
  type ListOptions,
  listProjectFiles,
  MAX_DOCUMENT_BYTES,
  MAX_FILE_BYTES,
  type ProjectFile,
  skipReason,
} from "../src/learn/files";

const options: ListOptions = {
  knowledgeDir: "knowledge",
  indexPath: "data/scratchrag-index.json",
  exclude: [],
};

const hasGit = spawnSync("git", ["--version"]).status === 0;

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "scratchrag-files-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Writes files (posix paths relative to `base`), creating folders as needed. */
async function writeTree(base: string, files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(base, ...path.split("/"));
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

/** "kind path" lines: easy to read in a failing assertion. */
const listed = (files: ProjectFile[]) => files.map((file) => `${file.kind} ${file.path}`);

/** A Next.js portfolio with a shadcn/ui kit, data files, build output and secrets. */
const nextPortfolio: Record<string, string> = {
  "README.md": "# Ada Quill's portfolio\n",
  LICENSE: "MIT License\n\nCopyright (c) 2025 Ada Quill\n",
  ".gitignore": "node_modules\n.next\n.env*.local\nnext-env.d.ts\n",
  ".env.local": "NEXT_PUBLIC_EMAIL=ada@example.dev\nGITHUB_TOKEN=ghp_fake\n",
  ".eslintrc.json": `{ "extends": "next" }`,
  "package.json": `{ "name": "portfolio", "dependencies": { "next": "16" } }`,
  "package-lock.json": `{ "lockfileVersion": 3 }`,
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "next.config.mjs": "export default {};\n",
  "next-env.d.ts": "/// <reference types='next' />\n",
  "tailwind.config.ts": "export default { content: [] };\n",
  "postcss.config.mjs": "export default { plugins: {} };\n",
  "tsconfig.json": `{ "compilerOptions": {} }`,
  "components.json": `{ "style": "default" }`,
  "middleware.ts": "export function middleware() {}\n",
  "scratchrag.config.ts": "export default {};\n",
  "app/layout.tsx": "export const metadata = { title: 'Ada Quill' };\n",
  "app/page.tsx": "export default function Page() { return <main>Hi, I am Ada.</main>; }\n",
  "app/globals.css": "body { margin: 0; }\n",
  "app/api/github/route.ts": "const user = process.env.NEXT_PUBLIC_GITHUB_USERNAME;\n",
  "components/sections/about-section.tsx": "<p>Ada builds tide-chart apps for sailors.</p>\n",
  "components/sections/contact-section.tsx": "<a href={process.env.NEXT_PUBLIC_EMAIL}>Mail</a>\n",
  "components/ui/button.tsx": "export function Button() { return <button />; }\n",
  "components/ui/use-toast.ts": "export function useToast() {}\n",
  "components/hero.test.tsx": "it('renders', () => {});\n",
  "hooks/use-mobile.tsx": "export function useIsMobile() {}\n",
  "hooks/use-toast.ts": "export function useToast() {}\n",
  "lib/utils.ts": "export function cn() {}\n",
  "data/projects.ts": "export const projects = [{ title: 'Tidewatch' }];\n",
  "data/skills.ts": "export const skills = ['TypeScript', 'Rust'];\n",
  "public/me.jpg": "fake jpeg bytes",
  "public/logo.svg": "<svg />",
  "public/resume.pdf": "%PDF-1.4 fake",
  "node_modules/react/index.js": "module.exports = {};\n",
  ".next/server/app/page.js": "built\n",
  "knowledge/about.md": "# About\n",
  "knowledge/learned/projects.md": "# Projects\n",
  "data/scratchrag-index.json": "{}",
};

const nextPortfolioListing = [
  "markdown README.md",
  "code app/api/github/route.ts",
  "code app/layout.tsx",
  "code app/page.tsx",
  "code components/sections/about-section.tsx",
  "code components/sections/contact-section.tsx",
  "code data/projects.ts",
  "code data/skills.ts",
  "image public/me.jpg",
  "document public/resume.pdf",
];

describe("classifyFile", () => {
  it.each([
    ["data/projects.ts", "code"],
    ["components/About.tsx", "code"],
    ["src/main.js", "code"],
    ["src/App.jsx", "code"],
    ["scripts/build.mjs", "code"],
    ["scripts/build.cjs", "code"],
    ["src/App.vue", "code"],
    ["src/routes/+page.svelte", "code"],
    ["src/pages/index.astro", "code"],
    ["content/posts/hello.md", "markdown"],
    ["src/content/blog/first.mdx", "markdown"],
    ["notes/old.markdown", "markdown"],
    ["public/humans.txt", "text"],
    ["data/experience.json", "data"],
    ["_data/projects.yml", "data"],
    ["_config.yaml", "data"],
    ["netlify/data.toml", "data"],
    ["data/talks.csv", "data"],
    ["data/papers.tsv", "data"],
    ["index.html", "html"],
    ["old/about.htm", "html"],
    ["public/resume.pdf", "document"],
    ["public/cv.docx", "document"],
    ["talks/keynote.pptx", "document"],
    ["data/grades.xlsx", "document"],
    ["cv.odt", "document"],
    ["slides.odp", "document"],
    ["sheet.ods", "document"],
    ["letter.rtf", "document"],
    ["public/certificate.png", "image"],
    ["public/me.jpg", "image"],
    ["public/me.jpeg", "image"],
    ["public/award.webp", "image"],
  ])("%s is %s", (path, kind) => {
    expect(classifyFile(path)).toBe(kind);
  });

  it("ignores the case of the extension and accepts Windows separators", () => {
    expect(classifyFile("public/Resume.PDF")).toBe("document");
    expect(classifyFile("photos/ME.JPG")).toBe("image");
    expect(classifyFile("content\\posts\\hello.md")).toBe("markdown");
  });

  it.each([
    "styles/globals.css",
    "public/logo.svg",
    "public/anim.gif",
    "fonts/inter.woff2",
    "LICENSE",
    "Dockerfile",
    ".env",
    ".gitignore",
    "yarn.lock",
    "dist/app.js.map",
    "backup.zip",
    "README",
  ])("skips %s", (path) => {
    expect(classifyFile(path)).toBe("skip");
  });
});

describe("skipReason", () => {
  it.each([
    "app/page.tsx",
    "app/about/page.mdx",
    "components/sections/projects-section.tsx",
    "data/projects.ts",
    "src/config.ts",
    "src/site.config.ts",
    "src/lib/data.ts",
    "src/content/blog/first-post.mdx",
    "src/pages/index.astro",
    "src/App.vue",
    "src/routes/+page.svelte",
    "content/posts/2024/hello.md",
    "content/security.md",
    "_config.yml",
    "_data/resume.yml",
    "_posts/2023-01-01-hello.md",
    "gatsby-config.js",
    "index.html",
    "about.htm",
    "README.md",
    "public/humans.txt",
    "public/resume.pdf",
    "public/images/certificate.png",
    "data/talks.csv",
    "knowledgebase/notes.md",
  ])("keeps %s", (path) => {
    expect(skipReason(path, options)).toBeNull();
  });

  it.each([
    ["node_modules/react/index.js", "node_modules folder"],
    ["apps/web/node_modules/x/readme.md", "node_modules folder"],
    [".next/server/app/page.js", ".next folder"],
    [".astro/content.d.ts", ".astro folder"],
    [".github/workflows/deploy.yml", "hidden folder"],
    ["dist/index.html", "dist folder"],
    ["build/about.html", "build folder"],
    ["out/index.html", "out folder"],
    ["coverage/index.html", "coverage folder"],
    ["_site/index.html", "_site folder"],
    ["vendor/prism.js", "vendor folder"],
    ["src/__tests__/about.tsx", "__tests__ folder"],
    ["src/__mocks__/fetch.ts", "__mocks__ folder"],
    ["tests/home.spec.ts", "tests folder"],
    [".env", "env file"],
    [".env.local", "env file"],
    ["apps/web/.env.production", "env file"],
    [".eslintrc.json", "hidden file"],
    ["public/.well-known/security.txt", "hidden folder"],
    ["styles/globals.css", "unsupported file type"],
    ["public/logo.svg", "unsupported file type"],
    ["dist.js.map", "unsupported file type"],
    ["package.json", "lockfile, manifest or tool config"],
    ["apps/web/package.json", "lockfile, manifest or tool config"],
    ["package-lock.json", "lockfile, manifest or tool config"],
    ["pnpm-lock.yaml", "lockfile, manifest or tool config"],
    ["biome.json", "lockfile, manifest or tool config"],
    ["components.json", "lockfile, manifest or tool config"],
    ["vercel.json", "lockfile, manifest or tool config"],
    ["netlify.toml", "lockfile, manifest or tool config"],
    ["turbo.json", "lockfile, manifest or tool config"],
    ["next-env.d.ts", "type declarations"],
    ["src/env.d.ts", "type declarations"],
    ["public/js/jquery.min.js", "minified"],
    ["components/hero.test.tsx", "test or story"],
    ["lib/api.spec.ts", "test or story"],
    ["components/Button.stories.tsx", "test or story"],
    ["components/ui/button.tsx", "UI kit"],
    ["src/components/ui/card.tsx", "UI kit"],
    ["app/components/ui/dialog.tsx", "UI kit"],
    ["lib/utils.ts", "UI kit"],
    ["src/lib/utils.ts", "UI kit"],
    ["hooks/use-toast.ts", "UI kit"],
    ["src/hooks/use-mobile.tsx", "UI kit"],
    ["firebase-adminsdk.json", "may hold secrets"],
    ["config/service-account.json", "may hold secrets"],
    ["client_secret.json", "may hold secrets"],
    ["LICENSE.md", "repository boilerplate"],
    ["CODE_OF_CONDUCT.md", "repository boilerplate"],
    ["CHANGELOG.md", "repository boilerplate"],
  ])("skips %s (%s)", (path, reason) => {
    expect(skipReason(path, options)).toBe(reason);
  });

  it.each([
    "next.config.mjs",
    "next.config.ts",
    "nuxt.config.ts",
    "astro.config.mjs",
    "svelte.config.js",
    "vite.config.ts",
    "vitest.config.ts",
    "jest.config.js",
    "playwright.config.ts",
    "postcss.config.cjs",
    "tailwind.config.ts",
    "eslint.config.js",
    "prettier.config.mjs",
    "babel.config.js",
    "sentry.client.config.ts",
    "scratchrag.config.ts",
    "tsconfig.json",
    "tsconfig.node.json",
    "jsconfig.json",
    "middleware.ts",
    "src/middleware.ts",
    "instrumentation.ts",
    "apps/site/next.config.js",
  ])("skips the tool config %s", (path) => {
    expect(skipReason(path, options)).toBe("tool config");
  });

  it("skips the knowledge folder, learned files included, and the index file", () => {
    expect(skipReason("knowledge/about.md", options)).toBe("knowledge folder");
    expect(skipReason("knowledge/learned/projects.md", options)).toBe("knowledge folder");
    expect(skipReason("data/scratchrag-index.json", options)).toBe("index file");
    expect(skipReason("data/projects.json", options)).toBeNull();
  });

  it("skips excluded prefixes, whole segments only", () => {
    const withExclude = { ...options, exclude: ["content/drafts", "notes/private.md"] };
    expect(skipReason("content/drafts/wip.md", withExclude)).toBe("excluded in config");
    expect(skipReason("content/drafts", withExclude)).toBe("excluded in config");
    expect(skipReason("notes/private.md", withExclude)).toBe("excluded in config");
    expect(skipReason("content/drafts-2024/post.md", withExclude)).toBeNull();
    expect(skipReason("content/posts/hello.md", withExclude)).toBeNull();
  });

  it("normalizes paths written in the config: ./, trailing slashes, backslashes, case", () => {
    const messy: ListOptions = {
      knowledgeDir: "./content/knowledge/",
      indexPath: ".\\data\\index.json",
      exclude: ["Content\\Drafts\\"],
    };
    expect(skipReason("content/knowledge/learned/about.md", messy)).toBe("knowledge folder");
    expect(skipReason("data/index.json", messy)).toBe("index file");
    expect(skipReason("content/drafts/wip.md", messy)).toBe("excluded in config");
    expect(skipReason("content\\drafts\\wip.md", messy)).toBe("excluded in config");
  });

  it("keeps content whose name only mentions secrets or credentials", () => {
    for (const path of [
      "content/blog/secret-santa-app.md",
      "src/content/blog/the-secret-life-of-css.mdx",
      "components/sections/credentials-section.tsx",
      "data/credentials.ts",
      "public/credentials.pdf",
      "pages/secret-project.html",
    ]) {
      expect(skipReason(path, options), path).toBeNull();
    }
    for (const path of [
      "credentials.json",
      "serviceAccountKey.json",
      "config/secrets.yaml",
      "client_secret_123.apps.example.json",
      "notes/private-key.txt",
    ]) {
      expect(skipReason(path, options), path).toBe("may hold secrets");
    }
  });

  it("skips minified files whatever follows .min.", () => {
    expect(skipReason("assets/main.min.3f2a1c.js", options)).toBe("minified");
    expect(skipReason("content/admin.md", options)).toBeNull();
  });

  it("skips theme and old package-manager folders, whose text is about someone else", () => {
    expect(skipReason("bower_components/jquery/README.md", options)).toBe(
      "bower_components folder",
    );
    expect(skipReason("themes/ananke/layouts/partials/site-footer.html", options)).toBe(
      "themes folder",
    );
    expect(skipReason("exampleSite/content/about.md", options)).toBe("examplesite folder");
  });

  it("understands exclude entries written the gitignore way", () => {
    const rooted = { ...options, exclude: ["/content/drafts", "notes/**", "private/*"] };
    expect(skipReason("content/drafts/wip.md", rooted)).toBe("excluded in config");
    expect(skipReason("notes/today.md", rooted)).toBe("excluded in config");
    expect(skipReason("private/diary.md", rooted)).toBe("excluded in config");
    expect(skipReason("content/posts/hello.md", rooted)).toBeNull();
  });

  it("never treats the root itself as the knowledge folder", () => {
    expect(skipReason("about.md", { ...options, knowledgeDir: "." })).toBeNull();
    expect(skipReason("about.md", { ...options, exclude: ["", "./"] })).toBeNull();
  });
});

describe("listProjectFiles without git", () => {
  it("lists a Next.js portfolio's content and leaves out everything else", async () => {
    await writeTree(root, nextPortfolio);
    const files = await listProjectFiles(root, options);
    expect(listed(files)).toEqual(nextPortfolioListing);
    expect(files.find((file) => file.path === "data/skills.ts")?.size).toBe(
      Buffer.byteLength(nextPortfolio["data/skills.ts"] ?? ""),
    );
  });

  it("lists an Astro blog: posts, site config, resume, but not astro.config or .astro", async () => {
    await writeTree(root, {
      "astro.config.mjs": "export default { site: 'https://ada.example.dev' };\n",
      "src/config.ts": "export const SITE = { author: 'Ada Quill' };\n",
      "src/env.d.ts": "/// <reference types='astro/client' />\n",
      "src/content/blog/first-post.md": "---\ntitle: First post\n---\nHello.\n",
      "src/content/blog/tides.mdx": "---\ntitle: Tides\n---\nimport X from './x';\n",
      "src/content/config.ts": "export const collections = {};\n",
      "src/pages/index.astro": "---\n---\n<h1>Ada Quill</h1>\n",
      "src/layouts/Base.astro": "<slot />\n",
      "src/styles/global.css": "body {}\n",
      "public/favicon.svg": "<svg />",
      "public/resume.pdf": "%PDF-1.7 fake",
      ".astro/types.d.ts": "declare module 'x';\n",
      "dist/index.html": "<h1>built</h1>",
    });
    expect(listed(await listProjectFiles(root, options))).toEqual([
      "document public/resume.pdf",
      "code src/config.ts",
      "markdown src/content/blog/first-post.md",
      "markdown src/content/blog/tides.mdx",
      "code src/content/config.ts",
      "code src/layouts/Base.astro",
      "code src/pages/index.astro",
    ]);
  });

  it("lists a plain HTML site with its documents and images", async () => {
    await writeTree(root, {
      "index.html": "<h1>Ada Quill</h1>",
      "about.html": "<p>About Ada.</p>",
      "projects/tidewatch.htm": "<p>Tidewatch</p>",
      "css/style.css": "h1 {}",
      "js/main.js": "document.title = 'Ada';",
      "js/jquery.min.js": "!function(){}();",
      "images/me.jpeg": "jpeg",
      "images/icons/github.svg": "<svg />",
      "files/Ada-Quill-CV.docx": "PK fake docx",
      "robots.txt": "Sitemap: https://ada.example.dev/sitemap.xml\n",
      "sitemap.xml": "<urlset />",
    });
    expect(listed(await listProjectFiles(root, options))).toEqual([
      "html about.html",
      "document files/Ada-Quill-CV.docx",
      "image images/me.jpeg",
      "html index.html",
      "code js/main.js",
      "html projects/tidewatch.htm",
      "text robots.txt",
    ]);
  });

  it("lists a Jekyll site's config and data files, not its build output", async () => {
    await writeTree(root, {
      "_config.yml": "title: Ada Quill\nemail: ada@example.dev\n",
      "_data/projects.yml": "- name: Tidewatch\n",
      "_data/talks.csv": "year,title\n2024,Tides\n",
      "_posts/2024-01-05-hello.md": "---\nlayout: post\n---\nHello.\n",
      "_site/index.html": "<h1>built</h1>",
      Gemfile: "source 'https://rubygems.org'\n",
      "Gemfile.lock": "GEM\n",
    });
    expect(listed(await listProjectFiles(root, options))).toEqual([
      "data _config.yml",
      "data _data/projects.yml",
      "data _data/talks.csv",
      "markdown _posts/2024-01-05-hello.md",
    ]);
  });

  it("applies the size limits and skips empty files", async () => {
    await writeTree(root, {
      "data/empty.json": "",
      "data/huge.json": new Uint8Array(MAX_FILE_BYTES + 1),
      "data/big-but-fine.json": new Uint8Array(MAX_FILE_BYTES),
      "public/big-resume.pdf": new Uint8Array(MAX_FILE_BYTES + 1),
      "public/too-big.pdf": new Uint8Array(MAX_DOCUMENT_BYTES + 1),
      "public/huge-photo.png": new Uint8Array(MAX_FILE_BYTES + 1),
    });
    expect(listed(await listProjectFiles(root, options))).toEqual([
      "data data/big-but-fine.json",
      "document public/big-resume.pdf",
    ]);
  });

  it("honours exclude and absolute option paths", async () => {
    await writeTree(root, {
      "content/posts/hello.md": "Hello.",
      "content/drafts/wip.md": "Not yet.",
      "notes/knowledge/about.md": "# About",
      "index/data.json": "{}",
    });
    const files = await listProjectFiles(root, {
      knowledgeDir: join(root, "notes", "knowledge"),
      indexPath: join(root, "index", "data.json"),
      exclude: ["content/drafts/"],
    });
    expect(listed(files)).toEqual(["markdown content/posts/hello.md"]);
  });

  it("honours a gitignore-style /folder exclude when listing", async () => {
    await writeTree(root, {
      "content/posts/hello.md": "Hello.",
      "content/drafts/wip.md": "Not yet.",
    });
    const files = await listProjectFiles(root, { ...options, exclude: ["/content/drafts"] });
    expect(listed(files)).toEqual(["markdown content/posts/hello.md"]);
  });

  it("does not follow links to folders outside the project", async (context) => {
    await writeTree(root, {
      "site/content/hello.md": "Hello.",
      "elsewhere/secret-notes.md": "Private.",
    });
    try {
      await symlink(join(root, "elsewhere"), join(root, "site", "content", "linked"), "junction");
    } catch {
      context.skip(); // links not allowed on this machine
    }
    const files = await listProjectFiles(join(root, "site"), options);
    expect(listed(files)).toEqual(["markdown content/hello.md"]);
  });

  it("throws a clear error when the folder does not exist", async () => {
    await expect(listProjectFiles(join(root, "missing"), options)).rejects.toThrow(
      /Project folder not found/,
    );
  });
});

describe.skipIf(!hasGit)("listProjectFiles in a git repository", () => {
  it("lists tracked and new files, honouring .gitignore, and drops deleted ones", async () => {
    await writeTree(root, {
      ".gitignore": "drafts/\n*.log\n",
      "content/posts/hello.md": "Hello.",
      "content/posts/gone.md": "Deleted later.",
      "drafts/secret-plan.md": "Ignored by git.",
      "debug.txt": "Fine.",
      "server.log": "Ignored by git.",
    });
    git(root, "init", "--quiet");
    git(root, "add", "content");
    await rm(join(root, "content", "posts", "gone.md")); // tracked, deleted from disk
    await writeTree(root, { "content/posts/new.md": "Not added to git yet." });

    expect(listed(await listProjectFiles(root, options))).toEqual([
      "markdown content/posts/hello.md",
      "markdown content/posts/new.md",
      "text debug.txt",
    ]);
  });

  it("gives the same listing as a plain walk of the same site", async () => {
    await writeTree(root, nextPortfolio);
    const walked = await listProjectFiles(root, options);
    git(root, "init", "--quiet");
    git(root, "add", ".");
    expect(await listProjectFiles(root, options)).toEqual(walked);
  });

  it("lists only the site's folder in a monorepo, with paths relative to it", async () => {
    await writeTree(root, {
      "README.md": "# Monorepo",
      "packages/other/notes.md": "Other package.",
      "apps/site/app/page.tsx": "<main>Ada</main>",
      "apps/site/data/projects.ts": "export const projects = [];",
    });
    git(root, "init", "--quiet");
    const files = await listProjectFiles(join(root, "apps", "site"), options);
    expect(listed(files)).toEqual(["code app/page.tsx", "code data/projects.ts"]);
  });

  it("reads names with spaces and accents exactly", async () => {
    await writeTree(root, { "blog/café notes.md": "Notes.", "blog/über uns.md": "About." });
    git(root, "init", "--quiet");
    git(root, "add", ".");
    const paths = (await listProjectFiles(root, options)).map((file) => file.path);
    expect(paths).toEqual(["blog/café notes.md", "blog/über uns.md"]);
  });

  it("does not read through links to folders outside the project", async (context) => {
    await writeTree(root, {
      "site/content/hello.md": "Hello.",
      "elsewhere/private-notes.md": "Private.",
      "elsewhere/hello.md": "Not the project's hello.",
    });
    const site = join(root, "site");
    git(site, "init", "--quiet");
    git(site, "add", ".");
    try {
      // An untracked link inside the project (git for Windows lists files through junctions)...
      await symlink(join(root, "elsewhere"), join(site, "content", "linked"), "junction");
    } catch {
      context.skip(); // links not allowed on this machine
    }
    expect(listed(await listProjectFiles(site, options))).toEqual(["markdown content/hello.md"]);

    // ...and a tracked folder later replaced by a link: git still lists content/hello.md.
    await rm(join(site, "content"), { recursive: true });
    await symlink(join(root, "elsewhere"), join(site, "content"), "junction");
    expect(listed(await listProjectFiles(site, options))).toEqual([]);
  });

  it("walks the folder when git ignores everything in it", async () => {
    await writeTree(root, { ".gitignore": "*\n", "content/hello.md": "Hello." });
    git(root, "init", "--quiet");
    expect(listed(await listProjectFiles(root, options))).toEqual(["markdown content/hello.md"]);
  });
});
