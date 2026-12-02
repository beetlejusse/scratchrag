// Tests for the tokenizer: dotted names, C++/C#, stopwords, stemming edge cases
// and aliases (built-in and user-supplied).
import { describe, expect, it } from "vitest";
import { DEFAULT_ALIASES, mergeAliases, stem, tokenize } from "../src/core/tokenize";

describe("tokenize", () => {
  it("lowercases, folds accents and splits on punctuation", () => {
    expect(tokenize("Café, CRÈME-brûlée!")).toEqual(["cafe", "creme", "brulee"]);
  });

  it("joins dotted names", () => {
    expect(tokenize("Next.js and Fly.io")).toEqual(["nextjs", "flyio"]);
  });

  it("keeps C++ and C# but strips a leading # or +", () => {
    expect(tokenize("C++ and C# #hashtag +1")).toEqual(["c++", "c#", "hashtag", "1"]);
  });

  it("does not join numbers with a dot", () => {
    expect(tokenize("WCAG 2.2")).toEqual(["wcag", "2", "2"]);
  });

  it("drops stopwords and question filler", () => {
    expect(tokenize("Can you please tell me about the projects?")).toEqual(["project"]);
    expect(tokenize("Juno's skills")).toEqual(["juno", "skill"]);
  });

  it("applies built-in aliases before stemming", () => {
    expect(tokenize("ReactJS, Node.js, TS and Postgres")).toEqual([
      "react",
      "node",
      "typescript",
      "postgresql",
    ]);
  });

  it("accepts user aliases, normalized like the text", () => {
    const aliases = mergeAliases(DEFAULT_ALIASES, { "Vue.JS": "Vue", GCP: "googlecloud" });
    expect(tokenize("vue.js and GCP", aliases)).toEqual(["vue", "googlecloud"]);
  });

  it("makes an alias and the word it stands for produce the same term", () => {
    expect(tokenize("k8s")).toEqual(tokenize("Kubernetes"));
    expect(tokenize("golang")).toEqual(tokenize("Go"));
  });

  it("returns [] for empty or filler-only text", () => {
    expect(tokenize("")).toEqual([]);
    expect(tokenize("what is it?")).toEqual([]);
  });
});

describe("stem", () => {
  it("trims common endings", () => {
    expect(stem("studies")).toBe("study");
    expect(stem("studied")).toBe("study");
    expect(stem("building")).toBe("build");
    expect(stem("worked")).toBe("work");
    expect(stem("classes")).toBe("class");
    expect(stem("matches")).toBe("match");
    expect(stem("databases")).toBe("database");
    expect(stem("projects")).toBe("project");
  });

  it("undoubles a final consonant but keeps ll, ss and zz", () => {
    expect(stem("running")).toBe("run");
    expect(stem("shipped")).toBe("ship");
    expect(stem("installed")).toBe("install");
    expect(stem("buzzing")).toBe("buzz");
  });

  it("never stems short words or words with digits", () => {
    expect(stem("uses")).toBe("uses");
    expect(stem("bus")).toBe("bus");
    expect(stem("mp3s")).toBe("mp3s");
    expect(stem("html5s")).toBe("html5s");
  });

  it("leaves words alone when the ending is not really a suffix", () => {
    expect(stem("string")).toBe("string"); // no vowel would be left
    expect(stem("thing")).toBe("thing");
    expect(stem("speed")).toBe("speed"); // -eed is not -ed
    expect(stem("class")).toBe("class");
    expect(stem("status")).toBe("status");
    expect(stem("analysis")).toBe("analysis");
  });
});
