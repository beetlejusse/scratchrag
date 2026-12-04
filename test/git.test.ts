// Tests for isGitIgnored and the checks that use it, in throwaway git repositories: a
// parent folder's .gitignore counts (the monorepo case doctor used to get wrong), init
// adds no lines git already ignores, and outside a repository the answer is "unknown".
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isGitIgnored } from "../src/cli/git";
import { detectProject, initProject } from "../src/cli/init";

let root = "";
beforeEach(async () => {
  vi.stubEnv("LLM_API_KEY", "");
  root = await mkdtemp(join(tmpdir(), "scratchrag-git-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

/** A repository whose root .gitignore covers env files and data folders everywhere. */
async function monorepo(): Promise<string> {
  spawnSync("git", ["init", "--quiet"], { cwd: root });
  await writeFile(join(root, ".gitignore"), ".env.*\ndata/\n");
  const site = join(root, "examples", "site");
  await mkdir(join(site, "app"), { recursive: true });
  await writeFile(join(site, "package.json"), `{ "dependencies": { "next": "16" } }`);
  await writeFile(join(site, "app", "layout.tsx"), "<body>{children}</body>");
  return site;
}

describe("isGitIgnored", () => {
  it("follows every .gitignore that applies, including a parent folder's", async () => {
    const site = await monorepo();
    expect(isGitIgnored(site, ".env.local")).toBe(true);
    expect(isGitIgnored(site, "data/scratchrag-index.json")).toBe(true);
    expect(isGitIgnored(site, "knowledge/about.md")).toBe(false);
  });

  it("says it does not know outside a git repository", () => {
    expect(isGitIgnored(root, ".env.local")).toBeNull();
  });
});

describe("init in a monorepo", () => {
  it("adds nothing to .gitignore when a parent folder already ignores it all", async () => {
    const site = await monorepo();
    await initProject(detectProject(site), { name: "Ada", email: "ada@example.com", apiKey: "" });
    expect(existsSync(join(site, ".gitignore"))).toBe(false);
  });
});
