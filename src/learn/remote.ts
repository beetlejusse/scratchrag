// Fetches what describes the owner outside the project: their GitHub profile, repositories,
// READMEs and merged pull requests; the posts of their blog feeds; the pages of their live
// site; and documents they link to, such as a resume. Each becomes plain-text MaterialDocs.
// A source that fails gives a warning, never an exception, and the text holds no volatile
// values (no star counts, no "updated" dates), so the same sources give the same material.
import { z } from "zod";
import { slugify } from "../core/chunker";
import { documentToText, documentTypeFromName, sniffDocument } from "./documents";
import { decodeEntities, type HtmlText, htmlToText, markdownToText } from "./text";
import type { Collected, DocumentType, Fetch, LearnWarning, MaterialDoc } from "./types";

/** How remote sources are fetched. */
export interface RemoteOptions {
  /** fetch, passed in so tests never touch the network. */
  fetch: Fetch;
  /** Per-request timeout in milliseconds. Default 15,000. */
  timeoutMs?: number;
  /** A GitHub token for a higher rate limit. Sent only to api.github.com. */
  githubToken?: string;
}

/** The User-Agent every request sends, so site owners can see who is reading. */
export const USER_AGENT = "scratchrag (+https://www.npmjs.com/package/scratchrag)";

const DEFAULT_TIMEOUT_MS = 15_000;
const MB = 1024 * 1024;
/** Web pages, READMEs, API responses and sitemaps. */
const MAX_PAGE_BYTES = 2 * MB;
/** Feeds carry whole posts: a full-content feed of 20 posts can pass 2 MB. */
const MAX_FEED_BYTES = 5 * MB;
const MAX_DOCUMENT_BYTES = 20 * MB;

// ---------------------------------------------------------------------------
// Downloading
// ---------------------------------------------------------------------------

/** A successful response, read in full. */
interface Download {
  /** The URL after redirects. */
  url: string;
  headers: Headers;
  bytes: Uint8Array;
}

/** A response with a status outside 200-299. */
class HttpError extends Error {
  override name = "HttpError";
  constructor(
    readonly status: number,
    readonly headers: Headers,
  ) {
    super(`HTTP ${status}`);
  }
}

interface DownloadLimits {
  maxBytes: number;
  headers?: Record<string, string>;
}

/**
 * GET a URL with the scratchrag User-Agent, a timeout and a size cap. Throws an HttpError
 * for a non-2xx status, and an Error with a plain message for timeouts, network failures
 * and responses larger than the cap.
 */
async function download(
  url: string,
  options: RemoteOptions,
  limits: DownloadLimits,
): Promise<Download> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const response = await options.fetch(url, {
      headers: { "User-Agent": USER_AGENT, ...limits.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new HttpError(response.status, response.headers);
    }
    const bytes = await readBody(response, limits.maxBytes);
    return { url: response.url || url, headers: response.headers, bytes };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new Error(failureMessage(error, timeoutMs));
  }
}

/** The body of a response, or an Error as soon as it passes `maxBytes`. */
async function readBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const tooLarge = () => new Error(`larger than ${maxBytes / MB} MB`);
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/** A short reason for a failed request: "timed out after 15 s", "fetch failed (ENOTFOUND)". */
function failureMessage(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return `timed out after ${timeoutMs / 1000} s`;
  }
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${error.message}${cause}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 404 || error.status === 410);
}

/**
 * The body as text, in the charset its byte order mark names, else the Content-Type's,
 * else the one the document declares itself (old hand-written pages and feeds), else UTF-8.
 */
function textOf(response: Download): string {
  const header = /charset=["']?([\w-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1];
  const charset =
    bomCharset(response.bytes) ?? header ?? declaredCharset(response.bytes) ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(response.bytes);
  } catch {
    return new TextDecoder().decode(response.bytes); // a charset TextDecoder does not know
  }
}

/** UTF-8 and UTF-16 files may start with a byte order mark, which wins over any label. */
function bomCharset(bytes: Uint8Array): string | undefined {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return "utf-8";
  if (a === 0xfe && b === 0xff) return "utf-16be";
  if (a === 0xff && b === 0xfe) return "utf-16le";
  return undefined;
}

/**
 * The charset in `<?xml encoding?>` (it opens the file, so it wins over markup quoted in a
 * feed's posts), else in `<meta charset>` or `<meta http-equiv=Content-Type>`.
 */
function declaredCharset(bytes: Uint8Array): string | undefined {
  const start = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 2048));
  const head = start.toString("latin1");
  return (
    /^\s*<\?xml\b[^>]*?encoding\s*=\s*["']([\w-]+)/i.exec(head)?.[1] ??
    /<meta\b[^>]*?charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]
  );
}

function failed(source: string, message: string): Collected {
  return { docs: [], warnings: [{ source, message }] };
}

// ---------------------------------------------------------------------------
// Small text helpers
// ---------------------------------------------------------------------------

/** Compare by UTF-16 code units: the same order on every machine, unlike localeCompare. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Cut text to `limit` characters, at a line break or a space when one is close. */
function capText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = limit - 1;
  const lineEnd = text.lastIndexOf("\n", room);
  const space = text.lastIndexOf(" ", room);
  let cut = lineEnd > room * 0.8 ? lineEnd : space > room * 0.8 ? space : room;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut--; // never split an emoji in two
  return `${text.slice(0, cut).trimEnd()}…`;
}

/** "Label: value" lines for the values that are set. */
function labelled(pairs: [string, string | null | undefined][]): string[] {
  return pairs.flatMap(([label, value]) => (value?.trim() ? [`${label}: ${value.trim()}`] : []));
}

