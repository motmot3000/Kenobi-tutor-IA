// Shared set-up of the web-version tests on settings and state (browser/backend.js): the page address, a fake fetch that
// serves the repository's files and two providers, and helpers to call the routes. A fake IndexedDB (a store without
// IndexedDB refuses to write), no network.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { createFakeIDB } = require("./idb_fake.js");

globalThis.indexedDB = createFakeIDB({ latency: 0 });

const ROOT = path.join(__dirname, "..");
const PAGE = "https://example.github.io/Kenobi-tutor-IA/";
globalThis.document = { baseURI: PAGE };
globalThis.location = new URL(PAGE);

function sseBody(text) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`));
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
      controller.close();
    }
  });
}

async function fakeFetch(input) {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.origin === "https://example.github.io") {
    const file = path.join(ROOT, url.pathname.replace("/Kenobi-tutor-IA/", ""));
    return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response("not found", { status: 404 });
  }
  if (url.hostname === "llm.test") return new Response(sseBody("ok"), { headers: { "Content-Type": "text/event-stream" } });
  if (url.hostname === "refused.test") {
    return new Response(JSON.stringify({ error: { message: "Clé refusée" } }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  return new Response("unexpected", { status: 599 });
}

const Backend = require("../browser/backend.js");
const Store = require("../browser/store.js");
Backend._internals.setNativeFetch(fakeFetch);
Backend._internals.setBasePath("/Kenobi-tutor-IA/");

const api = (route, init) => Backend.handle(new URL(`api/${route}`, PAGE).href, init);
const post = (route, body, headers = {}) => api(route, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
});
const currentTag = async () => (await (await api("state/tag")).json()).tag;
const ifMatch = (tag) => ({ "If-Match": `"${tag}"` });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every read and write of the store takes a few milliseconds, as IndexedDB does: operations of two saves overlap.
async function withLatency(work) {
  const original = { get: Store.get, set: Store.set };
  Store.get = async (...args) => { await sleep(10); return original.get(...args); };
  Store.set = async (...args) => { await sleep(10); return original.set(...args); };
  try {
    return await work();
  } finally {
    Object.assign(Store, original);
  }
}

module.exports = { Backend, Store, api, post, currentTag, ifMatch, sleep, withLatency };
