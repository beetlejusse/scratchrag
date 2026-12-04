// @vitest-environment happy-dom
// Tests for the React components in a fake browser (happy-dom), driven like a visitor
// would: AskInline asks once under StrictMode, streams with a cursor, shows sources and
// links, and aborts when really removed; AskWidget opens with Ctrl/Cmd+K, focuses the
// input, sends on submit, closes with Esc (focus back on the button), and stops and clears.
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, ConversationMessage } from "../src/core/agent";
import { AskInline } from "../src/react/AskInline";
import { AskWidget } from "../src/react/AskWidget";
import { conversation } from "../src/react/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A fake chat route whose answers the test streams by hand. */
function fakeChat() {
  const encoder = new TextEncoder();
  let reply: ReadableStreamDefaultController<Uint8Array> | undefined;
  const chat = {
    requests: [] as ConversationMessage[][],
    aborts: 0,
    send: (...events: AgentEvent[]) =>
      act(async () => {
        for (const event of events)
          reply?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        if (events.at(-1)?.type === "done") reply?.close();
        await settle();
      }),
  };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    chat.requests.push(
      (JSON.parse(String(init.body)) as { messages: ConversationMessage[] }).messages,
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        reply = controller;
        init.signal?.addEventListener("abort", () => {
          chat.aborts++;
          controller.error(new DOMException("The operation was aborted.", "AbortError"));
        });
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  });
  return chat;
}

/** Let pending promises and timers run (stream reads, React updates). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  conversation.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
    await settle();
  });
}

const $ = <T extends Element = HTMLElement>(selector: string) =>
  container.querySelector<T>(selector);
const text = () => container.textContent ?? "";

async function press(key: string, options: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...options }));
    await settle();
  });
}

async function type(input: HTMLInputElement, value: string) {
  // React tracks the input's value, so set it the way the browser would before "input".
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: HTMLElement | null) {
  await act(async () => {
    element?.click();
    await settle();
  });
}

const answer = (...pieces: string[]): AgentEvent[] => [
  { type: "status", message: "searching portfolio" },
  ...pieces.map((piece): AgentEvent => ({ type: "text", text: piece })),
];

describe("AskInline", () => {
  it("asks once under StrictMode, streams with a cursor, then shows sources and links", async () => {
    const chat = fakeChat();
    await render(
      <StrictMode>
        <AskInline question="  where does Ada live? " />
      </StrictMode>,
    );
    expect(chat.requests).toEqual([[{ role: "user", content: "where does Ada live?" }]]);

    await chat.send(...answer("Ada lives in Lisbon. ", "Email ada@example.com."));
    expect(text()).toContain("» searching portfolio");
    expect(text()).toContain("Ada lives in Lisbon. Email ada@example.com.");
    expect($(".scratchrag-cursor")).not.toBeNull();
    expect($(".scratchrag-turn")?.getAttribute("aria-busy")).toBe("true");

    await chat.send(
      {
        type: "sources",
        sources: [{ id: "about#about", section: "about", title: "About", url: "/about" }],
      },
      { type: "done" },
    );
    expect($(".scratchrag-cursor")).toBeNull();
    expect(text()).toContain("↳ sources: About");
    expect($<HTMLAnchorElement>(".scratchrag-sources a")?.getAttribute("href")).toBe("/about");
    expect($<HTMLAnchorElement>(".scratchrag-answer a")?.getAttribute("href")).toBe(
      "mailto:ada@example.com",
    );
    expect(chat.aborts).toBe(0); // StrictMode's remount did not cancel the request
  });

  it("injects its styles into the page head", async () => {
    fakeChat();
    await render(<AskInline question="hi" />);
    expect(document.head.querySelector("style")?.textContent).toContain(".scratchrag-cursor");
  });

  it("cancels the request when it is really removed", async () => {
    const chat = fakeChat();
    await render(<AskInline question="hi" />);
    await act(async () => root.render(null)); // React runs the cleanup as act() ends...
    await act(settle); // ...and the abort it schedules fires a moment later
    expect(chat.aborts).toBe(1);
  });

  it("shows usage and suggestions for an empty question, without asking", async () => {
    const chat = fakeChat();
    await render(<AskInline question="   " suggestions={["what does Ada build?"]} />);
    expect(text()).toContain("usage: ask <question>");
    expect(text()).toContain("ask what does Ada build?");
    expect(chat.requests).toHaveLength(0);
  });

  it("sends the previous exchange with the next ask, so follow-ups work", async () => {
    const chat = fakeChat();
    await render(<AskInline question="where does Ada live?" />);
    await chat.send(...answer("In Lisbon."), { type: "done" });

    await render(<AskInline key="2" question="and what does she build?" />);
    expect(chat.requests[1]).toEqual([
      { role: "user", content: "where does Ada live?" },
      { role: "assistant", content: "In Lisbon." },
      { role: "user", content: "and what does she build?" },
    ]);
  });
});

describe("AskWidget", () => {
  const panel = () => $('[role="dialog"]');
  const input = () => $<HTMLInputElement>("input");
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;

  it("works from the keyboard: Ctrl+K, type, submit, Esc", async () => {
    const chat = fakeChat();
    await render(<AskWidget />);
    expect(panel()?.hidden).toBe(true);

    await press("k", { ctrlKey: true });
    expect(panel()?.hidden).toBe(false);
    expect(document.activeElement).toBe(input());
    expect(container.querySelector(".scratchrag-launcher")?.getAttribute("aria-expanded")).toBe(
      "true",
    );

    await type(input() as HTMLInputElement, "where does Ada live?");
    await act(async () => {
      $("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    });
    expect(chat.requests).toEqual([[{ role: "user", content: "where does Ada live?" }]]);
    expect(input()?.value).toBe("");

    await chat.send(...answer("In Lisbon."), { type: "done" });
    expect(text()).toContain("> where does Ada live?");
    expect(text()).toContain("In Lisbon.");

    await press("Escape");
    expect(panel()?.hidden).toBe(true);
    expect(document.activeElement).toBe($(".scratchrag-launcher"));

    await press("K", { metaKey: true, shiftKey: true }); // Cmd+K on a Mac
    expect(panel()?.hidden).toBe(false);
  });

  it("asks a suggestion, stops a streaming answer, and clears everything", async () => {
    const chat = fakeChat();
    await render(<AskWidget suggestions={["what does Ada build?"]} />);
    await press("k", { ctrlKey: true });

    await click(button("what does Ada build?"));
    expect(chat.requests[0]).toEqual([{ role: "user", content: "what does Ada build?" }]);
    await chat.send(...answer("Ada builds "));
    expect(button("ask")).toBeNull();

    await click(button("stop"));
    expect(chat.aborts).toBe(1);
    expect(text()).toContain("» stopped");
    expect(button("ask")).not.toBeNull();
    expect(document.activeElement).toBe(input());

    conversation.remember("earlier", "answer");
    await click(button("clear"));
    expect(container.querySelectorAll(".scratchrag-turn")).toHaveLength(0);
    expect(button("what does Ada build?")).not.toBeNull();
    expect(conversation.messages()).toEqual([]);
  });

  it("labels the input and the dialog for screen readers", async () => {
    fakeChat();
    await render(<AskWidget />);
    const field = input();
    const label = container.querySelector(`label[for="${field?.id}"]`);
    expect(label?.textContent).toBe("Ask a question");
    const title = container.querySelector(
      `#${CSS.escape(panel()?.getAttribute("aria-labelledby") ?? "")}`,
    );
    expect(title?.textContent).toContain("ask ai");
  });
});
