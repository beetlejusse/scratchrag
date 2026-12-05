// Turns the text formats a portfolio is written in into plain text for the AI to read:
// source code (React, Vue, Svelte, Astro), Markdown and MDX, HTML pages and data files.
// Code keeps its structure but loses its noise (imports, comments, class names, styles,
// icons), and proseScore() tells how much real writing a file holds, so files with none
// (UI kits, helpers) can be left out.
import { stripHtmlComments } from "../core/markdown";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const BYTE_ORDER_MARK = 0xfeff;

/** Turn \r\n and \r into \n and drop a byte order mark. */
function normalizeNewlines(text: string): string {
  const withoutMark = text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
  return withoutMark.replace(/\r\n?/g, "\n");
}

/** Squeeze every run of whitespace into one space and trim. */
function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Collapse whitespace inside each line, then drop the lines left empty. */
function compactLines(text: string): string {
  return text
    .split("\n")
    .map(collapse)
    .filter((line) => line !== "")
    .join("\n");
}

const NAMED_ENTITIES = new Map(
  Object.entries({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ensp: " ",
    emsp: " ",
    thinsp: " ",
    shy: "",
    zwj: "",
    zwnj: "",
    ndash: "–",
    mdash: "—",
    minus: "−",
    hellip: "…",
    bull: "•",
    middot: "·",
    lsquo: "‘",
    rsquo: "’",
    sbquo: "‚",
    ldquo: "“",
    rdquo: "”",
    bdquo: "„",
    laquo: "«",
    raquo: "»",
    lsaquo: "‹",
    rsaquo: "›",
    copy: "©",
    reg: "®",
    trade: "™",
    deg: "°",
    plusmn: "±",
    times: "×",
    divide: "÷",
    frac12: "½",
    frac14: "¼",
    frac34: "¾",
    sup2: "²",
    sup3: "³",
    micro: "µ",
    euro: "€",
    pound: "£",
    yen: "¥",
    cent: "¢",
    sect: "§",
    para: "¶",
    dagger: "†",
    larr: "←",
    rarr: "→",
    uarr: "↑",
    darr: "↓",
    harr: "↔",
    lArr: "⇐",
    rArr: "⇒",
    hearts: "♥",
    check: "✓",
    star: "☆",
    starf: "★",
    iexcl: "¡",
    iquest: "¿",
    aelig: "æ",
    AElig: "Æ",
    oslash: "ø",
    Oslash: "Ø",
    szlig: "ß",
    eth: "ð",
    thorn: "þ",
  }),
);

/**
 * Unicode combining marks (by code point) for accented-letter entities: &eacute; is "e"
 * followed by the combining acute accent, which normalizes to "é".
 */
const ACCENTS = new Map(
  Object.entries({
    acute: 0x0301,
    grave: 0x0300,
    circ: 0x0302,
    tilde: 0x0303,
    uml: 0x0308,
    ring: 0x030a,
    cedil: 0x0327,
  }),
);

function accentedLetter(name: string): string | undefined {
  const match = /^([a-zA-Z])(acute|grave|circ|tilde|uml|ring|cedil)$/.exec(name);
  const accent = match ? ACCENTS.get(match[2] ?? "") : undefined;
  if (!match || accent === undefined) return undefined;
  const letter = `${match[1]}${String.fromCharCode(accent)}`.normalize("NFC");
  return letter.length === 1 ? letter : undefined; // only letters that really exist, like é
}

function fromCodePoint(code: number): string | undefined {
  const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
  return valid ? String.fromCodePoint(code) : undefined;
}

/**
 * Decode HTML entities: the common named ones (&amp; &nbsp; &mdash; &eacute;...) and
 * numeric ones (&#39; &#x2014;). Unknown entities are left as they are, and the text is
 * decoded once, so "&amp;lt;" becomes "&lt;", not "<".
 */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g,
    (entity, name: string) => {
      if (name.startsWith("#")) {
        const hex = name[1] === "x" || name[1] === "X";
        return fromCodePoint(Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)) ?? entity;
      }
      return NAMED_ENTITIES.get(name) ?? accentedLetter(name) ?? entity;
    },
  );
}

/** Parse the attributes of one HTML tag into a map with lowercase names. */
function parseAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const inner = tag.replace(/^<\/?[\w:.-]*/, "").replace(/\/?>$/, "");
  for (const match of inner.matchAll(
    /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
  )) {
    const name = (match[1] ?? "").toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (!attributes.has(name)) attributes.set(name, decodeEntities(value));
  }
  return attributes;
}

// ---------------------------------------------------------------------------
// How much real writing a text holds
// ---------------------------------------------------------------------------

/**
 * Links, emails and handles ("x.com/ada", "ada@example.dev", "@ada") are facts too: they
 * count as labels, and a long one is never taken for a base64 blob.
 */
