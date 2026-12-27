import { GoogleGenAI } from "@google/genai";
import assert from "node:assert/strict";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { addOfficialTerms, buildPrompt, createCitationParser, searchQuery } from "../src/answer.ts";
import { createApp } from "../src/app.ts";
import { chunkSections, chunkTitle } from "../src/chunk.ts";
import { loadDocuments, removeContentsLines } from "../src/documents.ts";
import { detectLanguage } from "../src/language.ts";
import type { Embedder } from "../src/embed.ts";
import { buildIndex, search } from "../src/search-index.ts";

// Stands in for the real model: texts sharing words get similar vectors.
const fakeEmbed: Embedder = async (texts) =>
  texts.map((text) => {
    const v = new Array<number>(512).fill(0);
    for (const word of text.toLowerCase().match(/\p{L}{4,}/gu) ?? []) {
      let h = 0;
      for (const c of word) h = (h * 31 + c.codePointAt(0)!) % 512;
      v[h]! += 1;
    }
    const length = Math.hypot(...v) || 1;
    return v.map((x) => x / length);
  });

const sampleIndex = async () =>
  buildIndex(chunkSections(await loadDocuments("sample-documents")), fakeEmbed, "fake");

test("markdown is split by heading", async () => {
  const chunks = chunkSections(await loadDocuments("sample-documents"));
  const kitchen = chunks.find((c) => c.heading === "Køkkenet");
  assert.match(kitchen!.text, /2,13 meter/);
  assert.equal(chunkTitle(kitchen!), "pickleball-basics.md · Køkkenet");
});

test("long text is split without losing words and within the size limit", () => {
  const words = Array.from({ length: 2000 }, (_, i) => `ord${i}`);
  const chunks = chunkSections([{ source: "a.pdf", page: 3, text: words.join(" ") }]);
  assert.ok(chunks.length > 5);
  assert.ok(chunks.every((c) => c.text.length <= 1200 && c.page === 3));
  const seen = new Set(chunks.flatMap((c) => c.text.split(" ")));
  assert.deepEqual(words.filter((w) => !seen.has(w)), []);
});

test("table-of-contents lines are dropped, normal text is kept", () => {
  assert.equal(removeContentsLines("2.C. Nettet ............ 16\nNettet er lavt... men stramt."), "\nNettet er lavt... men stramt.");
});

test("search ranks the matching passage first", async () => {
  const [best] = await search(await sampleIndex(), "Må man flugte bolden, når man står i køkkenet?", fakeEmbed, 3);
  assert.equal(best!.chunk.heading, "Køkkenet");
});

test("a follow-up question is searched together with the previous one", () => {
  const history = [{ role: "user" as const, text: "Hvor bred er banen?" }, { role: "assistant" as const, text: "6,10 meter." }];
  assert.equal(searchQuery(history, "Og hvor lang?"), "Hvor bred er banen?\nOg hvor lang?");
  assert.match(buildPrompt(history, "Og hvor lang?", []), /You: 6,10 meter\.[\s\S]*Question: Og hvor lang\?/);
});

test("the kitchen is also searched for under its official name", () => {
  assert.match(addOfficialTerms("Må man flugte i køkkenet?"), /non-volley zone/);
  assert.equal(addOfficialTerms("Hvor høj er nettet?"), "Hvor høj er nettet?");
});

test("citation markers are recognised however the stream is cut up", () => {
  const answer = "Nej [2]. Kun efter et opspring [1, 3][2]. Se [9] og [x].";
  const expected = ["Nej", 1, ". Kun efter et opspring", 0, 2, 1, ". Se [9] og [x]."];
  for (const size of [1, 2, 3, 7, 100]) {
    const parse = createCitationParser(3);
    const events = [];
    for (let i = 0; i < answer.length; i += size) events.push(...parse(answer.slice(i, i + size)));
    events.push(...parse("", true));
    const merged: (string | number)[] = [];
    for (const e of events) {
      if (e.type === "citation") merged.push(e.source);
      else if (typeof merged.at(-1) === "string") merged.push(merged.pop() + e.text);
      else merged.push(e.text);
    }
    assert.deepEqual(merged, expected, `pieces of ${size}`);
  }
});

