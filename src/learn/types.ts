// Shared types for `scratchrag learn`, which writes knowledge files automatically from
// what already describes the owner: the site's own files, public env values, GitHub,
// blog feeds, the live site, documents such as a resume, and images. Every source is
// turned into MaterialDocs (plain text with an origin); the AI writes knowledge files from
// them, and a grounding check removes any sentence the material does not support.

/** Where a piece of material came from. */
export type MaterialKind =
  | "file" // a file in the project
  | "github" // GitHub profile, repos, READMEs, contributions
  | "feed" // a blog post from an RSS or Atom feed
  | "web" // a page of the live site
  | "document" // a downloaded document, e.g. a resume PDF
  | "image" // what the vision model read in an image
  | "links" // the profile links and emails that were found
  | "owner"; // the name and email from the config

/** One piece of collected material, as plain text, with where it came from. */
export interface MaterialDoc {
  /** Stable, unique id, e.g. "file:data/projects.ts", "github:repo:tachi", "web:https://x.dev/about". */
  id: string;
  kind: MaterialKind;
  /** Short label for prompts and reports, e.g. "data/projects.ts", "GitHub repo tachi". */
  title: string;
  /** The text: already cleaned (no markup or code noise), public env values filled in. */
  text: string;
  /** Where it was read from, when that is a URL. */
  url?: string;
}

/** A public profile link, for the contact file and for finding more sources. */
export interface ProfileLink {
  /** "github", "linkedin", "x", "medium", "devto", "hashnode", "substack", "telegram",
   * "youtube", "instagram", "mastodon", "stackoverflow", "leetcode", "kaggle", "website"... */
  network: string;
  url: string;
}

/** What discover() found out about the owner from the site's text and public env values. */
export interface Discovery {
  /** GitHub usernames, most likely first. */
  githubUsers: string[];
  /** RSS or Atom feed URLs: Medium, dev.to, Hashnode, Substack, the site's own feed... */
  feeds: string[];
  /** Base URLs (origins) of the live site, most likely first. */
  siteUrls: string[];
  /** Direct download URLs of documents worth reading, such as a resume or CV. */
  documentUrls: string[];
  /** Public profile links. */
  profiles: ProfileLink[];
  /** Email addresses. */
  emails: string[];
}

/** Something that went wrong but did not stop learning, e.g. a feed that timed out. */
export interface LearnWarning {
  /** Which source, e.g. "github:octocat" or "file:public/cv.pdf". */
  source: string;
  message: string;
}

/** Material from one or more sources, plus what went wrong along the way. */
export interface Collected {
  docs: MaterialDoc[];
  warnings: LearnWarning[];
}

/** fetch, passed in so tests never touch the network. */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A knowledge file written by learn, e.g. name "projects" -> learned/projects.md. */
export interface LearnedFile {
  /** File name without extension: a lowercase slug such as "projects" or "open-source". */
  name: string;
  /** The heading and frontmatter title, e.g. "Open source". */
  title: string;
  /** The whole file: frontmatter (title, section), "# Title", then "## " sections. */
  markdown: string;
}

/** A sentence (or section) the grounding check removed, and why. */
export interface Removal {
  /** Which learned file, e.g. "projects". */
  file: string;
  text: string;
  reason: string;
}

/** Document types learn can read. */
export type DocumentType = "pdf" | "docx" | "pptx" | "xlsx" | "odt" | "odp" | "ods" | "rtf";
