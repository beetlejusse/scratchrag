// Tests for the document readers. Every fixture is built here: a tiny ZIP writer makes the
// Word, PowerPoint, Excel and OpenDocument files that a developer, a designer, a data
// scientist, an academic, a speaker or a teacher might link from a portfolio; a tiny PDF
// writer makes PDFs with known text and links; RTF comes as Word and TextEdit write it.
// The ZIP reader is also tested on corrupt, encrypted, ZIP64 and zip-bomb archives.
import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  documentToText,
  documentTypeFromName,
  MAX_UNZIPPED_BYTES,
  officeToText,
  pdfToText,
  readZip,
  rtfToText,
  sniffDocument,
} from "../src/learn/documents";

// --- A tiny ZIP writer ---

interface ZipFile {
  name: string;
  data: string | Uint8Array;
  /** 0 stores the bytes as they are; 8 (the default) deflates them. */
  method?: number;
  /** The unpacked size the headers claim, for tests that need them to lie. */
  size?: number;
  /** General-purpose flags: 1 marks the entry as encrypted. */
  flags?: number;
}

interface ZipOptions {
  comment?: string;
  /** Write sizes and CRC after the data instead of in the local header, as streamers do. */
  dataDescriptor?: boolean;
}

function zip(files: ZipFile[], options: ZipOptions = {}): Uint8Array {
  const { comment = "", dataDescriptor = false } = options;
  const chunks: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.from(file.data);
    const method = file.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(file.name, "utf8");
    const crc = crc32(data);
    const size = file.size ?? data.length;
    const flags = (file.flags ?? 0) | 0x800 | (dataDescriptor ? 0x8 : 0); // 0x800: UTF-8 names

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(dataDescriptor ? 0 : crc, 14);
    local.writeUInt32LE(dataDescriptor ? 0 : packed.length, 18);
    local.writeUInt32LE(dataDescriptor ? 0 : size, 22);
    local.writeUInt16LE(name.length, 26);
    const descriptor = Buffer.alloc(dataDescriptor ? 16 : 0);
    if (dataDescriptor) {
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(packed.length, 8);
      descriptor.writeUInt32LE(size, 12);
    }

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(size, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);

    chunks.push(local, name, packed, descriptor);
    directory.push(entry, name);
    offset += local.length + name.length + packed.length + descriptor.length;
  }
  const centralDirectory = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  const commentBytes = Buffer.from(comment, "latin1");
  end.writeUInt16LE(commentBytes.length, 20);
  return new Uint8Array(Buffer.concat([...chunks, centralDirectory, end, commentBytes]));
}

/**
 * Add a ZIP64 end record and its locator before the end record, as some writers always do,
 * even when every size and count fits in 32 bits. The archive must have no comment.
 */
function withZip64EndRecords(archive: Uint8Array): Uint8Array {
  const bytes = Buffer.from(archive);
  const endAt = bytes.length - 22;
  const count = BigInt(bytes.readUInt16LE(endAt + 10));
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4); // the size of the rest of the record
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(count, 24);
  record.writeBigUInt64LE(count, 32);
  record.writeBigUInt64LE(BigInt(bytes.readUInt32LE(endAt + 12)), 40); // directory size
  record.writeBigUInt64LE(BigInt(bytes.readUInt32LE(endAt + 16)), 48); // directory offset
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(endAt), 8); // where the ZIP64 end record starts
  locator.writeUInt32LE(1, 16);
  const parts = [bytes.subarray(0, endAt), record, locator, bytes.subarray(endAt)];
  return new Uint8Array(Buffer.concat(parts));
}

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

/** Run `fn` and say how long it took, for tests that hostile input must not slow down. */
function timed<T>(fn: () => T): { result: T; ms: number } {
  const start = performance.now();
  const result = fn();
  return { result, ms: performance.now() - start };
}

// --- Office fixtures ---

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const R_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const MC_NS = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const W_NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ${R_NS} ${MC_NS}`;

/** A relationships part: external links get TargetMode="External". */
function rels(targets: Record<string, string>): string {
  const items = Object.entries(targets).map(([id, target]) => {
    const external = /^(https?|mailto):/.test(target);
    const type = `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${external ? "hyperlink" : "part"}`;
    const mode = external ? ' TargetMode="External"' : "";
    return `<Relationship Id="${id}" Type="${type}" Target="${target}"${mode}/>`;
  });
  return `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join("")}</Relationships>`;
}

const CONTENT_TYPES = {
  name: "[Content_Types].xml",
  data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
};

/** A Word run and paragraph. */
const run = (value: string) =>
  `<w:r><w:rPr><w:lang w:val="en-GB"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
const para = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`;

function docx(body: string, more: ZipFile[] = [], method = 8): Uint8Array {
  const document = `${XML}<w:document ${W_NS}><w:body>${body}<w:sectPr/></w:body></w:document>`;
  const files = [
    CONTENT_TYPES,
    { name: "_rels/.rels", data: rels({ rId1: "word/document.xml" }) },
    { name: "word/document.xml", data: document },
    ...more,
  ];
  return zip(files.map((file) => ({ method, ...file })));
}

const A_NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ${R_NS} ${MC_NS}`;
const slideRun = (value: string) => `<a:r><a:rPr lang="en-US" dirty="0"/><a:t>${value}</a:t></a:r>`;
const slidePara = (...runs: string[]) => `<a:p>${runs.join("")}</a:p>`;
const textShape = (...paragraphs: string[]) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text 1"/></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs.join("")}</p:txBody></p:sp>`;
const slide = (...shapes: string[]) =>
  `${XML}<p:sld ${A_NS}><p:cSld><p:spTree>${shapes.join("")}</p:spTree></p:cSld></p:sld>`;

