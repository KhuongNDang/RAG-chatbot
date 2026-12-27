import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import type { Section } from "./chunk.ts";

const TEXT_FILE = /\.(md|markdown|txt)$/i;
const PDF_FILE = /\.pdf$/i;

/** Drops table-of-contents entries ("Nettet ........ 16"), which match many questions but answer none. */
export function removeContentsLines(text: string): string {
  return text.replace(/^.*(?:\. ?){6,}.*$/gm, "");
}

/** Read every .pdf, .md and .txt file below a folder. */
export async function loadDocuments(dir: string): Promise<Section[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && (TEXT_FILE.test(e.name) || PDF_FILE.test(e.name)))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();

  const sections: Section[] = [];
  for (const file of files) {
    const source = path.relative(dir, file).replaceAll("\\", "/");
    const data = await readFile(file);
    if (PDF_FILE.test(file)) {
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = text
        .map((pageText, i) => ({ source, page: i + 1, text: removeContentsLines(pageText) }))
        .filter((s) => s.text.trim());
      if (pages.length === 0) console.warn(`No text found in ${source}. Is it a scan?`);
      sections.push(...pages);
    } else {
      sections.push({ source, text: data.toString("utf8") });
    }
  }
  return sections;
}
