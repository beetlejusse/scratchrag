// Fixtures for the grounding check: material from four kinds of portfolio sites (Next.js
// data files, an Astro/MDX blog with a dev.to feed, a plain HTML site with a resume PDF,
// and GitHub alone), each with files an AI might write from it. The files mix copied
// facts, fairly reworded facts and planted inventions; `planted` lists exactly what the
// check must remove. Every person, company and link here is fictional.
import type { LearnedFile, MaterialDoc, MaterialKind } from "../../../../src/learn/types";

/** One fictional site: its material, the files written from it and what must go. */
export interface Site {
  name: string;
  material: MaterialDoc[];
  /** The owner's name and email and the section titles, as the orchestrator passes them. */
  extra: string[];
  files: LearnedFile[];
  /** Exactly what must be removed, with a piece of the expected reason. */
  planted: { file: string; text: string; reason: string }[];
}

function doc(id: string, kind: MaterialKind, text: string, url?: string): MaterialDoc {
  const title = id.replace(/^\w+:/, "");
  return url ? { id, kind, title, text, url } : { id, kind, title, text };
}

/** A learned file the way the writer formats it. */
export function learned(name: string, title: string, body: string): LearnedFile {
  const markdown = `---\ntitle: ${title}\nsection: ${name}\n---\n\n# ${title}\n\n${body.trim()}\n`;
  return { name, title, markdown };
}

const SECTION_TITLES = ["About", "Experience", "Education", "Skills", "Projects", "Open source"];

// ---------------------------------------------------------------------------------------
// 1. A Next.js portfolio: facts live in data/*.ts and section components (code text).

