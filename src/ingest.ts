import { chunkSections } from "./chunk.ts";
import { config } from "./config.ts";
import { loadDocuments } from "./documents.ts";
import { createLocalEmbedder } from "./embed.ts";
import { buildIndex, saveIndex } from "./search-index.ts";

const sections = await loadDocuments(config.documentsDir);
const chunks = chunkSections(sections);
if (chunks.length === 0) {
  console.error(`No .pdf, .md or .txt text found in "${config.documentsDir}".`);
  process.exit(1);
}
const files = new Set(sections.map((s) => s.source)).size;
console.log(`Read ${files} file(s), split into ${chunks.length} passages. Embedding...`);
const embed = await createLocalEmbedder();
await saveIndex(await buildIndex(chunks, embed, config.embeddingModel), config.indexFile);
console.log(`Saved ${config.indexFile}. Start the chatbot with: npm start`);