const CONTACT_WORD =
  /^(?:(?:https?:\/\/|mailto:|www\.)\S|@[\w.-]{2,}$|[^\s@]+@[^\s@]+\.[a-z]{2,}$|[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/)/i;

/**
 * How much one piece of text counts as writing. A sentence (four or more words with
 * letters) is one prose unit. A short label with a capital or several words ("Tailwind
 * CSS", "Kotlin", "May 2024") is a quarter, so four skill names add up to one sentence.
 * A lone lowercase word ("default", "button", "sm") is a code value, not writing.
 */
function unitScore(text: string): number {
  const words = text.split(/\s+/).filter(isWord);
  if (words.length >= 4) return 1;
  if (words.length >= 2) return 0.25;
  const [word = ""] = words;
  return words.length === 1 && isLabelWord(word) ? 0.25 : 0;
}

/** A word holds a letter and is not an identifier such as ADD_TOAST or sidebar_state. */
function isWord(token: string): boolean {
  return /\p{L}/u.test(token) && (!token.includes("_") || CONTACT_WORD.test(token));
}

/**
 * A lone word reads as a label when it has a capital and is not camelCase ("Kotlin",
 * "GraphQL", not "useState"), or when it is a link, an email or a handle.
 */
function isLabelWord(word: string): boolean {
  if (CONTACT_WORD.test(word)) return true;
  const letters = word.match(/\p{L}/gu)?.length ?? 0;
  return letters >= 2 && /\p{Lu}/u.test(word) && !/^\p{Ll}+\p{Lu}/u.test(word);
}

function scoreUnits(units: string[]): number {
  return Math.floor(units.reduce((sum, unit) => sum + unitScore(unit), 0));
}

/**
 * How much real writing plain text holds, line by line: every line with four or more
 * words is one prose unit, and four short labels count as one more. For source code, use
 * the score extractCodeText() returns: it counts only strings and markup text, so code
 * mechanics never count as writing.
 */
export function proseScore(text: string): number {
  return scoreUnits(normalizeNewlines(text).split("\n"));
}

// ---------------------------------------------------------------------------
// Code: noise detection
// ---------------------------------------------------------------------------

const URL_START = /^(?:https?:\/\/|mailto:|www\.)/i;

/** Share of the visible characters that are letters: low for ASCII art and number tables. */
function letterShare(text: string): number {
  const visible = text.replace(/\s+/g, "");
  const letters = visible.match(/\p{L}/gu)?.length ?? 0;
  return visible.length === 0 ? 0 : letters / visible.length;
}

/**
 * ASCII art, box drawings and progress bars: few letters, and drawn over several lines
 * or with runs of the same symbol ("+-----+", "████░░"). A line full of numbers, such
 * as "Percentage: 92.4% (2019), 88% (2017)", is a fact and stays.
 */
function isAsciiArt(text: string): boolean {
  if (text.length < 40 || letterShare(text) >= 0.35) return false;
  return text.includes("\n") || /([^\p{L}\p{N}\s])\1\1/u.test(text);
}

/** SVG path data such as "M12 2L2 7l10 5 10-5-10-5z". */
function isSvgPath(text: string): boolean {
  return (
    text.length >= 10 &&
    /^[Mm]\s*[-+.\d]/.test(text) &&
    /^[MmLlHhVvCcSsQqTtAaZzEe\d\s.,+-]+$/.test(text)
  );
}

const CLASS_TOKEN = /^!?[a-z0-9:/.[\]#%_()&>*+=~-]+$/;
const BARE_UTILITIES = new Set(
  (
    "flex grid inline block hidden relative absolute fixed sticky static truncate underline " +
    "uppercase lowercase capitalize italic container border rounded shadow grow shrink " +
    "transition antialiased group peer invisible visible"
  ).split(" "),
);
const UTILITY_PREFIX =
  /^-?(?:bg|text|font|border|rounded|shadow|ring|items|justify|content|self|place|gap|space|col|row|grid|flex|inline|overflow|transition|duration|ease|animate|opacity|leading|tracking|whitespace|cursor|select|outline|decoration|underline|line|list|z|[pm][xytrbl]?|[wh]|size|min|max|top|left|right|bottom|inset|object|aspect|backdrop|blur|from|via|to|divide|order|origin|scale|rotate|translate|fill|stroke|sr)-/;
/** A variant ("hover:", "md:"), a number scale ("p-4", "bg-black/50") or an arbitrary value ("w-[3px]"). */
const UTILITY_MODIFIER = /[a-z\]]:|[a-z]-\d|[a-z]\/\d|\[/;
/** Only a variant or an arbitrary value: "md:flex", "w-[3px]" (but not "gpt-4"). */
const UTILITY_SYNTAX = /[a-z\]]:|\[/;

function isUtilityClass(token: string): boolean {
  const bare = token.replace(/^!/, "");
  return BARE_UTILITIES.has(bare) || UTILITY_PREFIX.test(bare) || UTILITY_MODIFIER.test(bare);
}

/**
 * One class on its own, such as "p-4", "md:flex" or "w-[3px]": a modifier on a known
 * utility. "gpt-4", "covid-19" and "jan-2024" have the shape of a number scale but no
 * utility name, so they stay.
 */
function isLoneUtilityClass(token: string): boolean {
  const bare = token.replace(/^!/, "");
  return UTILITY_MODIFIER.test(bare) && (UTILITY_PREFIX.test(bare) || UTILITY_SYNTAX.test(bare));
}

/** A list of CSS utility classes, e.g. "flex items-center gap-2 hover:bg-muted". */
function looksLikeClassList(text: string): boolean {
  if (URL_START.test(text)) return false;
  const tokens = text.split(/\s+/).filter(Boolean);
  // Arbitrary values may hold anything: "transition-[width,height]" is still one class.
  const classLike = (token: string) => CLASS_TOKEN.test(token.replace(/\[[^\]]*\]/g, "[]"));
  if (tokens.length === 0 || !tokens.every(classLike)) return false;
  if (tokens.length === 1) return isLoneUtilityClass(tokens[0] ?? "");
  return tokens.filter(isUtilityClass).length * 2 > tokens.length;
}

/** Code kept in a string, such as a shader or CSS: most of its lines end in ; { or }. */
function looksLikeCode(text: string): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const codeLines = lines.filter((line) => /[;{}]$/.test(line)).length;
  return lines.length >= 3 && codeLines * 2 >= lines.length;
}

/**
 * Strings that are data, not words: data URIs, hex blobs, SVG paths, ASCII art, class
 * lists, embedded code, and long strings without spaces (base64, hashes) unless they
 * are links ("https://...", "linkedin.com/in/...") or emails.
 */
function isNoiseString(value: string): boolean {
  const text = value.trim();
  if (text === "") return false;
  if (/^data:/i.test(text) || /^(?:0x)?[0-9a-f]{24,}$/i.test(text) || isSvgPath(text)) return true;
  if (!/\s/.test(text) && text.length > 40 && !CONTACT_WORD.test(text)) return true;
  return isAsciiArt(text) || looksLikeClassList(text) || looksLikeCode(text);
}

/** Attributes that only style or wire up an element: they never say anything about a person. */
const NOISE_ATTRIBUTES = new Set(
  (
    "classname class style tw sx css key ref target rel role tabindex xmlns viewbox loading " +
    "decoding priority sizes fill stroke strokewidth width height initial animate exit " +
    "transition variants whilehover whiletap whileinview viewport layout"
  ).split(" "),
);

function isNoiseAttribute(name: string): boolean {
  const bare = name.replace(/^(?::|v-bind:)/, "").toLowerCase();
  return (
    NOISE_ATTRIBUTES.has(bare) || /^(?:aria|data)-/.test(bare) || /^(?:class|style):/.test(bare)
  );
}

/** Undo the escapes in a JavaScript string ("I\'m\n" -> "I'm" plus a newline). */
function unescapeJs(raw: string): string {
  return raw.replace(
    /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g,
    (_match, sequence: string) => {
      if (/^[ux]/.test(sequence) && sequence.length > 1) {
        return fromCodePoint(Number.parseInt(sequence.replace(/^[ux]\{?|\}$/g, ""), 16)) ?? "";
      }
      if (sequence === "n") return "\n";
      if (sequence === "t") return "\t";
      return /^[rbfv0\n]$/.test(sequence) ? "" : sequence;
    },
  );
}

// ---------------------------------------------------------------------------
// Code: the scanner
// ---------------------------------------------------------------------------

