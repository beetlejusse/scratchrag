// Root layout for the demo: a fictional developer portfolio used to try scratchrag.
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "scratchrag demo",
  description: "A fictional portfolio used as a playground for scratchrag.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