const nextjs: Site = {
  name: "Next.js data files",
  extra: ["Ada Quill", "ada@quillworks.dev", ...SECTION_TITLES, "Contact"],
  material: [
    doc(
      "file:data/projects.ts",
      "file",
      `interface Project {
  id: string;
  title: string;
  technologies?: string;
  points?: string[];
  githubUrl?: string;
  liveUrl?: string;
}
const projects: Project[] = [
  {
    id: "tidewatch",
    title: "Tidewatch",
    technologies: "Technologies: Next.js, TypeScript, Mapbox, Supabase",
    points: [
      "Built a tide-chart app for sailors with live NOAA data for 3,000+ stations.",
      "Cut chart load time by 45% with edge caching on Vercel.",
    ],
    githubUrl: "https://github.com/adaquill/tidewatch",
    liveUrl: "tidewatch.app",
  },
  {
    id: "inkwell",
    title: "Inkwell — Distraction-Free Writing App",
    technologies: "Technologies: React Native, Expo, SQLite",
    points: [
      "Designed an offline-first editor that syncs drafts across devices.",
      "Shipped to 1,200 beta testers in 2024.",
    ],
    githubUrl: "https://github.com/adaquill/inkwell",
  },
];`,
    ),
    doc(
      "file:data/experience.ts",
      "file",
      `const experiences = [
  {
    title: "Internship @ Harbor Labs",
    date: "July 2025 - September 2025",
    technologies: "Technologies: Next.js, FastAPI, Amazon AWS",
    points: ["Fullstack Developer intern at a Lisbon based startup, Harbor Labs."],
  },
  {
    title: "Freelance",
    date: "May 2024 - Present",
    points: [
      "Developed responsive, high-performance websites using Next.js, React, and Tailwind CSS.",
      "Implemented backend systems with Node.js, Express and PostgreSQL including authentication and payments.",
    ],
  },
];`,
    ),
    doc(
      "file:components/sections/about-section.tsx",
      "file",
      // The non-breaking hyphen in "full‑stack" is how such sites often spell it.
      `function AboutSection() {
  return (
    <div>
      <h1>Ada Quill aka @{"adaquill" || "adaquill"}</h1>
      <p>Hello! I am Ada, an undergraduate IT student, full‑stack & Web3 developer. I build performant apps, scalable backend systems, and craft clean UI/UX.</p>
      <p>I mainly work with NextJS and ReactJS, alongside NodeJS and TypeScript. My database of choice is PostgreSQL.</p>
      <p>When I'm not coding, I enjoy hackathons, contributing to open source projects and sea kayaking.</p>
      <p>I'm currently available for internships, full-time opportunities, and freelance projects.</p>
    </div>
  );
}`,
    ),
    doc(
      "links",
      "links",
      "GitHub: https://github.com/adaquill\nLinkedIn: https://www.linkedin.com/in/ada-quill\nEmail: ada@quillworks.dev",
    ),
  ],
  files: [
    learned(
      "about",
      "About",
      `Ada Quill is an undergraduate IT student and a full-stack and Web3 developer. She builds performant apps and scalable backend systems, and crafts clean UI/UX.

She mainly works with Next.js and React, alongside Node.js and TypeScript. Her database of choice is PostgreSQL. Ada previously worked at Google as a software engineer.

Outside of coding, Ada enjoys hackathons, open-source contributions and sea kayaking.

She is available for internships, full-time roles and freelance work.`,
    ),
    learned(
      "projects",
      "Projects",
      `## Tidewatch

Tidewatch is a tide-chart app for sailors that uses live NOAA data for more than 3,000 stations. Edge caching on Vercel cut its chart load time by 45%. Tidewatch has more than 10,000 monthly users.

- Technologies: Next.js, TypeScript, Mapbox, Supabase
- Source: [GitHub](https://github.com/adaquill/tidewatch)
- Live: https://tidewatch.app/
- Demo video: https://youtube.com/watch?v=tide123

## Inkwell — Distraction-Free Writing App

Inkwell is an offline-first editor that syncs drafts across devices, built with React Native, Expo and SQLite. It shipped to 1,200 beta testers in 2024.

## Seaglass

Seaglass is a photo journal app built with Next.js and Supabase.

- Source: https://github.com/adaquill/seaglass`,
    ),
    learned(
      "experience",
      "Experience",
      `## Internship @ Harbor Labs

- Dates: Jul 2025 – Sep 2025
- Technologies: Next.js, FastAPI, Amazon AWS

Ada was a full-stack developer intern at Harbor Labs, a Lisbon-based startup. She joined Harbor Labs in 2019.

## Freelance

- May 2024 – Present
- She develops responsive, high-performance websites with Next.js, React and Tailwind CSS.
- She implemented backend systems with Node.js, Express and PostgreSQL, including authentication and payments.
- Her clients include Stripe and Shopify.

## Senior Engineer at Meta

Ada led the React Native team at Meta from 2021 to 2023.`,
    ),
    learned(
      "contact",
      "Contact",
      `- Email: [ada@quillworks.dev](mailto:ada@quillworks.dev)
- GitHub: https://github.com/adaquill
- LinkedIn: https://linkedin.com/in/ada-quill/
- X: https://x.com/adaquill_dev`,
    ),
  ],
  planted: [
    {
      file: "about",
      text: "Ada previously worked at Google as a software engineer.",
      reason: "missing: Google",
    },
    {
      file: "projects",
      text: "Tidewatch has more than 10,000 monthly users.",
      reason: "missing: 10,000",
    },
    {
      file: "projects",
      text: "Demo video: https://youtube.com/watch?v=tide123",
      reason: "missing: https://youtube.com/watch?v=tide123",
    },
    { file: "projects", text: "## Seaglass", reason: "missing: Seaglass (whole section removed)" },
    { file: "experience", text: "She joined Harbor Labs in 2019.", reason: "missing: 2019" },
    {
      file: "experience",
      text: "Her clients include Stripe and Shopify.",
      reason: "missing: Stripe, Shopify",
    },
    {
      file: "experience",
      text: "## Senior Engineer at Meta",
      reason: "missing: Senior, Engineer, Meta",
    },
    {
      file: "contact",
      text: "X: https://x.com/adaquill_dev",
      reason: "missing: https://x.com/adaquill_dev",
    },
  ],
};

