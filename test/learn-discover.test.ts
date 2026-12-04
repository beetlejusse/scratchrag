// Tests for discover: finding the owner's GitHub user, feeds, site, resume, profiles and
// emails in different kinds of portfolio sites (a Next.js app driven by env values, an
// Astro/MDX blog, a plain HTML page, env values alone), plus the ranking rules, the
// placeholder filters and the exported URL helpers. All identities here are fictional.
import { describe, expect, it } from "vitest";
import {
  type DiscoverInput,
  discover,
  documentDownloadUrl,
  feedUrlsForProfile,
  normalizeUrl,
} from "../src/learn/discover";

/** discover() with only texts. */
function fromTexts(...texts: string[]) {
  return discover({ texts, publicEnv: {} });
}

/** What module A's substitutePublicEnv does to these fixtures: known values become literals. */
function fillEnv(text: string, env: Record<string, string>): string {
  return text.replace(/process\.env\.(\w+)/g, (whole, name: string) => {
    const value = env[name];
    return value === undefined ? whole : JSON.stringify(value);
  });
}

// ---------------------------------------------------------------------------
// A Next.js portfolio: links come from process.env with defaults in code, the resume is a
// Google Drive share link, a reading list links a Medium post, images live on blob storage.

const nextGithubRoute = `import { NextResponse } from "next/server";

// Server-side only. The token never reaches the browser.
const GITHUB_GRAPHQL_API = "https://api.github.com/graphql";
const username = process.env.NEXT_PUBLIC_GITHUB_USERNAME || "quillfern";
const token = process.env.GITHUB_TOKEN;
const calendar = \`https://github-contributions-api.jogruber.de/v4/\${username}?y=last\`;
const profileUrl = \`https://github.com/\${username}\`;`;

const nextMediumRoute = `export async function GET() {
  const username = process.env.NEXT_PUBLIC_MEDIUM_USERNAME;
  const rssUrl = \`https://medium.com/feed/@\${username}\`;
  const res = await fetch(\`https://api.rss2json.com/v1/api.json?rss_url=\${rssUrl}\`);
  return NextResponse.json(await res.json());
}`;

const nextLayout = `import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";

export const metadata: Metadata = {
  title: "ROWAN QUILL",
  openGraph: {
    title: "Rowan Quill",
    description: "Portfolio",
    url: "https://www.rowanquill.dev/",
    siteName: "Rowan's Portfolio",
    images: [{ url: "/landing.png", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/og.png"],
    site: "@rowanwrites",
  },
};`;

const nextContact = `import { Mail, Linkedin, Github, Twitter, Globe } from "lucide-react";

export function ContactSection() {
  return (
    <div className="space-y-4">
      <a href={\`mailto:\${process.env.NEXT_PUBLIC_EMAIL}\`} className="flex items-center text-sm">
        {process.env.NEXT_PUBLIC_EMAIL}
      </a>
      <a href={process.env.NEXT_PUBLIC_GITHUB_PROFILE} target="_blank" rel="noopener noreferrer">
        <Github className="h-4 w-4 mr-2 text-yellow-400" />
        github.com/
        {process.env.NEXT_PUBLIC_GITHUB_USERNAME || "quillfern"}
      </a>
      <a href={process.env.NEXT_PUBLIC_X_PROFILE}>x.com/rowanwrites</a>
      <a href={process.env.NEXT_PUBLIC_LINKEDIN_PROFILE}>linkedin.com/in/RowanQuill</a>
      <a href={process.env.NEXT_PUBLIC_TELEGRAM}>
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M22 16.92v3a2 2 0 01-2.18 2" /></svg>
        Telegram: @quillferns
      </a>
      <p className="font-mono">0x81f81baaa1086415142b9e5a8f50a22bc2f3f591</p>
    </div>
  );
}`;

const nextTerminal = `switch (command) {
  case "resume":
    window.open(process.env.NEXT_PUBLIC_RESUME_LINK || "#", "_blank");
    break;
}
<p className="text-cyan-400 font-bold">quillfern@terminal</p>
<h1>Rowan Quill aka @{process.env.NEXT_PUBLIC_GITHUB_USERNAME || "quillfern"}</h1>
<Button
  onClick={() => {
    window.open(process.env.NEXT_PUBLIC_RESUME_LINK || "https://drive.google.com/file/d/1QwErTyUiOpAsDfGhJkLzXcVbNm123456/view?usp=sharing", "_blank");
  }}
>
  <FileText className="h-3 w-3 mr-1" />
  Resume
</Button>`;

const nextReading = `export const articles: Article[] = [
  {
    id: "tidal-maps",
    title: "Tidal Maps for Sailors",
    description: "How tide charts are drawn, and how to draw them in the browser.",
    url: "https://rowanquill.medium.com/tidal-maps-for-sailors-3f9a1c2b7d4e",
    image: "/tidal.png",
  },
];`;

const nextPortrait = `const PORTRAIT = "https://hb7x1q.public.blob.vercel-storage.com/portrait-9xYzQ.jpeg";`;

const nextTexts = [
  nextGithubRoute,
  nextMediumRoute,
  nextLayout,
  nextContact,
  nextTerminal,
  nextReading,
  nextPortrait,
];

