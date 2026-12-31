"use strict";
// settings.js mounted in a fake page (tests/helpers/settings_dom.js): no browser, no network, the server answered by
// fake responses. Shared by the tests of the settings dialog and of the course import dialog.

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Doc } = require("./settings_dom.js");

const ROOT = path.join(__dirname, "..", "..");
const SOURCES = ["browser/shared.js", "core.js", "settings.js"].map((name) => [name, fs.readFileSync(path.join(ROOT, name), "utf8")]);

const PROVIDERS = [
  { id: "mistral", label: "Mistral", baseUrl: "https://api.mistral.ai/v1", keyUrl: "https://console.mistral.ai/api-keys", keyless: false, keyOptional: false, editableUrl: false, envKey: false },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", keyUrl: "https://platform.openai.com/api-keys", keyless: false, keyOptional: false, editableUrl: false, envKey: false },
  { id: "ollama", label: "Ollama (sur cet ordinateur)", baseUrl: "http://127.0.0.1:11434/v1", keyUrl: "", keyless: true, keyOptional: false, editableUrl: true, envKey: false },
  { id: "custom", label: "Autre service compatible OpenAI", baseUrl: "", keyUrl: "", keyless: false, keyOptional: true, editableUrl: true, envKey: false }
];

// What api/settings gives the page (settings.py `public()`), with a model plugged unless told otherwise.
function publicInfo({ ai = {}, voice = {}, ...rest } = {}) {
  return {
    learner: { name: "Ada", about: "Débutante" },
    ai: { provider: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-test", reasoning: "none",
      hasKey: true, keySource: "saved", configured: true, ...ai },
    voice: { engine: "local", local: { voice: "pierre" }, mistral: { hasKey: false, ownKey: false, voice: "voice_589" },
      elevenlabs: { hasKey: false, voice: "", voiceName: "", model: "eleven_flash_v2_5" }, swissNumbers: false, fillers: true, ...voice },
    providers: PROVIDERS,
    mistralVoices: [{ id: "voice_589", label: "Léa" }],
    localVoices: [{ id: "pierre", label: "Pierre" }, { id: "jessica", label: "Jessica" }],
    editable: true,
    mode: "server",
    ...rest
  };
}

// The web version: everything in the browser, with a vault for the keys.
const webInfo = (extra = {}) => publicInfo({
  mode: "browser", vault: { mode: "device", locked: false }, voice: { local: { voice: "pierre", url: "", paired: false } }, ...extra
});

const VOICE_STATUS = { ready: true, problem: "", engine: "local", label: "Voix locale",
  local: { installed: true, installing: false, voice: "pierre", stt: "small" } };

const tick = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const events = (...pairs) => pairs.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
const file = (name, content) => ({
  name, size: Buffer.byteLength(content), text: async () => content,
  arrayBuffer: async () => { const bytes = Buffer.from(content, "utf8"); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length); }
});

// A response body that ends after its chunks, without anything to say it is over.
function streamOf(chunks) {
  let index = 0;
  const encoder = new TextEncoder();
  return {
    ok: true, status: 200, json: async () => ({}),
    body: { getReader: () => ({ read: async () => (index < chunks.length
      ? { done: false, value: encoder.encode(chunks[index++]) } : { done: true, value: undefined }) }) }
  };
}

function mount({ payload = publicInfo(), backend = "server", routes = {}, voiceStatus = VOICE_STATUS } = {}) {
  const doc = new Doc();
  const calls = [];
  const timers = [];
  const ctx = {
    console, TextEncoder, TextDecoder, AbortController, URL, Blob,
    // Long timers (install polling, reload after an import) wait in `timers` for the test to run them: they would keep the
    // process alive.
    setTimeout: (run, delay) => {
      if (!(delay > 100)) return setTimeout(run, delay);
      timers.push({ run, delay });
      return timers[timers.length - 1];
    },
    clearTimeout: (id) => (timers.includes(id) ? timers.splice(timers.indexOf(id), 1) : clearTimeout(id)),
    document: doc, navigator: {}, isSecureContext: false, KENOBI_BACKEND: backend,
    Audio: class { play() { return Promise.resolve(); } },
    location: { reload() { ctx.reloaded = true; } }
  };
  ctx.fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    let body = init.body;
    try { body = JSON.parse(init.body); } catch { /* not JSON (a backup file) */ }
    calls.push({ path: url, method, body });
    if (routes[url]) return routes[url](method, body, init);
    if (url === "api/settings" && method === "GET") return json(200, payload);
    if (url === "api/voice/status") return json(200, voiceStatus);
    throw new Error(`route not planned by the test: ${method} ${url}`);
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const [name, source] of SOURCES) vm.runInContext(source, ctx, { filename: name });
  for (const id of ["settings-dialog", "import-dialog", "confirm-dialog"]) doc.createStatic(id, "dialog");
  const settings = ctx.KenobiSettings;
  settings.init({ onSaved() {}, onCourse() {}, toast() {} });
  const posted = (route) => calls.filter((call) => call.path === route && call.method === "POST");
  return { settings, doc, calls, ctx, posted, timers };
}

// A backup file, a course or a provider can hold anything: every value ends with markup, the ones that should be numbers
// included. `kept` names the fields that choose what is drawn (an engine, a mode).
const MARKUP = "\"'></textarea><img src=x onerror=alert(1)>";
const poisoned = (value, kept = []) => (Array.isArray(value) ? value.map((item) => poisoned(item, kept))
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, kept.includes(key) ? item : poisoned(item, kept)]))
  : typeof value === "string" || typeof value === "number" ? `${value}${MARKUP}` : value);

const q = (doc, selector) => doc.querySelector(selector);
const qa = (doc, selector) => doc.querySelectorAll(selector);
const dialogHtml = (doc, id) => doc.getElementById(id).innerHTML;
const panelHtml = (doc) => dialogHtml(doc, "settings-body") + (doc.getElementById("ai-provider-fields")?.innerHTML || "");
const tabButton = (doc, name) => q(doc, `#settings-dialog [role=tab][data-tab="${name}"]`);
const choose = (control, value) => { control.value = value; control.emit("change"); };
const type = (control, value) => { control.value = value; control.emit("input"); };
// An answer that the test gives when it wants: `route` waits for it, `release(value)` sends it.
function later() {
  const gate = {};
  gate.promise = new Promise((resolve) => { gate.release = resolve; });
  gate.route = () => gate.promise;
  return gate;
}
function pick(doc, name, value) {
  qa(doc, `input[name="${name}"]`).forEach((radio) => { radio.checked = radio.attrs.value === value; });
  q(doc, `input[name="${name}"][value="${value}"]`).emit("change");
}

module.exports = {
  publicInfo, webInfo, mount, tick, json, events, file, streamOf, later, q, qa, dialogHtml, panelHtml, tabButton, choose, type, pick,
  VOICE_STATUS, MARKUP, poisoned
};
