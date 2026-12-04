// Tests for the remote sources of `learn`: GitHub (profile, repositories, READMEs, merged
// pull requests), RSS and Atom feeds as Medium, dev.to, Hashnode, Substack and Jekyll write
// them, crawls of three kinds of live site (a Next.js app with a sitemap, a hand-written
// HTML site without one, an Astro site under a GitHub Pages path), and documents such as a
// resume on Google Drive. A stub fetch answers every request: nothing touches the network.
// Every person, site and repository here is fictional.
import { readFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  collectDocument,
  collectFeed,
  collectGitHub,
  crawlSite,
  parseFeed,
  USER_AGENT,
} from "../src/learn/remote";
import type { Fetch, MaterialDoc } from "../src/learn/types";

// ---------------------------------------------------------------------------
// A stub fetch: canned responses by exact URL, 404 for anything else.

interface Canned {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  /** The URL after redirects, as Response.url reports it. */
  url?: string;
  /** Answer late, to scramble the order responses arrive in. */
  delayMs?: number;
}

type Route = string | Canned | ((init?: RequestInit) => Promise<Response>);

interface Call {
  url: string;
  headers: Headers;
}

function respond(canned: Canned): Response {
  const response = new Response(canned.body ?? "", {
    status: canned.status ?? 200,
    headers: canned.headers,
  });
  if (canned.url) Object.defineProperty(response, "url", { value: canned.url });
  return response;
}

function stubFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, headers: new Headers(init?.headers) });
    const route = routes[url];
    if (route === undefined) return new Response("Not found", { status: 404 });
    if (typeof route === "function") return route(init);
    const canned = typeof route === "string" ? { body: route } : route;
    if (canned.delayMs) await new Promise((resolve) => setTimeout(resolve, canned.delayMs));
    return respond(canned);
  };
  return { fetch, calls, urls: () => calls.map((call) => call.url) };
}

/** A fetch that never answers until the request's signal aborts it (a timeout). */
const hang = (init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });

function fixture(path: string): string {
  return readFileSync(new URL(`./fixtures/learn/remote/${path}`, import.meta.url), "utf8");
}

const byId = (docs: MaterialDoc[], id: string) => docs.find((doc) => doc.id === id);
const ids = (docs: MaterialDoc[]) => docs.map((doc) => doc.id);

// ---------------------------------------------------------------------------
// GitHub

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com/miraokafor";
const REPOS_URL = `${API}/users/miraokafor/repos?per_page=100&sort=pushed`;
const SEARCH_URL = `${API}/search/issues?q=author:miraokafor+type:pr+is:merged+-user:miraokafor&per_page=50&sort=created`;

function json(body: unknown, headers: Record<string, string> = {}): Canned {
  return {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-ratelimit-remaining": "55",
      ...headers,
    },
  };
}

function gitHubRoutes(overrides: Record<string, Route> = {}): Record<string, Route> {
  return {
    [`${API}/users/miraokafor`]: json(fixture("github/user.json")),
    [REPOS_URL]: json(fixture("github/repos.json")),
    [`${RAW}/tidewatch/HEAD/README.md`]: fixture("github/readme-tidewatch.md"),
    [`${RAW}/inkwell/HEAD/readme.md`]: fixture("github/readme-inkwell.md"),
    [`${RAW}/old-blog/HEAD/README.md`]: fixture("github/readme-old-blog.md"),
    [`${RAW}/miraokafor/HEAD/README.md`]: fixture("github/readme-profile.md"),
    [SEARCH_URL]: json(fixture("github/search-prs.json")),
    ...overrides,
  };
}

