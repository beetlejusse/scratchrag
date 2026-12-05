// Finds out who the site belongs to and where else they appear: GitHub usernames, blog
// feeds, the live site's URL, documents such as a resume, profile links and emails. It reads
// the site's own text, public env values and package.json, and recognizes links by their
// shape (github.com/<user>, medium.com/@<user>, a Google Drive file...). Each finding is
// ranked by its strongest evidence, so the most likely answer comes first.
import type { Discovery, ProfileLink } from "./types";

/** What discover() reads. */
export interface DiscoverInput {
  /** Text of the collected files and documents, with public env values already filled in. */
  texts: string[];
  /** Public env values, from readPublicEnv. */
  publicEnv: Record<string, string>;
  /** A few fields of the project's package.json, as parsed (any shape). */
  packageJson?: { homepage?: unknown; author?: unknown; repository?: unknown };
  /** What the orchestrator already knows, e.g. the site from VERCEL_PROJECT_PRODUCTION_URL. */
  hints?: { siteUrl?: string };
}

/** At most this many documents are returned. */
const MAX_DOCUMENTS = 10;

/**
 * How strong a piece of evidence is. A finding ranks by its strongest evidence first, then
 * by how often it was seen, then by where it first appeared.
 */
const STRENGTH = {
  /** Plain text: the link's own shape decides (a mention or a link). */
  text: 0,
  /** A repo link, a blog post, a plain .pdf link, a site URL in some config. */
  mention: 1,
  /** A link to a profile itself, or an @handle next to a network name. */
  link: 2,
  /** A default for an env value in code: `process.env.X || "value"`. */
  fallback: 3,
  /** The site URL the orchestrator knows, e.g. Vercel's production domain. */
  hint: 4,
  /** A public env value whose name says what it is. */
  env: 5,
} as const;

/**
 * Find the owner's GitHub usernames, feeds, site URLs, documents, profile links and emails
 * in the site's text, public env values and package.json. Pure and deterministic: the same
 * input always gives the same output, in the same order.
 */
export function discover(input: DiscoverInput): Discovery {
  const found = new Findings();
  if (input.hints?.siteUrl) noteSite(found, input.hints.siteUrl, STRENGTH.hint);
  const env = Object.entries(input.publicEnv).sort(([a], [b]) => compareText(a, b));
  for (const [name, value] of env) noteEnv(found, name, value, STRENGTH.env);
  if (input.packageJson) notePackageJson(found, input.packageJson);
  for (const text of input.texts) noteText(found, text);
  return summarize(found);
}

function summarize(found: Findings): Discovery {
  const strangers = otherPostAuthors(found.profiles.ranked());
  const isOwn = (entry: Entry<unknown>) => !strangers.has(entry.key);
  const siteUrls = found.sites.values();
  const profiles = found.profiles
    .ranked()
    .filter(isOwn)
    .map((entry) => entry.value);
  const [site] = siteUrls;
  if (site) profiles.push({ network: "website", url: site });
  return {
    githubUsers: githubUsers(found),
    // Feeds of blogs are keyed by their profile, so a stranger's blog loses its feed too.
    feeds: found.feeds
      .ranked()
      .filter(isOwn)
      .map((entry) => entry.value),
    siteUrls,
    documentUrls: found.documents.values().slice(0, MAX_DOCUMENTS),
    profiles,
    emails: found.emails.values(),
  };
}

/**
 * Keys of blogs seen only through links to posts that are probably somebody else's. A post
 * names its author, and a reading list links other people's posts. So on each network a
 * post-only blog counts only when no blog there has stronger evidence (a profile link, an
 * env value) and it has more post links than any other post-only blog there.
 */
function otherPostAuthors(profiles: Entry<ProfileLink>[]): Set<string> {
  const strangers = new Set<string>();
  for (const network of new Set(profiles.map((entry) => entry.value.network))) {
    const here = profiles.filter((entry) => entry.value.network === network);
    const postsOnly = here.filter((entry) => entry.strength <= STRENGTH.mention);
    const confirmed = postsOnly.length < here.length;
    const most = Math.max(...postsOnly.map((entry) => entry.count));
    const tied = postsOnly.filter((entry) => entry.count === most).length > 1;
    for (const entry of postsOnly) {
      if (confirmed || tied || entry.count < most) strangers.add(entry.key);
    }
  }
  return strangers;
}

/**
 * GitHub users in rank order. A user seen only in repo links needs links to two different
 * repos: one link to somebody's project (a library, a template) says nothing about who
 * owns the site, and collecting a stranger's GitHub would put their facts in the material.
 */
function githubUsers(found: Findings): string[] {
  return found.githubUsers
    .ranked()
    .filter(
      (entry) =>
        entry.strength > STRENGTH.mention || (found.githubRepos.get(entry.key)?.size ?? 0) >= 2,
    )
    .map((entry) => entry.value);
}

// ---------------------------------------------------------------------------
// Where evidence comes from: env values, package.json and the site's text

/** Prefixes that make an env value public, stripped before reading what a name says. */
const PUBLIC_PREFIX = /^(?:NEXT_PUBLIC|NUXT_PUBLIC|EXPO_PUBLIC|PUBLIC|VITE|GATSBY|REACT_APP)_/;

/** Env name parts → the network whose username the value holds. */
const ENV_NETWORKS: [RegExp, string][] = [
  [/GITHUB/, "github"],
  [/GITLAB/, "gitlab"],
  [/MEDIUM/, "medium"],
  [/DEVTO|(?:^|_)DEV_TO(?:_|$)/, "devto"],
  [/TWITTER|(?:^|_)X(?:_|$)/, "x"],
  [/LINKEDIN/, "linkedin"],
  [/INSTAGRAM/, "instagram"],
  [/TELEGRAM/, "telegram"],
  [/YOUTUBE/, "youtube"],
  [/HASHNODE/, "hashnode"],
  [/SUBSTACK/, "substack"],
  [/LEETCODE/, "leetcode"],
  [/KAGGLE/, "kaggle"],
  [/CODEPEN/, "codepen"],
  [/DRIBBBLE/, "dribbble"],
  [/BEHANCE/, "behance"],
  [/BLUESKY|BSKY/, "bluesky"],
  [/THREADS/, "threads"],
];

/** Env name words that say a value is someone's account: GITHUB_USERNAME, TWITTER_HANDLE... */
const ACCOUNT_WORDS = /USER|HANDLE|LOGIN|ACCOUNT|PROFILE/;