const listen = async (server: Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

/** Runs the chatbot against a stand-in for Google's server. */
async function withApp(gemini: RequestListener, run: (url: string) => Promise<void>) {
  const google = createServer(gemini);
  const client = new GoogleGenAI({ apiKey: "test", httpOptions: { baseUrl: await listen(google) } });
  const app = createServer(createApp({ client, models: ["first-model", "second-model"], index: await sampleIndex(), embed: fakeEmbed, topK: 2 }));
  try {
    await run(await listen(app));
  } finally {
    for (const server of [app, google]) {
      server.closeAllConnections();
      server.close();
    }
  }
}

const ask = (url: string, body: object) =>
  fetch(`${url}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const lines = async (r: Response) => (await r.text()).trim().split("\n").map((l) => JSON.parse(l));

test("chat sends passages to Gemini and streams back text and citations", async () => {
  let sent: any;
  const gemini: RequestListener = async (req, res) => {
    sent = JSON.parse(Buffer.concat(await req.toArray()).toString());
    res.setHeader("content-type", "text/event-stream");
    const interaction = { id: "i", object: "interaction", model: sent.model };
    for (const event of [
      { event_type: "interaction.created", interaction: { ...interaction, status: "in_progress" } },
      { event_type: "step.start", index: 0, step: { type: "model_output" } },
      { event_type: "step.delta", index: 0, delta: { type: "text", text: "Nej, ikke i køkkenet [" } },
      { event_type: "step.delta", index: 0, delta: { type: "text", text: "1]." } },
      { event_type: "step.stop", index: 0 },
      { event_type: "interaction.completed", interaction: { ...interaction, status: "completed" } },
    ]) res.write(`event: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
  await withApp(gemini, async (url) => {
    const events = await lines(await ask(url, { question: "Må man flugte bolden, når man står i køkkenet?" }));
    assert.deepEqual(events.map((e) => e.type), ["sources", "text", "citation", "text"]);
    assert.match(events[0].sources[events[2].source].text, /2,13 meter/);
  });
  assert.equal(sent.store, false);
  assert.match(sent.input, /\[1\] pickleball-basics\.md · Køkkenet/);
});

test("when one model is busy the next one answers, and if all are busy it says so", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const asked: string[] = [];
  let working = "second-model";
  const gemini: RequestListener = async (req, res) => {
    const { model } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    asked.push(model);
    if (model !== working) {
      // The two ways Google reports overload: inside the stream, or as a plain 503.
      const error = { message: "high demand", code: "service_unavailable" };
      if (model === "second-model") return void res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error }));
      res.setHeader("content-type", "text/event-stream");
      return void res.end(`event: error\ndata: ${JSON.stringify({ event_type: "error", error })}\n\n`);
    }
    res.setHeader("content-type", "text/event-stream");
    for (const event of [
      { event_type: "step.delta", index: 0, delta: { type: "text", text: "Hej" } },
      { event_type: "interaction.completed", interaction: { id: "i", object: "interaction", model, status: "completed" } },
    ]) res.write(`event: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
  await withApp(gemini, async (url) => {
    assert.equal((await lines(await ask(url, { question: "Hej" }))).at(-1).text, "Hej");
    assert.deepEqual(asked, ["first-model", "second-model"]);
    working = "none";
    const last = (await lines(await ask(url, { question: "Hej" }))).at(-1);
    assert.equal(last.type, "error");
    assert.match(last.text, /travlt|grænse/);
  });
});

test("Danish and English are told apart, and unclear text is left alone", () => {
  for (const q of ["Hvor høj er nettet?", "Hvornår skifter man side?", "Må man flugte bolden i køkkenet?"]) assert.equal(detectLanguage(q), "Danish", q);
  for (const q of ["How high is the net?", "Can I volley from the kitchen?", "When do teams switch sides?"]) assert.equal(detectLanguage(q), "English", q);
  assert.equal(detectLanguage("Pickleball?"), undefined);
});

test("an English question is translated for the search and answered in English", async (t) => {
  t.mock.method(console, "warn", () => {});
  const requests: any[] = [];
  let translationWorks = true;
  const gemini: RequestListener = async (req, res) => {
    const body = JSON.parse(Buffer.concat(await req.toArray()).toString());
    requests.push(body);
    const interaction = { id: "i", object: "interaction", model: body.model, status: "completed" };
    if (!body.stream) {
      if (!translationWorks) return void res.writeHead(503, { "content-type": "application/json" }).end("{}");
      const steps = [{ type: "model_output", content: [{ type: "text", text: "Hvor højt er nettet ved sidelinjerne?" }] }];
      return void res.setHeader("content-type", "application/json").end(JSON.stringify({ ...interaction, steps }));
    }
    res.setHeader("content-type", "text/event-stream");
    for (const event of [
      { event_type: "step.delta", index: 0, delta: { type: "text", text: "91.4 cm [1]." } },
      { event_type: "interaction.completed", interaction },
    ]) res.write(`event: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
  await withApp(gemini, async (url) => {
    const [sources] = await lines(await ask(url, { question: "How high is the net?" }));
    assert.match(sources.sources[0].text, /91,4 cm/);
    assert.deepEqual(requests.map((r) => r.model), ["second-model", "first-model"]);
    assert.match(requests[1].input, /Question: How high is the net\?[\s\S]*Reply in English/);

    translationWorks = false;
    assert.equal((await lines(await ask(url, { question: "How high is the net?" }))).at(-1).type, "text");

    requests.length = 0;
    await lines(await ask(url, { question: "Hvor høj er nettet?" }));
    assert.equal(requests.length, 1, "Danish questions need no translation");
    assert.match(requests[0].input, /Reply in Danish/);
  });
});

test("a rejected key gives a readable message, and bad input is refused", async (t) => {
  t.mock.method(console, "error", () => {});
  const rejected: RequestListener = (_req, res) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT" } }));
  };
  await withApp(rejected, async (url) => {
    const events = await lines(await ask(url, { question: "Hej" }));
    assert.match(events.at(-1).text, /GEMINI_API_KEY/);
    assert.equal((await ask(url, { question: "" })).status, 400);
    assert.equal((await ask(url, { question: "Hej", history: [{ role: "system", text: "x" }] })).status, 400);
  });
});