describe("discover on a Next.js portfolio driven by env values", () => {
  it("finds the owner from code defaults, links and metadata when no env is set", () => {
    expect(discover({ texts: nextTexts, publicEnv: {} })).toEqual({
      githubUsers: ["quillfern"],
      feeds: ["https://rowanquill.medium.com/feed"],
      siteUrls: ["https://www.rowanquill.dev"],
      documentUrls: [
        "https://drive.google.com/uc?export=download&id=1QwErTyUiOpAsDfGhJkLzXcVbNm123456",
      ],
      profiles: [
        { network: "github", url: "https://github.com/quillfern" },
        { network: "x", url: "https://x.com/rowanwrites" },
        { network: "linkedin", url: "https://www.linkedin.com/in/RowanQuill" },
        { network: "telegram", url: "https://t.me/quillferns" },
        { network: "medium", url: "https://rowanquill.medium.com" },
        { network: "website", url: "https://www.rowanquill.dev" },
      ],
      emails: [],
    });
  });

  it("lets env values win over the defaults written in code", () => {
    const publicEnv = {
      NEXT_PUBLIC_GITHUB_USERNAME: "octo-env",
      NEXT_PUBLIC_EMAIL: "rowan@rowanquill.dev",
      NEXT_PUBLIC_RESUME_LINK: "https://drive.google.com/file/d/1EnvDriveFileId0987654321abc/view",
      NEXT_PUBLIC_GITHUB_PROFILE: "https://github.com/octo-env",
    };
    const texts = nextTexts.map((text) => fillEnv(text, publicEnv));
    const found = discover({ texts, publicEnv });

    expect(found.githubUsers).toEqual(["octo-env"]);
    expect(found.emails).toEqual(["rowan@rowanquill.dev"]);
    expect(found.documentUrls[0]).toBe(
      "https://drive.google.com/uc?export=download&id=1EnvDriveFileId0987654321abc",
    );
    expect(found.profiles[0]).toEqual({ network: "github", url: "https://github.com/octo-env" });
  });
});

// ---------------------------------------------------------------------------
// An Astro blog with MDX posts: cross-posted to dev.to and Hashnode, site URL in config.

const astroConfig = `import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";

export default defineConfig({
  site: "https://tidenotes.dev",
  integrations: [mdx()],
});`;

const astroConsts = `export const SITE_TITLE = "Tide Notes";
export const SITE_URL = "https://tidenotes.dev";`;

const astroPost = `---
title: Drawing tide charts
pubDate: 2025-03-14
---
import Callout from "../../components/Callout.astro";

I first wrote this up on dev.to (https://dev.to/tidenotes/drawing-tide-charts-4kd2) and
mirrored it on my Hashnode blog (https://tidenotes.hashnode.dev/drawing-tide-charts).

<Callout>The chart is rendered with [d3](https://github.com/d3/d3).</Callout>`;

const astroFooter = `<footer>
  <a href="https://github.com/tidenotes">GitHub</a>
  <a href="https://dev.to/tidenotes">dev.to</a>
  <a href="/rss.xml">RSS</a>
  <a href="https://tidenotes.dev/rss.xml">Subscribe</a>
</footer>`;