const SHEET_NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ${R_NS}`;

const ODF_NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/"',
  'office:version="1.3"',
].join(" ");

/**
 * An OpenDocument file: the mimetype entry comes first and stored, as the format asks.
 * `styles` goes inside styles.xml, where page headers and footers live.
 */
function openDocument(
  kind: "text" | "presentation" | "spreadsheet",
  body: string,
  styles = "",
): Uint8Array {
  return zip([
    { name: "mimetype", data: `application/vnd.oasis.opendocument.${kind}`, method: 0 },
    { name: "META-INF/manifest.xml", data: `${XML}<manifest:manifest/>` },
    {
      name: "styles.xml",
      data: `${XML}<office:document-styles ${ODF_NS}>${styles}</office:document-styles>`,
    },
    {
      name: "content.xml",
      data: `${XML}<office:document-content ${ODF_NS}><office:automatic-styles/><office:body>${body}</office:body></office:document-content>`,
    },
  ]);
}

// --- A tiny PDF writer ---

interface PdfPage {
  lines: string[];
  links?: string[];
}

/** Escape a PDF string literal: (text with \( \) \\ escaped). */
const pdfString = (value: string) => value.replace(/[\\()]/g, (char) => `\\${char}`);

/** A minimal PDF: one Helvetica line per entry, link annotations, and a correct xref table. */
function pdf(pages: PdfPage[]): Uint8Array {
  // Objects 1 and 2 are the catalog and the page tree; 3 is the font.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const kids: string[] = [];
  for (const page of pages) {
    const content = page.lines
      .map((line, i) => `BT /F1 12 Tf 72 ${720 - i * 18} Td (${pdfString(line)}) Tj ET`)
      .join("\n");
    const contentId = objects.push(
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
    const annotIds = (page.links ?? []).map((url, i) =>
      objects.push(
        `<< /Type /Annot /Subtype /Link /Rect [72 ${600 - i * 20} 300 ${615 - i * 20}] /Border [0 0 0] /A << /S /URI /URI (${pdfString(url)}) >> >>`,
      ),
    );
    const annots = annotIds.map((id) => `${id} 0 R`).join(" ");
    const pageId = objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R /Annots [${annots}] >>`,
    );
    kids.push(`${pageId} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [i, body] of objects.entries()) {
    offsets.push(out.length); // ASCII only, so string offsets are byte offsets
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

// --- Tests ---

describe("readZip", () => {
  it("reads stored and deflated entries, UTF-8 names and a comment, and skips folders", () => {
    const archive = zip(
      [
        { name: "docs/", data: "", method: 0 },
        { name: "docs/readme.txt", data: "Hello from a stored entry", method: 0 },
        { name: "docs/résumé.txt", data: "Héllo from a deflated entry ".repeat(50) },
        { name: "empty.txt", data: "" },
      ],
      { comment: "made by a tiny writer" },
    );
    const files = readZip(archive);
    expect([...files.keys()]).toEqual(["docs/readme.txt", "docs/résumé.txt", "empty.txt"]);
    expect(text(files.get("docs/readme.txt"))).toBe("Hello from a stored entry");
    expect(text(files.get("docs/résumé.txt"))).toBe("Héllo from a deflated entry ".repeat(50));
    expect(files.get("empty.txt")).toEqual(new Uint8Array(0));
  });

  it("accepts Windows backslashes in names, as .NET Framework's ZipFile writes them", () => {
    const archive = zip([
      {
        name: "word\\document.xml",
        data: `<w:document ${W_NS}><w:body>${para(run("Hi"))}</w:body></w:document>`,
      },
      { name: "_rels\\", data: "", method: 0 },
    ]);
    expect([...readZip(archive).keys()]).toEqual(["word/document.xml"]);
    expect(sniffDocument(archive)).toBe("docx");
    expect(officeToText(archive, "docx")).toBe("Hi");
  });

  it("uses the central directory sizes when they follow the data (data descriptors)", () => {
    const archive = zip([{ name: "a.xml", data: "<a>streamed</a>" }], { dataDescriptor: true });
    expect(text(readZip(archive).get("a.xml"))).toBe("<a>streamed</a>");
  });

  it("is not fooled by an end-of-directory signature inside the comment", () => {
    const fake = `PK\x05\x06${"\0".repeat(18)}`;
    const archive = zip([{ name: "a.txt", data: "real" }], { comment: fake });
    expect(text(readZip(archive).get("a.txt"))).toBe("real");
  });

  it("returns copies that do not change with the archive bytes", () => {
    const archive = zip([{ name: "a.txt", data: "stored", method: 0 }]);
    const files = readZip(archive);
    archive.fill(0);
    expect(text(files.get("a.txt"))).toBe("stored");
  });

  it("rejects what is not a ZIP archive, or is cut short", () => {
    expect(() => readZip(new TextEncoder().encode("<html>Not found</html>"))).toThrow(
      /Not a ZIP archive/,
    );
    expect(() => readZip(new Uint8Array(0))).toThrow(/Not a ZIP archive/);
    const archive = zip([{ name: "a.txt", data: "x".repeat(500) }]);
    expect(() => readZip(archive.subarray(0, archive.length - 30))).toThrow(/Not a ZIP archive/);
  });

  it("rejects corrupt entries: damaged data, a wrong checksum, a missing local header", () => {
    const damaged = zip([{ name: "a.txt", data: "some text that deflates ".repeat(20) }]);
    damaged[40] = (damaged[40] ?? 0) ^ 0xff; // inside the deflated data
    expect(() => readZip(damaged)).toThrow(/ZIP entry "a.txt" is corrupt/);

    const stored = zip([{ name: "a.txt", data: "stored text", method: 0 }]);
    stored[30 + "a.txt".length] = "S".charCodeAt(0); // "stored" -> "Stored": CRC no longer matches
    expect(() => readZip(stored)).toThrow(/checksum/);

    const shifted = zip([{ name: "a.txt", data: "x" }]);
    shifted[0] = 0; // the local header signature
    expect(() => readZip(shifted)).toThrow(/local header/);
  });

  it("rejects encrypted entries, other compression methods and ZIP64", () => {
    expect(() => readZip(zip([{ name: "secret.xml", data: "x", flags: 1 }]))).toThrow(
      /"secret.xml" is encrypted/,
    );
    expect(() => readZip(zip([{ name: "a.xml", data: "x", method: 12 }]))).toThrow(
      /compression method 12/,
    );
    expect(() => readZip(zip([{ name: "big.bin", data: "x", size: 0xffffffff }]))).toThrow(/ZIP64/);
    const many = zip([{ name: "a.txt", data: "x" }]);
    const end = many.length - 22;
    many[end + 10] = 0xff; // the total entry count: 0xffff means "see the ZIP64 record"
    many[end + 11] = 0xff;
    expect(() => readZip(many)).toThrow(/ZIP64/);
  });

  it("refuses an archive that claims to unpack to more than 50 MB", () => {
    expect(MAX_UNZIPPED_BYTES).toBe(50 * 1024 * 1024);
    const claims = zip([{ name: "word/document.xml", data: "<w:document/>", size: 60 * 2 ** 20 }]);
    expect(() => readZip(claims)).toThrow(/more than 50 MB/);
  });

  it("stops a zip bomb whose entries really add up to more than 50 MB", () => {
    const zeros = new Uint8Array(26 * 2 ** 20); // deflates to about 26 KB
    const bomb = zip([
      { name: "a.bin", data: zeros },
      { name: "b.bin", data: zeros },
    ]);
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => readZip(bomb)).toThrow(/more than 50 MB/);
  });

  it("never inflates more than an entry's header says, so a lying header cannot bomb", () => {
    const liar = zip([{ name: "a.bin", data: new Uint8Array(10 * 2 ** 20), size: 1000 }]);
    expect(() => readZip(liar)).toThrow(/ZIP entry "a.bin" is corrupt/);
  });

  it("reads an archive whose writer added ZIP64 end records it did not need", () => {
    const archive = withZip64EndRecords(zip([{ name: "word/document.xml", data: "<w:p/>" }]));
    expect(text(readZip(archive).get("word/document.xml"))).toBe("<w:p/>");
    expect(sniffDocument(archive)).toBe("docx");
  });
});

describe("officeToText: Word", () => {
  // A developer's resume made in Word: name and contact in the page header, a heading with
  // tab stops, tabs and line breaks, a deleted revision, links, a text box, a table, a
  // field, a page footer and a footnote.
  const resume = docx(
    [
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:tabs><w:tab w:val="right" w:pos="9026"/></w:tabs></w:pPr>',
      `${run("Experience")}</w:p>`,
      para(run("Senior Engineer, Tidewatch"), "<w:r><w:tab/></w:r>", run("2021 &#8211; Present")),
      para(
        run("Built the tide API in Go &amp; Postgres"),
        "<w:r><w:br/></w:r>",
        run("Led a team of 4"),
        '<w:r><w:footnoteReference w:id="1"/></w:r>',
      ),
      "<w:p/><w:p></w:p>",
      para(
        run("Speaks Portuguese"),
        '<w:del w:id="3" w:author="Ada"><w:r><w:delText> and Klingon</w:delText></w:r></w:del>',
        run("."),
      ),
      para(
        run("Code: "),
        '<w:hyperlink r:id="rId7" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>GitHub</w:t></w:r></w:hyperlink>',
        run(", site: "),
        '<w:hyperlink r:id="rId8"><w:r><w:t>adaquill.dev</w:t></w:r></w:hyperlink>',
        run(", "),
        '<w:fldSimple w:instr=" HYPERLINK &quot;https://www.linkedin.com/in/adaquill&quot; "><w:r><w:t>LinkedIn</w:t></w:r></w:fldSimple>',
      ),
      para(
        '<w:hyperlink w:anchor="_Projects"><w:r><w:t>See projects below</w:t></w:r></w:hyperlink>',
      ),
      para(
        '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent>',
        para(run("Open to freelance work")),
        "</w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><v:textbox><w:txbxContent>",
        para(run("Open to freelance work")),
        "</w:txbxContent></v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r>",
      ),
      "<w:tbl><w:tblPr/><w:tr>",
      `<w:tc>${para(run("Languages"))}</w:tc><w:tc>${para(run("Go, TypeScript, SQL"))}</w:tc>`,
      "</w:tr></w:tbl>",
      para(
        run("Updated "),
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        '<w:r><w:instrText xml:space="preserve"> DATE \\@ "yyyy" </w:instrText></w:r>',
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
        run("2024"),
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      ),
    ].join("\n"),
    [
      {
        name: "word/_rels/document.xml.rels",
        data: rels({
          rId1: "styles.xml",
          rId7: "https://github.com/adaquill",
          rId8: "https://www.adaquill.dev/",
        }),
      },
      {
        name: "word/header1.xml",
        data: `<w:hdr ${W_NS}>${para(run("Ada Quill"))}${para(run("ada@quill.dev · Lisbon, Portugal"))}</w:hdr>`,
      },
      {
        // The first-page header repeats the default one.
        name: "word/header2.xml",
        data: `<w:hdr ${W_NS}>${para(run("Ada Quill"))}${para(run("ada@quill.dev · Lisbon, Portugal"))}</w:hdr>`,
      },
      {
        name: "word/footer1.xml",
        data: `<w:ftr ${W_NS}><w:p>${run("Page ")}<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`,
      },
      {
        name: "word/footnotes.xml",
        data: [
          `<w:footnotes ${W_NS}>`,
          '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>',
          `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run(" Open-sourced in 2023.")}</w:p></w:footnote>`,
          "</w:footnotes>",
        ].join(""),
      },
      { name: "word/media/image1.png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    ],
  );

  it("reads a resume: headers, paragraphs, tabs, breaks, links, text boxes, tables, notes", () => {
    expect(officeToText(resume, "docx")).toBe(
      [
        "Ada Quill",
        "ada@quill.dev · Lisbon, Portugal",
        "",
        "Experience",
        "Senior Engineer, Tidewatch\t2021 – Present",
        "Built the tide API in Go & Postgres",
        "Led a team of 4",
        "",
        "Speaks Portuguese.",
        "Code: GitHub (https://github.com/adaquill), site: adaquill.dev, LinkedIn (https://www.linkedin.com/in/adaquill)",
        "See projects below",
        "Open to freelance work",
        "",
        "Languages",
        "Go, TypeScript, SQL",
        "Updated 2024",
        "",
        "Page 1",
        "",
        "Open-sourced in 2023.",
      ].join("\n"),
    );
  });

  it("reads a Google Docs export with stored entries and an escaped link", () => {
    // A designer's CV exported from Google Docs: no header, spacing settings on every
    // paragraph, and a link whose query string is escaped in the relationships file.
    const cv = docx(
      [
        para('<w:pPr><w:spacing w:after="0" w:line="276"/></w:pPr>', run("Renée Okafor")),
        para(
          run("Talk: "),
          '<w:hyperlink r:id="rId3"><w:r><w:t>Designing for tides</w:t></w:r></w:hyperlink>',
        ),
        para(
          run("Contact: "),
          '<w:hyperlink r:id="rId4"><w:r><w:t>email me</w:t></w:r></w:hyperlink>',
        ),
      ].join(""),
      [
        {
          name: "word/_rels/document.xml.rels",
          data: rels({
            rId3: "https://talks.example.com/watch?id=7&amp;lang=en",
            rId4: "mailto:renee@okafor.design",
          }),
        },
      ],
      0,
    );
    expect(officeToText(cv, "docx")).toBe(
      [
        "Renée Okafor",
        "Talk: Designing for tides (https://talks.example.com/watch?id=7&lang=en)",
        "Contact: email me (mailto:renee@okafor.design)",
      ].join("\n"),
    );
  });

  it("does not unpack pictures, and explains what is missing or broken", () => {
    // The picture's header lies about its size: reading it would fail.
    const broken = { name: "word/media/photo.jpg", data: "not really a jpeg", size: 3 };
    const withPhoto = docx(para(run("Hello")), [broken]);
    expect(() => readZip(withPhoto)).toThrow(/photo.jpg/);
    expect(officeToText(withPhoto, "docx")).toBe("Hello");

    const notWord = zip([CONTENT_TYPES, { name: "xl/workbook.xml", data: "<workbook/>" }]);
    expect(() => officeToText(notWord, "docx")).toThrow(
      "Could not read the Word document: word/document.xml is missing",
    );
    expect(() => officeToText(pdf([{ lines: ["Hi"] }]), "docx")).toThrow(
      /Could not read the Word document: Not a ZIP archive/,
    );
  });

  it("reads broken XML in one pass: unclosed tags, comments and declarations", () => {
    // A scanner that searches to the end of the part from every "<" takes minutes on these.
    const junk = ["<w:t ".repeat(20_000), "<!--".repeat(50_000), "<?".repeat(50_000)];
    junk.push(`<${"w".repeat(40_000)}`); // one endless tag name
    for (const tail of junk) {
      const part = `<w:document ${W_NS}><w:body>${para(run("Still here"))}</w:body></w:document>${tail}`;
      const broken = zip([{ name: "word/document.xml", data: part }]);
      const { result, ms } = timed(() => officeToText(broken, "docx"));
      expect(result).toBe("Still here");
      expect(ms).toBeLessThan(1000);
    }
  });

  it("reads CDATA sections as text", () => {
    const cdata = docx(para("<w:r><w:t><![CDATA[Go < Rust & C]]></w:t></w:r>"));
    expect(officeToText(cdata, "docx")).toBe("Go < Rust & C");
  });

  it("leaves out text that tracked changes moved away from a place", () => {
    const moved = docx(
      [
        para(
          run("Skills"),
          '<w:moveFrom w:id="1" w:author="Ada"><w:r><w:t>: Go</w:t></w:r></w:moveFrom>',
        ),
        para('<w:moveTo w:id="2" w:author="Ada"><w:r><w:t>Go</w:t></w:r></w:moveTo>', run(", SQL")),
      ].join(""),
    );
    expect(officeToText(moved, "docx")).toBe("Skills\nGo, SQL");
  });

  it("gives a link's address once, and stays fast with thousands of links", () => {
    const github = '<w:hyperlink r:id="rId1"><w:r><w:t>GitHub</w:t></w:r></w:hyperlink>';
    const twice = docx(para(run("Code on "), github), [
      { name: "word/_rels/document.xml.rels", data: rels({ rId1: "https://github.com/ada" }) },
    ]);
    const again = docx(para(run("Code on "), github) + para(run("Again: "), github), [
      { name: "word/_rels/document.xml.rels", data: rels({ rId1: "https://github.com/ada" }) },
    ]);
    expect(officeToText(twice, "docx")).toBe("Code on GitHub (https://github.com/ada)");
    expect(officeToText(again, "docx")).toBe(
      "Code on GitHub (https://github.com/ada)\nAgain: GitHub",
    );

    // A long publication list: every paragraph links to its own paper.
    const count = 20_000;
    const papers = Array.from({ length: count }, (_, i) =>
      para(
        run(`Paper ${i} on tides and sailing. `),
        `<w:hyperlink r:id="rId${i}"><w:r><w:t>Read it</w:t></w:r></w:hyperlink>`,
      ),
    );
    const targets = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`rId${i}`, `https://papers.example.org/${i}`]),
    );
    const list = docx(papers.join(""), [
      { name: "word/_rels/document.xml.rels", data: rels(targets) },
    ]);
    const { result, ms } = timed(() => officeToText(list, "docx"));
    expect(result.split("\n")[count - 1]).toBe(
      `Paper ${count - 1} on tides and sailing. Read it (https://papers.example.org/${count - 1})`,
    );
    expect(ms).toBeLessThan(2000);
  });

  it("reads links that Word wrote as fields (fldChar and instrText)", () => {
    const field = (instructions: string[], label: string) =>
      [
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        ...instructions.map(
          (part) => `<w:r><w:instrText xml:space="preserve">${part}</w:instrText></w:r>`,
        ),
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
        run(label),
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      ].join("");
    const fields = docx(
      [
        // The instruction may be split over several runs.
        para(
          run("Code: "),
          field([' HYPERLINK "https://github.com/', 'adaquill" \\o "My code" '], "GitHub"),
          run("."),
        ),
        para(run("Site: "), field([' HYPERLINK "https://adaquill.dev/" '], "adaquill.dev")),
        para(field([' HYPERLINK \\l "_Projects" '], "Projects below")),
        para(run("Printed "), field([' DATE \\@ "yyyy" '], "2024")),
      ].join(""),
    );
    expect(officeToText(fields, "docx")).toBe(
      [
        "Code: GitHub (https://github.com/adaquill).",
        "Site: adaquill.dev",
        "Projects below",
        "Printed 2024",
      ].join("\n"),
    );
  });
});

