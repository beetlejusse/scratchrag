// Tests for the grounding check: on material from four kinds of portfolio sites, exactly
// the planted inventions are removed and every true or fairly reworded sentence stays.
// Then the matching rules one by one (what counts as the same fact, what is invented),
// the file structure (sections, lists, tables, the title), splitSentences' edge cases, and
// speed on hostile input (long unbroken runs, broken Markdown).
import { describe, expect, it } from "vitest";
import { buildGroundTruth, checkFile, splitSentences } from "../src/learn/grounding";
import type { MaterialDoc } from "../src/learn/types";
import { learned, sites } from "./fixtures/learn/grounding/sites";

function material(text: string, url?: string): MaterialDoc[] {
  const doc: MaterialDoc = { id: "file:about.md", kind: "file", title: "about.md", text };
  return [url ? { ...doc, url } : doc];
}

/** Why `sentence` would be removed given `text` as the only material, or null if it stays. */
function verdict(text: string, sentence: string, extra: string[] = []): string | null {
  const truth = buildGroundTruth(material(text), extra);
  const { removed } = checkFile(learned("about", "About", sentence), truth);
  return removed[0]?.reason ?? null;
}

/** Each sentence of a learned file's body, with the `##` heading above it. */
function claimsOf(markdown: string): { heading: string; text: string }[] {
  const claims: { heading: string; text: string }[] = [];
  let heading = "";
  const body = markdown.split("\n---\n")[1] ?? "";
  for (const line of body.split("\n")) {
    if (line.startsWith("## ")) heading = line;
    if (line.trim() === "" || line.startsWith("#")) continue;
    for (const text of splitSentences(line.replace(/^- /, ""))) claims.push({ heading, text });
  }
  return claims;
}

describe("checkFile on realistic sites", () => {
  for (const site of sites) {
    describe(site.name, () => {
      const truth = buildGroundTruth(site.material, site.extra);
      const removed = site.files.flatMap((file) => checkFile(file, truth).removed);

      it("removes exactly the planted inventions, with a reason naming the missing fact", () => {
        const key = (r: { file: string; text: string }) => `${r.file}: ${r.text}`;
        expect(removed.map(key).sort()).toEqual(site.planted.map(key).sort());
        for (const planted of site.planted) {
          const removal = removed.find((r) => key(r) === key(planted));
          expect(removal?.reason).toContain(planted.reason);
        }
      });

      it("keeps every true or fairly reworded sentence", () => {
        for (const file of site.files) {
          const output = checkFile(file, truth).file?.markdown ?? "";
          const gone = new Set(site.planted.filter((p) => p.file === file.name).map((p) => p.text));
          for (const claim of claimsOf(file.markdown)) {
            if (gone.has(claim.text) || gone.has(claim.heading)) continue;
            expect(output, `${file.name}: ${claim.text}`).toContain(claim.text);
          }
        }
      });

      it("is deterministic", () => {
        const fresh = buildGroundTruth(site.material, site.extra);
        const again = site.files.map((file) => checkFile(file, fresh));
        expect(again).toEqual(site.files.map((file) => checkFile(file, truth)));
      });
    });
  }

  it("leaves the planted heading's whole section out, and rewrites partial paragraphs", () => {
    const [nextjs] = sites;
    const truth = buildGroundTruth(nextjs?.material ?? [], nextjs?.extra);
    const projects = nextjs?.files.find((file) => file.name === "projects");
    if (!projects) throw new Error("fixture missing");
    expect(checkFile(projects, truth).file?.markdown).toBe(`---
title: Projects
section: projects
---

# Projects

## Tidewatch

Tidewatch is a tide-chart app for sailors that uses live NOAA data for more than 3,000 stations. Edge caching on Vercel cut its chart load time by 45%.

- Technologies: Next.js, TypeScript, Mapbox, Supabase
- Source: [GitHub](https://github.com/adaquill/tidewatch)
- Live: https://tidewatch.app/

## Inkwell — Distraction-Free Writing App

Inkwell is an offline-first editor that syncs drafts across devices, built with React Native, Expo and SQLite. It shipped to 1,200 beta testers in 2024.
`);
  });
});

