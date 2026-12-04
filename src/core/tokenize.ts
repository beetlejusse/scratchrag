// Tokenizer: turns text into the search terms BM25 matches on. It lowercases, folds
// accents, joins dotted names (Next.js -> nextjs), drops stopwords, trims common word
// endings and maps aliases to one spelling (reactjs -> react). The same function runs
// on chunks and on questions, so both sides always agree on what a "word" is.

export type AliasMap = Readonly<Record<string, string>>;

/** Different spellings of the same thing, mapped to one canonical term. */
export const DEFAULT_ALIASES: AliasMap = {
  reactjs: "react",
  nodejs: "node",
  ts: "typescript",
  js: "javascript",
  postgres: "postgresql",
  golang: "go",
  py: "python",
  k8s: "kubernetes",
  vuejs: "vue",
  sveltejs: "svelte",
  expressjs: "express",
  mongo: "mongodb",
  tailwindcss: "tailwind",
  html5: "html",
  css3: "css",
  cv: "resume",
};

// Common English words plus question filler ("tell me about..."). They appear
// everywhere, so they say nothing about which chunk a question is looking for.
const STOPWORDS = new Set(
  (
    "a about above after again against all also am an and any anything are as at be because " +
    "been before being below between both but by can could did do does doing down during " +
    "each few for from further had has have having he her here hers herself him himself his " +
    "how i if in into is it its itself just me more most my myself no nor not now of off on " +
    "once only or other our ours ourselves out over own same she should so some something " +
    "such than that the their theirs them themselves then there these they this those " +
    "through to too under until up us very was we were what when where which while who " +
    "whom why will with would you your yours yourself yourselves " +
    // contraction leftovers: "juno's" -> "juno" + "s"
    "s t d ll m re ve " +
    // question filler
    "tell show please explain describe know hey hi hello thanks"
  ).split(" "),
);

/** Lowercase, fold accents (é -> e) and join dotted names (next.js -> nextjs). */
export function normalizeText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/([a-z0-9])\.(?=[a-z])/g, "$1");
}

const hasVowel = (text: string) => /[aeiouy]/.test(text);

/** "runn" -> "run", "shipp" -> "ship"; keeps ll, ss and zz (install, class, buzz). */
function undouble(stem: string): string {
  return /([b-df-hj-km-np-rtv-y])\1$/.test(stem) ? stem.slice(0, -1) : stem;
}

function stripSuffix(word: string): string {
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`; // studies -> study
  if (word.endsWith("ied")) return `${word.slice(0, -3)}y`; // studied -> study
  // -ing and -ed only come off when a vowel is left, so "string" and "thing" stay whole.
  if (word.endsWith("ing") && hasVowel(word.slice(0, -3))) return undouble(word.slice(0, -3));
  if (word.endsWith("ed") && !word.endsWith("eed") && hasVowel(word.slice(0, -2))) {
    return undouble(word.slice(0, -2)); // worked -> work, shipped -> ship
  }
  if (/(ss|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2); // classes -> class
  // notes -> note, but not class, status, analysis, or joined names like nextjs
  if (word.endsWith("s") && !/(ss|us|is|js)$/.test(word)) return word.slice(0, -1);
  return word;
}

/**
 * Light suffix stemming so "projects", "project" and "projected" meet. Words of 4
 * letters or less and words with digits (mp3s, k8s) are left alone.
 */
export function stem(word: string): string {
  if (word.length <= 4 || /\d/.test(word)) return word;
  const stemmed = stripSuffix(word);
  return stemmed.length >= 3 ? stemmed : word;
}

/** Combine the default aliases with the user's, normalizing both sides. */
export function mergeAliases(base: AliasMap, extra: Record<string, string> = {}): AliasMap {
  const merged: Record<string, string> = { ...base };
  for (const [from, to] of Object.entries(extra)) {
    merged[normalizeText(from)] = normalizeText(to);
  }
  return merged;
}

/** Turn text into search terms. */
export function tokenize(text: string, aliases: AliasMap = DEFAULT_ALIASES): string[] {
  const tokens: string[] = [];
  // Split on anything that is not a letter, digit, "+" or "#" (keeps C++ and C#).
  for (const raw of normalizeText(text).split(/[^a-z0-9+#]+/)) {
    const word = raw.replace(/^[+#]+/, ""); // "#tag" -> "tag", "+1" -> "1"
    if (!/[a-z0-9]/.test(word)) continue;

    const canonical = aliases[word] ?? word;
    if (STOPWORDS.has(canonical)) continue;
    tokens.push(stem(canonical));
  }
  return tokens;
}