describe("officeToText: PowerPoint", () => {
  // A designer's portfolio deck: slide files out of presentation order, a hidden-from-the-
  // deck orphan slide, a picture-only slide, a table, tab stops, speaker notes, a picture.
  const deck = zip([
    CONTENT_TYPES,
    {
      name: "ppt/presentation.xml",
      data: `${XML}<p:presentation ${A_NS}><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId4"/><p:sldId id="259" r:id="rId5"/></p:sldIdLst></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: rels({
        rId1: "slideMasters/slideMaster1.xml",
        rId2: "slides/slide1.xml",
        rId3: "slides/slide2.xml",
        rId4: "slides/slide3.xml",
        rId5: "/ppt/slides/slide4.xml",
      }),
    },
    {
      name: "ppt/slides/slide1.xml",
      data: slide(
        textShape(
          slidePara(
            '<a:pPr><a:tabLst><a:tab pos="914400" algn="l"/></a:tabLst></a:pPr>',
            slideRun("Café ordering app"),
          ),
          slidePara(slideRun("Research, wireframes &amp; prototypes")),
        ),
        '<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr h="370840">',
        `<a:tc><a:txBody><a:bodyPr/>${slidePara(slideRun("Role"))}</a:txBody></a:tc>`,
        `<a:tc><a:txBody><a:bodyPr/>${slidePara(slideRun("Lead designer"))}</a:txBody></a:tc>`,
        "</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>",
      ),
    },
    {
      name: "ppt/slides/slide2.xml",
      data: slide(
        textShape(
          slidePara(slideRun("Renée Okafor — Product Designer")),
          slidePara(slideRun("Lisbon"), "<a:br/>", slideRun("Available from May 2025")),
        ),
      ),
    },
    {
      name: "ppt/slides/slide3.xml",
      data: slide('<p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic>'),
    },
    { name: "ppt/slides/slide4.xml", data: slide(textShape(slidePara(slideRun("Thank you")))) },
    { name: "ppt/slides/slide9.xml", data: slide(textShape(slidePara(slideRun("Draft")))) },
    {
      name: "ppt/notesSlides/notesSlide1.xml",
      data: slide(textShape(slidePara(slideRun("Mention the 40% conversion lift")))),
    },
    { name: "ppt/media/image1.png", data: "fake picture", size: 1 },
  ]);

  it("reads slides in presentation order under --- slide N --- lines", () => {
    expect(officeToText(deck, "pptx")).toBe(
      [
        "--- slide 1 ---",
        "Renée Okafor — Product Designer",
        "Lisbon",
        "Available from May 2025",
        "",
        "--- slide 2 ---",
        "Café ordering app",
        "Research, wireframes & prototypes",
        "Role",
        "Lead designer",
        "",
        "--- slide 4 ---",
        "Thank you",
      ].join("\n"),
    );
  });

  it("falls back to numeric order (slide2 before slide10) without a presentation part", () => {
    const loose = zip([
      { name: "ppt/slides/slide10.xml", data: slide(textShape(slidePara(slideRun("Ten")))) },
      { name: "ppt/slides/slide2.xml", data: slide(textShape(slidePara(slideRun("Two")))) },
      { name: "ppt/slides/slide1.xml", data: slide(textShape(slidePara(slideRun("One")))) },
    ]);
    expect(officeToText(loose, "pptx")).toBe(
      "--- slide 1 ---\nOne\n\n--- slide 2 ---\nTwo\n\n--- slide 3 ---\nTen",
    );
    expect(() => officeToText(zip([CONTENT_TYPES]), "pptx")).toThrow(
      "Could not read the PowerPoint file: ppt/presentation.xml is missing",
    );
  });

  it("lists the web links on a slide that its text does not show", () => {
    // A linked run, a run whose text is the address, a linked logo picture, a jump to
    // another slide, and a slide with nothing but a linked picture.
    const linked = (id: string, value: string) =>
      `<a:r><a:rPr lang="en-US"><a:hlinkClick r:id="${id}"/></a:rPr><a:t>${value}</a:t></a:r>`;
    const logo = (id: string) =>
      `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Logo"><a:hlinkClick r:id="${id}"/></p:cNvPr></p:nvPicPr></p:pic>`;
    const deck = zip([
      {
        name: "ppt/slides/slide1.xml",
        data: slide(
          textShape(
            slidePara(linked("rId2", "GitHub"), slideRun(" and "), linked("rId3", "ada.dev")),
          ),
          logo("rId4"),
          '<p:sp><p:nvSpPr><p:cNvPr id="5" name="Next"><a:hlinkClick r:id="rId5" action="ppaction://hlinksldjump"/></p:cNvPr></p:nvSpPr></p:sp>',
        ),
      },
      {
        name: "ppt/slides/_rels/slide1.xml.rels",
        data: rels({
          rId2: "https://github.com/adaquill",
          rId3: "https://ada.dev/",
          rId4: "https://www.linkedin.com/in/adaquill",
          rId5: "slide2.xml",
        }),
      },
      { name: "ppt/slides/slide2.xml", data: slide(logo("rId1")) },
      {
        name: "ppt/slides/_rels/slide2.xml.rels",
        data: rels({ rId1: "mailto:ada@quill.dev" }),
      },
    ]);
    expect(officeToText(deck, "pptx")).toBe(
      [
        "--- slide 1 ---",
        "GitHub and ada.dev",
        "Links: https://github.com/adaquill https://www.linkedin.com/in/adaquill",
        "",
        "--- slide 2 ---",
        "Links: mailto:ada@quill.dev",
      ].join("\n"),
    );
  });
});

describe("officeToText: Excel", () => {
  // A data scientist's workbook of projects and certifications: sheets listed out of file
  // order, shared rich text with a phonetic guide, inline strings, formulas, booleans,
  // errors, sparse columns, and dates in built-in and custom formats.
  const workbook = zip([
    CONTENT_TYPES,
    {
      name: "xl/workbook.xml",
      data: `${XML}<workbook ${SHEET_NS}><workbookPr defaultThemeVersion="164011"/><sheets><sheet name="Projects" sheetId="1" r:id="rId1"/><sheet name="Certifications" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: rels({
        rId1: "worksheets/sheet2.xml",
        rId2: "/xl/worksheets/sheet1.xml",
        rId3: "sharedStrings.xml",
      }),
    },
    {
      name: "xl/sharedStrings.xml",
      data: [
        `${XML}<sst ${SHEET_NS} count="7" uniqueCount="7">`,
        "<si><t>Project</t></si><si><t>Year</t></si><si><t>Stack</t></si>",
        '<si><r><t xml:space="preserve">Churn </t></r><r><rPr><b/></rPr><t>model</t></r></si>',
        '<si><t>Tokyo tide</t><rPh sb="0" eb="5"><t>トウキョウ</t></rPh></si>',
        "<si><t>AWS ML Specialty</t></si>",
        "<si><t>Line one\nLine two</t></si>",
        "</sst>",
      ].join(""),
    },
    {
      name: "xl/styles.xml",
      data: [
        `${XML}<styleSheet ${SHEET_NS}>`,
        '<numFmts count="2"><numFmt numFmtId="164" formatCode="mmm\\ yyyy"/>',
        '<numFmt numFmtId="165" formatCode="[$-409]h:mm\\ AM/PM;@"/></numFmts>',
        '<cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs>',
        '<cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/>',
        '<xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="2"/><xf numFmtId="165"/></cellXfs>',
        "</styleSheet>",
      ].join(""),
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: [
        `${XML}<worksheet ${SHEET_NS}><sheetData>`,
        '<row r="1"><c r="A1" t="s"><v>5</v></c><c r="B1" s="1"><v>45123</v></c>',
        '<c r="C1" s="2"><v>44927</v></c><c r="D1" s="3"><v>0.5</v></c><c r="E1" s="4"><v>0.75</v></c></row>',
        "</sheetData></worksheet>",
      ].join(""),
    },
    {
      name: "xl/worksheets/sheet2.xml",
      data: [
        `${XML}<worksheet ${SHEET_NS}><dimension ref="A1:E5"/><sheetData>`,
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>',
        '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>2022</v></c>',
        '<c r="C2" t="inlineStr"><is><t>Python, scikit-learn</t></is></c></row>',
        '<row r="3"><c r="A3" t="s"><v>4</v></c><c r="C3" t="str"><f>CONCAT("Py","Torch")</f><v>PyTorch</v></c>',
        '<c r="E3" t="b"><v>1</v></c></row>',
        '<row r="4"/>',
        '<row r="5"><c r="B5" t="e"><v>#N/A</v></c><c r="C5" t="s"><v>6</v></c></row>',
        "</sheetData></worksheet>",
      ].join(""),
    },
  ]);

  it("reads each sheet's rows as tab-separated lines, in workbook order", () => {
    expect(officeToText(workbook, "xlsx")).toBe(
      [
        "--- sheet Projects ---",
        "Project\tYear\tStack",
        "Churn model\t2022\tPython, scikit-learn",
        "Tokyo tide\t\tPyTorch\t\tTRUE",
        "\t#N/A\tLine one Line two",
        "",
        "--- sheet Certifications ---",
        "AWS ML Specialty\t2023-07-16\t2023-01-01\t0.5\t0.75",
      ].join("\n"),
    );
  });

  it("reads prefixed SpreadsheetML (<x:row>) and the 1904 date system", () => {
    const X_NS = 'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const generated = zip([
      {
        name: "xl/workbook.xml",
        data: `<x:workbook ${X_NS} ${R_NS}><x:workbookPr date1904="1"/><x:sheets><x:sheet name="Data" sheetId="1" r:id="rId9"/></x:sheets></x:workbook>`,
      },
      {
        name: "xl/styles.xml",
        data: `<x:styleSheet ${X_NS}><x:cellXfs><x:xf numFmtId="0"/><x:xf numFmtId="14"/></x:cellXfs></x:styleSheet>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<x:worksheet ${X_NS}><x:sheetData><x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>Joined</x:t></x:is></x:c><x:c r="B1" s="1"><x:v>43461</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
      },
    ]);
    // No relationships part: the sheet is found by its file name and named by number.
    expect(officeToText(generated, "xlsx")).toBe("--- sheet 1 ---\nJoined\t2022-12-28");
  });

  /** A one-sheet workbook with these shared strings, styles and cells. */
  const oneSheet = (shared: string, styles: string, cells: string) =>
    zip([
      {
        name: "xl/workbook.xml",
        data: `<workbook ${SHEET_NS}><sheets><sheet name="Contacts" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      { name: "xl/_rels/workbook.xml.rels", data: rels({ rId1: "worksheets/sheet1.xml" }) },
      { name: "xl/sharedStrings.xml", data: `<sst ${SHEET_NS}>${shared}</sst>` },
      { name: "xl/styles.xml", data: `<styleSheet ${SHEET_NS}>${styles}</styleSheet>` },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<worksheet ${SHEET_NS}><sheetData><row r="1">${cells}</row></sheetData></worksheet>`,
      },
    ]);

  it("keeps numbers that cannot be dates, empty shared cells and escaped characters", () => {
    // A whole column formatted as dates, with a phone number and a negative number in it;
    // a string cell without a value; Excel's _xHHHH_ escapes for characters XML cannot hold.
    const book = oneSheet(
      "<si><t>Phone</t></si><si><t>Line one_x000D_\nLine two, _x005F_x0041_</t></si>",
      '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>',
      [
        '<c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>5551234567</v></c>',
        '<c r="C1" s="1"><v>-3</v></c><c r="D1" t="s"/><c r="E1" t="s"><v>1</v></c>',
        '<c r="F1" t="str"><v>Tab_x0009_here</v></c><c r="G1" s="1"><v>45123</v></c>',
      ].join(""),
    );
    expect(officeToText(book, "xlsx")).toBe(
      "--- sheet Contacts ---\nPhone\t5551234567\t-3\t\tLine one Line two, _x0041_\tTab here\t2023-07-16",
    );
  });

  it("reads hostile attributes and number formats in linear time", () => {
    const hostile = oneSheet(
      "",
      `<numFmts><numFmt numFmtId="164" formatCode="${"[".repeat(80_000)}"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>`,
      `<c ${"a".repeat(40_000)}><v>7</v></c><c r="B1" s="1"><v>8</v></c>`,
    );
    const { result, ms } = timed(() => officeToText(hostile, "xlsx"));
    expect(result).toBe("--- sheet Contacts ---\n7\t8");
    expect(ms).toBeLessThan(1000);
  });
});

