// `scratchrag learn`, the orchestrator: gathers everything that already describes the owner
// (the site's files, public env values, GitHub, blog feeds, the live site, documents such as
// a resume, and images), has the AI write knowledge files from it, removes every sentence the
// material does not support, and writes the files to <knowledgeDir>/learned/.
// It runs on every build but only calls the AI when the material changed: all material is
// fingerprinted and compared with the last run's cache. A failing source reuses its last good
// copy, and nothing here ever fails the build: on any error the previous files stay.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import type { ScratchragConfig } from "../core/config";
import { LlmApiError } from "../core/llm";
import { discover, documentDownloadUrl } from "./discover";
import { documentToText, documentTypeFromName } from "./documents";
import {
  classifyFile,
  listProjectFiles,
  MAX_DOCUMENT_BYTES,
  MAX_FILE_BYTES,
  type ProjectFile,
  skipReason,
} from "./files";
import { buildGroundTruth, checkFile } from "./grounding";
import { readPublicEnv, substitutePublicEnv } from "./public-env";
import { collectDocument, collectFeed, collectGitHub, crawlSite } from "./remote";
import { redactSecrets } from "./secrets";
import { dataFileText, extractCodeText, htmlToText, markdownToText, proseScore } from "./text";
import type {
  Collected,
  Discovery,
  Fetch,
  LearnedFile,
  LearnWarning,
  MaterialDoc,
  MaterialKind,
  Removal,
} from "./types";
import { describeImage, imageMime, isLikelyDecorative } from "./vision";
import { SECTIONS, WRITER_PROMPT_VERSION, writeKnowledge } from "./writer";

/** The folder inside knowledgeDir that learn owns and rewrites. */
export const LEARNED_DIR = "learned";
const CACHE_FILE = "_cache.json";
const REPORT_FILE = "_learn-report.md";
/** Vercel keeps .next/cache between builds, so the cache survives there even if not committed. */
const BUILD_CACHE = ".next/cache/scratchrag/learn-cache.json";
const CACHE_VERSION = 1;

/** About 100k tokens: plenty for a portfolio, and within free-tier limits. */
const MAX_MATERIAL_CHARS = 400_000;
/** One very long file or page cannot crowd out everything else. */
const MAX_DOC_CHARS = 30_000;
/** Code files with fewer "prose units" than this are UI code, not content. */
const MIN_PROSE = 2;
const MAX_FEEDS = 5;
const MAX_DOCUMENTS = 5;
const MAX_IMAGES = 20;
/** Text from one file that link discovery reads (it never reaches the AI as such). */
const MAX_CLUE_CHARS = 200_000;
/** After this many images in a row are refused (HTTP 400), the model cannot read images. */
const MAX_IMAGE_REFUSALS = 2;
/** Images whose names say they hold facts (a certificate, an award) are read first. */
const CONTENT_IMAGE =
  /certif|award|diploma|degree|badge|achiev|resume|transcript|licen[cs]e|(?:^|[/_.-])cv(?:[/_.-]|$)/i;
/**
 * Root config files that state the site's URL (`site:`, `siteUrl`, `baseURL`) but are not
 * material. Link discovery reads them; the AI never sees them.
 */
const CONFIG_CLUE =
  /^(?:(?:astro|next|nuxt|svelte|gatsby|docusaurus|remix|vite|vitepress|quasar|site)\.config|gatsby-config|hugo|config|_config|siteconfig)\.(?:[cm]?[jt]s|json|toml|ya?ml)$/i;

export interface LearnOptions {
  /** The project root. */
  cwd: string;
  /** Call the AI even when the material has not changed. */
  force?: boolean;
  /** Network access; tests pass a stub. Default: the global fetch. */
  fetch?: Fetch;
  /** Environment to read public values (and the Vercel site URL) from. Default process.env. */
  env?: Record<string, string | undefined>;
  /** Progress lines, e.g. "» reading 37 project files". */
  log?: (line: string) => void;
  signal?: AbortSignal;
}