/** The year of an ISO date such as "2021-03-04T10:00:00Z", or null. */
function yearOf(date: string | null | undefined): string | null {
  return /^(\d{4})-/.exec(date ?? "")?.[1] ?? null;
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

const GITHUB_API = "https://api.github.com";
const RAW_GITHUB = "https://raw.githubusercontent.com";
/** A GitHub username: letters, digits and single hyphens, at most 39 characters. */
const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
/** One page of the repository list: GitHub's maximum. */
const REPOS_PER_PAGE = 100;
/** READMEs are read for this many repositories, the most starred first. */
const MAX_READMES = 12;
const README_LIMIT = 4000;
/** File names tried for a README, in order (raw.githubusercontent.com is case-sensitive). */
const README_NAMES = ["README.md", "readme.md", "Readme.md"];

const optionalText = z.string().nullish();

const profileSchema = z.object({
  login: z.string(),
  html_url: z.string(),
  name: optionalText,
  bio: optionalText,
  company: optionalText,
  location: optionalText,
  blog: optionalText,
  twitter_username: optionalText,
  hireable: z.boolean().nullish(),
  created_at: optionalText,
});

const repoSchema = z.object({
  name: z.string(),
  html_url: z.string(),
  description: optionalText,
  fork: z.boolean().nullish(),
  language: optionalText,
  topics: z.array(z.string()).nullish(),
  homepage: optionalText,
  created_at: optionalText,
  archived: z.boolean().nullish(),
  stargazers_count: z.number().nullish(),
});

const pullSearchSchema = z.object({
  items: z.array(
    z.object({
      title: z.string(),
      html_url: z.string(),
      repository_url: z.string(),
      created_at: optionalText,
      closed_at: optionalText,
      pull_request: z.object({ merged_at: optionalText }).nullish(),
    }),
  ),
});

type Profile = z.infer<typeof profileSchema>;
type Repo = z.infer<typeof repoSchema>;
type PullRequest = z.infer<typeof pullSearchSchema>["items"][number];

/**
 * A GET for the GitHub REST API that turns every failure into a warning and returns null.
 * Once GitHub refuses requests (HTTP 403 or 429, or no requests left), later calls are
 * skipped, so one rate limit gives one warning.
 */
function gitHubApi(options: RemoteOptions, source: string, warnings: LearnWarning[]) {
  /** "open"; "spent" after a success that used the last request; "refused" once warned. */
  let limit: "open" | "spent" | "refused" = "open";
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(options.githubToken && { Authorization: `Bearer ${options.githubToken}` }),
  };
  const refuse = (reason: string) => {
    limit = "refused";
    warnings.push({
      source,
      message:
        `GitHub's rate limit was reached (${reason}), so the rest of GitHub is skipped this ` +
        "time. Without a token GitHub allows 60 requests an hour.",
    });
  };

  /** `what` names the request in warnings; `notFound` replaces the warning for a 404. */
  return async function get<T>(
    path: string,
    schema: z.ZodType<T>,
    what: string,
    notFound?: string,
  ): Promise<T | null> {
    if (limit === "spent") refuse("no requests left");
    if (limit === "refused") return null;
    try {
      const response = await download(`${GITHUB_API}${path}`, options, {
        maxBytes: MAX_PAGE_BYTES,
        headers,
      });
      // The last request allowed this hour still succeeds; the next ones would not.
      if (response.headers.get("x-ratelimit-remaining") === "0") limit = "spent";
      const parsed = schema.safeParse(JSON.parse(textOf(response)));
      if (parsed.success) return parsed.data;
      warnings.push({ source, message: `GitHub sent ${what} in an unexpected shape` });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 0;
      if (status === 403 || status === 429) {
        refuse(`HTTP ${status}`);
      } else if (notFound && isNotFound(error)) {
        warnings.push({ source, message: notFound });
      } else {
        warnings.push({ source, message: `Could not read ${what}: ${errorMessage(error)}` });
      }
    }
    return null;
  };
}

/**
 * Everything public GitHub says about a user: the profile, each repository they own (forks
 * skipped, most starred first) with the README of the top 12 appended, their profile README
 * (the `{user}/{user}` repository), and pull requests they got merged into other people's
 * repositories. Star counts, fork counts and push dates are left out of the text because
 * they change all the time. Ids: `github:profile`, `github:readme`, `github:repo:<name>`,
 * `github:contributions`. The token, if any, is sent only to api.github.com.
 */
export async function collectGitHub(user: string, options: RemoteOptions): Promise<Collected> {
  const source = `github:${user}`;
  if (!GITHUB_LOGIN.test(user)) return failed(source, `"${user}" is not a GitHub username`);

  const warnings: LearnWarning[] = [];
  const get = gitHubApi(options, source, warnings);
  const profile = await get(
    `/users/${user}`,
    profileSchema,
    `the GitHub profile of ${user}`,
    `There is no GitHub user named "${user}"`,
  );
  if (!profile) return { docs: [], warnings };
  const login = profile.login;
  const repoList = await get(
    `/users/${login}/repos?per_page=${REPOS_PER_PAGE}&sort=pushed`,
    z.array(repoSchema),
    "the repository list",
  );

  const isProfileRepo = (repo: Repo) => repo.name.toLowerCase() === login.toLowerCase();
  const repos = (repoList ?? [])
    .filter((repo) => !repo.fork && !isProfileRepo(repo))
    .sort(
      (a, b) =>
        (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0) || compareText(a.name, b.name),
    );
  // Without the whole list it is unknown whether a profile README exists, so it is tried
  // anyway: when the list failed, or when it is a full page of the most recently pushed.
  const wholeList = repoList !== null && repoList.length < REPOS_PER_PAGE;
  const profileRepo = repoList?.find(isProfileRepo)?.name ?? (wholeList ? undefined : login);

  const [profileReadme, ...readmes] = await Promise.all([
    profileRepo ? fetchReadme(login, profileRepo, options) : NO_README,
    ...repos.slice(0, MAX_READMES).map((repo) => fetchReadme(login, repo.name, options)),
  ]);
  for (const result of [profileReadme, ...readmes]) {
    if (result?.warning) warnings.push({ source, message: result.warning });
  }

  const pulls = await get(
    `/search/issues?q=author:${login}+type:pr+is:merged+-user:${login}&per_page=50&sort=created`,
    pullSearchSchema,
    "merged pull requests",
  );

  const docs: MaterialDoc[] = [
    {
      id: "github:profile",
      kind: "github",
      title: "GitHub profile",
      text: profileText(profile),
      url: profile.html_url,
    },
  ];
  const profileReadmeText = profileReadme?.text ? cleanProfileReadme(profileReadme.text) : "";
  if (profileReadmeText) {
    docs.push({
      id: "github:readme",
      kind: "github",
      title: "GitHub profile README",
      text: profileReadmeText,
      url: `https://github.com/${login}/${profileRepo ?? login}`,
    });
  }
  repos.forEach((repo, index) => {
    const readme = readmes[index]?.text;
    docs.push({
      id: `github:repo:${repo.name}`,
      kind: "github",
      title: `GitHub repo ${repo.name}`,
      text: repoText(login, repo, readme ? cleanReadme(readme) : ""),
      url: repo.html_url,
    });
  });
  if (pulls && pulls.items.length > 0) {
    docs.push({
      id: "github:contributions",
      kind: "github",
      title: "Open-source contributions",
      text: contributionsText(login, pulls.items),
    });
  }
  return { docs, warnings };
}

function profileText(profile: Profile): string {
  const twitter = profile.twitter_username;
  return [
    `GitHub profile: ${profile.login} (${profile.html_url})`,
    ...labelled([
      ["Name", profile.name],
      ["Bio", profile.bio],
      ["Company", profile.company],
      ["Location", profile.location],
      ["Website", profile.blog],
      ["X (Twitter)", twitter && `@${twitter} (https://x.com/${twitter})`],
      ["Available for hire", profile.hireable ? "yes" : null],
      ["On GitHub since", yearOf(profile.created_at)],
    ]),
  ].join("\n");
}