describe("what counts as the same fact", () => {
  it("accepts third-person rewording, a change of tense, plurals and word forms", () => {
    const text = "I build tools for sailors. I wrote a parser for my compiler.";
    expect(verdict(text, "She builds tools for sailors.")).toBeNull();
    expect(verdict(text, "She built tools for sailors.")).toBeNull();
    expect(verdict(text, "They write parsers for compilers.")).toBeNull();
    expect(
      verdict("I enjoy contributing to open source", "She enjoys open-source contributions."),
    ).toBeNull();
  });

  it("ignores case, punctuation and hyphenation", () => {
    expect(verdict("TYPESCRIPT and graphql", "Ada uses TypeScript and GraphQL.")).toBeNull();
    for (const material of [
      "full stack developer",
      "full-stack developer",
      "fullstack developer",
    ]) {
      for (const written of ["Full-Stack", "full stack", "fullstack", "Fullstack"]) {
        expect(
          verdict(material, `Ada is a ${written} developer.`),
          `${material} / ${written}`,
        ).toBeNull();
      }
    }
  });

  it("treats Next.js, NextJS and nextjs (and other spellings of a tool) as the same", () => {
    for (const material of ["Next.js", "NextJS", "nextjs", "Next JS"]) {
      expect(verdict(`Built with ${material}`, "She builds with Next.js."), material).toBeNull();
      expect(verdict(`Built with ${material}`, "She builds with NextJS."), material).toBeNull();
    }
    expect(
      verdict("ReactJS, Postgres and Node.js", "She uses React, PostgreSQL and Node."),
    ).toBeNull();
    expect(verdict("Styled with Tailwind CSS", "Styled with TailwindCSS.")).toBeNull();
  });

  it("matches months and numbers however they are written", () => {
    expect(verdict("July 2025 - September 2025", "From Jul 2025 to Sept 2025.")).toBeNull();
    expect(verdict("1200 beta testers", "It reached 1,200 beta testers.")).toBeNull();
    expect(verdict("6+ pages", "It has 6 pages.")).toBeNull();
    expect(verdict("dates: 2023-05-01", "Dates: 2023-5-1.")).toBeNull();
    expect(verdict("Accessibility (WCAG 2.2)", "Accessibility: WCAG 2.2.")).toBeNull();
  });

  it("matches links however they are written, and shorter forms of known links", () => {
    const text = "Site: https://www.Example.dev/blog/ Code: https://github.com/ada/tachi";
    expect(verdict(text, "Read https://example.dev/blog.")).toBeNull();
    expect(verdict(text, "Read [the blog](http://www.example.dev/blog/).")).toBeNull();
    expect(verdict(text, "Her code is on https://github.com/ada.")).toBeNull();
    expect(verdict('liveUrl: "tidewatch.app"', "Live at https://tidewatch.app/.")).toBeNull();
    // A link known as the material's own url counts too.
    const truth = buildGroundTruth(material("About me", "https://ada.dev/about"));
    const file = learned("about", "About", "More at https://ada.dev/about.");
    expect(checkFile(file, truth).removed).toEqual([]);
  });

  it("matches emails in any case, including mailto links", () => {
    const text = "Write to Ada@Example.dev";
    expect(verdict(text, "Email [ada@example.dev](mailto:ada@example.dev).")).toBeNull();
    expect(verdict(text, "Email <mailto:ADA@example.dev>.")).toBeNull();
  });

  it("accepts the owner's name, pronouns and section words from `extra`", () => {
    const extra = ["Ada Quill", "ada@quill.dev", "Projects"];
    expect(
      verdict("I build tools for sailors.", "Ada Quill builds tools for sailors.", extra),
    ).toBeNull();
    expect(verdict("I build tools for sailors.", "Ada Quill builds tools for sailors.")).toContain(
      "Quill",
    );
    expect(verdict("Tidewatch", "- Technologies: Tidewatch, Live demo, Source", extra)).toBeNull();
    expect(verdict("tools for sailors", "Contact Ada at ada@quill.dev.", extra)).toBeNull();
  });

  it("forgives a fixed typo in a long word, but not a different short name", () => {
    expect(verdict("Android devlopment", "She does Android development.")).toBeNull();
    expect(
      verdict("Bhagwan Parshupam Institute", "She studies at Bhagwan Parshuram Institute."),
    ).toBeNull();
    expect(verdict("I interned at Beta", "She interned at Meta.")).toBe("missing: Meta");
  });

  it("knows words that only appear inside links, such as LinkedIn", () => {
    const text = "https://www.linkedin.com/in/ada-quill";
    expect(verdict(text, "Ada is on LinkedIn: https://linkedin.com/in/ada-quill.")).toBeNull();
  });

  it("treats number words and digits as the same number", () => {
    expect(verdict("a team of four designers", "She led a team of 4 designers.")).toBeNull();
    expect(verdict("a team of 4 designers", "She led a team of four designers.")).toBeNull();
    expect(verdict("I shipped 12 projects.", "She shipped a dozen projects.")).toBeNull();
  });

  it("accepts the usual words around a known email or link in a contact file", () => {
    const text = "Email: ada@quill.dev GitHub: https://github.com/adaquill";
    expect(verdict(text, "Ada can be reached at ada@quill.dev.")).toBeNull();
    expect(verdict(text, "You can find Ada on GitHub at https://github.com/adaquill.")).toBeNull();
    expect(verdict(text, "Get in touch with Ada at ada@quill.dev.")).toBeNull();
    expect(verdict(text, "Ada can be reached at ada@harbor.dev.")).toBe("missing: ada@harbor.dev");
  });

  it("knows a handle that only appears as a site's subdomain, and links in italics", () => {
    const text = "Blog: https://adaquill.medium.com. Site: https://ada.dev";
    expect(verdict(text, "Ada writes on Medium as @adaquill.")).toBeNull();
    expect(verdict(text, "Her site is _https://ada.dev_.")).toBeNull();
  });

  it("knows numbers that only appear in links, such as a pull request number", () => {
    const text = "ziglang/zig — fix padding (https://github.com/ziglang/zig/pull/15022, 2023)";
    expect(verdict(text, "Kenji fixed padding in ziglang/zig (PR #15022) in 2023.")).toBeNull();
  });

  it("knows a site the material names without https://, and handles from its links", () => {
    expect(verdict("Visit ada.dev for more", "Visit https://ada.dev.")).toBeNull();
    const text = "GitHub: https://github.com/adaquill. I post about Zig.";
    expect(verdict(text, "She posts as @adaquill.")).toBeNull();
    expect(verdict(text, "Source: github.com/adaquill")).toBeNull();
  });

  it("does not need the material to say a heading's generic words", () => {
    const text = "Ada lives in Lisbon and enjoys sailing. Contact: ada@quill.dev";
    const file = learned(
      "about",
      "About",
      `## Background

Ada lives in Lisbon.

## Personal Interests

Ada enjoys sailing.

## Get in Touch

Contact: ada@quill.dev`,
    );
    expect(checkFile(file, buildGroundTruth(material(text)))).toEqual({ file, removed: [] });
  });
});

