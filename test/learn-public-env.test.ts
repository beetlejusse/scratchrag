// Tests for public env values: which names count as public for each framework, how env
// files and the process env are layered, that secrets never come out, and how references
// in Next.js, Vite, Vue, Svelte, Astro, CRA and Gatsby source are filled in. Every name and
// value is fictional.

// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the strings are source code under test, "${...}" included.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENV_FILES,
  isPublicEnvName,
  PUBLIC_ENV_PREFIXES,
  readPublicEnv,
  substitutePublicEnv,
} from "../src/learn/public-env";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "scratchrag-env-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function writeEnvFiles(files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) await writeFile(join(root, name), content);
}

describe("isPublicEnvName", () => {
  it.each([
    "NEXT_PUBLIC_EMAIL",
    "PUBLIC_SITE_URL",
    "VITE_GITHUB_USER",
    "GATSBY_TWITTER_HANDLE",
    "REACT_APP_LINKEDIN_URL",
    "NUXT_PUBLIC_EMAIL",
    "EXPO_PUBLIC_WEBSITE",
  ])("%s is public", (name) => {
    expect(isPublicEnvName(name)).toBe(true);
  });

  it.each([
    "GITHUB_TOKEN",
    "LLM_API_KEY",
    "DATABASE_URL",
    "EMAIL",
    "NEXT_PUBLIC_",
    "next_public_email",
    "MY_NEXT_PUBLIC_EMAIL",
    "NEXT_PUBLIC-EMAIL",
    "NEXT_PUBLIC_EMAIL ",
    "",
  ])("%j is not public", (name) => {
    expect(isPublicEnvName(name)).toBe(false);
  });

  it("knows the prefixes of the common frameworks", () => {
    expect([...PUBLIC_ENV_PREFIXES].sort()).toEqual([
      "EXPO_PUBLIC_",
      "GATSBY_",
      "NEXT_PUBLIC_",
      "NUXT_PUBLIC_",
      "PUBLIC_",
      "REACT_APP_",
      "VITE_",
    ]);
  });
});