function repoText(login: string, repo: Repo, readme: string): string {
  const lines = [
    `GitHub repository ${login}/${repo.name} (${repo.html_url})`,
    ...labelled([
      ["Description", repo.description],
      ["Language", repo.language],
      ["Topics", repo.topics?.join(", ")],
      ["Website", repo.homepage],
      ["Created", yearOf(repo.created_at)],
      ["Archived", repo.archived ? "yes (read-only)" : null],
    ]),
  ];
  return readme ? `${lines.join("\n")}\n\nREADME:\n${readme}` : lines.join("\n");
}

/** "owner/repo — title (url, year)" lines, grouped by repository, newest first within each. */
function contributionsText(login: string, pulls: PullRequest[]): string {
  const rows = pulls.map((pull) => ({
    repo: pull.repository_url.replace(/^.*\/repos\//, ""),
    date: pull.pull_request?.merged_at ?? pull.closed_at ?? pull.created_at ?? "",
    pull,
  }));
  rows.sort(
    (a, b) =>
      compareText(a.repo.toLowerCase(), b.repo.toLowerCase()) ||
      compareText(b.date, a.date) ||
      compareText(a.pull.html_url, b.pull.html_url),
  );
  const lines = rows.map(({ repo, date, pull }) => {
    const year = yearOf(date);
    return `- ${repo} — ${pull.title.trim()} (${pull.html_url}${year ? `, ${year}` : ""})`;
  });
  return [
    `Pull requests by ${login} merged into other people's repositories on GitHub:`,
    ...lines,
  ].join("\n");
}

interface Readme {
  /** The Markdown, or null when the repository has none (or it could not be read). */
  text: string | null;
  warning?: string;
}

const NO_README: Readme = { text: null };

/** A README from raw.githubusercontent.com (README.md, then readme.md); a missing one is no warning. */
async function fetchReadme(login: string, repo: string, options: RemoteOptions): Promise<Readme> {
  for (const name of README_NAMES) {
    const url = `${RAW_GITHUB}/${login}/${repo}/HEAD/${name}`;
    try {
      return { text: textOf(await download(url, options, { maxBytes: MAX_PAGE_BYTES })) };
    } catch (error) {
      if (isNotFound(error)) continue;
      return {
        text: null,
        warning: `Could not read the README of ${repo}: ${errorMessage(error)}`,
      };
    }
  }
  return NO_README;
}

/** Fenced code blocks: install commands and usage samples say how to use a project, not what it is. */
const FENCED_CODE =
  /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\n|$)|$(?![\s\S]))/gm;

/** A repository README as plain text: no code, badges, images or HTML, at most 4,000 characters. */
function cleanReadme(markdown: string): string {
  const prose = withoutGeneratedSections(markdown).replace(FENCED_CODE, "");
  return capText(markdownToText(prose), README_LIMIT);
}

/**
 * Blocks that a GitHub Action rewrites on a schedule, between marker comments such as
 * <!--START_SECTION:waka--> ... <!--END_SECTION:waka--> or <!-- NAME:START --> ...
 * <!-- NAME:END --> (coding time, recent activity, latest posts, contributor lists). They
 * change every few hours, which would make the material differ on every build.
 */
const GENERATED_SECTION =
  /<!--\s*(?:START_SECTION:[\w.-]+|[\w.-]+:START)\b[^>]*-->[\s\S]*?<!--\s*(?:END_SECTION:[\w.-]+|[\w.-]+:END)\b[^>]*-->/gi;

function withoutGeneratedSections(markdown: string): string {
  return markdown.replace(GENERATED_SECTION, "\n");
}

// Profile READMEs list skills as badge images ("![TypeScript](https://img.shields.io/...)"),
// so there the images become words before the rest is cleaned like any README.

/**
 * Alt texts (and image paths) that name the picture or a stats card, not a skill. Whole
 * words only, so "GraphQL", "Photography" and "Typography" stay skills.
 */
const GENERIC_ALT =
  /^(?:badge|image|img|icon|logo|gif|banner|header|screenshot|demo|preview|photo|picture|avatar|svg|png|jpe?g)s?$|\b(?:stats|streaks?|troph(?:y|ies)|views|visitors?|hits|counter|graph|activity|top.?lang\w*|snake|contributions?|wakatime|typing)\b/i;

/** The words a badge image stands for: its alt text, or the label in a shields.io or skillicons URL. */
function badgeLabel(alt: string, src: string): string {
  const cleanAlt = alt.trim().replace(/\s+(?:badge|logo|icon)$/i, "");
  if (cleanAlt && !GENERIC_ALT.test(cleanAlt)) return cleanAlt;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return "";
  }
  if (GENERIC_ALT.test(url.pathname)) return "";
  if (url.hostname === "skillicons.dev")
    return (url.searchParams.get("i") ?? "").split(",").join(", ");
  const badge =
    url.hostname === "img.shields.io" ? /^\/badge\/(.+?)(?:\.svg)?$/.exec(url.pathname) : null;
  return badge?.[1] ? shieldsLabel(badge[1]) : "";
}

/**
 * The text of a shields.io static badge path, "label-message-color" or "message-color":
 * in that syntax "--" is a dash, "__" an underscore and "_" a space; the color goes.
 */
function shieldsLabel(path: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    decoded = path;
  }
  // Split on single dashes only; "--" stays inside a part.
  const parts = (decoded.match(/(?:[^-]|--)+/g) ?? []).map((part) =>
    part
      .replace(/--/g, "-")
      .replace(/__?/g, (underscores) => (underscores === "__" ? "_" : " "))
      .trim(),
  );
  if (parts.length > 1) parts.pop();
  return parts.filter(Boolean).join(" ");
}

function attribute(tag: string, name: string): string {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

/**
 * A badge becomes "label, " so a row of them reads as a list; an unreadable one disappears.
 * A linked badge keeps its link when it leads to a page of its own, such as a profile
 * (linkedin.com/in/ada) or an email address, but not to a home page (typescriptlang.org).
 */
function badgeText(alt: string, src: string, href = ""): string {
  const label = badgeLabel(alt, src);
  if (!label) return " ";
  return isProfileLink(href) ? ` ${label} (${href.trim()}), ` : ` ${label}, `;
}

/** mailto:, or an http(s) link below a site's root: "x.com/ada", not "typescriptlang.org/". */
function isProfileLink(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return false;
  }
  if (url.protocol === "mailto:") return true;
  return /^https?:$/.test(url.protocol) && url.pathname.replace(/\/+$/, "") !== "";
}

