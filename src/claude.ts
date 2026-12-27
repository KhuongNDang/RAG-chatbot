import Anthropic from "@anthropic-ai/sdk";
import { createCitationParser, SYSTEM, translationInstruction, type AnswerService } from "./answer.ts";

// Room for some thinking and a long answer, but a ceiling on what one question can cost.
const MAX_ANSWER_TOKENS = 3000;
const MAX_TRANSLATION_TOKENS = 1000;

/** Answers with Claude. */
export function claudeService(client: Anthropic, model: string): AnswerService {
  return {
    async *streamAnswer(prompt, sourceCount, signal) {
      const parse = createCitationParser(sourceCount);
      const stream = client.messages.stream(
        {
          model,
          max_tokens: MAX_ANSWER_TOKENS,
          output_config: { effort: "low" },
          system: SYSTEM,
          messages: [{ role: "user", content: prompt }],
        },
        { signal },
      );
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield* parse(event.delta.text);
      }
      yield* parse("", true);
      const { stop_reason, usage } = await stream.finalMessage();
      console.log(`Answered with ${usage.input_tokens} tokens in, ${usage.output_tokens} out.`);
      if (stop_reason === "refusal") yield { type: "notice", text: "Det spørgsmål kan chatbotten ikke svare på." };
      else if (stop_reason !== "end_turn") yield { type: "notice", text: "Svaret blev afbrudt, før det var færdigt." };
    },

    async translate(query, language, signal) {
      try {
        const message = await client.messages.create(
          {
            model,
            max_tokens: MAX_TRANSLATION_TOKENS,
            thinking: { type: "disabled" },
            system: translationInstruction(language),
            messages: [{ role: "user", content: query }],
          },
          { signal, timeout: 8_000, maxRetries: 0 },
        );
        const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim();
        if (text && message.stop_reason === "end_turn") return text;
      } catch (error) {
        if (signal?.aborted) throw error;
        console.warn("Claude could not translate the question.", error);
      }
      // The original question is still worth searching with.
      return query;
    },

    // Visitors can't fix a key or an empty account, so they only hear whether waiting helps. The log has the rest.
    describeError(error) {
      const busy =
        error instanceof Anthropic.RateLimitError ||
        error instanceof Anthropic.InternalServerError ||
        error instanceof Anthropic.APIConnectionError;
      return busy
        ? "Chatbotten har for travlt lige nu. Prøv igen om et minut."
        : "Chatbotten kan ikke svare lige nu. Prøv igen senere.";
    },
  };
}