describe("officeToText: OpenDocument", () => {
  it("reads an academic CV (odt): headings, spacing, links, notes, tables, entities", () => {
    const cv = openDocument(
      "text",
      `<office:text>
        <text:tracked-changes><text:changed-region text:id="c1"><text:deletion>
          <office:change-info><dc:creator>Mira</dc:creator></office:change-info>
          <text:p>Old title</text:p>
        </text:deletion></text:changed-region></text:tracked-changes>
        <text:table-of-content text:name="Contents"><text:index-body>
          <text:p>Publications<text:tab/>3</text:p>
        </text:index-body></text:table-of-content>
        <text:h text:outline-level="1">Dr. Mira Castell</text:h>
        <text:p text:style-name="P1">Lecturer in
          computational   linguistics</text:p>
        <text:p>Office:<text:tab/>Room 4.12<text:line-break/>Phone<text:s text:c="3"/>ext. 221</text:p>
        <text:p>Homepage: <text:a xlink:type="simple" xlink:href="https://mira.example.org/">mira.example.org</text:a>, code on <text:a xlink:href="https://gitlab.com/mcastell">GitLab</text:a>, <text:a xlink:href="#Publications">publications below</text:a>.</text:p>
        <text:list><text:list-item><text:p>PhD, University of Leeds, 2016<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Thesis on Basque morphology.</text:p></text:note-body></text:note></text:p></text:list-item></text:list>
        <text:p>Reviewed by<office:annotation><dc:creator>Editor</dc:creator><text:p>check this</text:p></office:annotation> three peers.</text:p>
        <text:soft-page-break/>
        <table:table table:name="Grants"><table:table-column/><table:table-row>
          <table:table-cell office:value-type="string"><text:p>ERC Starting Grant</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="2021"><text:p>2021</text:p></table:table-cell>
        </table:table-row></table:table>
        <text:p>Caf&#233; &amp; <text:span text:style-name="T1">“quotes”</text:span> &#x2014; done</text:p>
        <text:p/>
      </office:text>`,
    );
    expect(officeToText(cv, "odt")).toBe(
      [
        "Dr. Mira Castell",
        "Lecturer in computational linguistics",
        "Office:\tRoom 4.12",
        "Phone   ext. 221",
        "Homepage: mira.example.org, code on GitLab (https://gitlab.com/mcastell), publications below.",
        "PhD, University of Leeds, 2016",
        "Reviewed by three peers.",
        "ERC Starting Grant",
        "2021",
        "Café & “quotes” — done",
        "",
        "Thesis on Basque morphology.",
      ].join("\n"),
    );
  });

  it("reads a speaker's list of talks (ods): repeated, merged and multi-line cells", () => {
    const talks = openDocument(
      "spreadsheet",
      `<office:spreadsheet>
        <table:table table:name="Talks">
          <table:table-column table:number-columns-repeated="3"/>
          <table:table-row>
            <table:table-cell office:value-type="string"><text:p>Talk</text:p></table:table-cell>
            <table:table-cell><text:p>Event</text:p></table:table-cell>
            <table:table-cell><text:p>Year</text:p></table:table-cell>
            <table:table-cell table:number-columns-repeated="1021"/>
          </table:table-row>
          <table:table-row>
            <table:table-cell><text:p>Tides at scale</text:p></table:table-cell>
            <table:table-cell><text:p>JSConf</text:p><text:p>Lisbon</text:p></table:table-cell>
            <table:table-cell office:value-type="float" office:value="2023"><text:p>2023</text:p></table:table-cell>
          </table:table-row>
          <table:table-row>
            <table:table-cell table:number-columns-repeated="2"/>
            <table:table-cell><text:p>2024</text:p><office:annotation><text:p>to confirm</text:p></office:annotation></table:table-cell>
          </table:table-row>
          <table:table-row table:number-rows-repeated="1048573"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>
        </table:table>
        <table:table table:name="Empty"><table:table-row table:number-rows-repeated="1048576"><table:table-cell table:number-columns-repeated="1024"/></table:table-row></table:table>
        <table:table table:name="Awards"><table:table-row>
          <table:table-cell table:number-columns-spanned="2"><text:p>Best talk</text:p></table:table-cell>
          <table:covered-table-cell/>
          <table:table-cell><text:p>2022</text:p></table:table-cell>
          <table:table-cell table:number-columns-repeated="3"><text:p>x</text:p></table:table-cell>
        </table:table-row></table:table>
      </office:spreadsheet>`,
    );
    expect(officeToText(talks, "ods")).toBe(
      [
        "--- sheet Talks ---",
        "Talk\tEvent\tYear",
        "Tides at scale\tJSConf Lisbon\t2023",
        "\t\t2024",
        "",
        "--- sheet Awards ---",
        "Best talk\t\t2022\tx\tx\tx",
      ].join("\n"),
    );
  });

  it("reads a teacher's slides (odp) without speaker notes, skipping empty pages", () => {
    const slides = openDocument(
      "presentation",
      `<office:presentation>
        <draw:page draw:name="page1">
          <draw:frame presentation:class="title"><draw:text-box><text:p>Teaching portfolio</text:p></draw:text-box></draw:frame>
          <draw:frame presentation:class="outline"><draw:text-box><text:list>
            <text:list-item><text:p>Intro to Python, 2019–2024</text:p></text:list-item>
            <text:list-item><text:p>Robotics club mentor</text:p></text:list-item>
          </text:list></draw:text-box></draw:frame>
          <presentation:notes><draw:frame><draw:text-box><text:p>Say hello first</text:p></draw:text-box></draw:frame></presentation:notes>
        </draw:page>
        <draw:page draw:name="page2"><draw:frame><draw:image xlink:href="Pictures/class.jpg"/></draw:frame></draw:page>
        <draw:page draw:name="page3"><draw:frame><draw:text-box><text:p>Student rating 4.8/5</text:p></draw:text-box></draw:frame></draw:page>
      </office:presentation>`,
    );
    expect(officeToText(slides, "odp")).toBe(
      [
        "--- slide 1 ---",
        "Teaching portfolio",
        "Intro to Python, 2019–2024",
        "Robotics club mentor",
        "",
        "--- slide 3 ---",
        "Student rating 4.8/5",
      ].join("\n"),
    );
  });

  it("reads page headers and footers (odt), which live in styles.xml", () => {
    const cv = openDocument(
      "text",
      "<office:text><text:p>Research interests: corpus linguistics</text:p></office:text>",
      [
        '<office:master-styles><style:master-page style:name="Standard">',
        "<style:header><text:p>Dr. Mira Castell · mira@example.org</text:p></style:header>",
        '<style:header-left style:display="false"><text:p>Hidden left header</text:p></style:header-left>',
        "<style:footer><text:p>Page <text:page-number>1</text:page-number></text:p></style:footer>",
        "</style:master-page></office:master-styles>",
      ].join(""),
    );
    expect(officeToText(cv, "odt")).toBe(
      [
        "Dr. Mira Castell · mira@example.org",
        "",
        "Research interests: corpus linguistics",
        "",
        "Page 1",
      ].join("\n"),
    );
  });

  it("explains a file without content.xml", () => {
    const empty = zip([{ name: "mimetype", data: "application/vnd.oasis.opendocument.text" }]);
    expect(() => officeToText(empty, "odt")).toThrow(
      "Could not read the OpenDocument text: content.xml is missing",
    );
  });
});

