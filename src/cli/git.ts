// Asks git itself whether a path is ignored. Git's answer accounts for every rule that
// applies (a parent folder's .gitignore in a monorepo, nested .gitignore files, global
// excludes), which reading one .gitignore file cannot. Returns null when git is not
// installed or the folder is not in a repository, so callers can fall back to the file.
import { spawnSync } from "node:child_process";

export function isGitIgnored(cwd: string, path: string): boolean | null {
  const result = spawnSync("git", ["check-ignore", "--quiet", path], { cwd, stdio: "ignore" });
  if (result.error) return null; // git is not installed
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  return null; // 128: not a git repository
}
