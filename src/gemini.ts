import type { GoogleGenAI } from "@google/genai";
import { createCitationParser, SYSTEM, translationInstruction, type AnswerEvent, type AnswerService } from "./answer.ts";
import type { Language } from "./language.ts";

/** Answers with Google Gemini. The free tier may only be used by yourself, so this is for running locally. */
export function geminiService(client: GoogleGenAI, models: string[]): AnswerService {
  return {
    streamAnswer: (prompt, sourceCount, signal) => streamAnswer(client, models, prompt, sourceCount, signal),
    // The backup model translates first, to save the main one's daily limit for answers.
    translate: (query, language, signal) => translateForSearch(client, models.toReversed(), query, language, signal),
    describeError,
  };
}

const FIRST_TEXT_TIMEOUT_MS = 20_000;
const BUSY_STATUSES = [408, 429, 500, 502, 503, 504];

/** Google could not start an answer. Another model may still be able to. */
class BusyError extends Error {}

/** Asks each model in turn until one starts answering. */
async function* streamAnswer(
  client: GoogleGenAI,
  models: string[],
  prompt: string,
  sourceCount: number,
  signal?: AbortSignal,
): AsyncGenerator<AnswerEvent> {
  for (const [i, model] of models.entries()) {
    let started = false;
    try {
      for await (const event of streamFromModel(client, model, prompt, sourceCount, signal)) {
        started = true;
        yield event;
      }
      return;
    } catch (error) {
      const busy = error instanceof BusyError || BUSY_STATUSES.includes((error as { status?: number }).status ?? 0);
      if (!busy || started || signal?.aborted || i === models.length - 1) throw error;
      console.warn(`${model} is not available right now, trying ${models[i + 1]}.`);
    }
  }
}

async function* streamFromModel(
  client: GoogleGenAI,
  model: string,
  prompt: string,
  sourceCount: number,
  signal?: AbortSignal,
): AsyncGenerator<AnswerEvent> {
  const tooSlow = new AbortController();
  const timer = setTimeout(() => tooSlow.abort(), FIRST_TEXT_TIMEOUT_MS);
  const parse = createCitationParser(sourceCount);
  let status: string | undefined;
  try {
    const stream = await client.interactions.create(
      {
        model,
        input: prompt,
        system_instruction: SYSTEM,
        generation_config: { thinking_level: "low" },
        store: false,
        stream: true,
      },
      { signal: signal ? AbortSignal.any([signal, tooSlow.signal]) : tooSlow.signal, maxRetries: 0 },
    );
    for await (const event of stream) {
      if (event.event_type === "step.delta" && event.delta.type === "text") {
        clearTimeout(timer);
        yield* parse(event.delta.text);
      } else if (event.event_type === "interaction.completed") {
        status = event.interaction.status;
      } else if (event.event_type === "error") {
        const { code, message } = event.error ?? {};
        throw code === "service_unavailable" ? new BusyError(message) : new Error(`Gemini error ${code}: ${message}`);
      }
    }
  } catch (error) {
    if (tooSlow.signal.aborted && !signal?.aborted) throw new BusyError(`${model} took too long to answer`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  yield* parse("", true);
  if (status === "incomplete") yield { type: "notice", text: "Svaret blev afbrudt, før det var færdigt." };
  else if (status !== "completed") yield { type: "notice", text: "Gemini skrev ikke svaret færdigt." };
}

const TRANSLATION_TIMEOUT_MS = 4_000;

/**
 * Search works best when the question is in the language of the documents.
 * Tries each model in turn. If none can translate, the original question is still worth searching with.
 */
async function translateForSearch(
  client: GoogleGenAI,
  models: string[],
  query: string,
  language: Language,
  signal?: AbortSignal,
): Promise<string> {
  for (const model of models) {
    const timeout = AbortSignal.timeout(TRANSLATION_TIMEOUT_MS);
    try {
      const result = await client.interactions.create(
        {
          model,
          input: query,
          system_instruction: translationInstruction(language),
          generation_config: { thinking_level: "minimal" },
          store: false,
        },
        { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, maxRetries: 0 },
      );
      const translation = result.output_text?.trim();
      if (translation) return translation;
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(`${model} could not translate the question.`);
    }
  }
  return query;
}

function describeError(error: unknown): string {
  const { status, message = "" } = (error ?? {}) as { status?: number; message?: string };
  // Google answers an unknown key with 400, and a brand-new key with 401 for up to a minute.
  if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test(message))) {
    return "Gemini afviste API-nøglen. Tjek GEMINI_API_KEY i .env. En ny nøgle kan være et minut om at virke.";
  }
  if (error instanceof BusyError || status === 503) return "Googles gratis Gemini-modeller har for travlt lige nu. Prøv igen om et minut.";
  if (status === 429) return "Den gratis Gemini-grænse er brugt op for nu. Vent et minut, eller til i morgen, hvis det bliver ved.";
  if (status) return `Gemini gav en fejl (${status}). Se detaljerne i terminalen.`;
  return "Noget gik galt. Tjek din internetforbindelse, og se detaljerne i terminalen.";
}