export type LearnStatus =
  | "written" // new files were written
  | "unchanged" // the material was the same as last time: nothing to do
  | "kept-previous" // something failed, so the previous files were kept
  | "nothing-written"; // something failed and there were no previous files

export interface LearnResult {
  status: LearnStatus;
  /** Learned file names now on disk, e.g. ["about", "projects"]. */
  files: string[];
  /** How many pieces of material each kind of source gave. */
  sources: Partial<Record<MaterialKind, number>>;
  /** Sentences the grounding check removed. */
  removed: Removal[];
  warnings: LearnWarning[];
  /** Material left out because the total was too large. */
  dropped: string[];
}

/** What the cache remembers between runs. */
interface LearnCache {
  version: number;
  fingerprint: string;
  createdAt: string;
  files: LearnedFile[];
  /** Vision results by image hash, so unchanged images are never described twice. */
  images: Record<string, string | null>;
  /** The last good material of each remote source, reused when that source fails. */
  remote: Record<string, MaterialDoc[]>;
}

/** Material with a priority: higher is kept first when the total must be trimmed. */
interface RankedDoc {
  doc: MaterialDoc;
  priority: number;
}

const PRIORITY: Record<MaterialKind, number> = {
  owner: 100,
  links: 90,
  document: 80,
  image: 60,
  file: 50, // plus the file's prose score
  github: 40,
  feed: 30,
  web: 20,
};

/** Run learn. Never throws for a bad source, a network problem or an AI failure. */
export async function learn(config: ScratchragConfig, options: LearnOptions): Promise<LearnResult> {
  const { cwd } = options;
  const fetch = options.fetch ?? globalThis.fetch;
  const env = options.env ?? process.env;
  const log = options.log ?? (() => {});
  const learnedDir = resolve(cwd, config.knowledgeDir, LEARNED_DIR);
  const warnings: LearnWarning[] = [];
  const previous = await readCache(cwd, learnedDir);

  // 1. The site's own files, with public env values filled in.
  const publicEnv = readPublicEnv(cwd, env);
  const files = await listProjectFiles(cwd, {
    knowledgeDir: config.knowledgeDir,
    indexPath: config.indexPath,
    exclude: config.learn.exclude,
  });
  const local = await readLocalFiles(cwd, files, publicEnv, warnings);
  const extra = await readExtraPaths(cwd, config, publicEnv, warnings);
  log(
    `» read ${files.length} project files, ${local.docs.length + extra.docs.length} with content`,
  );

  // 2. Who the owner is and where else they appear. Discovery reads every file's full text,
  // not just the material: a contact or footer component is all links and little prose.
  const discovery = applyOverrides(
    discover({
      texts: [...local.clues, ...extra.clues, ...(await readConfigClues(cwd, publicEnv))],
      publicEnv,
      packageJson: await readPackageJson(cwd),
      hints: { siteUrl: vercelSiteUrl(env) ?? (await customDomain(cwd)) },
    }),
    config,
  );
  logDiscovery(discovery, log);

  // 3. Remote sources, in parallel. A failing source reuses its last good copy.
  const githubToken = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || undefined;
  const remote = await collectRemote(discovery, config, { fetch, githubToken }, previous, warnings);
  log(
    `» fetched ${remote.docs.length} pieces of material from GitHub, feeds, the site and documents`,
  );

  // 4. Images, read by the vision model (cached by content hash).
  const images = await readImages(cwd, files, config, previous, warnings, options.signal);

  // 5. Everything together, secrets masked, trimmed to size.
  const ranked: RankedDoc[] = [
    { doc: ownerDoc(config), priority: PRIORITY.owner },
    { doc: linksDoc(discovery), priority: PRIORITY.links },
    ...local.docs,
    ...extra.docs,
    ...remote.docs.map((doc) => ({ doc, priority: PRIORITY[doc.kind] })),
    ...images.docs.map((doc) => ({ doc, priority: PRIORITY.image })),
  ].map(({ doc, priority }) => ({ doc: { ...doc, text: redactSecrets(doc.text) }, priority }));
  const { material, dropped } = trimMaterial(ranked);
  const sources = countByKind(material);

  // 6. Same material as last time? Then the last files still hold.
  const fingerprint = fingerprintOf(material, config);
  const base = { sources, warnings, dropped };
  if (!options.force && previous?.fingerprint === fingerprint && previous.files.length > 0) {
    const restored = await writeLearnedFiles(learnedDir, previous.files, { onlyIfMissing: true });
    await writeCache(cwd, learnedDir, { ...previous, images: images.cache, remote: remote.cache });
    return { ...base, status: "unchanged", files: restored, removed: [] };
  }

  // 7. The AI writes the files; the grounding check removes what the material does not support.
  if (!config.llm.apiKey) {
    warnings.push({
      source: "writer",
      message: "no API key (LLM_API_KEY), so nothing was written",
    });
    return keepPrevious(base, previous, learnedDir);
  }
  let written: LearnedFile[];
  try {
    log(`» writing knowledge files with ${config.learn.model ?? config.llm.chatModel}`);
    written = await writeKnowledge(material, { config, signal: options.signal });
  } catch (error) {
    warnings.push({ source: "writer", message: errorMessage(error) });
    return keepPrevious(base, previous, learnedDir);
  }

  const truth = buildGroundTruth(material, [
    config.owner.name,
    config.owner.email,
    ...SECTIONS.map((section) => section.title),
  ]);
  const removed: Removal[] = [];
  const checked: LearnedFile[] = [];
  for (const file of written) {
    const result = checkFile(file, truth);
    removed.push(...result.removed);
    if (result.file) checked.push(result.file);
  }
  if (checked.length === 0) {
    warnings.push({ source: "grounding", message: "every written file failed the check" });
    return keepPrevious(base, previous, learnedDir);
  }

  // 8. Write the files, the report and the cache.
  const names = await writeLearnedFiles(learnedDir, checked, { onlyIfMissing: false });
  await writeFile(
    join(learnedDir, REPORT_FILE),
    report({ ...base, status: "written", files: names, removed }, material),
  );
  await writeCache(cwd, learnedDir, {
    version: CACHE_VERSION,
    fingerprint,
    createdAt: new Date().toISOString(),
    files: checked,
    images: images.cache,
    remote: remote.cache,
  });
  return { ...base, status: "written", files: names, removed };
}

