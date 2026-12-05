// A last safety net before anything is sent to the AI: masks strings that look like keys,
// tokens, private keys or passwords inside connection strings, wherever they came from (a
// hard-coded token in a component, a key pasted into a README). Env files are never read in
// the first place; this catches secrets that ended up in the site's own files.

/** What a masked secret is replaced with. */
export const REDACTED = "[redacted]";

/** Shapes of well-known secrets. Each is specific enough not to match ordinary writing. */
const SECRET_PATTERNS: RegExp[] = [
  // PEM private keys, the whole block
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // GitHub tokens: classic (ghp_, gho_, ghu_, ghs_, ghr_) and fine-grained
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  // OpenAI, Anthropic and similar "sk-" keys
  /\bsk-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{20,}\b/g,
  // Google API keys
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  // AWS access key ids
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // Slack tokens
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  // Stripe secret and restricted keys (publishable pk_ keys are public by design)
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  // Hugging Face, npm, SendGrid, Groq
  /\bhf_[A-Za-z0-9]{30,}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\bgsk_[A-Za-z0-9]{30,}\b/g,
  // JSON Web Tokens
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

/** user:password@ inside a URL (postgres://ada:hunter2@db...): only the password is masked. */
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^\s@/]+)@/gi;

/** The text with every secret-looking string replaced by "[redacted]". */
export function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of SECRET_PATTERNS) result = result.replace(pattern, REDACTED);
  return result.replace(URL_PASSWORD, `$1${REDACTED}@`);
}
