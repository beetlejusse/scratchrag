// Root layout for the demo: a fictional developer portfolio used to try scratchrag.
// <AskWidget /> goes here once, so the chat panel is on every page.
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AskWidget } from "scratchrag/react";
import "./globals.css";

export const metadata: Metadata = {
  title: "scratchrag demo",
  description: "A fictional portfolio used as a playground for scratchrag.",
};

const SUGGESTIONS = [
  "what does Juno do?",
  "which projects has Juno built?",
  "how can I reach Juno?",
];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <AskWidget suggestions={SUGGESTIONS} />
      </body>
    </html>
  );
}