describe("rtfToText", () => {
  // In the String.raw fixtures below, \u followed by four digits is inserted as ${U}8212:
  // the test transform reads a literal 舒 as a JavaScript escape, even in String.raw.
  const U = "\\u";

  it("reads a resume saved as RTF by Word", () => {
    const resume = String.raw`{\rtf1\adeflang1025\ansi\ansicpg1252\uc1\adeff31507\deff0\stshfdbch31505
{\fonttbl{\f0\fbidi \froman\fcharset0\fprq2{\*\panose 02020603050405020304}Times New Roman;}{\f1\fswiss\fcharset0 Arial;}{\f2\fbidi \fnil\fcharset2\fprq2 Symbol;}}
{\colortbl;\red0\green0\blue0;\red5\green99\blue193;}
{\stylesheet{\ql \li0\ri0\widctlpar \f0\fs22 \snext0 Normal;}{\s1\ql \f1\fs32 \sbasedon0 \snext0 heading 1;}}
{\*\generator Microsoft Word 16.0;}{\info{\title Resume}{\author Ada Quill}{\creatim\yr2024\mo3\dy1\hr9\min5}}
{\*\themedata 504b030414000600080000002100e9de0fbfff0000001c020000130000005b436f6e74656e745f}
\pard\plain \s1\ql \f1\fs32 Ada Quill\par
\pard\plain \f0\fs22 Backend engineer \endash  Lisbon, Portugal\par
Caf\'e9 owner turned developer ${U}8212\'97 since 2019.\par
{\listtext\pard\plain \f2\fs22 \'b7\tab}Go, Postgres, Kubernetes\par
\trowd\cellx3000\cellx6000\pard\intbl Role\cell Years\cell\row
\trowd\cellx3000\cellx6000\pard\intbl Lead\cell 4\cell\row
\pard {\field{\*\fldinst {HYPERLINK "https://github.com/adaquill"}}{\fldrslt {\ul GitHub}}}\par
{\*\shppict{\pict{\*\picprop}\pngblip\picw100\pich100 89504e470d0a1a0a0000000d49484452}}{\nonshppict{\pict\wmetafile8 010009000003}}
{\pict\bin3 }ab secret picture bytes}
Braces \{ok\}, a backslash \\ and a\tab tab.\line Next line\par
Smile {\uc2\u-10179\'3f\'3f\u-8704\'3f\'3f} please\par
}`;
    expect(rtfToText(resume)).toBe(
      [
        "Ada Quill",
        "Backend engineer – Lisbon, Portugal",
        "Café owner turned developer — since 2019.",
        "·\tGo, Postgres, Kubernetes",
        "Role\tYears",
        "Lead\t4",
        "GitHub (https://github.com/adaquill)",
        "Braces {ok}, a backslash \\ and a\ttab.",
        "Next line",
        "Smile 😀 please",
      ].join("\n"),
    );
  });

  it("reads a note saved by TextEdit (backslash line breaks, \\uc0)", () => {
    const note = String.raw`{\rtf1\ansi\ansicpg1252\cocoartf2761
\cocoatextscaling0\cocoaplatform0{\fonttbl\f0\fswiss\fcharset0 Helvetica;\f1\fswiss\fcharset0 Helvetica-Bold;}
{\colortbl;\red255\green255\blue255;}
{\*\expandedcolortbl;;}
\paperw11900\paperh16840\margl1440\margr1440\vieww11520\viewh8400\viewkind0
\pard\tx720\tx1440\tx2160\pardirnatural\partightenfactor0

\f1\b\fs24 \cf0 Ren\'e9e Okafor\
\f0\b0 Product designer \uc0${U}8212  Lisbon\
\
{\field{\*\fldinst{HYPERLINK "https://dribbble.com/renee"}}{\fldrslt Dribbble}}\
Caf\'e9 ordering app, 2023}`;
    expect(rtfToText(note)).toBe(
      "Renée Okafor\nProduct designer — Lisbon\n\nDribbble (https://dribbble.com/renee)\nCafé ordering app, 2023",
    );
  });

  it("gives a field link's address after its text, unless the text shows it", () => {
    const links = String.raw`{\rtf1\ansi Code: {\field{\*\fldinst {HYPERLINK "https://github.com/adaquill" \\o "tip"}}{\fldrslt {\ul GitHub}}}, site: {\field{\*\fldinst HYPERLINK "https://adaquill.dev/"}{\fldrslt adaquill.dev}}, {\field{\*\fldinst HYPERLINK \\l "top"}{\fldrslt back to top}}, {\field{\*\fldinst PAGE}{\fldrslt 2}}\par}`;
    expect(rtfToText(links)).toBe(
      "Code: GitHub (https://github.com/adaquill), site: adaquill.dev, back to top, 2",
    );
  });

  it("skips no binary data for a negative \\bin length, instead of reading backwards", () => {
    expect(rtfToText(String.raw`{\rtf1 Hello \bin-5 world}`)).toBe("Hello world");
    // Going back past the start used to restart the reading at the same \bin, forever.
    expect(rtfToText(String.raw`{\rtf1 Hello \bin-1000000000 world}`)).toBe("Hello world");
  });

  it("decodes old Mac RTF (\\mac, code page 10000)", () => {
    expect(rtfToText(String.raw`{\rtf1\mac\ansicpg10000 Caf\'8e cr\'8fme}`)).toBe("Café crème");
    expect(rtfToText(String.raw`{\rtf1\mac Caf\'8e}`)).toBe("Café");
  });

  it("decodes bytes with the document's code page, double-byte ones included", () => {
    expect(rtfToText(String.raw`{\rtf1 \'93quoted\'94\par}`)).toBe("“quoted”");
    expect(
      rtfToText(String.raw`{\rtf1\ansi\ansicpg1251 \'cf\'f0\'e8\'e2\'e5\'f2, \'ec\'e8\'f0!\par}`),
    ).toBe("Привет, мир!");
    expect(rtfToText(String.raw`{\rtf1\ansi\ansicpg932 \'93\'8c\'8b\'9e\par}`)).toBe("東京");
    expect(rtfToText(String.raw`{\rtf1\ansi\ansicpg99999 caf\'e9}`)).toBe("café"); // unknown: 1252
  });
});

