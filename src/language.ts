import type { GoogleGenAI } from "@google/genai";

export type Language = "Danish" | "English";

const COMMON_WORDS: Record<Language, Set<string>> = {
  Danish: new Set(
    "og i jeg det at en et den til er som på de med han af for ikke der var mig sig men har om vi min havde fra skal kan man må hvad hvor hvornår hvordan hvem hvilke hvilken hvorfor eller når efter ved så spiller banen bolden serven nettet".split(" "),
  ),
  English: new Set(
    "the of and to a is it you that he was for on are with as i his they be at one have this from or had by but what when where who which how why can do does if there my your must may long many player court ball serve net rules".split(" "),
  ),
};

/** A guess from common words. Undefined when the text gives too little to go on. */
export function detectLanguage(text: string): Language | undefined {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const count = (language: Language) => words.filter((w) => COMMON_WORDS[language].has(w)).length;
  const danish = count("Danish") + words.filter((w) => /[æøå]/.test(w)).length;
  const english = count("English");
  if (danish === english) return undefined;
  return danish > english ? "Danish" : "English";
}

const TIMEOUT_MS = 4_000;

/**
 * Search works best when the question is in the language of the documents.
 * Tries each model in turn. If none can translate, the original question is still worth searching with.
 */
export async function translateForSearch(
  client: GoogleGenAI,
  models: string[],
  query: string,
  language: Language,
  signal?: AbortSignal,
): Promise<string> {
  for (const model of models) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const result = await client.interactions.create(
        {
          model,
          input: query,
          system_instruction: `Translate the user's text about pickleball into ${language}, using the terms a rulebook would use. Do not answer it. Reply with the translation only.`,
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
