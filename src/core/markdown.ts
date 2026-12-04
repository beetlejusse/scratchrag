// Markdown parser: turns a knowledge file into frontmatter fields plus heading
// sections, each with its full heading path (e.g. ["Projects", "Bodhi"]).
// readKnowledgeDir() loads every .md file in a folder, skipping "_" drafts.
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { DocSection, MarkdownDoc } from "./types";

/** Split simple `key: value` frontmatter off the top of a file. */
export function parseFrontmatter(source: string): { data: Record<string, string>; body: string } {
  const lines = source.split("\n");
  if (lines[0]?.trim() !== "---") return { data: {}, body: source };

  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end === -1) return { data: {}, body: source };

  const data: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (match?.[1] && match[2] !== undefined) data[match[1]] = unquote(match[2].trim());
  }
  return { data, body: lines.slice(end + 1).join("\n") };
}

function unquote(value: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return quoted?.[2] ?? value;
}

/** Remove <!-- comments -->, including multi-line ones. */
export function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
// The optional closing "#"s must follow a space, so "C#" keeps its "#".
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;

/**
 * Split Markdown into sections at headings (# to ######), tracking the heading path.
 * Lines inside code fences are never treated as headings. Headings with no text of
 * their own produce no section, but their titles still appear in their children's paths.
 */
export function splitSections(text: string): DocSection[] {
  const sections: DocSection[] = [];
  const open: { level: number; title: string }[] = [];
  let lines: string[] = [];
  let fence: string | null = null;

  const flush = () => {
    const body = lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (body) sections.push({ headingPath: open.map((h) => h.title), body });
    lines = [];
  };

  for (const line of text.split("\n")) {
    const fenceMarker = FENCE.exec(line)?.[1];

    if (fence) {
      // Inside a code fence: only a matching marker at least as long closes it.
      if (fenceMarker?.[0] === fence[0] && fenceMarker.length >= fence.length) fence = null;
      lines.push(line);
      continue;
    }
    if (fenceMarker) {
      fence = fenceMarker;
      lines.push(line);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading?.[1] && heading[2]) {
      flush();
      const level = heading[1].length;
      while (open.length > 0 && (open.at(-1)?.level ?? 0) >= level) open.pop();
      open.push({ level, title: heading[2] });
      continue;
    }
    lines.push(line);
  }
  flush();
  return sections;
}

/** Parse one knowledge file. `docId` is its path relative to the knowledge folder. */
export function parseMarkdown(source: string, docId: string): MarkdownDoc {
  const normalized = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const { data, body } = parseFrontmatter(normalized);
  const sections = splitSections(stripHtmlComments(body));

  const doc: MarkdownDoc = {
    docId,
    title: data.title ?? sections[0]?.headingPath[0] ?? docId,
    section: data.section ?? docId.split("/")[0] ?? docId,
    sections,
  };
  if (data.url) doc.url = data.url;
  return doc;
}

/** Drafts and templates start with "_" and are never ingested. */
export function isKnowledgeFile(fileName: string): boolean {
  return fileName.endsWith(".md") && !basename(fileName).startsWith("_");
}

/** Read and parse every .md file under `dir` (recursively), sorted by docId. */
export async function readKnowledgeDir(dir: string): Promise<MarkdownDoc[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Knowledge folder not found: ${dir}`);
    }
    throw error;
  }

  const files = entries.filter(isKnowledgeFile).sort();
  return Promise.all(
    files.map(async (file) => {
      const source = await readFile(join(dir, file), "utf8");
      const docId = file.replace(/\\/g, "/").replace(/\.md$/, "");
      return parseMarkdown(source, docId);
    }),
  );
}