// ---------------------------------------------------------------------------
// 1. Local files

/**
 * What the local files gave: material for the AI, and each file's full text for link
 * discovery ("clues"), which also covers files with too little prose to be material.
 */
interface LocalRead {
  docs: RankedDoc[];
  clues: string[];
}

/** Turn each project file into material, by kind. Images are handled separately. */
async function readLocalFiles(
  cwd: string,
  files: ProjectFile[],
  publicEnv: Record<string, string>,
  warnings: LearnWarning[],
): Promise<LocalRead> {
  const result: LocalRead = { docs: [], clues: [] };
  for (const file of files) {
    if (file.kind === "image" || file.kind === "skip") continue;
    try {
      const read = await readOneFile(join(cwd, file.path), file.path, file.kind, publicEnv);
      if (read.ranked) result.docs.push(read.ranked);
      if (read.clue) result.clues.push(read.clue);
    } catch (error) {
      warnings.push({ source: `file:${file.path}`, message: errorMessage(error) });
    }
  }
  return result;
}

/**
 * Files and folders listed in `learn.sources`. They are read even when they are outside the
 * project or git-ignored (e.g. a resume kept out of the repo): the owner asked for them. The
 * same safety rules still apply: no env or secret-looking files, no symlinks, size limits.
 */
async function readExtraPaths(
  cwd: string,
  config: ScratchragConfig,
  publicEnv: Record<string, string>,
  warnings: LearnWarning[],
): Promise<LocalRead> {
  const result: LocalRead = { docs: [], clues: [] };
  const rules = { knowledgeDir: config.knowledgeDir, indexPath: config.indexPath, exclude: [] };
  for (const source of config.learn.sources.filter((entry) => !/^https?:\/\//i.test(entry))) {
    const root = resolve(cwd, source);
    try {
      const isFolder = (await stat(root)).isDirectory();
      // Paths inside the source folder, or the file's own name for a single file.
      const entries = isFolder
        ? (await readdir(root, { recursive: true })).map((entry) => entry.replace(/\\/g, "/"))
        : [basename(root)];
      for (const entry of entries.sort()) {
        if (skipReason(entry, rules)) continue;
        const full = isFolder ? join(root, entry) : root;
        const info = await lstat(full);
        if (!info.isFile()) continue; // folders and symlinks
        const kind = classifyFile(entry);
        if (kind === "image" || kind === "skip") continue;
        const path = relative(cwd, full).replace(/\\/g, "/");
        const limit = kind === "document" ? MAX_DOCUMENT_BYTES : MAX_FILE_BYTES;
        if (info.size === 0) continue;
        if (info.size > limit) {
          const mb = Math.round(limit / 1024 / 1024);
          warnings.push({ source: `path:${path}`, message: `larger than ${mb} MB, so not read` });
          continue;
        }
        const read = await readOneFile(full, path, kind, publicEnv);
        if (read.ranked) result.docs.push(read.ranked);
        if (read.clue) result.clues.push(read.clue);
      }
    } catch (error) {
      warnings.push({ source: `path:${source}`, message: errorMessage(error) });
    }
  }
  return result;
}

/**
 * One file as material (null when it holds no real writing), plus its full text for link
 * discovery. `path` is the name shown in ids and titles; `full` is where it is on disk.
 */
async function readOneFile(
  full: string,
  path: string,
  kind: ProjectFile["kind"],
  publicEnv: Record<string, string>,
): Promise<{ ranked: RankedDoc | null; clue: string }> {
  const doc = (text: string, score: number): RankedDoc | null =>
    text.trim()
      ? {
          doc: { id: `file:${path}`, kind: "file", title: path, text: capText(text) },
          priority: PRIORITY.file + Math.min(score, 49),
        }
      : null;

  if (kind === "document") {
    const type = documentTypeFromName(path);
    if (!type) return { ranked: null, clue: "" };
    const text = await documentToText(new Uint8Array(await readFile(full)), type);
    const ranked: RankedDoc | null = text.trim()
      ? {
          doc: { id: `file:${path}`, kind: "document", title: path, text: capText(text) },
          priority: PRIORITY.document,
        }
      : null;
    return { ranked, clue: text.slice(0, MAX_CLUE_CHARS) };
  }

  const source = substitutePublicEnv(await readFile(full, "utf8"), publicEnv);
  const clue = source.slice(0, MAX_CLUE_CHARS);
  switch (kind) {
    case "code": {
      const { text, proseScore: score } = extractCodeText(source);
      return { ranked: score >= MIN_PROSE ? doc(text, score) : null, clue };
    }
    case "markdown":
      return { ranked: doc(markdownToText(source, { mdx: path.endsWith(".mdx") }), 49), clue };
    case "text":
      return { ranked: doc(source, proseScore(source)), clue };
    case "data": {
      const ext = extname(path).slice(1).toLowerCase();
      if (isAnimationJson(source, ext)) return { ranked: null, clue: "" };
      const text = dataFileText(source, ext);
      const score = proseScore(text);
      return { ranked: score >= 1 ? doc(text, score) : null, clue };
    }
    case "html": {
      const page = htmlToText(source);
      const text = [page.title, page.text].filter(Boolean).join("\n");
      return { ranked: doc(text, proseScore(page.text)), clue };
    }
    default:
      return { ranked: null, clue: "" };
  }
}

/** A Lottie animation (layers, frame rate, in and out points): names of shapes, not facts. */
function isAnimationJson(source: string, ext: string): boolean {
  if (ext !== "json" || !source.includes('"layers"')) return false;
  try {
    const value = JSON.parse(source) as Record<string, unknown>;
    return Array.isArray(value.layers) && "fr" in value && "ip" in value && "op" in value;
  } catch {
    return false;
  }
}

/** Root framework configs (often the only place that states the site URL), for discovery. */
async function readConfigClues(cwd: string, publicEnv: Record<string, string>): Promise<string[]> {
  const clues: string[] = [];
  const names = (await readdir(cwd).catch(() => [] as string[])).filter((name) =>
    CONFIG_CLUE.test(name),
  );
  for (const name of names.sort()) {
    try {
      const info = await lstat(join(cwd, name));
      if (!info.isFile() || info.size > MAX_CLUE_CHARS) continue;
      clues.push(substitutePublicEnv(await readFile(join(cwd, name), "utf8"), publicEnv));
    } catch {
      // unreadable: not needed
    }
  }
  return clues;
}

/** A GitHub Pages custom domain (the CNAME file), as the site URL. */
async function customDomain(cwd: string): Promise<string | undefined> {
  for (const path of ["CNAME", "public/CNAME", "static/CNAME"]) {
    try {
      const host = (await readFile(join(cwd, path), "utf8")).trim().split(/\s+/)[0] ?? "";
      if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host)) return `https://${host.toLowerCase()}`;
    } catch {
      // no CNAME here
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 2. Discovery

/**
 * Config settings win over what was found automatically, in the contact links too: a site
 * set in the config replaces the detected one, and `siteUrl: false` drops it.
 */
function applyOverrides(found: Discovery, config: ScratchragConfig): Discovery {
  const { github, siteUrl } = config.learn;
  let profiles = found.profiles;
  if (typeof github === "string") {
    profiles = [
      { network: "github", url: `https://github.com/${github}` },
      ...profiles.filter((profile) => profile.network !== "github"),
    ];
  }
  if (siteUrl !== undefined) {
    profiles = profiles.filter((profile) => profile.network !== "website");
    if (siteUrl) profiles.push({ network: "website", url: siteUrl });
  }
  return {
    ...found,
    githubUsers: github === false ? [] : github ? [github] : found.githubUsers,
    siteUrls: siteUrl === false ? [] : siteUrl ? [siteUrl] : found.siteUrls,
    profiles,
  };
}

/** On Vercel, the production domain is known even if the code never mentions it. */
function vercelSiteUrl(env: Record<string, string | undefined>): string | undefined {
  const host = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return host ? `https://${host.replace(/^https?:\/\//, "")}` : undefined;
}

async function readPackageJson(
  cwd: string,
): Promise<{ homepage?: unknown; author?: unknown; repository?: unknown } | undefined> {
  try {
    const pkg = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
    return { homepage: pkg.homepage, author: pkg.author, repository: pkg.repository };
  } catch {
    return undefined;
  }
}

function logDiscovery(found: Discovery, log: (line: string) => void): void {
  const parts = [
    found.githubUsers[0] && `GitHub ${found.githubUsers[0]}`,
    found.feeds.length > 0 && `${found.feeds.length} feed(s)`,
    found.siteUrls[0] && `site ${found.siteUrls[0]}`,
    found.documentUrls.length > 0 && `${found.documentUrls.length} document(s)`,
    found.profiles.length > 0 && `${found.profiles.length} profile link(s)`,
  ].filter(Boolean);
  log(`» found ${parts.length > 0 ? parts.join(", ") : "no outside sources"}`);
}

// ---------------------------------------------------------------------------
// 3. Remote sources

/** Fetch every remote source. Each source's material is cached under its own key. */
async function collectRemote(
  found: Discovery,
  config: ScratchragConfig,
  network: { fetch: Fetch; githubToken: string | undefined },
  previous: LearnCache | null,
  warnings: LearnWarning[],
): Promise<{ docs: MaterialDoc[]; cache: Record<string, MaterialDoc[]> }> {
  const options = { fetch: network.fetch };
  const extraUrls = config.learn.sources.filter((source) => /^https?:\/\//i.test(source));
  const jobs: { key: string; run: () => Promise<Collected> }[] = [];

  const githubUser = found.githubUsers[0];
  if (githubUser) {
    // The token (optional, raises GitHub's limit of 60 requests an hour) is only ever sent
    // to api.github.com.
    const github = { ...options, githubToken: network.githubToken };
    jobs.push({ key: `github:${githubUser}`, run: () => collectGitHub(githubUser, github) });
  }
  const siteUrl = found.siteUrls[0];
  if (siteUrl) jobs.push({ key: `site:${siteUrl}`, run: () => crawlSite(siteUrl, options) });
  for (const url of found.feeds.slice(0, MAX_FEEDS)) {
    jobs.push({ key: `feed:${url}`, run: () => collectFeed(url, options) });
  }
  for (const url of found.documentUrls.slice(0, MAX_DOCUMENTS)) {
    jobs.push({ key: `document:${url}`, run: () => collectDocument(url, options) });
  }
  for (const url of extraUrls)
    jobs.push({ key: `source:${url}`, run: () => collectUrl(url, options) });

  const results = await Promise.all(
    jobs.map(async ({ key, run }) => {
      let collected: Collected;
      try {
        collected = await run();
      } catch (error) {
        collected = { docs: [], warnings: [{ source: key, message: errorMessage(error) }] };
      }
      warnings.push(...collected.warnings);
      // A source that failed outright falls back to its last good material.
      const fallback = previous?.remote[key];
      const docs =
        collected.docs.length === 0 && collected.warnings.length > 0 && fallback
          ? fallback
          : collected.docs.map((doc) => ({ ...doc, text: redactSecrets(doc.text) }));
      return { key, docs };
    }),
  );

  const cache: Record<string, MaterialDoc[]> = {};
  for (const { key, docs } of results) cache[key] = docs;
  return { docs: dedupeById(results.flatMap((result) => result.docs)), cache };
}

/** An extra URL from `learn.sources`: a feed, a document or a page. */
async function collectUrl(url: string, options: { fetch: Fetch }): Promise<Collected> {
  if (/(\/feed\/?|\/rss\/?|\.rss|rss\.xml|atom\.xml|feed\.xml|index\.xml)(\?|$)/i.test(url)) {
    return collectFeed(url, options);
  }
  const download = documentDownloadUrl(url);
  if (download || documentTypeFromName(url)) return collectDocument(download ?? url, options);
  return crawlSite(url, { ...options, maxPages: 1 });
}

// ---------------------------------------------------------------------------
// 4. Images

async function readImages(
  cwd: string,
  files: ProjectFile[],
  config: ScratchragConfig,
  previous: LearnCache | null,
  warnings: LearnWarning[],
  signal: AbortSignal | undefined,
): Promise<{ docs: MaterialDoc[]; cache: Record<string, string | null> }> {
  const cache: Record<string, string | null> = {};
  if (!config.learn.images || !config.llm.apiKey) return { docs: [], cache };

  // Certificates and awards first, then larger images (photos, screenshots) before small
  // ones (icons, logos), so the limit keeps the images most likely to hold facts.
  const candidates = files
    .filter((file) => file.kind === "image" && imageMime(file.path))
    .filter((file) => !isLikelyDecorative(file.path, file.size))
    .sort(
      (a, b) =>
        Number(CONTENT_IMAGE.test(b.path)) - Number(CONTENT_IMAGE.test(a.path)) ||
        b.size - a.size ||
        a.path.localeCompare(b.path),
    )
    .slice(0, MAX_IMAGES);
  const docs: MaterialDoc[] = [];
  let refusals = 0;
  for (const file of candidates) {
    const mime = imageMime(file.path);
    if (!mime) continue;
    if (refusals >= MAX_IMAGE_REFUSALS) {
      warnings.push({
        source: "images",
        message: `${config.llm.chatModel} refused ${refusals} images in a row, so the rest were skipped. If it cannot read images, set learn: { images: false }.`,
      });
      break;
    }
    try {
      const bytes = new Uint8Array(await readFile(join(cwd, file.path)));
      const hash = createHash("sha256").update(bytes).digest("hex");
      const known = previous?.images[hash];
      const description =
        known !== undefined
          ? known
          : await describeImage({ path: file.path, bytes, mime }, { config, signal });
      if (known === undefined) refusals = 0;
      cache[hash] = description;
      if (description) {
        docs.push({ id: `image:${file.path}`, kind: "image", title: file.path, text: description });
      }
    } catch (error) {
      if (error instanceof LlmApiError && error.status === 400) refusals++;
      warnings.push({ source: `image:${file.path}`, message: errorMessage(error) });
    }
  }
  return { docs, cache };
}

// ---------------------------------------------------------------------------
// 5. Material

/** The owner's name and email, straight from the config. */
function ownerDoc(config: ScratchragConfig): MaterialDoc {
  return {
    id: "owner",
    kind: "owner",
    title: "Owner (from scratchrag config)",
    text: `Name: ${config.owner.name}\nEmail: ${config.owner.email}`,
  };
}

/**
 * Every profile link and email found, for the contact file. Profiles come ranked, so the
 * first on each network is the owner's; the rest (a testimonial's LinkedIn, a credited
 * designer) are listed apart, so the AI does not present them as the owner's.
 */
function linksDoc(found: Discovery): MaterialDoc {
  const networks = new Set<string>();
  const own: string[] = [];
  const others: string[] = [];
  for (const profile of found.profiles) {
    (networks.has(profile.network) ? others : own).push(`${profile.network}: ${profile.url}`);
    networks.add(profile.network);
  }
  const lines = [...own, ...found.emails.map((email) => `email: ${email}`)];
  if (others.length > 0) {
    lines.push(
      "",
      "Other links found on the site (they may belong to other people, e.g. in testimonials or credits):",
      ...others,
    );
  }
  return {
    id: "links",
    kind: "links",
    title: "Profile links and emails found on the site",
    text: lines.join("\n"),
  };
}

/** Keep the most important material within the size limit; report what was left out. */
function trimMaterial(ranked: RankedDoc[]): { material: MaterialDoc[]; dropped: string[] } {
  const ordered = dedupeRanked(ranked)
    .filter(({ doc }) => doc.text.trim().length > 0)
    .sort((a, b) => b.priority - a.priority || a.doc.id.localeCompare(b.doc.id));

  const material: MaterialDoc[] = [];
  const dropped: string[] = [];
  let total = 0;
  for (const { doc } of ordered) {
    if (total + doc.text.length > MAX_MATERIAL_CHARS) {
      dropped.push(doc.title);
      continue;
    }
    total += doc.text.length;
    material.push(doc);
  }
  return { material, dropped };
}

function capText(text: string): string {
  return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n[…cut]` : text;
}

function dedupeRanked(ranked: RankedDoc[]): RankedDoc[] {
  const seen = new Set<string>();
  return ranked.filter(({ doc }) => !seen.has(doc.id) && seen.add(doc.id));
}

function dedupeById(docs: MaterialDoc[]): MaterialDoc[] {
  const seen = new Set<string>();
  return docs.filter((doc) => !seen.has(doc.id) && seen.add(doc.id));
}

function countByKind(material: MaterialDoc[]): Partial<Record<MaterialKind, number>> {
  const counts: Partial<Record<MaterialKind, number>> = {};
  for (const doc of material) counts[doc.kind] = (counts[doc.kind] ?? 0) + 1;
  return counts;
}

/**
 * A hash of everything the AI would see, plus what shapes its output. Digits in live-site
 * pages are blanked first: page counters and "3 days ago" should not trigger a rewrite.
 */
export function fingerprintOf(material: MaterialDoc[], config: ScratchragConfig): string {
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify({
      cache: CACHE_VERSION,
      prompt: WRITER_PROMPT_VERSION,
      model: config.learn.model ?? config.llm.chatModel,
      owner: config.owner,
    }),
  );
  for (const doc of [...material].sort((a, b) => a.id.localeCompare(b.id))) {
    const text = doc.kind === "web" ? doc.text.replace(/\d+/g, "#") : doc.text;
    hash.update(`\u0000${doc.id}\u0000${text}`);
  }
  return hash.digest("hex");
}

// ---------------------------------------------------------------------------
// 8. Files, report and cache

/**
 * Write the learned files and delete stale ones (learn owns the folder). With
 * onlyIfMissing, only files that are not on disk are written (restoring from the cache).
 */
async function writeLearnedFiles(
  dir: string,
  files: LearnedFile[],
  options: { onlyIfMissing: boolean },
): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const keep = new Set(files.map((file) => `${file.name}.md`));
  for (const entry of await readdir(dir)) {
    if (entry.endsWith(".md") && !entry.startsWith("_") && !keep.has(entry)) {
      await rm(join(dir, entry), { force: true });
    }
  }
  for (const file of files) {
    const path = join(dir, `${file.name}.md`);
    if (options.onlyIfMissing && existsSync(path)) continue;
    await writeFile(path, file.markdown.endsWith("\n") ? file.markdown : `${file.markdown}\n`);
  }
  return files.map((file) => file.name);
}

/** When writing failed: keep (or restore) the previous files. */
async function keepPrevious(
  base: Pick<LearnResult, "sources" | "warnings" | "dropped">,
  previous: LearnCache | null,
  learnedDir: string,
): Promise<LearnResult> {
  if (previous && previous.files.length > 0) {
    const files = await writeLearnedFiles(learnedDir, previous.files, { onlyIfMissing: true });
    return { ...base, status: "kept-previous", files, removed: [] };
  }
  return { ...base, status: "nothing-written", files: [], removed: [] };
}

/** The newest readable cache: the one next to the files, or the build cache. */
async function readCache(cwd: string, learnedDir: string): Promise<LearnCache | null> {
  const caches: LearnCache[] = [];
  for (const path of [join(learnedDir, CACHE_FILE), join(cwd, BUILD_CACHE)]) {
    try {
      const value = JSON.parse(await readFile(path, "utf8")) as LearnCache;
      if (value.version === CACHE_VERSION && Array.isArray(value.files)) caches.push(value);
    } catch {
      // missing or unreadable: ignore
    }
  }
  caches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return caches[0] ?? null;
}

async function writeCache(cwd: string, learnedDir: string, cache: LearnCache): Promise<void> {
  const text = `${JSON.stringify(cache, null, 2)}\n`;
  for (const path of [join(learnedDir, CACHE_FILE), join(cwd, BUILD_CACHE)]) {
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    } catch {
      // the build cache is a bonus; the one next to the files is what matters
    }
  }
}

/** The human-readable report, next to the files (its "_" keeps it out of the index). */
function report(result: LearnResult, material: MaterialDoc[]): string {
  const lines = [
    "<!-- Written by scratchrag learn. Not part of the bot's knowledge. -->",
    "# What scratchrag learned",
    "",
    `Files: ${result.files.map((name) => `${name}.md`).join(", ")}`,
    "",
    "## Sources",
    "",
    ...material.map((doc) => `- ${doc.kind}: ${doc.title}${doc.url ? ` (${doc.url})` : ""}`),
  ];
  if (result.removed.length > 0) {
    lines.push("", "## Removed by the grounding check", "");
    for (const removal of result.removed) {
      lines.push(`- ${removal.file}: "${removal.text}" (${removal.reason})`);
    }
  }
  if (result.dropped.length > 0) {
    lines.push(
      "",
      "## Left out (too much material)",
      "",
      ...result.dropped.map((title) => `- ${title}`),
    );
  }
  if (result.warnings.length > 0) {
    lines.push("", "## Warnings", "");
    for (const warning of result.warnings) lines.push(`- ${warning.source}: ${warning.message}`);
  }
  return `${lines.join("\n")}\n`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? (error.message.split("\n")[0] ?? error.message) : String(error);
}

/** When learn last wrote files and how many, for the doctor; null if it never has. */
export async function lastLearned(
  cwd: string,
  knowledgeDir: string,
): Promise<{ createdAt: string; files: number } | null> {
  const cache = await readCache(cwd, resolve(cwd, knowledgeDir, LEARNED_DIR));
  return cache ? { createdAt: cache.createdAt, files: cache.files.length } : null;
}
