// Reads the documents a portfolio ships or links to, such as a resume, as plain text.
// PDFs go through unpdf (Mozilla's PDF.js). Word, PowerPoint and Excel files and their
// OpenDocument cousins are ZIP archives of XML, read here from scratch: a small ZIP reader,
// an XML tag scanner and a few rules per format. RTF is text with control words, read by a
// small parser of its own.
import { posix } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import type { DocumentType } from "./types";

/** The Office and OpenDocument types: ZIP archives of XML. */
type OfficeType = Exclude<DocumentType, "pdf" | "rtf">;

/** A ZIP archive's files that were unpacked, by name. */
type Parts = Map<string, Uint8Array>;

const UTF8 = new TextDecoder();

// --- Which type of document is it? ---

const DOCUMENT_TYPES: readonly DocumentType[] = [
  "pdf",
  "docx",
  "pptx",
  "xlsx",
  "odt",
  "odp",
  "ods",
  "rtf",
];

const MIME_TYPES = new Map<string, DocumentType>([
  ["application/pdf", "pdf"],
  ["application/x-pdf", "pdf"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.oasis.opendocument.text", "odt"],
  ["application/vnd.oasis.opendocument.presentation", "odp"],
  ["application/vnd.oasis.opendocument.spreadsheet", "ods"],
  ["application/rtf", "rtf"],
  ["text/rtf", "rtf"],
]);

/**
 * The document type a file name or URL points at, from its extension (a URL's query and
 * fragment are ignored) or from a Content-Type header. A document content type wins over
 * the name; a generic one (application/octet-stream) leaves it to the name. Null when
 * neither says, e.g. for a Google Drive download link served as octet-stream.
 */
export function documentTypeFromName(nameOrUrl: string, contentType?: string): DocumentType | null {
  const mime = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_TYPES.get(mime) ?? typeFromExtension(nameOrUrl);
}

function typeFromExtension(nameOrUrl: string): DocumentType | null {
  // Without trailing slashes. The look-behind starts a match only at the first slash of a
  // run, so a URL with thousands of slashes is not searched again from each one.
  const path = (nameOrUrl.split(/[?#]/)[0] ?? "").replace(/(?<!\/)\/+$/, "");
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return DOCUMENT_TYPES.find((type) => type === extension) ?? null;
}

/**
 * The document type of some bytes, from their content: "{\rtf" at the start for RTF, for
 * a ZIP archive what is inside it (word/, ppt/ or xl/ folders for Office files, the
 * "mimetype" entry for OpenDocument), and "%PDF-" near the start for a PDF. Null for
 * anything else, such as an HTML page served where a document was expected.
 */
export function sniffDocument(bytes: Uint8Array): DocumentType | null {
  const head = latin1(bytes.subarray(0, 1024));
  const start = head.replace(/^(\xEF\xBB\xBF)?\s*/, ""); // without a UTF-8 BOM and blanks
  // A header at the very start is certain, so it wins over a "%PDF-" further on (an RTF
  // about PDFs, a ZIP archive whose first part mentions one).
  if (start.startsWith("{\\rtf")) return "rtf";
  if (head.startsWith("PK")) return sniffZip(bytes);
  // PDF readers accept the header anywhere in the first 1024 bytes; markup never counts.
  if (head.includes("%PDF-") && !start.startsWith("<")) return "pdf";
  return null;
}

function sniffZip(bytes: Uint8Array): DocumentType | null {
  try {
    const names = zipEntries(bytes).map((entry) => entry.name);
    if (names.includes("mimetype")) {
      const mimetype = unzip(bytes, (name) => name === "mimetype").get("mimetype");
      const type = MIME_TYPES.get(UTF8.decode(mimetype).trim());
      if (type) return type;
    }
    if (names.some((name) => name.startsWith("word/"))) return "docx";
    if (names.some((name) => name.startsWith("ppt/"))) return "pptx";
    if (names.some((name) => name.startsWith("xl/"))) return "xlsx";
    return null;
  } catch {
    return null; // not a ZIP archive this reader can open
  }
}

// --- ZIP ---

/** readZip stops when the entries it unpacks add up to more than this (a zip bomb guard). */
export const MAX_UNZIPPED_BYTES = 50 * 1024 * 1024;

// Signatures of the three ZIP records this reader uses ("PK" and two numbers).
const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
// Points at a ZIP64 end record, which some writers add even when nothing needs 64 bits.
const ZIP64_LOCATOR = 0x07064b50;
// A 32-bit size or offset with this value really lives in a ZIP64 record.
const ZIP64_MARKER = 0xffffffff;
const ZIP64_ERROR = "ZIP64 archives (over 4 GB or 65,535 files) are not supported";

/** One file in a ZIP archive, as its central directory entry describes it. */
interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** Where its local header starts. */
  offset: number;
}

/**
 * Unpack a ZIP archive (the container of .docx, .pptx, .xlsx and OpenDocument files) into
 * a map of file name -> bytes; folders are left out. Reads stored and deflated entries and
 * checks each one's size and CRC. Throws a clear Error for a file that is not a ZIP
 * archive, is corrupt, encrypted or ZIP64, uses another compression method, or would
 * unpack to more than MAX_UNZIPPED_BYTES.
 */
export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  return unzip(bytes, () => true);
}

/** Unpack only the entries `wanted` accepts, so reading a deck skips its pictures. */
function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Parts {
  const files: Parts = new Map();
  let budget = MAX_UNZIPPED_BYTES;
  for (const entry of zipEntries(bytes)) {
    if (entry.name.endsWith("/") || files.has(entry.name) || !wanted(entry.name)) continue;
    // The size comes from the central directory, and inflating stops at that size, so
    // an archive cannot unpack to more than the budget whatever its headers claim.
    if (entry.size > budget) {
      throw new Error(
        `ZIP archive unpacks to more than ${MAX_UNZIPPED_BYTES / 1024 / 1024} MB, so it was not read`,
      );
    }
    files.set(entry.name, entryData(bytes, entry));
    budget -= entry.size;
  }
  return files;
}

/** The central directory: the list of entries at the end of the archive. */
function zipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = dataView(bytes);
  const { count, offset } = endOfDirectory(view);
  let at = offset;
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== DIRECTORY_ENTRY) {
      throw new Error("Corrupt ZIP archive: its central directory is damaged");
    }
    const nameLength = view.getUint16(at + 28, true);
    const entry: ZipEntry = {
      // Names use "/", but some Windows tools write "\" (word\document.xml): accept both.
      name: UTF8.decode(bytes.subarray(at + 46, at + 46 + nameLength)).replaceAll("\\", "/"),
      flags: view.getUint16(at + 8, true),
      method: view.getUint16(at + 10, true),
      crc: view.getUint32(at + 16, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    };
    if ([entry.size, entry.compressedSize, entry.offset].includes(ZIP64_MARKER)) {
      throw new Error(ZIP64_ERROR);
    }
    entries.push(entry);
    // Skip the fixed part, the name, the extra field and the comment.
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/**
 * The End Of Central Directory record: how many entries there are and where their list
 * starts. It is the last record, but an archive comment of up to 65,535 bytes may follow
 * it, so search backwards from the end.
 */
function endOfDirectory(view: DataView): { count: number; offset: number } {
  const last = view.byteLength - 22; // the record without a comment is 22 bytes
  for (let at = last; at >= Math.max(0, last - 0xffff); at--) {
    if (view.getUint32(at, true) !== END_OF_DIRECTORY) continue;
    if (at + 22 + view.getUint16(at + 20, true) > view.byteLength) continue; // comment too long
    const count = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 12, true);
    const offset = view.getUint32(at + 16, true);
    if (count === 0xffff || size === ZIP64_MARKER || offset === ZIP64_MARKER) {
      throw new Error(ZIP64_ERROR);
    }
    // The central directory ends where this record starts (or its ZIP64 companion); a
    // signature that turns up inside the comment does not pass this check.
    if (offset + size === directoryEnd(view, at)) return { count, offset };
  }
  throw new Error("Not a ZIP archive: no end of central directory record");
}

/**
 * Where the central directory ends, for an end record at `at`: right there, or where the
 * ZIP64 end record starts when a ZIP64 locator (20 bytes, with that record's offset at
 * byte 8) sits just before. Its 32-bit values were checked, so the record is not needed.
 */
function directoryEnd(view: DataView, at: number): number {
  if (at < 20 || view.getUint32(at - 20, true) !== ZIP64_LOCATOR) return at;
  return Number(view.getBigUint64(at - 12, true));
}

/** The unpacked bytes of one entry. */
function entryData(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const { name } = entry;
  if (entry.flags & 1) throw new Error(`ZIP entry "${name}" is encrypted, which is not supported`);

  // The local header repeats the name and may have a different extra field: skip both.
  const view = dataView(bytes);
  const at = entry.offset;
  if (at + 30 > bytes.length || view.getUint32(at, true) !== LOCAL_HEADER) {
    throw new Error(`ZIP entry "${name}" is corrupt: its local header is missing`);
  }
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw new Error(`ZIP entry "${name}" is corrupt: it is cut short`);
  const data = unpack(bytes.subarray(start, end), entry);
  if (data.length !== entry.size || crc32(data) !== entry.crc) {
    throw new Error(`ZIP entry "${name}" is corrupt: its size or checksum is wrong`);
  }
  return data;
}

/** Method 0 is stored as is, method 8 is deflated; others are not used by documents. */
function unpack(packed: Uint8Array, entry: ZipEntry): Uint8Array {
  if (entry.method === 0) return new Uint8Array(packed); // a copy of the stored bytes
  if (entry.method !== 8) {
    throw new Error(
      `ZIP entry "${entry.name}" uses compression method ${entry.method}, which is not supported`,
    );
  }
  try {
    // Never produce more than the entry says it holds: a lying header is caught here.
    const data = inflateRawSync(packed, { maxOutputLength: Math.max(entry.size, 1) });
    return new Uint8Array(data);
  } catch (error) {
    throw new Error(`ZIP entry "${entry.name}" is corrupt: ${messageOf(error)}`, { cause: error });
  }
}

function dataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// --- PDF ---

/**
 * The text of a PDF, read with unpdf, page after page with a blank line between pages.
 * Links whose address a page does not show (a "GitHub" label linking to a profile) are
 * listed on a "Links:" line under that page: in a resume they are often the most useful
 * part. Throws an Error with a clear message when the PDF cannot be read.
 */
export async function pdfToText(bytes: Uint8Array): Promise<string> {
  try {
    const { extractLinks, extractText, getDocumentProxy } = await import("unpdf");
    // PDF.js takes over (detaches) the buffer it is given, so it gets a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
    try {
      const { text } = await extractText(pdf, { mergePages: false });
      const { links } = await extractLinks(pdf);
      return text
        .map((page, i) => withLinks(tidyPdfPage(page), links[i] ?? []))
        .filter((page) => page !== "")
        .join("\n\n");
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    throw new Error(`Could not read the PDF: ${messageOf(error)}`, { cause: error });
  }
}

/** PDF text is positioned piece by piece: collapse the spacing between the pieces. */
function tidyPdfPage(page: string): string {
  return tidy(page.replace(/[^\S\n]+/g, " "));
}

function withLinks(text: string, urls: string[]): string {
  const hidden = [...new Set(urls)].filter((url) => !shows(text, url));
  if (hidden.length === 0) return text;
  return [text, `Links: ${hidden.join(" ")}`].filter((part) => part !== "").join("\n");
}

/** Whether `text` already shows a link's address, give or take "https://www." or "mailto:". */
function shows(text: string, url: string): boolean {
  const address = url.replace(/^(https?:\/\/(www\.)?|mailto:)/i, "").replace(/\/$/, "");
  return text.toLowerCase().includes(address.toLowerCase());
}

// --- XML ---

/** A piece of XML: a start tag (or an empty element), an end tag, or text. */
type XmlToken =
  | { type: "open"; name: string; attrs: string; empty: boolean }
  | { type: "close"; name: string }
  | { type: "text"; text: string };

/** An element found in a token list: its attributes and everything inside it. */
interface XmlElement {
  name: string;
  attrs: string;
  children: XmlToken[];
}

// One piece of XML per match: a comment, a processing instruction or a DOCTYPE (dropped),
// a CDATA section (text as it is), a start or end tag (quoted attribute values may hold
// ">"), or a run of text. An unclosed comment or CDATA section runs to the end, and a tag
// never reaches past the next "<", so even broken XML is read in a single pass instead of
// being searched to the end again from every "<".
const XML_TOKEN =
  /<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!DOCTYPE[^>]*>?|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<(\/?)([\w:.-]+)(\s(?:[^<>"']|"[^<"]*"|'[^<']*')*?)?(\/?)>|([^<]+)/g;
// name="value" or name='value'. The look-behind starts a name only at its first character,
// so a long run of name characters with no "=" is tried once, not once per character.
const XML_ATTRIBUTE = /(?<![\w:.-])([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const XML_ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

/** Split XML into tags and text, in order. Declarations and comments are dropped. */
function xmlTokens(xml: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  for (const [, cdata, slash, name, attrs = "", empty, text] of xml.matchAll(XML_TOKEN)) {
    if (cdata !== undefined) tokens.push({ type: "text", text: cdata });
    else if (text !== undefined) tokens.push({ type: "text", text: decodeXml(text) });
    else if (name !== undefined && slash) tokens.push({ type: "close", name });
    else if (name !== undefined) tokens.push({ type: "open", name, attrs, empty: empty === "/" });
    // Anything else was a comment, a processing instruction or a DOCTYPE.
  }
  return tokens;
}

/** Decode the five XML entities and numeric character references. */
function decodeXml(text: string): string {
  const entity = /&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|(\w+));/g;
  return text.replace(entity, (whole: string, hex?: string, decimal?: string, name?: string) => {
    if (name !== undefined) return XML_ENTITIES.get(name) ?? whole;
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The value of attribute `name` in a tag's attribute text, decoded. */
function attr(attrs: string, name: string): string | undefined {
  for (const [, key, double, single] of attrs.matchAll(XML_ATTRIBUTE)) {
    if (key === name) return decodeXml(double ?? single ?? "");
  }
  return undefined;
}

/** The outermost elements with one of these names, at any depth, in document order. */
function elements(tokens: readonly XmlToken[], ...names: string[]): XmlElement[] {
  const found: XmlElement[] = [];
  let current: XmlElement | undefined;
  let depth = 0; // how many elements of these names are open, inside `current`
  for (const token of tokens) {
    const named = token.type !== "text" && names.includes(token.name);
    if (!current) {
      if (token.type !== "open" || !named) continue;
      const element: XmlElement = { name: token.name, attrs: token.attrs, children: [] };
      found.push(element);
      if (!token.empty) {
        current = element;
        depth = 1;
      }
      continue;
    }
    if (named && token.type === "open" && !token.empty) depth++;
    if (named && token.type === "close" && --depth === 0) {
      current = undefined;
      continue;
    }
    current.children.push(token);
  }
  return found;
}

/** All the text in some tokens, joined. */
function textOf(tokens: readonly XmlToken[]): string {
  return tokens.map((token) => (token.type === "text" ? token.text : "")).join("");
}

/** Decode an XML file's bytes: UTF-8 unless a byte order mark says UTF-16. */
function xmlString(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return UTF8.decode(bytes);
}

/** How to read the running text of one XML vocabulary. */
interface TextRules {
  /** Text counts only inside these elements (w:t in Word, a:t in PowerPoint...). */
  textIn: readonly string[];
  /** Elements that end a line: paragraphs and headings. */
  lineEnds?: readonly string[];
  /** Empty elements that stand for a line break, a tab, or spaces (with a text:c count). */
  breaks?: readonly string[];
  tabs?: readonly string[];
  spaces?: readonly string[];
  /** Elements whose content is ignored: settings, comments, repeated copies. */
  skip?: readonly string[];
  /** Collapse white space in text, as OpenDocument does (it writes real runs as text:s). */
  collapseSpaces?: boolean;
  /** The URL an element links to, if it is a link to the web or an email address. */
  linkOf?: (name: string, attrs: string) => string | undefined;
}

/**
 * The text of some tokens, read with a format's rules: text inside the text elements,
 * a newline after each paragraph, tabs and breaks where the format marks them, and a
 * link's address in brackets after its text, the first time, when the text does not show
 * it (once is enough, and a long address linked thousands of times cannot swell the text).
 */
function runningText(tokens: readonly XmlToken[], rules: TextRules): string {
  const { lineEnds = [], breaks = [], tabs = [], spaces = [], skip = [] } = rules;
  let out = "";
  let inText = 0;
  let skipping = 0;
  // The link being read: the element that ends it, its address, and its text so far.
  let link: { name: string; url: string; text: string } | undefined;
  const given = new Set<string>(); // addresses that are already in the text
  const write = (text: string) => {
    out += text;
    if (link) link.text += text;
  };

  for (const token of tokens) {
    if (token.type === "text") {
      if (inText > 0 && skipping === 0) {
        write(rules.collapseSpaces ? token.text.replace(/\s+/g, " ") : token.text);
      }
      continue;
    }
    if (skip.includes(token.name)) {
      if (token.type === "open" && !token.empty) skipping++;
      if (token.type === "close") skipping = Math.max(0, skipping - 1);
      continue;
    }
    if (skipping > 0) continue;

    if (token.type === "close") {
      if (rules.textIn.includes(token.name)) inText = Math.max(0, inText - 1);
      if (lineEnds.includes(token.name)) write("\n");
      if (link?.name === token.name) {
        if (!given.has(link.url) && !shows(link.text, link.url)) out += ` (${link.url})`;
        given.add(link.url);
        link = undefined;
      }
      continue;
    }

    // A start tag or an empty element.
    if (breaks.includes(token.name)) write("\n");
    if (tabs.includes(token.name)) write("\t");
    if (spaces.includes(token.name)) write(" ".repeat(spaceCount(token.attrs)));
    if (token.empty) {
      if (lineEnds.includes(token.name)) write("\n"); // an empty paragraph
      continue;
    }
    if (rules.textIn.includes(token.name)) inText++;
    const url = rules.linkOf?.(token.name, token.attrs);
    if (url) link = { name: token.name, url, text: "" };
  }
  return out;
}

/** How many spaces an OpenDocument <text:s text:c="3"/> stands for (at most 100). */
function spaceCount(attrs: string): number {
  const count = Number(attr(attrs, "text:c") ?? 1);
  return Number.isInteger(count) ? Math.min(Math.max(count, 1), 100) : 1;
}

/** The URL if it leads to a web page or an email address, not to a place in the file. */
function webLink(url: string | undefined): string | undefined {
  return url && /^(https?:|mailto:)/i.test(url) ? url : undefined;
}

/** The web address of a field instruction such as HYPERLINK "https://..." \o "tip". */
function hyperlinkField(instruction: string): string | undefined {
  return webLink(/^\s*HYPERLINK\s+"([^"]+)"/.exec(instruction)?.[1]);
}

/** Text for an XML attribute value, with the characters that would end or break it escaped. */
function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

// --- Office and OpenDocument ---

const OFFICE_NAMES: Record<OfficeType, string> = {
  docx: "Word document",
  pptx: "PowerPoint file",
  xlsx: "Excel workbook",
  odt: "OpenDocument text",
  odp: "OpenDocument presentation",
  ods: "OpenDocument spreadsheet",
};

/**
 * The text of an Office (docx, pptx, xlsx) or OpenDocument (odt, odp, ods) file.
 * Documents give one line per paragraph, with a link's address in brackets after its text;
 * slides come in order under "--- slide N ---" lines; spreadsheets give one tab-separated
 * line per row under "--- sheet <name> ---" lines. Throws an Error with a clear message
 * when the file is not a readable document of that type.
 */
export function officeToText(bytes: Uint8Array, type: OfficeType): string {
  try {
    // Only the XML parts hold text: pictures and fonts stay packed.
    const parts = unzip(bytes, (name) => /\.(xml|rels)$/i.test(name));
    switch (type) {
      case "docx":
        return docxText(parts);
      case "pptx":
        return pptxText(parts);
      case "xlsx":
        return xlsxText(parts);
      case "odt":
        return odtText(parts);
      case "odp":
        return odpText(parts);
      case "ods":
        return odsText(parts);
    }
  } catch (error) {
    throw new Error(`Could not read the ${OFFICE_NAMES[type]}: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

/** The tokens of a part of the file, which must be there. */
function partTokens(parts: Parts, path: string): XmlToken[] {
  const bytes = parts.get(path);
  if (!bytes) throw new Error(`${path} is missing`);
  return xmlTokens(xmlString(bytes));
}

/**
 * A part's relationships (its _rels file): id -> target, such as "rId4" ->
 * "https://github.com/ada" for a link or "worksheets/sheet1.xml" for a sheet.
 */
function relationships(parts: Parts, path: string): Map<string, string> {
  const relsPath = posix.join(posix.dirname(path), "_rels", `${posix.basename(path)}.rels`);
  const targets = new Map<string, string>();
  if (!parts.has(relsPath)) return targets;
  for (const rel of elements(partTokens(parts, relsPath), "Relationship")) {
    const id = attr(rel.attrs, "Id");
    const target = attr(rel.attrs, "Target");
    if (id && target) targets.set(id, target);
  }
  return targets;
}

/** The part a relationship target points at, from the part that names it. */
function resolvePart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  return posix.normalize(posix.join(posix.dirname(from), target));
}

/** Part names matching `pattern`, by the number it captures (slide2 before slide10). */
function numberedParts(parts: Parts, pattern: RegExp): string[] {
  return [...parts.keys()]
    .flatMap((name) => {
      const match = pattern.exec(name);
      return match ? [{ name, number: Number(match[1] || 0) }] : [];
    })
    .sort((a, b) => a.number - b.number || (a.name < b.name ? -1 : 1))
    .map((part) => part.name);
}

/** Blocks of text with a blank line between them, without empty or repeated blocks. */
function joinBlocks(blocks: string[]): string {
  return [...new Set(blocks.filter((block) => block !== ""))].join("\n\n");
}

/** Slide texts under "--- slide N ---" lines; slides without text are left out. */
function slideBlocks(slides: string[]): string {
  return slides
    .flatMap((text, i) => (text ? [`--- slide ${i + 1} ---\n${text}`] : []))
    .join("\n\n");
}

// Word: paragraphs (w:p) of runs holding text (w:t), tabs and breaks.
const WORD: TextRules = {
  textIn: ["w:t"],
  lineEnds: ["w:p"],
  breaks: ["w:br", "w:cr"],
  tabs: ["w:tab", "w:ptab"],
  // Paragraph settings list tab stops (w:tab) that are not text, mc:Fallback repeats a
  // text box for old versions of Word, and tracked changes keep moved text where it was
  // (w:moveFrom) as well as where it went (w:moveTo).
  skip: ["w:pPr", "mc:Fallback", "w:moveFrom"],
};

/** A Word document: page headers, the body, page footers, then footnotes and endnotes. */
function docxText(parts: Parts): string {
  const read = (path: string) => wordPartText(parts, path);
  const body = read("word/document.xml");
  const notes = ["word/footnotes.xml", "word/endnotes.xml"].filter((path) => parts.has(path));
  return joinBlocks([
    ...numberedParts(parts, /^word\/header(\d*)\.xml$/).map(read),
    body,
    ...numberedParts(parts, /^word\/footer(\d*)\.xml$/).map(read),
    ...notes.map(read),
  ]);
}

function wordPartText(parts: Parts, path: string): string {
  const links = relationships(parts, path);
  const linkOf = (name: string, attrs: string) => {
    if (name === "w:hyperlink") return webLink(links.get(attr(attrs, "r:id") ?? ""));
    if (name === "w:fldSimple") return hyperlinkField(attr(attrs, "w:instr") ?? "");
    return undefined;
  };
  const tokens = fieldsAsSimpleFields(partTokens(parts, path));
  return tidy(runningText(tokens, { ...WORD, linkOf }));
}

/** A Word field being read: its instruction so far, and whether its text was wrapped. */
interface WordField {
  instruction: string;
  wrapped: boolean;
}

/**
 * Word also writes a field (a link: HYPERLINK "https://...") in pieces: a w:fldChar
 * "begin", the instruction in w:instrText runs, a "separate", the text shown, an "end".
 * Wrap the text shown in a w:fldSimple element, the one-piece form of a field, so the link
 * rule reads both forms the same way.
 */
function fieldsAsSimpleFields(tokens: readonly XmlToken[]): XmlToken[] {
  const out: XmlToken[] = [];
  const fields: WordField[] = []; // the fields open here, innermost last
  let inInstruction = false;
  for (const token of tokens) {
    out.push(token);
    const field = fields.at(-1);
    if (token.type === "text") {
      if (inInstruction && field) field.instruction += token.text;
      continue;
    }
    if (token.name === "w:instrText") inInstruction = token.type === "open" && !token.empty;
    if (token.name !== "w:fldChar" || token.type !== "open") continue;
    const kind = attr(token.attrs, "w:fldCharType");
    if (kind === "begin") fields.push({ instruction: "", wrapped: false });
    if (kind === "separate" && field && !field.wrapped) {
      field.wrapped = true;
      const attrs = ` w:instr="${escapeXml(field.instruction)}"`;
      out.push({ type: "open", name: "w:fldSimple", attrs, empty: false });
    }
    if (kind === "end" && fields.pop()?.wrapped) out.push({ type: "close", name: "w:fldSimple" });
  }
  return out;
}

// PowerPoint: paragraphs (a:p) of runs holding text (a:t).
const SLIDE: TextRules = {
  textIn: ["a:t"],
  lineEnds: ["a:p"],
  breaks: ["a:br"],
  skip: ["mc:Fallback"],
};

/** A PowerPoint deck: each slide's text in presentation order. */
function pptxText(parts: Parts): string {
  const slides = slideOrder(parts);
  if (slides.length === 0 && !parts.has("ppt/presentation.xml")) {
    throw new Error("ppt/presentation.xml is missing");
  }
  return slideBlocks(slides.map((path) => slideText(parts, path)));
}

/**
 * A slide's text, then a "Links:" line with the web links its text does not show, as for
 * a PDF page: text, shapes and pictures (a GitHub logo) link with a:hlinkClick, whose
 * address is in the slide's relationships.
 */
function slideText(parts: Parts, path: string): string {
  const tokens = partTokens(parts, path);
  const targets = relationships(parts, path);
  const urls = elements(tokens, "a:hlinkClick").flatMap(
    (link) => webLink(targets.get(attr(link.attrs, "r:id") ?? "")) ?? [],
  );
  return withLinks(tidy(runningText(tokens, SLIDE)), urls);
}

/** Slide parts in presentation order (ppt/presentation.xml), or by number if it says none. */
function slideOrder(parts: Parts): string[] {
  const byNumber = numberedParts(parts, /^ppt\/slides\/slide(\d+)\.xml$/);
  const presentation = "ppt/presentation.xml";
  if (!parts.has(presentation)) return byNumber;
  const targets = relationships(parts, presentation);
  const ordered = elements(partTokens(parts, presentation), "p:sldId")
    .map((slide) => targets.get(attr(slide.attrs, "r:id") ?? ""))
    .map((target) => (target ? resolvePart(presentation, target) : ""))
    .filter((path) => parts.has(path));
  return ordered.length > 0 ? ordered : byNumber;
}

// Excel: shared strings and inline strings are rich text (t), minus phonetic guides (rPh).
const CELL_TEXT: TextRules = { textIn: ["t"], skip: ["rPh"] };

// Excel stores dates as day counts and shows them as dates when the cell's style says so:
// built-in formats 14-17 and 22, or a custom format with a d or y in it.
const DATE_FORMAT_IDS = new Set(["14", "15", "16", "17", "22"]);

/** What every sheet of a workbook needs to read its cells. */
interface Workbook {
  shared: string[];
  /** Style indexes (a cell's s="N") that show numbers as dates. */
  dateStyles: Set<number>;
  /** Day 0 is 1904-01-01 instead of 1899-12-30 (old Mac workbooks). */
  date1904: boolean;
}

/** An Excel workbook: each sheet's rows as tab-separated lines. */
function xlsxText(parts: Parts): string {
  const workbook = spreadsheetTokens(parts, "xl/workbook.xml");
  const optional = (path: string) => (parts.has(path) ? spreadsheetTokens(parts, path) : []);
  const book: Workbook = {
    shared: elements(optional("xl/sharedStrings.xml"), "si").map((item) =>
      excelString(runningText(item.children, CELL_TEXT)),
    ),
    dateStyles: dateStyles(optional("xl/styles.xml")),
    date1904: elements(workbook, "workbookPr").some((settings) =>
      ["1", "true"].includes(attr(settings.attrs, "date1904") ?? ""),
    ),
  };
  return sheetList(parts, workbook)
    .map(({ name, path }) => {
      const rows = elements(spreadsheetTokens(parts, path), "row").map((row) =>
        xlsxRowText(row, book),
      );
      return sheetBlock(name, rows);
    })
    .filter((block) => block !== "")
    .join("\n\n");
}

/** Spreadsheet XML is sometimes written with a prefix (<x:row>): drop it from tag names. */
function spreadsheetTokens(parts: Parts, path: string): XmlToken[] {
  return partTokens(parts, path).map((token) =>
    token.type === "text"
      ? token
      : { ...token, name: token.name.slice(token.name.indexOf(":") + 1) },
  );
}

/** Each sheet's name and part in workbook order, or by part number if the workbook says none. */
function sheetList(parts: Parts, workbook: XmlToken[]): { name: string; path: string }[] {
  const from = "xl/workbook.xml";
  const targets = relationships(parts, from);
  const listed = elements(workbook, "sheet").flatMap((sheet) => {
    const target = targets.get(attr(sheet.attrs, "r:id") ?? "");
    const path = target ? resolvePart(from, target) : "";
    return parts.has(path) ? [{ name: attr(sheet.attrs, "name") ?? path, path }] : [];
  });
  if (listed.length > 0) return listed;
  return numberedParts(parts, /^xl\/worksheets\/sheet(\d+)\.xml$/).map((path, i) => ({
    name: String(i + 1),
    path,
  }));
}

/** A row's cells, placed in their columns (empty cells are not written in the file). */
function xlsxRowText(row: XmlElement, book: Workbook): string {
  const cells: (string | undefined)[] = [];
  for (const cell of elements(row.children, "c")) {
    const column = columnIndex(attr(cell.attrs, "r")) ?? cells.length;
    cells[column] = oneLine(cellValue(cell, book));
  }
  return Array.from(cells, (value) => value ?? "").join("\t");
}

function cellValue(cell: XmlElement, book: Workbook): string {
  const value = textOf(elements(cell.children, "v")[0]?.children ?? []);
  switch (attr(cell.attrs, "t")) {
    case "s": // an index into the shared strings ("" would be read as index 0)
      return value === "" ? "" : (book.shared[Number(value)] ?? "");
    case "inlineStr":
      return excelString(runningText(cell.children, CELL_TEXT));
    case "b":
      return value === "1" ? "TRUE" : "FALSE";
    case "str": // the text result of a formula
      return excelString(value);
    case "e": // an error such as #N/A
    case "d": // an ISO date
      return value;
    default: {
      const style = Number(attr(cell.attrs, "s") ?? 0);
      return book.dateStyles.has(style) ? excelDate(value, book.date1904) : value;
    }
  }
}

/** "AB7" -> 27: the zero-based column of a cell reference. */
function columnIndex(reference: string | undefined): number | undefined {
  const letters = /^([A-Z]+)\d*$/i.exec(reference ?? "")?.[1]?.toUpperCase();
  if (!letters) return undefined;
  let column = 0;
  for (const letter of letters) column = column * 26 + (letter.charCodeAt(0) - 64);
  return column - 1;
}

/** The style indexes whose number format shows a date, from xl/styles.xml. */
function dateStyles(styles: XmlToken[]): Set<number> {
  const customFormats = new Map(
    elements(styles, "numFmt").map((format) => [
      attr(format.attrs, "numFmtId") ?? "",
      attr(format.attrs, "formatCode") ?? "",
    ]),
  );
  const cellStyles = elements(elements(styles, "cellXfs")[0]?.children ?? [], "xf");
  const dates = new Set<number>();
  for (const [index, style] of cellStyles.entries()) {
    const id = attr(style.attrs, "numFmtId") ?? "0";
    const code = customFormats.get(id);
    // In a format code, ignore quoted text, [colours] and escaped characters. An unclosed
    // quote or bracket runs to the end, so it is not searched again from each one.
    const isDate =
      code === undefined
        ? DATE_FORMAT_IDS.has(id)
        : /[dy]/i.test(code.replace(/"[^"]*"?|\[[^\]]*\]?|\\./g, ""));
    if (isDate) dates.add(index);
  }
  return dates;
}

/**
 * An Excel day count as an ISO date: "45123" -> "2023-07-16". A number Excel cannot show
 * as a date (it shows ####), such as a phone number in a column of dates, stays a number.
 */
function excelDate(serial: string, date1904: boolean): string {
  const days = Number(serial);
  const dayZero = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const date = new Date(dayZero + Math.round(days * 86400) * 1000);
  const year = date.getUTCFullYear(); // NaN for an invalid date
  if (serial.trim() === "" || days < 0 || Number.isNaN(year) || year > 9999) return serial;
  return date.toISOString().slice(0, 10);
}

/** Excel writes characters XML cannot hold as _xHHHH_ (a carriage return is _x000D_). */
function excelString(text: string): string {
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/** A sheet's non-empty rows under a "--- sheet <name> ---" line, or "" if it has none. */
function sheetBlock(name: string, rows: string[]): string {
  const lines = rows.map((row) => row.trimEnd()).filter((row) => row.trim() !== "");
  return lines.length > 0 ? [`--- sheet ${name} ---`, ...lines].join("\n") : "";
}

/** A cell's text on one line, so it cannot break the row it is in. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// OpenDocument: paragraphs and headings (text:p, text:h) hold the text directly.
const OPEN_DOCUMENT: TextRules = {
  textIn: ["text:p", "text:h"],
  lineEnds: ["text:p", "text:h"],
  breaks: ["text:line-break"],
  tabs: ["text:tab"],
  spaces: ["text:s"],
  // Comments, tracked deletions, speaker notes and a table of contents (which repeats the
  // headings) are not part of the text.
  skip: [
    "office:annotation",
    "text:tracked-changes",
    "presentation:notes",
    "text:table-of-content",
  ],
  collapseSpaces: true,
  linkOf: (name, attrs) => (name === "text:a" ? webLink(attr(attrs, "xlink:href")) : undefined),
};

/** An OpenDocument file's content.xml, which holds all of its text. */
function contentXml(parts: Parts): XmlToken[] {
  return partTokens(parts, "content.xml");
}

// Page headers and footers, kept in styles.xml with the page styles (master pages).
const ODF_HEADERS = ["style:header", "style:header-first", "style:header-left"];
const ODF_FOOTERS = ["style:footer", "style:footer-first", "style:footer-left"];

/**
 * An OpenDocument text, in the order a Word document is read: page headers (where a
 * resume often puts the name and email), paragraphs and headings, page footers, footnotes.
 */
function odtText(parts: Parts): string {
  const content = contentXml(parts);
  // A footnote sits inside its paragraph in the XML: put the notes after the text instead,
  // as in Word, so they do not cut sentences in two.
  const skip = [...(OPEN_DOCUMENT.skip ?? []), "text:note"];
  const notes = elements(content, "text:note-body").map((note) =>
    tidy(runningText(note.children, OPEN_DOCUMENT)),
  );
  const styles = parts.has("styles.xml") ? partTokens(parts, "styles.xml") : [];
  const pageParts = (names: string[]) =>
    elements(styles, ...names)
      .filter((part) => attr(part.attrs, "style:display") !== "false") // switched off
      .map((part) => tidy(runningText(part.children, OPEN_DOCUMENT)));
  return joinBlocks([
    ...pageParts(ODF_HEADERS),
    tidy(runningText(content, { ...OPEN_DOCUMENT, skip })),
    ...pageParts(ODF_FOOTERS),
    notes.join("\n"),
  ]);
}

/** An OpenDocument presentation: each page (draw:page) is a slide. */
function odpText(parts: Parts): string {
  const pages = elements(contentXml(parts), "draw:page");
  return slideBlocks(pages.map((page) => tidy(runningText(page.children, OPEN_DOCUMENT))));
}

// Spreadsheets repeat empty cells to the edge of the sheet (number-columns-repeated="1000"):
// a repeat is capped, and the empty cells at the end of a row are dropped.
const MAX_REPEAT = 100;

/** An OpenDocument spreadsheet: each table's rows as tab-separated lines. */
function odsText(parts: Parts): string {
  return elements(contentXml(parts), "table:table")
    .map((table, i) => {
      const name = attr(table.attrs, "table:name") ?? String(i + 1);
      return sheetBlock(name, elements(table.children, "table:table-row").map(odsRowText));
    })
    .filter((block) => block !== "")
    .join("\n\n");
}

function odsRowText(row: XmlElement): string {
  const cells: string[] = [];
  const all = elements(row.children, "table:table-cell", "table:covered-table-cell");
  for (const cell of all) {
    const value = oneLine(runningText(cell.children, OPEN_DOCUMENT));
    const repeat = Number(attr(cell.attrs, "table:number-columns-repeated") ?? 1);
    const times = Number.isInteger(repeat) ? Math.min(Math.max(repeat, 1), MAX_REPEAT) : 1;
    for (let i = 0; i < times; i++) cells.push(value);
  }
  return cells.join("\t");
}

// --- RTF ---

// Groups whose text is not part of the document: tables of fonts, colours, styles and
// lists, document properties, pictures and embedded objects. (Field instructions, \fldinst,
// are hidden too, but read for a link's address.)
const RTF_HIDDEN = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "listtable",
  "listoverridetable",
  "latentstyles",
  "revtbl",
  "rsidtbl",
  "info",
  "generator",
  "filetbl",
  "xmlnstbl",
  "themedata",
  "colorschememapping",
  "datastore",
  "pict",
  "nonshppict",
  "object",
  "objdata",
]);

// Control words that stand for text.
const RTF_WORDS = new Map([
  ["par", "\n"],
  ["line", "\n"],
  ["sect", "\n"],
  ["page", "\n"],
  ["row", "\n"],
  ["tab", "\t"],
  ["cell", "\t"],
  ["emdash", "—"],
  ["endash", "–"],
  ["bullet", "•"],
  ["lquote", "‘"],
  ["rquote", "’"],
  ["ldblquote", "“"],
  ["rdblquote", "”"],
  ["emspace", " "],
  ["enspace", " "],
  ["qmspace", " "],
]);

// Control symbols (a backslash and one character) that stand for text. A backslash before
// a line break is a paragraph break (TextEdit writes them).
const RTF_SYMBOLS = new Map([
  ["\\", "\\"],
  ["{", "{"],
  ["}", "}"],
  ["~", " "],
  ["_", "-"],
  ["\n", "\n"],
  ["\r", "\n"],
]);

// Code pages whose decoder name is not simply "windows-<number>".
const CODE_PAGE_NAMES = new Map([
  [932, "shift_jis"],
  [936, "gbk"],
  [949, "euc-kr"],
  [950, "big5"],
  [10000, "macintosh"], // Mac Roman, in RTF from old Mac apps (\mac)
  [65001, "utf-8"],
]);

// A control word with its optional number (and the one space that may end it), a \'hh
// byte, a control symbol, a brace, or a run of text. Line breaks in the source match
// nothing, so they are skipped: in RTF they are not text.
const RTF_TOKEN =
  /\\([a-z]{1,32})(-?\d{1,10})? ?|\\'([0-9a-fA-F]{2})|\\([^a-z'])|([{}])|([^\\{}\r\n]+)/g;

/** A group's settings, which last until its closing brace. */
interface RtfGroup {
  hidden: boolean;
  /** How many fallback characters follow each \uN (set by \ucN). */
  uc: number;
  /** In a field instruction (\fldinst), whose text is kept to find a link's address. */
  instruction: boolean;
  /** In the text a HYPERLINK field shows (\fldrslt): the address, and the text so far. */
  link?: { url: string; text: string };
}

interface RtfState {
  out: string;
  group: RtfGroup;
  outer: RtfGroup[];
  /** 8-bit characters waiting to be decoded together (double-byte code pages need that). */
  bytes: number[];
  decoder: TextDecoder;
  /** Fallback characters still to skip after a \uN. */
  fallback: number;
  /** The instruction of the field being read, such as HYPERLINK "https://...". */
  instruction: string;
  /** Link addresses that are already in the text: each is given once. */
  given: Set<string>;
}

/**
 * The text of an RTF document. Control words are dropped, except those that stand for
 * text (\par and \line are newlines, \tab a tab); groups that hold no text (font, colour
 * and style tables, document info, pictures, {\*...} destinations) are skipped; \'hh bytes
 * are decoded with the document's code page (Windows-1252 unless \ansicpg says otherwise)
 * and \uN characters are read with their fallback skipped. A link (a HYPERLINK field) is
 * followed by its address in brackets, as in a Word document.
 */
export function rtfToText(source: string): string {
  const state: RtfState = {
    out: "",
    group: { hidden: false, uc: 1, instruction: false },
    outer: [],
    bytes: [],
    decoder: codePageDecoder(1252),
    fallback: 0,
    instruction: "",
    given: new Set(),
  };
  const tokens = new RegExp(RTF_TOKEN.source, "g");
  for (let match = tokens.exec(source); match; match = tokens.exec(source)) {
    const [, word, number, hex, symbol, brace, text] = match;
    if (hex !== undefined) {
      if (keepsChar(state)) state.bytes.push(Number.parseInt(hex, 16));
    } else if (text !== undefined) {
      if (state.group.instruction) state.instruction += text;
      else if (!state.group.hidden) for (const char of text) addChar(state, char);
    } else {
      flushBytes(state);
      if (word !== undefined) {
        const param = number === undefined ? undefined : Number(number);
        tokens.lastIndex += controlWord(state, word, param);
      } else if (symbol === "*") {
        // {\*\name ...}: a destination a reader may ignore.
        Object.assign(state.group, { hidden: true, instruction: false });
      } else if (symbol !== undefined) {
        addText(state, RTF_SYMBOLS.get(symbol) ?? "");
      } else if (brace === "{") {
        state.outer.push(state.group);
        state.group = { ...state.group };
      } else {
        closeGroup(state);
      }
    }
  }
  flushBytes(state);
  return tidy(state.out);
}

/** Apply one control word. Returns how many characters of binary data follow it (\binN). */
function controlWord(state: RtfState, word: string, param: number | undefined): number {
  state.fallback = 0;
  const { group } = state;
  // A negative length is corrupt: going back would read the same \bin again, forever.
  if (word === "bin") return Math.max(0, param ?? 0);
  if (word === "u" && param !== undefined) {
    // RTF numbers are 16-bit signed: characters above 32767 are written as negatives.
    addText(state, String.fromCharCode(param < 0 ? param + 0x10000 : param));
    state.fallback = group.uc;
  } else if (word === "uc") {
    group.uc = param ?? 1;
  } else if (word === "ansicpg" || word === "mac") {
    state.decoder = codePageDecoder(word === "mac" ? 10000 : param);
  } else if (word === "field" || word === "fldinst") {
    state.instruction = ""; // a new field, or its instruction, starts
    if (word === "fldinst") Object.assign(group, { hidden: true, instruction: true });
  } else if (word === "fldrslt") {
    const url = hyperlinkField(state.instruction);
    if (url) group.link = { url, text: "" };
  } else if (RTF_HIDDEN.has(word)) {
    group.hidden = true;
  } else {
    addText(state, RTF_WORDS.get(word) ?? "");
  }
  return 0;
}

/** End a group. If it held a link's text, give the address unless the text shows it. */
function closeGroup(state: RtfState): void {
  const { link } = state.group;
  state.group = state.outer.pop() ?? state.group;
  state.fallback = 0;
  if (!link || link === state.group.link) return; // no link, or its text goes on
  if (!state.given.has(link.url) && !shows(link.text, link.url)) {
    addText(state, ` (${link.url})`);
  }
  state.given.add(link.url);
}

/** False when a character must be skipped: hidden, or the fallback of a \uN. */
function keepsChar(state: RtfState): boolean {
  if (state.group.hidden) return false;
  if (state.fallback === 0) return true;
  state.fallback--;
  return false;
}

/** A character of the source text. 8-bit ones are bytes in the document's code page. */
function addChar(state: RtfState, char: string): void {
  if (!keepsChar(state)) return;
  const code = char.charCodeAt(0);
  if (code >= 0x80 && code <= 0xff) state.bytes.push(code);
  else addText(state, char);
}

function addText(state: RtfState, text: string): void {
  if (state.group.hidden || text === "") return;
  flushBytes(state);
  write(state, text);
}

function flushBytes(state: RtfState): void {
  if (state.bytes.length === 0) return;
  const text = state.decoder.decode(Uint8Array.from(state.bytes));
  state.bytes = [];
  write(state, text);
}

/** Add decoded text to the output, and to the text of the link being read. */
function write(state: RtfState, text: string): void {
  state.out += text;
  if (state.group.link) state.group.link.text += text;
}

/** A decoder for an RTF code page (\ansicpgN, \mac); Windows-1252 (Western) when unknown. */
function codePageDecoder(codePage = 1252): TextDecoder {
  try {
    return new TextDecoder(CODE_PAGE_NAMES.get(codePage) ?? `windows-${codePage}`);
  } catch {
    return new TextDecoder("windows-1252");
  }
}

// --- Any document ---

/**
 * The text of a document of the given type: PDFs through unpdf, Office and OpenDocument
 * files and RTF through the readers in this file (RTF bytes are read as Latin-1, which
 * keeps every byte, and decoded with the document's own code page). Throws an Error with
 * a clear message when the document cannot be read.
 */
export async function documentToText(bytes: Uint8Array, type: DocumentType): Promise<string> {
  if (type === "pdf") return pdfToText(bytes);
  if (type === "rtf") {
    if (sniffDocument(bytes) !== "rtf") {
      throw new Error("Could not read the RTF file: it does not start with {\\rtf");
    }
    return rtfToText(latin1(bytes));
  }
  return officeToText(bytes, type);
}

// --- Helpers ---

/** Tidy extracted text: lines trimmed, at most one blank line in a row, none at the ends. */
function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Bytes as a string of the same length, one character per byte. */
function latin1(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
