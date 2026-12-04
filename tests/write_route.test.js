// « Écrire avec mon IA » on the web version (browser/backend.js): the page warns the learner from `done.truncated`,
// so the route must hand it over as the provider layer reports it. Same fake fetch as backend.test.js.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createFakeIDB } = require("./idb_fake.js");

globalThis.indexedDB = createFakeIDB({ latency: 0 });

const ROOT = path.join(__dirname, "..");
const PAGE = "https://example.github.io/Kenobi-tutor-IA/";
globalThis.document = { baseURI: PAGE };
globalThis.location = new URL(PAGE);

let finishReason = "stop";

function sseBody(text) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`));
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`));
      controller.close();
    }
  });
}

async function fakeFetch(input) {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.origin === "https://example.github.io") {
    const file = path.join(ROOT, url.pathname.replace("/Kenobi-tutor-IA/", ""));
    if (!fs.existsSync(file)) return new Response("not found", { status: 404 });
    return new Response(fs.readFileSync(file));
  }
  if (url.hostname === "llm.test") return new Response(sseBody("# Git en classe\n\n## Module 1 — Dépôt\n"), { headers: { "Content-Type": "text/event-stream" } });
  return new Response("unexpected", { status: 599 });
}

const Backend = require("../browser/backend.js");
Backend._internals.setNativeFetch(fakeFetch);
Backend._internals.setBasePath("/Kenobi-tutor-IA/");

const post = (route, body) => Backend.handle(new URL(`api/${route}`, PAGE).href, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
});

async function lastEvent(response) {
  const blocks = (await response.text()).split("\n\n").filter(Boolean);
  const block = blocks[blocks.length - 1];
  return [/^event: (.+)$/m.exec(block)?.[1], JSON.parse(/^data: (.+)$/m.exec(block)[1])];
}

test("the end of the course writing says whether the model was cut", async () => {
  await post("settings", { ai: { provider: "custom", baseUrl: "https://llm.test/v1", model: "stub-fast", apiKey: "sk-test-123456" } });
  const flags = [];
  for (const reason of ["length", "stop"]) {
    finishReason = reason;
    const response = await post("courses/write", { wish: "Je veux apprendre Git pour mes projets de classe." });
    assert.equal(response.status, 200);
    const [kind, done] = await lastEvent(response);
    assert.equal(kind, "done");
    assert.equal(done.markdown, "# Git en classe\n\n## Module 1 — Dépôt\n");
    flags.push(done.truncated);
  }
  assert.deepEqual(flags, [true, false]);
});
