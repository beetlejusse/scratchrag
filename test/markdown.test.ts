// Tests for the Markdown parser: frontmatter, heading paths, code fences,
// HTML comments and skipping "_" draft files.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseFrontmatter,
  parseMarkdown,
  readKnowledgeDir,
  splitSections,
} from "../src/core/markdown";

describe("parseFrontmatter", () => {
  it("reads key: value pairs and strips quotes", () => {
    const { data, body } = parseFrontmatter(
      '---\ntitle: "My Projects"\nsection: projects\nurl: /projects\n---\n# Hi',
    );
    expect(data).toEqual({ title: "My Projects", section: "projects", url: "/projects" });
    expect(body).toBe("# Hi");
  });

  it("keeps colons inside values", () => {
    expect(parseFrontmatter("---\nurl: https://example.com/a\n---\n").data.url).toBe(
      "https://example.com/a",
    );
  });

  it("returns the whole file when there is no frontmatter", () => {
    expect(parseFrontmatter("# Title\ntext")).toEqual({ data: {}, body: "# Title\ntext" });
  });

  it("ignores an unclosed frontmatter block", () => {
    expect(parseFrontmatter("---\ntitle: x\n# Title").data).toEqual({});
  });
});

describe("splitSections", () => {
  it("tracks nested heading paths", () => {
    const sections = splitSections(
      "# Projects\nintro\n## Bodhi\nabout bodhi\n### Stack\nts\n## Other\nother text",
    );
    expect(sections.map((s) => s.headingPath)).toEqual([
      ["Projects"],
      ["Projects", "Bodhi"],
      ["Projects", "Bodhi", "Stack"],
      ["Projects", "Other"],
    ]);
    expect(sections[1]?.body).toBe("about bodhi");
  });

  it("skips headings that have no text of their own", () => {
    const sections = splitSections("# Skills\n## Languages\nTypeScript");
    expect(sections).toEqual([{ headingPath: ["Skills", "Languages"], body: "TypeScript" }]);
  });

  it("keeps text before the first heading with an empty path", () => {
    expect(splitSections("preamble\n# Title\nbody")[0]).toEqual({
      headingPath: [],
      body: "preamble",
    });
  });

  it("ignores # lines inside code fences", () => {
    const sections = splitSections("# Setup\n```yaml\n# not a heading\nkey: 1\n```\nafter");
    expect(sections).toHaveLength(1);
    expect(sections[0]?.body).toContain("# not a heading");
    expect(sections[0]?.body).toContain("after");
  });

  it("only closes a fence with a matching marker", () => {
    const sections = splitSections("# A\n````md\n```\n# still code\n````\n# B\ntext");
    expect(sections.map((s) => s.headingPath)).toEqual([["A"], ["B"]]);
  });

  it("strips optional closing hashes but keeps C#", () => {
    const sections = splitSections("## Learning C#\nx\n## Tools ##\ny");
    expect(sections.map((s) => s.headingPath)).toEqual([["Learning C#"], ["Tools"]]);
  });

  it("does not treat #hashtags as headings", () => {
    expect(splitSections("# A\n#hashtag text")[0]?.body).toBe("#hashtag text");
  });
});

describe("parseMarkdown", () => {
  it("combines frontmatter, comment stripping and sections", () => {
    const doc = parseMarkdown(
      "---\ntitle: About\nsection: about\n---\n<!-- draft\nnote -->\n# About\nHello.\r\n",
      "about",
    );
    expect(doc).toEqual({
      docId: "about",
      title: "About",
      section: "about",
      sections: [{ headingPath: ["About"], body: "Hello." }],
    });
  });

  it("falls back to the first heading and the docId's folder", () => {
    const doc = parseMarkdown("# My Post\ntext", "blog/my-post");
    expect(doc.title).toBe("My Post");
    expect(doc.section).toBe("blog");
    expect(doc.url).toBeUndefined();
  });
});

describe("readKnowledgeDir", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("reads .md files recursively, sorted, skipping _ files and other extensions", async () => {
    dir = await mkdtemp(join(tmpdir(), "scratchrag-"));
    await mkdir(join(dir, "blog"));
    await writeFile(join(dir, "skills.md"), "# Skills\nTypeScript");
    await writeFile(join(dir, "about.md"), "# About\nHi");
    await writeFile(join(dir, "_template.md"), "# Template\ndraft");
    await writeFile(join(dir, "eval.json"), "[]");
    await writeFile(join(dir, "blog", "first.md"), "# First\npost");

    const docs = await readKnowledgeDir(dir);
    expect(docs.map((d) => d.docId)).toEqual(["about", "blog/first", "skills"]);
  });

  it("gives a clear error when the folder is missing", async () => {
    await expect(readKnowledgeDir(join(tmpdir(), "no-such-scratchrag-dir"))).rejects.toThrow(
      /Knowledge folder not found/,
    );
  });
});
