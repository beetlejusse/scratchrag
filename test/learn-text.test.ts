// Tests for the text extractors learn uses: code files from different kinds of portfolio
// sites (Next.js data and components, a UI kit, Vue, Svelte, Astro, styled-components)
// lose their noise but keep their writing and structure; the prose score tells content
// from UI kits; Markdown, MDX, HTML pages and data files become clean plain text.
import { describe, expect, it } from "vitest";
import {
  dataFileText,
  decodeEntities,
  extractCodeText,
  htmlToText,
  markdownToText,
  proseScore,
} from "../src/learn/text";

const lines = (text: string) => text.split("\n");

describe("decodeEntities", () => {
  it("decodes common named entities, numeric and hex ones", () => {
    expect(
      decodeEntities("Tom &amp; Jerry &lt;3 &quot;hi&quot; &#39;x&#39; &#x2014; &mdash;"),
    ).toBe("Tom & Jerry <3 \"hi\" 'x' — —");
    expect(decodeEntities("&copy; 2024&nbsp;Ada &hellip; &rarr; &trade;")).toBe("© 2024 Ada … → ™");
  });

  it("decodes accented letters", () => {
    expect(decodeEntities("Jos&eacute; M&uuml;ller, Espa&ntilde;a, &Aring;se, &szlig;")).toBe(
      "José Müller, España, Åse, ß",
    );
  });

  it("leaves unknown and invalid entities alone", () => {
    expect(decodeEntities("&bogus; &Xacute; &#0; &#xD800; & alone")).toBe(
      "&bogus; &Xacute; &#0; &#xD800; & alone",
    );
    expect(decodeEntities("&constructor; &toString;")).toBe("&constructor; &toString;");
  });

  it("decodes once, so double-encoded text keeps one level", () => {
    expect(decodeEntities("&amp;lt;div&amp;gt;")).toBe("&lt;div&gt;");
  });
});

describe("proseScore", () => {
  it("counts lines of four or more words as one unit each", () => {
    const text =
      "I build tools for marine scientists.\nShort\nAnother sentence about sailing boats.";
    expect(proseScore(text)).toBe(2);
  });

  it("counts four short labels as one unit", () => {
    expect(proseScore("Kotlin\nSwift\nGraphQL\nTailwind CSS")).toBe(1);
    expect(proseScore("Kotlin\nSwift\nGraphQL")).toBe(0);
  });

  it("counts links, emails and handles as labels", () => {
    expect(proseScore("x.com/ada\nada@example.dev\n@ada_dev\nhttps://github.com/ada")).toBe(1);
  });

  it("does not count code values: lowercase words, constants, camelCase, single letters", () => {
    expect(proseScore("default\nbutton\nsm\nADD_TOAST\nuseSidebar\nW\nM\n42")).toBe(0);
    expect(proseScore("")).toBe(0);
  });
});

describe("extractCodeText: a Next.js data file", () => {
  const source = `// Projects shown on the home page. Don't forget to update the README!
import type { Project } from "@/types";
import { siGithub } from "simple-icons";

export interface Project {
  id: string;
  title: string;
  points: string[];
  githubUrl?: string;
}

/* Avatar used in the cards */
const avatar = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export const projects: Project[] = [
  {
    id: "tidewatch",
    title: "Tidewatch",
    technologies: "Next.js, TypeScript, Mapbox",
    points: [
      "Built a tide-chart app for sailors that shows the next high tide for 3,000 harbours.",
      "Cut the time to load a chart from 4 seconds to 800 ms with edge caching.", // measured in 2024
    ],
    githubUrl: "https://github.com/mira-okafor/tidewatch", // the repo
    diagram: \`
  +---------+     +---------+
  | Browser |---->|  Edge   |
  +---------+     +---------+
\`,
  },
  {
    id: "inkwell",
    title: "Inkwell",
    points: ["A distraction-free writing app with offline sync."],
    liveUrl: process.env.NEXT_PUBLIC_INKWELL_URL || "https://inkwell.example.dev",
  },
];
`;
  const { text, proseScore: score } = extractCodeText(source);

  it("keeps keys, string values and the structure, one item per line", () => {
    expect(lines(text)).toEqual(
      expect.arrayContaining([
        "export const projects: Project[] = [",
        'id: "tidewatch",',
        'title: "Tidewatch",',
        'technologies: "Next.js, TypeScript, Mapbox",',
        '"Built a tide-chart app for sailors that shows the next high tide for 3,000 harbours.",',
        '"Cut the time to load a chart from 4 seconds to 800 ms with edge caching.",',
        'githubUrl: "https://github.com/mira-okafor/tidewatch",',
        'title: "Inkwell",',
        'liveUrl: process.env.NEXT_PUBLIC_INKWELL_URL || "https://inkwell.example.dev",',
      ]),
    );
  });

  it("drops imports, comments, data URIs and ASCII art", () => {
    for (const noise of [
      "import",
      "Don't forget",
      "Avatar",
      "measured",
      "the repo",
      "iVBOR",
      "Browser",
    ]) {
      expect(text).not.toContain(noise);
    }
    expect(lines(text)).toContain('const avatar = "";');
    expect(lines(text)).toContain("diagram: ``,");
  });

  it("collapses whitespace and leaves no blank lines", () => {
    expect(text).not.toMatch(/\n\s*\n/);
    expect(text).not.toMatch(/ {2}/);
    expect(text).toBe(text.trim());
  });

  it("scores the sentences, labels and links as prose", () => {
    // 3 sentences, plus 6 labels: "Tidewatch", the technologies, "Inkwell" and 3 URLs.
    expect(score).toBe(4);
  });

  it("is deterministic", () => {
    expect(extractCodeText(source)).toEqual(extractCodeText(source));
  });
});

