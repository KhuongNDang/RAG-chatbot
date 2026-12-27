import type { GoogleGenAI } from "@google/genai";
import express from "express";
import { fileURLToPath } from "node:url";
import { addOfficialTerms, BusyError, buildPrompt, searchQuery, streamAnswer, type Turn } from "./answer.ts";
import { chunkTitle } from "./chunk.ts";
import type { Embedder } from "./embed.ts";
import { detectLanguage, translateForSearch } from "./language.ts";
import { search, type SearchIndex } from "./search-index.ts";

export interface AppOptions {
  client: GoogleGenAI;
  models: string[];
  index: SearchIndex;
  embed: Embedder;
  topK: number;
}

const MAX_QUESTION = 4000;
const MAX_HISTORY = 20;

function parseBody(body: unknown): { question: string; history: Turn[] } | null {
  const { question, history = [] } = (body ?? {}) as { question?: unknown; history?: unknown };
  if (typeof question !== "string" || !question.trim() || question.length > MAX_QUESTION) return null;
  if (!Array.isArray(history)) return null;
  const valid = history.every(
    (t) => t && (t.role === "user" || t.role === "assistant") && typeof t.text === "string" && t.text.trim(),
  );
  if (!valid) return null;
  return { question: question.trim(), history: (history as Turn[]).slice(-MAX_HISTORY) };
}

function describeError(error: unknown): string {
  const { status, message = "" } = (error ?? {}) as { status?: number; message?: string };
  // Google answers an unknown key with 400, and a brand-new key with 401 for up to a minute.
  if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test(message))) {
    return "Gemini rejected the API key. Check GEMINI_API_KEY in .env. A new key can take a minute to start working.";
  }
  if (error instanceof BusyError || status === 503) return "Google's free Gemini models are too busy right now. Try again in a minute.";
  if (status === 429) return "The free Gemini limit is used up for now. Wait a minute, or until tomorrow if it keeps happening.";
  if (status) return `Gemini returned an error (${status}). See the terminal for details.`;
  return "Something went wrong. Check your internet connection, and see the terminal for details.";
}

export function createApp({ client, models, index, embed, topK }: AppOptions) {
  const app = express();
  const documentLanguage = detectLanguage(index.entries.map((e) => e.chunk.text).join("\n"));
  app.use(express.json({ limit: "500kb" }));
  app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));

  // Replies with one JSON object per line, so the page can show the answer as it is written.
  app.post("/api/chat", async (req, res) => {
    const input = parseBody(req.body);
    if (!input) {
      res.status(400).json({ error: "Invalid question." });
      return;
    }
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    res.type("application/x-ndjson");
    const send = (event: object) => res.write(JSON.stringify(event) + "\n");
    try {
      const conversation = searchQuery(input.history, input.question);
      const language = detectLanguage(input.question) ?? detectLanguage(conversation);
      // The backup model translates first, to save the main one's daily limit for answers.
      const query =
        language && documentLanguage && language !== documentLanguage
          ? await translateForSearch(client, models.toReversed(), conversation, documentLanguage, abort.signal)
          : conversation;
      const hits = await search(index, addOfficialTerms(query), embed, topK);
      send({ type: "sources", sources: hits.map((h) => ({ title: chunkTitle(h.chunk), text: h.chunk.text })) });
      const prompt = buildPrompt(input.history, input.question, hits, language);
      for await (const event of streamAnswer(client, models, prompt, hits.length, abort.signal)) send(event);
    } catch (error) {
      if (!abort.signal.aborted) {
        console.error(error);
        send({ type: "error", text: describeError(error) });
      }
    }
    res.end();
  });
  return app;
}
