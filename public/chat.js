const log = document.getElementById("log");
const form = document.getElementById("form");
const input = document.getElementById("question");
const send = document.getElementById("send");
const examples = document.getElementById("examples");
const history = [];

function add(parent, tag, className, text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.textContent = text; // never HTML: answers and documents are untrusted text
  parent.append(el);
  return el;
}

async function* readLines(body) {
  let buffer = "";
  for await (const part of body.pipeThrough(new TextDecoderStream())) {
    buffer += part;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) if (line) yield JSON.parse(line);
  }
}

for (const example of examples.querySelectorAll("button")) {
  example.onclick = () => {
    input.value = example.textContent;
    form.requestSubmit();
  };
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const question = input.value.trim();
  if (!question || send.disabled) return;
  input.value = "";
  send.disabled = true;
  document.body.classList.remove("landing");
  add(log, "div", "turn user", question);
  const turn = add(log, "div", "turn");
  const text = add(turn, "div", "text");
  const status = add(turn, "div", "status", "Søger i reglerne…");
  turn.scrollIntoView({ block: "end" });

  let sources = [];
  let answer = "";
  let failed = false;
  let lastCited = null;
  const shown = new Map();

  function cite(index) {
    if (!sources[index]) return;
    if (!shown.has(index)) {
      const number = shown.size + 1;
      const box = add(turn, "details");
      const summary = add(box, "summary");
      add(summary, "span", "chip", number);
      add(summary, "span", "", sources[index].title);
      add(box, "p", "", sources[index].text);
      if (sources[index].url) {
        const link = add(box, "a", "original", "Læs i det originale dokument");
        link.href = sources[index].url;
        link.target = "_blank";
        link.rel = "noopener";
      }
      shown.set(index, { number, box });
    }
    if (lastCited === index) return;
    lastCited = index;
    const { number, box } = shown.get(index);
    const button = add(text, "button", "chip cite", number);
    button.type = "button";
    button.setAttribute("aria-label", `Vis kilde ${number}`);
    button.onclick = () => { box.open = true; box.scrollIntoView({ block: "nearest" }); };
  }

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, history }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    for await (const event of readLines(response.body)) {
      if (event.type === "sources") { sources = event.sources; status.textContent = "Skriver et svar…"; }
      if (event.type === "text") {
        status.remove();
        text.append(event.text);
        answer += event.text;
        if (event.text.trim()) lastCited = null;
      }
      if (event.type === "citation") cite(event.source);
      if (event.type === "notice") add(turn, "div", "problem", event.text);
      if (event.type === "error") { failed = true; add(turn, "div", "problem", event.text); }
      if (log.scrollHeight - log.scrollTop - log.clientHeight < 200) log.scrollTop = log.scrollHeight;
    }
  } catch (error) {
    failed = true;
    add(turn, "div", "problem", error instanceof TypeError ? "Der er ingen forbindelse til chatbotten. Prøv igen om lidt." : error.message);
  }
  status.remove();
  if (!failed && answer.trim()) history.push({ role: "user", text: question }, { role: "assistant", text: answer });
  send.disabled = false;
  input.focus();
});
