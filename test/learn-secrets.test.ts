// Tests for redactSecrets: well-known key and token shapes are masked wherever they appear,
// passwords in connection strings are masked but the rest of the URL stays, and ordinary
// writing, emails, links and public keys are left exactly as they were.
import { describe, expect, it } from "vitest";
import { REDACTED, redactSecrets } from "../src/learn/secrets";

// Fake secrets with the real shapes, built from pieces so no scanner mistakes them for real ones.
const repeat = (char: string, count: number) => char.repeat(count);
const SECRETS = {
  github: `ghp_${repeat("A1b2", 9)}`,
  githubFine: `github_pat_${repeat("x9Y8", 10)}`,
  openai: `sk-proj-${repeat("Qw3r", 8)}`,
  anthropic: `sk-ant-api03-${repeat("Zx7c", 8)}`,
  google: `AIza${repeat("Sy0_", 8)}abc`,
  aws: `AKIA${repeat("Q7", 8)}`,
  slack: `xoxb-1234567890-${repeat("ab", 8)}`,
  stripe: `sk_live_${repeat("9z", 12)}`,
  jwt: `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${repeat("s1G", 6)}`,
};

describe("redactSecrets", () => {
  it.each(Object.entries(SECRETS))("masks a %s key wherever it appears", (_name, secret) => {
    const text = `const key = "${secret}"; // used in fetch(${secret})`;
    const result = redactSecrets(text);
    expect(result).not.toContain(secret);
    expect(result).toBe(`const key = "${REDACTED}"; // used in fetch(${REDACTED})`);
  });

  it("masks a whole private key block", () => {
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    expect(redactSecrets(`before\n${pem}\nafter`)).toBe(`before\n${REDACTED}\nafter`);
  });

  it("masks only the password in a connection string", () => {
    expect(redactSecrets("DATABASE=postgres://ada:hunter2@db.example.com:5432/site")).toBe(
      `DATABASE=postgres://ada:${REDACTED}@db.example.com:5432/site`,
    );
  });

  it("leaves ordinary writing, emails, links and public keys alone", () => {
    const text = [
      "Ada Quill builds offline-first apps with Next.js and Postgres.",
      "Reach her at ada@quill.dev or https://github.com/adaquill.",
      "Ask a question: https://adaquill.dev/ask?q=skills&lang=en",
      "Stripe publishable key: pk_live_51HxYzAbCdEfGhIjKlMnOpQr",
      "A task-oriented sk-learn pipeline, an AKIA-style id, eyJ alone.",
      "Mailto link: mailto:ada@quill.dev, a time 10:30@home.",
    ].join("\n");
    expect(redactSecrets(text)).toBe(text);
  });
});