describe("extractCodeText: a React section component", () => {
  const source = `"use client";

import Image from "next/image";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

// Hero and bio. TODO: add the talk at JSConf
export default function About({ compact }: { compact?: boolean }) {
  const years = new Date().getFullYear() - 2016;
  return (
    <section id="about" className={cn("py-24", compact && "py-12")}>
      <motion.h2 initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="text-3xl font-bold">
        About me
      </motion.h2>
      {/* Portrait */}
      <Image src="/me.jpg" alt="Priya Raman speaking at a meetup" width={320} height={320} className="rounded-full" />
      <p className="mt-4 text-lg leading-relaxed text-muted-foreground" style={{ maxWidth: "60ch" }}>
        I&apos;m a backend engineer in Pune with {years}+ years of experience building{" "}
        <strong>payment systems</strong> &amp; data pipelines.
      </p>
      <a href="https://linkedin.com/in/priya-raman-example" target="_blank" rel="noopener noreferrer" className="underline">
        <svg viewBox="0 0 24 24" className="h-4 w-4"><path d="M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5z" /></svg>
        Connect on LinkedIn
      </a>
      <ul>
        {skills.map((skill) => (
          <li key={skill} className="px-2">{skill}</li>
        ))}
      </ul>
    </section>
  );
}
`;
  const { text, proseScore: score } = extractCodeText(source);

  it("keeps JSX text, useful attributes and expressions", () => {
    expect(lines(text)).toEqual(
      expect.arrayContaining([
        "export default function About({ compact }: { compact?: boolean }) {",
        "const years = new Date().getFullYear() - 2016;",
        '<section id="about">',
        "About me",
        '<Image src="/me.jpg" alt="Priya Raman speaking at a meetup" />',
        "I'm a backend engineer in Pune with {years}+ years of experience building",
        "payment systems & data pipelines.",
        '<a href="https://linkedin.com/in/priya-raman-example">',
        "Connect on LinkedIn",
        "</a>",
        "{skills.map((skill) => (",
        "{skill}",
        "</section>",
      ]),
    );
  });

  it("drops directives, imports, comments, class names, styles, animation props and icons", () => {
    for (const noise of [
      "use client",
      "import",
      "TODO",
      "Portrait",
      "className",
      "py-24",
      "opacity",
      "maxWidth",
      "noopener",
      "viewBox",
      "M19",
      "&apos;",
      "&amp;",
      'key="',
      '{" "}',
    ]) {
      expect(text).not.toContain(noise);
    }
  });

  it("scores the writing", () => {
    expect(score).toBeGreaterThanOrEqual(3);
  });
});

describe("extractCodeText: a UI-kit component", () => {
  const source = `import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 transition-[color,box-shadow]",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        outline: "border border-input bg-background hover:bg-accent",
        ghost: "hover:bg-accent hover:text-accent-foreground",
      },
      size: { default: "h-10 px-4 py-2", sm: "h-9 rounded-md px-3", icon: "h-10 w-10" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

function useFormField() {
  const context = React.useContext(FormFieldContext);
  if (!context) throw new Error("useFormField should be used within a FormField component");
  console.warn("Form field rendered outside of a form provider");
  return context;
}

export { Button, buttonVariants };
`;
  const { text, proseScore: score } = extractCodeText(source);

  it("scores zero: class lists, enum values and developer messages are not writing", () => {
    expect(score).toBe(0);
  });

  it("drops the class lists but keeps the code", () => {
    for (const noise of ["inline-flex", "hover:bg-accent", "h-10", "px-3", "transition-["]) {
      expect(text).not.toContain(noise);
    }
    expect(lines(text)).toEqual(
      expect.arrayContaining([
        "const buttonVariants = cva(",
        'default: "",',
        "const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(",
        "return <Comp />;",
        'Button.displayName = "Button";',
      ]),
    );
  });
});