describe("what counts as invented", () => {
  const text =
    "In 2021 Ada joined Harbor Labs as a frontend developer, building dashboards with React and TypeScript. " +
    "She cut load time by 40% across 6+ pages. Site: https://ada.dev. Email: ada@ada.dev. " +
    "Projects: Web3 wallet, YOLOv8 detector.";

  it("names the missing year, number or percentage", () => {
    expect(verdict(text, "In 2019 Ada joined Harbor Labs as a frontend developer.")).toBe(
      "missing: 2019",
    );
    expect(verdict(text, "She cut load time by 45% across 6 pages.")).toBe("missing: 45");
    expect(verdict(text, "She cut load time by 40% across 12 pages.")).toBe("missing: 12");
    expect(verdict(text, "She has a 4.9 rating.")).toContain("missing: 4.9");
  });

  it("does not let digits inside names vouch for numbers", () => {
    expect(verdict(text, "Ada has 3 years of React experience.")).toContain("missing: 3");
    expect(verdict(text, "She trained 8 models.")).toContain("missing: 8");
  });

  it("names invented employers, tools and acronyms", () => {
    expect(verdict(text, "Ada joined Google as a frontend developer.")).toBe("missing: Google");
    expect(verdict(text, "She builds dashboards with React and GraphQL.")).toBe("missing: GraphQL");
    expect(verdict(text, "She deploys the dashboards to AWS.")).toContain("missing: AWS");
    expect(verdict(text, "She built a YOLOv5 detector.")).toBe("missing: YOLOv5");
    expect(verdict(text, "She builds dashboards with Vue.js.")).toBe("missing: Vue.js");
  });

  it("names invented links and emails", () => {
    expect(verdict(text, "Her blog is https://ada.dev/blog.")).toBe(
      "missing: https://ada.dev/blog",
    );
    expect(verdict(text, "See [her talk](https://youtube.com/watch?v=x1).")).toBe(
      "missing: https://youtube.com/watch?v=x1",
    );
    expect(verdict(text, "Email ada@harborlabs.com.")).toBe("missing: ada@harborlabs.com");
  });

  it("names invented number words and versions", () => {
    expect(verdict(text, "Ada has five years of React experience.")).toBe("missing: five");
    const release = "Released v1.2.3 of the CLI.";
    expect(verdict(release, "Released v1.2.4 of the CLI.")).toBe("missing: v1.2.4");
    expect(verdict(release, "Released version 1.2.4 of the CLI.")).toBe("missing: 1.2.4");
  });

  it("names invented handles, even when their parts are known words", () => {
    const links = "GitHub: https://github.com/adaquill. I post about Zig and Rust tooling.";
    expect(verdict(links, "She posts about Zig and Rust tooling as @adaquill_dev.")).toBe(
      "missing: @adaquill_dev",
    );
  });

  it("does not let a short word stand for a longer name, such as io for iOS", () => {
    const site = "My site: https://ada.github.io. I design apps.";
    expect(verdict(site, "She designed an iOS app.")).toBe("missing: iOS");
  });

  it("names invented paths on a known site, with or without https://", () => {
    const nav = "Visit ada.dev Blog Projects";
    expect(verdict(nav, "Her blog is at https://ada.dev/blog.")).toBe(
      "missing: https://ada.dev/blog",
    );
    const repo = "Source: https://github.com/adaquill/tidewatch";
    expect(verdict(repo, "Source: github.com/adaquill/seaglass")).toBe(
      "missing: github.com/adaquill/seaglass",
    );
    expect(verdict(repo, "Source: github.com/adaquill/tidewatch")).toBeNull();
    // Not a link: a dotted name followed by a slash.
    expect(verdict("Next.js and React", "She uses Next.js/React.")).toBeNull();
  });

  it("removes sentences whose words are mostly not in the material", () => {
    const reason = verdict(
      text,
      "Ada mentors junior engineers and speaks at meetups about leadership.",
    );
    expect(reason).toMatch(/^only \d+% of words found; not found: mentors/);
  });

  it("needs every word of a short sentence", () => {
    expect(verdict(text, "She graduated with honors.")).toBe("missing: graduated, honors");
    expect(verdict(text, "She builds dashboards.")).toBeNull();
  });

  it("keeps a sentence when 60% of its words are found", () => {
    // builds, dashboards, React and TypeScript found; accessible and fast not: 4 of 6.
    expect(
      verdict(text, "She builds accessible, fast dashboards with React and TypeScript."),
    ).toBeNull();
    // builds, dashboards and React found; accessible, fast and beautiful not: 3 of 6.
    expect(verdict(text, "She builds accessible, fast, beautiful dashboards with React.")).toBe(
      "only 50% of words found; not found: accessible, fast, beautiful",
    );
  });
});