/** The profile README as plain text, with skill badges turned into their names. */
function cleanProfileReadme(markdown: string): string {
  const image = String.raw`!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)`;
  const htmlImage = String.raw`<img\b(?:[^>"']|"[^"]*"|'[^']*')*>`;
  const withWords = withoutGeneratedSections(markdown)
    .replace(FENCED_CODE, "")
    // A linked badge, [![alt](src)](href) or <a href><img></a>, is its label (and link).
    .replace(
      new RegExp(String.raw`\[\s*${image}\s*\]\(\s*<?([^)\s>]*)>?[^)]*\)`, "g"),
      (_m, alt: string, src: string, href: string) => badgeText(alt, src, href),
    )
    .replace(
      new RegExp(String.raw`<a\b([^>]*)>\s*(${htmlImage})\s*</a\s*>`, "gi"),
      (_m, anchor: string, tag: string) =>
        badgeText(attribute(tag, "alt"), attribute(tag, "src"), attribute(anchor, "href")),
    )
    .replace(new RegExp(image, "g"), (_m, alt: string, src: string) => badgeText(alt, src))
    .replace(new RegExp(htmlImage, "gi"), (tag) =>
      badgeText(attribute(tag, "alt"), attribute(tag, "src")),
    );
  const cleaned = markdownToText(withWords)
    .split("\n")
    .map((line) => line.replace(/\s+,/g, ",").replace(/,\s*$/, "").trimEnd())
    .join("\n");
  return capText(cleaned, README_LIMIT);
}

// ---------------------------------------------------------------------------
// XML (feeds and sitemaps), read with a few regular expressions
// ---------------------------------------------------------------------------

interface XmlElement {
  /** The opening tag, with its attributes. */
  tag: string;
  /** Everything between the opening and closing tags ("" for <a/>). */
  inner: string;
}

/**
 * CDATA sections become ordinary escaped text, so the HTML inside a post can never be
 * mistaken for the feed's own tags; one entity decoding later brings the HTML back.
 */
function escapeCdata(xml: string): string {
  return xml
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, content: string) =>
      content.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    )
    .replace(/<!--[\s\S]*?-->/g, "");
}

/** Every <name>...</name> or <name/> element, in order (not nested ones of the same name). */
function elements(xml: string, name: string): XmlElement[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const attributes = `(?:[^>"'/]|"[^"]*"|'[^']*'|/(?!>))*`;
  const pattern = new RegExp(
    String.raw`(<${escaped}(?=[\s/>])${attributes})(?:/>|>([\s\S]*?)</${escaped}\s*>)`,
    "gi",
  );
  return [...xml.matchAll(pattern)].map((match) => ({
    tag: match[1] ?? "",
    inner: match[2] ?? "",
  }));
}

