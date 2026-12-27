import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import assert from "node:assert/strict";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { addOfficialTerms, buildPrompt, createCitationParser, searchQuery, type AnswerService } from "../src/answer.ts";
import { createApp, type AppOptions } from "../src/app.ts";
import { chunkSections, chunkTitle } from "../src/chunk.ts";
import { claudeService } from "../src/claude.ts";
import { loadDocuments, removeContentsLines } from "../src/documents.ts";
import { geminiService } from "../src/gemini.ts";
import { detectLanguage } from "../src/language.ts";
import type { Embedder } from "../src/embed.ts";
import { buildIndex, search } from "../src/search-index.ts";
import { sourceLink } from "../src/sources.ts";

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

/** Runs the chatbot against a stand-in for the AI service's server. */
async function runApp(
  api: RequestListener,
  service: (apiUrl: string) => AnswerService,
  run: (url: string) => Promise<void>,
  options: Partial<AppOptions> = {},
) {
  const apiServer = createServer(api);
  const apiUrl = await listen(apiServer);
  const app = createServer(createApp({ service: service(apiUrl), index: await sampleIndex(), embed: fakeEmbed, topK: 2, ...options }));
  try {
    await run(await listen(app));
  } finally {
    for (const server of [app, apiServer]) {
      server.closeAllConnections();
      server.close();
    }
  }
}

const withApp = (gemini: RequestListener, run: (url: string) => Promise<void>) =>
  runApp(gemini, (baseUrl) => geminiService(new GoogleGenAI({ apiKey: "test", httpOptions: { baseUrl } }), ["first-model", "second-model"]), run);

const withClaudeApp = (claude: RequestListener, run: (url: string) => Promise<void>, options?: Partial<AppOptions>) =>
  runApp(claude, (baseURL) => claudeService(new Anthropic({ apiKey: "test", baseURL, maxRetries: 0 }), "claude-haiku-5-5"), run, options);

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

/** Answers like Claude does: translations in one piece, answers as a stream. */
function claudeStandIn(requests: any[], stopReason = "end_turn"): RequestListener {
  return async (req, res) => {
    const body = JSON.parse(Buffer.concat(await req.toArray()).toString());
    requests.push(body);
    const message = { id: "m", type: "message", role: "assistant", model: body.model, content: [] as object[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!body.stream) {
      message.content.push({ type: "text", text: "Hvor højt er nettet ved sidelinjerne?" });
      return void res.setHeader("content-type", "application/json").end(JSON.stringify({ ...message, stop_reason: "end_turn" }));
    }
    res.setHeader("content-type", "text/event-stream");
    for (const event of [
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "91.4 cm [" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "1]." } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
}

test("Claude translates an English question for the search and streams a cited answer", async (t) => {
  t.mock.method(console, "log", () => {});
  const requests: any[] = [];
  await withClaudeApp(claudeStandIn(requests), async (url) => {
    const events = await lines(await ask(url, { question: "How high is the net?" }));
    assert.deepEqual(events.map((e) => e.type), ["sources", "text", "citation", "text"]);
    assert.match(events[0].sources[0].text, /91,4 cm/);
  });
  assert.deepEqual(requests.map((r) => [r.model, !!r.stream]), [["claude-haiku-5-5", false], ["claude-haiku-5-5", true]]);
  assert.match(requests[1].messages[0].content, /Question: How high is the net\?[\s\S]*Reply in English/);
});

test("an answer Claude could not finish says so, and visitors never see account problems", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  await withClaudeApp(claudeStandIn([], "max_tokens"), async (url) => {
    assert.equal((await lines(await ask(url, { question: "Hvor høj er nettet?" }))).at(-1).type, "notice");
  });
  const noCredit: RequestListener = (_req, res) => {
    const error = { type: "invalid_request_error", message: "Your credit balance is too low" };
    res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error }));
  };
  await withClaudeApp(noCredit, async (url) => {
    const last = (await lines(await ask(url, { question: "Hvor høj er nettet?" }))).at(-1);
    assert.deepEqual(last, { type: "error", text: "Chatbotten kan ikke svare lige nu. Prøv igen senere." });
  });
});

test("one visitor can't use up the questions of others, and the total is limited too", async (t) => {
  t.mock.method(console, "log", () => {});
  const requests: any[] = [];
  const limits = { perVisitorPerMinute: 2, perVisitorPerDay: 10, totalPerDay: 3, visitorHeader: "x-visitor" };
  await withClaudeApp(claudeStandIn(requests), async (url) => {
    const askAs = async (visitor: string) => {
      const response = await fetch(`${url}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-visitor": visitor },
        body: JSON.stringify({ question: "Hvor høj er nettet?" }),
      });
      return response.ok ? (await response.text(), "answered") : ((await response.json()) as { error: string }).error;
    };
    assert.equal(await askAs("1.1.1.1"), "answered");
    assert.equal(await askAs("1.1.1.1"), "answered");
    assert.match(await askAs("1.1.1.1"), /for hurtigt/);
    assert.equal(await askAs("2.2.2.2"), "answered");
    assert.match(await askAs("3.3.3.3"), /i morgen/);
    assert.equal((await fetch(url)).status, 200, "the page itself still opens");
  }, { limits });
  assert.equal(requests.length, 3, "questions over the limit cost nothing");
});

test("a long conversation only resends its latest turns", async (t) => {
  t.mock.method(console, "log", () => {});
  const requests: any[] = [];
  const history = ["første", "anden", "tredje"].map((word) => ({ role: "user", text: word + " x".repeat(2500) }));
  await withClaudeApp(claudeStandIn(requests), async (url) => {
    await lines(await ask(url, { question: "Hvor høj er nettet?", history }));
  });
  const prompt = requests.at(-1).messages[0].content;
  assert.doesNotMatch(prompt, /første/);
  assert.match(prompt, /anden[\s\S]*tredje/);
});

test("passages from a published document link to their page", () => {
  const sources = [{ file: "rules.pdf", url: "https://example.org/rules.pdf", sha256: "" }];
  assert.equal(sourceLink(sources, { id: "1", source: "rules.pdf", page: 7, text: "" }), "https://example.org/rules.pdf#page=7");
  assert.equal(sourceLink(sources, { id: "1", source: "notes.md", text: "" }), undefined);
});
