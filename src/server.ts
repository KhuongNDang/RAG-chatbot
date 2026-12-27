import type { AnswerService } from "./answer.ts";
import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { createLocalEmbedder } from "./embed.ts";
import { loadIndex } from "./search-index.ts";
import { loadSources } from "./sources.ts";

/** Loads only the service in use, because each takes memory. */
async function chooseService(): Promise<AnswerService> {
  const { ANTHROPIC_API_KEY, GEMINI_API_KEY } = process.env;
  // Google's free tier may not be offered to others, so a public app never uses the Gemini key.
  if (GEMINI_API_KEY && !config.isPublic) {
    const [{ GoogleGenAI }, { geminiService }] = await Promise.all([import("@google/genai"), import("./gemini.ts")]);
    return geminiService(new GoogleGenAI({ apiKey: GEMINI_API_KEY }), config.geminiModels);
  }
  if (ANTHROPIC_API_KEY) {
    const [{ default: Anthropic }, { claudeService }] = await Promise.all([import("@anthropic-ai/sdk"), import("./claude.ts")]);
    return claudeService(new Anthropic({ apiKey: ANTHROPIC_API_KEY, timeout: 30_000 }), config.claudeModel);
  }
  throw new Error(
    config.isPublic
      ? "No API key yet. Add ANTHROPIC_API_KEY to the secret settings of the hosting service."
      : "No API key yet. Add GEMINI_API_KEY to .env, then run npm start again.",
  );
}

try {
  const service = await chooseService();
  const index = await loadIndex(config.indexFile, config.embeddingModel);
  const embed = await createLocalEmbedder();
  const app = createApp({
    service,
    index,
    embed,
    topK: config.topK,
    sources: await loadSources(),
    limits: config.isPublic ? config.limits : undefined,
  });
  // Unless it is meant for others, only this computer can reach it.
  app.listen(config.port, config.isPublic ? "0.0.0.0" : "127.0.0.1", (error) => {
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
