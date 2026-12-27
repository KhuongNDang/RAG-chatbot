import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chunkTitle, type Chunk } from "./chunk.ts";
import type { Embedder } from "./embed.ts";

export interface SearchIndex {
  model: string;
  entries: { chunk: Chunk; vector: number[] }[];
}

export interface SearchHit {
  chunk: Chunk;
  score: number;
}

export async function buildIndex(chunks: Chunk[], embed: Embedder, model: string): Promise<SearchIndex> {
  const vectors = await embed(chunks.map((c) => `${chunkTitle(c)}\n${c.text}`), "passage");
  return { model, entries: chunks.map((chunk, i) => ({ chunk, vector: vectors[i]! })) };
}

// Vectors have length 1, so the dot product is the cosine similarity.
function dot(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** Compares the question with every passage. Fast enough for thousands of passages. */
export async function search(index: SearchIndex, query: string, embed: Embedder, topK: number): Promise<SearchHit[]> {
  const [queryVector] = await embed([query], "query");
  return index.entries
    .map(({ chunk, vector }) => ({ chunk, score: dot(queryVector!, vector) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export async function saveIndex(index: SearchIndex, file: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(index));
}

export async function loadIndex(file: string, model: string): Promise<SearchIndex> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error("No search index yet. Put files in the documents folder and run: npm run ingest");
  }
  const index = JSON.parse(raw) as SearchIndex;
  if (index.model !== model) {
    throw new Error("The index was built with another embedding model. Run: npm run ingest");
  }
  return index;
}
