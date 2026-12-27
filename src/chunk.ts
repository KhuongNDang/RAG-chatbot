/** One page of a PDF, or a whole text/markdown file. */
export interface Section {
  source: string;
  page?: number;
  text: string;
}

export interface Chunk extends Section {
  id: string;
  heading?: string;
}

// The embedding model reads at most 512 tokens, so passages must stay well under that.
const MAX_CHARS = 1200;
const OVERLAP_CHARS = 150;

function splitLong(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > MAX_CHARS) {
    const window = text.slice(start, start + MAX_CHARS);
    // Prefer to break at a sentence, then at a space, but never very early in the window.
    const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"));
    const space = window.lastIndexOf(" ");
    const half = MAX_CHARS / 2;
    const cut = sentence > half ? sentence + 1 : space > half ? space : MAX_CHARS;
    pieces.push(text.slice(start, start + cut).trim());
    start += cut - OVERLAP_CHARS;
    // Begin the overlap on a whole word.
    const nextSpace = text.indexOf(" ", start);
    if (nextSpace !== -1 && nextSpace - start < OVERLAP_CHARS) start = nextSpace + 1;
  }
  pieces.push(text.slice(start).trim());
  return pieces.filter(Boolean);
}

/** Split sections into passages, keeping paragraphs together and remembering the markdown heading. */
export function chunkSections(sections: Section[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of sections) {
    const isMarkdown = /\.(md|markdown)$/i.test(section.source);
    let heading: string | undefined;
    let buffer = "";

    const flush = () => {
      for (const text of splitLong(buffer.trim())) {
        chunks.push({ ...section, id: String(chunks.length), heading, text });
      }
      buffer = "";
    };

    for (const paragraph of section.text.replace(/\r\n/g, "\n").split(/\n\s*\n/)) {
      let body = paragraph.trim();
      const match = isMarkdown ? /^#{1,6}\s+(.+?)\s*#*(?:\n|$)/.exec(body) : null;
      if (match) {
        flush();
        heading = match[1];
        body = body.slice(match[0].length).trim();
      }
      if (!body) continue;
      if (buffer && buffer.length + body.length > MAX_CHARS) flush();
      buffer += (buffer ? "\n\n" : "") + body;
    }
    flush();
  }
  return chunks;
}

export function chunkTitle(chunk: Chunk): string {
  return [chunk.source, chunk.heading, chunk.page && `PDF-side ${chunk.page}`].filter(Boolean).join(" · ");
}