/** Env name words that say the value is the site itself. */
const SITE_WORDS = new Set(["SITE", "WEBSITE", "DOMAIN", "HOMEPAGE", "PORTFOLIO"]);
/** With these words, an env name ending in URL still means the site, e.g. BASE_URL. */
const GENERIC_URL_WORDS = new Set(
  words("URL URI BASE APP PUBLIC CANONICAL PRODUCTION PROD HOST ROOT MAIN MY PERSONAL OWNER"),
);
/**
 * Env name words that rule out the site: services the site talks to, assets, and Vercel's
 * own URLs (per-deployment ones change every build; the production one comes as a hint).
 */
const NOT_SITE_WORDS = new Set(
  words(
    "API BACKEND SERVER ENDPOINT GRAPHQL GQL WS WSS SOCKET RPC WEBHOOK CALLBACK " +
      "REDIRECT AUTH CDN IMAGE IMAGES IMG ASSET ASSETS STORAGE BUCKET DB DATABASE " +
      "SUPABASE FIREBASE SANITY STRAPI CONTENTFUL CMS SENTRY POSTHOG ANALYTICS VERCEL " +
      "BRANCH PREVIEW DEPLOY DEPLOYMENT",
  ),
);

type EnvRole =
  | { kind: "document" | "feed" | "email" }
  | { kind: "network"; network: string }
  | { kind: "site"; strong: boolean };

/** What an env name says its value is, e.g. NEXT_PUBLIC_GITHUB_USERNAME → a GitHub user. */
function envRole(name: string): EnvRole | null {
  const parts = name.toUpperCase().replace(PUBLIC_PREFIX, "").split("_").filter(Boolean);
  const joined = parts.join("_");
  if (/RESUME|CURRICULUM/.test(joined) || parts.some((part) => part.startsWith("CV"))) {
    return { kind: "document" };
  }
  if (/RSS/.test(joined) || ["FEED", "FEEDS", "ATOM"].some((part) => parts.includes(part))) {
    return { kind: "feed" };
  }
  if (/EMAIL/.test(joined) || parts.includes("MAIL")) return { kind: "email" };

  const match = ENV_NETWORKS.find(([pattern]) => pattern.test(joined));
  if (match) {
    // Only names about an account hold a username: GITHUB_USERNAME, TWITTER_HANDLE, or the
    // network as the last word (NEXT_PUBLIC_MEDIUM). Not GITHUB_REPO or YOUTUBE_VIDEO_ID.
    const [pattern, network] = match;
    const isAccount = ACCOUNT_WORDS.test(joined) || !pattern.test(parts.slice(0, -1).join("_"));
    return isAccount ? { kind: "network", network } : null;
  }

  if (parts.some((part) => NOT_SITE_WORDS.has(part))) return null;
  if (parts.some((part) => SITE_WORDS.has(part))) return { kind: "site", strong: true };
  if (parts.includes("URL") || parts.includes("URI")) {
    // BASE_URL is the site; WEATHER_APP_URL is more likely one project's site.
    return { kind: "site", strong: parts.every((part) => GENERIC_URL_WORDS.has(part)) };
  }
  return null;
}

/** A public env value, or a code default for one, read according to what its name says. */
function noteEnv(found: Findings, name: string, value: string, source: number): void {
  const role = envRole(name);
  // A weakly named URL (TIDES_URL, CALENDLY_URL) may be the site but ranks below everything.
  const siteStrength = role?.kind === "site" && role.strong ? source : STRENGTH.text;
  const urls = findUrls(value);
  for (const { url } of urls) {
    noteUrl(found, url, source, { resume: role?.kind === "document", feed: role?.kind === "feed" });
    if (role?.kind === "site") noteSite(found, url, siteStrength);
  }
  for (const email of findEmails(value)) found.emails.add(email, email, source);
  if (urls.length > 0 || !role) return;

  // A bare value: a username (NEXT_PUBLIC_GITHUB_USERNAME=octocat) or a domain (ada.dev).
  const bare = value.trim().replace(/^@/, "");
  if (role.kind === "network" && isHandle(bare)) {
    noteUrl(found, profileUrl(role.network, bare), source);
  } else if (role.kind === "site" && HOSTNAME.test(bare)) {
    noteSite(found, `https://${bare}`, siteStrength);
  }
}

/** package.json: homepage (the site), author (an email and a URL), repository (a repo). */
function notePackageJson(found: Findings, pkg: NonNullable<DiscoverInput["packageJson"]>): void {
  const author = authorText(pkg.author);
  const urls = findUrls(author).map((match) => match.url);
  if (typeof pkg.homepage === "string") urls.unshift(pkg.homepage);
  for (const url of urls) {
    noteSite(found, url, STRENGTH.link);
    noteUrl(found, url, STRENGTH.text);
  }
  for (const email of findEmails(author)) found.emails.add(email, email, STRENGTH.link);
  const repository = repositoryUrl(pkg.repository);
  if (repository) noteUrl(found, repository, STRENGTH.text);
}

/** `"Ada <ada@x.dev> (https://x.dev)"` or `{ name, email, url }` as one searchable string. */
function authorText(author: unknown): string {
  if (typeof author === "string") return author;
  if (typeof author !== "object" || author === null) return "";
  const { email, url } = author as { email?: unknown; url?: unknown };
  return [email, url].filter((part) => typeof part === "string").join(" ");
}

/** A GitHub repo URL from package.json's repository field, in any of its forms. */
function repositoryUrl(repository: unknown): string | null {
  const raw =
    typeof repository === "object" && repository !== null
      ? (repository as { url?: unknown }).url
      : repository;
  if (typeof raw !== "string") return null;
  const match =
    /^(?:github:)?([\w.-]+)\/([\w.-]+)$/.exec(raw) ??
    /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(raw);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}