/** The text of the first child element with one of the names, entities decoded once. */
function childText(xml: string, names: string[]): string {
  for (const name of names) {
    const found = elements(xml, name)[0];
    if (found) return decodeEntities(found.inner).trim();
  }
  return "";
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

/** One post of an RSS or Atom feed. */
export interface FeedItem {
  title: string;
  /** The post's URL, as the feed gives it (it may be relative). */
  link: string;
  /** The publication date as YYYY-MM-DD, or "" when the feed gives none. */
  date: string;
  categories: string[];
  /** The post's HTML: the full content when the feed has it, else the summary. */
  html: string;
}

/** Posts kept per feed, the newest first. */
const MAX_FEED_ITEMS = 20;
const FEED_TEXT_LIMIT = 3000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * The posts of an RSS 2.0, RSS 1.0 or Atom feed, in feed order. RSS: `item` with `title`,
 * `link` (or a permalink `guid`), `pubDate` (or `dc:date`), `category`, and
 * `content:encoded` before `description`. Atom: `entry` with `title`, the alternate
 * `link href`, `published` (or `updated`), `category term`, and `content` before
 * `summary`. CDATA and entities are decoded. Anything else gives an empty list.
 */
export function parseFeed(xml: string): FeedItem[] {
  const source = escapeCdata(xml);
  const items = elements(source, "item");
  if (items.length > 0) return items.map((item) => rssItem(item.inner));
  return elements(source, "entry").map((entry) => atomItem(entry.inner));
}

function rssItem(xml: string): FeedItem {
  const guid = elements(xml, "guid")[0];
  const permalink =
    guid && attribute(guid.tag, "isPermaLink") !== "false" ? decodeEntities(guid.inner).trim() : "";
  const linkHref = elements(xml, "link")
    .map((link) => attribute(link.tag, "href"))
    .find(Boolean);
  // Feed readers show RSS titles as HTML, so feeds escape them twice ("Tom &amp;amp; Jerry").
  const asHtml = (value: string) => collapse(decodeEntities(value));
  return {
    title: asHtml(childText(xml, ["title"])),
    link: childText(xml, ["link"]) || linkHref || (/^https?:\/\//.test(permalink) ? permalink : ""),
    date: feedDate(childText(xml, ["pubDate", "dc:date", "published", "updated"])),
    categories: unique(
      elements(xml, "category").map((category) => asHtml(decodeEntities(category.inner))),
    ),
    html: childText(xml, ["content:encoded", "description"]),
  };
}

function atomItem(xml: string): FeedItem {
  const links = elements(xml, "link").map((link) => ({
    rel: attribute(link.tag, "rel") || "alternate",
    type: attribute(link.tag, "type"),
    href: attribute(link.tag, "href"),
  }));
  const alternates = links.filter((link) => link.rel === "alternate" && link.href);
  const link = alternates.find((l) => /html/i.test(l.type)) ?? alternates[0];
  const categories = elements(xml, "category").map(
    (category) =>
      attribute(category.tag, "term") ||
      attribute(category.tag, "label") ||
      decodeEntities(category.inner),
  );
  return {
    title: collapse(atomText(elements(xml, "title")[0], true)),
    link: link?.href ?? "",
    date: feedDate(childText(xml, ["published", "updated", "issued", "modified"])),
    categories: unique(categories.map(collapse)),
    html: atomText(elements(xml, "content")[0] ?? elements(xml, "summary")[0], false),
  };
}

/**
 * An Atom text construct. type="text" (the default) is escaped text; type="html" is
 * escaped HTML; type="xhtml" is markup inline. With `plain`, HTML becomes text (for titles).
 */
function atomText(element: XmlElement | undefined, plain: boolean): string {
  if (!element) return "";
  const type = attribute(element.tag, "type").toLowerCase();
  const isMarkup = type === "html" || type === "xhtml" || type === "text/html";
  const value = type === "xhtml" ? element.inner.trim() : decodeEntities(element.inner).trim();
  if (!isMarkup) return plain ? value : escapeHtml(value);
  return plain ? htmlToText(value).text : value;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

/**
 * A feed date as YYYY-MM-DD, taken as written: ISO 8601 ("2024-05-01T09:00:00+02:00"),
 * RFC 822 ("Wed, 01 May 2024 09:00:00 GMT") or "May 1, 2024". "" when unknown. Date.parse
 * is not used: it reads such dates in the machine's time zone, so the day would depend on
 * where learn runs.
 */
function feedDate(value: string): string {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dayFirst = /(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/i.exec(value);
  const monthFirst = /\b([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(value);
  return (
    (dayFirst && ymd(dayFirst[3], dayFirst[2], dayFirst[1])) ||
    (monthFirst && ymd(monthFirst[3], monthFirst[1], monthFirst[2])) ||
    ""
  );
}

/** "2024-05-01" from "2024", "May" and "1"; "" when the month is not a month. */
function ymd(year = "", monthName = "", day = ""): string {
  const month = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase());
  if (month < 0) return "";
  return `${year}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** Tracking parameters feeds add to links: utm_* everywhere, source=rss... on Medium. */
function withoutTracking(link: string): string {
  try {
    const url = new URL(link);
    for (const key of [...url.searchParams.keys()]) {
      const value = url.searchParams.get(key) ?? "";
      if (/^utm_/i.test(key) || (key === "source" && /^rss/i.test(value)))
        url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return link;
  }
}

/** Lines blog platforms add to every post: Medium's footer, Substack's subscribe box. */
const PLATFORM_LINES = [
  /was originally published in .* on Medium, where people are continuing the conversation/i,
  /^Thanks for reading .*! Subscribe for free to receive new posts/i,
];

/** The text of a post, without the platform's boilerplate, capped at 3,000 characters. */
function postText(html: string, baseUrl: string): string {
  const text = htmlToText(html, baseUrl)
    .text.split("\n")
    .filter((line) => !PLATFORM_LINES.some((pattern) => pattern.test(line)))
    .join("\n");
  return capText(text, FEED_TEXT_LIMIT);
}

/**
 * The newest 20 posts of an RSS or Atom feed, one "feed" doc each (id `feed:<link>`) with
 * the title, date, link, categories and the post's text (at most 3,000 characters). When
 * the URL gives an HTML page that advertises a feed, that feed is read instead.
 */
export async function collectFeed(url: string, options: RemoteOptions): Promise<Collected> {
  const source = `feed:${url}`;
  try {
    const { items, feedUrl } = await readFeed(url, options);
    if (items.length === 0) return failed(source, `No posts found in the feed ${url}`);
    const docs = newestFirst(items)
      .slice(0, MAX_FEED_ITEMS)
      .flatMap((item) => feedDoc(item, feedUrl));
    return { docs: uniqueById(docs), warnings: [] };
  } catch (error) {
    return failed(source, `Could not read the feed ${url}: ${errorMessage(error)}`);
  }
}

async function readFeed(
  url: string,
  options: RemoteOptions,
): Promise<{ items: FeedItem[]; feedUrl: string }> {
  const response = await download(url, options, { maxBytes: MAX_FEED_BYTES });
  const xml = textOf(response);
  const items = parseFeed(xml);
  if (items.length > 0 || !looksLikeHtml(xml)) return { items, feedUrl: response.url };
  // A blog's home page instead of its feed: follow the feed it advertises, once.
  const advertised = htmlToText(xml, response.url).feeds[0];
  if (!advertised) throw new Error("got a web page, not an RSS or Atom feed");
  const feed = await download(advertised, options, { maxBytes: MAX_FEED_BYTES });
  return { items: parseFeed(textOf(feed)), feedUrl: feed.url };
}

/** Newest first; posts without a date keep their feed order, after the dated ones. */
function newestFirst(items: FeedItem[]): FeedItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => compareText(b.item.date, a.item.date) || a.index - b.index)
    .map(({ item }) => item);
}

function feedDoc(item: FeedItem, feedUrl: string): MaterialDoc[] {
  const link = item.link ? withoutTracking(resolveUrl(item.link, feedUrl)) : "";
  const body = postText(item.html, link || feedUrl);
  if (!item.title && !body) return [];
  const title = item.title || "Untitled post";
  const header = labelled([
    ["Blog post", title],
    ["Published", item.date],
    ["Link", link],
    ["Categories", item.categories.join(", ")],
  ]);
  return [
    {
      id: link ? `feed:${link}` : `feed:${feedUrl}#${slugify(title)}`,
      kind: "feed",
      title,
      text: body ? `${header.join("\n")}\n\n${body}` : header.join("\n"),
      ...(link && { url: link }),
    },
  ];
}

function resolveUrl(href: string, base: string): string {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

function uniqueById(docs: MaterialDoc[]): MaterialDoc[] {
  const seen = new Set<string>();
  return docs.filter((doc) => !seen.has(doc.id) && seen.add(doc.id));
}

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------

interface RobotsRule {
  allow: boolean;
  /** A path pattern: `*` matches anything, a final `$` anchors the end. */
  pattern: string;
}

interface Robots {
  /** The rules for scratchrag's own group if there is one, else for `User-agent: *`. */
  rules: RobotsRule[];
  /** Sitemap URLs the file lists. */
  sitemaps: string[];
}

/** The product token scratchrag answers to in robots.txt. */
const ROBOTS_AGENT = "scratchrag";

/**
 * Parse robots.txt (RFC 9309): groups of User-agent lines followed by Allow and Disallow
 * rules. scratchrag follows the group that names it, else the `*` group.
 */
function parseRobots(text: string): Robots {
  const groups: { agents: string[]; rules: RobotsRule[]; hasRules: boolean }[] = [];
  const sitemaps: string[] = [];
  let group: (typeof groups)[number] | undefined;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    // The value is trimmed afterwards: a lazy `(.*?)\s*$` is slow on a long run of spaces.
    const match = /^\s*([a-z-]+)\s*:(.*)$/i.exec(raw.replace(/#.*/, ""));
    if (!match) continue;
    const key = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").trim();
    if (key === "user-agent") {
      if (!group || group.hasRules) {
        group = { agents: [], rules: [], hasRules: false };
        groups.push(group);
      }
      group.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && group) {
      group.hasRules = true;
      // An empty "Disallow:" allows everything, which is the default anyway.
      if (value) group.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "sitemap" && value) {
      sitemaps.push(value);
    }
  }
  const own = groups.filter((g) => g.agents.includes(ROBOTS_AGENT));
  const chosen = own.length > 0 ? own : groups.filter((g) => g.agents.includes("*"));
  return { rules: chosen.flatMap((g) => g.rules), sitemaps };
}

/** Whether a path may be crawled: the longest matching rule wins, Allow on a tie. */
function robotsAllow(path: string, rules: RobotsRule[]): boolean {
  let best: RobotsRule | undefined;
  for (const rule of rules) {
    if (!robotsMatch(rule.pattern, path)) continue;
    const longer = !best || rule.pattern.length > best.pattern.length;
    const tieWon = best && rule.pattern.length === best.pattern.length && rule.allow;
    if (longer || tieWon) best = rule;
  }
  return best?.allow ?? true;
}

/**
 * Whether a rule's pattern matches the start of a path: `*` stands for any run of
 * characters and a final `$` for the end of the path. The text between the stars is found
 * left to right, each piece as early as it occurs, which is always enough and takes one
 * pass. (As a regular expression each `*` became `.*`, and a few of them could take
 * minutes on a long path.)
 */
function robotsMatch(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const [first = "", ...pieces] = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(first)) return false;
  let at = first.length;
  for (const [index, piece] of pieces.entries()) {
    if (anchored && index === pieces.length - 1) {
      return path.endsWith(piece) && path.length - piece.length >= at;
    }
    const found = path.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  return !anchored || at === path.length;
}

// ---------------------------------------------------------------------------
// Site crawl
// ---------------------------------------------------------------------------

const DEFAULT_MAX_PAGES = 25;
/** Without a sitemap, links are followed this many clicks from the start page. */
const MAX_DEPTH = 2;
/** Pages with less text than this (after the shared navigation is removed) are not material. */
const MIN_PAGE_CHARS = 200;
/** Pages fetched at the same time. */
const CONCURRENCY = 4;
/** Child sitemaps read from a sitemap index. */
const MAX_CHILD_SITEMAPS = 10;

/** Links to files, not pages. */
const ASSET =
  /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|css|js|mjs|cjs|map|json|xml|txt|rss|atom|pdf|docx?|pptx?|xlsx?|odt|odp|ods|rtf|csv|zip|gz|tgz|rar|7z|mp3|mp4|m4a|wav|ogg|webm|mov|avi|woff2?|ttf|otf|eot|wasm)$/i;
/**
 * Never pages: framework and CMS asset folders anywhere in the path, and endpoints at the
 * root (/api, /feed, /rss). A page such as /projects/api is still a page.
 */
const NOT_A_PAGE =
  /(?:^|\/)(?:_next|_nuxt|_astro|_app|cdn-cgi|wp-admin|wp-json|wp-content)(?:\/|$)|^\/(?:api|feed|rss)(?:\/|$)/i;

/** What the crawl may visit: one site (with or without www), under one path. */
interface Site {
  /** The start URL's origin, e.g. "https://ada.dev": every page URL is written with it. */
  origin: string;
  /** "/" for a whole site, "/portfolio" for a site under a path (e.g. GitHub Pages). */
  scope: string;
  rules: RobotsRule[];
}

interface Page {
  url: string;
  html: HtmlText;
}

/**
 * A page; a failure worth a warning; or a page skipped quietly (missing, not HTML...).
 * `movedTo` is set when the page redirected to another site.
 */
type PageResult = { page: Page } | { error: string } | { skipped: string; movedTo?: string };

/** What a crawl found, with its problems as warning messages. */
interface Crawl {
  docs: MaterialDoc[];
  feeds: string[];
  problems: string[];
}

/**
 * Read the live site: same origin only, honouring robots.txt (`Disallow` for
 * `User-agent: *`, or for scratchrag). The pages come from the sitemap (robots.txt's
 * Sitemap lines, else /sitemap.xml, one level of sitemap index) or, without one, by
 * following links from the start page up to two clicks deep; assets, fragments and query
 * strings are skipped. At most `maxPages` pages (default 25) are fetched; the start URL is
 * always the first. One "web" doc per page with at least 200 characters of its own text
 * (lines shared by most pages, such as navigation and footers, are kept on the first such
 * doc only), id `web:<url>`. Also returns the RSS/Atom feeds the pages advertise. When the
 * start page redirects to another site (a netlify.app or github.io address that moved to
 * the owner's domain), that site is crawled instead, under its own robots.txt.
 */
export async function crawlSite(
  baseUrl: string,
  options: RemoteOptions & { maxPages?: number },
): Promise<Collected & { feeds: string[] }> {
  const source = `site:${baseUrl}`;
  const maxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES);
  const { docs, feeds, problems } = await crawlFrom(baseUrl, options, maxPages, 1);
  return { docs, warnings: problems.map((message) => ({ source, message })), feeds };
}

/** The crawl, from a start URL. `moves`: how many times a start page that moved is followed. */
async function crawlFrom(
  baseUrl: string,
  options: RemoteOptions,
  maxPages: number,
  moves: number,
): Promise<Crawl> {
  const stop = (problem: string): Crawl => ({ docs: [], feeds: [], problems: [problem] });

  const start = parseStartUrl(baseUrl);
  if (!start) return stop(`${baseUrl} is not an http(s) URL`);
  const robots = await readRobots(start.origin, options);
  if ("error" in robots) {
    return stop(
      `Could not read ${start.origin}/robots.txt (${robots.error}), so the site was not crawled`,
    );
  }
  const site: Site = { origin: start.origin, scope: start.scope, rules: robots.rules };
  const startUrl = crawlableUrl(start.href, site);
  if (!startUrl) {
    const blocked = !robotsAllow(new URL(start.href).pathname, site.rules);
    const reason = blocked ? "robots.txt does not allow reading it" : "it is not a web page";
    return stop(`${start.href} was not crawled: ${reason}`);
  }

  const first = await fetchPage(startUrl, site, options);
  if ("movedTo" in first && first.movedTo && moves > 0 && samePage(start.href, first.movedTo)) {
    return crawlFrom(first.movedTo, options, maxPages, moves - 1);
  }
  if (!("page" in first)) {
    const reason = "error" in first ? first.error : `${startUrl} ${first.skipped}`;
    return stop(`Could not read the site: ${reason}`);
  }

  const seeds = maxPages > 1 ? await sitemapUrls(site, robots.sitemaps, options) : [];
  const crawl = await crawlPages(first.page, seeds, site, maxPages, options);

  const docs = pageDocs(crawl.pages);
  const problems = [...crawl.errors];
  if (docs.length === 0) {
    problems.push(
      `The pages of ${site.origin} have almost no text in their HTML (is the site rendered in the browser?)`,
    );
  }
  return { docs, feeds: unique(crawl.pages.flatMap((page) => page.html.feeds)), problems };
}

function parseStartUrl(baseUrl: string): { href: string; origin: string; scope: string } | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // A file such as /portfolio/index.html scopes the crawl to its folder.
  const path = url.pathname.replace(/\/{2,}/g, "/");
  const folder = /\.[a-z\d]+$/i.test(path) ? path.replace(/\/[^/]*$/, "") : path;
  const scope = folder.replace(/\/+$/, "") || "/";
  return { href: url.href, origin: url.origin, scope };
}

/** robots.txt: missing (4xx) allows everything; a server error means do not crawl (RFC 9309). */
async function readRobots(
  origin: string,
  options: RemoteOptions,
): Promise<Robots | { error: string }> {
  try {
    const response = await download(`${origin}/robots.txt`, options, { maxBytes: MAX_PAGE_BYTES });
    return parseRobots(textOf(response));
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) return { rules: [], sitemaps: [] };
    return { error: errorMessage(error) };
  }
}

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

function sameSite(url: URL, site: Site): boolean {
  return (
    /^https?:$/.test(url.protocol) &&
    bareHost(url.hostname) === bareHost(new URL(site.origin).hostname)
  );
}

/**
 * A link in the canonical form the crawl uses (site origin, no fragment or query, no
 * trailing slash or index.html), or null when it must not be crawled: another site,
 * outside the scope, an asset, or disallowed by robots.txt.
 */
function crawlableUrl(href: string, site: Site): string | null {
  let url: URL;
  try {
    url = new URL(href, site.origin);
  } catch {
    return null;
  }
  if (!sameSite(url, site)) return null;
  // To a web server "//about" is "/about"; read as a link it would name a host, "about".
  const canonical = new URL(site.origin);
  canonical.pathname = url.pathname.replace(/\/{2,}/g, "/").replace(/\/index\.html?$/i, "/");
  if (canonical.pathname.length > 1) canonical.pathname = canonical.pathname.replace(/\/+$/, "");
  const path = canonical.pathname;
  const inScope = site.scope === "/" || path === site.scope || path.startsWith(`${site.scope}/`);
  if (!inScope || ASSET.test(path) || NOT_A_PAGE.test(path)) return null;
  if (!robotsAllow(path, site.rules)) return null;
  return canonical.pathname === "/" ? site.origin : canonical.href;
}

/**
 * One page as text. A missing page, a response that is not HTML and a redirect away from
 * the site (a blog hosted elsewhere, say) are skipped quietly; other failures are errors.
 */
async function fetchPage(url: string, site: Site, options: RemoteOptions): Promise<PageResult> {
  let response: Download;
  try {
    response = await download(url, options, { maxBytes: MAX_PAGE_BYTES });
  } catch (error) {
    if (isNotFound(error)) return { skipped: "was not found (HTTP 404)" };
    return { error: `Could not read ${url}: ${errorMessage(error)}` };
  }
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  const html = textOf(response);
  const isHtml =
    type === "" ? looksLikeHtml(html) : /text\/html|application\/xhtml\+xml/.test(type);
  if (!isHtml) return { skipped: `is not an HTML page (${type || "no content type"})` };
  const finalUrl = crawlableUrl(response.url, site);
  if (!finalUrl) {
    const skipped = `redirects to ${response.url}, outside the site`;
    return isOtherSite(response.url, site) ? { skipped, movedTo: response.url } : { skipped };
  }
  return { page: { url: finalUrl, html: htmlToText(html, response.url) } };
}

/**
 * Whether a redirect kept the page and changed only the domain, as a site that moved does
 * ("ada.netlify.app/" to "ada.dev/"). A sign-in wall ("vercel.com/login?next=...") does not.
 */
function samePage(from: string, to: string): boolean {
  const path = (url: URL) => url.pathname.replace(/\/+$/, "");
  try {
    const target = new URL(to);
    return target.search === "" && path(target) === path(new URL(from));
  } catch {
    return false;
  }
}

function isOtherSite(url: string, site: Site): boolean {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && !sameSite(parsed, site);
  } catch {
    return false;
  }
}