describe("readPublicEnv", () => {
  it("keeps a Next.js portfolio's public values and none of its secrets", async () => {
    await writeEnvFiles({
      ".env.local": [
        "# public, shown on the site",
        "NEXT_PUBLIC_EMAIL=ada@example.dev",
        "NEXT_PUBLIC_GITHUB_USERNAME=adaquill",
        'NEXT_PUBLIC_RESUME_LINK="https://drive.google.com/file/d/FAKEID123/view?usp=sharing"',
        "# server only",
        "GITHUB_TOKEN=ghp_fakefakefakefake",
        "LLM_API_KEY=sk-fake-secret",
        "DATABASE_URL=postgres://user:pass@localhost/db",
      ].join("\n"),
    });
    const values = readPublicEnv(root, {});
    expect(values).toEqual({
      NEXT_PUBLIC_EMAIL: "ada@example.dev",
      NEXT_PUBLIC_GITHUB_USERNAME: "adaquill",
      NEXT_PUBLIC_RESUME_LINK: "https://drive.google.com/file/d/FAKEID123/view?usp=sharing",
    });
    const all = JSON.stringify(values);
    for (const secret of ["ghp_", "sk-fake", "postgres://"]) expect(all).not.toContain(secret);
  });

  it("layers the env files in order, a later file winning", async () => {
    await writeEnvFiles({
      ".env": "VITE_A=env\nVITE_B=env\nVITE_C=env\nVITE_D=env\nVITE_E=env\nVITE_F=env\n",
      ".env.development": "VITE_B=development\nVITE_C=development\n",
      ".env.production": "VITE_C=production\nVITE_D=production\n",
      ".env.local": "VITE_D=local\nVITE_E=local\n",
      ".env.development.local": "VITE_E=development.local\nVITE_F=development.local\n",
      ".env.production.local": "VITE_F=production.local\n",
    });
    expect(readPublicEnv(root, {})).toEqual({
      VITE_A: "env",
      VITE_B: "development",
      VITE_C: "production",
      VITE_D: "local",
      VITE_E: "development.local",
      VITE_F: "production.local",
    });
    expect(ENV_FILES).toEqual([
      ".env",
      ".env.development",
      ".env.production",
      ".env.local",
      ".env.development.local",
      ".env.production.local",
    ]);
  });

  it("lets the process env win over every file, as on Vercel", async () => {
    await writeEnvFiles({
      ".env.production.local":
        "NEXT_PUBLIC_EMAIL=old@example.dev\nNEXT_PUBLIC_X_PROFILE=https://x.com/old\n",
    });
    const values = readPublicEnv(root, {
      NEXT_PUBLIC_EMAIL: "ada@example.dev",
      NEXT_PUBLIC_SITE_URL: "https://ada.example.dev",
      VERCEL_PROJECT_PRODUCTION_URL: "ada.example.dev",
      VERCEL_OIDC_TOKEN: "secret",
      PATH: "/usr/bin",
    });
    expect(values).toEqual({
      NEXT_PUBLIC_EMAIL: "ada@example.dev",
      NEXT_PUBLIC_SITE_URL: "https://ada.example.dev",
      NEXT_PUBLIC_X_PROFILE: "https://x.com/old",
    });
  });

  it("reads process.env by default, public names only", () => {
    vi.stubEnv("NEXT_PUBLIC_TEST_ONLY_HANDLE", "adaquill");
    vi.stubEnv("TEST_ONLY_SERVER_SECRET", "hunter2");
    const values = readPublicEnv(root);
    expect(values.NEXT_PUBLIC_TEST_ONLY_HANDLE).toBe("adaquill");
    expect(Object.keys(values).every(isPublicEnvName)).toBe(true);
    expect(JSON.stringify(values)).not.toContain("hunter2");
  });

  it("drops empty values, so an empty variable does not hide a file's value", async () => {
    await writeEnvFiles({
      ".env": "PUBLIC_EMAIL=ada@example.dev\nPUBLIC_TWITTER=\nPUBLIC_BLOG=   \n",
    });
    const values = readPublicEnv(root, { PUBLIC_EMAIL: "", PUBLIC_MASTODON: undefined });
    expect(values).toEqual({ PUBLIC_EMAIL: "ada@example.dev" });
  });

  it("trims values and understands quotes and comments", async () => {
    await writeEnvFiles({
      ".env": [
        "# Astro site",
        'PUBLIC_AUTHOR="Ada Quill"',
        "PUBLIC_TAGLINE='Builds tools for # sailors'",
        "PUBLIC_SITE_URL=https://ada.example.dev",
      ].join("\n"),
    });
    expect(readPublicEnv(root, { PUBLIC_CITY: "  Lisbon \n" })).toEqual({
      PUBLIC_AUTHOR: "Ada Quill",
      PUBLIC_CITY: "Lisbon",
      PUBLIC_SITE_URL: "https://ada.example.dev",
      PUBLIC_TAGLINE: "Builds tools for # sailors",
    });
  });

  it("drops public names that look like keys or passwords", async () => {
    await writeEnvFiles({
      ".env": [
        "NEXT_PUBLIC_OPENAI_API_KEY=sk-oops",
        "NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJfake",
        "VITE_FIREBASE_APIKEY=AIzaFake",
        "REACT_APP_EMAILJS_PUBLIC_KEY=fake",
        "NEXT_PUBLIC_ADMIN_PASSWORD=hunter2",
        "NEXT_PUBLIC_SENTRY_DSN=https://abc@o1.ingest.sentry.io/1",
        "PUBLIC_GITHUB_TOKEN=ghp_fake",
        "NEXT_PUBLIC_AUTHOR_NAME=Ada Quill",
        "NEXT_PUBLIC_KEYNOTE_URL=https://talks.example.dev/tides",
      ].join("\n"),
    });
    expect(readPublicEnv(root, {})).toEqual({
      NEXT_PUBLIC_AUTHOR_NAME: "Ada Quill",
      NEXT_PUBLIC_KEYNOTE_URL: "https://talks.example.dev/tides",
    });
  });

  it.each([
    ["Vite", ".env.production", "VITE_GITHUB_USER=adaquill\nVITE_API_SECRET=x\n"],
    ["Astro", ".env", "PUBLIC_GITHUB_USER=adaquill\nGITHUB_PAT=x\n"],
    ["Create React App", ".env.development", "REACT_APP_GITHUB_USER=adaquill\nSECRET=x\n"],
    ["Gatsby", ".env.production", "GATSBY_GITHUB_USER=adaquill\nCONTENTFUL_TOKEN=x\n"],
    ["Nuxt", ".env", "NUXT_PUBLIC_GITHUB_USER=adaquill\nNUXT_API_SECRET=x\n"],
    ["Expo", ".env.local", "EXPO_PUBLIC_GITHUB_USER=adaquill\nSENTRY_AUTH=x\n"],
  ])("reads a %s site's public value", async (_framework, file, content) => {
    await writeEnvFiles({ [file]: content });
    const values = readPublicEnv(root, {});
    expect(Object.values(values)).toEqual(["adaquill"]);
  });

  it("returns keys in sorted order", async () => {
    await writeEnvFiles({ ".env": "VITE_ZED=z\nVITE_ALPHA=a\nNEXT_PUBLIC_MID=m\n" });
    expect(Object.keys(readPublicEnv(root, { GATSBY_B: "b" }))).toEqual([
      "GATSBY_B",
      "NEXT_PUBLIC_MID",
      "VITE_ALPHA",
      "VITE_ZED",
    ]);
  });

  it("reads the first line of a file saved with a byte-order mark (Windows Notepad)", async () => {
    await writeEnvFiles({ ".env": "﻿NEXT_PUBLIC_EMAIL=ada@example.dev\r\nNEXT_PUBLIC_X=x\r\n" });
    expect(readPublicEnv(root, {})).toEqual({
      NEXT_PUBLIC_EMAIL: "ada@example.dev",
      NEXT_PUBLIC_X: "x",
    });
  });

  it("drops values shaped like tokens or passwords, whatever their name says", async () => {
    await writeEnvFiles({
      ".env": [
        "NEXT_PUBLIC_GITHUB_PAT=ghp_FAKEfakeFAKEfakeFAKEfakeFAKEfake1234",
        "VITE_GH_ACCESSTOKEN=whatever",
        "NEXT_PUBLIC_GH=github_pat_FAKE0fake1FAKE2fake3FAKE4",
        "NEXT_PUBLIC_OPENAI=sk-proj-FAKEfakeFAKEfakeFAKEfake",
        "NEXT_PUBLIC_STRIPE=sk_live_FAKEfakeFAKEfake",
        "PUBLIC_SUPABASE_ANON=eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.fakesig",
        "VITE_DATABASE_URL=postgres://ada:hunter2@db.example.dev/site",
        "NEXT_PUBLIC_DISCORD_WEBHOOK_URL=https://discord.example/api/webhooks/1/fake",
        "NEXT_PUBLIC_GITHUB_USERNAME=adaquill",
        "NEXT_PUBLIC_LINKEDIN=https://www.linkedin.com/in/adaquill",
        "NEXT_PUBLIC_SKILLS=sk-learning, Rust, Go",
      ].join("\n"),
    });
    expect(readPublicEnv(root, {})).toEqual({
      NEXT_PUBLIC_GITHUB_USERNAME: "adaquill",
      NEXT_PUBLIC_LINKEDIN: "https://www.linkedin.com/in/adaquill",
      NEXT_PUBLIC_SKILLS: "sk-learning, Rust, Go",
    });
  });

  it("drops build and deploy values that change on every build (Vercel's system variables)", () => {
    const values = readPublicEnv(root, {
      NEXT_PUBLIC_VERCEL_URL: "site-abc123-team.vercel.app",
      NEXT_PUBLIC_VERCEL_BRANCH_URL: "site-git-main-team.vercel.app",
      NEXT_PUBLIC_VERCEL_ENV: "preview",
      NEXT_PUBLIC_VERCEL_TARGET_ENV: "preview",
      NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: "0123abcd",
      NEXT_PUBLIC_VERCEL_GIT_COMMIT_MESSAGE: "fix typo",
      NEXT_PUBLIC_VERCEL_GIT_COMMIT_AUTHOR_NAME: "A Contributor",
      NEXT_PUBLIC_VERCEL_GIT_PULL_REQUEST_ID: "42",
      NEXT_PUBLIC_VERCEL_DEPLOYMENT_ID: "dpl_123",
      VITE_VERCEL_GIT_COMMIT_REF: "main",
      NEXT_PUBLIC_BUILD_TIME: "2026-12-04T10:00:00Z",
      NEXT_PUBLIC_COMMIT_SHA: "0123abcd",
      NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL: "ada.example.dev",
      NEXT_PUBLIC_VERCEL_GIT_REPO_OWNER: "adaquill",
      NEXT_PUBLIC_VERCEL_GIT_REPO_SLUG: "portfolio",
      NEXT_PUBLIC_EMAIL: "ada@example.dev",
    });
    expect(values).toEqual({
      NEXT_PUBLIC_EMAIL: "ada@example.dev",
      NEXT_PUBLIC_VERCEL_GIT_REPO_OWNER: "adaquill",
      NEXT_PUBLIC_VERCEL_GIT_REPO_SLUG: "portfolio",
      NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL: "ada.example.dev",
    });
  });

  it("expands $NAME and ${NAME} from public values, as Next.js and Vite do", async () => {
    await writeEnvFiles({
      ".env": [
        "NEXT_PUBLIC_GITHUB_USERNAME=adaquill",
        "NEXT_PUBLIC_GITHUB_PROFILE=https://github.com/$NEXT_PUBLIC_GITHUB_USERNAME",
        "NEXT_PUBLIC_GITHUB_REPO=https://github.com/${NEXT_PUBLIC_GITHUB_USERNAME}/tidewatch",
        "NEXT_PUBLIC_MEDIUM=https://medium.com/@${NEXT_PUBLIC_MEDIUM_USER:-adaquill}",
        "NEXT_PUBLIC_CHAIN=$NEXT_PUBLIC_GITHUB_PROFILE?tab=repositories",
        "NEXT_PUBLIC_PRICE=Talks from \\$500, $5 coffee",
        "NEXT_PUBLIC_FROM_ENV=https://ada.example.dev/$NEXT_PUBLIC_PAGE",
        // Refers to a server-only value: never read, so the whole value is dropped.
        "NEXT_PUBLIC_LEAK=https://api.example.dev/?token=$GITHUB_TOKEN",
        "GITHUB_TOKEN=ghp_fake",
        // Unknown, or going round in a circle: dropped rather than left half-filled.
        "NEXT_PUBLIC_BROKEN=https://x.com/$NEXT_PUBLIC_NOT_SET",
        "NEXT_PUBLIC_LOOP_A=$NEXT_PUBLIC_LOOP_B",
        "NEXT_PUBLIC_LOOP_B=$NEXT_PUBLIC_LOOP_A",
      ].join("\n"),
    });
    const values = readPublicEnv(root, {
      NEXT_PUBLIC_PAGE: "about",
      NEXT_PUBLIC_RAW: "literal $NEXT_PUBLIC_PAGE", // the process env is taken as is
    });
    expect(values).toEqual({
      NEXT_PUBLIC_CHAIN: "https://github.com/adaquill?tab=repositories",
      NEXT_PUBLIC_FROM_ENV: "https://ada.example.dev/about",
      NEXT_PUBLIC_GITHUB_PROFILE: "https://github.com/adaquill",
      NEXT_PUBLIC_GITHUB_REPO: "https://github.com/adaquill/tidewatch",
      NEXT_PUBLIC_GITHUB_USERNAME: "adaquill",
      NEXT_PUBLIC_MEDIUM: "https://medium.com/@adaquill",
      NEXT_PUBLIC_PAGE: "about",
      NEXT_PUBLIC_PRICE: "Talks from $500, $5 coffee",
      NEXT_PUBLIC_RAW: "literal $NEXT_PUBLIC_PAGE",
    });
    expect(JSON.stringify(values)).not.toContain("ghp_fake");
  });

  it("copes with no env files, a missing folder and a folder named .env", async () => {
    expect(readPublicEnv(root, {})).toEqual({});
    expect(readPublicEnv(join(root, "missing"), { VITE_X: "x" })).toEqual({ VITE_X: "x" });
    await mkdir(join(root, ".env"));
    expect(readPublicEnv(root, {})).toEqual({});
  });
});