describe("discover on an Astro/MDX blog", () => {
  const found = fromTexts(astroConfig, astroConsts, astroPost, astroFooter);

  it("finds the blog feeds on dev.to, Hashnode and the site itself", () => {
    // Hashnode is seen only through a post link, weaker than a link to a profile or a feed.
    expect(found.feeds).toEqual([
      "https://dev.to/feed/tidenotes",
      "https://tidenotes.dev/rss.xml",
      "https://tidenotes.hashnode.dev/rss.xml",
    ]);
  });

  it("reads the site URL from the config and constants", () => {
    expect(found.siteUrls).toEqual(["https://tidenotes.dev"]);
  });

  it("takes the owner's GitHub, not a library the post links once", () => {
    expect(found.githubUsers).toEqual(["tidenotes"]);
  });

  it("lists the profiles, the site last", () => {
    expect(found.profiles).toEqual([
      { network: "devto", url: "https://dev.to/tidenotes" },
      { network: "github", url: "https://github.com/tidenotes" },
      { network: "hashnode", url: "https://tidenotes.hashnode.dev" },
      { network: "website", url: "https://tidenotes.dev" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// A plain HTML page: mailto, social links, canonical URL, a Twitter card and a CV link.

const htmlPage = `<!doctype html>
<html lang="en">
<head>
  <title>Ada Quill, engineer</title>
  <link rel="canonical" href="https://adaquill.net/">
  <meta property="og:url" content="https://adaquill.net/">
  <meta name="twitter:creator" content="@adaquill">
  <link rel="alternate" type="application/rss+xml" href="https://adaquill.net/feed.xml">
</head>
<body>
  <img src="/img/logo@2x.png" alt="">
  <p>Write to <a href="mailto:Hello@AdaQuill.net">hello@adaquill.net</a>.</p>
  <ul>
    <li><a href="https://github.com/adaquill">GitHub</a></li>
    <li><a href="https://www.linkedin.com/in/ada-quill/">LinkedIn</a></li>
    <li><a href="https://www.youtube.com/@adaquill">YouTube</a></li>
    <li><a href="https://fosstodon.org/@adaquill">Mastodon</a></li>
    <li><a href="https://stackoverflow.com/users/123456/ada-quill">Stack Overflow</a></li>
    <li><a href="https://leetcode.com/u/adaquill/">LeetCode</a></li>
    <li><a href="https://www.kaggle.com/adaquill">Kaggle</a></li>
    <li><a href="https://codepen.io/adaquill">CodePen</a></li>
    <li><a href="https://dribbble.com/adaquill">Dribbble</a></li>
    <li><a href="https://www.behance.net/adaquill">Behance</a></li>
    <li><a href="https://www.instagram.com/adaquill/?hl=en">Instagram</a></li>
    <li><a href="https://bsky.app/profile/adaquill.bsky.social">Bluesky</a></li>
  </ul>
  <a href="https://adaquill.net/files/Ada-Quill-CV.pdf">Download my CV</a>
  <p>A post I liked: <a href="https://x.com/someone_else/status/1790000000000000000">tweet</a></p>
  <form data-from="no-reply@adaquill.net" data-help="your-email@example.com"></form>
</body>
</html>`;

describe("discover on a plain HTML site", () => {
  const found = fromTexts(htmlPage);

  it("finds every profile link once, the site last", () => {
    // Links are read before @handles, so the Twitter card's handle comes after them.
    expect(found.profiles).toEqual([
      { network: "github", url: "https://github.com/adaquill" },
      { network: "linkedin", url: "https://www.linkedin.com/in/ada-quill" },
      { network: "youtube", url: "https://www.youtube.com/@adaquill" },
      { network: "mastodon", url: "https://fosstodon.org/@adaquill" },
      { network: "stackoverflow", url: "https://stackoverflow.com/users/123456/ada-quill" },
      { network: "leetcode", url: "https://leetcode.com/u/adaquill" },
      { network: "kaggle", url: "https://www.kaggle.com/adaquill" },
      { network: "codepen", url: "https://codepen.io/adaquill" },
      { network: "dribbble", url: "https://dribbble.com/adaquill" },
      { network: "behance", url: "https://www.behance.net/adaquill" },
      { network: "instagram", url: "https://www.instagram.com/adaquill" },
      { network: "bluesky", url: "https://bsky.app/profile/adaquill.bsky.social" },
      { network: "x", url: "https://x.com/adaquill" },
      { network: "website", url: "https://adaquill.net" },
    ]);
  });

  it("keeps the real email and drops images, no-reply and placeholder addresses", () => {
    expect(found.emails).toEqual(["hello@adaquill.net"]);
  });

  it("finds the site, its feed and the CV", () => {
    expect(found.siteUrls).toEqual(["https://adaquill.net"]);
    expect(found.feeds).toEqual(["https://adaquill.net/feed.xml"]);
    expect(found.documentUrls).toEqual(["https://adaquill.net/files/Ada-Quill-CV.pdf"]);
  });

  it("does not take a tweet by someone else as a profile", () => {
    expect(found.profiles.some((link) => link.url.includes("someone_else"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Env values alone: the site's code reads everything from env.

describe("discover from public env values alone", () => {
  const publicEnv = {
    NEXT_PUBLIC_TWITTER_HANDLE: "@octotweets",
    NEXT_PUBLIC_GITHUB_USERNAME: "octo-env",
    NEXT_PUBLIC_MEDIUM_USERNAME: "@octowrites",
    NEXT_PUBLIC_DEVTO_USERNAME: "octodev",
    NEXT_PUBLIC_EMAIL: "Octo@Octo-Env.dev",
    NEXT_PUBLIC_RESUME_URL: "https://drive.google.com/open?id=1ZyXwVuTsRqPoNmLkJiHgFeDcBa98765",
    NEXT_PUBLIC_SITE_URL: "https://octo-env.dev/",
    NEXT_PUBLIC_BLOG_RSS: "https://octo-env.dev/api/posts?format=rss",
    NEXT_PUBLIC_API_URL: "https://backend.octo-env.dev",
    NEXT_PUBLIC_SHOW_GITHUB: "true",
  };
  const found = discover({ texts: [], publicEnv });

  it("reads usernames from env names that say what they are", () => {
    expect(found.githubUsers).toEqual(["octo-env"]);
    expect(found.profiles).toEqual([
      { network: "devto", url: "https://dev.to/octodev" },
      { network: "github", url: "https://github.com/octo-env" },
      { network: "medium", url: "https://medium.com/@octowrites" },
      { network: "x", url: "https://x.com/octotweets" },
      { network: "website", url: "https://octo-env.dev" },
    ]);
  });

  it("turns usernames and RSS env values into feeds", () => {
    expect(found.feeds).toEqual([
      "https://octo-env.dev/api/posts?format=rss",
      "https://dev.to/feed/octodev",
      "https://medium.com/feed/@octowrites",
    ]);
  });

  it("reads the email, the resume and the site, but not the API URL", () => {
    expect(found.emails).toEqual(["octo@octo-env.dev"]);
    expect(found.documentUrls).toEqual([
      "https://drive.google.com/uc?export=download&id=1ZyXwVuTsRqPoNmLkJiHgFeDcBa98765",
    ]);
    expect(found.siteUrls).toEqual(["https://octo-env.dev"]);
  });

  it("works with other frameworks' prefixes and a bare domain", () => {
    const other = discover({
      texts: [],
      publicEnv: { VITE_GITHUB_USER: "vite-octo", PUBLIC_DOMAIN: "octo-domain.dev" },
    });
    expect(other.githubUsers).toEqual(["vite-octo"]);
    expect(other.siteUrls).toEqual(["https://octo-domain.dev"]);
  });

  it("gives the same result whatever order the env object is in", () => {
    const reversed = Object.fromEntries(Object.entries(publicEnv).reverse());
    expect(discover({ texts: [], publicEnv: reversed })).toEqual(found);
  });
});

// ---------------------------------------------------------------------------
// GitHub users

describe("GitHub user ranking", () => {
  it("ranks an env value over a profile link over repo links", () => {
    const found = discover({
      texts: [
        "https://github.com/repo-user/one https://github.com/repo-user/two https://github.com/repo-user/three",
        "Find me at https://github.com/profile-user.",
      ],
      publicEnv: { NEXT_PUBLIC_GITHUB_USER: "env-user" },
    });
    expect(found.githubUsers).toEqual(["env-user", "profile-user", "repo-user"]);
  });

  it("ranks a code default over a profile link", () => {
    const found = fromTexts(
      "https://github.com/someone-linked",
      'const user = import.meta.env.PUBLIC_GITHUB_HANDLE ?? "default-user";',
    );
    expect(found.githubUsers).toEqual(["default-user", "someone-linked"]);
  });

  it("ignores GitHub's own pages", () => {
    const found = fromTexts(
      [
        "https://github.com/features/actions",
        "https://github.com/sponsors/someone",
        "https://github.com/orgs/acme/people",
        "https://github.com/topics/rag",
        "https://github.com/marketplace",
        "https://github.com/settings/profile",
        "https://github.com/explore",
      ].join("\n"),
    );
    expect(found.githubUsers).toEqual([]);
  });

  it("ignores template placeholders", () => {
    const found = fromTexts(
      [
        "https://github.com/your-username",
        "https://github.com/username/repo https://github.com/username/other",
        "https://github.com/<user>",
        `const url = \`https://github.com/\${user}\`;`,
        "https://github.com/:owner",
        "https://github.com/your_github_handle",
      ].join("\n"),
    );
    expect(found.githubUsers).toEqual([]);
    expect(found.profiles).toEqual([]);
  });

  it("does not count pull requests and issues in other people's repos", () => {
    const found = fromTexts(
      "Merged: https://github.com/big-org/framework/pull/4211 and https://github.com/big-org/framework/issues/17",
    );
    expect(found.githubUsers).toEqual([]);
  });

  it("needs two different repos before trusting repo links alone", () => {
    expect(fromTexts("Built with https://github.com/kit-author/ui-kit.").githubUsers).toEqual([]);
    expect(
      fromTexts(
        "https://github.com/kit-author/ui-kit https://github.com/kit-author/ui-kit/tree/main/docs",
      ).githubUsers,
    ).toEqual([]);
    expect(
      fromTexts("Code: https://github.com/rowanq/tides and https://github.com/rowanq/charts.")
        .githubUsers,
    ).toEqual(["rowanq"]);
  });

  it("counts a GitHub Pages site and a stats card", () => {
    expect(
      fromTexts("https://rowanq.github.io and https://github.com/rowanq/tides").githubUsers,
    ).toEqual(["rowanq"]);
    expect(
      fromTexts(
        "![stats](https://github-readme-stats.vercel.app/api?username=statsuser&show_icons=true)",
      ).githubUsers,
    ).toEqual(["statsuser"]);
  });

  it("dedupes users case-insensitively and keeps the first spelling", () => {
    expect(fromTexts("https://github.com/RowanQ", "https://github.com/rowanq").githubUsers).toEqual(
      ["RowanQ"],
    );
  });
});

// ---------------------------------------------------------------------------
// Site URLs

describe("site URLs", () => {
  it("ranks env, then the orchestrator's hint, then package.json, then config in text", () => {
    const found = discover({
      texts: ['export const metadata = { metadataBase: new URL("https://config.dev") };'],
      publicEnv: { NEXT_PUBLIC_SITE_URL: "https://env.dev" },
      packageJson: { homepage: "https://home.dev" },
      hints: { siteUrl: "https://hint.dev" },
    });
    expect(found.siteUrls).toEqual([
      "https://env.dev",
      "https://hint.dev",
      "https://home.dev",
      "https://config.dev",
    ]);
  });

  it("reads the usual ways sites state their URL", () => {
    const cases = [
      'module.exports = { siteMetadata: { siteUrl: "https://gatsby-site.dev" } };',
      'baseURL = "https://hugo-site.dev/"',
      "export const alternates = { canonical: 'https://canonical-site.dev/about' };",
      '<meta property="og:url" content="https://og-site.dev/">',
      'const SITE_URL = "https://const-site.dev";',
      'baseURL: "https://hugo-yaml-site.dev/"',
    ];
    expect(cases.map((text) => fromTexts(text).siteUrls)).toEqual([
      ["https://gatsby-site.dev"],
      ["https://hugo-site.dev"],
      ["https://canonical-site.dev"],
      ["https://og-site.dev"],
      ["https://const-site.dev"],
      ["https://hugo-yaml-site.dev"],
    ]);
  });

  it("reduces to the origin and skips networks, APIs, hosting dashboards and localhost", () => {
    const found = fromTexts(
      [
        'site: "https://github.com/rowanq"',
        'siteUrl: "http://localhost:3000"',
        'baseURL: "https://api.chat-provider.io/v1"',
        'canonical: "https://vercel.com/rowanq"',
        'metadataBase: new URL("https://rowanq.vercel.app/blog")',
      ].join("\n"),
    );
    expect(found.siteUrls).toEqual(["https://rowanq.vercel.app"]);
  });

  it("treats www and the bare domain as one site", () => {
    expect(
      fromTexts('site: "https://www.rowanq.dev/"', 'siteUrl: "https://rowanq.dev"').siteUrls,
    ).toEqual(["https://www.rowanq.dev"]);
  });

  it("ignores per-deployment Vercel URLs, local env values and project URLs named weakly", () => {
    const found = discover({
      texts: [],
      publicEnv: {
        NEXT_PUBLIC_VERCEL_URL: "rowanq-git-main-abc123.vercel.app",
        NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
        NEXT_PUBLIC_TIDES_URL: "https://tides-app.dev",
        NEXT_PUBLIC_PORTFOLIO_SITE: "https://rowanq.dev",
      },
    });
    // A project's own URL is still a candidate, but ranks below the portfolio.
    expect(found.siteUrls).toEqual(["https://rowanq.dev", "https://tides-app.dev"]);
  });

  it("accepts a bare host as the hint", () => {
    expect(
      discover({ texts: [], publicEnv: {}, hints: { siteUrl: "rowanq.dev" } }).siteUrls,
    ).toEqual(["https://rowanq.dev"]);
  });
});

// ---------------------------------------------------------------------------
// Documents

describe("documents", () => {
  it("takes a Drive link only when resume words are near it", () => {
    const found = fromTexts(
      [
        "Resume: https://drive.google.com/file/d/1ResumeDriveFileId123456789/view?usp=sharing",
        "",
        "",
        "Lots of other words here, enough to move the next link away from the one above it.",
        "Demo video of the app: https://drive.google.com/file/d/1DemoVideoFileId123456789/view",
      ].join("\n"),
    );
    expect(found.documentUrls).toEqual([
      "https://drive.google.com/uc?export=download&id=1ResumeDriveFileId123456789",
    ]);
  });

  it("takes any .pdf or .docx link, ranking the resume first", () => {
    const found = fromTexts(
      "Paper: https://papers.example-uni.edu/tides-2024.pdf",
      "CV (https://www.dropbox.com/s/abc123/my-cv.docx?dl=0)",
    );
    expect(found.documentUrls).toEqual([
      "https://www.dropbox.com/s/abc123/my-cv.docx?dl=1",
      "https://papers.example-uni.edu/tides-2024.pdf",
    ]);
  });

  it("keeps at most ten", () => {
    const links = Array.from({ length: 12 }, (_, i) => `https://rowanq.dev/papers/p${i}.pdf`);
    expect(fromTexts(links.join("\n")).documentUrls).toHaveLength(10);
  });
});

// ---------------------------------------------------------------------------
// Emails and @handles

describe("emails", () => {
  it("drops placeholders, machine addresses and image names; dedupes by case", () => {
    const found = fromTexts(
      [
        "Contact: Rowan@RowanQ.dev or rowan@rowanq.dev",
        "you@example.com your-email@domain.com name@email.com test@test.com",
        "noreply@rowanq.dev no-reply@rowanq.dev do-not-reply@rowanq.dev",
        "abc123@o4505.ingest.sentry.io 12345+rowanq@users.noreply.github.com",
        "logo@2x.png icon@3x.webp git@github.com:rowanq/tides.git",
        "dev@localhost user@site.test",
        "Mastodon: @rowan@fosstodon.org",
      ].join("\n"),
    );
    expect(found.emails).toEqual(["rowan@rowanq.dev"]);
  });

  it("ranks the env email first, then package.json, then text", () => {
    const found = discover({
      texts: ["text@rowanq.dev"],
      publicEnv: { NEXT_PUBLIC_CONTACT_EMAIL: "env@rowanq.dev" },
      packageJson: { author: "Rowan Q <pkg@rowanq.dev> (https://rowanq.dev)" },
    });
    expect(found.emails).toEqual(["env@rowanq.dev", "pkg@rowanq.dev", "text@rowanq.dev"]);
  });
});

describe("@handles", () => {
  it("reads handles written next to a network name", () => {
    const found = fromTexts(
      [
        "Telegram: @rowan_tg",
        "Say hi @rowanx on Twitter.",
        "GitHub - @rowan-gh",
        "Medium (@rowanwrites)",
        "Fediverse: @rowan@hachyderm.io",
      ].join("\n"),
    );
    expect(found.profiles).toEqual([
      { network: "telegram", url: "https://t.me/rowan_tg" },
      { network: "github", url: "https://github.com/rowan-gh" },
      { network: "medium", url: "https://medium.com/@rowanwrites" },
      { network: "x", url: "https://x.com/rowanx" },
      { network: "mastodon", url: "https://hachyderm.io/@rowan" },
    ]);
    expect(found.feeds).toEqual(["https://medium.com/feed/@rowanwrites"]);
  });

  it("ignores handles with no network, CSS at-rules and unknown servers", () => {
    const found = fromTexts(
      "Rowan aka @rowanq",
      "@media (min-width: 640px) { .x { display: none } }",
      "@rowan@unknown-server.dev",
    );
    expect(found.profiles).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// package.json

describe("package.json", () => {
  it("reads the author's email and URL and the repository in its different forms", () => {
    const repositories: unknown[] = [
      "github:rowanq/site",
      "rowanq/site",
      { type: "git", url: "git+https://github.com/rowanq/site.git" },
      "git@github.com:rowanq/site.git",
    ];
    for (const repository of repositories) {
      const found = discover({
        texts: ["More code at https://github.com/rowanq/tides"],
        publicEnv: {},
        packageJson: { repository, author: { name: "Rowan Q", email: "rowan@rowanq.dev" } },
      });
      expect(found.githubUsers).toEqual(["rowanq"]);
      expect(found.emails).toEqual(["rowan@rowanq.dev"]);
    }
  });

  it("does not take a homepage on GitHub as the site", () => {
    const input: DiscoverInput = {
      texts: [],
      publicEnv: {},
      packageJson: { homepage: "https://github.com/rowanq/site#readme", author: 42 },
    };
    expect(discover(input).siteUrls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Determinism and edge cases

describe("discover overall", () => {
  it("returns empty lists for empty input", () => {
    expect(discover({ texts: [], publicEnv: {} })).toEqual({
      githubUsers: [],
      feeds: [],
      siteUrls: [],
      documentUrls: [],
      profiles: [],
      emails: [],
    });
  });

  it("is deterministic", () => {
    const input = { texts: [...nextTexts, astroPost, htmlPage], publicEnv: {} };
    expect(discover(input)).toEqual(discover(input));
  });

  it("finds scheme-less profile links but not lookalike domains", () => {
    const found = fromTexts("x.com/rowanx and netflix.com/browse and fedex.com/track");
    expect(found.profiles).toEqual([{ network: "x", url: "https://x.com/rowanx" }]);
  });
});

// ---------------------------------------------------------------------------
// Shapes found while reviewing: credentials, dead code defaults, proxies, reading lists,
// API clients, env names, placeholders and inputs that used to make a regex crawl.

describe("credentials in links", () => {
  it("never reads the user:password part of a URL as an email", () => {
    const found = fromTexts(
      'mongoose.connect("mongodb+srv://rowan:Sup3rS3cret@cluster0.ab1cd.mongodb.net/app");',
      "git clone https://rowanq:ghp_abcdefghijklmnop1234@github.com/rowanq/site.git",
      "const cache = 'redis://default:hunter2pass@redis-123.c1.cloud.redis-host.dev:6379';",
      "Write to rowan@rowanq.dev or mailto:hello@rowanq.dev",
    );
    expect(found.emails).toEqual(["rowan@rowanq.dev", "hello@rowanq.dev"]);
  });

  it("drops credentials from the links it returns", () => {
    const found = fromTexts(
      "Resume: https://rowan:hunter2@files.rowanq.dev/cv.pdf",
      "Feed: https://bot:pw@rowanq.dev/rss.xml",
    );
    expect(found.documentUrls).toEqual(["https://files.rowanq.dev/cv.pdf"]);
    expect(found.feeds).toEqual(["https://rowanq.dev/rss.xml"]);
    expect(normalizeUrl("https://rowan:hunter2@rowanq.dev/x")).toBe("https://rowanq.dev/x");
    expect(documentDownloadUrl("https://rowan:hunter2@rowanq.dev/cv.pdf")).toBe(
      "https://rowanq.dev/cv.pdf",
    );
  });
});

describe("code defaults after env values are filled in", () => {
  it("ignores a default that can no longer be used", () => {
    const source = `const resume = process.env.NEXT_PUBLIC_RESUME_LINK || "https://drive.google.com/file/d/1OldResumeFileId0123456789ab/view";
<a href={process.env.NEXT_PUBLIC_GITHUB_PROFILE || "https://github.com/old-handle"}>GitHub</a>
<a href={process.env.NEXT_PUBLIC_X_PROFILE ?? 'https://x.com/oldtweets'}>X</a>`;
    const publicEnv = {
      NEXT_PUBLIC_RESUME_LINK: "https://drive.google.com/file/d/1NewResumeFileId0123456789ab/view",
      NEXT_PUBLIC_GITHUB_PROFILE: "https://github.com/new-handle",
      NEXT_PUBLIC_X_PROFILE: "https://x.com/newtweets",
    };
    const found = discover({ texts: [fillEnv(source, publicEnv)], publicEnv });
    expect(found.documentUrls).toEqual([
      "https://drive.google.com/uc?export=download&id=1NewResumeFileId0123456789ab",
    ]);
    expect(found.githubUsers).toEqual(["new-handle"]);
    expect(found.profiles).toEqual([
      { network: "github", url: "https://github.com/new-handle" },
      { network: "x", url: "https://x.com/newtweets" },
    ]);
  });

  it("still reads a default after an empty string", () => {
    expect(fromTexts('const a = "" || "https://github.com/kept-user";').githubUsers).toEqual([
      "kept-user",
    ]);
  });
});

describe("links inside links", () => {
  it("finds a feed passed to an RSS-to-JSON proxy and a link behind a redirect", () => {
    const found = fromTexts(
      'fetch("https://api.rss2json.com/v1/api.json?rss_url=https://medium.com/feed/@rowanwrites")',
      "https://www.google.com/url?q=https%3A%2F%2Fdev.to%2Frowandev&sa=D",
    );
    expect(found.feeds).toEqual([
      "https://medium.com/feed/@rowanwrites",
      "https://dev.to/feed/rowandev",
    ]);
  });

  it("does not read a profile from another link's query, or from a toot", () => {
    const found = fromTexts(
      "https://rowanq.dev/go?to=x.com/stranger",
      "Loved this: https://fosstodon.org/@stranger/111222333444",
    );
    expect(found.profiles).toEqual([]);
  });
});

describe("blog posts", () => {
  it("rank below a link to a profile", () => {
    const found = fromTexts(
      "I enjoyed https://stranger.medium.com/tides-101-3f9a1c",
      '<a href="https://dev.to/rowandev">dev.to</a>',
    );
    expect(found.feeds).toEqual([
      "https://dev.to/feed/rowandev",
      "https://stranger.medium.com/feed",
    ]);
  });

  it("by several authors, as in a reading list, do not name the owner", () => {
    const reading = `export const reading = [
  { title: "Tides 101", url: "https://medium.com/@first-author/tides-101-3f9a1c" },
  { title: "Charts at sea", url: "https://second-author.medium.com/charts-at-sea-7d4e" },
];`;
    expect(fromTexts(reading).feeds).toEqual([]);
    const withProfile = fromTexts(reading, "https://medium.com/@rowanwrites");
    expect(withProfile.profiles).toEqual([
      { network: "medium", url: "https://medium.com/@rowanwrites" },
    ]);
    expect(withProfile.feeds).toEqual(["https://medium.com/feed/@rowanwrites"]);
  });

  it("keep the author most of them are by", () => {
    const found = fromTexts(
      "https://rowanq.medium.com/one-1a https://rowanq.medium.com/two-2b https://medium.com/@guest/three-3c",
    );
    expect(found.feeds).toEqual(["https://rowanq.medium.com/feed"]);
  });
});

describe("site URLs from code", () => {
  it("does not take an API's base URL as the site", () => {
    const found = fromTexts(
      'const api = axios.create({\n  baseURL: "https://dummyjson.com",\n});',
      'const client = new OpenAI({ baseURL: "https://openrouter.ai/api/v1" });',
      'const BASE_URL = "https://pokeapi.co/api/v2";',
      'const POKE = { siteUrl: "https://pokeapi.co" };',
      'export const baseUrl = "https://rowanq.dev";',
    );
    expect(found.siteUrls).toEqual(["https://rowanq.dev"]);
  });

  it("reads head tags whatever the order of their attributes", () => {
    const found = fromTexts(`<link href="https://rowan-site.dev/" rel="canonical">
<meta content="https://rowan-site.dev/about" property="og:url">
<meta content="@rowanx" name="twitter:creator">
<link rel="canonical" href="/relative/path">`);
    expect(found.siteUrls).toEqual(["https://rowan-site.dev"]);
    expect(found.profiles).toEqual([
      { network: "x", url: "https://x.com/rowanx" },
      { network: "website", url: "https://rowan-site.dev" },
    ]);
  });

  it("ranks a site named only by a weak env name below the site's own config", () => {
    const found = discover({
      texts: ['export const metadata = { metadataBase: new URL("https://rowanq.dev") };'],
      publicEnv: { NEXT_PUBLIC_CALENDLY_URL: "https://booking-rowan.dev/rowanq" },
    });
    expect(found.siteUrls).toEqual(["https://rowanq.dev", "https://booking-rowan.dev"]);
  });
});

describe("env names", () => {
  it("read a bare value as a username only when the name is about an account", () => {
    const found = discover({
      texts: [],
      publicEnv: {
        NEXT_PUBLIC_YOUTUBE_VIDEO_ID: "dQw4w9WgXcQ",
        NEXT_PUBLIC_TWITTER_CARD: "summary",
        NEXT_PUBLIC_X_AXIS_LABEL: "Time",
        NEXT_PUBLIC_GITHUB_REPO: "portfolio",
        NEXT_PUBLIC_SOCIAL_X: "rowanx",
        NEXT_PUBLIC_MEDIUM: "rowanwrites",
        NEXT_PUBLIC_YOUTUBE_HANDLE: "@rowanvideos",
      },
    });
    expect(found.profiles).toEqual([
      { network: "medium", url: "https://medium.com/@rowanwrites" },
      { network: "x", url: "https://x.com/rowanx" },
      { network: "youtube", url: "https://www.youtube.com/@rowanvideos" },
    ]);
    expect(found.githubUsers).toEqual([]);
  });
});

describe("placeholders", () => {
  it("ignores more of the ones templates ship with", () => {
    const found = fromTexts(
      "https://www.linkedin.com/in/your-linkedin https://instagram.com/your_instagram",
      "https://github.com/octocat https://github.com/octocat/Hello-World https://github.com/octocat/Spoon-Knife",
      "example@gmail.com your.name@gmail.com hello@example.io avatar@2x.pdf",
    );
    expect(found.profiles).toEqual([]);
    expect(found.githubUsers).toEqual([]);
    expect(found.emails).toEqual([]);
  });
});

describe("documents near other links", () => {
  it("gives a resume label to the nearest link only", () => {
    const found =
      fromTexts(`<a href="https://drive.google.com/file/d/1ResumeDriveFileId123456789/view">Resume</a>
<a href="https://drive.google.com/file/d/1DemoVideoFileId123456789/view">Demo video</a>`);
    expect(found.documentUrls).toEqual([
      "https://drive.google.com/uc?export=download&id=1ResumeDriveFileId123456789",
    ]);
  });
});

describe("feeds", () => {
  it("dedupes a feed linked with and without www", () => {
    expect(
      fromTexts("https://www.rowanq.dev/rss.xml and https://rowanq.dev/rss.xml").feeds,
    ).toEqual(["https://www.rowanq.dev/rss.xml"]);
  });
});

describe("large inputs", () => {
  it("stays fast on long runs of spaces and on unclosed tags", () => {
    const started = performance.now();
    fromTexts(
      `GitHub${" ".repeat(60_000)}.`,
      `<meta ${'name="twitter:site" '.repeat(20_000)}`,
      `<link ${'rel="canonical" '.repeat(20_000)}`,
      `<meta ${"a".repeat(60_000)}>`,
    );
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

// ---------------------------------------------------------------------------
// Exported helpers

describe("documentDownloadUrl", () => {
  it("turns Google Drive file links into direct downloads", () => {
    const direct = "https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOpQrStUv";
    expect(
      documentDownloadUrl(
        "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view?usp=sharing",
      ),
    ).toBe(direct);
    expect(documentDownloadUrl("https://drive.google.com/file/u/0/d/1AbCdEfGhIjKlMnOpQrStUv")).toBe(
      direct,
    );
    expect(documentDownloadUrl("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUv")).toBe(
      direct,
    );
    expect(documentDownloadUrl("https://drive.google.com/uc?id=1AbCdEfGhIjKlMnOpQrStUv")).toBe(
      direct,
    );
    expect(
      documentDownloadUrl(
        "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUv&export=download",
      ),
    ).toBe(direct);
  });

  it("exports Google Docs as .docx", () => {
    const id = "1DocAbCdEfGhIjKlMnOpQrStUvWxYz0123456789ab";
    expect(documentDownloadUrl(`https://docs.google.com/document/d/${id}/edit?usp=sharing`)).toBe(
      `https://docs.google.com/document/d/${id}/export?format=docx`,
    );
  });

  it("asks Dropbox for the file itself", () => {
    expect(documentDownloadUrl("https://www.dropbox.com/s/abc123/cv.pdf?dl=0")).toBe(
      "https://www.dropbox.com/s/abc123/cv.pdf?dl=1",
    );
    expect(documentDownloadUrl("https://www.dropbox.com/scl/fi/xyz/cv.pdf?rlkey=k1&dl=0")).toBe(
      "https://www.dropbox.com/scl/fi/xyz/cv.pdf?rlkey=k1&dl=1",
    );
  });

  it("keeps direct links and turns GitHub file pages into raw files", () => {
    expect(documentDownloadUrl("https://rowanq.dev/cv.pdf#page=2")).toBe(
      "https://rowanq.dev/cv.pdf",
    );
    expect(documentDownloadUrl("https://cdn.rowanq.dev/Resume.DOCX")).toBe(
      "https://cdn.rowanq.dev/Resume.DOCX",
    );
    expect(documentDownloadUrl("https://github.com/rowanq/cv/blob/main/resume.pdf")).toBe(
      "https://github.com/rowanq/cv/raw/main/resume.pdf",
    );
  });

  it("returns null for anything else", () => {
    expect(
      documentDownloadUrl("https://drive.google.com/drive/folders/1FolderIdAbCdEfGh"),
    ).toBeNull();
    expect(
      documentDownloadUrl("https://docs.google.com/document/d/e/2PACX-1vPublished/pub"),
    ).toBeNull();
    expect(documentDownloadUrl("https://drive.google.com/file/d/YOUR_FILE_ID/view")).toBeNull();
    expect(
      documentDownloadUrl("https://drive.google.com/file/d/FILE_ID_GOES_HERE/view"),
    ).toBeNull();
    expect(documentDownloadUrl("https://drive.google.com/file/d/abc123/view")).toBeNull();
    expect(documentDownloadUrl("https://www.dropbox.com/sh/folder123/AAA?dl=0")).toBeNull();
    expect(documentDownloadUrl("https://rowanq.dev/about")).toBeNull();
    expect(documentDownloadUrl("not a url")).toBeNull();
  });
});

describe("feedUrlsForProfile", () => {
  it("knows each blog network's feed URL", () => {
    const feeds = (network: string, url: string) => feedUrlsForProfile({ network, url });
    expect(feeds("medium", "https://medium.com/@rowan")).toEqual([
      "https://medium.com/feed/@rowan",
    ]);
    expect(feeds("medium", "https://rowan.medium.com")).toEqual(["https://rowan.medium.com/feed"]);
    expect(feeds("medium", "https://blog.rowanq.dev")).toEqual(["https://blog.rowanq.dev/feed"]);
    expect(feeds("devto", "https://dev.to/rowan")).toEqual(["https://dev.to/feed/rowan"]);
    expect(feeds("hashnode", "https://rowan.hashnode.dev")).toEqual([
      "https://rowan.hashnode.dev/rss.xml",
    ]);
    expect(feeds("substack", "https://rowan.substack.com")).toEqual([
      "https://rowan.substack.com/feed",
    ]);
  });

  it("returns nothing for networks without a feed", () => {
    expect(feedUrlsForProfile({ network: "github", url: "https://github.com/rowan" })).toEqual([]);
    expect(feedUrlsForProfile({ network: "hashnode", url: "https://hashnode.com/@rowan" })).toEqual(
      [],
    );
    expect(feedUrlsForProfile({ network: "medium", url: "not a url" })).toEqual([]);
  });
});

describe("normalizeUrl", () => {
  it("canonicalizes a URL for comparing", () => {
    expect(normalizeUrl("HTTPS://WWW.RowanQ.dev/Blog/#top")).toBe("https://www.rowanq.dev/Blog");
    expect(normalizeUrl("https://rowanq.dev/")).toBe("https://rowanq.dev");
    expect(normalizeUrl("https://rowanq.dev/post?utm_source=x&id=7&ref=home")).toBe(
      "https://rowanq.dev/post?id=7",
    );
  });

  it("drops punctuation picked up from prose", () => {
    expect(normalizeUrl("https://rowanq.dev/about.")).toBe("https://rowanq.dev/about");
    expect(normalizeUrl("https://rowanq.dev/about),")).toBe("https://rowanq.dev/about");
    expect(normalizeUrl("https://en.wikipedia.org/wiki/Tide_(disambiguation)")).toBe(
      "https://en.wikipedia.org/wiki/Tide_(disambiguation)",
    );
  });

  it("returns text that is not a URL trimmed", () => {
    expect(normalizeUrl("  not a url  ")).toBe("not a url");
  });
});
