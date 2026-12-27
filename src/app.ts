import express from "express";
import { fileURLToPath } from "node:url";
import { addOfficialTerms, buildPrompt, searchQuery, type AnswerService, type Turn } from "./answer.ts";
import { chunkTitle } from "./chunk.ts";
import type { Embedder } from "./embed.ts";
import { detectLanguage } from "./language.ts";
import { questionLimits, type Limits } from "./limits.ts";
import { search, type SearchIndex } from "./search-index.ts";
import { sourceLink, type OnlineSource } from "./sources.ts";

export interface AppOptions {
  service: AnswerService;
  index: SearchIndex;
  embed: Embedder;
  topK: number;
  /** Where visitors can read the documents themselves. */
  sources?: OnlineSource[];
  /** Set when the app is open to others. */
  limits?: Limits;
}

const MAX_QUESTION = 1000;
const MAX_HISTORY = 20;
const MAX_HISTORY_CHARS = 12_000;

/** The latest turns that fit. Every question resends them, so they decide what a long conversation costs. */
function recentHistory(history: Turn[]): Turn[] {
  let room = MAX_HISTORY_CHARS;
  const start = history.findLastIndex((turn) => (room -= turn.text.length) < 0) + 1;
  return history.slice(start).slice(-MAX_HISTORY);
}

function parseBody(body: unknown): { question: string; history: Turn[] } | null {
  const { question, history = [] } = (body ?? {}) as { question?: unknown; history?: unknown };
  if (typeof question !== "string" || !question.trim() || question.length > MAX_QUESTION) return null;
  if (!Array.isArray(history)) return null;
  const valid = history.every(
    (t) => t && (t.role === "user" || t.role === "assistant") && typeof t.text === "string" && t.text.trim(),
  );
  if (!valid) return null;
  return { question: question.trim(), history: recentHistory(history as Turn[]) };
}

export function createApp({ service, index, embed, topK, sources = [], limits }: AppOptions) {
  const app = express();
  const documentLanguage = detectLanguage(index.entries.map((e) => e.chunk.text).join("\n"));
  app.use(express.json({ limit: "500kb" }));
  app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));

  // Replies with one JSON object per line, so the page can show the answer as it is written.
  app.post("/api/chat", ...(limits ? questionLimits(limits) : []), async (req, res) => {
    const input = parseBody(req.body);
    if (!input) {
      res.status(400).json({ error: "Spørgsmålet er ugyldigt." });
      return;
    }
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    res.type("application/x-ndjson");
    const send = (event: object) => res.write(JSON.stringify(event) + "\n");
    try {
      const conversation = searchQuery(input.history, input.question);
      const language = detectLanguage(input.question) ?? detectLanguage(conversation);
      const query =
        language && documentLanguage && language !== documentLanguage
          ? await service.translate(conversation, documentLanguage, abort.signal)
          : conversation;
      const hits = await search(index, addOfficialTerms(query), embed, topK);
      send({ type: "sources", sources: hits.map((h) => ({ title: chunkTitle(h.chunk), text: h.chunk.text, url: sourceLink(sources, h.chunk) })) });
      const prompt = buildPrompt(input.history, input.question, hits, language);
      for await (const event of service.streamAnswer(prompt, hits.length, abort.signal)) send(event);
    } catch (error) {
      if (!abort.signal.aborted) {
        console.error(error);
        send({ type: "error", text: service.describeError(error) });
      }
    }
    res.end();
  });
  return app;
}