// ---------------------------------------------------------------------------------------
// 2. An Astro blog: MDX posts, an about page, a dev.to feed and a page of the live site.

const devtoPost = "https://dev.to/noorhaddad/writing-a-bm25-search-engine-in-rust-4k2p";

const astroBlog: Site = {
  name: "Astro/MDX blog with a feed",
  extra: ["Noor Haddad", "noor@haddad.dev", "About", "Writing", "FAQ"],
  material: [
    doc(
      "file:src/content/blog/edge-functions.mdx",
      "file",
      `title: Moving a Rails API to Edge Functions
pubDate: 2023-11-02
tags: rails, deno, edge

# Moving a Rails API to Edge Functions

Last spring our team moved the read-heavy endpoints of a Rails API to Deno Deploy edge functions. Median latency dropped from 180 ms to 40 ms, and our hosting bill fell by a third.`,
    ),
    doc(
      "file:src/pages/about.astro",
      "file",
      `const title = "About";
<Layout title={title}>
  <h1>Hi, I'm Noor.</h1>
  <p>I'm a backend engineer at Kestrel Analytics in Amman, Jordan. I've written Ruby and Elixir since 2016.</p>
  <p>I spoke at RubyConf 2022 about boring Rails at scale.</p>
</Layout>`,
    ),
    doc(
      `feed:${devtoPost}`,
      "feed",
      `Writing a BM25 search engine in Rust
Date: 2024-03-14
Link: ${devtoPost}
Categories: rust, search
I wrote a small BM25 search engine in Rust to index 50,000 support tickets. Tokenizing, stemming and scoring fit in 400 lines of code.`,
      devtoPost,
    ),
    doc(
      "web:https://noorhaddad.dev/blog/edge-functions",
      "web",
      "Moving a Rails API to Edge Functions\nNoor Haddad · November 2, 2023\nLast spring our team moved the read-heavy endpoints of a Rails API to Deno Deploy edge functions.",
      "https://noorhaddad.dev/blog/edge-functions",
    ),
    doc(
      "links",
      "links",
      "https://github.com/noorhaddad\nhttps://dev.to/noorhaddad\nnoor@haddad.dev",
    ),
  ],
  files: [
    learned(
      "about",
      "About",
      "Noor Haddad is a backend engineer at Kestrel Analytics in Amman, Jordan. Noor has written Ruby and Elixir since 2016, and spoke at RubyConf 2022 about boring Rails at scale. Noor has also written Haskell since 2014. Noor holds a master's degree from MIT.",
    ),
    learned(
      "writing",
      "Writing",
      `## Moving a Rails API to Edge Functions

Published on 2023-11-02 and tagged rails, deno and edge. Noor's team moved the read-heavy endpoints of a Rails API to Deno Deploy edge functions. Median latency dropped from 180 ms to 25 ms. The post is at https://noorhaddad.dev/blog/edge-functions.

## Writing a BM25 search engine in Rust

Posted on dev.to on 2024-03-14 ([read it](${devtoPost})). Noor wrote a small BM25 search engine in Rust to index 50,000 support tickets; tokenizing, stemming and scoring fit in 400 lines of code. The code is on GitHub at https://github.com/noorhaddad/bm25-rs.

## Scaling Postgres with Citus

Noor explains how to shard a Postgres database with Citus.`,
    ),
    learned(
      "faq",
      "FAQ",
      `## Where is Noor based?

Noor is based in Amman, Jordan.

## Does Noor write about Rust?

Yes: Noor wrote about building a BM25 search engine in Rust.

## Has Noor worked at Shopify?

Noor worked at Shopify from 2018 to 2020.`,
    ),
  ],
  planted: [
    {
      file: "about",
      text: "Noor has also written Haskell since 2014.",
      reason: "missing: 2014, Haskell",
    },
    { file: "about", text: "Noor holds a master's degree from MIT.", reason: "missing: MIT" },
    {
      file: "writing",
      text: "Median latency dropped from 180 ms to 25 ms.",
      reason: "missing: 25",
    },
    {
      file: "writing",
      text: "The code is on GitHub at https://github.com/noorhaddad/bm25-rs.",
      reason: "missing: https://github.com/noorhaddad/bm25-rs",
    },
    {
      file: "writing",
      text: "## Scaling Postgres with Citus",
      reason: "missing: Scaling, Postgres, Citus (whole section removed)",
    },
    {
      file: "faq",
      text: "## Has Noor worked at Shopify?",
      reason: "missing: Shopify (whole section removed)",
    },
  ],
};

