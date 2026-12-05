// Grounding check: the AI wrote the knowledge files, and this removes every sentence the
// collected material does not support, so the assistant never repeats an invented fact
// about a real person. It is plain word matching, written from scratch: names, numbers,
// links and emails must all appear in the material, and so must most of the other words.
// A section whose heading names something the material never mentions is dropped whole.
import { normalizeText, tokenize } from "../core/tokenize";
import type { LearnedFile, MaterialDoc, Removal } from "./types";

/**
 * What the material says, prepared for fast lookups. Treat it as opaque: build it once
 * with buildGroundTruth and pass it to checkFile for every file.
 */
export interface GroundTruth {
  /** The material's words in order, one space apart (" next js 14 "), for phrase checks. */
  readonly text: string;
  /** Lowercase words ("nextjs", "full", "stack"), plus each word joined to the next ("fullstack"). */
  readonly words: ReadonlySet<string>;
  /** tokenize() terms (stemmed, aliased), plus each term joined to the next. */
  readonly terms: ReadonlySet<string>;
  /** The first letters of each long term, so "contributing" finds "contributions". */
  readonly families: ReadonlySet<string>;
  /** Long words without digits, for forgiving one-letter typo fixes ("devlopment"). */
  readonly longWords: readonly string[];
  /** Numbers without thousands separators or leading zeros: "2019", "3000", "1.5", "4" (four). */
  readonly numbers: ReadonlySet<string>;
  /** URLs without scheme, "www." or trailing slash, host lowercased: "github.com/ada". */
  readonly urls: ReadonlySet<string>;
  /** Hosts of the material's https:// links ("github.com"), to spot links written without it. */
  readonly hosts: ReadonlySet<string>;
  /** Email addresses, lowercased. */
  readonly emails: ReadonlySet<string>;
  /** Lowercase tokens as written, "_", "." and "-" kept ("ada_quill"), to check usernames. */
  readonly handles: ReadonlySet<string>;
}

/** Share of a sentence's ordinary words that must appear in the material. */
const MIN_WORD_SHARE = 0.6;
/** A sentence with this many ordinary words or fewer needs every one of them. */
const FEW_WORDS = 2;
/** Letters two terms must share to count as one word family. */
const FAMILY_LENGTH = 6;
/** Words at least this long may differ from the material by one letter (a fixed typo). */
const MIN_TYPO_LENGTH = 8;