/**
 * The page URLs of the first sitemap that lists pages in the crawl's scope, top-level pages
 * first. robots.txt's sitemaps are tried first, then the usual places under the start path
 * (a robots.txt at the domain's root may list only the sitemap of another site under it).
 */
async function sitemapUrls(
  site: Site,
  listed: string[],
  options: RemoteOptions,
): Promise<string[]> {
  const folder = site.scope === "/" ? "" : site.scope;
  const candidates = unique([
    ...listed.filter((url) => crawlableSitemap(url, site)),
    `${site.origin}${folder}/sitemap.xml`,
    `${site.origin}${folder}/sitemap-index.xml`,
  ]);

  for (const sitemap of candidates) {
    const locations = await readSitemap(sitemap, site, options);
    const pages = unique(locations.map((loc) => crawlableUrl(loc, site) ?? ""));
    if (pages.length > 0) return byDepth(pages);
  }
  return [];
}

function crawlableSitemap(url: string, site: Site): boolean {
  try {
    return sameSite(new URL(url), site);
  } catch {
    return false;
  }
}

/** The <loc> URLs of a sitemap, following one level of sitemap index. Failures give []. */
async function readSitemap(url: string, site: Site, options: RemoteOptions): Promise<string[]> {
  const xml = await fetchXml(url, options);
  if (!/<sitemapindex[\s>]/i.test(xml)) return sitemapLocations(xml, "url");
  const children = sitemapLocations(xml, "sitemap")
    .filter((child) => crawlableSitemap(child, site))
    .slice(0, MAX_CHILD_SITEMAPS);
  const lists = await Promise.all(
    children.map(async (child) => sitemapLocations(await fetchXml(child, options), "url")),
  );
  return lists.flat();
}