/** Lines that only wire modules together: imports, re-exports and "use client" directives. */
// The import clause ("type { A }", "B, * as C") runs to "from" without crossing a quote,
// ";" or "(", and only one part of the pattern may take each space, so a broken line
// costs one pass. "import(" and "import.meta" are not statements and stay.
const MODULE_SYNTAX = [
  /[ \t]*import(?=[\s{*])(?:[^"'`;()]*?\bfrom)?\s*(["'])[^"'\n]*\1[ \t]*(?:(?:with|assert)\s*\{[^}]*\})?[ \t]*;?/y,
  /[ \t]*export\s*(?:type\s+)?(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])[^"'\n]*\1[ \t]*;?/y,
  /[ \t]*(["'])use [a-z]+\1[ \t]*;?[ \t]*(?=\n|$)/y,
];
/** Template literals that hold CSS or queries: styled.div`...`, css`...`, gql`...`. */
const STYLE_TAG =
  /(?:\bstyled(?:\.[\w$]+|\([^()]*\))(?:\.attrs\([^()]*\))?|\b(?:css|keyframes|createGlobalStyle|injectGlobal|gql|graphql))$/;
/** Strings that are messages for developers, not readers: errors, logs, displayName. */
const CODE_MESSAGE = /(?:\.displayName\s*=|\b\w*Error\(|\bconsole\.\w+\()$/;
const CODE_SPECIAL = /["'`/<{}\n]/g;
const TEMPLATE_SPECIAL = /[`\\]|\$\{/g;
const MARKUP_SPECIAL = /[<{]/g;
const VOID_ELEMENTS = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);
const INLINE_ELEMENTS = new Set(
  (
    "a abbr b bdi bdo cite code data del dfn em i ins kbd label mark q s samp small span " +
    "strong sub sup time u var wbr"
  ).split(" "),
);
/** Elements whose content is never prose: skipped (style, svg) or read as code (script). */
const RAW_ELEMENTS = new Set(["script", "style", "svg"]);
/** How deep elements and {expressions} may nest before the scanner stops descending. */
const MAX_DEPTH = 200;

interface Mark {
  out: number;
  units: number;
}

interface Tag {
  name: string;
  selfClosing: boolean;
  /** Whether the tag was kept in the output (useful attributes, a heading, a component). */
  shown: boolean;
}

/** What replaces a tag that is dropped: a line break for blocks and components. */
function tagBreak(name: string): string {
  return INLINE_ELEMENTS.has(name.toLowerCase()) ? "" : "\n";
}

function sameTag(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Whitespace around markup text: a line break if it held one, else one space (or none). */
function edgeSpace(space: string): string {
  if (space.includes("\n")) return "\n";
  return space === "" ? "" : " ";
}

/**
 * A small scanner over JavaScript/TypeScript with JSX, and over the markup of Vue,
 * Svelte and Astro files. It knows where strings, comments, regex literals, template
 * literals and tags start and end, so it never mistakes the "//" in a URL for a comment.
 * It writes the cleaned text to `out` and collects the human text it meets (strings and
 * markup text) in `units`, for the prose score.
 */
class CodeScanner {
  readonly units: string[] = [];
  private readonly src: string;
  private readonly out: string[] = [];
  private pos = 0;
  /** How many elements and {expressions} (or template ${}) we are inside. */
  private depth = 0;

  constructor(source: string) {
    this.src = source;
  }

  /** Scan the whole file and return the cleaned text. */
  run(): string {
    const end = this.src.length;
    const astro = /^\s*---[ \t]*\n/.exec(this.src);
    const closing = /\n---[ \t]*(?:\n|$)/g;
    closing.lastIndex = astro ? astro[0].length - 1 : 0;
    const frontmatterEnd = astro ? closing.exec(this.src) : null;

    if (astro && frontmatterEnd) {
      // Astro: code between the --- fences, then markup.
      this.pos = astro[0].length;
      this.code(frontmatterEnd.index, false);
      this.emit("\n");
      this.pos = frontmatterEnd.index + frontmatterEnd[0].length;
      this.markup(null, [], end, false);
    } else if (/^\s*</.test(this.src)) {
      // Vue, Svelte or HTML-like files start with a tag.
      this.markup(null, [], end, false);
    } else {
      this.code(end, false);
    }
    return this.out.join("");
  }

  // --- output -------------------------------------------------------------

  private emit(text: string): void {
    this.out.push(text);
  }

  private mark(): Mark {
    return { out: this.out.length, units: this.units.length };
  }

  /** Throw away everything written since `mark`. */
  private restore(mark: Mark): void {
    this.out.length = mark.out;
    this.units.length = mark.units;
  }

  private since(mark: Mark): string {
    return this.out.slice(mark.out).join("");
  }

  /**
   * The last characters written (up to 80, trailing whitespace dropped), to judge what a
   * "/", "<", string or template means from what comes before it. Each piece is cut to
   * 80 characters first, so a long run of blank lines or a huge piece costs little.
   */
  private before(): string {
    let tail = "";
    for (let i = this.out.length - 1; i >= 0 && tail.length < 80; i--) {
      const piece = this.out[i] ?? "";
      // Until something visible is found, whitespace-only pieces add nothing.
      tail = tail === "" ? piece.trimEnd().slice(-80) : `${piece.slice(-80)}${tail}`;
    }
    return tail.slice(-80);
  }

  // --- code ---------------------------------------------------------------

  /** Scan code up to `end`, or up to the "}" that closes an expression when `untilBrace`. */
  private code(end: number, untilBrace: boolean): void {
    let depth = 0;
    if (!untilBrace) this.skipModuleSyntax();
    while (this.pos < end) {
      const ch = this.src.charAt(this.pos);
      if (ch === "\n") {
        this.emit("\n");
        this.pos++;
        if (!untilBrace) this.skipModuleSyntax();
      } else if (ch === '"' || ch === "'") {
        this.string(ch);
      } else if (ch === "`") {
        this.template(end);
      } else if (this.src.startsWith("//", this.pos)) {
        this.skipTo("\n", false);
      } else if (this.src.startsWith("/*", this.pos)) {
        this.skipTo("*/", true);
        this.emit(" ");
      } else if (ch === "/") {
        this.slash();
      } else if (ch === "<" && this.jsxAllowed()) {
        this.element(end, []);
      } else if (ch === "{") {
        depth++;
        this.emit(ch);
        this.pos++;
      } else if (ch === "}") {
        if (untilBrace && depth === 0) return;
        depth--;
        this.emit(ch);
        this.pos++;
      } else {
        this.plain(end);
      }
    }
  }

  /**
   * Scan the code of an {expression} or a template's ${...}, up to its closing "}".
   * Nested deeper than MAX_DEPTH (no real file is), the rest is written as it is, so
   * the scanner never runs out of stack.
   */
  private nested(end: number): void {
    if (this.depth >= MAX_DEPTH) {
      this.emit(this.src.slice(this.pos, end));
      this.pos = end;
      return;
    }
    this.depth++;
    this.code(end, true);
    this.depth--;
  }

  /** Write ordinary code up to the next character that may start something. */
  private plain(end: number): void {
    CODE_SPECIAL.lastIndex = this.pos + 1;
    const match = CODE_SPECIAL.exec(this.src);
    const stop = match && match.index < end ? match.index : end;
    this.emit(this.src.slice(this.pos, stop));
    this.pos = stop;
  }

  private skipModuleSyntax(): void {
    for (const pattern of MODULE_SYNTAX) {
      pattern.lastIndex = this.pos;
      const match = pattern.exec(this.src);
      if (match) {
        this.pos += match[0].length;
        return;
      }
    }
  }

  /** Move past the next `marker` (or to it, when `consume` is false), or to the end. */
  private skipTo(marker: string, consume: boolean): void {
    const index = this.src.indexOf(marker, this.pos);
    if (index === -1) this.pos = this.src.length;
    else this.pos = consume ? index + marker.length : index;
  }

  private string(quote: string): void {
    const message = CODE_MESSAGE.test(this.before());
    let i = this.pos + 1;
    while (i < this.src.length) {
      const ch = this.src.charAt(i);
      if (ch === "\\") i += 2;
      else if (ch === quote || ch === "\n") break;
      else i++;
    }
    const raw = this.src.slice(this.pos + 1, Math.min(i, this.src.length));
    this.pos = this.src.charAt(i) === quote ? i + 1 : Math.min(i, this.src.length);

    const value = unescapeJs(raw);
    if (isNoiseString(value)) {
      this.emit(`${quote}${quote}`);
      return;
    }
    this.emit(`${quote}${raw}${quote}`);
    if (!message) this.units.push(value);
  }

  private template(end: number): void {
    const mark = this.mark();
    const styled = STYLE_TAG.test(this.before());
    const message = CODE_MESSAGE.test(this.before());
    const texts: string[] = [];
    this.emit("`");
    this.pos++;
    while (this.pos < end) {
      const ch = this.src.charAt(this.pos);
      if (ch === "`") {
        this.pos++;
        break;
      }
      if (ch === "\\") {
        const escaped = this.src.slice(this.pos, this.pos + 2);
        this.emit(escaped);
        texts.push(escaped);
        this.pos += 2;
      } else if (this.src.startsWith("${", this.pos)) {
        this.emit("${");
        texts.push(" ");
        this.pos += 2;
        this.nested(end);
        if (this.src.charAt(this.pos) === "}") this.pos++;
        this.emit("}");
      } else {
        TEMPLATE_SPECIAL.lastIndex = this.pos;
        const match = TEMPLATE_SPECIAL.exec(this.src);
        const stop = match && match.index < end ? match.index : end;
        const run = this.src.slice(this.pos, stop);
        this.emit(run);
        texts.push(run);
        this.pos = stop;
      }
    }
    const value = unescapeJs(texts.join(""));
    if (styled || isNoiseString(value)) {
      this.restore(mark);
      this.emit("``");
      return;
    }
    this.emit("`");
    if (!message) this.units.push(value);
  }

  /** A "/" is a regex literal after an operator or keyword, and division after a value. */
  private slash(): void {
    const before = this.before();
    const last = before.charAt(before.length - 1);
    const regexAllowed =
      before === "" ||
      "(,=:[!&|?{};+-*%<>~^".includes(last) ||
      /(?:^|[^\w$.])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(
        before,
      );
    if (!(regexAllowed && this.regex())) {
      this.emit("/");
      this.pos++;
    }
  }

  /** Read a regex literal on this line; false when there is none. */
  private regex(): boolean {
    let i = this.pos + 1;
    let inClass = false;
    while (i < this.src.length) {
      const ch = this.src.charAt(i);
      if (ch === "\n") return false;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) break;
      i++;
    }
    if (i >= this.src.length) return false;
    i++;
    while (/[a-z]/i.test(this.src.charAt(i))) i++; // flags
    this.emit(this.src.slice(this.pos, i));
    this.pos = i;
    return true;
  }

  /** A "<" starts JSX after an operator or keyword; after a name it is a generic or "less than". */
  private jsxAllowed(): boolean {
    if (!/[A-Za-z>]/.test(this.src.charAt(this.pos + 1))) return false;
    if (/^<[A-Z][\w$]*\s*(?:,|extends\b)/.test(this.src.slice(this.pos, this.pos + 40))) {
      return false; // a generic such as <T,>(value: T) => ...
    }
    const before = this.before();
    const last = before.charAt(before.length - 1);
    return (
      before === "" ||
      "(,=:?[{}!&|;>".includes(last) ||
      /(?:^|[^\w$.])(?:return|default|yield|await|case)$/.test(before)
    );
  }

  // --- markup (JSX, Vue, Svelte, Astro) ------------------------------------

  /** Read one element: its tag, then its children up to the matching closing tag. */
  private element(end: number, ancestors: string[]): void {
    const tag = this.tag(end);
    const name = tag.name.toLowerCase();
    if (tag.selfClosing || VOID_ELEMENTS.has(name)) return;
    if (name === "style" || name === "svg") {
      this.skipElementBody(name);
      return;
    }
    // Past MAX_DEPTH (say, thousands of unclosed <li> or <script> tags) children are
    // read as siblings instead, so the scanner never runs out of stack.
    if (this.depth >= MAX_DEPTH) return;
    this.depth++;
    if (name === "script") this.scriptBody();
    else this.markup(tag.name, ancestors, end, tag.shown);
    this.depth--;
  }

  /**
   * Read an opening tag. Noise attributes (class names, styles, keys, animation props)
   * are dropped; the tag itself is kept only when it still says something. Other tags
   * become a line break (blocks, components) or nothing (inline tags such as <strong>).
   */
  private tag(end: number): Tag {
    const mark = this.mark();
    this.pos++; // "<"
    const name = this.read(/[\w$.:-]*/y);
    this.emit(`<${name}`);
    let shownAttributes = 0;
    let selfClosing = false;

    while (this.pos < end) {
      this.read(/\s*/y);
      const ch = this.src.charAt(this.pos);
      if (ch === ">" || ch === "") {
        this.pos++;
        break;
      }
      if (this.src.startsWith("/>", this.pos)) {
        this.pos += 2;
        selfClosing = true;
        break;
      }
      if (ch === "{") {
        // A spread such as {...props}: code mechanics, dropped.
        const spread = this.mark();
        this.expressionValue(end);
        this.restore(spread);
        continue;
      }
      const attribute = this.read(/[^\s=>/{]+/y);
      if (attribute === "") {
        this.pos++; // a stray "/" or "="
        continue;
      }
      const attributeMark = this.mark();
      this.emit(` ${attribute}`);
      this.read(/\s*/y);
      if (this.src.charAt(this.pos) === "=") {
        this.pos++;
        this.read(/\s*/y);
        this.emit("=");
        this.attributeValue(end);
      }
      if (isNoiseAttribute(attribute)) this.restore(attributeMark);
      else shownAttributes++;
    }

    // Kept: tags with useful attributes, headings, and self-closing components such as
    // <AboutSection />, whose names say what is shown there.
    const lower = name.toLowerCase();
    const shown =
      !RAW_ELEMENTS.has(lower) &&
      (shownAttributes > 0 || /^h[1-6]$/.test(lower) || (selfClosing && /^[A-Z]/.test(name)));
    if (shown) {
      this.emit(selfClosing ? " />" : ">");
    } else {
      this.restore(mark);
      this.emit(tagBreak(name));
    }
    return { name, selfClosing, shown };
  }

  private attributeValue(end: number): void {
    const quote = this.src.charAt(this.pos);
    if (quote === '"' || quote === "'") {
      const close = this.src.indexOf(quote, this.pos + 1);
      const stop = close === -1 ? this.src.length : close;
      const raw = this.src.slice(this.pos + 1, stop);
      this.pos = Math.min(stop + 1, this.src.length);
      const value = decodeEntities(raw);
      if (isNoiseString(value)) {
        this.emit(`${quote}${quote}`);
      } else {
        this.emit(`${quote}${raw}${quote}`);
        this.units.push(value);
      }
    } else if (quote === "{") {
      this.expressionValue(end);
    } else {
      this.emit(this.read(/[^\s>]*/y)); // an unquoted HTML value
    }
  }

  /** {code} as an attribute value or spread. */
  private expressionValue(end: number): void {
    this.emit("{");
    this.pos++;
    this.nested(end);
    if (this.src.charAt(this.pos) === "}") this.pos++;
    this.emit("}");
  }

  /**
   * Read markup: text, {expressions}, child elements and comments, until the closing tag
   * of `name` (or the end, for a whole Vue/Svelte/Astro file when `name` is null).
   */
  private markup(name: string | null, ancestors: string[], end: number, shown: boolean): void {
    const open = name === null ? ancestors : [...ancestors, name];
    while (this.pos < end) {
      const ch = this.src.charAt(this.pos);
      const next = this.src.charAt(this.pos + 1);
      if (ch === "{") {
        this.expression(end);
      } else if (ch !== "<") {
        this.text(end);
      } else if (this.src.startsWith("<!--", this.pos)) {
        this.skipTo("-->", true);
      } else if (next === "!" || next === "?") {
        this.skipTo(">", true); // <!DOCTYPE html>, <?xml ...?>
      } else if (next === "/") {
        const closing = /<\/\s*([\w$.:-]*)\s*>/y;
        closing.lastIndex = this.pos;
        const match = closing.exec(this.src);
        const closingName = match?.[1] ?? "";
        if (!match) {
          this.emit("<");
          this.pos++;
        } else if (name !== null && sameTag(closingName, name)) {
          this.pos += match[0].length;
          this.emit(shown ? `</${name}>` : tagBreak(name));
          return;
        } else if (ancestors.some((ancestor) => sameTag(ancestor, closingName))) {
          return; // it closes a parent: this element was left open (fine in HTML)
        } else {
          this.pos += match[0].length; // a stray closing tag
          this.emit(tagBreak(closingName));
        }
      } else if (/[A-Za-z>]/.test(next)) {
        this.element(end, open);
      } else {
        this.emit("<"); // a lone "<" in text, as in "a < b"
        this.pos++;
      }
    }
  }

  /**
   * A run of markup text, entities decoded. Whitespace inside it collapses to one space,
   * as JSX and HTML do; whitespace around it keeps a line break if it had one, so the
   * text keeps the source's lines.
   */
  private text(end: number): void {
    MARKUP_SPECIAL.lastIndex = this.pos + 1;
    const match = MARKUP_SPECIAL.exec(this.src);
    const stop = match && match.index < end ? match.index : end;
    const raw = this.src.slice(this.pos, stop);
    this.pos = stop;
    const text = collapse(decodeEntities(raw));
    const leading = /^\s*/.exec(raw)?.[0] ?? "";
    const trailing = text === "" ? "" : (/\s*$/.exec(raw)?.[0] ?? "");
    this.emit(`${edgeSpace(leading)}${text}${edgeSpace(trailing)}`);
    if (text !== "") this.units.push(text);
  }

  /** {expression} in markup. Empty ones, comments and {" "} become a space. */
  private expression(end: number): void {
    // Svelte blocks: {#each items as item}, {#each jobs as { role }}, {:else}, {/if}.
    const block = /\{(?:[#:]|\/(?![/*]))(?:[^{}]|\{[^{}]*\})*\}/y;
    block.lastIndex = this.pos;
    const svelte = block.exec(this.src);
    if (svelte) {
      this.emit(`\n${svelte[0]}\n`);
      this.pos += svelte[0].length;
      return;
    }
    const mark = this.mark();
    this.emit("{");
    this.pos++;
    this.nested(end);
    if (this.src.charAt(this.pos) === "}") this.pos++;
    if (/^\s*(?:(["'`])\s*\1)?\s*$/.test(this.since(mark).slice(1))) {
      this.restore(mark);
      this.emit(" ");
      return;
    }
    this.emit("}");
  }

  /** The body of a <script> element is code, up to </script>. */
  private scriptBody(): void {
    const closing = /<\/script\s*>/gi;
    closing.lastIndex = this.pos;
    const match = closing.exec(this.src);
    const stop = match ? match.index : this.src.length;
    this.emit("\n");
    this.code(stop, false);
    this.emit("\n");
    this.pos = Math.max(this.pos, match ? stop + match[0].length : stop);
  }

  /** Skip the body of a <style> or <svg> element, nested ones included. */
  private skipElementBody(name: string): void {
    const tags = new RegExp(`<(/?)${name}\\b(?:[^<>"']|"[^"]*"|'[^']*')*>`, "gi");
    let depth = 1;
    for (const match of this.src.slice(this.pos).matchAll(tags)) {
      if (match[1] === "/") depth--;
      else if (!match[0].endsWith("/>")) depth++;
      if (depth === 0) {
        this.pos += (match.index ?? 0) + match[0].length;
        this.emit("\n");
        return;
      }
    }
    this.pos = this.src.length;
  }

  /** Read what a sticky pattern matches at the current position (maybe nothing). */
  private read(pattern: RegExp): string {
    pattern.lastIndex = this.pos;
    const match = pattern.exec(this.src);
    const text = match?.[0] ?? "";
    this.pos += text.length;
    return text;
  }
}

/**
 * The cleaned source of a code file for the AI to read, plus how much real writing it
 * holds. The structure stays (keys, JSX, which bullet belongs to which project) but the
 * noise goes: imports and re-exports, "use client" directives, comments, class names and
 * styles, icons (svg), CSS (style blocks, styled-components), and long strings that are
 * data, not words (base64, data URIs, SVG paths, hex, ASCII art). Works on .ts, .tsx,
 * .js, .jsx, .vue, .svelte and .astro files. `proseScore` counts the strings and markup
 * text: a sentence is one unit and four short labels are one, so UI kits score about 0
 * and content files score high.
 */
export function extractCodeText(source: string): { text: string; proseScore: number } {
  const scanner = new CodeScanner(normalizeNewlines(source));
  const text = compactLines(scanner.run());
  return { text, proseScore: scoreUnits(scanner.units) };
}

// ---------------------------------------------------------------------------
// Markdown and MDX
// ---------------------------------------------------------------------------

/** Any HTML or JSX tag, including fragments (<>, </>) and attributes holding {expressions}. */
const MARKUP_TAG =
  /<(?:\/?([A-Za-z][\w.:-]*)(?:\s(?:[^<>"'{}]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*)?\/?|\/?)>/g;
const LINK_DEFINITION =
  /^ {0,3}\[([^\]^][^\]]*)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/gm;
const BLOCK_ELEMENTS = new Set(
  (
    "address article aside blockquote body br button caption center dd details dialog div dl " +
    "dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend " +
    "li main menu nav ol option p pre section select summary table tbody td tfoot th thead tr ul"
  ).split(" "),
);

/** Split off frontmatter (--- YAML or +++ TOML), keeping its key/value lines. */
function splitFrontmatter(text: string): { frontmatter: string[]; body: string } {
  const lines = text.split("\n");
  const delimiter = lines[0]?.trim();
  if (delimiter !== "---" && delimiter !== "+++") return { frontmatter: [], body: text };
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === delimiter);
  if (end === -1) return { frontmatter: [], body: text };
  return {
    frontmatter: lines.slice(1, end).filter((line) => line.trim() !== ""),
    body: lines.slice(end + 1).join("\n"),
  };
}

/** Split Markdown into prose and fenced code blocks (fence lines dropped). */
function splitFences(text: string): { code: boolean; text: string }[] {
  const blocks: { code: boolean; text: string }[] = [];
  let lines: string[] = [];
  let fence: string | null = null;
  const flush = (code: boolean) => {
    if (lines.length > 0) blocks.push({ code, text: lines.join("\n") });
    lines = [];
  };

  for (const line of text.split("\n")) {
    if (fence === null) {
      const opening = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (opening) {
        flush(false);
        fence = opening;
      } else {
        lines.push(line);
      }
    } else {
      const closing = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) {
        flush(true);
        fence = null;
      } else {
        lines.push(line);
      }
    }
  }
  flush(fence !== null);
  return blocks;
}

/** Reference-style link definitions: "[docs]: https://..." by lowercase name. */
function linkDefinitions(text: string): Map<string, string> {
  const definitions = new Map<string, string>();
  for (const match of text.matchAll(LINK_DEFINITION)) {
    const name = (match[1] ?? "").toLowerCase();
    if (!definitions.has(name)) definitions.set(name, match[2] ?? "");
  }
  return definitions;
}

/** Brackets opened minus closed on a line, ignoring those inside strings. */
function bracketDepth(line: string): number {
  const code = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "");
  return (code.match(/[{[(]/g)?.length ?? 0) - (code.match(/[}\])]/g)?.length ?? 0);
}

/** `key: value` pairs of an exported object such as `export const metadata = {...}`. */
function metadataLines(block: string): string[] {
  const object = block.slice(block.indexOf("=") + 1);
  const pairs = object.matchAll(
    /["']?([\w$-]+)["']?\s*:\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`|\[[^\]]*\]|[^,\n{}[\]]+)/g,
  );
  return [...pairs].map((pair) => {
    const value = (pair[2] ?? "").trim();
    const unquoted = /^(["'`])([\s\S]*)\1$/.exec(value)?.[2] ?? value;
    return `${pair[1]}: ${unquoted}`;
  });
}

/**
 * Drop MDX import/export statements (a statement runs on while its brackets are open),
 * but keep the key/value lines of an exported metadata object, which MDX blogs often use
 * instead of frontmatter.
 */
function removeEsm(text: string): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!/^(?:import|export)\b/.test(line)) {
      kept.push(line);
      continue;
    }
    const block = [line];
    let depth = bracketDepth(line);
    while (depth > 0 && i + 1 < lines.length) {
      i++;
      block.push(lines[i] ?? "");
      depth += bracketDepth(lines[i] ?? "");
    }
    if (/^export\s+const\s+(?:meta|metadata|frontmatter)\b/.test(line)) {
      kept.push(...metadataLines(block.join("\n")));
    }
  }
  return kept.join("\n");
}

/** Remove tags from a bit of HTML, keeping the text. */
function stripTags(html: string): string {
  return collapse(html.replace(MARKUP_TAG, " "));
}

/** "text (url)", or just the text when there is no url or they are the same. */
function linkText(label: string, url: string): string {
  const text = collapse(label);
  if (text === "") return ""; // a link around an image only, such as a badge
  return url === "" || text === url ? text : `${text} (${url})`;
}

/**
 * HTML and JSX inside Markdown (GitHub READMEs are full of it): autolinks and anchors
 * become text (url), headings become # lines, images go, blocks become line breaks and
 * other tags are removed, keeping their text.
 */
function markdownHtml(text: string): string {
  return text
    .replace(/<((?:https?|mailto|ftp):[^\s<>]+)>/gi, "$1")
    .replace(/<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/g, "$1")
    .replace(
      /(<a\s(?:[^<>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)<\/a\s*>/gi,
      (_anchor, open: string, inner: string) =>
        linkText(stripTags(inner), parseAttributes(open).get("href") ?? ""),
    )
    .replace(
      /<h([1-6])\b(?:[^<>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/h\1\s*>/gi,
      (_heading, level: string, inner: string) => {
        const title = stripTags(inner);
        return title ? `\n${"#".repeat(Number(level))} ${title}\n` : "\n";
      },
    )
    .replace(/<li\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, "\n- ")
    .replace(MARKUP_TAG, (_tag, name?: string) =>
      name && BLOCK_ELEMENTS.has(name.toLowerCase()) ? "\n" : "",
    );
}

/**
 * Markdown links as "text (url)": inline, reference ([text][id]) and shortcut ([id]).
 * A label stops at the next "[" or "]", and spaces belong to one part of the pattern
 * only, so a page of unclosed brackets is read in one pass, not one pass per bracket.
 */
function replaceLinks(text: string, definitions: Map<string, string>): string {
  return text
    .replace(
      /\[([^[\]]*)\]\(\s*(?:<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*)?\)/g,
      (_link, label: string, url: string | undefined) => linkText(label, url ?? ""),
    )
    .replace(/\[([^[\]]+)\]\[([^[\]]*)\]/g, (_link, label: string, id: string) => {
      const url = definitions.get((id || label).toLowerCase());
      return url ? linkText(label, url) : label;
    })
    .replace(/\[([^[\]]+)\](?![(:])/g, (link, label: string) => {
      const url = definitions.get(label.toLowerCase());
      return url ? linkText(label, url) : link;
    });
}

/** **bold**, __bold__, *italic*, _italic_ and ~~struck~~ lose their markers. */
function stripEmphasis(text: string): string {
  return text
    .replace(/(?<![\w\\])(\*\*|__)(?=\S)([^\n]*?\S)\1(?!\w)/g, "$2")
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, "$1")
    .replace(/(?<![\w*\\])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?![\w*])/g, "$1")
    .replace(/(?<![\w\\])_([^\s_](?:[^_\n]*?[^\s_])?)_(?!\w)/g, "$1");
}

/** A line that can be a setext heading's text (not a list item, quote, table or heading). */
function isParagraphLine(line: string): boolean {
  return line.trim() !== "" && !/^\s*(?:#|[-*+]\s|\d+[.)]\s|>|\|)/.test(line);
}

function markdownLine(line: string): string {
  const text = line.replace(/^(\s*)(?:>\s?)+/, "$1"); // blockquote markers
  const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(text);
  if (heading) {
    // Closing hashes ("## Title ##") go; "C#" keeps its "#", which follows no space.
    const title = (heading[2] ?? "").replace(/(?:^|\s)#+\s*$/, "").trim();
    return title ? `${heading[1]} ${title}` : "";
  }
  const row = /^\s*\|(.*)\|\s*$/.exec(text);
  if (row) {
    return (row[1] ?? "")
      .split(/(?<!\\)\|/) // an escaped pipe ("C \| C++") stays inside its cell
      .map((cell) => cell.trim())
      .join(" | ");
  }
  // Indentation only matters for nested list items; elsewhere (text inside JSX) it goes.
  const listItem = /^\s*(?:[-*+]|\d+[.)])\s/.test(text);
  return (listItem ? text : text.trimStart())
    .replace(/^(\s*)[*+](\s+)/, "$1-$2") // one bullet style
    .replace(/\\$/, "") // a backslash line break (the spaces before it go with trimEnd)
    .trimEnd();
}

/** Headings, lists, quotes, tables and rules, line by line. */
function markdownLines(text: string): string {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const previous = out.at(-1) ?? "";
    const setext = /^ {0,3}(=+|-+)\s*$/.exec(line)?.[1];
    if (setext && isParagraphLine(previous)) {
      out[out.length - 1] = `${setext.startsWith("=") ? "#" : "##"} ${previous.trim()}`;
    } else if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}\s*$/.test(line)) {
      out.push(""); // a horizontal rule
    } else if (!(line.includes("|") && line.includes("-") && /^[\s|:-]+$/.test(line))) {
      out.push(markdownLine(line)); // (table separator rows are dropped)
    }
  }
  return out.join("\n");
}

// Inline code waits in a placeholder made of two private-use characters (U+E000, U+E001)
// around its number: they never appear in real text, so no other rule can touch it.
const PLACEHOLDER_START = String.fromCharCode(0xe000);
const PLACEHOLDER_END = String.fromCharCode(0xe001);
const CODE_PLACEHOLDER = new RegExp(`${PLACEHOLDER_START}(\\d+)${PLACEHOLDER_END}`, "g");

function codePlaceholder(index: number): string {
  return `${PLACEHOLDER_START}${index}${PLACEHOLDER_END}`;
}

/** `code` or ``code with ` inside``, never across a blank line. */
const INLINE_CODE = /(`+)([^`]|[^`](?:(?!\n[ \t]*\n)[\s\S])*?[^`])\1(?!`)/g;

/** One stretch of Markdown between code fences, as plain text. */
function proseText(block: string, definitions: Map<string, string>, mdx: boolean): string {
  let text = stripHtmlComments(block);
  if (mdx) text = removeEsm(text.replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ""));

  // Inline code is set aside so nothing below touches it, and put back without backticks.
  // A code span ends with its paragraph, so a stray backtick ("Don`t") swallows nothing.
  const code: string[] = [];
  text = text.replace(INLINE_CODE, (_span, _ticks, content: string) => {
    code.push(content.trim());
    return codePlaceholder(code.length - 1);
  });

  text = text
    .replace(LINK_DEFINITION, "")
    .replace(/!\[[^[\]]*\]\([^)]*\)/g, "") // images
    .replace(/!\[[^[\]]*\]\[[^[\]]*\]/g, "");
  text = markdownLines(stripEmphasis(replaceLinks(markdownHtml(text), definitions)));
  return text
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, "$1")
    .replace(CODE_PLACEHOLDER, (_placeholder, index: string) => code[Number(index)] ?? "");
}

/**
 * Markdown as plain text. Frontmatter keeps its key/value lines (the --- or +++ fences
 * go); headings, lists and tables stay; links become "text (url)"; images, badges, HTML
 * comments and markup go; fenced code keeps its content. With `mdx`, import/export
 * statements and JSX-only lines are dropped but the text inside JSX is kept.
 */
export function markdownToText(source: string, options: { mdx?: boolean } = {}): string {
  const { frontmatter, body } = splitFrontmatter(normalizeNewlines(source));
  const definitions = linkDefinitions(body);
  const parts = splitFences(body).map((block) =>
    block.code ? block.text : proseText(block.text, definitions, options.mdx === true),
  );
  return decodeEntities([frontmatter.join("\n"), ...parts].join("\n"))
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// HTML pages
// ---------------------------------------------------------------------------

/** What htmlToText() reads from a page. */
export interface HtmlText {
  /** The <title>, or og:title when there is none. */
  title: string;
  /** The meta description, or og:description. */
  description: string;
  /** The visible text: one line per block, headings as "# " lines, list items as "- ". */
  text: string;
  /** Absolute URLs of the page's links (http, https and mailto), in order, deduplicated. */
  links: string[];
  /** Absolute URLs of the RSS and Atom feeds the page advertises. */
  feeds: string[];
}

/**
 * Any tag. Here and in the other tag patterns, attributes are read up to the next ">"
 * but never past a "<", so an unclosed tag costs one short look, not a scan of the rest
 * of the page (thousands of them would otherwise take minutes).
 */
const HTML_TAG = /<(\/?)([A-Za-z][\w:-]*)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/g;
/** Inline tags that sit inside words ("<b>Ada</b>'s"); other inline tags become a space. */
const FORMATTING_ELEMENTS = new Set(
  "abbr b bdi bdo cite code del dfn em i ins kbd mark q s samp small strong sub sup u var wbr".split(
    " ",
  ),
);

/** Remove elements and everything inside them, e.g. <script>...</script>. */
function removeElements(html: string, names: string[]): string {
  const pattern = new RegExp(
    `<(${names.join("|")})\\b(?:[^<>"']|"[^"]*"|'[^']*')*(?<!/)>[\\s\\S]*?</\\1\\s*>`,
    "gi",
  );
  return html.replace(pattern, " ");
}

/** An absolute URL with one of the allowed protocols, or null. */
function absoluteUrl(
  href: string,
  baseUrl: string | undefined,
  protocols: string[],
): string | null {
  const value = href.trim();
  if (value === "" || value.startsWith("#")) return null;
  // A base that is not a URL ("ada.dev") still leaves absolute links readable.
  const url = parseUrl(value, baseUrl) ?? parseUrl(value);
  return url && protocols.includes(url.protocol) ? url.href : null;
}

/** new URL() without the exception: null for a relative link without a base, or junk. */
function parseUrl(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

/** The first content of each <meta name|property>, by lowercase name. */
function metaTags(html: string): Map<string, string> {
  const metas = new Map<string, string>();
  for (const match of html.matchAll(/<meta\s(?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attributes = parseAttributes(match[0]);
    const name = (attributes.get("name") ?? attributes.get("property") ?? "").toLowerCase();
    const content = collapse(attributes.get("content") ?? "");
    if (name && content && !metas.has(name)) metas.set(name, content);
  }
  return metas;
}

function anchorLinks(html: string, baseUrl: string | undefined): string[] {
  const links = new Set<string>();
  for (const match of html.matchAll(/<a\s(?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    const href = parseAttributes(match[0]).get("href");
    const url =
      href === undefined ? null : absoluteUrl(href, baseUrl, ["http:", "https:", "mailto:"]);
    if (url) links.add(url);
  }
  return [...links];
}

function feedLinks(html: string, baseUrl: string | undefined): string[] {
  const feeds = new Set<string>();
  for (const match of html.matchAll(/<link\s(?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attributes = parseAttributes(match[0]);
    const rel = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/);
    const type = (attributes.get("type") ?? "").toLowerCase();
    const href = attributes.get("href");
    if (!rel.includes("alternate") || !/^application\/(?:rss|atom)\+xml\b/.test(type) || !href) {
      continue;
    }
    const url = absoluteUrl(href, baseUrl, ["http:", "https:"]);
    if (url) feeds.add(url);
  }
  return [...feeds];
}

/** What a tag turns into in the text: a heading or list marker, a break, a cell or nothing. */
function htmlBreak(name: string, closing: boolean): string {
  const heading = /^h([1-6])$/.exec(name);
  if (heading) return closing ? "\n" : `\n${"#".repeat(Number(heading[1]))} `;
  if (name === "li") return closing ? "\n" : "\n- ";
  // Cells are split on both tags, since HTML lets a page leave out </td> and </th>.
  if (name === "td" || name === "th") return "\t";
  if (BLOCK_ELEMENTS.has(name)) return "\n";
  return FORMATTING_ELEMENTS.has(name) ? "" : " ";
}

/** Inline tags become spaces, which leaves gaps such as "my CV ." and "( link )": close them. */
function closePunctuation(line: string): string {
  return line.replace(/ ([,.;:!?)])(?=[\s,.;:!?)]|$)/g, "$1").replace(/\( /g, "(");
}

/**
 * A "- " or "# " left alone on its line, as in <li><p>Text</p></li>, moves onto the
 * text that follows it; one with no text after it goes.
 */
function attachMarkers(lines: string[]): string[] {
  const out: string[] = [];
  let marker = "";
  for (const line of lines) {
    if (/^(?:#+|-)$/.test(line)) {
      marker = marker || `${line} `;
    } else if (line !== "") {
      out.push(/^(?:#+|-) /.test(line) ? line : `${marker}${line}`);
      marker = "";
    }
  }
  return out;
}

/** The visible text of a page body, one line per block. */
function htmlBodyText(html: string): string {
  const flowing = html
    .replace(/<pre\b[^>]*>[\s\S]*?<\/pre\s*>/gi, (block) => block.replace(/\n/g, "<br>"))
    .replace(/\s+/g, " ");
  const marked = flowing
    .replace(HTML_TAG, (_tag, slash: string, name: string) =>
      htmlBreak(name.toLowerCase(), slash === "/"),
    )
    .replace(/<![^>]*>|<\?[^>]*>/g, "");
  const lines = decodeEntities(marked)
    .split("\n")
    .map((line) =>
      line.includes("\t")
        ? line.split("\t").map(collapse).filter(Boolean).join(" | ")
        : closePunctuation(collapse(line)),
    );
  return attachMarkers(lines).join("\n");
}

/**
 * The text of an HTML page. Scripts, styles, noscript, svg, templates and the <head> are
 * dropped (the <title> and meta description are read first); block tags become line
 * breaks, headings "# " lines and list items "- " lines; entities are decoded and
 * whitespace collapsed. Also returns the page's links and advertised RSS/Atom feeds as
 * absolute URLs: relative ones are resolved against `baseUrl`, or skipped without it.
 */
export function htmlToText(html: string, baseUrl?: string): HtmlText {
  const page = removeElements(normalizeNewlines(html).replace(/<!--[\s\S]*?-->/g, " "), [
    "script",
    "style",
    "noscript",
    "template",
  ]);
  const metas = metaTags(page);
  // Icons have <title>s of their own ("GitHub"), so the page title is read without them.
  const withoutIcons = removeElements(page, ["svg"]);
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(withoutIcons)?.[1] ?? "";
  const body = removeElements(withoutIcons, ["head", "title", "iframe", "canvas", "object"]);
  return {
    title: collapse(decodeEntities(stripTags(title))) || metas.get("og:title") || "",
    description: metas.get("description") || metas.get("og:description") || "",
    text: htmlBodyText(body),
    links: anchorLinks(page, baseUrl),
    feeds: feedLinks(page, baseUrl),
  };
}

// ---------------------------------------------------------------------------
// Data files
// ---------------------------------------------------------------------------

const DATA_TEXT_LIMIT = 50_000;
const TRUNCATED = "\n[… truncated]";

/** Cut text to `limit` characters, at a line break when one is close. */
function capText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = limit - TRUNCATED.length;
  const lineEnd = text.lastIndexOf("\n", room);
  let cut = lineEnd > room * 0.8 ? lineEnd : room;
  if (isHighSurrogate(text.charCodeAt(cut - 1))) cut--; // never split an emoji in two
  return `${text.slice(0, cut).trimEnd()}${TRUNCATED}`;
}

/** The first half of a character outside the Basic Multilingual Plane, such as an emoji. */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A JSON scalar as text; multi-line strings are indented under their key. */
function scalarText(value: unknown, indent: string): string {
  if (typeof value === "string") return value.replace(/\n/g, `\n${indent}  `);
  return String(value);
}

/** One `label value` entry: scalars on the same line, objects and arrays indented below. */
function jsonEntry(label: string, value: unknown, indent: string): string[] {
  if (Array.isArray(value) && value.length === 0) return [`${indent}${label} []`];
  if (isRecord(value) && Object.keys(value).length === 0) return [`${indent}${label} {}`];
  if (Array.isArray(value) || isRecord(value)) {
    return [`${indent}${label}`, ...jsonLines(value, `${indent}  `)];
  }
  return [`${indent}${label} ${scalarText(value, indent)}`.trimEnd()];
}

/** JSON as YAML-like lines ("key: value", "- item"): every key and value, none of the quotes. */
function jsonLines(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (!isRecord(item) && !Array.isArray(item)) return jsonEntry("-", item, indent);
      const lines = jsonLines(item, `${indent}  `);
      // "- " takes the place of the first line's indent, as in YAML.
      const empty = `${indent}  ${Array.isArray(item) ? "[]" : "{}"}`;
      const [first = "", ...rest] = lines.length > 0 ? lines : [empty];
      return [`${indent}- ${first.slice(indent.length + 2)}`, ...rest];
    });
  }
  if (isRecord(value)) {
    return Object.entries(value).flatMap(([key, item]) => jsonEntry(`${key}:`, item, indent));
  }
  return [`${indent}${scalarText(value, indent)}`];
}

/**
 * The text of a data file, capped at 50,000 characters. JSON is rewritten as indented
 * "key: value" lines, keeping every key and value but none of the quote and brace noise
 * (invalid JSON passes through). CSV, TSV, YAML and TOML pass through trimmed. `ext` is
 * the file extension, with or without the dot.
 */
export function dataFileText(source: string, ext: string): string {
  const text = normalizeNewlines(source).trim();
  if (ext.replace(/^\./, "").toLowerCase() !== "json") return capText(text, DATA_TEXT_LIMIT);
  try {
    const value: unknown = JSON.parse(text);
    return capText(jsonLines(value, "").join("\n"), DATA_TEXT_LIMIT);
  } catch {
    return capText(text, DATA_TEXT_LIMIT);
  }
}