describe("pdfToText", () => {
  // A developer's two-page resume: a "GitHub" label linked to the profile, a site address
  // shown in the text and linked too, then a page of projects.
  const resume = () =>
    pdf([
      {
        lines: ["Ada Quill", "Backend engineer in Lisbon", "GitHub | adaquill.dev"],
        links: ["https://github.com/adaquill", "https://adaquill.dev/"],
      },
      { lines: ["Projects", "Tidewatch (2023): tide charts for sailors"] },
    ]);

  it("reads pages in order with a blank line between, listing links the text hides", async () => {
    expect(await pdfToText(resume())).toBe(
      [
        "Ada Quill",
        "Backend engineer in Lisbon",
        "GitHub | adaquill.dev",
        "Links: https://github.com/adaquill",
        "",
        "Projects",
        "Tidewatch (2023): tide charts for sailors",
      ].join("\n"),
    );
  });

  it("leaves the caller's bytes usable (PDF.js gets a copy)", async () => {
    const bytes = resume();
    const length = bytes.byteLength;
    await pdfToText(bytes);
    expect(bytes.byteLength).toBe(length);
    expect(await pdfToText(bytes)).toContain("Ada Quill");
  });

  it("gives empty text for a page without text, and keeps a lone link", async () => {
    expect(await pdfToText(pdf([{ lines: [] }]))).toBe("");
    expect(await pdfToText(pdf([{ lines: [], links: ["mailto:ada@quill.dev"] }]))).toBe(
      "Links: mailto:ada@quill.dev",
    );
  });

  it("wraps failures in a clear error", async () => {
    const broken = new TextEncoder().encode("%PDF-1.4\nthis is not really a PDF");
    await expect(pdfToText(broken)).rejects.toThrow(/^Could not read the PDF: /);
    await expect(pdfToText(new Uint8Array(0))).rejects.toThrow(/Could not read the PDF/);
  });
});

