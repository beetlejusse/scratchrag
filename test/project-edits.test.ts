// Tests for init's edits to existing files, using real create-next-app output plus other
// common shapes: each edit lands in the right place, running it twice changes nothing,
// and anything unusual returns null (so init prints the step instead of guessing).
import { describe, expect, it } from "vitest";
import {
  addImport,
  addIngestToBuild,
  addTracingIncludes,
  addWidgetToLayout,
  ignoresEnvLocal,
  newNextConfig,
} from "../src/cli/project-edits";

const INDEX = "data/scratchrag-index.json";

// app/layout.tsx from create-next-app (Next.js 16.5): <body> and </body> on one line.
const FRESH_LAYOUT = `import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={\`\${geistSans.variable} h-full antialiased\`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
`;

// next.config.ts from create-next-app (Next.js 16.5).
const FRESH_NEXT_CONFIG = `import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
};

export default nextConfig;
`;

describe("addWidgetToLayout", () => {
  it("adds the widget and its import to a create-next-app layout", () => {
    const result = addWidgetToLayout(FRESH_LAYOUT) ?? "";
    expect(result).toContain(
      `import "./globals.css";\nimport { AskWidget } from "scratchrag/react";\n`,
    );
    expect(result).toContain(
      `      <body className="min-h-full flex flex-col">{children}\n        <AskWidget />\n      </body>`,
    );
  });

  it("puts the widget on its own line when </body> already is", () => {
    const layout = `import type { ReactNode } from "react";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
`;
    expect(addWidgetToLayout(layout)).toContain(
      "        {children}\n        <AskWidget />\n      </body>",
    );
  });

  it("changes nothing the second time", () => {
    const once = addWidgetToLayout(FRESH_LAYOUT) ?? "";
    expect(addWidgetToLayout(once)).toBe(once);
  });

  it("gives up on a layout without exactly one </body>", () => {
    expect(addWidgetToLayout("export default function L() { return <Shell />; }")).toBeNull();
    expect(addWidgetToLayout("<body></body>\n<body></body>")).toBeNull();
  });
});

describe("addImport", () => {
  it("goes after the last import, including multi-line ones without semicolons", () => {
    const source = `import {\n  a,\n  b,\n} from "x"\nimport c from "c"\n\nconst d = "not an import";\n`;
    expect(addImport(source, `import z from "z";`)).toBe(
      `import {\n  a,\n  b,\n} from "x"\nimport c from "c"\nimport z from "z";\n\nconst d = "not an import";\n`,
    );
  });

  it("goes after a directive when there are no imports", () => {
    expect(addImport(`"use client";\nexport const x = 1;\n`, `import z from "z";`)).toBe(
      `"use client";\nimport z from "z";\nexport const x = 1;\n`,
    );
  });
});

describe("addTracingIncludes", () => {
  it("adds the entry to a create-next-app config", () => {
    const result = addTracingIncludes(FRESH_NEXT_CONFIG, INDEX) ?? "";
    expect(result).toContain(
      `const nextConfig: NextConfig = {\n  // Ships scratchrag's index with the chat route, which reads it at runtime.\n  outputFileTracingIncludes: { "/api/chat": ["./${INDEX}"] },\n  /* config options here */`,
    );
    expect(addTracingIncludes(result, INDEX)).toBe(result);
  });

  it("handles module.exports and export default objects", () => {
    expect(
      addTracingIncludes("module.exports = {\n  reactStrictMode: true,\n};\n", INDEX),
    ).toContain(`module.exports = {\n  // Ships`);
    expect(addTracingIncludes("export default {\n};\n", INDEX)).toContain("export default {\n  //");
  });

  it("gives up rather than merge into an existing outputFileTracingIncludes", () => {
    const source = `const nextConfig = {\n  outputFileTracingIncludes: { "/": ["./x"] },\n};\n`;
    expect(addTracingIncludes(source, INDEX)).toBeNull();
  });

  it("gives up on a config object it does not recognise", () => {
    expect(addTracingIncludes("export default withMdx(makeConfig());\n", INDEX)).toBeNull();
  });

  it("can write a whole config for sites that have none", () => {
    expect(newNextConfig(INDEX, true)).toContain('import type { NextConfig } from "next";');
    expect(newNextConfig(INDEX, false)).toContain(`["./${INDEX}"]`);
  });
});

describe("addIngestToBuild", () => {
  it("runs ingest before the existing build, keeping key order and indentation", () => {
    const pkg = `{\n    "name": "site",\n    "scripts": {\n        "dev": "next dev",\n        "build": "next build",\n        "start": "next start"\n    }\n}\n`;
    const result = addIngestToBuild(pkg);
    expect(JSON.parse(result).scripts).toEqual({
      dev: "next dev",
      build: "scratchrag ingest && next build",
      start: "next start",
    });
    expect(result).toContain('\n    "name": "site"');
    expect(addIngestToBuild(result)).toBe(result);
  });

  it("adds a build script when there is none", () => {
    expect(JSON.parse(addIngestToBuild(`{ "name": "site" }`)).scripts.build).toBe(
      "scratchrag ingest && next build",
    );
  });
});

describe("ignoresEnvLocal", () => {
  it("recognises the usual patterns", () => {
    for (const line of [".env*", ".env.local", "/.env*.local", "*.local"]) {
      expect(ignoresEnvLocal(`node_modules\n${line}\n`)).toBe(true);
    }
    expect(ignoresEnvLocal("node_modules\n.env\n")).toBe(false);
  });
});
