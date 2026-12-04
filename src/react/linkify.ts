// Finds email addresses, web links and bare domains ("juno.dev") in plain text, so an
// answer can show them as links. linkify() splits the text into parts; a part with an
// href is a link. Only mailto: and http(s): links are ever produced, and safeHref() checks
// URLs that come from knowledge files before they are used as links.

export interface TextPart {
  text: string;
  href?: string;
}

// Endings a bare domain may have. Kept short and lowercase on purpose, so names like
// "Node.js", "ASP.NET" or "e.g." never become links.
const TLDS = "com|org|net|dev|io|app|ai|co|me|sh|xyz|tech|site|page|blog|info|edu|uk|eu|de|ca";

const EMAIL = String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-zA-Z]{2,}`;
const URL = String.raw`https?:\/\/[^\s<>"]+`;
const DOMAIN = String.raw`\b(?:[a-zA-Z0-9-]+\.)+(?:${TLDS})\b(?:\/[^\s<>"]*)?`;
const LINK = new RegExp(`(${EMAIL})|(${URL})|(${DOMAIN})`, "g");

/** Punctuation that ends the sentence, not the link: "see juno.dev." */
const TRAILING = /[.,;:!?'")\]]+$/;

export function linkify(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let cursor = 0;

  for (const match of text.matchAll(LINK)) {
    const [whole, email, url] = match;
    const link = email ? whole : whole.replace(TRAILING, "");
    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index) });

    const href = email ? `mailto:${link}` : url ? link : `https://${link}`;
    parts.push({ text: link, href });
    cursor = match.index + link.length; // trimmed punctuation stays as plain text
  }

  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

/** The URL if it is safe to link to (a path, an anchor, http(s) or mailto), else null. */
export function safeHref(url: string): string | null {
  return /^(\/(?!\/)|#|https?:\/\/|mailto:)/i.test(url) ? url : null;
}
