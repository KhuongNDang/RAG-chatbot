import { GoogleGenAI } from "@google/genai";
import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { createLocalEmbedder } from "./embed.ts";
import { loadIndex } from "./search-index.ts";

try {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("No API key yet. Add GEMINI_API_KEY to .env, then run npm start again.");
  const index = await loadIndex(config.indexFile, config.embeddingModel);
  const embed = await createLocalEmbedder();
  const app = createApp({ client: new GoogleGenAI({ apiKey }), models: config.answerModels, index, embed, topK: config.topK });
  // Only reachable from this computer.
  app.listen(config.port, "127.0.0.1", (error) => {
    if (error) {
      const inUse = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
      console.error(inUse ? `Port ${config.port} is already in use. The chatbot may already be running in another window.` : error.message);
      process.exit(1);
    }
    console.log(`Chatbot ready at http://localhost:${config.port} (${index.entries.length} passages)`);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
