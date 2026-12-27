# RAG-chatbot

A small chatbot in TypeScript that answers questions about pickleball from your own documents and shows the passages behind each answer.

1. **Ingest** (`npm run ingest`): reads the PDF, Markdown and text files in `documents/`, splits them into passages, and turns each into an embedding with a small multilingual model that runs on your computer.
2. **Ask** (`npm start`): finds the passages closest to your question and sends them to an AI model, which answers with citations. On your own computer that is Google Gemini, in the public version Claude. You can ask in Danish or English: if your question and the documents are in different languages, the model translates the question for the search first.

## Setup

Needs Node.js 24 or newer.

1. `npm install`
2. Create a free key at <https://aistudio.google.com/apikey>. Copy `.env.example` to `.env` and paste the key after `GEMINI_API_KEY=`.
3. Put your files in `documents/`, or run `npm run fetch-documents` to download the pickleball rulebook listed in `sources.json`. The folder is ignored by git.
4. `npm run ingest`. The first run downloads the embedding model (about 118 MB) from Hugging Face. Run it again whenever the documents change.
5. `npm start`, then open <http://localhost:3000>.

To try it without your own files, set `DOCUMENTS_DIR=sample-documents` in `.env` before ingesting. That folder holds a short introduction to pickleball in Danish.

Your documents are searched locally, but the question, the recent conversation and the passages found are sent to Google. On the free tier, Google may use that content to improve its products, so do not use confidential documents.

The free tier has usage limits. In the EEA, Google's terms require a paid plan if you make the app available to other people, so run it only for yourself. The public version below never uses the Gemini key.

## Putting it online

`Dockerfile` builds the public version and `render.yaml` holds the settings for [Render](https://render.com). It fits the free plan (512 MB), where the app sleeps after 15 minutes without visitors.

1. Create an API key in the [Claude Console](https://platform.claude.com) and buy a small amount of credit. Leave auto-reload off, so spending stops when the credit is used.
2. In Render, choose **New > Blueprint** and pick this repository. Paste the key when it asks for `ANTHROPIC_API_KEY`. It must never be in the repository.

What is different from running it yourself:

- Answers come from Claude Haiku 5.5.
- Each visitor can ask 5 questions a minute and 30 a day, and all visitors together 200 a day (`QUESTIONS_PER_DAY`). The counts start over when the server restarts, so the credit you bought is the final limit.
- The rulebook is downloaded from its publisher while building, and each passage links to it. If the publisher changes the file, the build stops until you have checked the new version and updated `sources.json`.

## Development

`npm test` runs the tests, which need no key or model. `npm run typecheck` checks the types.

## Photo

The photo on the start page is [Pickleball on blue and green court](https://unsplash.com/photos/pickleball-on-blue-and-green-court-9AwSPN41C8U) by [Laura Tang](https://unsplash.com/@lauratang), cropped, used under the [Unsplash License](https://unsplash.com/license).
