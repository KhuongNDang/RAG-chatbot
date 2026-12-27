export const config = {
  documentsDir: process.env.DOCUMENTS_DIR || "documents",
  indexFile: ".data/index.json",
  modelCacheDir: ".cache/models",
  embeddingModel: "Xenova/multilingual-e5-small",
  /** Open to others: listens on the network, limits questions, and always answers with Claude. */
  isPublic: process.env.PUBLIC === "true",
  limits: {
    perVisitorPerMinute: 5,
    perVisitorPerDay: 30,
    totalPerDay: Number(process.env.QUESTIONS_PER_DAY) || 200,
    visitorHeader: process.env.VISITOR_IP_HEADER,
  },
  claudeModel: "claude-haiku-5-5",
  /** Tried in order: the next one is used when Google is too busy to answer with the one before it. */
  geminiModels: [process.env.GEMINI_MODEL || "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
  port: Number(process.env.PORT) || 3000,
  /** How many passages are handed to the model for each question. */
  topK: 15,
};