describe("extractCodeText: tricky JavaScript", () => {
  const source = `const site = "https://ada.example.dev//blog"; // trailing comment
const pattern = /["'](\\/\\/)?[^"']*/g;
const half = total / 2; const ratio = (a + b) / 2 / c;
const greeting = \`Hello, \${user.name ?? "friend"}! Visit https://ada.example.dev\`;
// it's a comment with "quotes" and \`ticks\`
const list = useState<string[]>([]);
if (a < b && c > d) console.log("less");
const el = cond ? <span>Yes, I'm available</span> : null;
function id<T,>(value: T): T { return value; }
const after = "still a string";
`;
  const { text } = extractCodeText(source);

  it("keeps // inside strings and regexes, and removes real comments", () => {
    expect(lines(text)).toEqual([
      'const site = "https://ada.example.dev//blog";',
      `const pattern = /["'](\\/\\/)?[^"']*/g;`,
      "const half = total / 2; const ratio = (a + b) / 2 / c;",
      `const greeting = \`Hello, \${user.name ?? "friend"}! Visit https://ada.example.dev\`;`,
      "const list = useState<string[]>([]);",
      'if (a < b && c > d) console.log("less");',
      "const el = cond ? Yes, I'm available : null;",
      "function id<T,>(value: T): T { return value; }",
      'const after = "still a string";',
    ]);
  });
});

describe("extractCodeText: module wiring", () => {
  it("drops directives, imports and re-exports but keeps exported values", () => {
    const source = `'use server'
import "./globals.css";
import Hero, {
  type HeroProps,
  heroVariants as variants,
} from "@/components/hero";
export * from "./projects";
export { default as Contact } from "./contact";
export type { Job } from "./jobs";
export const owner = "Ada Quill";
export default async function load() { return import("./data"); }
`;
    expect(extractCodeText(source).text).toBe(
      'export const owner = "Ada Quill";\nexport default async function load() { return import("./data"); }',
    );
  });
});

describe("extractCodeText: long strings that are data, not words", () => {
  const source = `export const meta = {
  avatar: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'></svg>",
  commit: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b",
  icon: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z",
  token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9eyJzdWIiOiIxMjM0NTY3ODkwIn0",
  resume: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/view?usp=sharing",
  bio: "Mira writes about accessibility, design systems and the open web.",
  tags: ["a11y", "design-systems", "2019-2024", "full-stack developer"],
};
`;
  const { text } = extractCodeText(source);

  it("blanks data URIs, hashes, SVG paths and base64, but keeps URLs and words", () => {
    expect(lines(text)).toEqual([
      "export const meta = {",
      'avatar: "",',
      'commit: "",',
      'icon: "",',
      'token: "",',
      'resume: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/view?usp=sharing",',
      'bio: "Mira writes about accessibility, design systems and the open web.",',
      'tags: ["a11y", "design-systems", "2019-2024", "full-stack developer"],',
      "};",
    ]);
  });

  it("keeps long links without a protocol and long emails", () => {
    const source = `export const contact = {
  linkedin: "linkedin.com/in/mira-okafor-example-1234567890",
  email: "mira.okafor.engineering@university.example.edu",
};`;
    expect(lines(extractCodeText(source).text)).toEqual([
      "export const contact = {",
      'linkedin: "linkedin.com/in/mira-okafor-example-1234567890",',
      'email: "mira.okafor.engineering@university.example.edu",',
      "};",
    ]);
  });

  it("keeps tech names and dates that only look like utility classes", () => {
    const source = `const tags = ["gpt-4", "covid-19", "jan-2024", "p-4", "md:flex", "w-[3px]"];`;
    expect(extractCodeText(source).text).toBe(
      'const tags = ["gpt-4", "covid-19", "jan-2024", "", "", ""];',
    );
  });

  it("keeps facts full of numbers, but drops ASCII art", () => {
    const source = `export const education = {
  grades: "Percentage: 92.4% (2019), 88.6% (2017), 91% (2015)",
  summary: "2018 – 2021 | 3.9/4.0 GPA | 120 credits | Dean's list",
  progress: "████████████████████░░░░░░░░░░░░░░░░░░░░",
};`;
    expect(lines(extractCodeText(source).text)).toEqual([
      "export const education = {",
      'grades: "Percentage: 92.4% (2019), 88.6% (2017), 91% (2015)",',
      `summary: "2018 – 2021 | 3.9/4.0 GPA | 120 credits | Dean's list",`,
      'progress: "",',
      "};",
    ]);
  });
});

