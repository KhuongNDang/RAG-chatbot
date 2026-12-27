import { env, pipeline } from "@huggingface/transformers";
import { config } from "./config.ts";

export type EmbedKind = "query" | "passage";
export type Embedder = (texts: string[], kind: EmbedKind) => Promise<number[][]>;

const BATCH_SIZE = 16;

/**
 * Runs a small multilingual embedding model on this computer.
 * The model (about 118 MB) is downloaded from Hugging Face the first time.
 */
export async function createLocalEmbedder(): Promise<Embedder> {
  env.cacheDir = config.modelCacheDir;
  const extract = await pipeline("feature-extraction", config.embeddingModel, {
    dtype: "q8",
    // A small server has little memory: use one thread, and hand memory back after each question.
    session_options: config.isPublic ? { intraOpNumThreads: 1, enableCpuMemArena: false } : undefined,
  });
  const embed: Embedder = async (texts, kind) => {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      // E5 models are trained with these prefixes and search worse without them.
      const batch = texts.slice(i, i + BATCH_SIZE).map((t) => `${kind}: ${t}`);
      const output = await extract(batch, { pooling: "mean", normalize: true });
      vectors.push(...(output.tolist() as number[][]));
    }
    return vectors;
  };
  // One at a time, so that many visitors at once don't need many times the memory.
  let last: Promise<unknown> = Promise.resolve();
  return (texts, kind) => {
    const result = last.then(() => embed(texts, kind));
    last = result.catch(() => {});
    return result;
  };
}