describe("checkFile structure", () => {
  const truth = buildGroundTruth(
    material(
      "Tidewatch is a tide-chart app for sailors built with Next.js. Inkwell is a writing app. " +
        "Highlights: offline drafts. Ada lives in Lisbon. Contact: ada@quill.dev",
    ),
    ["Ada Quill", "Projects"],
  );

  it("returns a fully supported, well-formatted file unchanged", () => {
    const file = learned(
      "projects",
      "Projects",
      `Ada builds apps for sailors and writers.

## Tidewatch

Tidewatch is a tide-chart app for sailors.
It is built with Next.js.

- Tide charts for sailors
- Built with Next.js

## Inkwell

Inkwell is a writing app with offline drafts.`,
    );
    expect(checkFile(file, truth)).toEqual({ file, removed: [] });
  });

  it("keeps frontmatter and the title, and drops sections left empty", () => {
    const file = learned(
      "projects",
      "Projects",
      `## Tidewatch

Tidewatch has 50,000 users.

## Inkwell

Inkwell is a writing app.`,
    );
    const result = checkFile(file, truth);
    expect(result.file?.markdown).toBe(
      "---\ntitle: Projects\nsection: projects\n---\n\n# Projects\n\n## Inkwell\n\nInkwell is a writing app.\n",
    );
    expect(result.removed).toEqual([
      { file: "projects", text: "Tidewatch has 50,000 users.", reason: "missing: 50,000" },
    ]);
  });

  it("returns file: null when nothing but the title is left", () => {
    const file = learned("projects", "Projects", "## Seaglass\n\nSeaglass is a photo app.");
    expect(checkFile(file, truth)).toEqual({
      file: null,
      removed: [
        {
          file: "projects",
          text: "## Seaglass",
          reason: "missing: Seaglass (whole section removed)",
        },
      ],
    });
    expect(checkFile(learned("projects", "Projects", ""), truth).file).toBeNull();
  });

  it("drops an invented section with its subsections, but an invented subsection alone", () => {
    const file = learned(
      "projects",
      "Projects",
      `## Seaglass

Seaglass is a photo app.

### Highlights

- Built with Next.js

## Tidewatch

Tidewatch is a tide-chart app.

### Awards

- Best sailing app of 2022

### Highlights

- Built with Next.js`,
    );
    const result = checkFile(file, truth);
    expect(result.file?.markdown).toContain(
      "## Tidewatch\n\nTidewatch is a tide-chart app.\n\n### Highlights",
    );
    expect(result.file?.markdown).not.toContain("Seaglass");
    expect(result.file?.markdown).not.toContain("Awards");
    expect(result.removed.map((r) => r.text)).toEqual(["## Seaglass", "### Awards"]);
  });

  it("removes only the unsupported sentence of a list item or paragraph", () => {
    const file = learned(
      "projects",
      "Projects",
      `## Tidewatch

Tidewatch is a tide-chart app for sailors. It won an award in 2022.
It is built with Next.js.

- Built with Next.js. Hosted on Fly.io.
  1. For sailors. Rated 4.8 stars.`,
    );
    const result = checkFile(file, truth);
    expect(result.file?.markdown).toContain(
      "Tidewatch is a tide-chart app for sailors. It is built with Next.js.\n\n- Built with Next.js.\n  1. For sailors.\n",
    );
    expect(result.removed.map((r) => r.text)).toEqual([
      "It won an award in 2022.",
      "Hosted on Fly.io.",
      "Rated 4.8 stars.",
    ]);
  });

  it("checks lazy continuation lines as part of their list item", () => {
    const file = learned(
      "projects",
      "Projects",
      "- Tidewatch is for sailors.\nIt has 50,000 users.",
    );
    const result = checkFile(file, truth);
    expect(result.file?.markdown).toContain("# Projects\n\n- Tidewatch is for sailors.\n");
    expect(result.removed.map((r) => r.text)).toEqual(["It has 50,000 users."]);
  });

  it("only checks the names in a question heading", () => {
    const file = learned(
      "faq",
      "FAQ",
      `## Where does Ada live?

Ada lives in Lisbon.

## Does Ada work at Google?

No.`,
    );
    const result = checkFile(file, truth);
    expect(result.file?.markdown).toContain("## Where does Ada live?\n\nAda lives in Lisbon.");
    expect(result.removed).toEqual([
      {
        file: "faq",
        text: "## Does Ada work at Google?",
        reason: "missing: Google (whole section removed)",
      },
    ]);
  });

  it("removes a bare yes or no, which answers a question with no fact to check", () => {
    const facts = buildGroundTruth(material("Ada is available for freelance projects in Lisbon."));
    const file = learned(
      "faq",
      "FAQ",
      `## Is Ada available for freelance work?

Yes. Ada is available for freelance projects.

## Has Ada ever lived in Lisbon?

No.`,
    );
    const result = checkFile(file, facts);
    expect(result.removed.map((r) => `${r.text} (${r.reason})`)).toEqual([
      "Yes. (missing: Yes)",
      "No. (answers the question with no fact to check)",
    ]);
    expect(result.file?.markdown).toContain(
      "## Is Ada available for freelance work?\n\nAda is available for freelance projects.\n",
    );
    expect(result.file?.markdown).not.toContain("Lisbon");
  });

  it("checks answers as strictly as other sentences: heading labels are for headings", () => {
    const faq = "## What does Ada build?\n\nMobile apps.";
    expect(verdict("Ada builds apps.", faq)).toBe("missing: Mobile");
  });

  it("needs every word of a heading, since it names the item", () => {
    const file = learned(
      "projects",
      "Projects",
      "## Tidewatch Pro\n\nTidewatch is a tide-chart app.",
    );
    expect(checkFile(file, truth).removed[0]?.reason).toBe("missing: Pro (whole section removed)");
    // Section words in a heading are fine.
    const framed = learned(
      "projects",
      "Projects",
      "## Highlights and links\n\nInkwell is a writing app.",
    );
    expect(checkFile(framed, truth).removed).toEqual([]);
  });

  it("checks table rows and code blocks as whole units", () => {
    const file = learned(
      "projects",
      "Projects",
      `| Project | Stack |
| --- | --- |
| Tidewatch | Next.js |
| Seaglass | Svelte |

\`\`\`
Tidewatch: tide charts for sailors
\`\`\`

\`\`\`
Seaglass: built with Svelte
\`\`\``,
    );
    const result = checkFile(file, truth);
    expect(result.file?.markdown).toContain(
      "| Project | Stack |\n| --- | --- |\n| Tidewatch | Next.js |\n\n```\nTidewatch: tide charts for sailors\n```\n",
    );
    expect(result.removed.map((r) => r.text)).toEqual([
      "| Seaglass | Svelte |",
      "Seaglass: built with Svelte",
    ]);
  });

  it("keeps a table's header with the rows that stay, and drops it with the last one", () => {
    const file = learned(
      "projects",
      "Projects",
      `## Tidewatch

Tidewatch is a tide-chart app.

| App | Platform |
| --- | --- |
| Tidewatch | Next.js |

## Inkwell

Inkwell is a writing app.

| App | Stack |
|---|---|
| Seaglass | Svelte |`,
    );
    const result = checkFile(file, truth);
    expect(result.removed.map((r) => r.text)).toEqual(["| Seaglass | Svelte |"]);
    expect(result.file?.markdown).toContain(
      "| App | Platform |\n| --- | --- |\n| Tidewatch | Next.js |\n\n## Inkwell\n\nInkwell is a writing app.\n",
    );
    expect(result.file?.markdown).not.toContain("| App | Stack |");
    expect(result.file?.markdown).not.toContain("|---|---|");
  });

  it("handles Windows line endings and a file without frontmatter", () => {
    const file = {
      name: "projects",
      title: "Projects",
      markdown: "# Projects\r\n\r\nInkwell is a writing app.\r\nIt has 9 stars.\r\n",
    };
    expect(checkFile(file, truth)).toEqual({
      file: { ...file, markdown: "# Projects\n\nInkwell is a writing app.\n" },
      removed: [{ file: "projects", text: "It has 9 stars.", reason: "missing: 9" }],
    });
  });

  it("works without `extra`, and does not change its inputs", () => {
    const docs = material("Inkwell is a writing app.");
    const file = learned("projects", "Projects", "Inkwell is a writing app. It has 9 stars.");
    const copy = structuredClone(file);
    const result = checkFile(file, buildGroundTruth(docs));
    expect(result.removed).toHaveLength(1);
    expect(file).toEqual(copy);
  });
});

