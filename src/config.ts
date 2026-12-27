export const config = {
  documentsDir: process.env.DOCUMENTS_DIR || "documents",
  indexFile: ".data/index.json",
  modelCacheDir: ".cache/models",
  embeddingModel: "Xenova/multilingual-e5-small",
  /** Tried in order: the next one is used when Google is too busy to answer with the one before it. */
  answerModels: [process.env.GEMINI_MODEL || "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
  port: Number(process.env.PORT) || 3000,
  /** How many passages are handed to Gemini for each question. */
  topK: 15,
};