/** `process.env.NAME || "value"`, `import.meta.env.NAME ?? 'value'`, `process.env["NAME"]`... */
const ENV_DEFAULT =
  /(?:process\.env|import\.meta\.env)(?:\.(\w+)|\[\s*["'`](\w+)["'`]\s*\])\s*(?:\|\||\?\?)\s*["'`]([^"'`\n]*)["'`]/g;

/**
 * A string after a non-empty string and `||` or `??`: `"me@x.dev" || "old@x.dev"`. Once an
 * env value is filled in, such a default can never be used, so an old resume link or an old
 * username left there as a default must not count.
 */
const DEAD_DEFAULT =
  /((["'`])(?:(?!\2)[^\\\n])+\2)(?:\s*(?:\|\||\?\?)\s*(["'`])(?:(?!\3)[^\\\n])*\3)+/g;

/** A text from the site: env defaults in code, links, @handles, emails and site URLs. */
function noteText(found: Findings, source: string): void {
  const text = source.replace(DEAD_DEFAULT, "$1");
  for (const match of text.matchAll(ENV_DEFAULT)) {
    noteEnv(found, match[1] ?? match[2] ?? "", match[3] ?? "", STRENGTH.fallback);
  }
  const links = findUrls(text);
  const resumes = resumeLinks(text, links);
  for (const link of links) noteUrl(found, link.url, STRENGTH.text, { resume: resumes.has(link) });
  for (const url of findHandles(text)) noteUrl(found, url, STRENGTH.text);
  for (const email of findEmails(text)) found.emails.add(email, email, STRENGTH.mention);
  for (const url of findSiteConfig(text)) noteSite(found, url, STRENGTH.mention);
  noteHeadTags(found, text);
}

/** How far a link's label may be from it: "Resume: <link>" or `<a href="…">Resume</a>`. */
const LABEL_BEFORE = 80;
const LABEL_AFTER = 60;

/**
 * The links in a text that resume words ("Resume", "CV", RESUME_LINK) point at. Each word
 * belongs to the nearest document link around it, so a "Resume" button next to a demo video
 * on Google Drive does not make the video a resume.
 */
function resumeLinks(text: string, links: FoundUrl[]): Set<FoundUrl> {
  const documents = links.filter((link) => documentDownloadUrl(link.url) !== null);
  const resumes = new Set<FoundUrl>();
  for (const { index } of text.matchAll(RESUME_WORDS_ALL)) {
    const distance = (link: FoundUrl) =>
      index < link.index ? link.index - index : index - link.end;
    const near = documents.filter(
      (link) => index >= link.index - LABEL_BEFORE && index < link.end + LABEL_AFTER,
    );
    const [nearest] = near.sort((a, b) => distance(a) - distance(b));
    if (nearest) resumes.add(nearest);
  }
  return resumes;
}

/** An HTML <meta> or <link> tag. `[^<>]` keeps an unclosed tag from running on to the end. */
const HEAD_TAG = /<(?:meta|link)\b[^<>]*>/gi;
/**
 * One quoted attribute of a tag: name="value" or name='value'. A name is only tried from its
 * first letter, so a long word is not tried again from each of its letters.
 */
const TAG_ATTRIBUTE = /(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * What a page's <head> says about itself, with attributes in any order: its own URL in
 * `<link rel="canonical">` and `<meta property="og:url">`, its owner's account in
 * `<meta name="twitter:creator">` (or twitter:site).
 */
function noteHeadTags(found: Findings, text: string): void {
  for (const [tag] of text.matchAll(HEAD_TAG)) {
    const attributes = new Map<string, string>();
    for (const [, name = "", double, single] of tag.matchAll(TAG_ATTRIBUTE)) {
      attributes.set(name.toLowerCase(), double ?? single ?? "");
    }
    const kind = (attributes.get("rel") ?? attributes.get("property") ?? attributes.get("name"))
      ?.trim()
      .toLowerCase();
    const value = (attributes.get("href") ?? attributes.get("content") ?? "").trim();
    if ((kind === "canonical" || kind === "og:url") && /^https?:\/\//i.test(value)) {
      noteSite(found, value, STRENGTH.mention);
    }
    const handle = /^@(\w{1,15})$/.exec(value)?.[1];
    if ((kind === "twitter:creator" || kind === "twitter:site") && handle) {
      noteUrl(found, profileUrl("x", handle), STRENGTH.text);
    }
  }
}

// ---------------------------------------------------------------------------
// What one link tells: a document, a GitHub user, a profile (with its feed), a feed

/** What is known about a link from where it was found. */
interface LinkHints {
  /** Resume words are next to it, or it came from an env value named like RESUME_LINK. */
  resume?: boolean;
  /** It came from an env value named like BLOG_RSS, so it is a feed whatever its path. */
  feed?: boolean;
}

/** Note everything one link says. `source` is how strong its origin is (env beats text). */
function noteUrl(found: Findings, raw: string, source: number, hints: LinkHints = {}): void {
  const url = parseHttpUrl(raw);
  if (!url) return;
  noteDocument(found, url, source, hints.resume === true);
  noteGitHubUser(found, url, source);
  const profile = profileFromUrl(url);
  if (profile) {
    // A link to a post names its author, who may be someone else: only a mention.
    const strength = Math.max(source, profile.post ? STRENGTH.mention : STRENGTH.link);
    found.profiles.add(profile.key, { network: profile.network, url: profile.url }, strength);
    // Keyed by the profile, so medium.com/@ada and ada.medium.com give one feed, not two.
    for (const feed of feedUrlsForProfile(profile)) found.feeds.add(profile.key, feed, strength);
  } else if (hints.feed || (FEED_PATH.test(url.pathname) && !isThirdPartyHost(bareHost(url)))) {
    const feed = normalizeUrl(url.href);
    // www.ada.dev/rss.xml and ada.dev/rss.xml are one feed.
    const key = feed.toLowerCase().replace("://www.", "://");
    found.feeds.add(key, feed, Math.max(source, STRENGTH.link));
  }
}

/** Words that mark a link as the owner's resume or CV. */
const RESUME_WORDS = /(?<![a-z0-9])(?:resume|résumé|cv|curriculum)(?![a-z0-9])/i;
const RESUME_WORDS_ALL = new RegExp(RESUME_WORDS.source, "gi");
/** A link straight to a document file. */
const DOCUMENT_FILE = /\.(?:pdf|docx)$/i;

/** A resume or CV link (by its URL or the words around it), or any .pdf/.docx link. */
function noteDocument(found: Findings, url: URL, source: number, nearResumeWords: boolean): void {
  const download = documentDownloadUrl(url.href);
  if (!download) return;
  const isResume = nearResumeWords || RESUME_WORDS.test(safeDecode(url.pathname));
  if (!isResume && !DOCUMENT_FILE.test(url.pathname)) return;
  const shape = isResume ? STRENGTH.link : STRENGTH.mention;
  found.documents.add(download, download, Math.max(source, shape));
}

/** Paths under a repo that point at someone else's work: a PR or issue the owner joined. */
const CONTRIBUTION_PATHS = new Set(["pull", "pulls", "issues", "commit", "commits", "compare"]);

/**
 * A GitHub username in a link: github.com/<user> (a profile link), github.com/<user>/<repo>
 * (a mention), <user>.github.io (a mention), or a stats card's `?username=<user>`.
 */
function noteGitHubUser(found: Findings, url: URL, source: number): void {
  const host = bareHost(url);
  const [user = "", repo = "", view = ""] = pathParts(url);
  if (host === "github.com") {
    if (!isGitHubUser(user) || CONTRIBUTION_PATHS.has(view)) return;
    if (repo) addGitHubUser(found, user, Math.max(source, STRENGTH.mention), repo);
    else addGitHubUser(found, user, Math.max(source, STRENGTH.link));
  } else if (host.endsWith(".github.io")) {
    const pagesUser = host.slice(0, -".github.io".length);
    if (isGitHubUser(pagesUser)) {
      addGitHubUser(found, pagesUser, Math.max(source, STRENGTH.mention), host);
    }
  } else if (host.includes("github")) {
    const statsUser = url.searchParams.get("username") ?? url.searchParams.get("user") ?? "";
    if (isGitHubUser(statsUser)) addGitHubUser(found, statsUser, Math.max(source, STRENGTH.link));
  }
}

function addGitHubUser(found: Findings, user: string, strength: number, repo?: string): void {
  const key = user.toLowerCase();
  found.githubUsers.add(key, user, strength);
  if (!repo) return;
  const repos = found.githubRepos.get(key) ?? new Set<string>();
  repos.add(repo.toLowerCase().replace(/\.git$/, ""));
  found.githubRepos.set(key, repos);
}

/**
 * A site URL, reduced to its origin, unless it is a network, a platform, a local host or an
 * API (an API client's base URL looks just like a site's).
 */
function noteSite(found: Findings, raw: string, strength: number): void {
  const trimmed = raw.trim();
  const url = parseHttpUrl(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (!url || isThirdPartyHost(bareHost(url)) || isApiUrl(url)) return;
  found.sites.add(url.hostname.replace(/^www\./, ""), url.origin, strength);
}

/** An API's address: a host named like one (pokeapi.co) or a path such as /api or /v2. */
function isApiUrl(url: URL): boolean {
  return (
    /^[a-z0-9-]*api\./.test(bareHost(url)) ||
    pathParts(url).some((part) => /^(?:api|graphql|gql|rest|v\d+(?:\.\d+)?)$/i.test(part))
  );
}

// ---------------------------------------------------------------------------
// Profiles: which links point at a person, per network

/** A profile link plus the key it is deduped by, e.g. "github:octocat". */
interface FoundProfile extends ProfileLink {
  key: string;
  /** Found through a link to one of its posts, not to the profile itself. */
  post: boolean;
}

/** What a username looks like on a network, which paths are not users, and its profile URL. */
interface NetworkRule {
  pattern: RegExp;
  reserved?: string[];
  url: (handle: string) => string;
}

/** github.com paths that are pages of GitHub itself, not users. */
const GITHUB_RESERVED = words(
  "features sponsors orgs organizations about pricing topics collections " +
    "marketplace login logout join signup settings apps site security enterprise " +
    "enterprises explore trending notifications new codespaces issues pulls search " +
    "readme contact customer-stories customers team events github stars watching " +
    "account dashboard users resources solutions open-source premium-support " +
    "why-github home mobile copilot education nonprofit",
);

const NETWORKS: Record<string, NetworkRule> = {
  github: {
    pattern: /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/,
    reserved: GITHUB_RESERVED,
    url: (handle) => `https://github.com/${handle}`,
  },
  x: {
    pattern: /^\w{1,15}$/,
    reserved: words(
      "home explore search i intent share hashtag settings messages notifications " +
        "login signup tos privacy compose about jobs",
    ),
    url: (handle) => `https://x.com/${handle}`,
  },
  linkedin: {
    pattern: /^[\p{L}\p{N}_-]{3,100}$/u,
    url: (handle) => `https://www.linkedin.com/in/${handle}`,
  },
  medium: { pattern: /^[\w.-]{1,50}$/, url: (handle) => `https://medium.com/@${handle}` },
  devto: {
    pattern: /^\w{2,30}$/,
    reserved: words(
      "t tags top latest search about contact privacy terms code-of-conduct faq enter " +
        "new settings dashboard notifications readinglist listings videos pod podcasts " +
        "api feed sponsors shop badge connect reports mod admin",
    ),
    url: (handle) => `https://dev.to/${handle}`,
  },
  hashnode: { pattern: /^[\w-]{1,40}$/, url: (handle) => `https://hashnode.com/@${handle}` },
  substack: { pattern: /^[a-z0-9-]{1,60}$/i, url: (handle) => `https://${handle}.substack.com` },
  telegram: {
    pattern: /^[A-Za-z]\w{3,31}$/,
    reserved: ["joinchat", "share", "addstickers", "proxy", "iv"],
    url: (handle) => `https://t.me/${handle}`,
  },
  youtube: { pattern: /^[\w.-]{3,30}$/, url: (handle) => `https://www.youtube.com/@${handle}` },
  instagram: {
    pattern: /^[\w.]{1,30}$/,
    reserved: words("p reel reels explore accounts stories tv about developer legal direct"),
    url: (handle) => `https://www.instagram.com/${handle}`,
  },
  leetcode: {
    pattern: /^[\w-]{1,40}$/,
    reserved: words(
      "problems problemset contest discuss explore study-plan accounts company " +
        "interview assessment store subscribe u",
    ),
    url: (handle) => `https://leetcode.com/u/${handle}`,
  },
  kaggle: {
    pattern: /^[\w-]{1,40}$/,
    reserved: words(
      "competitions datasets code models discussions discussion learn c d docs " +
        "account settings search organizations benchmarks",
    ),
    url: (handle) => `https://www.kaggle.com/${handle}`,
  },
  codepen: {
    pattern: /^[\w-]{1,40}$/,
    reserved: words(
      "pen pens trending challenges spark search login signup features pro about team " + "topics",
    ),
    url: (handle) => `https://codepen.io/${handle}`,
  },
  dribbble: {
    pattern: /^[\w-]{1,40}$/,
    reserved: words("shots designers jobs tags search session signup pro about stories learn"),
    url: (handle) => `https://dribbble.com/${handle}`,
  },
  behance: {
    pattern: /^[\w-]{1,40}$/,
    reserved: words("gallery galleries search joblist assets about live hire"),
    url: (handle) => `https://www.behance.net/${handle}`,
  },
  gitlab: {
    pattern: /^[\w.-]{1,60}$/,
    reserved: words("explore help users dashboard projects groups search admin api"),
    url: (handle) => `https://gitlab.com/${handle}`,
  },
  bluesky: { pattern: /^[\w.-]{3,253}$/, url: (handle) => `https://bsky.app/profile/${handle}` },
  threads: { pattern: /^[\w.]{1,30}$/, url: (handle) => `https://www.threads.net/@${handle}` },
};

/** Hosts where only a link to /<user> itself is a profile (x.com/ada, not x.com/ada/status/1). */
const PROFILE_HOSTS: Record<string, string> = {
  "github.com": "github",
  "x.com": "x",
  "twitter.com": "x",
  "t.me": "telegram",
  "telegram.me": "telegram",
  "instagram.com": "instagram",
  "kaggle.com": "kaggle",
  "codepen.io": "codepen",
  "dribbble.com": "dribbble",
  "behance.net": "behance",
  "gitlab.com": "gitlab",
};

/** Blogs on a network's subdomain: <user>.medium.com, <blog>.hashnode.dev, <blog>.substack.com. */
const BLOG_HOSTS = [
  {
    suffix: ".medium.com",
    network: "medium",
    reserved: words(
      "help policy blog about link miro cdn cdn-images-1 glyph api rsci events " + "partner",
    ),
  },
  { suffix: ".hashnode.dev", network: "hashnode", reserved: ["api", "gql", "cdn"] },
  {
    suffix: ".substack.com",
    network: "substack",
    reserved: ["on", "support", "cdn", "api", "open", "read"],
  },
];

/** Well-known Mastodon servers, where /@<user> is a profile. */
const MASTODON_INSTANCES = words(
  "mastodon.social mastodon.online mas.to mstdn.social fosstodon.org hachyderm.io " +
    "infosec.exchange techhub.social mastodon.world indieweb.social " +
    "front-end.social sigmoid.social ruby.social phpc.social toot.community",
);

/** The canonical profile URL for a username, or "" for an unknown network. */
function profileUrl(network: string, handle: string): string {
  return NETWORKS[network]?.url(handle) ?? "";
}

/** A profile for a username, if the network accepts it and it is not a placeholder. */
function profile(network: string, handle: string, post = false): FoundProfile | null {
  const rule = NETWORKS[network];
  if (!rule?.pattern.test(handle) || isPlaceholder(handle)) return null;
  if (rule.reserved?.includes(handle.toLowerCase())) return null;
  return { network, url: rule.url(handle), key: `${network}:${handle.toLowerCase()}`, post };
}

/**
 * The person a link points at, or null. Blog posts count, as weaker evidence (a Medium or
 * dev.to post names its author); tweets, toots, pens and repos do not, since they are often
 * somebody else's.
 */
function profileFromUrl(url: URL): FoundProfile | null {
  const host = bareHost(url);
  const parts = pathParts(url);
  const [first = "", second = "", third = ""] = parts;
  const at = (part: string) => (part.startsWith("@") ? part.slice(1) : "");
  const isPost = parts.length > 1;

  const simple = PROFILE_HOSTS[host];
  if (simple) return parts.length === 1 ? profile(simple, first) : null;
  if (/(?:^|\.)linkedin\.com$/.test(host))
    return first === "in" ? profile("linkedin", second) : null;
  switch (host) {
    case "medium.com":
      // medium.com/@ada, medium.com/feed/@ada, or a post: medium.com/@ada/<post>
      return first === "feed"
        ? profile("medium", at(second))
        : profile("medium", at(first), isPost);
    case "dev.to":
      return first === "feed" ? profile("devto", second) : profile("devto", first, isPost);
    case "hashnode.com":
      return profile("hashnode", at(first));
    case "threads.net":
      return profile("threads", at(first));
    case "bsky.app":
      return first === "profile" ? profile("bluesky", second) : null;
    case "youtube.com":
      return youtubeProfile(first, second);
    case "leetcode.com":
      if (first === "u") return profile("leetcode", second);
      return parts.length === 1 ? profile("leetcode", first) : null;
    case "stackoverflow.com":
      return stackOverflowProfile(first, second, third);
  }
  // A blog on its own subdomain (any path is one of its posts), or a Mastodon profile.
  const blog = blogProfile(host, parts.length > 0 && !FEED_PATH.test(url.pathname));
  return blog ?? (parts.length === 1 ? mastodonProfile(host, at(first)) : null);
}

function youtubeProfile(first: string, second: string): FoundProfile | null {
  if (first.startsWith("@")) return profile("youtube", first.slice(1));
  if (!["c", "user", "channel"].includes(first) || !/^[\w.-]+$/.test(second)) return null;
  const path = `${first}/${second}`;
  const url = `https://www.youtube.com/${path}`;
  return { network: "youtube", url, key: `youtube:${path}`, post: false };
}

function stackOverflowProfile(first: string, id: string, slug: string): FoundProfile | null {
  if (first !== "users" || !/^\d+$/.test(id)) return null;
  const path = /^[\w-]+$/.test(slug) ? `${id}/${slug}` : id;
  const url = `https://stackoverflow.com/users/${path}`;
  return { network: "stackoverflow", url, key: `stackoverflow:${id}`, post: false };
}

function blogProfile(host: string, post: boolean): FoundProfile | null {
  const blog = BLOG_HOSTS.find(({ suffix }) => host.endsWith(suffix));
  if (!blog) return null;
  const name = host.slice(0, -blog.suffix.length);
  if (!/^[a-z0-9-]+$/.test(name) || blog.reserved.includes(name)) return null;
  return { network: blog.network, url: `https://${host}`, key: `${blog.network}:${name}`, post };
}

function mastodonProfile(host: string, handle: string): FoundProfile | null {
  if (!MASTODON_INSTANCES.includes(host) || !/^\w{1,30}$/.test(handle)) return null;
  const url = `https://${host}/@${handle}`;
  return { network: "mastodon", url, key: `mastodon:${handle.toLowerCase()}@${host}`, post: false };
}

// ---------------------------------------------------------------------------
// Exported helpers

/**
 * A direct download URL for a document link, or null when the link is not a document:
 * a Google Drive file → `uc?export=download`, a Google Doc → its .docx export, a Dropbox
 * file → `dl=1`, a file page on GitHub → its raw file, a direct .pdf/.docx link → itself.
 */
export function documentDownloadUrl(url: string): string | null {
  const parsed = parseHttpUrl(url);
  if (!parsed) return null;
  const host = bareHost(parsed);
  const path = parsed.pathname;

  if (GOOGLE_FILE_HOSTS.includes(host)) {
    const fileId =
      /^\/file\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(path)?.[1] ??
      (/^\/(?:u\/\d+\/)?(?:open|uc|download)$/.test(path) ? parsed.searchParams.get("id") : null);
    if (fileId && isDocumentId(fileId)) {
      return `https://drive.google.com/uc?export=download&id=${fileId}`;
    }
    const docId = /^\/document\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(path)?.[1];
    if (docId && isDocumentId(docId)) {
      return `https://docs.google.com/document/d/${docId}/export?format=docx`;
    }
    return null;
  }
  if (host === "dropbox.com") {
    // Only shared files (/s/..., /scl/fi/...); a shared folder would download as a ZIP.
    if (!/^\/(?:s|scl\/fi)\//.test(path)) return null;
    parsed.searchParams.set("dl", "1");
    return normalizeUrl(parsed.href);
  }
  if (!DOCUMENT_FILE.test(path)) return null;
  if (host === "github.com") {
    // github.com/<user>/<repo>/blob/<branch>/cv.pdf is an HTML page; /raw/ is the file.
    parsed.pathname = path.replace(/^(\/[^/]+\/[^/]+)\/blob\//, "$1/raw/");
  }
  return normalizeUrl(parsed.href);
}

/** Hosts of Google Drive files and Docs, including Drive's own download host. */
const GOOGLE_FILE_HOSTS = ["drive.google.com", "docs.google.com", "drive.usercontent.google.com"];

/**
 * A Drive or Docs id: long and random (28 to 44 characters, mixed case), not a placeholder
 * such as YOUR_FILE_ID or <document-id>.
 */
function isDocumentId(id: string): boolean {
  return id.length >= 20 && !/^[A-Z_]+$/.test(id) && !/your|example|placeholder/i.test(id);
}

/**
 * The RSS or Atom feeds a profile publishes: medium.com/@u → medium.com/feed/@u,
 * u.medium.com (or a Medium custom domain) → /feed, dev.to/u → dev.to/feed/u,
 * a Hashnode blog → /rss.xml, a Substack → /feed. Other networks have none.
 */
export function feedUrlsForProfile(link: ProfileLink): string[] {
  const url = parseHttpUrl(link.url);
  if (!url) return [];
  const host = bareHost(url);
  const parts = pathParts(url);
  const origin = `https://${url.host}`;
  switch (link.network) {
    case "medium": {
      if (host !== "medium.com") return [`${origin}/feed`];
      const user = parts.find((part) => part.startsWith("@"));
      return user ? [`https://medium.com/feed/${user}`] : [];
    }
    case "devto": {
      const user = parts[0] === "feed" ? parts[1] : parts[0];
      return host === "dev.to" && user ? [`https://dev.to/feed/${user}`] : [];
    }
    case "hashnode":
      return host === "hashnode.com" ? [] : [`${origin}/rss.xml`];
    case "substack":
      return host === "substack.com" ? [] : [`${origin}/feed`];
    default:
      return [];
  }
}

/** Query parameters that only track where a click came from. */
const TRACKING_PARAM = /^(?:utm_\w+|fbclid|gclid|igshid|mc_cid|mc_eid|ref|ref_src|si)$/i;

/**
 * A URL in one canonical form, for comparing and deduping: no punctuation picked up from
 * the prose around it, lowercase scheme and host, no user:password, no fragment, no
 * tracking parameters and no trailing slash. Text that is not a URL comes back trimmed.
 */
export function normalizeUrl(url: string): string {
  const trimmed = trimUrl(url.trim());
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }
  withoutCredentials(parsed);
  parsed.hash = "";
  const tracking = [...parsed.searchParams.keys()].filter((key) => TRACKING_PARAM.test(key));
  for (const key of tracking) parsed.searchParams.delete(key);
  if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  const href = parsed.href;
  return parsed.pathname === "/" && !parsed.search ? href.replace(/\/$/, "") : href;
}

// ---------------------------------------------------------------------------
// Finding things in text

/** One character of a URL in running text or code: stops at quotes, brackets, spaces, `${`. */
const URL_CHAR = "[^\\s\"'`<>(){}\\[\\]\\\\|^$]";
const HTTP_URL = new RegExp(`https?://${URL_CHAR}+`, "gi");
/** Profile links people write without https://, e.g. "x.com/ada" or "linkedin.com/in/ada". */
const BARE_PROFILE_HOSTS = words(
  "github.com linkedin.com x.com twitter.com medium.com dev.to hashnode.dev " +
    "hashnode.com substack.com t.me youtube.com instagram.com stackoverflow.com " +
    "leetcode.com kaggle.com codepen.io dribbble.com behance.net bsky.app " +
    "gitlab.com threads.net",
)
  .map((host) => host.replaceAll(".", "\\."))
  .join("|");
const BARE_PROFILE_URL = new RegExp(
  `(?<![\\w.@/:-])(?:[a-z0-9-]+\\.)*(?:${BARE_PROFILE_HOSTS})/${URL_CHAR}+`,
  "gi",
);

/** A link found in a text, and where: from `index` up to (not including) `end`. */
interface FoundUrl {
  url: string;
  index: number;
  end: number;
}

/**
 * Links in a text, in order: http(s) URLs, the links inside their queries (a feed passed to
 * an RSS-to-JSON proxy, a redirect's target) and scheme-less profile links. Those are looked
 * for outside the http(s) links, so `?to=x.com/ada` is not read as a profile of its own.
 */
function findUrls(text: string): FoundUrl[] {
  const links: FoundUrl[] = [];
  for (const match of text.matchAll(HTTP_URL)) {
    const link = { url: match[0], index: match.index, end: match.index + match[0].length };
    links.push(link, ...linksInQuery(link));
  }
  const outside = text.replace(HTTP_URL, (url) => " ".repeat(url.length));
  for (const match of outside.matchAll(BARE_PROFILE_URL)) {
    links.push({
      url: `https://${match[0]}`,
      index: match.index,
      end: match.index + match[0].length,
    });
  }
  return links.sort((a, b) => a.index - b.index);
}

/** `…?rss_url=https://medium.com/feed/@ada` → the inner link, at the outer link's place. */
function linksInQuery(link: FoundUrl): FoundUrl[] {
  const url = parseHttpUrl(link.url);
  if (!url) return [];
  return [...url.searchParams.values()]
    .filter((value) => /^https?:\/\//i.test(value))
    .map((value) => ({ ...link, url: value }));
}

const EMAIL = /(?<![\w.%+@-])[A-Za-z0-9][\w.%+-]*@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,24}(?![\w-])/g;
/** "Top-level domains" that are really file extensions: logo@2x.png is an image. */
const FILE_EXTENSIONS = new Set(
  words(
    "png jpg jpeg gif svg webp avif ico bmp js mjs cjs ts tsx jsx css scss map json " +
      "pdf docx html htm md mdx txt xml mp4 webm mov mp3 wav woff ttf otf glb gltf zip",
  ),
);
const PLACEHOLDER_EMAIL_DOMAINS = new Set(
  words(
    "test.com domain.com email.com yourdomain.com your-domain.com yoursite.com " +
      "website.com company.com mysite.com",
  ),
);
const PLACEHOLDER_EMAIL_USERS = new Set(
  words(
    "you name email user username someone john.doe johndoe jane.doe janedoe test git " +
      "example sample demo firstname lastname first.last firstname.lastname",
  ),
);

/**
 * Email addresses in a text, lowercased, without placeholders and machine addresses. The
 * user:password part of a URL (`mongodb://ada:secret@db.host`) looks like an email but is a
 * credential, so it is never read.
 */
function findEmails(text: string): string[] {
  return [...text.matchAll(EMAIL)]
    .filter((match) => !isInUserInfo(text, match.index))
    .map((match) => match[0].toLowerCase())
    .filter((email) => !isPlaceholderEmail(email));
}

/** True when the text at `index` follows `scheme://` (and maybe `user:`) within one word. */
function isInUserInfo(text: string, index: number): boolean {
  return /:\/\/[^\s/@]*$/.test(text.slice(Math.max(0, index - 256), index));
}

function isPlaceholderEmail(email: string): boolean {
  const [user = "", domain = ""] = email.split("@");
  return (
    FILE_EXTENSIONS.has(domain.slice(domain.lastIndexOf(".") + 1)) ||
    PLACEHOLDER_EMAIL_DOMAINS.has(domain) ||
    /(?:^|\.)example\./.test(domain) ||
    isLocalHost(domain) ||
    /(?:^|\.)(?:sentry\.io|users\.noreply\.github\.com)$/.test(domain) ||
    /^(?:no-?reply|do-?not-?reply)/.test(user) ||
    /^your(?:[-_.]|name|email|mail|user)/.test(user) ||
    PLACEHOLDER_EMAIL_USERS.has(user)
  );
}

/** Network names people write before or after an @handle, and the network they mean. */
const LABELS: Record<string, string> = {
  github: "github",
  gitlab: "gitlab",
  twitter: "x",
  x: "x",
  telegram: "telegram",
  instagram: "instagram",
  medium: "medium",
  "dev.to": "devto",
  devto: "devto",
  hashnode: "hashnode",
  youtube: "youtube",
  leetcode: "leetcode",
  kaggle: "kaggle",
  codepen: "codepen",
  dribbble: "dribbble",
  behance: "behance",
  bluesky: "bluesky",
  threads: "threads",
};
const LABEL = Object.keys(LABELS)
  .map((label) => label.replace(".", "\\."))
  .join("|");
const HANDLE = "@([A-Za-z0-9_][\\w.-]*)";
/**
 * "Telegram: @ada", "GitHub - @ada", "Twitter (@ada)". The space after the separator is
 * part of the optional group, so a long run of spaces is not tried two ways.
 */
const LABEL_THEN_HANDLE = new RegExp(`(?<![\\w.])(${LABEL})\\s*(?:[:|(–—-]\\s*)?${HANDLE}`, "gi");
/** "@ada on Twitter", "@ada at GitHub". */
const HANDLE_THEN_LABEL = new RegExp(`(?<![\\w@])${HANDLE}\\s+(?:on|at)\\s+(${LABEL})\\b`, "gi");
/** A Twitter card's account in Next.js metadata: `twitter: { creator: "@ada" }`. */
const TWITTER_CARD = /\btwitter\s*:\s*\{[^{}]*?\b(?:site|creator)\s*:\s*["'`]@(\w{1,15})["'`]/g;
/** A fediverse address, @ada@fosstodon.org. */
const MASTODON_HANDLE = /(?<![\w@])@(\w{1,30})@((?:[a-z0-9-]+\.)+[a-z]{2,})/gi;

/** Profile URLs for @handles the text ties to a network. A bare "@ada" says nothing. */
function findHandles(text: string): string[] {
  const urls: string[] = [];
  for (const [, label = "", handle = ""] of text.matchAll(LABEL_THEN_HANDLE)) {
    urls.push(handleUrl(label, handle));
  }
  for (const [, handle = "", label = ""] of text.matchAll(HANDLE_THEN_LABEL)) {
    urls.push(handleUrl(label, handle));
  }
  for (const [, handle = ""] of text.matchAll(TWITTER_CARD)) urls.push(profileUrl("x", handle));
  for (const [, handle = "", host = ""] of text.matchAll(MASTODON_HANDLE)) {
    urls.push(`https://${host.toLowerCase()}/@${handle}`);
  }
  return urls;
}

function handleUrl(label: string, handle: string): string {
  const network = LABELS[label.toLowerCase()];
  return network ? profileUrl(network, handle.replace(/[.-]+$/, "")) : "";
}

/**
 * Where a site states its own URL in code and config: Next.js `metadataBase: new URL("…")`
 * and `openGraph: { url }`, Astro `site:`, Gatsby `siteUrl`, a SITE_URL constant,
 * `alternates.canonical`, and `baseURL` from Hugo or a sitemap's constant. A `baseURL:`
 * option inside an object is an API client's (axios, OpenAI), so baseURL only counts as an
 * assignment or a top-level YAML key. (HTML head tags are read by noteHeadTags.)
 */
const SITE_CONFIG = [
  /\b(?:metadataBase|siteUrl|siteURL|site_url|SITE_URL|site|canonical)["']?\s*[:=]\s*(?:new\s+URL\(\s*)?["'`](https?:\/\/[^"'`\s]+)/g,
  /(?:\b(?:baseURL|baseUrl|base_url|BASE_URL)\s*=|^(?:baseURL|baseUrl|base_url)\s*:)\s*["'`](https?:\/\/[^"'`\s]+)/gm,
  /\bopenGraph\s*:\s*\{[^{}]*?\burl\s*:\s*["'`](https?:\/\/[^"'`\s]+)/g,
];

function findSiteConfig(text: string): string[] {
  return SITE_CONFIG.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => match[1] ?? ""),
  );
}

// ---------------------------------------------------------------------------
// Small helpers

/** A link to a feed: /feed, /rss, /atom, rss.xml, atom.xml, feed.xml, index.xml (Hugo). */
const FEED_PATH = /\/(?:feed|rss|atom)\/?$|\/(?:rss|atom|feed|index)\.xml$/i;
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
/** Values that are switches, not usernames: NEXT_PUBLIC_SHOW_GITHUB=true. */
const FLAG_WORDS = new Set(words("true false yes no on off null undefined none enabled disabled"));
/** Usernames that templates and docs use as placeholders (octocat is GitHub's example user). */
const PLACEHOLDERS = new Set(
  words(
    "username user handle name example johndoe john-doe janedoe jane-doe yourname " +
      "placeholder changeme undefined null xxx test octocat",
  ),
);

/**
 * Hosts that are never the owner's own site: networks, platforms, storage, CDNs and
 * placeholders. Hosting for the owner's site (vercel.app, netlify.app, github.io) is fine.
 */
const THIRD_PARTY_HOSTS = words(
  "github.com githubusercontent.com gitlab.com bitbucket.org linkedin.com x.com " +
    "twitter.com medium.com dev.to hashnode.com hashnode.dev substack.com t.me " +
    "telegram.me youtube.com youtu.be instagram.com facebook.com threads.net " +
    "bsky.app stackoverflow.com leetcode.com kaggle.com codepen.io dribbble.com " +
    "behance.net discord.com discord.gg reddit.com wikipedia.org vercel.com " +
    "netlify.com npmjs.com npmjs.org google.com googleapis.com gstatic.com " +
    "googleusercontent.com dropbox.com jsdelivr.net unpkg.com cloudflare.com " +
    "vercel-storage.com amazonaws.com cloudinary.com supabase.co firebaseio.com " +
    "imgur.com unsplash.com w3.org schema.org example.com example.org example.net",
).concat(MASTODON_INSTANCES);

function isThirdPartyHost(host: string): boolean {
  return (
    THIRD_PARTY_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`)) ||
    /^(?:api|cdn|static|assets|img|images|media|storage|files)\./.test(host) ||
    isLocalHost(host)
  );
}

/** localhost, an IP address, or a reserved name such as *.local or *.test. */
function isLocalHost(host: string): boolean {
  return (
    host === "localhost" ||
    /\.(?:local|localhost|test|example|invalid|internal)$/.test(host) ||
    /^[\d.]+$/.test(host) ||
    host.startsWith("[")
  );
}

function isGitHubUser(name: string): boolean {
  return profile("github", name) !== null;
}

/** A bare username: letters, digits, _ . - and at least one letter; not a yes/no switch. */
function isHandle(value: string): boolean {
  return (
    /^[A-Za-z0-9][\w.-]{0,99}$/.test(value) &&
    /[A-Za-z]/.test(value) &&
    !FLAG_WORDS.has(value.toLowerCase())
  );
}

/** "username", "your-username", "your_github_handle", "your-linkedin", "YourName"... */
function isPlaceholder(handle: string): boolean {
  const lower = handle.toLowerCase();
  return (
    PLACEHOLDERS.has(lower) ||
    lower.includes("username") ||
    /^your(?:[-_.]|user|name|handle|account|profile|id|github|twitter|login|linkedin)/.test(lower)
  );
}

/** An http(s) URL without credentials, or null. */
function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(trimUrl(raw.trim()));
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return withoutCredentials(url);
  } catch {
    return null;
  }
}

/** Removes user:password@ from a URL: a credential must never be passed on. */
function withoutCredentials(url: URL): URL {
  url.username = "";
  url.password = "";
  return url;
}

/** Drop punctuation a URL picked up from prose: "see https://ada.dev." or "(https://ada.dev)". */
function trimUrl(url: string): string {
  let trimmed = url.replace(/[.,;:!?*'"]+$/, "");
  while (trimmed.endsWith(")") && count(trimmed, "(") < count(trimmed, ")")) {
    trimmed = trimmed.slice(0, -1).replace(/[.,;:!?*'"]+$/, "");
  }
  return trimmed;
}

/** A list written as one string of words: words("a b c") → ["a", "b", "c"]. */
function words(list: string): string[] {
  return list.split(/\s+/).filter(Boolean);
}

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** The host without www., m. or mobile., lowercased: "www.GitHub.com" → "github.com". */
function bareHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, "");
}

/** The decoded, non-empty parts of a URL's path. */
function pathParts(url: URL): string[] {
  return url.pathname.split("/").filter(Boolean).map(safeDecode);
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Plain code-point order, the same on every machine (unlike localeCompare). */
function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// ---------------------------------------------------------------------------
// Ranking

interface Entry<T> {
  key: string;
  value: T;
  strength: number;
  count: number;
}

/**
 * Findings deduped by key and ranked: strongest evidence first, then most mentions, then
 * first seen. The first value seen for a key is the one kept.
 */
class Ranking<T> {
  private readonly entries = new Map<string, Entry<T>>();

  add(key: string, value: T, strength: number): void {
    const entry = this.entries.get(key);
    if (entry) {
      entry.strength = Math.max(entry.strength, strength);
      entry.count += 1;
    } else {
      this.entries.set(key, { key, value, strength, count: 1 });
    }
  }

  /** Entries in rank order. Array sort is stable, so ties keep their first-seen order. */
  ranked(): Entry<T>[] {
    return [...this.entries.values()].sort((a, b) => b.strength - a.strength || b.count - a.count);
  }

  values(): T[] {
    return this.ranked().map((entry) => entry.value);
  }
}

/** Everything found so far, one ranking per kind of finding. */
class Findings {
  readonly githubUsers = new Ranking<string>();
  /** Distinct repos linked per GitHub user (by lowercase user), to judge repo-only users. */
  readonly githubRepos = new Map<string, Set<string>>();
  readonly feeds = new Ranking<string>();
  readonly sites = new Ranking<string>();
  readonly documents = new Ranking<string>();
  readonly profiles = new Ranking<ProfileLink>();
  readonly emails = new Ranking<string>();
}
