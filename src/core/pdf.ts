import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.d.ts";

export const PDF_MAX_BYTES = 20 * 1024 * 1024;
export const PDF_MAX_PAGES = 500;
export const PDF_MAX_CHARS = 2_000_000;

// PDF.js emits spaces within a text block, but separate forms (e.g. table
// columns) can be far apart without a space between their text runs.
function gapBetween(a: TextItem, b: TextItem): string {
  if (a.hasEOL || !a.str || !b.str || /\s$/.test(a.str) || /^\s/.test(b.str)) return "";
  if (a.transform[1] || b.transform[1] || a.dir === "ttb" || b.dir === "ttb") return "";
  const height = Math.max(a.height, b.height);
  if (Math.abs(b.transform[5] - a.transform[5]) > height * 0.8) return "\n";
  const gap = Math.max(b.transform[4] - a.transform[4] - a.width, a.transform[4] - b.transform[4] - b.width);
  return gap > height * 0.2 ? " " : "";
}

/** Extract text only. Image-only PDFs require OCR, which is not provided here. */
export async function extractPdfText(data: Uint8Array): Promise<string> {
  if (data.byteLength === 0) throw new Error("PDF is empty");
  if (data.byteLength > PDF_MAX_BYTES) throw new Error(`PDF exceeds ${PDF_MAX_BYTES} bytes`);

  const task = getDocument({ data: new Uint8Array(data), verbosity: 0, stopAtErrors: true });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > PDF_MAX_PAGES) throw new Error(`PDF exceeds ${PDF_MAX_PAGES} pages`);
    const pages: string[] = [];
    let length = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent();
        let text = "";
        let previous: TextItem | undefined;
        for (const item of content.items) {
          if (!("str" in item)) continue;
          const part = (previous ? gapBetween(previous, item) : "") + item.str + (item.hasEOL ? "\n" : "");
          previous = item;
          length += part.length;
          if (length > PDF_MAX_CHARS) throw new Error(`PDF text exceeds ${PDF_MAX_CHARS} characters`);
          text += part;
        }
        pages.push(text.trim());
      } finally {
        page.cleanup();
      }
    }
    const text = pages.filter(Boolean).join("\n\n");
    if (text.length > PDF_MAX_CHARS) throw new Error(`PDF text exceeds ${PDF_MAX_CHARS} characters`);
    if (!text.trim()) throw new Error("PDF contains no extractable text; it may be a scan requiring OCR");
    return text;
  } finally {
    await task.destroy();
  }
}