// ---------------------------------------------------------------------------------------
// 3. A plain HTML site and a resume PDF, read as text by the crawler and document reader.

const htmlAndResume: Site = {
  name: "plain HTML site and a resume PDF",
  extra: ["Lena Fischer", "hallo@lenafischer.design", ...SECTION_TITLES, "Certifications"],
  material: [
    doc(
      "web:https://lenafischer.design/",
      "web",
      `# Lena Fischer
Product designer and front-end developer in Hamburg.
Selected work
# Fernweh Travel App
A booking flow redesign that lifted completed checkouts by 18%.
# Hafen Bank Dashboard
An accessible analytics dashboard for a regional bank, built with Svelte and D3.
Say hello: hallo@lenafischer.design`,
      "https://lenafischer.design/",
    ),
    doc(
      "document:https://lenafischer.design/cv.pdf",
      "document",
      `LENA FISCHER
Product Designer · Hamburg, Germany
EXPERIENCE
Nordlicht Studio — Senior Product Designer
03/2021 – present
• Led the redesign of the Fernweh travel app with a team of four designers.
• Built a component library in Figma and Storybook used by 3 product teams.
Wellenreiter GmbH — UX Designer
2018 – 2021
• Designed onboarding flows for a surf-school booking platform.
EDUCATION
B.A. Communication Design, HAW Hamburg, 2014 – 2018
CERTIFICATIONS
Google UX Design Certificate (2022)
SKILLS
Figma, Framer, HTML, CSS, JavaScript, Svelte, Accessibility (WCAG 2.2)`,
      "https://lenafischer.design/cv.pdf",
    ),
  ],
  files: [
    learned(
      "experience",
      "Experience",
      `## Senior Product Designer, Nordlicht Studio

- Dates: 03/2021 – present
- Lena led the redesign of the Fernweh travel app with a team of four designers, which lifted completed checkouts by 18%.
- She built a component library in Figma and Storybook that 3 product teams use.
- She manages a team of 6 designers.

## UX Designer, Wellenreiter GmbH (2018 – 2021)

Lena designed onboarding flows for a surf-school booking platform. She also designed the company's iOS app.`,
    ),
    learned(
      "education",
      "Education",
      `## B.A. Communication Design, HAW Hamburg

Lena studied Communication Design at HAW Hamburg from 2014 to 2018. She graduated with honors.

## M.A. Interaction Design, Köln International School of Design

Lena completed a master's in interaction design in 2020.`,
    ),
    learned(
      "certifications",
      "Certifications",
      `## Google UX Design Certificate

Lena earned the Google UX Design Certificate in 2022.

## AWS Certified Cloud Practitioner

Lena passed the AWS Certified Cloud Practitioner exam in 2023.`,
    ),
    learned(
      "skills",
      "Skills",
      `- Design: Figma, Framer, Storybook
- Front-end: HTML, CSS, JavaScript, Svelte, D3
- Accessibility (WCAG 2.2)
- Kubernetes and Terraform`,
    ),
    learned(
      "projects",
      "Projects",
      `## Hafen Bank Dashboard

An accessible analytics dashboard for a regional bank, built with Svelte and D3. It won a Red Dot award in 2023.`,
    ),
  ],
  planted: [
    { file: "experience", text: "She manages a team of 6 designers.", reason: "missing: 6" },
    {
      file: "experience",
      text: "She also designed the company's iOS app.",
      reason: "missing: iOS",
    },
    {
      file: "education",
      text: "She graduated with honors.",
      reason: "missing: graduated, honors",
    },
    {
      file: "education",
      text: "## M.A. Interaction Design, Köln International School of Design",
      reason: "(whole section removed)",
    },
    {
      file: "certifications",
      text: "## AWS Certified Cloud Practitioner",
      reason: "missing: AWS, Certified, Cloud, Practitioner",
    },
    // "Kubernetes" opens the item, so only "Terraform" is sure to be a name.
    { file: "skills", text: "Kubernetes and Terraform", reason: "missing: Terraform" },
    {
      file: "projects",
      text: "It won a Red Dot award in 2023.",
      reason: "missing: 2023, Red, Dot",
    },
  ],
};

