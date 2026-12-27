# RAG-chatbot

A small chatbot in TypeScript that answers questions about pickleball from your own documents and shows the passages behind each answer.

1. **Ingest** (`npm run ingest`): reads the PDF, Markdown and text files in `documents/`, splits them into passages, and turns each into an embedding with a small multilingual model that runs on your computer.
2. **Ask** (`npm start`): finds the passages closest to your question and sends them to Google Gemini, which answers with citations. You can ask in Danish or English: if your question and the documents are in different languages, Gemini translates the question for the search first.

## Setup

Needs Node.js 24 or newer.

1. `npm install`
2. Create a free key at <https://aistudio.google.com/apikey>. Copy `.env.example` to `.env` and paste the key after `GEMINI_API_KEY=`.
3. Put your files in `documents/`. They are ignored by git.
4. `npm run ingest`. The first run downloads the embedding model (about 118 MB) from Hugging Face. Run it again whenever the documents change.
5. `npm start`, then open <http://localhost:3000>.

To try it without your own files, set `DOCUMENTS_DIR=sample-documents` in `.env` before ingesting. That folder holds a short introduction to pickleball in Danish.

Your documents are searched locally, but the question, the recent conversation and the passages found are sent to Google. On the free tier, Google may use that content to improve its products, so do not use confidential documents.

The free tier has usage limits. In the EEA, Google's terms require a paid plan if you make the app available to other people, so run it only for yourself.

## Development

`npm test` runs the tests, which need no key or model. `npm run typecheck` checks the types.

## Photo

The photo on the start page is [Pickleball on blue and green court](https://unsplash.com/photos/pickleball-on-blue-and-green-court-9AwSPN41C8U) by [Laura Tang](https://unsplash.com/@lauratang), cropped, used under the [Unsplash License](https://unsplash.com/license).