describe("sniffDocument", () => {
  it("recognises every type from its bytes", () => {
    expect(sniffDocument(pdf([{ lines: ["x"] }]))).toBe("pdf");
    expect(sniffDocument(docx(para(run("x"))))).toBe("docx");
    expect(sniffDocument(zip([{ name: "ppt/presentation.xml", data: "<p/>" }]))).toBe("pptx");
    expect(sniffDocument(zip([{ name: "xl/workbook.xml", data: "<w/>" }]))).toBe("xlsx");
    expect(sniffDocument(openDocument("text", ""))).toBe("odt");
    expect(sniffDocument(openDocument("presentation", ""))).toBe("odp");
    expect(sniffDocument(openDocument("spreadsheet", ""))).toBe("ods");
    expect(sniffDocument(new TextEncoder().encode("{\\rtf1\\ansi Hello}"))).toBe("rtf");
  });

  it("allows junk before %PDF- and a BOM before {\\rtf", () => {
    const junk = new Uint8Array([
      ...new TextEncoder().encode("garbage\r\n"),
      ...pdf([{ lines: [] }]),
    ]);
    expect(sniffDocument(junk)).toBe("pdf");
    expect(sniffDocument(new TextEncoder().encode("﻿{\\rtf1 Hi}"))).toBe("rtf");
  });

  it("returns null for anything else", () => {
    // Google Drive's "can't scan this file for viruses" page, where a PDF was expected.
    const page = "<!DOCTYPE html><html><head><title>Google Drive - Virus scan warning</title>";
    expect(sniffDocument(new TextEncoder().encode(page))).toBeNull();
    expect(sniffDocument(new TextEncoder().encode("<p>About %PDF-1.7 files</p>"))).toBeNull();
    expect(sniffDocument(new TextEncoder().encode("Just some notes"))).toBeNull();
    expect(sniffDocument(new Uint8Array(0))).toBeNull();
    expect(sniffDocument(zip([{ name: "theme/style.css", data: "body{}" }]))).toBeNull();
    const epub = zip([{ name: "mimetype", data: "application/epub+zip", method: 0 }]);
    expect(sniffDocument(epub)).toBeNull();
    const cut = docx(para(run("x")));
    expect(sniffDocument(cut.subarray(0, cut.length - 40))).toBeNull();
  });

  it("trusts a leading {\\rtf or ZIP header over a %PDF- further on", async () => {
    const rtf = new TextEncoder().encode(String.raw`{\rtf1\ansi Notes on the %PDF-2.0 format\par}`);
    expect(sniffDocument(rtf)).toBe("rtf");
    expect(await documentToText(rtf, "rtf")).toBe("Notes on the %PDF-2.0 format");
    const word = zip([{ name: "word/document.xml", data: "<w:t>%PDF-1.7</w:t>", method: 0 }]);
    expect(sniffDocument(word)).toBe("docx");
  });
});

