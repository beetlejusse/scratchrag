// Incremental Server-Sent Events (SSE) parser. Streams arrive in arbitrary network
// pieces, so one event can be split across pieces or several can share one. push()
// buffers text and returns the `data:` payload of every event completed so far; end()
// flushes a final event that had no closing blank line. No Node imports: the browser
// uses this same file.
//
// Format reminder: each line is "field: value"; a blank line ends an event; lines
// starting with ":" are comments; several data lines in one event are joined with "\n".

export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];

  /** Feed the next piece of the stream. Returns the data of each event it completed. */
  push(text: string): string[] {
    this.buffer += text;
    const events: string[] = [];

    while (true) {
      const breakAt = this.buffer.search(/[\r\n]/);
      if (breakAt === -1) break;
      // A "\r" at the very end may be the first half of "\r\n": wait for the next piece.
      if (this.buffer[breakAt] === "\r" && breakAt === this.buffer.length - 1) break;

      const line = this.buffer.slice(0, breakAt);
      const lineBreakLength = this.buffer.startsWith("\r\n", breakAt) ? 2 : 1;
      this.buffer = this.buffer.slice(breakAt + lineBreakLength);

      const event = this.readLine(line);
      if (event !== null) events.push(event);
    }
    return events;
  }

  /** The stream has ended: process any unterminated last line and event. */
  end(): string[] {
    const events: string[] = [];
    if (this.buffer.length > 0) {
      const event = this.readLine(this.buffer.replace(/\r$/, ""));
      if (event !== null) events.push(event);
      this.buffer = "";
    }
    const last = this.dispatch();
    if (last !== null) events.push(last);
    return events;
  }

  /** Handle one complete line; returns event data when the line ends an event. */
  private readLine(line: string): string | null {
    if (line === "") return this.dispatch();
    if (line.startsWith(":")) return null; // comment, often used as a keep-alive

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") this.dataLines.push(value);
    // Other fields (event, id, retry) are not used by the APIs we talk to.
    return null;
  }

  private dispatch(): string | null {
    if (this.dataLines.length === 0) return null;
    const data = this.dataLines.join("\n");
    this.dataLines = [];
    return data;
  }
}