describe("collectGitHub", () => {
  it("reads the profile, the profile README, each repository and merged pull requests", async () => {
    const { fetch } = stubFetch(gitHubRoutes());
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    expect(warnings).toEqual([]);
    // Repositories by stars, then name: inkwell and tidewatch tie at 128 stars.
    expect(ids(docs)).toEqual([
      "github:profile",
      "github:readme",
      "github:repo:inkwell",
      "github:repo:tidewatch",
      "github:repo:dotfiles",
      "github:repo:old-blog",
      "github:contributions",
    ]);
    expect(docs.every((doc) => doc.kind === "github")).toBe(true);
    expect(byId(docs, "github:profile")).toEqual({
      id: "github:profile",
      kind: "github",
      title: "GitHub profile",
      url: "https://github.com/miraokafor",
      text: [
        "GitHub profile: miraokafor (https://github.com/miraokafor)",
        "Name: Mira Okafor",
        "Bio: Full-stack developer. I build calm, offline-first tools for the web.",
        "Company: @harborlabs",
        "Location: Porto, Portugal",
        "Website: https://mira-okafor.dev",
        "X (Twitter): @miraokafor_dev (https://x.com/miraokafor_dev)",
        "Available for hire: yes",
        "On GitHub since: 2016",
      ].join("\n"),
    });
  });

  it("describes each repository with its facts and README", async () => {
    const { fetch } = stubFetch(gitHubRoutes());
    const { docs } = await collectGitHub("miraokafor", { fetch });
    const tidewatch = byId(docs, "github:repo:tidewatch");
    expect(tidewatch?.title).toBe("GitHub repo tidewatch");
    expect(tidewatch?.url).toBe("https://github.com/miraokafor/tidewatch");
    expect(tidewatch?.text).toMatch(
      new RegExp(
        [
          "^GitHub repository miraokafor/tidewatch \\(https://github.com/miraokafor/tidewatch\\)",
          "Description: Tide charts for sailors that keep working offline\\.",
          "Language: TypeScript",
          "Topics: nextjs, offline-first, pwa, tides",
          "Website: https://tidewatch\\.app",
          "Created: 2023",
          "",
          "README:",
          "",
        ].join("\n"),
      ),
    );
    expect(tidewatch?.text).toContain(
      "Tide predictions for 1,200 harbours, cached for offline use",
    );
    expect(tidewatch?.text).toContain("Harmonic constants for each harbour are bundled");

    // An empty homepage and a missing description are left out; archived is said.
    expect(byId(docs, "github:repo:inkwell")?.text).not.toContain("Website:");
    expect(byId(docs, "github:repo:dotfiles")?.text).toBe(
      [
        "GitHub repository miraokafor/dotfiles (https://github.com/miraokafor/dotfiles)",
        "Language: Shell",
        "Created: 2017",
      ].join("\n"),
    );
    expect(byId(docs, "github:repo:old-blog")?.text).toContain("Archived: yes (read-only)");
  });

  it("cleans READMEs: no badges, images, HTML or code samples", async () => {
    const { fetch } = stubFetch(gitHubRoutes());
    const { docs } = await collectGitHub("miraokafor", { fetch });
    const text = byId(docs, "github:repo:tidewatch")?.text ?? "";
    for (const noise of [
      "shields.io",
      "badge.svg",
      "<",
      "screenshot",
      "pnpm install",
      "predict(",
    ]) {
      expect(text).not.toContain(noise);
    }
    expect(text).toContain("# Tidewatch");
    expect(text).toContain("Built with Next.js, IndexedDB and a service worker");
  });

  it("tries readme.md after README.md; a repository without one is still described", async () => {
    const { fetch, urls } = stubFetch(gitHubRoutes());
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:repo:inkwell")?.text).toContain("Live preview in a split pane");
    expect(urls()).toContain(`${RAW}/dotfiles/HEAD/readme.md`);
    expect(byId(docs, "github:repo:dotfiles")?.text).not.toContain("README");
    expect(warnings).toEqual([]); // a missing README is normal
  });

  it("skips forks and turns the profile repository into the profile README", async () => {
    const { fetch, urls } = stubFetch(gitHubRoutes());
    const { docs } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:repo:react")).toBeUndefined();
    expect(byId(docs, "github:repo:miraokafor")).toBeUndefined();
    expect(urls().some((url) => url.includes("/react/"))).toBe(false);

    const readme = byId(docs, "github:readme");
    expect(readme).toMatchObject({
      title: "GitHub profile README",
      url: "https://github.com/miraokafor/miraokafor",
    });
    expect(readme?.text).toContain("I'm a full-stack developer in Porto.");
    expect(readme?.text).toContain(
      "Working on Tidewatch (https://github.com/miraokafor/tidewatch)",
    );
  });

  it("keeps the skills that profile README badges stand for, and drops stats cards", async () => {
    const { fetch } = stubFetch(gitHubRoutes());
    const { docs } = await collectGitHub("miraokafor", { fetch });
    const text = byId(docs, "github:readme")?.text ?? "";
    // From alt texts, from a shields.io label when the alt text is generic, from skillicons.
    for (const skill of ["TypeScript", "Next.js", "Tailwind CSS", "Rust", "PostgreSQL"]) {
      expect(text).toContain(skill);
    }
    expect(text).toContain("docker, figma, linux");
    for (const noise of [
      "stats",
      "Profile views",
      "komarev",
      "shields.io",
      "updated by a GitHub",
    ]) {
      expect(text).not.toContain(noise);
    }
  });

  it("keeps skills whose names hold words like 'graph', and drops activity cards", async () => {
    // As the popular profile README generator writes skill icons: devicon images, lowercase alts.
    const readme = [
      "### Skills",
      '<a href="https://graphql.org" target="_blank" rel="noreferrer"><img src="https://raw.githubusercontent.com/devicons/devicon/master/icons/graphql/graphql-plain.svg" alt="graphql" width="40" height="40"/></a>',
      "![Photography](https://img.shields.io/badge/Photography-333333?logo=camera)",
      '<img src="https://cdn.example/icons/typography.svg" alt="Typography">',
      '<img src="https://github-readme-activity-graph.vercel.app/graph?username=miraokafor" alt="Activity graph">',
      '<img src="https://github-readme-streak-stats.herokuapp.com/?user=miraokafor" alt="GitHub Streak">',
    ].join("\n");
    const { fetch } = stubFetch(gitHubRoutes({ [`${RAW}/miraokafor/HEAD/README.md`]: readme }));
    const { docs } = await collectGitHub("miraokafor", { fetch });
    const text = byId(docs, "github:readme")?.text ?? "";
    for (const skill of ["graphql", "Photography", "Typography"]) expect(text).toContain(skill);
    for (const noise of ["Activity", "Streak"]) expect(text).not.toContain(noise);
  });

  it("keeps where a linked profile badge points, but not a skill's home page", async () => {
    const readme = [
      "Find me here:",
      "[![LinkedIn](https://img.shields.io/badge/LinkedIn-0A66C2?logo=linkedin&logoColor=white)](https://www.linkedin.com/in/mira-okafor)",
      '<a href="https://twitter.com/miraokafordev" target="blank"><img align="center" src="https://raw.githubusercontent.com/rahuldkjain/github-profile-readme-generator/master/src/images/icons/Social/twitter.svg" alt="miraokafordev" height="30" width="40" /></a>',
      '<a href="https://www.typescriptlang.org/"><img src="https://raw.githubusercontent.com/devicons/devicon/master/icons/typescript/typescript-original.svg" alt="typescript"/></a>',
    ].join("\n");
    const { fetch } = stubFetch(gitHubRoutes({ [`${RAW}/miraokafor/HEAD/README.md`]: readme }));
    const { docs } = await collectGitHub("miraokafor", { fetch });
    const text = byId(docs, "github:readme")?.text ?? "";
    expect(text).toContain("LinkedIn (https://www.linkedin.com/in/mira-okafor)");
    expect(text).toContain("miraokafordev (https://twitter.com/miraokafordev)");
    expect(text).toContain("typescript");
    expect(text).not.toContain("typescriptlang.org");
  });

  it("leaves out README sections that a GitHub Action rewrites on a schedule", async () => {
    // WakaTime and recent-activity actions rewrite these blocks every few hours.
    const readme = (hours: string, issue: string) =>
      [
        "I'm a full-stack developer in Porto.",
        "<!--START_SECTION:waka-->",
        `TypeScript   ${hours}   ██████░░░░   45.20 %`,
        "<!--END_SECTION:waka-->",
        "<!--RECENT_ACTIVITY:start-->",
        `1. 🗣 Commented on ${issue} in lumen-ui/lumen`,
        "<!--RECENT_ACTIVITY:end-->",
        "Thanks for visiting!",
      ].join("\n");
    const run = (hours: string, issue: string) =>
      collectGitHub("miraokafor", {
        fetch: stubFetch(
          gitHubRoutes({ [`${RAW}/miraokafor/HEAD/README.md`]: readme(hours, issue) }),
        ).fetch,
      });
    const first = await run("12 hrs 3 mins", "#12");
    const text = byId(first.docs, "github:readme")?.text ?? "";
    expect(text).toContain("full-stack developer in Porto");
    expect(text).toContain("Thanks for visiting!");
    expect(text).not.toContain("hrs");
    expect(text).not.toContain("Commented");
    expect(await run("13 hrs 41 mins", "#15")).toEqual(first);
  });

  it("still tries the profile README when the repository list is cut off at 100", async () => {
    // Only the 100 most recently pushed repositories come back; the profile one may be older.
    const repos = Array.from({ length: 100 }, (_, index) => ({
      name: `repo-${String(index).padStart(3, "0")}`,
      html_url: `https://github.com/miraokafor/repo-${String(index).padStart(3, "0")}`,
      fork: false,
    }));
    const { fetch } = stubFetch(gitHubRoutes({ [REPOS_URL]: json(repos) }));
    const { docs } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:readme")?.text).toContain("I'm a full-stack developer in Porto.");
  });

  it("finds a README named Readme.md", async () => {
    const { fetch } = stubFetch(
      gitHubRoutes({
        [`${RAW}/dotfiles/HEAD/Readme.md`]: "# Dotfiles\n\nMy shell setup for macOS.",
      }),
    );
    const { docs } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:repo:dotfiles")?.text).toContain("My shell setup for macOS.");
  });

  it("lists merged pull requests to other people's repositories, grouped by repository", async () => {
    const { fetch } = stubFetch(gitHubRoutes());
    const { docs } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:contributions")).toEqual({
      id: "github:contributions",
      kind: "github",
      title: "Open-source contributions",
      text: [
        "Pull requests by miraokafor merged into other people's repositories on GitHub:",
        "- harbor-db/harbor — Add Portuguese translation of the docs (https://github.com/harbor-db/harbor/pull/88, 2024)",
        "- lumen-ui/lumen — Fix tooltip flicker on Safari (https://github.com/lumen-ui/lumen/pull/412, 2025)",
        "- lumen-ui/lumen — Docs: clarify how the offline cache expires (https://github.com/lumen-ui/lumen/pull/301, 2023)",
      ].join("\n"),
    });
  });

  it("has no contributions doc when there are no merged pull requests", async () => {
    const empty = json({ total_count: 0, incomplete_results: false, items: [] });
    const { fetch } = stubFetch(gitHubRoutes({ [SEARCH_URL]: empty }));
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:contributions")).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it("keeps star counts, fork counts and push dates out of the text", async () => {
    const { fetch } = stubFetch(gitHubRoutes());
    const first = await collectGitHub("miraokafor", { fetch });
    const text = first.docs.map((doc) => doc.text).join("\n");
    for (const volatile of ["128", "812", "followers", "stars", "2026-11-29", "pushed", "forks"]) {
      expect(text).not.toContain(volatile);
    }

    // A day later: more stars and followers, new pushes. The material is the same.
    const repos = JSON.parse(fixture("github/repos.json")) as Record<string, unknown>[];
    const busier = repos.map((repo) => ({
      ...repo,
      stargazers_count: Number(repo.stargazers_count) + 5,
      forks_count: 99,
      pushed_at: "2026-12-04T12:00:00Z",
      updated_at: "2026-12-04T12:00:00Z",
    }));
    const user = { ...JSON.parse(fixture("github/user.json")), followers: 900, public_repos: 38 };
    const later = stubFetch(
      gitHubRoutes({
        [`${API}/users/miraokafor`]: json(user),
        [REPOS_URL]: json([...busier].reverse()),
      }),
    );
    expect(await collectGitHub("miraokafor", { fetch: later.fetch })).toEqual(first);
  });

  it("gives the same docs on every run, however the responses are timed", async () => {
    const quick = await collectGitHub("miraokafor", { fetch: stubFetch(gitHubRoutes()).fetch });
    const routes = gitHubRoutes();
    for (const [url, route] of Object.entries(routes)) {
      const canned = typeof route === "string" ? { body: route } : route;
      if (typeof canned === "object") routes[url] = { ...canned, delayMs: 40 - url.length / 4 };
    }
    const slow = await collectGitHub("miraokafor", { fetch: stubFetch(routes).fetch });
    expect(slow).toEqual(quick);
  });

  it("reads READMEs of the 12 most starred repositories only", async () => {
    const repos = Array.from({ length: 15 }, (_, index) => ({
      name: `repo-${String(index).padStart(2, "0")}`,
      html_url: `https://github.com/miraokafor/repo-${String(index).padStart(2, "0")}`,
      description: `Repository number ${index}`,
      fork: false,
      stargazers_count: index,
    }));
    const { fetch, urls } = stubFetch(gitHubRoutes({ [REPOS_URL]: json(repos) }));
    const { docs } = await collectGitHub("miraokafor", { fetch });
    expect(ids(docs).filter((id) => id.startsWith("github:repo:"))).toEqual(
      repos.map((repo) => `github:repo:${repo.name}`).reverse(),
    );
    const readmeRepos = new Set(
      urls()
        .filter((url) => url.startsWith(RAW) && !url.includes("/miraokafor/HEAD/"))
        .map((url) => url.split("/")[4]),
    );
    expect([...readmeRepos].sort()).toEqual(
      repos
        .slice(3)
        .map((repo) => repo.name)
        .sort(),
    );
  });

  it("sends the token only to api.github.com, and the User-Agent everywhere", async () => {
    const { fetch, calls } = stubFetch(gitHubRoutes());
    await collectGitHub("miraokafor", { fetch, githubToken: "ghp_secret123" });
    for (const call of calls) {
      expect(call.headers.get("user-agent")).toBe(USER_AGENT);
      const toApi = call.url.startsWith(`${API}/`);
      expect(call.headers.get("authorization")).toBe(toApi ? "Bearer ghp_secret123" : null);
    }
    expect(calls.some((call) => call.url.startsWith("https://raw.githubusercontent.com/"))).toBe(
      true,
    );
  });

  it("sends no Authorization header without a token", async () => {
    const { fetch, calls } = stubFetch(gitHubRoutes());
    await collectGitHub("miraokafor", { fetch });
    expect(calls.every((call) => !call.headers.has("authorization"))).toBe(true);
  });

  it("warns once when GitHub refuses requests, and returns what it has", async () => {
    const refused: Canned = {
      status: 403,
      body: '{"message":"API rate limit exceeded for 203.0.113.7."}',
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1764860000" },
    };
    const { fetch, urls } = stubFetch(gitHubRoutes({ [REPOS_URL]: refused }));
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    // Without the repository list the profile README is tried anyway: raw files are not rate limited.
    expect(ids(docs)).toEqual(["github:profile", "github:readme"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.source).toBe("github:miraokafor");
    expect(warnings[0]?.message).toMatch(/rate limit.*HTTP 403/);
    expect(urls()).not.toContain(SEARCH_URL);
  });

  it("stops calling the API after a response that used the last request", async () => {
    const lastOne = json(fixture("github/user.json"), { "x-ratelimit-remaining": "0" });
    const { fetch, urls } = stubFetch(gitHubRoutes({ [`${API}/users/miraokafor`]: lastOne }));
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    expect(ids(docs)).toEqual(["github:profile", "github:readme"]);
    expect(urls().filter((url) => url.startsWith(API))).toEqual([`${API}/users/miraokafor`]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toMatch(/rate limit.*no requests left/);
  });

  it("keeps everything else when only the search is rate limited (HTTP 429)", async () => {
    const { fetch } = stubFetch(gitHubRoutes({ [SEARCH_URL]: { status: 429 } }));
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    expect(docs).toHaveLength(6);
    expect(byId(docs, "github:contributions")).toBeUndefined();
    expect(warnings.map((warning) => warning.message)).toEqual([
      expect.stringMatching(/rate limit.*HTTP 429/),
    ]);
  });

  it("warns about a user that does not exist", async () => {
    const { fetch } = stubFetch({});
    expect(await collectGitHub("no-such-person", { fetch })).toEqual({
      docs: [],
      warnings: [
        {
          source: "github:no-such-person",
          message: 'There is no GitHub user named "no-such-person"',
        },
      ],
    });
  });

  it("refuses a value that is not a username, without any request", async () => {
    const { fetch, calls } = stubFetch({});
    for (const user of ["<user>", "your username", "a/b", "-dash", "x".repeat(40)]) {
      const { docs, warnings } = await collectGitHub(user, { fetch });
      expect(docs).toEqual([]);
      expect(warnings[0]?.message).toContain("is not a GitHub username");
    }
    expect(calls).toEqual([]);
  });

  it("turns a timeout into a warning", async () => {
    const { fetch } = stubFetch({ [`${API}/users/miraokafor`]: hang });
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch, timeoutMs: 20 });
    expect(docs).toEqual([]);
    expect(warnings).toEqual([
      {
        source: "github:miraokafor",
        message: "Could not read the GitHub profile of miraokafor: timed out after 0.02 s",
      },
    ]);
  });

  it("warns about a README that fails, and keeps the repository", async () => {
    const { fetch } = stubFetch(
      gitHubRoutes({ [`${RAW}/tidewatch/HEAD/README.md`]: { status: 502 } }),
    );
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:repo:tidewatch")?.text).not.toContain("README");
    expect(warnings).toEqual([
      { source: "github:miraokafor", message: "Could not read the README of tidewatch: HTTP 502" },
    ]);
  });

  it("warns about a response in an unexpected shape", async () => {
    const { fetch } = stubFetch(gitHubRoutes({ [REPOS_URL]: json({ message: "Moved" }) }));
    const { docs, warnings } = await collectGitHub("miraokafor", { fetch });
    expect(byId(docs, "github:profile")).toBeDefined();
    expect(warnings.map((warning) => warning.message)).toEqual([
      "GitHub sent the repository list in an unexpected shape",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Feeds: parseFeed

describe("parseFeed", () => {
  it("reads a Medium feed: CDATA, categories, full content", () => {
    const [first, second] = parseFeed(fixture("feeds/medium.xml"));
    expect(first).toMatchObject({
      title: "Offline-first tide charts with service workers",
      link: "https://medium.com/@miraokafor/offline-first-tide-charts-7d2e4c1b9a0f?source=rss-5c1f0e2a9b3d------2",
      date: "2025-10-14",
      categories: ["pwa", "service-worker", "javascript"],
    });
    expect(first?.html).toMatch(/^<figure><img alt="" src=/);
    expect(first?.html).toContain("<em>stale-while-revalidate</em> strategy &amp; stores");
    expect(second?.title).toBe("What I learned shipping a PWA to 10,000 sailors");
    expect(second?.date).toBe("2025-03-02");
  });

  it("reads a dev.to feed: escaped HTML in the description, dates as written", () => {
    const [rust, css] = parseFeed(fixture("feeds/devto.xml"));
    expect(rust?.html).toContain('<p>I wrote <a href="https://github.com/miraokafor/inkwell">');
    expect(rust?.html).toContain("along the way &amp; what");
    expect(rust?.categories).toEqual(["rust", "cli", "markdown"]);
    // RSS titles are HTML: "Tom &amp;amp; Jerry" in the XML is "Tom & Jerry".
    expect(css?.title).toBe("Tom & Jerry, CSS edition");
    // 23:59 at UTC-7 is already 2 November in UTC; the date stays as the author wrote it.
    expect(css?.date).toBe("2024-11-01");
  });

  it("reads a Hashnode feed written on one line", () => {
    const items = parseFeed(fixture("feeds/hashnode.xml"));
    expect(items.map((item) => item.title)).toEqual([
      "Why I moved my blog to plain HTML",
      "Ten small habits for calmer code reviews",
    ]);
    expect(items[0]).toMatchObject({
      link: "https://notes.mira-okafor.dev/why-plain-html",
      date: "2025-02-01",
      categories: ["html", "Web Development"],
    });
    expect(items[0]?.html).toContain("<code>]]&gt;</code> is fine");
    // Without content:encoded, the description is the content.
    expect(items[1]?.html).toBe("<p>Review the change, not the person.</p>");
  });

  it("reads a Substack feed", () => {
    const [issue] = parseFeed(fixture("feeds/substack.xml"));
    expect(issue).toMatchObject({
      title: "Issue #12: Charts that work offline",
      link: "https://smallboats.substack.com/p/issue-12-charts-that-work-offline",
      date: "2025-11-21",
      categories: [],
    });
    expect(issue?.html).toContain("sailed from Porto to Vigo");
  });

  it("reads an Atom feed as Jekyll writes it", () => {
    const [ferries, maps, xhtml] = parseFeed(fixture("feeds/jekyll-atom.xml"));
    expect(ferries).toMatchObject({
      title: "Forecasting ferry delays with gradient boosting",
      link: "https://kenji.example.org/2025/09/01/ferry-delays.html",
      // 03:30 at UTC+9 is 31 August in UTC; the date stays as written.
      date: "2025-09-01",
      categories: ["data-science", "python"],
    });
    expect(ferries?.html).toContain("<strong>LightGBM</strong>"); // content wins over summary
    expect(maps).toMatchObject({
      title: "Maps & Python: a gentle start",
      link: "/2024/04/12/maps-and-python.html", // the alternate link, not the edit link
      date: "2024-04-12",
      categories: ["python", "gis"],
      html: "<p>Plotting your first map with GeoPandas.</p>",
    });
    expect(xhtml).toMatchObject({ title: "Notes on xhtml titles", date: "2023-01-05" });
    expect(xhtml?.html).toContain("<b>XHTML</b> &amp; text");
  });

  it("reads RSS 1.0 (RDF) items", () => {
    const xml = `<?xml version="1.0"?>
      <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <channel rdf:about="https://old.example/"><title>Old blog</title><link>https://old.example/</link></channel>
        <item rdf:about="https://old.example/2012/hello">
          <title>Hello, world</title>
          <link>https://old.example/2012/hello</link>
          <dc:date>2012-03-04T05:06:07Z</dc:date>
          <description>First &lt;b&gt;post&lt;/b&gt;.</description>
        </item>
      </rdf:RDF>`;
    expect(parseFeed(xml)).toEqual([
      {
        title: "Hello, world",
        link: "https://old.example/2012/hello",
        date: "2012-03-04",
        categories: [],
        html: "First <b>post</b>.",
      },
    ]);
  });

  it("falls back to a permalink guid, and leaves out what is missing", () => {
    const xml = `<rss version="2.0"><channel>
      <item><title>Guid only</title><guid>https://blog.example/guid-only</guid></item>
      <item><title>Not a permalink</title><guid isPermaLink="false">https://blog.example/p/1</guid></item>
      <item><description>No title, no date</description><pubDate>not a date</pubDate></item>
    </channel></rss>`;
    expect(parseFeed(xml)).toEqual([
      {
        title: "Guid only",
        link: "https://blog.example/guid-only",
        date: "",
        categories: [],
        html: "",
      },
      { title: "Not a permalink", link: "", date: "", categories: [], html: "" },
      { title: "", link: "", date: "", categories: [], html: "No title, no date" },
    ]);
  });

  it("reads dates such as 'May 1, 2024' as written, whatever the machine's time zone", () => {
    const previous = process.env.TZ;
    process.env.TZ = "Pacific/Kiritimati"; // UTC+14: local midnight is still the day before in UTC
    try {
      const xml = `<rss><channel>
        <item><title>A</title><pubDate>May 1, 2024</pubDate></item>
        <item><title>B</title><pubDate>January 15, 2025</pubDate></item>
        <item><title>C</title><pubDate>Sept. 9, 2023 10:00</pubDate></item>
      </channel></rss>`;
      expect(parseFeed(xml).map((item) => item.date)).toEqual([
        "2024-05-01",
        "2025-01-15",
        "2023-09-09",
      ]);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it("finds no posts in what is not a feed", () => {
    expect(parseFeed("")).toEqual([]);
    expect(parseFeed("<!doctype html><html><body><p>Blog</p></body></html>")).toEqual([]);
    expect(parseFeed('{"items": []}')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Feeds: collectFeed

const XML = { "content-type": "application/rss+xml; charset=utf-8" };

describe("collectFeed", () => {
  it("makes one doc per post with its title, date, link, categories and text", async () => {
    const feedUrl = "https://medium.com/feed/@miraokafor";
    const { fetch } = stubFetch({ [feedUrl]: { body: fixture("feeds/medium.xml"), headers: XML } });
    const { docs, warnings } = await collectFeed(feedUrl, { fetch });
    expect(warnings).toEqual([]);
    const link = "https://medium.com/@miraokafor/offline-first-tide-charts-7d2e4c1b9a0f";
    expect(docs[0]).toEqual({
      id: `feed:${link}`,
      kind: "feed",
      title: "Offline-first tide charts with service workers",
      url: link,
      text: [
        "Blog post: Offline-first tide charts with service workers",
        "Published: 2025-10-14",
        `Link: ${link}`,
        "Categories: pwa, service-worker, javascript",
        "",
        "Tidewatch on a phone, far from any signal",
        "Sailors check the tides where there is no signal. That is why Tidewatch keeps working offline: every chart is cached by a service worker the first time you open it.",
        "### Caching the charts",
        "The service worker uses a stale-while-revalidate strategy & stores predictions in IndexedDB.",
        'self.addEventListener("fetch", handle);',
      ].join("\n"),
    });
    expect(ids(docs)).toHaveLength(2);
  });

  it("drops the boilerplate blog platforms add to every post", async () => {
    const substack = "https://smallboats.substack.com/feed";
    const { fetch } = stubFetch({ [substack]: fixture("feeds/substack.xml") });
    const { docs } = await collectFeed(substack, { fetch });
    expect(docs[0]?.text).toContain("Last summer I sailed from Porto to Vigo");
    expect(docs[0]?.text).toContain("Here is how Tidewatch caches its charts.");
    expect(docs[0]?.text).not.toContain("Subscribe");
  });

  it("reads dev.to, Hashnode and Atom feeds alike", async () => {
    const feeds = {
      "https://dev.to/feed/miraokafor": fixture("feeds/devto.xml"),
      "https://notes.mira-okafor.dev/rss.xml": fixture("feeds/hashnode.xml"),
      "https://kenji.example.org/feed.xml": fixture("feeds/jekyll-atom.xml"),
    };
    const { fetch } = stubFetch(feeds);
    const results = await Promise.all(Object.keys(feeds).map((url) => collectFeed(url, { fetch })));
    expect(results.flatMap((result) => result.warnings)).toEqual([]);
    const [devto, hashnode, atom] = results.map((result) => result.docs);
    expect(devto?.[0]?.text).toContain("# Ropes, not strings");
    expect(devto?.[0]?.text).toContain("in the middle of a 10 MB file fast.");
    expect(hashnode?.[0]?.text).toContain("forty lines of HTML and a Makefile.");
    // A relative Atom link is resolved against the feed's URL.
    expect(atom?.[1]?.id).toBe("feed:https://kenji.example.org/2024/04/12/maps-and-python.html");
    expect(atom?.[0]?.text).toContain("- Wind speed and direction");
  });

  it("keeps the 20 newest posts, newest first, undated ones last", async () => {
    const day = (n: number) => `2024-01-${String(n).padStart(2, "0")}T10:00:00Z`;
    const entries = Array.from(
      { length: 25 },
      (_, i) =>
        `<entry><title>Post ${i + 1}</title><link href="https://blog.example/${i + 1}"/>` +
        (i === 3 ? "" : `<published>${day(i + 1)}</published>`) +
        "<content>Text.</content></entry>",
    );
    // The feed lists them oldest first, as some generators do.
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom">${entries.join("")}</feed>`;
    const { fetch } = stubFetch({ "https://blog.example/atom.xml": xml });
    const { docs } = await collectFeed("https://blog.example/atom.xml", { fetch });
    expect(docs.map((doc) => doc.title)).toEqual(
      [25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6].map(
        (n) => `Post ${n}`,
      ),
    );
    expect(docs[0]?.text).toContain("Published: 2024-01-25");
  });

  it("caps the text of a long post at 3,000 characters", async () => {
    const paragraph = "<p>Every harbour has its own rhythm, and the charts have to follow it.</p>";
    const xml = `<rss><channel><item><title>Long</title><link>https://blog.example/long</link><description><![CDATA[${paragraph.repeat(200)}]]></description></item></channel></rss>`;
    const { fetch } = stubFetch({ "https://blog.example/feed": xml });
    const { docs } = await collectFeed("https://blog.example/feed", { fetch });
    const body = docs[0]?.text.split("\n\n").slice(1).join("\n\n") ?? "";
    expect(body.length).toBeLessThanOrEqual(3000);
    expect(body.length).toBeGreaterThan(2800);
    expect(body.endsWith("…")).toBe(true);
  });

  it("follows the feed a blog's home page advertises", async () => {
    const page = `<!DOCTYPE html><html><head><title>Notes</title>
      <link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body><p>Hi</p></body></html>`;
    const { fetch, urls } = stubFetch({
      "https://notes.mira-okafor.dev/": { body: page, headers: { "content-type": "text/html" } },
      "https://notes.mira-okafor.dev/rss.xml": fixture("feeds/hashnode.xml"),
    });
    const { docs, warnings } = await collectFeed("https://notes.mira-okafor.dev/", { fetch });
    expect(warnings).toEqual([]);
    expect(docs).toHaveLength(2);
    expect(urls()).toEqual([
      "https://notes.mira-okafor.dev/",
      "https://notes.mira-okafor.dev/rss.xml",
    ]);
  });

  it("warns about a page that is not a feed and advertises none", async () => {
    const { fetch } = stubFetch({
      "https://blog.example/feed": "<!doctype html><html><body><h1>Blog</h1></body></html>",
    });
    expect(await collectFeed("https://blog.example/feed", { fetch })).toEqual({
      docs: [],
      warnings: [
        {
          source: "feed:https://blog.example/feed",
          message:
            "Could not read the feed https://blog.example/feed: got a web page, not an RSS or Atom feed",
        },
      ],
    });
  });

  it("warns about a missing, empty, slow or huge feed", async () => {
    const { fetch } = stubFetch({
      "https://blog.example/empty.xml":
        '<rss version="2.0"><channel><title>Empty</title></channel></rss>',
      "https://blog.example/slow.xml": hang,
      "https://blog.example/huge.xml": { body: "x", headers: { "content-length": "99999999" } },
    });
    const messages = async (url: string) =>
      (await collectFeed(url, { fetch, timeoutMs: 20 })).warnings.map((w) => w.message);
    expect(await messages("https://blog.example/gone.xml")).toEqual([
      "Could not read the feed https://blog.example/gone.xml: HTTP 404",
    ]);
    expect(await messages("https://blog.example/empty.xml")).toEqual([
      "No posts found in the feed https://blog.example/empty.xml",
    ]);
    expect(await messages("https://blog.example/slow.xml")).toEqual([
      "Could not read the feed https://blog.example/slow.xml: timed out after 0.02 s",
    ]);
    expect(await messages("https://blog.example/huge.xml")).toEqual([
      "Could not read the feed https://blog.example/huge.xml: larger than 5 MB",
    ]);
  });

  it("decodes a feed in the encoding its XML declaration names", async () => {
    const xml = `<?xml version="1.0" encoding="ISO-8859-1"?><rss version="2.0"><channel><item><title>Caf\xe9 notes</title><link>https://old.example/cafe</link><description>Cr\xe8me br\xfbl\xe9e.</description></item></channel></rss>`;
    const { fetch } = stubFetch({
      "https://old.example/rss": {
        body: Buffer.from(xml, "latin1"),
        headers: { "content-type": "application/xml" },
      },
    });
    const { docs } = await collectFeed("https://old.example/rss", { fetch });
    expect(docs[0]?.title).toBe("Café notes");
    expect(docs[0]?.text).toContain("Crème brûlée.");
  });

  it("trusts the XML declaration over markup inside a post, and a byte order mark over both", async () => {
    const latin1 = `<?xml version="1.0" encoding="ISO-8859-1"?><rss version="2.0"><channel><item><title>Caf\xe9 notes</title><link>https://old.example/cafe</link><description><![CDATA[<meta charset="utf-8"><p>Cr\xe8me br\xfbl\xe9e.</p>]]></description></item></channel></rss>`;
    const utf16 = `<?xml version="1.0" encoding="UTF-16"?><rss version="2.0"><channel><item><title>Ünïcode notes</title><link>https://old.example/u</link><description>Tide tables for Tórshavn.</description></item></channel></rss>`;
    const { fetch } = stubFetch({
      "https://old.example/rss": {
        body: Buffer.from(latin1, "latin1"),
        headers: { "content-type": "application/xml" },
      },
      "https://old.example/utf16": {
        body: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16, "utf16le")]),
        headers: { "content-type": "application/rss+xml" },
      },
    });
    const cafe = await collectFeed("https://old.example/rss", { fetch });
    expect(cafe.docs[0]?.title).toBe("Café notes");
    expect(cafe.docs[0]?.text).toContain("Crème brûlée.");
    const wide = await collectFeed("https://old.example/utf16", { fetch });
    expect(wide.warnings).toEqual([]);
    expect(wide.docs[0]?.title).toBe("Ünïcode notes");
    expect(wide.docs[0]?.text).toContain("Tide tables for Tórshavn.");
  });

  it("answers at once for a page that starts with many comments", async () => {
    // A pattern that could pair up the comments in every possible way took seconds here.
    const body = `${"<!-- generated -->\n".repeat(27)}<p>Not a feed</p>`;
    const { fetch } = stubFetch({ "https://blog.example/odd": body });
    const started = performance.now();
    const { warnings } = await collectFeed("https://blog.example/odd", { fetch });
    expect(performance.now() - started).toBeLessThan(250);
    expect(warnings[0]?.message).toBe("No posts found in the feed https://blog.example/odd");
  });

  it("never cuts an emoji in half at the 3,000-character cap", async () => {
    const xml = `<rss><channel><item><title>Emoji</title><link>https://blog.example/e</link><description>${"😀".repeat(2000)}</description></item></channel></rss>`;
    const { fetch } = stubFetch({ "https://blog.example/emoji": xml });
    const { docs } = await collectFeed("https://blog.example/emoji", { fetch });
    expect(docs[0]?.text).toContain("😀…");
    expect(docs[0]?.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("gives the same docs on every run", async () => {
    const feedUrl = "https://kenji.example.org/feed.xml";
    const { fetch } = stubFetch({ [feedUrl]: fixture("feeds/jekyll-atom.xml") });
    const first = await collectFeed(feedUrl, { fetch });
    expect(await collectFeed(feedUrl, { fetch })).toEqual(first);
  });
});

// ---------------------------------------------------------------------------
// Site crawl

const HTML = { "content-type": "text/html; charset=utf-8" };

/** A page as a Next.js App Router site renders it: nav, main, footer, framework scripts. */
function nextPage(title: string, main: string, head = ""): Canned {
  const body = `<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<link rel="preload" href="/_next/static/media/inter.woff2" as="font"/>
<title>${title}</title><meta name="description" content="Mira Okafor, full-stack developer in Porto."/>${head}
<script src="/_next/static/chunks/main-app-8c1f.js" async=""></script></head>
<body class="__className_d65c78 antialiased"><header class="sticky top-0"><nav class="flex gap-4">
<a href="/">Mira Okafor</a><a href="/about">About</a><a href="/projects">Projects</a><a href="/blog">Blog</a>
<a href="https://github.com/miraokafor">GitHub</a></nav></header>
<main>${main}</main>
<footer><p>© 2026 Mira Okafor. Built with Next.js and deployed on Vercel.</p></footer>
<script>self.__next_f.push([1,"0:[\\"$\\",\\"html\\",null,{}]"])</script></body></html>`;
  return { body, headers: HTML };
}

const MIRA = "https://mira-okafor.dev";

function nextSite(overrides: Record<string, Route> = {}): Record<string, Route> {
  return {
    [`${MIRA}/robots.txt`]: [
      "# Allow everyone but keep the admin out",
      "User-agent: *",
      "Allow: /",
      "Disallow: /admin",
      "Disallow: /drafts/",
      "",
      "User-agent: GPTBot",
      "Disallow: /",
      "",
      `Sitemap: ${MIRA}/sitemap.xml`,
    ].join("\n"),
    [`${MIRA}/sitemap.xml`]: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${MIRA}/</loc><lastmod>2026-12-01T10:00:00.000Z</lastmod><changefreq>monthly</changefreq><priority>1</priority></url>
<url><loc>${MIRA}/projects/tidewatch</loc><lastmod>2026-12-01T10:00:00.000Z</lastmod></url>
<url><loc>${MIRA}/about</loc><lastmod>2026-12-01T10:00:00.000Z</lastmod></url>
<url><loc>${MIRA}/projects</loc></url>
<url><loc>https://www.mira-okafor.dev/projects/</loc></url>
<url><loc>${MIRA}/blog</loc></url>
<url><loc>${MIRA}/blog/offline-first</loc></url>
<url><loc>${MIRA}/admin</loc></url>
<url><loc>${MIRA}/resume.pdf</loc></url>
<url><loc>https://elsewhere.example/mira</loc></url>
</urlset>`,
    [MIRA]: nextPage(
      "Mira Okafor — Full-stack developer",
      `<section><h1>Hi, I'm Mira.</h1><p>I'm a full-stack developer in Porto, Portugal. I build calm,
offline-first tools for the web, and I lead the web team at Harbor Labs.</p></section>
<section><h2>Featured projects</h2><ul><li><a href="/projects/tidewatch">Tidewatch</a>, tide charts for sailors.</li>
<li><a href="https://github.com/miraokafor/inkwell">Inkwell</a>, a Markdown editor for the terminal.</li></ul></section>
<a href="/resume.pdf">Resume</a> <a href="#contact">Contact</a>`,
      '<link rel="alternate" type="application/rss+xml" title="RSS" href="/rss.xml"/>',
    ),
    [`${MIRA}/about`]: nextPage(
      "About — Mira Okafor",
      `<h1>About</h1><p>I have been building for the web since 2014. Before Harbor Labs I spent four
years at a studio making booking systems for small ferry companies.</p><h2>Experience</h2>
<ul><li>Harbor Labs, web lead (2021 – today)</li><li>Quayside Studio, developer (2017 – 2021)</li></ul>`,
    ),
    [`${MIRA}/projects`]: nextPage(
      "Projects — Mira Okafor",
      `<h1>Projects</h1><article><h2>Tidewatch</h2><p>Tide charts for sailors that keep working offline. Next.js, IndexedDB, service workers. Used by sailing schools in Portugal and Spain.</p></article>
<article><h2>Inkwell</h2><p>A distraction-free Markdown editor for the terminal, written in Rust.</p></article>`,
    ),
    [`${MIRA}/projects/tidewatch`]: nextPage(
      "Tidewatch — Mira Okafor",
      `<h1>Tidewatch</h1><p>Sailors check the tides where there is no signal, so every chart is cached the first
time it is opened. Predictions for 1,200 harbours are computed on the device from harmonic constants.</p>
<h2>Stack</h2><p>Next.js, IndexedDB and a service worker.</p>`,
    ),
    [`${MIRA}/blog`]: nextPage(
      "Blog — Mira Okafor",
      `<h1>Blog</h1><ul><li><a href="/blog/offline-first">Offline-first</a></li></ul>`,
    ),
    // The post moved to Medium: the site redirects there.
    [`${MIRA}/blog/offline-first`]: {
      body: "<html><body><p>Medium</p></body></html>",
      headers: HTML,
      url: "https://medium.com/@miraokafor/offline-first-tide-charts-7d2e4c1b9a0f",
    },
    ...overrides,
  };
}

describe("crawlSite: a Next.js site with a sitemap", () => {
  it("reads the sitemap's pages, top level first, honouring robots.txt", async () => {
    const { fetch, urls } = stubFetch(nextSite());
    const result = await crawlSite(MIRA, { fetch });
    expect(urls()).toEqual([
      `${MIRA}/robots.txt`,
      MIRA,
      `${MIRA}/sitemap.xml`,
      `${MIRA}/about`,
      `${MIRA}/projects`,
      `${MIRA}/blog`,
      `${MIRA}/projects/tidewatch`,
      `${MIRA}/blog/offline-first`,
    ]);
    // /blog has too little text of its own, and /blog/offline-first left the site.
    expect(ids(result.docs)).toEqual([
      `web:${MIRA}`,
      `web:${MIRA}/about`,
      `web:${MIRA}/projects`,
      `web:${MIRA}/projects/tidewatch`,
    ]);
    expect(result.feeds).toEqual([`${MIRA}/rss.xml`]);
    expect(result.warnings).toEqual([]);
  });

  it("makes a doc of each page's text, with title, URL and description", async () => {
    const { fetch } = stubFetch(nextSite());
    const { docs } = await crawlSite(MIRA, { fetch });
    const about = byId(docs, `web:${MIRA}/about`);
    expect(about).toEqual({
      id: `web:${MIRA}/about`,
      kind: "web",
      title: "About — Mira Okafor",
      url: `${MIRA}/about`,
      text: [
        "Page: About — Mira Okafor",
        `URL: ${MIRA}/about`,
        "Description: Mira Okafor, full-stack developer in Porto.",
        "",
        "# About",
        "I have been building for the web since 2014. Before Harbor Labs I spent four years at a studio making booking systems for small ferry companies.",
        "## Experience",
        "- Harbor Labs, web lead (2021 – today)",
        "- Quayside Studio, developer (2017 – 2021)",
      ].join("\n"),
    });
  });

  it("keeps the navigation and footer on the first page only", async () => {
    const { fetch } = stubFetch(nextSite());
    const { docs } = await crawlSite(MIRA, { fetch });
    const footer = "© 2026 Mira Okafor. Built with Next.js and deployed on Vercel.";
    const nav = "Mira Okafor About Projects Blog GitHub";
    expect(docs[0]?.text).toContain(footer);
    expect(docs[0]?.text).toContain(nav);
    for (const doc of docs.slice(1)) {
      expect(doc.text).not.toContain(footer);
      expect(doc.text).not.toContain(nav);
    }
    expect(docs.map((doc) => doc.text).join("\n")).not.toContain("__next_f");
  });

  it("reads a page served at two addresses once", async () => {
    const routes = nextSite();
    const sitemap = routes[`${MIRA}/sitemap.xml`];
    routes[`${MIRA}/sitemap.xml`] = String(sitemap).replace(
      "</urlset>",
      `<url><loc>${MIRA}/home</loc></url></urlset>`,
    );
    routes[`${MIRA}/home`] = routes[MIRA] ?? "";
    const { fetch, urls } = stubFetch(routes);
    const { docs } = await crawlSite(MIRA, { fetch });
    expect(urls()).toContain(`${MIRA}/home`);
    expect(ids(docs)).not.toContain(`web:${MIRA}/home`);
  });

  it("reads a single page when maxPages is 1, without the sitemap", async () => {
    const { fetch, urls } = stubFetch(nextSite());
    const { docs, warnings } = await crawlSite(`${MIRA}/about`, { fetch, maxPages: 1 });
    expect(urls()).toEqual([`${MIRA}/robots.txt`, `${MIRA}/about`]);
    expect(ids(docs)).toEqual([`web:${MIRA}/about`]);
    expect(warnings).toEqual([]);
  });

  it("stops at maxPages", async () => {
    const { fetch, urls } = stubFetch(nextSite());
    await crawlSite(MIRA, { fetch, maxPages: 3 });
    expect(urls().slice(-2)).toEqual([`${MIRA}/about`, `${MIRA}/projects`]);
  });

  it("gives the same result on every run, however the responses are timed", async () => {
    const quick = await crawlSite(MIRA, { fetch: stubFetch(nextSite()).fetch });
    const routes = nextSite();
    for (const [url, route] of Object.entries(routes)) {
      const canned = typeof route === "string" ? { body: route } : route;
      if (typeof canned === "object") routes[url] = { ...canned, delayMs: 60 - url.length };
    }
    expect(await crawlSite(MIRA, { fetch: stubFetch(routes).fetch })).toEqual(quick);
  });
});

/** A hand-written HTML site: relative links, no sitemap, no robots.txt. */
const NOOR = "https://noor-haddad.example";

function plainPage(title: string, body: string): Canned {
  return {
    headers: { "content-type": "text/html" },
    body: `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title>
<meta name="description" content="Portfolio of Noor Haddad, a product designer in Amman.">
<link rel="stylesheet" href="/styles.css"></head>
<body id="top">
<header><a href="/index.html">Noor Haddad</a> | <a href="/about.html">About</a> | <a href="/work/">Work</a></header>
${body}
<footer>&copy; Noor Haddad &middot; <a href="#top">Back to top</a></footer>
</body></html>`,
  };
}

const LONG_TEXT =
  "I spend most of my time with the people who will use what I design, and the rest " +
  "turning what they tell me into flows, prototypes and plain words on a screen.";

function plainSite(): Record<string, Route> {
  return {
    [NOOR]: plainPage(
      "Noor Haddad — Product Designer",
      `<h1>Noor Haddad</h1>
<p>Product designer in Amman, Jordan. ${LONG_TEXT}</p>
<p>Download <a href="cv.pdf">my CV</a>, see <a href="https://dribbble.com/noorhaddad">Dribbble</a>,
<a href="mailto:hello@noor-haddad.example">email me</a> or read <a href="about.html?ref=home">more about me</a>.</p>
<p><a href="contact.html">Contact</a> <a href="http://noor-haddad.example/about.html#bio">Bio</a></p>`,
    ),
    [`${NOOR}/about.html`]: plainPage(
      "About — Noor Haddad",
      `<h1>About</h1><p>Before going independent I designed banking apps for six years. ${LONG_TEXT}</p>
<p><a href="index.html">Home</a> <a href="work/lighthouse.html">Lighthouse case study</a></p>`,
    ),
    // /work redirects to /work/ as static hosts do, so relative links resolve inside it.
    [`${NOOR}/work`]: {
      ...plainPage(
        "Work — Noor Haddad",
        `<h1>Selected work</h1><p>Case studies from the last few years. ${LONG_TEXT}</p>
<ul><li><a href="lighthouse.html">Lighthouse, a savings app</a></li><li><a href="tidepool.html">Tidepool</a></li></ul>`,
      ),
      url: `${NOOR}/work/`,
    },
    [`${NOOR}/work/lighthouse.html`]: plainPage(
      "Lighthouse — Noor Haddad",
      `<h1>Lighthouse</h1><p>A savings app for first-time earners. ${LONG_TEXT}</p>
<p><a href="lighthouse/process.html">The full process</a></p>`,
    ),
    [`${NOOR}/work/tidepool.html`]: plainPage(
      "Tidepool — Noor Haddad",
      `<h1>Tidepool</h1><p>A booking tool for marine biology field trips. ${LONG_TEXT}</p>`,
    ),
    [`${NOOR}/work/lighthouse/process.html`]: plainPage("Process", `<p>${LONG_TEXT}</p>`),
    [`${NOOR}/contact.html`]: { status: 500, body: "Internal Server Error" },
  };
}

describe("crawlSite: a hand-written HTML site without a sitemap", () => {
  it("follows links breadth-first, two clicks deep, same site only", async () => {
    const { fetch, urls } = stubFetch(plainSite());
    const result = await crawlSite(NOOR, { fetch });
    expect(urls()).toEqual([
      `${NOOR}/robots.txt`,
      NOOR,
      `${NOOR}/sitemap.xml`,
      `${NOOR}/sitemap-index.xml`,
      // One click away: query strings, fragments, http:// and index.html all collapse.
      `${NOOR}/about.html`,
      `${NOOR}/work`,
      `${NOOR}/contact.html`,
      // Two clicks away; lighthouse/process.html would be three.
      `${NOOR}/work/lighthouse.html`,
      `${NOOR}/work/tidepool.html`,
    ]);
    expect(ids(result.docs)).toEqual([
      `web:${NOOR}`,
      `web:${NOOR}/about.html`,
      `web:${NOOR}/work`,
      `web:${NOOR}/work/lighthouse.html`,
      `web:${NOOR}/work/tidepool.html`,
    ]);
    expect(result.warnings).toEqual([
      {
        source: `site:${NOOR}`,
        message: `Could not read ${NOOR}/contact.html: HTTP 500`,
      },
    ]);
    expect(result.feeds).toEqual([]);
  });

  it("decodes the charset a page names, in its Content-Type or its <meta>", async () => {
    // In windows-1252 and ISO-8859-1, é is the single byte 0xE9.
    const cafe = (head: string) =>
      Buffer.from(
        `<html><head>${head}<title>Lighthouse</title></head><body><p>Caf\xe9 owners and students tested it for three months. ${LONG_TEXT}</p></body></html>`,
        "latin1",
      );
    const { fetch } = stubFetch({
      "https://old.example": {
        body: cafe(""),
        headers: { "content-type": "text/html; charset=windows-1252" },
      },
      "https://older.example": {
        body: cafe('<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-1">'),
        headers: { "content-type": "text/html" },
      },
    });
    for (const site of ["https://old.example", "https://older.example"]) {
      const { docs } = await crawlSite(site, { fetch, maxPages: 1 });
      expect(docs[0]?.text).toContain("Café owners and students tested it for three months.");
    }
    // Pages that name no charset are read as UTF-8.
    const { docs } = await crawlSite(NOOR, { fetch: stubFetch(plainSite()).fetch });
    expect(docs[0]?.title).toBe("Noor Haddad — Product Designer");
  });

  it("leaves the shared header and footer on the first page only", async () => {
    const { fetch } = stubFetch(plainSite());
    const { docs } = await crawlSite(NOOR, { fetch });
    expect(docs[0]?.text).toContain("© Noor Haddad · Back to top");
    expect(docs[1]?.text).not.toContain("© Noor Haddad");
    expect(docs[1]?.text).toContain("I designed banking apps for six years");
  });
});

/** An Astro site deployed to GitHub Pages under /portfolio, with a sitemap index. */
const KENJI = "https://kenji-mori.github.io";

function astroSite(): Record<string, Route> {
  const posts = Array.from({ length: 12 }, (_, i) => `${KENJI}/portfolio/blog/post-${i + 1}/`);
  const page = (title: string) =>
    ({
      body: `<!DOCTYPE html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>
<p>${title}: notes by Kenji Mori, a data scientist in Fukuoka who forecasts ferry delays and draws maps of the islands with Python.</p>
<p>${title} is one of the pages of this site, and it has enough text of its own to count as material.</p></main></body></html>`,
      headers: HTML,
    }) satisfies Canned;
  return {
    [`${KENJI}/robots.txt`]: `User-agent: *\nDisallow:\n\nSitemap: ${KENJI}/portfolio/sitemap-index.xml\n`,
    [`${KENJI}/portfolio/sitemap-index.xml`]: `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${KENJI}/portfolio/sitemap-0.xml</loc></sitemap></sitemapindex>`,
    [`${KENJI}/portfolio/sitemap-0.xml`]: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[
      ...posts,
      `${KENJI}/portfolio/`,
      `${KENJI}/portfolio/blog/`,
      `${KENJI}/portfolio/about/`,
      `${KENJI}/other-project/`,
    ]
      .map((loc) => `<url><loc>${loc}</loc></url>`)
      .join("")}</urlset>`,
    [`${KENJI}/portfolio`]: page("Kenji Mori"),
    [`${KENJI}/portfolio/about`]: page("About Kenji"),
    [`${KENJI}/portfolio/blog`]: page("Blog"),
    ...Object.fromEntries(posts.map((post, i) => [post.replace(/\/$/, ""), page(`Post ${i + 1}`)])),
  };
}

describe("crawlSite: an Astro site under a GitHub Pages path", () => {
  it("stays under the path, follows the sitemap index and stops at maxPages", async () => {
    const { fetch, urls } = stubFetch(astroSite());
    const { docs, warnings } = await crawlSite(`${KENJI}/portfolio/`, { fetch, maxPages: 5 });
    expect(urls()).toEqual([
      `${KENJI}/robots.txt`,
      `${KENJI}/portfolio`,
      `${KENJI}/portfolio/sitemap-index.xml`,
      `${KENJI}/portfolio/sitemap-0.xml`,
      `${KENJI}/portfolio/blog`,
      `${KENJI}/portfolio/about`,
      `${KENJI}/portfolio/blog/post-1`,
      `${KENJI}/portfolio/blog/post-2`,
    ]);
    expect(docs.map((doc) => doc.title)).toEqual([
      "Kenji Mori",
      "Blog",
      "About Kenji",
      "Post 1",
      "Post 2",
    ]);
    expect(warnings).toEqual([]);
  });
});

describe("crawlSite: start URLs", () => {
  it("reads a start URL whose path has a doubled slash", async () => {
    const { fetch } = stubFetch(astroSite());
    const { docs, warnings } = await crawlSite(`${KENJI}//portfolio/`, { fetch, maxPages: 1 });
    expect(warnings).toEqual([]);
    expect(ids(docs)).toEqual([`web:${KENJI}/portfolio`]);
  });
});

describe("crawlSite: robots.txt and failures", () => {
  it("reads nothing when robots.txt disallows everything", async () => {
    const { fetch, urls } = stubFetch({
      "https://private.example/robots.txt": "User-agent: *\nDisallow: /\n",
      "https://private.example": nextPage("Private", `<p>${LONG_TEXT}</p>`),
    });
    const result = await crawlSite("https://private.example", { fetch });
    expect(urls()).toEqual(["https://private.example/robots.txt"]);
    expect(result).toEqual({
      docs: [],
      feeds: [],
      warnings: [
        {
          source: "site:https://private.example",
          message: "https://private.example/ was not crawled: robots.txt does not allow reading it",
        },
      ],
    });
  });

  it("follows the group that names scratchrag, and the longest matching rule", async () => {
    const routes = plainSite();
    routes[`${NOOR}/robots.txt`] = [
      "User-agent: *",
      "Disallow: /",
      "",
      "User-agent: Googlebot",
      "User-agent: scratchrag",
      "Disallow: /work/",
      "Allow: /work/tidepool.html",
      "Disallow: /*.pdf$",
    ].join("\n");
    const { fetch, urls } = stubFetch(routes);
    const { docs } = await crawlSite(NOOR, { fetch });
    expect(urls()).toContain(`${NOOR}/work/tidepool.html`);
    expect(urls()).not.toContain(`${NOOR}/work/lighthouse.html`);
    expect(ids(docs)).toContain(`web:${NOOR}/about.html`);
  });

  it("does not crawl when robots.txt fails with a server error", async () => {
    const { fetch, urls } = stubFetch({ [`${MIRA}/robots.txt`]: { status: 503 } });
    const { docs, warnings } = await crawlSite(MIRA, { fetch });
    expect(docs).toEqual([]);
    expect(urls()).toEqual([`${MIRA}/robots.txt`]);
    expect(warnings[0]?.message).toBe(
      `Could not read ${MIRA}/robots.txt (HTTP 503), so the site was not crawled`,
    );
  });

  it("warns when the pages hold no text (a site rendered in the browser)", async () => {
    const spa = `<!doctype html><html><head><title>Mira</title><script type="module" src="/assets/index-4f1c.js"></script></head><body><div id="root"></div></body></html>`;
    const { fetch } = stubFetch({ "https://spa.example": { body: spa, headers: HTML } });
    const { docs, warnings } = await crawlSite("https://spa.example", { fetch });
    expect(docs).toEqual([]);
    expect(warnings).toEqual([
      {
        source: "site:https://spa.example",
        message:
          "The pages of https://spa.example have almost no text in their HTML (is the site rendered in the browser?)",
      },
    ]);
  });

  it("warns when the start page cannot be read", async () => {
    const down = stubFetch({ [MIRA]: hang });
    const slow = await crawlSite(MIRA, { fetch: down.fetch, timeoutMs: 20 });
    expect(slow.warnings.map((w) => w.message)).toEqual([
      `Could not read the site: Could not read ${MIRA}: timed out after 0.02 s`,
    ]);

    // One move to another site is followed; a page that moves on again is not.
    const moved = stubFetch({
      [MIRA]: { body: "<html></html>", headers: HTML, url: "https://new-home.example/" },
      "https://new-home.example": {
        body: "<html></html>",
        headers: HTML,
        url: "https://third.example/",
      },
    });
    const away = await crawlSite(MIRA, { fetch: moved.fetch });
    expect(away.warnings).toEqual([
      {
        source: `site:${MIRA}`,
        message:
          "Could not read the site: https://new-home.example redirects to https://third.example/, outside the site",
      },
    ]);
    expect(moved.urls()).not.toContain("https://third.example/robots.txt");
  });

  it("skips assets and framework endpoints, but not pages named like them", async () => {
    const home = `<!doctype html><html><head><title>Ana</title></head><body><main><h1>Ana Lima</h1>
<p>${LONG_TEXT}</p>
<a href="/_next/image?url=%2Fme.png&amp;w=640">Photo</a> <a href="/api/hello">API</a>
<a href="/cdn-cgi/l/email-protection#a1b2">Email</a> <a href="/resume.pdf">CV</a>
<a href="/feed">Feed</a> <a href="/projects/api">My API project</a></main></body></html>`;
    const { fetch, urls } = stubFetch({
      "https://ana.example": { body: home, headers: HTML },
      "https://ana.example/projects/api": {
        body: `<html><body><h1>An API project</h1><p>${LONG_TEXT} It is a small REST API for booking ferry tickets.</p></body></html>`,
        headers: HTML,
      },
    });
    const { docs } = await crawlSite("https://ana.example", { fetch });
    expect(urls().slice(4)).toEqual(["https://ana.example/projects/api"]);
    expect(ids(docs)).toEqual(["web:https://ana.example", "web:https://ana.example/projects/api"]);
  });

  it("follows links when the sitemap lists only the start page", async () => {
    const routes = plainSite();
    routes[`${NOOR}/sitemap.xml`] = `<urlset><url><loc>${NOOR}/</loc></url></urlset>`;
    const { fetch, urls } = stubFetch(routes);
    await crawlSite(NOOR, { fetch });
    expect(urls()).toContain(`${NOOR}/work/tidepool.html`);
  });

  it("follows a start page that moved to the site's own domain, honouring its robots.txt", async () => {
    // A Netlify or GitHub Pages address redirects to the custom domain.
    const netlify = "https://mira-okafor.netlify.app";
    const home = nextSite()[MIRA];
    const routes = nextSite({
      [netlify]: { ...(typeof home === "object" ? home : {}), url: `${MIRA}/` },
    });
    const { fetch, urls } = stubFetch(routes);
    const moved = await crawlSite(netlify, { fetch });
    const direct = await crawlSite(MIRA, { fetch: stubFetch(nextSite()).fetch });
    expect(moved).toEqual(direct);
    expect(urls().slice(0, 4)).toEqual([
      `${netlify}/robots.txt`,
      netlify,
      `${MIRA}/robots.txt`,
      MIRA,
    ]);

    // The new site's robots.txt still decides, and warnings keep the original source.
    routes[`${MIRA}/robots.txt`] = "User-agent: *\nDisallow: /\n";
    const blocked = await crawlSite(netlify, { fetch: stubFetch(routes).fetch });
    expect(blocked.docs).toEqual([]);
    expect(blocked.warnings).toEqual([
      {
        source: `site:${netlify}`,
        message: `${MIRA}/ was not crawled: robots.txt does not allow reading it`,
      },
    ]);
  });

  it("does not follow a start page to a sign-in wall on another site", async () => {
    // A deployment protected by its host sends visitors to the host's login page.
    const login = "https://vercel.com/login?next=%2Fsso-api%3Furl%3Dmira-okafor.dev";
    const { fetch, urls } = stubFetch({
      [MIRA]: { body: "<html><body>Log in</body></html>", headers: HTML, url: login },
      "https://vercel.com/login": nextPage("Login – Vercel", `<p>${LONG_TEXT} ${LONG_TEXT}</p>`),
    });
    const { docs, warnings } = await crawlSite(MIRA, { fetch });
    expect(docs).toEqual([]);
    expect(urls()).toEqual([`${MIRA}/robots.txt`, MIRA]);
    expect(warnings.map((warning) => warning.message)).toEqual([
      `Could not read the site: ${MIRA} redirects to ${login}, outside the site`,
    ]);
  });

  it("never leaves the site through a path that starts with two slashes", async () => {
    const page = (title: string) => ({
      body: `<html><head><title>${title}</title></head><body><p>${title}: ${LONG_TEXT} ${LONG_TEXT}</p></body></html>`,
      headers: HTML,
    });
    // A sitemap generator that joined "https://ana.example/" and "/about" writes "//about".
    const { fetch, urls } = stubFetch({
      "https://ana.example": page("Home"),
      "https://ana.example/about": page("About"),
      "https://ana.example/sitemap.xml": `<urlset><url><loc>https://ana.example//about</loc></url><url><loc>https://ana.example//tracker.example/collect</loc></url></urlset>`,
    });
    const { docs } = await crawlSite("https://ana.example", { fetch });
    expect(urls()).toContain("https://ana.example/about");
    expect(urls().some((url) => url.startsWith("https://tracker.example"))).toBe(false);
    expect(ids(docs)).toEqual(["web:https://ana.example", "web:https://ana.example/about"]);
  });

  it("keeps the shared footer on the first page long enough to be material", async () => {
    const routes = plainSite();
    // A splash home page: little more than the header and the footer every page shares.
    routes[NOOR] = plainPage(
      "Noor Haddad",
      `<h1>Noor Haddad</h1><p><a href="about.html">Enter</a></p>`,
    );
    const { fetch } = stubFetch(routes);
    const { docs } = await crawlSite(NOOR, { fetch });
    expect(ids(docs)[0]).toBe(`web:${NOOR}/about.html`);
    expect(docs[0]?.text).toContain("© Noor Haddad · Back to top");
    expect(docs.slice(1).some((doc) => doc.text.includes("© Noor Haddad"))).toBe(false);
  });

  it("tries the sitemaps under the start path when robots.txt lists only the domain's", async () => {
    const routes = astroSite();
    // The user site at the root lists its own sitemap, which has nothing under /portfolio.
    routes[`${KENJI}/robots.txt`] = `User-agent: *\nDisallow:\n\nSitemap: ${KENJI}/sitemap.xml\n`;
    routes[`${KENJI}/sitemap.xml`] =
      `<urlset><url><loc>${KENJI}/</loc></url><url><loc>${KENJI}/other-project/</loc></url></urlset>`;
    const { fetch } = stubFetch(routes);
    const { docs } = await crawlSite(`${KENJI}/portfolio/`, { fetch, maxPages: 3 });
    expect(docs.map((doc) => doc.title)).toEqual(["Kenji Mori", "Blog", "About Kenji"]);
  });

  it("matches robots.txt wildcards: anywhere, at the end, and the longest rule wins", async () => {
    const routes = plainSite();
    routes[`${NOOR}/robots.txt`] = [
      "User-agent: *",
      "Disallow: /*.html$",
      "Allow: /work/*pool.html$",
      "Disallow: /wo*k$",
      "Disallow: /exact$",
    ].join("\n");
    const pages = ["about.html", "work", "contact.html", "work/lighthouse.html", "exact/more"];
    routes[`${NOOR}/sitemap.xml`] =
      `<urlset>${[...pages, "work/tidepool.html", "exact"].map((page) => `<url><loc>${NOOR}/${page}</loc></url>`).join("")}</urlset>`;
    routes[`${NOOR}/exact/more`] = plainPage("More", `<p>${LONG_TEXT} ${LONG_TEXT}</p>`);
    const { fetch, urls } = stubFetch(routes);
    await crawlSite(NOOR, { fetch });
    expect(urls().filter((url) => !/robots|sitemap/.test(url))).toEqual([
      NOOR,
      `${NOOR}/exact/more`,
      `${NOOR}/work/tidepool.html`,
    ]);
  });

  it("matches robots.txt wildcards at once, however many there are", async () => {
    // As a regular expression, each "*" became ".*": six of them took seconds on a long path.
    const path = `/${"a".repeat(50)}`;
    const { fetch, urls } = stubFetch({
      "https://ana.example/robots.txt":
        "User-agent: *\nDisallow: /*a*a*a*a*a*b\nDisallow: /*.pdf$\n",
      [`https://ana.example${path}`]: nextPage("Ana", `<p>${LONG_TEXT}</p>`),
    });
    const started = performance.now();
    const { warnings } = await crawlSite(`https://ana.example${path}`, { fetch, maxPages: 1 });
    expect(performance.now() - started).toBeLessThan(100);
    expect(warnings).toEqual([]);
    expect(urls()).toContain(`https://ana.example${path}`);
  });

  it("reads a robots.txt with a very long line at once", async () => {
    const robots = `User-agent: *\nDisallow: /private${" ".repeat(30_000)}x\n`;
    const { fetch } = stubFetch({
      "https://ana.example/robots.txt": robots,
      "https://ana.example": nextPage("Ana", `<p>${LONG_TEXT}</p>`),
    });
    const started = performance.now();
    await crawlSite("https://ana.example", { fetch, maxPages: 1 });
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("refuses a URL that is not http(s)", async () => {
    const { fetch, calls } = stubFetch({});
    const result = await crawlSite("ftp://mira-okafor.dev", { fetch });
    expect(result.warnings[0]?.message).toBe("ftp://mira-okafor.dev is not an http(s) URL");
    expect(calls).toEqual([]);
  });

  it("sends the User-Agent", async () => {
    const { fetch, calls } = stubFetch(nextSite());
    await crawlSite(MIRA, { fetch, maxPages: 2 });
    expect(calls.every((call) => call.headers.get("user-agent") === USER_AGENT)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Documents

/** A one-page PDF showing `lines` in Helvetica, with a correct cross-reference table. */
function pdf(lines: string[]): Uint8Array<ArrayBuffer> {
  const shown = lines.map((line, i) => `${i === 0 ? "" : "0 -16 Td "}(${line}) Tj`).join(" ");
  const content = `BT /F1 12 Tf 72 720 Td ${shown} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** A ZIP archive of stored (uncompressed) entries. */
function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docx = (paragraphs: string[]) =>
  zip({
    "[Content_Types].xml": '<?xml version="1.0"?><Types/>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${paragraphs
      .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
      .join("")}</w:body></w:document>`,
  });

const DRIVE = "https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const RESUME = pdf(["Mira Okafor", "Web lead, Harbor Labs, 2021 to today", "Porto, Portugal"]);

describe("collectDocument", () => {
  it("reads a resume PDF from Google Drive, named by its Content-Disposition", async () => {
    const { fetch } = stubFetch({
      [DRIVE]: {
        body: RESUME,
        // Drive answers from another host after a redirect, as a generic download.
        url: "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz012345&export=download",
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename="Mira_Okafor_CV.pdf"; filename*=UTF-8''Mira%20Okafor%20CV.pdf`,
        },
      },
    });
    const { docs, warnings } = await collectDocument(DRIVE, { fetch });
    expect(warnings).toEqual([]);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      id: `document:${DRIVE}`,
      kind: "document",
      title: "Mira Okafor CV.pdf",
      url: DRIVE,
    });
    expect(docs[0]?.text).toContain("Mira Okafor");
    expect(docs[0]?.text).toContain("Web lead, Harbor Labs, 2021 to today");
  });

  it("reads a Google Docs export as Word, and a direct link named by its URL", async () => {
    const docsUrl =
      "https://docs.google.com/document/d/1QwErTyUiOpAsDfGhJkLzXcVbNm0987654321/export?format=docx";
    const { fetch } = stubFetch({
      [docsUrl]: {
        body: docx(["Noor Haddad", "Product designer, Amman"]),
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "content-disposition": 'attachment; filename="Resume.docx"',
        },
      },
      [`${NOOR}/cv.pdf`]: { body: RESUME, headers: { "content-type": "application/pdf" } },
    });
    const word = await collectDocument(docsUrl, { fetch });
    expect(word.docs[0]).toMatchObject({
      title: "Resume.docx",
      text: "Noor Haddad\nProduct designer, Amman",
    });
    const direct = await collectDocument(`${NOOR}/cv.pdf`, { fetch });
    expect(direct.docs[0]?.title).toBe("cv.pdf");
  });

  it("trusts the bytes over a misleading name or content type", async () => {
    const { fetch } = stubFetch({
      [`${NOOR}/resume.docx`]: { body: RESUME, headers: { "content-type": "text/plain" } },
    });
    const { docs } = await collectDocument(`${NOOR}/resume.docx`, { fetch });
    expect(docs[0]?.text).toContain("Harbor Labs");
  });

  it("names a document without a file name after its host", async () => {
    const url = "https://files.example/download?id=42";
    const { fetch } = stubFetch({ [url]: { body: docx(["Kenji Mori"]) } });
    const { docs } = await collectDocument(url, { fetch });
    expect(docs[0]?.title).toBe("Document from files.example");
  });

  it("explains a web page where a document was expected", async () => {
    const virusScan = `<!DOCTYPE html><html><head><title>Google Drive - Virus scan warning</title></head><body>
      <p>Google Drive can't scan this file for viruses.</p>
      <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
      <input type="hidden" name="confirm" value="t"></form></body></html>`;
    const signIn =
      "<!doctype html><html><body><form>Sign in to continue to Google Drive</form></body></html>";
    const { fetch } = stubFetch({
      [DRIVE]: { body: virusScan, headers: HTML },
      "https://drive.google.com/uc?export=download&id=PrivateFileId0123456789abcdef": {
        body: signIn,
        headers: HTML,
        url: "https://accounts.google.com/v3/signin/identifier?continue=https://drive.google.com",
      },
      [`${MIRA}/resume`]: nextPage("Resume", "<p>My resume</p>"),
    });
    const message = async (url: string) =>
      (await collectDocument(url, { fetch })).warnings[0]?.message;
    expect(await message(DRIVE)).toMatch(
      /web page instead of a document: Google Drive asks to confirm/,
    );
    expect(
      await message("https://drive.google.com/uc?export=download&id=PrivateFileId0123456789abcdef"),
    ).toMatch(/asks for a sign-in\. Share the file with "Anyone with the link"/);
    expect(await message(`${MIRA}/resume`)).toMatch(
      /web page instead of a document\. Link the file itself/,
    );
  });

  it("tells a virus-scan page from a sign-in page, even when it has a sign-in link", async () => {
    const virusScan = `<!DOCTYPE html><html><head><title>Google Drive - Virus scan warning</title></head><body>
      <a href="https://accounts.google.com/ServiceLogin?hl=en&amp;continue=https://drive.google.com/">Sign in</a>
      <p>Google Drive can't scan this file for viruses.</p>
      <form id="download-form" action="https://drive.usercontent.google.com/download" method="get"></form></body></html>`;
    const { fetch } = stubFetch({ [DRIVE]: { body: virusScan, headers: HTML } });
    const { warnings } = await collectDocument(DRIVE, { fetch });
    expect(warnings[0]?.message).toMatch(/Google Drive asks to confirm the download/);
  });

  it("warns about what it cannot read", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const { fetch } = stubFetch({
      [`${NOOR}/portrait.png`]: { body: png, headers: { "content-type": "image/png" } },
      [`${NOOR}/scan.pdf`]: { body: pdf([]) },
      [`${NOOR}/broken.pdf`]: {
        body: "%PDF-1.4\nthis is not really a PDF",
        headers: { "content-type": "application/pdf" },
      },
      [`${NOOR}/huge.pdf`]: {
        body: "%PDF",
        headers: { "content-length": String(21 * 1024 * 1024) },
      },
      [`${NOOR}/slow.pdf`]: hang,
    });
    const message = async (url: string) =>
      (await collectDocument(url, { fetch, timeoutMs: 20 })).warnings.map((w) => w.message);
    expect(await message(`${NOOR}/portrait.png`)).toEqual([
      `${NOOR}/portrait.png is not a document learn can read (PDF, Word, PowerPoint, Excel, OpenDocument or RTF)`,
    ]);
    expect(await message(`${NOOR}/scan.pdf`)).toEqual([
      `${NOOR}/scan.pdf has no text to read (is it a scanned image?)`,
    ]);
    expect(await message(`${NOOR}/broken.pdf`)).toEqual([
      expect.stringMatching(new RegExp(`^Could not read ${NOOR}/broken\\.pdf: `)),
    ]);
    expect(await message(`${NOOR}/huge.pdf`)).toEqual([
      `Could not download ${NOOR}/huge.pdf: larger than 20 MB`,
    ]);
    expect(await message(`${NOOR}/slow.pdf`)).toEqual([
      `Could not download ${NOOR}/slow.pdf: timed out after 0.02 s`,
    ]);
    expect(await message(`${NOOR}/missing.pdf`)).toEqual([
      `Could not download ${NOOR}/missing.pdf: HTTP 404`,
    ]);
  });

  it("stops reading a body that grows past the cap, even without Content-Length", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const { fetch } = stubFetch({ [`${NOOR}/endless.pdf`]: async () => new Response(endless) });
    const { warnings } = await collectDocument(`${NOOR}/endless.pdf`, { fetch });
    expect(warnings[0]?.message).toBe(`Could not download ${NOOR}/endless.pdf: larger than 20 MB`);
    expect(sent).toBeLessThan(25);
  });

  it("gives the same doc on every run", async () => {
    const { fetch } = stubFetch({ [`${NOOR}/cv.pdf`]: { body: RESUME } });
    const first = await collectDocument(`${NOOR}/cv.pdf`, { fetch });
    expect(await collectDocument(`${NOOR}/cv.pdf`, { fetch })).toEqual(first);
  });
});
