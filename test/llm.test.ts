// Tests for embed() against the local fake API: request shape, batching, re-sorting
// by index, auth header, errors that carry the status and the body, and retries.
import { afterEach, describe, expect, it } from "vitest";
import {
  EMBED_BATCH_SIZE,
  embed,
  isQuotaExhausted,
  LlmApiError,
  retryDelay,
} from "../src/core/llm";
import { charVector, type FakeLlm, startFakeLlm } from "./fake-llm";

let fake: FakeLlm | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

describe("embed", () => {
  it("posts the model and inputs to /embeddings with a bearer key", async () => {
    fake = await startFakeLlm();
    const vectors = await embed(["a", "bb"], {
      baseUrl: fake.baseUrl,
      apiKey: "test-key",
      model: "test-embed",
      dimensions: 4,
    });

    expect(vectors).toEqual([charVector("a"), charVector("bb")]);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.path).toBe("/v1/embeddings");
    expect(fake.requests[0]?.headers.authorization).toBe("Bearer test-key");
    expect(fake.requests[0]?.body).toEqual({
      model: "test-embed",
      input: ["a", "bb"],
      dimensions: 4,
    });
  });

  it("sends no auth header without a key and tolerates a trailing slash", async () => {
    fake = await startFakeLlm();
    await embed(["a"], { baseUrl: `${fake.baseUrl}/`, model: "m" });
    expect(fake.requests[0]?.path).toBe("/v1/embeddings");
    expect(fake.requests[0]?.headers.authorization).toBeUndefined();
  });

  it("splits large inputs into batches of 32", async () => {
    fake = await startFakeLlm();
    const texts = Array.from({ length: EMBED_BATCH_SIZE + 8 }, (_, i) => `text ${i}`);
    const vectors = await embed(texts, { baseUrl: fake.baseUrl, model: "m" });

    expect(fake.requests.map((r) => (r.body.input as string[]).length)).toEqual([32, 8]);
    expect(vectors).toEqual(texts.map(charVector));
  });

  it("re-sorts results by index when the provider returns them out of order", async () => {
    fake = await startFakeLlm({ reverseOrder: true });
    const vectors = await embed(["first", "second", "third"], {
      baseUrl: fake.baseUrl,
      model: "m",
    });
    expect(vectors).toEqual([charVector("first"), charVector("second"), charVector("third")]);
  });

  it("includes the HTTP status, a key hint and at most 300 body characters in errors", async () => {
    fake = await startFakeLlm({
      failWith: { status: 401, body: `{"error":"${"x".repeat(500)}"}` },
    });
    const error = await embed(["a"], { baseUrl: fake.baseUrl, apiKey: "bad", model: "m" }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(LlmApiError);
    expect((error as LlmApiError).status).toBe(401);
    const message = (error as Error).message;
    expect(message).toContain("HTTP 401");
    expect(message).toContain("Check the API key");
    expect(message).not.toContain("x".repeat(301));
    expect(message).not.toContain("bad"); // the key itself is never echoed
  });

  it("reports an unreachable server clearly", async () => {
    await expect(
      embed(["a"], { baseUrl: "http://127.0.0.1:9/v1", model: "m", retryDelayMs: 1 }),
    ).rejects.toThrow(/Could not reach/);
  });
});

describe("retries", () => {
  it("retries a busy (503) answer and succeeds", async () => {
    fake = await startFakeLlm({ failWith: { status: 503, body: "busy" }, failTimes: 2 });
    const vectors = await embed(["a"], { baseUrl: fake.baseUrl, model: "m", retryDelayMs: 1 });
    expect(vectors).toEqual([charVector("a")]);
    expect(fake.requests).toHaveLength(3);
  });

  it("gives up after the allowed retries and says how many tries it made", async () => {
    fake = await startFakeLlm({ failWith: { status: 429, body: "slow down" } });
    const options = { baseUrl: fake.baseUrl, model: "m", retries: 1, retryDelayMs: 1 };
    await expect(embed(["a"], options)).rejects.toThrow("HTTP 429 (after 2 tries): slow down");
    expect(fake.requests).toHaveLength(2);
  });

  it("does not retry a used-up quota, which no short wait can fix", async () => {
    const gemini = `[{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details."}}]`;
    fake = await startFakeLlm({ failWith: { status: 429, body: gemini } });
    const options = { baseUrl: fake.baseUrl, model: "m", retries: 2, retryDelayMs: 1 };
    await expect(embed(["a"], options)).rejects.toThrow("HTTP 429: [{");
    expect(fake.requests).toHaveLength(1);
  });

  it("recognises quota errors from Gemini and OpenAI, but not plain rate limits", () => {
    expect(isQuotaExhausted("You exceeded your current quota, please check your plan")).toBe(true);
    expect(isQuotaExhausted('{"error":{"code":"insufficient_quota"}}')).toBe(true);
    expect(isQuotaExhausted("Rate limit reached for requests. Please try again in 2s.")).toBe(
      false,
    );
  });

  it("never retries errors that cannot fix themselves", async () => {
    for (const status of [400, 401, 403, 404]) {
      await fake?.close();
      fake = await startFakeLlm({ failWith: { status, body: "no" } });
      await expect(
        embed(["a"], { baseUrl: fake.baseUrl, model: "m", retryDelayMs: 1 }),
      ).rejects.toThrow(`HTTP ${status}`);
      expect(fake.requests).toHaveLength(1);
    }
  });

  it("stops waiting at once when the caller aborts", async () => {
    fake = await startFakeLlm({ failWith: { status: 503, body: "busy" } });
    const controller = new AbortController();
    const started = Date.now();
    const pending = embed(["a"], { baseUrl: fake.baseUrl, model: "m", signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - started).toBeLessThan(900); // the first retry would wait ~1s
  });
});

describe("retryDelay", () => {
  it("doubles from the base delay with ±20% jitter", () => {
    for (const [attempt, base] of [
      [0, 1000],
      [1, 2000],
    ] as const) {
      const delay = retryDelay(attempt, null, 1000);
      expect(delay).toBeGreaterThanOrEqual(base * 0.8);
      expect(delay).toBeLessThanOrEqual(base * 1.2);
    }
  });

  it("follows a Retry-After hint in seconds or as a date, capped at 5 seconds", () => {
    expect(retryDelay(0, "2", 1000)).toBe(2000);
    expect(retryDelay(0, "120", 1000)).toBe(5000);
    expect(retryDelay(0, "0", 1000)).toBe(0);
    const inOneSecond = new Date(Date.now() + 1000).toUTCString();
    expect(retryDelay(0, inOneSecond, 1000)).toBeLessThanOrEqual(1000);
  });

  it("never waits more than 5 seconds", () => {
    expect(retryDelay(10, null, 1000)).toBe(5000);
  });
});