describe("extractCodeText: CSS-in-JS and shaders", () => {
  const source = `import styled from "styled-components";

const Title = styled.h1\`
  font-size: 3rem;
  color: \${(p) => p.theme.accent};
\`;
const Card = styled(motion.div).attrs({ role: "region" })\`
  padding: 2rem;
\`;
const fragment = \`
precision mediump float;
uniform float u_time;
void main() {
  gl_FragColor = vec4(1.0);
}
\`;
export const tagline = \`Designer and developer making calm software for busy people.\`;
`;
  const { text, proseScore: score } = extractCodeText(source);

  it("blanks styles and embedded code, keeps the writing", () => {
    expect(lines(text)).toEqual([
      "const Title = styled.h1``;",
      'const Card = styled(motion.div).attrs({ role: "region" })``;',
      "const fragment = ``;",
      "export const tagline = `Designer and developer making calm software for busy people.`;",
    ]);
    expect(score).toBe(1);
  });
});

describe("extractCodeText: a Vue single-file component", () => {
  const source = `<template>
  <section class="projects" :class="{ dark: isDark }">
    <h2 class="title">{{ heading }}</h2>
    <p>I build accessible interfaces for public libraries &mdash; mostly with Vue and Nuxt.</p>
    <!-- TODO: add screenshots -->
    <article v-for="project in projects" :key="project.slug">
      <h3>{{ project.name }}</h3>
      <a :href="project.url" target="_blank">Visit project</a>
    </article>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import ProjectCard from "./ProjectCard.vue";

const heading = ref("Selected work");
const projects = [
  { slug: "shelfie", name: "Shelfie", url: "https://shelfie.example.org", summary: "A catalogue search for small libraries." },
];
</script>

<style scoped>
.projects { display: grid; gap: 2rem; }
.title { font-size: 2rem; }
</style>
`;
  const { text, proseScore: score } = extractCodeText(source);

  it("reads the template as markup and the script as code", () => {
    expect(lines(text)).toEqual([
      "<h2>{{ heading }}</h2>",
      "I build accessible interfaces for public libraries — mostly with Vue and Nuxt.",
      '<article v-for="project in projects">',
      "<h3>{{ project.name }}</h3>",
      '<a :href="project.url">Visit project</a>',
      "</article>",
      'const heading = ref("Selected work");',
      "const projects = [",
      '{ slug: "shelfie", name: "Shelfie", url: "https://shelfie.example.org", summary: "A catalogue search for small libraries." },',
      "];",
    ]);
    expect(score).toBeGreaterThanOrEqual(2);
  });
});

describe("extractCodeText: a Svelte component", () => {
  const source = `<script>
  import Timeline from "$lib/Timeline.svelte";
  export let jobs = [
    { company: "Northwind Rail", role: "Senior Frontend Engineer", years: "2021–2024" },
    { company: "Kettle & Co", role: "Web Developer", years: "2018–2021" },
  ];
  let open = false;
</script>

<h1>Work history</h1>
{#each jobs as job (job.company)}
  <div class="job" class:active={open}>
    <strong>{job.role}</strong> at {job.company} <span>({job.years})</span>
  </div>
{:else}
  <p>No jobs yet.</p>
{/each}

<style>
  .job { padding: 1rem; }
</style>
`;
  const { text } = extractCodeText(source);

  it("keeps the data, the markup text and the control blocks", () => {
    expect(lines(text)).toEqual([
      "export let jobs = [",
      '{ company: "Northwind Rail", role: "Senior Frontend Engineer", years: "2021–2024" },',
      '{ company: "Kettle & Co", role: "Web Developer", years: "2018–2021" },',
      "];",
      "let open = false;",
      "<h1>Work history</h1>",
      "{#each jobs as job (job.company)}",
      "{job.role} at {job.company} ({job.years})",
      "{:else}",
      "No jobs yet.",
      "{/each}",
    ]);
  });

  it("keeps a block that destructures its item on one line", () => {
    const source =
      "<h2>Jobs</h2>\n{#each jobs as { role, company }}\n  <p>{role} at {company}</p>\n{/each}";
    expect(lines(extractCodeText(source).text)).toEqual([
      "<h2>Jobs</h2>",
      "{#each jobs as { role, company }}",
      "{role} at {company}",
      "{/each}",
    ]);
  });
});

describe("extractCodeText: an Astro page", () => {
  const source = `---
import Layout from "../layouts/Layout.astro";
import { getCollection } from "astro:content";
const talks = [
  { title: "Scaling static sites", event: "JAMstack Lisbon 2023" },
];
const posts = await getCollection("blog");
---
<Layout title="Talks — Tomas Lind">
  <h1>Talks &amp; writing</h1>
  <p>Tomas speaks about web performance and static site generators.</p>
  <ul>
    {talks.map((talk) => <li>{talk.title} at {talk.event}</li>)}
  </ul>
</Layout>
<style>
  h1 { color: rebeccapurple; }
</style>
<script>
  console.log("analytics loaded");
</script>
`;
  const { text } = extractCodeText(source);

  it("reads the frontmatter as code and the rest as markup", () => {
    expect(lines(text)).toEqual(
      expect.arrayContaining([
        "const talks = [",
        '{ title: "Scaling static sites", event: "JAMstack Lisbon 2023" },',
        'const posts = await getCollection("blog");',
        '<Layout title="Talks — Tomas Lind">',
        "<h1>Talks & writing</h1>",
        "Tomas speaks about web performance and static site generators.",
        "{talk.title} at {talk.event}",
        "</Layout>",
        'console.log("analytics loaded");',
      ]),
    );
    for (const noise of ["---", "import", "rebeccapurple"]) expect(text).not.toContain(noise);
  });
});

