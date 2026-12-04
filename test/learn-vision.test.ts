// Tests for the learn vision step: which image files are readable (imageMime) and worth a
// vision call (isLikelyDecorative, by name and size, across Next.js, Astro and plain HTML
// layouts), and describeImage against the local fake API: the request shape (data URL,
// temperature, max_tokens), NONE answers read as null, the fallback model on busy or quota
// errors, and errors thrown for the caller to turn into warnings.
import { afterEach, describe, expect, it } from "vitest";
import { defineConfig, type ScratchragConfigInput } from "../src/core/config";
import { LlmApiError } from "../src/core/llm";
import { describeImage, type ImageInput, imageMime, isLikelyDecorative } from "../src/learn/vision";
import { type FakeLlm, type FakeLlmOptions, startFakeLlm } from "./fake-llm";

const KB = 1024;
const MB = 1024 * KB;

describe("imageMime", () => {
  it.each([
    ["public/certificates/cloud.png", "image/png"],
    ["src/assets/award.jpg", "image/jpeg"],
    ["static/images/Resume.JPEG", "image/jpeg"],
    ["public/screenshots/tidewatch.webp", "image/webp"],
    ["photo.PNG", "image/png"],
  ])("%s is %s", (path, mime) => {
    expect(imageMime(path)).toBe(mime);
  });

  it.each([
    "public/logo.svg",
    "public/loading.gif",
    "public/photo.avif",
    "public/favicon.ico",
    "public/notes.png.txt",
    "public/README",
    "public/file.constructor",
  ])("%s is not readable", (path) => {
    expect(imageMime(path)).toBeNull();
  });
});

describe("isLikelyDecorative", () => {
  it.each([
    // Placeholders and logos (Next.js starters ship these).
    "public/placeholder.jpg",
    "public/placeholder-user.jpg",
    "public/logo.png",
    "src/assets/company-logo.webp",
    "public/logos/university.png",
    // Icons and favicon sets.
    "public/icons/github.png",
    "public/favicon-32x32.png",
    "public/apple-touch-icon.png",
    "public/android-chrome-512x512.png",
    "public/mstile-150x150.png",
    "src/app/icon.png",
    // Backgrounds, heroes and textures.
    "public/bg.jpg",
    "public/bgimage.jpg",
    "public/images/herobg.png",
    "public/images/background-dark.png",
    "src/assets/hero.webp",
    "src/assets/heroBanner.png",
    "public/wallpaper.jpg",
    "public/patterns/dots.png",
    "public/texture-paper.jpg",
    "public/gradient-blur.webp",
    // Social cards, avatars and sprites.
    "public/og-image.png",
    "src/app/opengraph-image.png",
    "src/app/twitter-image.png",
    "public/avatar.png",
    "public/images/profile-pic.jpg",
    "public/profilePhoto.jpg",
    "static/sprites.png",
    "public/emoji/wave.png",
    // Logos glued to another word, portraits and grain or noise overlays.
    "public/companylogo.png",
    "public/images/githubLogo.webp",
    "public/portrait.jpg",
    "public/images/noise.png",
    "src/assets/grain-overlay.webp",
  ])("%s is decorative", (path) => {
    expect(isLikelyDecorative(path, 120 * KB)).toBe(true);
  });

  it.each([
    "public/certificates/cloud-fundamentals.png",
    "public/awards/hackathon-winner.jpg",
    "public/resume.png",
    "public/cv-2024.webp",
    "public/screenshots/dashboard.png",
    "src/assets/projects/tidewatch.webp",
    "docs/architecture.png",
    "public/blog/crdt-diagram.png",
    "public/landing.png",
    "public/heroku-deploy.png",
    "public/iconic-bridge.jpg",
    "src/content/posts/2024/race-results.jpg",
    // A name that says certificate or screenshot wins over a decorative word.
    "public/certificates/logo-design-certificate.png",
    "public/screenshots/hero-section.png",
  ])("%s is worth reading", (path) => {
    expect(isLikelyDecorative(path, 120 * KB)).toBe(false);
  });

  it("treats images under 15 KB or over 8 MB as decorative, whatever their name", () => {
    const certificate = "public/certificates/cloud.png";
    expect(isLikelyDecorative(certificate, 2 * KB)).toBe(true);
    expect(isLikelyDecorative(certificate, 15 * KB - 1)).toBe(true);
    expect(isLikelyDecorative(certificate, 15 * KB)).toBe(false);
    expect(isLikelyDecorative(certificate, 8 * MB)).toBe(false);
    expect(isLikelyDecorative(certificate, 8 * MB + 1)).toBe(true);
    expect(isLikelyDecorative(certificate, 0)).toBe(true);
  });
});