describe("substitutePublicEnv", () => {
  const values = {
    NEXT_PUBLIC_EMAIL: "ada@example.dev",
    NEXT_PUBLIC_GITHUB_USERNAME: "octocat",
    NEXT_PUBLIC_GITHUB_PROFILE: "https://github.com/octocat",
  };

  it("fills in the contract's examples", () => {
    expect(substitutePublicEnv("href={process.env.NEXT_PUBLIC_EMAIL}", values)).toBe(
      'href={"ada@example.dev"}',
    );
    expect(
      substitutePublicEnv('process.env.NEXT_PUBLIC_GITHUB_USERNAME || "fallback"', values),
    ).toBe('"octocat" || "fallback"');
  });

  it("understands every way of writing a reference", () => {
    const source = [
      "a = process.env.NEXT_PUBLIC_EMAIL;",
      'b = process.env["NEXT_PUBLIC_EMAIL"];',
      "c = process.env['NEXT_PUBLIC_EMAIL'];",
      "d = process.env[ `NEXT_PUBLIC_EMAIL` ];",
      "e = import.meta.env.NEXT_PUBLIC_EMAIL;",
      'f = import.meta.env["NEXT_PUBLIC_EMAIL"];',
    ].join("\n");
    expect(substitutePublicEnv(source, values)).toBe(
      ["a", "b", "c", "d", "e", "f"].map((name) => `${name} = "ada@example.dev";`).join("\n"),
    );
  });

  it("writes values straight into template literals, so URLs come out whole", () => {
    expect(
      substitutePublicEnv(
        "<a href={`mailto:${process.env.NEXT_PUBLIC_EMAIL}`}>" +
          "{`https://github.com/${ process.env.NEXT_PUBLIC_GITHUB_USERNAME }`}</a>",
        values,
      ),
    ).toBe("<a href={`mailto:ada@example.dev`}>{`https://github.com/octocat`}</a>");
    // Inside a larger expression, the reference is still a plain JSON string.
    expect(
      substitutePublicEnv('`github.com/${process.env.NEXT_PUBLIC_GITHUB_USERNAME ?? "x"}`', values),
    ).toBe('`github.com/${"octocat" ?? "x"}`');
  });

  it("writes literals that read back as the exact value, quotes and backticks included", () => {
    const tricky = { PUBLIC_TAGLINE: 'Ada "AQ" Quill \\ `code` ${not a placeholder}' };
    const literal = substitutePublicEnv("import.meta.env.PUBLIC_TAGLINE", tricky);
    expect(JSON.parse(literal)).toBe(tricky.PUBLIC_TAGLINE);
    const template = substitutePublicEnv("`${import.meta.env.PUBLIC_TAGLINE}`", tricky);
    expect(new Function(`return ${template};`)()).toBe(tricky.PUBLIC_TAGLINE);
  });

  it("leaves server-only names alone, even when a value is given for them", () => {
    const withSecrets = {
      ...values,
      GITHUB_TOKEN: "ghp_fake",
      NEXT_PUBLIC_OPENAI_API_KEY: "sk-oops",
    };
    const source = [
      "const token = process.env.GITHUB_TOKEN;",
      'const key = process.env["NEXT_PUBLIC_OPENAI_API_KEY"];',
      "const user = process.env.NEXT_PUBLIC_GITHUB_USERNAME;",
    ].join("\n");
    expect(substitutePublicEnv(source, withSecrets)).toBe(
      [
        "const token = process.env.GITHUB_TOKEN;",
        'const key = process.env["NEXT_PUBLIC_OPENAI_API_KEY"];',
        'const user = "octocat";',
      ].join("\n"),
    );
  });

  it("leaves token-shaped and per-build values unfilled, even when a value is given", () => {
    const given = {
      NEXT_PUBLIC_GITHUB_PAT: "ghp_FAKEfakeFAKEfakeFAKEfakeFAKEfake1234",
      NEXT_PUBLIC_GH: "github_pat_FAKE0fake1FAKE2fake3FAKE4",
      NEXT_PUBLIC_VERCEL_ENV: "preview",
      NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: "0123abcd",
    };
    const source = [
      "a = process.env.NEXT_PUBLIC_GITHUB_PAT;",
      "b = process.env.NEXT_PUBLIC_GH;",
      'c = process.env.NEXT_PUBLIC_VERCEL_ENV === "production";',
      "d = `build ${process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA}`;",
    ].join("\n");
    expect(substitutePublicEnv(source, given)).toBe(source);
  });

  it("leaves unknown names and look-alikes untouched", () => {
    const source = [
      "href={process.env.NEXT_PUBLIC_X_PROFILE}",
      "{process.env.NEXT_PUBLIC_EMAIL_ALT}",
      "myprocess.env.NEXT_PUBLIC_EMAIL",
      "config.process.env.NEXT_PUBLIC_EMAIL",
      "process.env.NEXT_PUBLIC_EMAIL_",
      "`${process.env.NEXT_PUBLIC_TELEGRAM}`",
      "process.env",
      "import.meta.env.MODE",
    ].join("\n");
    expect(substitutePublicEnv(source, values)).toBe(source);
    expect(substitutePublicEnv("process.env.NEXT_PUBLIC_EMAIL", {})).toBe(
      "process.env.NEXT_PUBLIC_EMAIL",
    );
  });

  it("fills in a Next.js data file and API route", () => {
    const projects = [
      "export const projects = [",
      "  {",
      '    title: "Tidewatch",',
      "    githubUrl: process.env.NEXT_PUBLIC_TIDEWATCH_GITHUB,",
      "    liveUrl: process.env.NEXT_PUBLIC_TIDEWATCH_LIVE,",
      "  },",
      "];",
    ].join("\n");
    expect(
      substitutePublicEnv(projects, {
        NEXT_PUBLIC_TIDEWATCH_GITHUB: "https://github.com/octocat/tidewatch",
      }),
    ).toContain(
      'githubUrl: "https://github.com/octocat/tidewatch",\n    liveUrl: process.env.NEXT_PUBLIC_TIDEWATCH_LIVE,',
    );

    const route = [
      'const username = process.env.NEXT_PUBLIC_GITHUB_USERNAME || "fallbackuser";',
      "const token = process.env.GITHUB_TOKEN;",
    ].join("\n");
    expect(substitutePublicEnv(route, values)).toBe(
      [
        'const username = "octocat" || "fallbackuser";',
        "const token = process.env.GITHUB_TOKEN;",
      ].join("\n"),
    );
  });

  it("fills in Vue, Svelte and Astro components", () => {
    const env = {
      VITE_EMAIL: "ada@example.dev",
      VITE_TWITTER: "https://x.com/adaquill",
      PUBLIC_SITE_URL: "https://ada.example.dev",
    };
    const vue = [
      '<script setup lang="ts">',
      "const email = import.meta.env.VITE_EMAIL;",
      "</script>",
      '<template><a :href="`mailto:${email}`">{{ email }}</a></template>',
    ].join("\n");
    expect(substitutePublicEnv(vue, env)).toContain('const email = "ada@example.dev";');

    const svelte = '<a href={import.meta.env.VITE_TWITTER} rel="me">Twitter</a>';
    expect(substitutePublicEnv(svelte, env)).toBe(
      '<a href={"https://x.com/adaquill"} rel="me">Twitter</a>',
    );

    const astro = [
      "---",
      "const site = import.meta.env.PUBLIC_SITE_URL;",
      "---",
      "<link rel='canonical' href={`${import.meta.env.PUBLIC_SITE_URL}/about`} />",
    ].join("\n");
    expect(substitutePublicEnv(astro, env)).toBe(
      [
        "---",
        'const site = "https://ada.example.dev";',
        "---",
        "<link rel='canonical' href={`https://ada.example.dev/about`} />",
      ].join("\n"),
    );
  });

  it("fills in Create React App and Gatsby components", () => {
    const env = {
      REACT_APP_LINKEDIN: "https://www.linkedin.com/in/adaquill",
      GATSBY_EMAIL: "ada@example.dev",
    };
    const source = [
      "<a href={process.env.REACT_APP_LINKEDIN}>LinkedIn</a>",
      "<a href={`mailto:${process.env.GATSBY_EMAIL}`}>Email</a>",
    ].join("\n");
    expect(substitutePublicEnv(source, env)).toBe(
      [
        '<a href={"https://www.linkedin.com/in/adaquill"}>LinkedIn</a>',
        "<a href={`mailto:ada@example.dev`}>Email</a>",
      ].join("\n"),
    );
  });

  it("works end to end: env files in, secrets never out", async () => {
    await writeEnvFiles({
      ".env.local": "NEXT_PUBLIC_EMAIL=ada@example.dev\nGITHUB_TOKEN=ghp_fake\n",
    });
    const source = "const a = process.env.NEXT_PUBLIC_EMAIL; const b = process.env.GITHUB_TOKEN;";
    const filled = substitutePublicEnv(source, readPublicEnv(root, {}));
    expect(filled).toBe('const a = "ada@example.dev"; const b = process.env.GITHUB_TOKEN;');
    expect(filled).not.toContain("ghp_fake");
  });
});