describe("extractCodeText: content versus UI files", () => {
  it("gives a skills list a positive score", () => {
    const source = `export const skills = {
  Frontend: ["React", "Next.js", "TypeScript", "Tailwind CSS"],
  Backend: ["Node.js", "PostgreSQL", "Redis", "GraphQL"],
};`;
    expect(extractCodeText(source).proseScore).toBe(2);
  });

  it("gives a hook with no writing a zero score", () => {
    const source = `import * as React from "react";
const MOBILE_BREAKPOINT = 768;
export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined);
  React.useEffect(() => {
    const mql = window.matchMedia(\`(max-width: \${MOBILE_BREAKPOINT - 1}px)\`);
    const onChange = () => setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return !!isMobile;
}`;
    const { text, proseScore: score } = extractCodeText(source);
    expect(score).toBe(0);
    expect(text).toContain(
      "const onChange = () => setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);",
    );
  });

  it("handles empty and comment-only files", () => {
    expect(extractCodeText("")).toEqual({ text: "", proseScore: 0 });
    expect(extractCodeText("// nothing here\n/* or here */\n")).toEqual({
      text: "",
      proseScore: 0,
    });
  });

  it("does not hang or crash on broken code", () => {
    for (const broken of [
      'const a = "unterminated',
      "<div>{open",
      "const t = `${x",
      "<a href=",
      "x = /",
    ]) {
      expect(() => extractCodeText(broken)).not.toThrow();
    }
  });

  it("survives deeply nested template literals and expressions without throwing", () => {
    const templates = `${"`${".repeat(5000)}x${"}`".repeat(5000)}`;
    const expressions = `const a = <div>${"{(<p>".repeat(3000)}x${"</p>)}".repeat(3000)}</div>;`;
    const scripts = `<template>${"<script>".repeat(5000)}</template>`;
    expect(() => extractCodeText(templates)).not.toThrow();
    expect(() => extractCodeText(expressions)).not.toThrow();
    expect(() => extractCodeText(scripts)).not.toThrow();
  });

  it("stays fast on an import line that never reaches its module name", () => {
    const started = performance.now();
    const { text } = extractCodeText(`import${" ".repeat(3000)}broken`);
    extractCodeText(`import ${"a, ".repeat(3000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(text).toBe("import broken");
  });

  it("drops every form of import, but not import.meta or dynamic import()", () => {
    const source = `import{a}from"./a";
import*as b from "./b";
import fromage from "./cheese";
import data from "./data.json" with { type: "json" };
import x = require("./legacy");
const url = import.meta.env.PUBLIC_SITE || "https://ada.example.dev";
const page = await import("./page");`;
    expect(lines(extractCodeText(source).text)).toEqual([
      'import x = require("./legacy");',
      'const url = import.meta.env.PUBLIC_SITE || "https://ada.example.dev";',
      'const page = await import("./page");',
    ]);
  });

  it("stays fast after a long run of comment lines", () => {
    const source = `${"// generated\n".repeat(100_000)}export const bio = "Ada writes calm software.";`;
    const started = performance.now();
    const { text } = extractCodeText(source);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(text).toBe('export const bio = "Ada writes calm software.";');
  });

  it("survives thousands of unclosed tags without running out of stack", () => {
    const source = `<template><ul>${"<li>Item ".repeat(20_000)}</ul></template>`;
    const { text } = extractCodeText(source);
    expect(lines(text)).toHaveLength(20_000);
    expect(lines(text)[0]).toBe("Item");
  });

  it("reads a lone < in markup text as text, and void tags as having no children", () => {
    const source =
      "<template><p>Latency < 50 ms<br>always</p><img src=/me.png alt='Ada'></template>";
    expect(extractCodeText(source).text).toBe(
      "Latency < 50 ms\nalways\n<img src=/me.png alt='Ada'>",
    );
  });
});

describe("markdownToText", () => {
  it("cleans a blog post: frontmatter, emphasis, links, images, lists, quotes, tables, code", () => {
    const source = `---
title: "Shipping Tidewatch 2.0"
date: 2024-05-02
tags:
  - sailing
  - nextjs
---

# Shipping Tidewatch 2.0

<!-- draft notes: mention the beta testers -->

I rewrote **Tidewatch** in _Next.js_ and cut load times by 40%. Read the [launch thread](https://social.example/@mira/123 "Thread") or the [changelog][log].

![Screenshot of the chart](/images/chart.png)

* Offline mode
* Tide alerts with \`<Notification>\` support

> Fast enough for a phone on a boat.

| Version | Year |
|---------|------|
| 1.0     | 2022 |
| 2.0     | 2024 |

\`\`\`bash
npm install tidewatch
\`\`\`

[log]: https://github.com/mira-okafor/tidewatch/releases
`;
    expect(markdownToText(source)).toBe(`title: "Shipping Tidewatch 2.0"
date: 2024-05-02
tags:
  - sailing
  - nextjs

# Shipping Tidewatch 2.0

I rewrote Tidewatch in Next.js and cut load times by 40%. Read the launch thread (https://social.example/@mira/123) or the changelog (https://github.com/mira-okafor/tidewatch/releases).

- Offline mode
- Tide alerts with <Notification> support

Fast enough for a phone on a boat.

Version | Year
1.0 | 2022
2.0 | 2024

npm install tidewatch`);
  });

  it("cleans a GitHub README full of HTML and badges", () => {
    const source = `<h1 align="center">
  <img src="./logo.png" width="80" /><br/>
  Inkwell
</h1>

<p align="center">
  <a href="https://ci.example.org/inkwell"><img src="https://img.shields.io/badge/build-passing-green" alt="build"></a>
  [![npm](https://img.shields.io/npm/v/inkwell.svg)](https://www.npmjs.com/package/inkwell)
</p>

A distraction-free writing app. Made by <a href="https://mira.example.dev">Mira Okafor</a>.

Setext Title
============

Features
--------

- Works offline&nbsp;&mdash; syncs later
- Escaped \\*stars\\* stay

***

Contact: <mira@example.dev> or <https://mira.example.dev/contact>
`;
    expect(markdownToText(source)).toBe(`# Inkwell

A distraction-free writing app. Made by Mira Okafor (https://mira.example.dev).

# Setext Title

## Features

- Works offline — syncs later
- Escaped *stars* stay

Contact: mira@example.dev or https://mira.example.dev/contact`);
  });

  it("keeps TOML frontmatter lines and handles CRLF", () => {
    const source =
      '+++\r\ntitle = "Notes on Rust"\r\ndate = 2023-11-12\r\n+++\r\nRust *ownership* finally clicked.\r\n';
    expect(markdownToText(source)).toBe(
      'title = "Notes on Rust"\ndate = 2023-11-12\nRust ownership finally clicked.',
    );
  });

  it("cleans MDX: drops imports, exports and JSX tags, keeps their text and the metadata", () => {
    const source = `---
title: Building a design system
---
import { Callout } from "../components/Callout";
import Chart from "./chart.tsx";
export const metadata = {
  title: "Design systems at Kettle",
  date: "2022-09-14",
  tags: ["design", "react"],
};

export default function Layout({ children }) {
  return <article>{children}</article>;
}

# Design systems at Kettle

{/* hidden note for editors */}

<Callout type="info">
  We shipped **42 components** in six months.
</Callout>

<Chart
  data={[1, 2, 3]}
  title="Adoption"
/>

Read more in the <a href="/blog/tokens">tokens post</a>.
`;
    expect(markdownToText(source, { mdx: true })).toBe(`title: Building a design system
title: Design systems at Kettle
date: 2022-09-14
tags: ["design", "react"]

# Design systems at Kettle

We shipped 42 components in six months.

Read more in the tokens post (/blog/tokens).`);
  });

  it("keeps the indentation of nested list items", () => {
    expect(markdownToText("- Languages\n  + TypeScript\n    1. Go\n   plain text")).toBe(
      "- Languages\n  - TypeScript\n    1. Go\nplain text",
    );
  });

  it("leaves import/export lines alone in plain Markdown", () => {
    expect(markdownToText("import this\nexport that")).toBe("import this\nexport that");
  });

  it("keeps code fences verbatim, including markup inside them", () => {
    const source = 'Example:\n\n~~~html\n<div class="card">**not bold**</div>\n~~~\n';
    expect(markdownToText(source)).toBe('Example:\n\n<div class="card">**not bold**</div>');
  });

  it("does not let a stray backtick swallow the paragraphs after it", () => {
    const source =
      "Don`t ship on Fridays.\n\n![Diagram](diagram.png)\n\nRun `pnpm test` first, see [the guide](https://ada.example.dev/guide).";
    expect(markdownToText(source)).toBe(
      "Don`t ship on Fridays.\n\nRun pnpm test first, see the guide (https://ada.example.dev/guide).",
    );
  });

  it("keeps escaped pipes inside table cells", () => {
    expect(markdownToText("| Stack | Years |\n|---|---|\n| C \\| C++ | 5 |")).toBe(
      "Stack | Years\nC | C++ | 5",
    );
  });

  it("stays fast on pathological input", () => {
    const started = performance.now();
    markdownToText("[".repeat(50_000));
    markdownToText(`[link](${" ".repeat(50_000)}x`);
    markdownToText(`# Title${" ".repeat(60_000)}end`);
    markdownToText("<a ".repeat(30_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("htmlToText", () => {
  const page = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Ada Quill &mdash; Developer</title>
  <meta content="Ada Quill builds tide-chart apps &amp; sailing tools." name="description">
  <link rel="alternate" type="application/rss+xml" title="Blog" href="/feed.xml">
  <link rel="alternate" hreflang="pt" href="/pt/">
  <link rel="stylesheet" href="/style.css">
  <style>body { font-family: serif; }</style>
  <script>window.dataLayer = [];</script>
</head>
<body>
  <noscript>Please enable JavaScript.</noscript>
  <nav><a href="#about">About</a><a href="/projects">Projects</a><a href="mailto:ada@example.dev">Email</a></nav>
  <!-- old hero -->
  <h1>Hi, I&#39;m Ada</h1>
  <p>I build <strong>tide-chart</strong> apps
     for sailors (see <a href="/projects">my work</a>).</p>
  <h2>Projects</h2>
  <ul>
    <li><a href="https://github.com/ada-quill/tidewatch">Tidewatch</a> &ndash; tides</li>
    <li>Inkwell</li>
  </ul>
  <svg><text>decorative</text></svg>
  <table><tr><th>Year</th><th>Role</th></tr><tr><td>2023</td><td>Lead</td></tr></table>
  <pre>line one
line two</pre>
  <template><p>hidden template</p></template>
  <a href="javascript:void(0)">Menu</a>
  <a href="https://github.com/ada-quill/tidewatch">Tidewatch again</a>
</body>
</html>`;

  it("reads the title, the description and the visible text", () => {
    const result = htmlToText(page);
    expect(result.title).toBe("Ada Quill — Developer");
    expect(result.description).toBe("Ada Quill builds tide-chart apps & sailing tools.");
    expect(result.text).toBe(`About Projects Email
# Hi, I'm Ada
I build tide-chart apps for sailors (see my work).
## Projects
- Tidewatch – tides
- Inkwell
Year | Role
2023 | Lead
line one
line two
Menu Tidewatch again`);
  });

  it("returns absolute links, resolving relative ones against the base URL", () => {
    expect(htmlToText(page, "https://ada.example.dev/").links).toEqual([
      "https://ada.example.dev/projects",
      "mailto:ada@example.dev",
      "https://github.com/ada-quill/tidewatch",
    ]);
  });

  it("skips relative links and feeds without a base URL", () => {
    const result = htmlToText(page);
    expect(result.links).toEqual([
      "mailto:ada@example.dev",
      "https://github.com/ada-quill/tidewatch",
    ]);
    expect(result.feeds).toEqual([]);
  });

  it("finds RSS and Atom feeds and ignores other alternates", () => {
    expect(htmlToText(page, "https://ada.example.dev/").feeds).toEqual([
      "https://ada.example.dev/feed.xml",
    ]);
  });

  it("reads a blog page: og fallbacks, attribute order, unquoted and encoded hrefs", () => {
    const blog = `<html><head>
<meta property="og:title" content="Notes &middot; Priya">
<meta property='og:description' content='Writing about payments.'>
<link type="application/atom+xml" rel="alternate" href="https://priya.example.dev/atom.xml">
<link rel="alternate" type="application/rss+xml" href="rss.xml">
</head><body>
<article><h3>Idempotency keys</h3><p>Posted on <time>2024-02-01</time></p>
<p>Read <a href=../about>about me</a> or <a href="https://priya.example.dev/cv.pdf?v=2&amp;dl=1">my CV</a>.</p></article>
</body></html>`;
    const result = htmlToText(blog, "https://priya.example.dev/blog/post/");
    expect(result.title).toBe("Notes · Priya");
    expect(result.description).toBe("Writing about payments.");
    expect(result.text).toBe("### Idempotency keys\nPosted on 2024-02-01\nRead about me or my CV.");
    expect(result.links).toEqual([
      "https://priya.example.dev/blog/about",
      "https://priya.example.dev/cv.pdf?v=2&dl=1",
    ]);
    expect(result.feeds).toEqual([
      "https://priya.example.dev/atom.xml",
      "https://priya.example.dev/blog/post/rss.xml",
    ]);
  });

  it("separates the links of a minified nav", () => {
    const html =
      '<nav><a href="/">Home</a><a href="/about">About</a><a href="/blog">Blog</a></nav>';
    expect(htmlToText(html).text).toBe("Home About Blog");
  });

  it("returns empty fields for an empty page", () => {
    expect(htmlToText("")).toEqual({ title: "", description: "", text: "", links: [], feeds: [] });
  });

  it("separates table cells whose closing tags are left out", () => {
    const html = "<table><tr><th>Year<th>Role<tr><td>2023<td>Lead engineer</table>";
    expect(htmlToText(html).text).toBe("Year | Role\n2023 | Lead engineer");
  });

  it("keeps the bullet of a list item that wraps its text in a paragraph", () => {
    const html = "<ul><li><p>Built Tidewatch</p></li><li><p>Wrote Inkwell</p></li></ul>";
    expect(htmlToText(html).text).toBe("- Built Tidewatch\n- Wrote Inkwell");
  });

  it("takes the page title, not the title of an inline icon", () => {
    const html =
      '<head><meta property="og:title" content="Ada Quill"></head><body><svg><title>GitHub</title></svg><p>Hi</p></body>';
    expect(htmlToText(html).title).toBe("Ada Quill");
  });

  it("keeps absolute links when the base URL is not a valid URL", () => {
    const html = '<a href="https://github.com/ada-quill">GitHub</a><a href="/about">About</a>';
    expect(htmlToText(html, "ada.example.dev").links).toEqual(["https://github.com/ada-quill"]);
  });

  it("stays fast on a page full of unclosed tags", () => {
    const started = performance.now();
    htmlToText("<a ".repeat(30_000));
    htmlToText(`<p>${"<b x='1' ".repeat(20_000)}</p>`);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("dataFileText", () => {
  it("rewrites JSON as key: value lines without quotes or braces", () => {
    const resume = JSON.stringify({
      basics: {
        name: "Tomas Lind",
        label: "Frontend engineer",
        email: "tomas@example.org",
        profiles: [
          {
            network: "GitHub",
            username: "tomaslind-example",
            url: "https://github.com/tomaslind-example",
          },
        ],
      },
      work: [
        {
          name: "Northwind Rail",
          position: "Senior Frontend Engineer",
          startDate: "2021-03",
          highlights: ["Led the ticketing redesign", "Mentored 4 engineers"],
        },
      ],
      skills: [],
      meta: {},
      awards: null,
      available: true,
    });
    expect(dataFileText(resume, "json")).toBe(`basics:
  name: Tomas Lind
  label: Frontend engineer
  email: tomas@example.org
  profiles:
    - network: GitHub
      username: tomaslind-example
      url: https://github.com/tomaslind-example
work:
  - name: Northwind Rail
    position: Senior Frontend Engineer
    startDate: 2021-03
    highlights:
      - Led the ticketing redesign
      - Mentored 4 engineers
skills: []
meta: {}
awards: null
available: true`);
  });

  it("handles top-level arrays, nested arrays and multi-line strings", () => {
    expect(dataFileText('["React", ["Go", "Rust"], {}, []]', ".JSON")).toBe(
      "- React\n- - Go\n  - Rust\n- {}\n- []",
    );
    expect(dataFileText('{"bio": "Line one\\nLine two"}', "json")).toBe(
      "bio: Line one\n  Line two",
    );
  });

  it("passes invalid JSON through, trimmed", () => {
    expect(dataFileText("  { not json  \n", "json")).toBe("{ not json");
  });

  it("passes YAML, TOML, CSV and TSV through, trimmed, with LF line endings", () => {
    expect(dataFileText("\nname: Ada\nrole: Developer\n\n", "yml")).toBe(
      "name: Ada\nrole: Developer",
    );
    expect(dataFileText('title = "Ada"\r\n', ".toml")).toBe('title = "Ada"');
    expect(dataFileText("year,role\r\n2023,Lead\r\n", "csv")).toBe("year,role\n2023,Lead");
    expect(dataFileText("year\trole\n2023\tLead", "TSV")).toBe("year\trole\n2023\tLead");
  });

  it("caps the text at 50,000 characters, cutting at a line break", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => `row ${i},Some value for row ${i}`);
    const csv = dataFileText(rows.join("\n"), "csv");
    expect(csv.length).toBeLessThanOrEqual(50_000);
    expect(csv.endsWith("\n[… truncated]")).toBe(true);
    expect(lines(csv).at(-2)).toMatch(/^row \d+,Some value for row \d+$/);

    const json = dataFileText(JSON.stringify(rows), "json");
    expect(json.length).toBeLessThanOrEqual(50_000);
    expect(json.startsWith("- row 0,Some value for row 0\n")).toBe(true);
  });

  it("never cuts an emoji in half at the cap", () => {
    // The cut falls on an odd offset, between the two halves of an emoji.
    const text = dataFileText(`${"x".repeat(49_985)}${"🚀".repeat(20)}`, "txt");
    const kept = text.slice(0, text.indexOf("\n[… truncated]"));
    const last = kept.charCodeAt(kept.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false); // no lone high surrogate
  });
});