async function fetchXml(url: string, options: RemoteOptions): Promise<string> {
  try {
    return textOf(await download(url, options, { maxBytes: MAX_PAGE_BYTES }));
  } catch {
    return ""; // no sitemap: the crawl follows links instead
  }
}

function sitemapLocations(xml: string, entry: "url" | "sitemap"): string[] {
  return elements(escapeCdata(xml), entry)
    .map((element) => childText(element.inner, ["loc"]))
    .filter(Boolean);
}

/** Shallow paths first (/about before /blog/a-post), keeping the sitemap's order otherwise. */
function byDepth(urls: string[]): string[] {
  const depth = (url: string) => new URL(url).pathname.split("/").filter(Boolean).length;
  return urls
    .map((url, index) => ({ url, index }))
    .sort((a, b) => depth(a.url) - depth(b.url) || a.index - b.index)
    .map(({ url }) => url);
}

/**
 * Fetch pages in a fixed order, a few at a time: the sitemap's pages when there are any,
 * else breadth-first along links. Results are handled in queue order, so the pages found
 * never depend on which response arrived first.
 */
async function crawlPages(
  first: Page,
  seeds: string[],
  site: Site,
  maxPages: number,
  options: RemoteOptions,
): Promise<{ pages: Page[]; errors: string[] }> {
  // A sitemap that lists only the start page says nothing more: follow links then.
  const followLinks = seeds.every((url) => url === first.url);
  const pages: Page[] = [first];
  const errors: string[] = [];
  const seen = new Set([first.url]);
  const queue: { url: string; depth: number }[] = [];
  const enqueue = (urls: string[], depth: number) => {
    for (const url of urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      queue.push({ url, depth });
    }
  };
  const links = (page: Page) => page.html.links.flatMap((link) => crawlableUrl(link, site) ?? []);

  enqueue(followLinks ? links(first) : seeds, 1);
  let fetched = 1;
  while (queue.length > 0 && fetched < maxPages) {
    const batch = queue.splice(0, Math.min(CONCURRENCY, maxPages - fetched));
    fetched += batch.length;
    const results = await Promise.all(batch.map((item) => fetchPage(item.url, site, options)));
    results.forEach((result, index) => {
      if ("error" in result) errors.push(result.error);
      if (!("page" in result)) return;
      const depth = batch[index]?.depth ?? MAX_DEPTH;
      // A redirect may land on a page that was already read.
      if (pages.some((page) => page.url === result.page.url)) return;
      seen.add(result.page.url);
      pages.push(result.page);
      if (followLinks && depth < MAX_DEPTH) enqueue(links(result.page), depth + 1);
    });
  }
  return { pages, errors };
}

