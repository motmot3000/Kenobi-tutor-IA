// Shared set-up of the web-version tests (browser/backend.js): the page address, a fake fetch that serves the
// repository's files and fake services, tabs of one browser, and helpers to call the routes. A fake IndexedDB (a store
// without IndexedDB refuses to write), no network.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { createFakeIDB, sleep } = require("./idb_fake.js");

const ROOT = path.join(__dirname, "..");
const HOST = "https://example.github.io";
const BASE = "/Kenobi-tutor-IA/";
const PAGE = `${HOST}${BASE}`;
globalThis.document = { baseURI: PAGE };
globalThis.location = new URL(PAGE);
// No Web Locks, whatever the version of Node: a page served over plain HTTP has none, and nothing may be lost there either.
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true, writable: true });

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

// What the fake services received: { host, path, headers }.
const outbound = [];

// The files of the app come from the repository; every `.test` host is a fake service: a model that answers « ok » and
// lists one model, except `refused.test`, which refuses its key.
async function fakeFetch(input, init = {}) {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.origin === HOST) {
    const file = path.join(ROOT, decodeURIComponent(url.pathname).replace(/^\/(Kenobi-tutor-IA|a\$&b)\//, ""));
    return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response("not found", { status: 404 });
  }
  if (!url.hostname.endsWith(".test")) return new Response("unexpected", { status: 599 });
  outbound.push({ host: url.host, path: url.pathname, headers: Object.fromEntries(new Headers(init.headers || input.headers || {}).entries()) });
  if (url.hostname === "refused.test") return Response.json({ error: { message: "Clé refusée" } }, { status: 401 });
  if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "stub-fast" }] });
  return new Response(sseBody("ok"), { headers: { "Content-Type": "text/event-stream" } });
}

// One tab of the page: its own copies of every module of the web version, on the current fake IndexedDB.
function openTab({ fetch = fakeFetch } = {}) {
  const folder = path.join(ROOT, "browser") + path.sep;
  for (const file of Object.keys(require.cache)) if (file.startsWith(folder)) delete require.cache[file];
  const Backend = require("../browser/backend.js");
  Backend._internals.setNativeFetch(fetch);
  Backend._internals.setBasePath(BASE);
  const api = (route, init) => Backend.handle(new URL(`api/${route}`, globalThis.document.baseURI).href, init);
  const post = (route, body, headers = {}) => api(route, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
  });
  const json = async (response) => response.json();
  // The state as the page opens it, with its version tag.
  const state = async () => {
    const response = await api("state");
    return { value: await response.json(), tag: response.headers.get("ETag").replace(/"/g, "") };
  };
  return { Backend, Vault: require("../browser/vault.js"), Store: require("../browser/store.js"), api, post, json, state };
}

// A browser that never opened Kenobi, and its first tab.
function freshProfile(options = {}) {
  const idb = createFakeIDB({ latency: 0, ...options });
  globalThis.indexedDB = idb;
  outbound.length = 0;
  return { idb, tab: openTab() };
}

// The tab of the tests that need only one.
const { idb, tab } = freshProfile();
const { Backend, Store, api, post } = tab;
const currentTag = async () => (await (await api("state/tag")).json()).tag;
const ifMatch = (tag) => ({ "If-Match": `"${tag}"` });

// Every operation of the store takes a few milliseconds, as in a browser: those of two saves overlap.
async function withLatency(work) {
  idb.latency = 10;
  try {
    return await work();
  } finally {
    idb.latency = 0;
  }
}

module.exports = { HOST, BASE, PAGE, Backend, Store, idb, api, post, currentTag, ifMatch, sleep, withLatency, openTab, freshProfile,
  fakeFetch, outbound };
