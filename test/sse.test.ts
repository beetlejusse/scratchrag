// Tests for the SSE parser: events split across pieces, [DONE], a trailing event with
// no blank line, CRLF and CR endings (even split mid-"\r\n"), multi-line data, comments.
import { describe, expect, it } from "vitest";
import { SseParser } from "../src/core/sse";

/** Feed `pieces` one by one, then end the stream; collect every event. */
function parseAll(pieces: string[]): string[] {
  const parser = new SseParser();
  const events = pieces.flatMap((piece) => parser.push(piece));
  return [...events, ...parser.end()];
}

describe("SseParser", () => {
  it("returns the data of complete events", () => {
    expect(parseAll(['data: {"a":1}\n\ndata: {"b":2}\n\n'])).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("reassembles an event split across pieces at any point", () => {
    const stream = 'data: {"text":"hello"}\n\ndata: [DONE]\n\n';
    for (let cut = 1; cut < stream.length; cut++) {
      expect(parseAll([stream.slice(0, cut), stream.slice(cut)])).toEqual([
        '{"text":"hello"}',
        "[DONE]",
      ]);
    }
  });

  it("only returns an event once its blank line arrives", () => {
    const parser = new SseParser();
    expect(parser.push("data: one\n")).toEqual([]);
    expect(parser.push("\n")).toEqual(["one"]);
  });

  it("passes [DONE] through as data", () => {
    expect(parseAll(["data: [DONE]\n\n"])).toEqual(["[DONE]"]);
  });

  it("flushes a trailing event that has no blank line", () => {
    expect(parseAll(["data: first\n\ndata: last"])).toEqual(["first", "last"]);
    expect(parseAll(["data: last\n"])).toEqual(["last"]);
  });

  it("handles \\r\\n and \\r line endings, even when \\r\\n is split", () => {
    expect(parseAll(["data: a\r\n\r\ndata: b\r\rdata: c\n\n"])).toEqual(["a", "b", "c"]);
    expect(parseAll(["data: a\r", "\n\r", "\n"])).toEqual(["a"]);
  });

  it("joins multi-line data with \\n", () => {
    expect(parseAll(["data: line one\ndata: line two\n\n"])).toEqual(["line one\nline two"]);
  });

  it("ignores comments, other fields and blank events", () => {
    const stream = ": keep-alive\n\nevent: message\nid: 7\nretry: 1000\ndata: payload\n\n\n\n";
    expect(parseAll([stream])).toEqual(["payload"]);
  });

  it("keeps data without a space after the colon, and empty data", () => {
    expect(parseAll(["data:tight\n\ndata\n\n"])).toEqual(["tight", ""]);
  });
});