/** Lines that most pages share: navigation, footers, "© 2024 ...". */
function sharedLines(texts: string[]): Set<string> {
  const pagesWithLine = new Map<string, number>();
  for (const text of texts) {
    for (const line of new Set(text.split("\n"))) {
      pagesWithLine.set(line, (pagesWithLine.get(line) ?? 0) + 1);
    }
  }
  const threshold = Math.max(3, texts.length / 2);
  return new Set([...pagesWithLine].flatMap(([line, count]) => (count >= threshold ? [line] : [])));
}

/**
 * One doc per page with at least 200 characters of its own text, in crawl order. A shared
 * line is noise after the first time: it stays on the first page that becomes a doc and
 * is left out of the pages after it. (A short splash page does not take it with it.)
 */
function pageDocs(pages: Page[]): MaterialDoc[] {
  const shared = sharedLines(pages.map((page) => page.html.text));
  const written = new Set<string>(); // shared lines some doc already holds
  const seenPages = new Set<string>(); // whole texts, so "/" and "/home" make one doc
  const docs: MaterialDoc[] = [];
  for (const page of pages) {
    const lines = page.html.text.split("\n");
    const text = lines.filter((line) => !written.has(line)).join("\n");
    if (text.length < MIN_PAGE_CHARS || seenPages.has(page.html.text)) continue;
    seenPages.add(page.html.text);
    for (const line of lines) if (shared.has(line)) written.add(line);
    docs.push(pageDoc(page, text));
  }
  return docs;
}

function pageDoc(page: Page, text: string): MaterialDoc {
  const title = page.html.title || new URL(page.url).pathname;
  const header = labelled([
    ["Page", title],
    ["URL", page.url],
    ["Description", page.html.description],
  ]);
  return {
    id: `web:${page.url}`,
    kind: "web",
    title,
    text: `${header.join("\n")}\n\n${text}`,
    url: page.url,
  };
}

/**
 * Whether text starts like an HTML page, after an optional XML declaration and comments.
 * A comment's body may not run past "-->", so each comment matches in exactly one way;
 * with a lazy `[\s\S]*?` the pattern tried every way of pairing up the comments, which
 * took seconds for a page that starts with a few dozen of them.
 */
function looksLikeHtml(text: string): boolean {
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<(?:!doctype\s+html|html|head|body)\b/i.test(
    text,
  );
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/**
 * Download a document (a resume PDF, a Word file, a Google Docs export...) and read its
 * text: one "document" doc, id `document:<url>`, titled with the file name from the
 * Content-Disposition header or the URL. The type comes from the bytes when they are
 * recognisable, else from the final URL and Content-Type. An HTML page where a document
 * was expected (a sign-in page, Google Drive's virus-scan notice) gives a warning.
 */
export async function collectDocument(url: string, options: RemoteOptions): Promise<Collected> {
  const source = `document:${url}`;
  let response: Download;
  try {
    response = await download(url, options, { maxBytes: MAX_DOCUMENT_BYTES });
  } catch (error) {
    return failed(source, `Could not download ${url}: ${errorMessage(error)}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const sniffed = sniffDocument(response.bytes);
  const head = new TextDecoder().decode(response.bytes.subarray(0, 4096));
  if (!sniffed && (/^text\/html/i.test(contentType) || looksLikeHtml(head))) {
    return failed(source, htmlInsteadOfDocument(url, response.url, textOf(response)));
  }

  // The bytes are the surest sign; the URL and headers decide when they are not recognised.
  const fileName = dispositionFileName(response.headers.get("content-disposition"));
  const type: DocumentType | null =
    sniffed ??
    documentTypeFromName(response.url, contentType) ??
    (fileName ? documentTypeFromName(fileName) : null);
  if (!type) {
    return failed(
      source,
      `${url} is not a document learn can read (PDF, Word, PowerPoint, Excel, OpenDocument or RTF)`,
    );
  }

  let text: string;
  try {
    text = (await documentToText(response.bytes, type)).trim();
  } catch (error) {
    return failed(source, `Could not read ${url}: ${errorMessage(error)}`);
  }
  if (!text) return failed(source, `${url} has no text to read (is it a scanned image?)`);
  const title =
    fileName ??
    fileNameFromUrl(response.url) ??
    fileNameFromUrl(url) ??
    `Document from ${hostOf(url)}`;
  return { docs: [{ id: `document:${url}`, kind: "document", title, text, url }], warnings: [] };
}

/**
 * Why an HTML page came back, in words the owner can act on. Drive's confirmation page is
 * checked first: it has a "Sign in" link of its own, though the file is shared.
 */
function htmlInsteadOfDocument(url: string, finalUrl: string, html: string): string {
  const got = `${url} gave a web page instead of a document`;
  const signIn = `${got}: it asks for a sign-in. Share the file with "Anyone with the link".`;
  if (/^https?:\/\/accounts\.google\.com\//i.test(finalUrl)) return signIn;
  if (
    /download-form|uc-download-link|can't scan this file for viruses|cannot scan this file/i.test(
      html,
    )
  ) {
    return `${got}: Google Drive asks to confirm the download. Link a direct PDF instead.`;
  }
  if (/accounts\.google\.com|ServiceLogin/i.test(html.slice(0, 20_000))) return signIn;
  return `${got}. Link the file itself (a direct download URL).`;
}

/** The file name in a Content-Disposition header: filename*=UTF-8''... or filename="...". */
function dispositionFileName(header: string | null): string | null {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim().replace(/^"|"$/g, "")) || null;
    } catch {
      // fall through to the plain filename
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  return (plain?.[1] ?? plain?.[2] ?? "").trim() || null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** The last path segment of a URL when it looks like a file name ("cv.pdf"), else null. */
function fileNameFromUrl(url: string): string | null {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    const name = decodeURIComponent(last);
    return /\.[a-z\d]{2,5}$/i.test(name) ? name : null;
  } catch {
    return null;
  }
}