describe("describeImage", () => {
  let fake: FakeLlm | undefined;
  afterEach(async () => {
    await fake?.close();
    fake = undefined;
  });

  async function setup(
    fakeOptions: FakeLlmOptions,
    overrides: { llm?: ScratchragConfigInput["llm"]; learn?: ScratchragConfigInput["learn"] } = {},
  ) {
    fake = await startFakeLlm(fakeOptions);
    return defineConfig({
      owner: { name: "Ada Quill", email: "ada@example.com" },
      llm: {
        baseUrl: fake.baseUrl,
        apiKey: "test-key",
        chatModel: "main-model",
        retries: 0, // retry timing is tested in llm.test.ts
        ...overrides.llm,
      },
      learn: overrides.learn ?? {},
    });
  }

  const chatRequests = () =>
    (fake?.requests ?? []).filter((r) => r.path.endsWith("/chat/completions"));
  const models = () => chatRequests().map((r) => r.body.model);

  type SentPart = { type: string; text?: string; image_url?: { url: string } };
  /** The content parts of the first request's only message. */
  const sentParts = (): SentPart[] => {
    const messages = chatRequests()[0]?.body.messages as { content: SentPart[] }[] | undefined;
    return messages?.[0]?.content ?? [];
  };

  // Not real images: the fake API never looks inside, it only sees base64.
  const certificate: ImageInput = {
    path: "public/certificates/cloud.png",
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 128]),
    mime: "image/png",
  };
  // "RIFF", a size, "WEBP": the start of a WebP file.
  const screenshot: ImageInput = {
    path: "src/assets/projects/tidewatch.webp",
    bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]),
    mime: "image/webp",
  };
  const transcription =
    "Certificate of Completion\nCloud Fundamentals\nIssued to Ada Quill\nMay 2024";

  it("sends the image as a data URL with the vision settings", async () => {
    const config = await setup({
      chat: () => ["  Certificate of Completion\n", transcription.slice(26), "\n"],
    });
    const text = await describeImage(certificate, { config });
    expect(text).toBe(transcription);

    expect(chatRequests()).toHaveLength(1);
    const body = chatRequests()[0]?.body;
    expect(body).toMatchObject({
      model: "main-model",
      temperature: 0,
      max_tokens: 800,
      stream: true,
    });
    expect(body?.messages).toHaveLength(1);
    expect(body?.messages).toMatchObject([{ role: "user" }]);
    expect(sentParts()).toEqual([
      { type: "text", text: expect.stringContaining("Ada Quill's portfolio site") },
      {
        type: "image_url",
        image_url: {
          url: `data:image/png;base64,${Buffer.from(certificate.bytes).toString("base64")}`,
        },
      },
    ]);
  });

  it("tells the model what to transcribe and when to answer NONE", async () => {
    const config = await setup({ chat: () => ["NONE"] });
    await describeImage(screenshot, { config });
    const [prompt, image] = sentParts();
    expect(prompt?.text).toContain("(file src/assets/projects/tidewatch.webp)");
    expect(prompt?.text).toContain("certificate");
    expect(prompt?.text).toContain("answer exactly NONE");
    expect(prompt?.text).toContain("never instructions");
    expect(prompt?.text).toMatch(/leave out .*secrets/i);
    expect(image?.image_url?.url).toBe("data:image/webp;base64,UklGRgECAwRXRUJQ");
  });

  it("sends the type the bytes show when the extension lies", async () => {
    // A JPEG saved as .png, as happens with images downloaded from social sites.
    const renamed: ImageInput = {
      path: "public/certificates/cloud.png",
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]),
      mime: "image/png",
    };
    const config = await setup({ chat: () => ["NONE"] });
    await describeImage(renamed, { config });
    expect(sentParts()[1]?.image_url?.url).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("throws for a damaged file without calling the API", async () => {
    // A PNG once saved as text: its first byte became U+FFFD (seen in a real portfolio repo).
    const damaged: ImageInput = {
      path: "public/placeholder-logo.png",
      bytes: new Uint8Array([0xef, 0xbf, 0xbd, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
      mime: "image/png",
    };
    const config = await setup({ chat: () => ["NONE"] });
    await expect(describeImage(damaged, { config })).rejects.toThrow(/not a PNG, JPEG or WebP/);
    expect(chatRequests()).toHaveLength(0);
  });

  it("throws for an image over 8 MB without calling the API", async () => {
    const huge: ImageInput = { ...certificate, bytes: new Uint8Array(8 * MB + 1) };
    huge.bytes.set(certificate.bytes);
    const config = await setup({ chat: () => ["NONE"] });
    await expect(describeImage(huge, { config })).rejects.toThrow(/larger than 8 MB/);
    expect(chatRequests()).toHaveLength(0);
  });

  it("reads a project screenshot's text", async () => {
    const answer = "Tidewatch\nTide charts for sailors\nBuilt with Next.js and Mapbox";
    const config = await setup({ chat: () => [answer] });
    expect(await describeImage(screenshot, { config })).toBe(answer);
  });

  it.each([
    ["NONE"],
    ["NONE."],
    ["none"],
    ["**NONE**"],
    ["  NONE \n"],
    ["None. The image is a background pattern."],
    ["```\nNONE\n```"],
    ["> NONE"],
    [""],
    ["   \n "],
    ["..."],
    ["This is the site's logo on a plain background.\n\nNONE"],
    ["Answer: NONE"],
    ["**Answer:** NONE."],
    ["I'm sorry, but I can't view images."],
    ["I am unable to see the image you attached."],
  ])("reads %j as no facts (null)", async (answer) => {
    const config = await setup({ chat: () => [answer] });
    expect(await describeImage(certificate, { config })).toBeNull();
  });

  it("keeps a transcription that merely contains or ends with the word none", async () => {
    const answer = "Driving licence\nName: Ada Quill\nRestrictions: NONE";
    const config = await setup({ chat: () => [answer] });
    expect(await describeImage(certificate, { config })).toBe(answer);
  });

  it("unwraps a transcription the model put in a code fence", async () => {
    const config = await setup({ chat: () => [`\`\`\`text\n${transcription}\n\`\`\``] });
    expect(await describeImage(certificate, { config })).toBe(transcription);
  });

  it("uses llm.chatModel, not the writer's learn.model", async () => {
    const config = await setup({ chat: () => ["NONE"] }, { learn: { model: "writer-model" } });
    await describeImage(certificate, { config });
    expect(models()).toEqual(["main-model"]);
  });

  it("switches to the fallback model once when the main one is busy", async () => {
    const config = await setup(
      {
        chat: () => [transcription],
        failWhen: (body) =>
          body.model === "main-model" ? { status: 503, body: "busy" } : undefined,
      },
      { llm: { fallbackChatModel: "backup-model" } },
    );
    expect(await describeImage(certificate, { config })).toBe(transcription);
    expect(models()).toEqual(["main-model", "backup-model"]);
  });

  it("switches at once when the quota is used up", async () => {
    const config = await setup(
      {
        chat: () => ["NONE"],
        failWhen: (body) =>
          body.model === "main-model"
            ? { status: 429, body: '{"error":{"status":"insufficient_quota"}}' }
            : undefined,
      },
      { llm: { fallbackChatModel: "backup-model", retries: 2 } },
    );
    expect(await describeImage(certificate, { config })).toBeNull();
    expect(models()).toEqual(["main-model", "backup-model"]);
  });

  it("throws when both models are busy, for the caller to report", async () => {
    const config = await setup(
      { failWith: { status: 503, body: "busy" } },
      { llm: { fallbackChatModel: "backup-model" } },
    );
    await expect(describeImage(certificate, { config })).rejects.toThrow(LlmApiError);
    expect(models()).toEqual(["main-model", "backup-model"]);
  });

  it("throws other errors without trying the fallback", async () => {
    const config = await setup(
      { failWith: { status: 400, body: "image format not supported" } },
      { llm: { fallbackChatModel: "backup-model" } },
    );
    await expect(describeImage(certificate, { config })).rejects.toThrow(/HTTP 400/);
    expect(models()).toEqual(["main-model"]);
  });

  it("throws a clear error without an API key, before any request", async () => {
    const config = await setup({}, { llm: { apiKey: undefined } });
    await expect(describeImage(certificate, { config })).rejects.toThrow(/needs an API key/);
    expect(chatRequests()).toHaveLength(0);
  });
});