// ---------------------------------------------------------------------------------------
// 4. No site text at all: only what GitHub says (profile, a repo with README, merged PRs).

const githubOnly: Site = {
  name: "GitHub profile and repos only",
  extra: ["Kenji Sato", "kenji@kenji.dev", "About", "Projects", "Open source"],
  material: [
    doc(
      "github:profile",
      "github",
      "Kenji Sato\nBio: Compiler nerd. Building tools for Zig and WebAssembly.\nCompany: @wasmlabs\nLocation: Osaka, Japan\nBlog: https://kenji.dev\nOn GitHub since 2015",
      "https://github.com/kenjisato",
    ),
    doc(
      "github:repo:zigfmt",
      "github",
      `Repository zigfmt
Description: A fast formatter for Zig source files.
Language: Zig
Topics: zig, formatter, cli
https://github.com/kenjisato/zigfmt
Created 2021
README:
zigfmt formats Zig code in place. It handles comments, multiline strings and doc tests. Install with zig build -Doptimize=ReleaseFast.`,
      "https://github.com/kenjisato/zigfmt",
    ),
    doc(
      "github:contributions",
      "github",
      `Open-source contributions
ziglang/zig — std.fmt: fix padding of negative integers (https://github.com/ziglang/zig/pull/15022, 2023)
bytecodealliance/wasmtime — Add a fuel metering example (https://github.com/bytecodealliance/wasmtime/pull/6431, 2023)`,
    ),
  ],
  files: [
    learned(
      "about",
      "About",
      "Kenji Sato is a compiler enthusiast in Osaka, Japan, who builds tools for Zig and WebAssembly. He works at wasmlabs. His website is https://kenji.dev. He has been on GitHub since 2015. He previously worked at Mozilla on SpiderMonkey.",
    ),
    learned(
      "open-source",
      "Open source",
      `## zigfmt

zigfmt is a fast formatter for Zig source files, written in Zig. It formats Zig code in place and handles comments, multiline strings and doc tests. Repository: https://github.com/kenjisato/zigfmt. It has over 2,000 stars on GitHub.

## Contributions

- ziglang/zig — std.fmt: fix padding of negative integers ([PR](https://github.com/ziglang/zig/pull/15022), 2023)
- bytecodealliance/wasmtime — Add a fuel metering example (https://github.com/bytecodealliance/wasmtime/pull/6431, 2023)
- rust-lang/rust — Improve borrow checker diagnostics (https://github.com/rust-lang/rust/pull/99812, 2022)`,
    ),
  ],
  planted: [
    {
      file: "about",
      text: "He previously worked at Mozilla on SpiderMonkey.",
      reason: "missing: Mozilla, SpiderMonkey",
    },
    { file: "open-source", text: "It has over 2,000 stars on GitHub.", reason: "missing: 2,000" },
    {
      file: "open-source",
      text: "rust-lang/rust — Improve borrow checker diagnostics (https://github.com/rust-lang/rust/pull/99812, 2022)",
      reason: "missing: https://github.com/rust-lang/rust/pull/99812",
    },
  ],
};

/** Every fixture site. */
export const sites: Site[] = [nextjs, astroBlog, htmlAndResume, githubOnly];
