// Tests for linkify and safeHref: emails, URLs and bare domains become links without the
// sentence's punctuation; library names like "Node.js" never do; unsafe URLs are refused.
import { describe, expect, it } from "vitest";
import { linkify, safeHref } from "../src/react/linkify";

const links = (text: string) => linkify(text).filter((part) => part.href);

describe("linkify", () => {
  it("links emails with mailto:, leaving the full stop outside", () => {
    expect(linkify("Email juno@example.com.")).toEqual([
      { text: "Email " },
      { text: "juno@example.com", href: "mailto:juno@example.com" },
      { text: "." },
    ]);
  });

  it("links web addresses and bare domains", () => {
    expect(links("See https://juno.dev/blog, (juno.dev) or github.com/juno/paperkite.")).toEqual([
      { text: "https://juno.dev/blog", href: "https://juno.dev/blog" },
      { text: "juno.dev", href: "https://juno.dev" },
      { text: "github.com/juno/paperkite", href: "https://github.com/juno/paperkite" },
    ]);
  });

  it("never links library names, abbreviations or version numbers", () => {
    const text = "She uses Node.js, Next.js and ASP.NET, e.g. version 2.5 of Chart.js.";
    expect(linkify(text)).toEqual([{ text }]);
  });

  it("keeps every character of the text across the parts", () => {
    const text = "Mail juno@example.com or visit juno.dev! Thanks.";
    expect(
      linkify(text)
        .map((part) => part.text)
        .join(""),
    ).toBe(text);
  });
});

describe("safeHref", () => {
  it("allows paths, anchors, http(s) and mailto", () => {
    for (const url of [
      "/projects",
      "#contact",
      "https://juno.dev",
      "http://x.io",
      "mailto:a@b.co",
    ]) {
      expect(safeHref(url)).toBe(url);
    }
  });

  it("refuses scripts, data URLs and protocol-relative links", () => {
    for (const url of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,x",
      "//evil.com",
    ]) {
      expect(safeHref(url)).toBeNull();
    }
  });
});