describe("splitSentences", () => {
  it("splits on . ! and ? before a capital letter or digit", () => {
    expect(
      splitSentences("Ada builds apps. She lives in Lisbon! Is she free? 2024 was busy."),
    ).toEqual(["Ada builds apps.", "She lives in Lisbon!", "Is she free?", "2024 was busy."]);
  });

  it("does not split dotted names, versions, decimals, URLs or emails", () => {
    const text =
      "Built with Next.js and Node.js v1.2 on Fly.io. It scored 4.5 points. Visit https://ada.dev/a.b?x=1. Mail ada@quill.dev now.";
    expect(splitSentences(text)).toEqual([
      "Built with Next.js and Node.js v1.2 on Fly.io.",
      "It scored 4.5 points.",
      "Visit https://ada.dev/a.b?x=1.",
      "Mail ada@quill.dev now.",
    ]);
  });

  it("does not split after abbreviations or initials", () => {
    expect(
      splitSentences(
        "She uses tools, e.g. React and Vue. She met Dr. Lee and J. R. R. Tolkien fans. No. 1 again.",
      ),
    ).toEqual([
      "She uses tools, e.g. React and Vue.",
      "She met Dr. Lee and J. R. R. Tolkien fans.",
      "No. 1 again.",
    ]);
    expect(splitSentences("She studied at St. Xavier's College.")).toEqual([
      "She studied at St. Xavier's College.",
    ]);
  });

  it("does not split after degrees such as M.Sc. or B.Tech.", () => {
    expect(
      splitSentences("She holds an M.Sc. Computer Science degree. Then a B.Tech. Next.js. Done."),
    ).toEqual(["She holds an M.Sc. Computer Science degree.", "Then a B.Tech. Next.js.", "Done."]);
    const text = "M.Sc. Computer Science, Harbor University";
    expect(
      verdict(text, "She holds an M.Sc. Computer Science degree from Harbor University."),
    ).toBeNull();
  });

  it("does not split before a lowercase word", () => {
    expect(splitSentences("It ships as a CLI. it is fast.")).toEqual([
      "It ships as a CLI. it is fast.",
    ]);
  });

  it("keeps closing quotes, brackets and emphasis with their sentence", () => {
    expect(
      splitSentences('She said "ship it." Then she did. (It worked.) **Done.** Next.'),
    ).toEqual(['She said "ship it."', "Then she did.", "(It worked.)", "**Done.**", "Next."]);
  });

  it("joins line breaks inside a paragraph and splits at blank lines", () => {
    expect(
      splitSentences("Ada builds\napps for sailors.\n\nShe lives in Lisbon\n\n  \nand Porto"),
    ).toEqual(["Ada builds apps for sailors.", "She lives in Lisbon", "and Porto"]);
  });

  it("returns nothing for empty text", () => {
    expect(splitSentences("")).toEqual([]);
    expect(splitSentences("  \n\n ")).toEqual([]);
  });
});

describe("speed on hostile input", () => {
  // Each of these took seconds to minutes when a pattern backtracked over the whole run.
  it("reads long unbroken runs in the material in linear time", () => {
    const runs = [
      "a".repeat(100_000),
      "b.".repeat(50_000),
      `${"9".repeat(100_000)}x`,
      `https://ada.dev/${".".repeat(50_000)}a`,
    ];
    const started = performance.now();
    buildGroundTruth(material(runs.join(" ")));
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("checks broken Markdown and very long paragraphs in linear time", () => {
    const truth = buildGroundTruth(material("Ada builds apps."));
    const body = [
      "[".repeat(30_000),
      "<".repeat(30_000),
      `[a](${"b".repeat(30_000)}`,
      "[a](b".repeat(10_000),
      "![a".repeat(10_000),
      "Ada builds apps. ".repeat(5_000),
      `https://ada.dev/${".".repeat(30_000)}a`,
    ].join("\n\n");
    const started = performance.now();
    checkFile(learned("about", "About", body), truth);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
