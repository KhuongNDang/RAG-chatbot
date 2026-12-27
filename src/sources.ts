import { readFile } from "node:fs/promises";
import type { Chunk } from "./chunk.ts";

/** A document that is published online, so the app can download it and link to it. */
export interface OnlineSource {
  file: string;
  url: string;
  sha256: string;
}

export async function loadSources(file = "sources.json"): Promise<OnlineSource[]> {
  return JSON.parse(await readFile(file, "utf8")) as OnlineSource[];
}

/** Links to the page a passage comes from, when the document is online. */
export function sourceLink(sources: OnlineSource[], chunk: Chunk): string | undefined {
  const url = sources.find((s) => s.file === chunk.source)?.url;
  return url && chunk.page ? `${url}#page=${chunk.page}` : url;
}