// The patterns below are all safe on huge input: each lookbehind lets a run of characters
// start only one match attempt, so a long token (a base64 blob, a PDF read without spaces)
// cannot make a pattern backtrack over the whole run again from every character.
const URL_PATTERN = /https?:\/\/[^\s<>"'`]+|(?<![\w@./-])www\.[^\s<>"'`]+/gi;
// A site written without "https://": "tidewatch.app", "github.com/ada/tachi". It also
// matches dotted names such as "Next.js", which is why it is used with care (see below).
const BARE_URL_PATTERN =
  /(?<![\p{L}\p{N}@._/-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s<>"'`]*)?/giu;
const EMAIL_PATTERN = /(?<![\w.%+-])[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
// A username such as "@adaquill" or "@ada.quill" (not the "@" of an email or "medium.com/@x").
const HANDLE_PATTERN = /(?<![\p{L}\p{N}.@/])@[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?/gu;
// A standalone number: "2019", "3,000", "1.5", a version "1.2.3", the 40 of "40%"; not the
// 8 of "YOLOv8".
const NUMBER_PATTERN =
  /(?<![\p{L}\d.])(?:\d+(?:\.\d+){2,}|(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?!\.?[\p{L}\d])/gu;
// A word, with inner dots, hyphens, apostrophes and & kept: "Next.js", "full-stack", "R&D".
const WORD_PATTERN = /[\p{L}\p{N}](?:[\p{L}\p{N}'’&._+#-]*[\p{L}\p{N}+#])?/gu;
// What separates the tokens a username can be compared with: not letters, digits, "_.-".
const HANDLE_SEPARATORS = /[^\p{L}\p{N}_.-]+/u;
// Characters a link often ends with in prose that are not part of it: "(see x.dev).",
// "**x.dev**", "_x.dev_".
const LINK_END_PUNCTUATION = ".,;:!?)]}>'\"”’*_";

// Words the writer puts around facts: section names, labels such as "Technologies:" and
// glue such as "based in", "using" or "can be reached at" (the email or link after it is
// checked). They are never facts, so they are never "missing".
const FRAMING = new Set(
  tokenize(
    "about experience education skills projects open source writing certifications " +
      "achievements reading contact faq frequently asked questions question answer q " +
      "technologies tech stack tools role dates duration period links live demo code " +
      "repository repo website site homepage email mailto location status highlights " +
      "features key summary overview description details topics coursework profile " +
      "profiles blog posts articles published categories tags languages frameworks " +
      "libraries pr pull request based located using uses used via called named include " +
      "includes including currently work works worked working since across within per " +
      "among around toward towards along alongside besides plus like well " +
      "reach reached reachable find connect follow get touch",
  ),
);

// Generic words a heading may use to group things ("## Background", "## Get in Touch",
// "## Programming Languages"). They name no item, so a heading needs no material for them;
// the sentences under it are still checked one by one.
const HEADING_LABELS = new Set(
  tokenize(
    "background interests hobbies availability available focus current personal " +
      "professional social online presence elsewhere networks hire introduction intro bio " +
      "story journey approach values goals looking seeking " +
      "opportunities quick fun facts info information general misc miscellaneous " +
      "additional main core relevant selected featured notable recent today life " +
      "beyond outside technical soft programming mobile web desktop frontend backend front " +
      "back end areas expertise strengths",
  ),
);

// Number words, so "four designers" and "4 designers" are the same fact, and an invented
// "five years" is caught like "5 years". ("one" is left out: it is far more often "one of"
// or "one-on-one" than a count.)
const TWO_TO_TWENTY =
  "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen " +
  "sixteen seventeen eighteen nineteen twenty";
const NUMBER_WORDS = new Map<string, string>([
  ...TWO_TO_TWENTY.split(" ").map((word, index): [string, string] => [word, String(index + 2)]),
  ["dozen", "12"],
  ["thirty", "30"],
  ["forty", "40"],
  ["fifty", "50"],
  ["sixty", "60"],
  ["seventy", "70"],
  ["eighty", "80"],
  ["ninety", "90"],
  ["hundred", "100"],
  ["thousand", "1000"],
  ["million", "1000000"],
  ["billion", "1000000000"],
]);

// Amounts without a number ("thousands of users"): claims the material must make too.
const AMOUNT_WORDS = new Set(["dozens", "hundreds", "thousands", "millions", "billions"]);

// Irregular verbs, so a change of tense still matches: "I build" -> "She built".
// The keys are tokenize() stems ("writing" -> "writ", "making" -> "mak").
const VERB_FORMS = new Map<string, string>(
  Object.entries({
    built: "build",
    wrote: "write",
    written: "write",
    writ: "write",
    led: "lead",
    made: "make",
    mak: "make",
    won: "win",
    taught: "teach",
    spoke: "speak",
    spoken: "speak",
    ran: "run",
    began: "begin",
    begun: "begin",
    grew: "grow",
    grown: "grow",
    gave: "give",
    given: "give",
    giv: "give",
    took: "take",
    taken: "take",
    tak: "take",
    chose: "choose",
    chosen: "choose",
    became: "become",
    brought: "bring",
    sold: "sell",
    kept: "keep",
  }),
);

// "July", "Jul" and "jul" are the same month.
const MONTH_NAMES =
  "january february march april may june july august september october november december";
const MONTHS = new Map<string, string>([["sept", "sep"]]);
for (const month of MONTH_NAMES.split(" ")) {
  MONTHS.set(month, month.slice(0, 3));
  MONTHS.set(month.slice(0, 3), month.slice(0, 3));
}

// Never the end of a sentence: "e.g. React", "Dr. Lee", "No. 1", "St. Xavier's". ("Ms."
// is left out: in a portfolio "ms" is far more often milliseconds, as in "40 ms. Then".)
const NO_BREAK_AFTER = new Set(
  "e.g eg i.e ie vs cf approx incl mr mrs dr prof no fig viz al st jr sr ph.d".split(" "),
);
// A dotted degree or initials: "M.Sc", "B.Tech", "Ph.D", "LL.B", "U.S" (but not "Node.js").
const DOTTED_ABBREVIATION = /^\p{Lu}\p{L}?(?:\.\p{Lu}\p{L}{0,5})+$/u;

// ---------------------------------------------------------------------------------------
// The ground truth

/**
 * Prepare the material for checking. `extra` holds text that is true without being
 * material, such as the owner's name and email and the section titles.
 */
export function buildGroundTruth(material: MaterialDoc[], extra: string[] = []): GroundTruth {
  const words = new Set<string>();
  const terms = new Set<string>();
  const families = new Set<string>();
  const longWords = new Set<string>();
  const numbers = new Set<string>();
  const urls = new Set<string>();
  const hosts = new Set<string>();
  const emails = new Set<string>();
  const handles = new Set<string>();
  const lines: string[] = [];

  const texts = [...material.flatMap((doc) => [doc.title, doc.text, doc.url ?? ""]), ...extra];
  for (const text of texts) {
    const links: string[] = [];
    const prose = text
      .replace(URL_PATTERN, (url) => {
        const known = normalizeUrl(url);
        urls.add(known);
        hosts.add(hostOf(known));
        links.push(url);
        // A pull request or issue number lives only in its link: ".../pull/15022".
        for (const number of numbersIn(url)) numbers.add(normalizeNumber(number));
        return " ";
      })
      .replace(EMAIL_PATTERN, (email) => {
        emails.add(email.toLowerCase());
        links.push(email);
        return " ";
      });
    // A site named without "https://" (liveUrl: "tidewatch.app") is a known link. Its
    // words stay in the prose too.
    for (const match of prose.matchAll(BARE_URL_PATTERN)) urls.add(normalizeUrl(match[0]));
    addHandles(handles, text);
    // "linkedin.com/in/ada-quill" gives linkedin, in, ada, quill: so "LinkedIn" is known.
    const linkText = links.join(" ").replace(/[^\p{L}\p{N}]+/gu, " ");

    const inOrder = wordsOf(prose);
    const proseTerms = termsOf(prose);
    addWithNeighbours(words, inOrder);
    addWithNeighbours(words, wordsOf(prose.replaceAll(".", " "))); // "next.js" as next + js too
    addWithNeighbours(words, wordsOf(linkText));
    addWithNeighbours(terms, proseTerms);
    addWithNeighbours(terms, termsOf(linkText));
    for (const term of proseTerms) {
      if (term.length >= FAMILY_LENGTH) families.add(term.slice(0, FAMILY_LENGTH));
    }
    for (const word of inOrder) {
      if (word.length >= MIN_TYPO_LENGTH - 1 && !/\d/.test(word)) longWords.add(word);
      const count = NUMBER_WORDS.get(word); // "four designers" supports "4 designers"
      if (count) numbers.add(count);
    }
    for (const number of numbersIn(prose)) numbers.add(normalizeNumber(number));
    lines.push(inOrder.join(" "));
  }

  return {
    // Pieces are kept apart by a line break, so a phrase never spans two of them.
    text: ` ${lines.join(" \n ")} `,
    words,
    terms,
    families,
    longWords: [...longWords],
    numbers,
    urls,
    hosts,
    emails,
    handles,
  };
}

/** Lowercase, accent-folded words with dotted names joined: "Next.js 14" -> nextjs, 14. */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  for (const raw of normalizeText(text).split(/[^a-z0-9+#]+/)) {
    const word = cleanWord(raw);
    if (word) words.push(MONTHS.get(word) ?? word);
  }
  return words;
}

/** Keep "c++" and "c#", but "6+" -> "6" and "#tag" -> "tag". */
function cleanWord(word: string): string {
  const trimmed = word.replace(/^[+#]+/, "");
  return /^[a-z]+(?:\+\+|#)$/.test(trimmed) ? trimmed : trimmed.replace(/[+#]/g, "");
}

/** tokenize() terms, with month names shortened as in wordsOf and verbs in one tense. */
function termsOf(text: string): string[] {
  return tokenize(text).map((term) => MONTHS.get(term) ?? VERB_FORMS.get(term) ?? term);
}

/**
 * Add every token a username could be: "x.com/ada_quill" and "@ada_quill" both give
 * "ada_quill", and the dotted "adaquill.medium.com" gives itself, "adaquill", "medium", "com".
 */
function addHandles(handles: Set<string>, text: string): void {
  for (const token of text.toLowerCase().split(HANDLE_SEPARATORS)) {
    const handle = trimEnd(token, ".-");
    handles.add(handle);
    for (const part of handle.split(".")) handles.add(part);
  }
}

/** Add each item, and each item joined to the next one ("full" + "stack" -> "fullstack"). */
function addWithNeighbours(set: Set<string>, items: string[]): void {
  items.forEach((item, index) => {
    set.add(item);
    const next = items[index + 1];
    if (next !== undefined) set.add(item + next);
  });
}

function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER_PATTERN)].map((match) => match[0]);
}

/** "1,200" -> "1200", "05" -> "5". */
function normalizeNumber(number: string): string {
  return number.replaceAll(",", "").replace(/^0+(?=\d)/, "");
}

/** "https://www.GitHub.com/ada/." -> "github.com/ada". */
function normalizeUrl(url: string): string {
  const bare = trimEnd(url.trim(), LINK_END_PUNCTUATION)
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "");
  const cut = bare.search(/[/?#]/);
  const host = cut === -1 ? bare : bare.slice(0, cut);
  const rest = cut === -1 ? "" : bare.slice(cut);
  return trimEnd(`${host.toLowerCase()}${rest}`, "/");
}

/** "github.com/ada?tab=repos" -> "github.com". */
function hostOf(normalizedUrl: string): string {
  return normalizedUrl.split(/[/?#]/, 1)[0] ?? "";
}

/** Drop these characters from the end of the text. A loop, so a long run stays fast. */
function trimEnd(text: string, characters: string): string {
  let end = text.length;
  while (end > 0 && characters.includes(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

// ---------------------------------------------------------------------------------------
// Is one claim supported?

/** Is this link in the material? A shorter form of a known link also counts. */
function knowsUrl(url: string, truth: GroundTruth): boolean {
  const wanted = normalizeUrl(url);
  if (truth.urls.has(wanted)) return true;
  // "github.com/ada" when the material links "github.com/ada/tachi".
  for (const known of truth.urls) {
    if (known.length > wanted.length && known.startsWith(wanted)) {
      if ("/?#".includes(known.charAt(wanted.length))) return true;
    }
  }
  return false;
}

/** Is this word (or hyphenated or dotted term) in the material, allowing for spelling? */
function knowsTerm(term: string, truth: GroundTruth): boolean {
  const parts = wordsOf(term);
  if (parts.length === 0) return true;
  const joined = parts.join("");
  if (hasVariant(joined, truth.words)) return true;
  // "end-to-end" when the material says "end to end".
  const phrase = ` ${parts.join(" ")} `;
  if (parts.length > 1 && parts.every((part) => truth.words.has(part))) {
    if (truth.text.includes(phrase)) return true;
  }
  // Stems and aliases: "Projects" / "project", "Postgres" / "PostgreSQL". Not for a
  // versioned name such as "v1.2.4": each of its parts may well be known on its own.
  const terms = termsOf(term);
  const versioned = parts.length > 1 && /\d/.test(joined);
  if (!versioned && terms.length > 0 && terms.every((t) => truth.terms.has(t))) return true;
  // The writer fixed a typo: "development" when the material says "devlopment".
  return (
    parts.length === 1 &&
    joined.length >= MIN_TYPO_LENGTH &&
    !/\d/.test(joined) &&
    truth.longWords.some((known) => oneEditApart(joined, known))
  );
}

/**
 * Plural and singular match each other, and "React" matches "reactjs". A plural must
 * leave 3 letters, so the "io" of a github.io link never stands for "iOS".
 */
function hasVariant(word: string, words: ReadonlySet<string>): boolean {
  if (words.has(word) || words.has(`${word}js`)) return true;
  if (word.length < 3) return false;
  return (
    words.has(`${word}s`) ||
    words.has(`${word}es`) ||
    (word.length >= 4 && word.endsWith("s") && words.has(word.slice(0, -1)))
  );
}

/** "@ada_quill" must appear as written (case aside), not just as "ada" and "quill". */
function knowsHandle(handle: string, truth: GroundTruth): boolean {
  return truth.handles.has(handle.slice(1).toLowerCase());
}

/** The numbers a word stands for: "four" -> ["4"], "twenty-five" -> ["20", "5"], "Go" -> []. */
function countsIn(word: string): string[] {
  return wordsOf(word).flatMap((part) => NUMBER_WORDS.get(part) ?? []);
}

/** True when one letter was changed, added or removed. */
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  // Skip the one difference, then the rest must match exactly.
  const tail = short.length === long.length ? short.slice(i + 1) : short.slice(i);
  return tail === long.slice(i + 1);
}

/** One word of a sentence and what the check found out about it. */
interface Word {
  text: string;
  /** A name, technology or code-like word: the material must contain it. */
  specific: boolean;
  known: boolean;
  /** Its tokenize() terms that count towards the share (framing words have none). */
  terms: string[];
}

/**
 * Words that name something, so the material must contain them: capitalized words after
 * the first one ("Google"), CamelCase ("TypeScript"), words with digits ("YOLOv8"),
 * dotted names ("Next.js") and acronyms ("AWS").
 */
function isNameLike(word: string, first: boolean): boolean {
  if (/^(?:e\.g|i\.e)$/i.test(word)) return false;
  return (
    (/\d/.test(word) && /\p{L}/u.test(word)) ||
    /\p{Ll}\p{Lu}/u.test(word) ||
    /\p{L}\.\p{L}/u.test(word) ||
    /^\p{Lu}{2,}/u.test(word) ||
    (!first && /^\p{Lu}/u.test(word))
  );
}

/**
 * Read the words of plain text. Stopwords, framing words and number-like words
 * ("2023-05-01", "6+") are left out: numbers have their own check. Number words ("five")
 * and amounts ("thousands") are facts like any number, so they are always specific.
 */
function readWords(text: string, truth: GroundTruth, mode: Mode): Word[] {
  const inHeading = mode === "heading" || mode === "question";
  const words = [...text.matchAll(WORD_PATTERN)].map((match, index): Word => {
    const word = match[0].replace(/['’]s$/i, ""); // "Ada's" -> "Ada"
    const counts = countsIn(word);
    const amount = counts.length > 0 || AMOUNT_WORDS.has(word.toLowerCase());
    return {
      text: word,
      specific: mode === "heading" || amount || isNameLike(word, index === 0),
      known:
        counts.length > 0
          ? counts.every((count) => truth.numbers.has(count))
          : knowsTerm(word, truth),
      terms: termsOf(word).filter(
        (term) => !FRAMING.has(term) && !(inHeading && HEADING_LABELS.has(term)),
      ),
    };
  });
  joinNeighbours(words, truth);
  return words.filter((word) => word.terms.length > 0 && !/^[\d.,+-]+$/.test(word.text));
}

/** "Full Stack" is known when the material says "fullstack", and so on. */
function joinNeighbours(words: Word[], truth: GroundTruth): void {
  for (let i = 0; i + 1 < words.length; i++) {
    const first = words[i];
    const second = words[i + 1];
    if (!first || !second || (first.known && second.known)) continue;
    const joined = wordsOf(first.text).join("") + wordsOf(second.text).join("");
    if (truth.words.has(joined)) {
      first.known = true;
      second.known = true;
    }
  }
}

/** Links, emails and usernames pulled out of Markdown, and the plain text that is left. */
interface Claims {
  text: string;
  urls: string[];
  emails: string[];
  handles: string[];
}

/**
 * `[text](url)` keeps its text and checks its url; images, tags and emphasis go. A link
 * written without "https://" counts as a link when the material links to its site
 * ("github.com/ada/seaglass"); otherwise it is read as words, so "Next.js/React" stays
 * a pair of names. (Brackets are not allowed inside labels and targets, which keeps the
 * patterns fast on broken Markdown.)
 */
function separateLinks(markdown: string, hosts: ReadonlySet<string>): Claims {
  const urls: string[] = [];
  const emails: string[] = [];
  const handles: string[] = [];
  const collect = (target: string) => {
    if (/^mailto:/i.test(target)) emails.push(target.slice(7).split("?")[0] ?? "");
    else if (/^(?:https?:\/\/|www\.)/i.test(target)) urls.push(target);
  };
  // A replacer that moves each match into `list` and leaves a space in the text.
  const take = (list: string[]) => (claim: string) => {
    list.push(claim);
    return " ";
  };
  const text = markdown
    .replace(/!\[[^\][]*\]\(([^()\s]*)(?:\s[^()]*)?\)/g, (_match, target: string) => {
      collect(target);
      return " ";
    })
    .replace(
      /\[([^\][]*)\]\(([^()\s]*)(?:\s[^()]*)?\)/g,
      (_match, label: string, target: string) => {
        collect(target);
        return label;
      },
    )
    .replace(/<((?:https?:|mailto:)[^<>\s]+)>/gi, (_match, target: string) => {
      collect(target);
      return " ";
    })
    .replace(URL_PATTERN, take(urls))
    .replace(EMAIL_PATTERN, take(emails))
    .replace(BARE_URL_PATTERN, (url) => {
      if (!url.includes("/") || !hosts.has(hostOf(normalizeUrl(url)))) return url;
      urls.push(url);
      return " ";
    })
    .replace(HANDLE_PATTERN, take(handles))
    .replace(/<[^<>]+>/g, " ")
    .replace(/[*_~`]+/g, " ");
  return { text, urls, emails, handles };
}

/**
 * How strict to be: a sentence needs its facts and most words; a heading needs every
 * word but generic labels ("Background"), since it names the item; a question heading
 * ("## Is she available?") states no fact, so only its names, numbers and links are
 * checked. An answer (a sentence under a question heading) is a sentence that must also
 * state something checkable: a bare "No." would confirm or deny the question unchecked.
 */
type Mode = "sentence" | "answer" | "heading" | "question";

/** Why the material does not support this text, or null when it does. */
function findProblem(markdown: string, truth: GroundTruth, mode: Mode): string | null {
  const { text, urls, emails, handles } = separateLinks(markdown, truth.hosts);
  const words = readWords(text, truth, mode);
  const numbers = numbersIn(text);
  const missing = [
    ...urls.filter((url) => !knowsUrl(url, truth)).map((url) => trimEnd(url, ".,;:!?)")),
    ...emails.filter((email) => !truth.emails.has(email.toLowerCase())),
    ...handles.filter((handle) => !knowsHandle(handle, truth)),
    ...numbers.filter((number) => !truth.numbers.has(normalizeNumber(number))),
    ...words.filter((word) => word.specific && !word.known).map((word) => word.text),
  ];
  if (missing.length > 0) return `missing: ${unique(missing).join(", ")}`;
  if (mode === "heading" || mode === "question") return null;
  const claims = words.length + numbers.length + urls.length + emails.length + handles.length;
  if (mode === "answer" && claims === 0) return "answers the question with no fact to check";
  return wordShareProblem(words, truth);
}

/** Most of the ordinary words must be in the material too (all of them when there are few). */
function wordShareProblem(words: Word[], truth: GroundTruth): string | null {
  const terms = words.flatMap((word) =>
    word.terms.map((term) => ({ word: word.text, found: word.known || knowsTermOf(term, truth) })),
  );
  const notFound = unique(terms.filter((term) => !term.found).map((term) => term.word));
  if (notFound.length === 0) return null;
  if (terms.length <= FEW_WORDS) return `missing: ${notFound.join(", ")}`;

  const share = terms.filter((term) => term.found).length / terms.length;
  if (share >= MIN_WORD_SHARE) return null;
  return `only ${Math.floor(share * 100)}% of words found; not found: ${notFound.join(", ")}`;
}

/** A term, or one of its word family ("contributing" / "contributions"). */
function knowsTermOf(term: string, truth: GroundTruth): boolean {
  if (truth.terms.has(term)) return true;
  return term.length > FAMILY_LENGTH && truth.families.has(term.slice(0, FAMILY_LENGTH));
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}

// ---------------------------------------------------------------------------------------
// Sentences

// "." "!" or "?" (a run of them counts once), closing quotes, brackets or emphasis, then a
// space and more text.
const SENTENCE_END = /(?<![.!?])[.!?]+["'”’)\]*_]*(?= \S)/g;

/**
 * Split text into sentences. Line breaks inside a paragraph are spaces; blank lines always
 * end a sentence. A period ends a sentence only when a space and a capital letter, digit
 * or opening mark follow, so "Next.js", "v1.2", "3.5", URLs and emails never split, and
 * neither do "e.g.", "Dr.", degrees such as "M.Sc." or initials such as "J. R. R. Tolkien".
 */
export function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  for (const paragraph of text.split(/\n[ \t]*\n/)) {
    const flat = paragraph.replace(/\s+/g, " ").trim();
    let start = 0;
    for (const match of flat.matchAll(SENTENCE_END)) {
      const end = match.index + match[0].length;
      if (!endsSentence(flat, match.index, end)) continue;
      sentences.push(flat.slice(start, end).trim());
      start = end;
    }
    sentences.push(flat.slice(start).trim());
  }
  return sentences.filter((sentence) => sentence !== "");
}

/** Does the terminator at `at` (ending at `end`, before a space) close a sentence? */
function endsSentence(text: string, at: number, end: number): boolean {
  const next = text.charAt(end + 1);
  if (!/[\p{Lu}\p{N}"'“‘([*_`]/u.test(next)) return false;
  if (text[at] !== ".") return true; // "!" and "?" always end one
  // The word before the period. The text has single spaces only (see splitSentences).
  const word = text.slice(text.lastIndexOf(" ", at - 1) + 1, at);
  const before = word.replace(/^[^\p{L}\p{N}]+/u, "");
  if (NO_BREAK_AFTER.has(before.toLowerCase())) return false;
  // An initial ("J."), dotted letters ("U.S.") or a degree ("M.Sc.") rarely end a sentence.
  return (
    !/^\p{Lu}$/u.test(before) &&
    !/^(?:\p{L}\.)+\p{L}$/u.test(before) &&
    !DOTTED_ABBREVIATION.test(before)
  );
}

// ---------------------------------------------------------------------------------------
// The file

/** A paragraph, list item, table row or code block. */
interface TextBlock {
  kind: "text";
  /**
   * How it is checked: sentence by sentence, or as one unit. A table row or a code block
   * is never rewritten in part: that would break it.
   */
  unit: "sentences" | "row" | "code";
  /** What goes before the text when it is rewritten: "- ", "1. ", "> " or "". */
  marker: string;
  body: string;
  lines: string[];
  /** A blank line came before it. */
  gap: boolean;
}

/** A piece of the file body, in order. */
type Block =
  | { kind: "title"; line: string }
  | { kind: "heading"; level: number; text: string; line: string }
  | { kind: "rule"; line: string; gap: boolean }
  /** A table's header row and the "| --- |" line under it: labels, not facts. */
  | { kind: "tableHead"; lines: string[]; gap: boolean }
  | TextBlock;

/** What is left after the check, ready to be written back. */
interface Piece {
  /** "content" and "row" (a table row) are text; the rest is structure around it. */
  kind: "title" | "heading" | "content" | "row" | "rule" | "tableHead";
  level: number;
  lines: string[];
  gap: boolean;
}

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$|^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const ITEM = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+|\s*>\s?)(.*)$/;
const TABLE_ROW = /^\s*\|/;
// The line under a table's header row: "| --- | :---: |", "|---|---|".
const TABLE_SEPARATOR = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*)?$/;

/**
 * Check one learned file. Frontmatter and the `# Title` line are kept; every `##` section
 * whose heading the material does not support is removed whole, and every unsupported
 * sentence or list item is removed with a reason. Sections left empty are dropped, and
 * when nothing but the title remains the file itself is dropped (`file: null`).
 */
export function checkFile(
  file: LearnedFile,
  truth: GroundTruth,
): { file: LearnedFile | null; removed: Removal[] } {
  const removed: Removal[] = [];
  const remove = (text: string, reason: string) => {
    removed.push({ file: file.name, text: text.replace(/\s+/g, " ").trim(), reason });
  };

  const source = file.markdown.replace(/^﻿/, "").replace(/\r\n?/g, "\n"); // BOM, CRLF
  const { head, body } = splitFrontmatter(source);
  const pieces: Piece[] = [];
  let droppedLevel = 0; // inside a removed section of this level (0: none)
  let textMode: Mode = "sentence"; // "answer" under a question heading

  for (const block of parseBlocks(body)) {
    if (block.kind === "title") {
      pieces.push({ kind: "title", level: 1, lines: [block.line], gap: true });
      continue;
    }
    if (block.kind === "heading") {
      if (droppedLevel > 0 && block.level > droppedLevel) continue; // a subsection of it
      droppedLevel = 0;
      const mode = block.text.trim().endsWith("?") ? "question" : "heading";
      textMode = mode === "question" ? "answer" : "sentence";
      const problem = findProblem(block.text, truth, mode);
      if (problem) {
        remove(block.line, `${problem} (whole section removed)`);
        droppedLevel = block.level;
      } else {
        pieces.push({ kind: "heading", level: block.level, lines: [block.line], gap: true });
      }
      continue;
    }
    if (droppedLevel > 0) continue;
    if (block.kind === "rule") {
      pieces.push({ kind: "rule", level: 0, lines: [block.line], gap: block.gap });
      continue;
    }
    if (block.kind === "tableHead") {
      pieces.push({ kind: "tableHead", level: 0, lines: block.lines, gap: block.gap });
      continue;
    }
    const lines = checkText(block, truth, textMode, remove);
    const kind = block.unit === "row" ? "row" : "content";
    if (lines) pieces.push({ kind, level: 0, lines, gap: block.gap });
  }

  const kept = prune(pieces);
  if (!kept.some(isText)) return { file: null, removed };
  return { file: { ...file, markdown: render(head, kept) }, removed };
}

/** The lines to keep for a block (rewritten when only some sentences survive), or null. */
function checkText(
  block: TextBlock,
  truth: GroundTruth,
  mode: Mode,
  remove: (text: string, reason: string) => void,
): string[] | null {
  if (block.unit !== "sentences") {
    const problem = findProblem(block.body, truth, mode);
    if (problem) remove(block.body, problem);
    return problem ? null : block.lines;
  }
  const sentences = splitSentences(block.body);
  const kept = sentences.filter((sentence) => {
    const problem = findProblem(sentence, truth, mode);
    if (problem) remove(sentence, problem);
    return problem === null;
  });
  if (kept.length === sentences.length) return block.lines; // untouched: keep its formatting
  if (kept.length === 0) return null;
  return [`${block.marker}${kept.join(" ")}`];
}

function splitFrontmatter(markdown: string): { head: string[]; body: string } {
  const lines = markdown.split("\n");
  if (lines[0]?.trim() !== "---") return { head: [], body: markdown };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) return { head: [], body: markdown };
  return { head: lines.slice(0, end + 1), body: lines.slice(end + 1).join("\n") };
}

/** Split the body into headings, rules and text blocks. The first `# ` line is the title. */
function parseBlocks(body: string): Block[] {
  const lines = body.split("\n");
  const blocks: Block[] = [];
  let gap = false; // a blank line came before this line
  let open: TextBlock | null = null; // a paragraph or list item the next line may continue
  let hasTitle = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      gap = true;
      open = null;
      continue;
    }
    if (open && !gap && isPlainLine(line)) {
      open.body += ` ${line.trim()}`;
      open.lines.push(line);
      continue;
    }

    const block = readBlock(lines, i, gap, hasTitle);
    blocks.push(block);
    if (block.kind === "title") hasTitle = true;
    // A code block or a table head spans several lines: skip the rest of them.
    if (block.kind === "text" || block.kind === "tableHead") i += block.lines.length - 1;
    open = block.kind === "text" && block.unit === "sentences" ? block : null;
    gap = false;
  }
  return blocks;
}

/** The block that starts at line `index`. */
function readBlock(lines: string[], index: number, gap: boolean, hasTitle: boolean): Block {
  const line = lines[index] ?? "";
  const next = lines[index + 1] ?? "";
  const fence = FENCE.exec(line)?.[1];
  if (fence) {
    const end = fenceEnd(lines, index, fence);
    const body = lines.slice(index + 1, end).join("\n");
    return {
      kind: "text",
      unit: "code",
      marker: "",
      body,
      lines: lines.slice(index, end + 1),
      gap,
    };
  }
  const heading = HEADING.exec(line);
  if (heading) {
    const level = heading[1]?.length ?? 1;
    if (level === 1 && !hasTitle) return { kind: "title", line };
    return { kind: "heading", level, text: heading[2] ?? "", line };
  }
  if (TABLE_ROW.test(line) && TABLE_SEPARATOR.test(next)) {
    return { kind: "tableHead", lines: [line, next], gap };
  }
  if (RULE.test(line)) return { kind: "rule", line, gap };

  const item = ITEM.exec(line);
  if (item) {
    const [, marker = "", text = ""] = item;
    return { kind: "text", unit: "sentences", marker, body: text, lines: [line], gap };
  }
  const unit = TABLE_ROW.test(line) ? "row" : "sentences";
  return { kind: "text", unit, marker: "", body: line.trim(), lines: [line], gap };
}

/** A line that continues the paragraph or list item above it. */
function isPlainLine(line: string): boolean {
  return ![FENCE, HEADING, RULE, ITEM, TABLE_ROW].some((pattern) => pattern.test(line));
}

/** The index of the line that closes a code fence opened at `start` (or the last line). */
function fenceEnd(lines: string[], start: number, fence: string): number {
  for (let i = start + 1; i < lines.length; i++) {
    const marker = FENCE.exec(lines[i] ?? "")?.[1];
    if (marker && marker[0] === fence[0] && marker.length >= fence.length) return i;
  }
  return lines.length - 1;
}

/**
 * Drop headings with nothing left under them, rules with no text beside them, and table
 * heads whose rows were all removed.
 */
function prune(pieces: Piece[]): Piece[] {
  return pieces.filter((piece, index) => {
    const next = pieces[index + 1];
    if (piece.kind === "heading") return hasContentBelow(pieces, index);
    if (piece.kind === "tableHead") return next?.kind === "row";
    if (piece.kind === "rule") return isText(pieces[index - 1]) || isText(next);
    return true;
  });
}

/** Is this piece text that stays (not a heading, rule or table head)? */
function isText(piece: Piece | undefined): boolean {
  return piece?.kind === "content" || piece?.kind === "row";
}

function hasContentBelow(pieces: Piece[], index: number): boolean {
  const level = pieces[index]?.level ?? 0;
  for (const piece of pieces.slice(index + 1)) {
    if (isText(piece)) return true;
    if ((piece.kind === "heading" || piece.kind === "title") && piece.level <= level) return false;
  }
  return false;
}

/** Write the file back: frontmatter, then each piece, with a blank line around headings. */
function render(head: string[], pieces: Piece[]): string {
  const lines = [...head];
  let previous: Piece | undefined;
  for (const piece of pieces) {
    const afterHeading = previous?.kind === "title" || previous?.kind === "heading";
    if (lines.length > 0 && (piece.gap || afterHeading)) lines.push("");
    lines.push(...piece.lines);
    previous = piece;
  }
  return `${lines.join("\n").trim()}\n`;
}