describe("documentTypeFromName", () => {
  it("reads the extension of a file name or URL, ignoring the query and fragment", () => {
    expect(documentTypeFromName("resume.pdf")).toBe("pdf");
    expect(documentTypeFromName("public/CV_2024.DOCX")).toBe("docx");
    expect(documentTypeFromName("https://ada.dev/files/portfolio.pptx?v=3#page=2")).toBe("pptx");
    expect(documentTypeFromName("data/projects.xlsx")).toBe("xlsx");
    expect(documentTypeFromName("/static/cv.odt")).toBe("odt");
    expect(documentTypeFromName("talk.odp")).toBe("odp");
    expect(documentTypeFromName("talks.ods")).toBe("ods");
    expect(documentTypeFromName("https://x.dev/letter.rtf/")).toBe("rtf");
  });

  it("prefers a document content type, and ignores a generic one", () => {
    const drive = "https://drive.google.com/uc?export=download&id=1abcDEF";
    expect(documentTypeFromName(drive, "application/pdf")).toBe("pdf");
    expect(documentTypeFromName(drive)).toBeNull();
    const docs = "https://docs.google.com/document/d/1abcDEF/export?format=docx";
    const wordType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect(documentTypeFromName(docs, `${wordType}; charset=binary`)).toBe("docx");
    expect(documentTypeFromName("cv.pdf", "application/octet-stream")).toBe("pdf");
    expect(documentTypeFromName("cv.pdf", "application/vnd.oasis.opendocument.text")).toBe("odt");
    expect(documentTypeFromName("x", "APPLICATION/VND.OASIS.OPENDOCUMENT.SPREADSHEET")).toBe("ods");
    expect(documentTypeFromName("letter", "text/rtf")).toBe("rtf");
  });

  it("returns null for other names", () => {
    expect(documentTypeFromName("download", "text/html; charset=utf-8")).toBeNull();
    expect(documentTypeFromName("notes.txt")).toBeNull();
    expect(documentTypeFromName("photo.png")).toBeNull();
    expect(documentTypeFromName("archive.tar.gz")).toBeNull();
    expect(documentTypeFromName("https://ada.dev")).toBeNull();
    expect(documentTypeFromName("https://ada.dev/pdf")).toBeNull();
    expect(documentTypeFromName("x.constructor")).toBeNull();
    expect(documentTypeFromName("")).toBeNull();
  });

  it("reads a URL with thousands of slashes in linear time", () => {
    const { result, ms } = timed(() =>
      documentTypeFromName(`https://x.dev/${"/".repeat(80_000)}cv.pdf`),
    );
    expect(result).toBe("pdf");
    expect(ms).toBeLessThan(1000);
  });
});

describe("documentToText", () => {
  it("reads each type through the right reader", async () => {
    expect(await documentToText(pdf([{ lines: ["From a PDF"] }]), "pdf")).toBe("From a PDF");
    expect(await documentToText(docx(para(run("From Word"))), "docx")).toBe("From Word");
    const odt = openDocument("text", "<office:text><text:p>From Writer</text:p></office:text>");
    expect(await documentToText(odt, "odt")).toBe("From Writer");
  });

  it("reads RTF bytes as Latin-1, so raw 8-bit characters use the code page", async () => {
    const bytes = Buffer.from("{\\rtf1\\ansi Caf\xe9 \x93ok\x94\\par}", "latin1");
    expect(await documentToText(new Uint8Array(bytes), "rtf")).toBe("Café “ok”");
  });

  it("rejects bytes that are not of the given type", async () => {
    const html = new TextEncoder().encode("<html><body>Sign in</body></html>");
    await expect(documentToText(html, "rtf")).rejects.toThrow(/Could not read the RTF file/);
    await expect(documentToText(html, "xlsx")).rejects.toThrow(
      /Could not read the Excel workbook: Not a ZIP archive/,
    );
    await expect(documentToText(html, "pdf")).rejects.toThrow(/Could not read the PDF/);
  });

  it("gives the same text every time (learn fingerprints its material)", async () => {
    const deck = zip([
      { name: "ppt/slides/slide1.xml", data: slide(textShape(slidePara(slideRun("Same")))) },
    ]);
    const first = await documentToText(deck, "pptx");
    expect(await documentToText(deck, "pptx")).toBe(first);
  });
});
