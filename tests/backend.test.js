// The web version's backend (browser/backend.js), vault and storage, in Node: a fake IndexedDB (a store without
// IndexedDB refuses to write), Web Crypto from Node, static files read from the repository, providers answered by a
// fake fetch.
//
// The backend is shared by all tests (one store, one vault), but no test relies on another one: each prepares what it
// needs with plugModel, openSession and saveNotes, so any of them can run alone (node --test --test-name-pattern).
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

const providerCalls = [];
let providerReply = ["Bonjour, ", "c'est Kenobi."];

function sseBody(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const text of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`));
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
      controller.close();
    }
  });
}

// Static files of the app come from the repository; the AI provider is a fake that streams providerReply.
async function fakeFetch(input, init = {}) {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.origin === "https://example.github.io") {
    const file = path.join(ROOT, url.pathname.replace("/Kenobi-tutor-IA/", ""));
    if (!fs.existsSync(file)) return new Response("not found", { status: 404 });
    return new Response(fs.readFileSync(file));
  }
  if (url.hostname === "llm.test") {
    const headers = new Headers(init.headers || (typeof input === "object" ? input.headers : undefined));
    providerCalls.push({ url: url.href, headers: Object.fromEntries(headers.entries()), body: init.body ? JSON.parse(init.body) : null });
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "stub-fast" }, { id: "stub-embed" }] });
    return new Response(sseBody(providerReply), { headers: { "Content-Type": "text/event-stream" } });
  }
  return new Response("unexpected", { status: 599 });
}

const Backend = require("../browser/backend.js");
const Vault = require("../browser/vault.js");
Backend._internals.setNativeFetch(fakeFetch);
Backend._internals.setBasePath("/Kenobi-tutor-IA/");

const api = (route, init) => Backend.handle(new URL(`api/${route}`, PAGE).href, init);
const post = (route, body, headers = {}) => api(route, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
});

async function events(response) {
  const text = await response.text();
  return text.split("\n\n").filter(Boolean).map((block) => {
    const kind = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.+)$/m.exec(block)?.[1];
    return [kind, data ? JSON.parse(data) : null];
  });
}

const KEY = "sk-test-123456";

// A model at the fake provider, with its key in the vault.
async function plugModel() {
  const info = await (await post("settings", {
    ai: { provider: "custom", baseUrl: "https://llm.test/v1", model: "stub-fast", apiKey: KEY, reasoning: "none" }
  })).json();
  assert.equal(info.ai.configured, true);
  assert.equal(await Vault.get("ai"), KEY);
}

async function saveState(change) {
  const response = await api("state");
  const tag = response.headers.get("ETag").replace(/"/g, "");
  const state = await response.json();
  change(state);
  assert.equal((await post("state", state, { "If-Match": `"${tag}"` })).status, 200);
  return state;
}

async function openState() {
  const response = await api("state");
  return { state: await response.json(), tag: response.headers.get("ETag").replace(/"/g, "") };
}

// The session "session-web-1" on the first lesson of the first course, created once.
async function openSession() {
  const state = await saveState((current) => {
    const course = current.courses[0];
    if (course.sessions.some((session) => session.id === "session-web-1")) return;
    const lesson = course.modules[0].lessons[0];
    const now = new Date().toISOString();
    course.sessions.push({
      id: "session-web-1", title: lesson.title, startedAt: now, updatedAt: now, duration: "", status: "active",
      lessonId: lesson.id, summary: "", messages: [{ id: "message-1", role: "user", createdAt: now, content: "Bonjour" }]
    });
  });
  return state.courses[0].modules[0].lessons[0];
}

test("health says no model is plugged at first", async () => {
  const value = await (await api("health")).json();
  assert.equal(value.mode, "browser");
  assert.equal(value.agent.configured, false);
});

test("the built-in courses are served with a version tag", async () => {
  const response = await api("state");
  assert.equal(response.status, 200);
  const tag = response.headers.get("ETag").replace(/"/g, "");
  const state = await response.json();
  assert.deepEqual(state.courses.map((item) => item.id), ["python", "linux", "git", "javascript", "cpp"]);
  assert.equal((await (await api("state/tag")).json()).tag, tag);
});

test("a course shipped after the learner started joins once; removed on an old page, it stays removed", async () => {
  const Store = require("../browser/store.js");
  const before = (await (await api("state")).json());
  const old = JSON.parse(JSON.stringify(before)); // a page of the time when Python was the only course
  old.courses = old.courses.filter((item) => item.id === "python");
  delete old.builtinCourses;
  await Store.set("state", { state: old, tag: "b-before-linux-and-git" });
  const served = await (await api("state")).json();
  assert.deepEqual(served.courses.map((item) => item.id), ["python", "linux", "git", "javascript", "cpp"]);
  assert.deepEqual(served.builtinCourses, ["python", "linux", "git", "javascript", "cpp"]);
  // The old page saves without the list: the new courses join the saved state, then it removes Linux.
  assert.equal((await post("state", old, { "If-Match": '"b-before-linux-and-git"' })).status, 200);
  const saved = (await Store.get("state")).state;
  assert.deepEqual(saved.courses.map((item) => item.id), ["python", "linux", "git", "javascript", "cpp"]);
  const page = JSON.parse(JSON.stringify(saved));
  page.courses = page.courses.filter((item) => item.id !== "linux");
  delete page.builtinCourses;
  const tag = (await Store.get("state")).tag;
  assert.equal((await post("state", page, { "If-Match": `"${tag}"` })).status, 200);
  const after = await (await api("state")).json();
  assert.deepEqual(after.courses.map((item) => item.id), ["python", "git", "javascript", "cpp"]);
  assert.deepEqual(after.builtinCourses, ["python", "linux", "git", "javascript", "cpp"]);
  await Store.set("state", { state: before, tag: "b-restored" });
});

test("a stale page is refused, a fresh one saves", async () => {
  const response = await api("state");
  const tag = response.headers.get("ETag").replace(/"/g, "");
  const state = await response.json();
  state.courses[0].memory.notes = "Page A";
  const saved = await post("state", state, { "If-Match": `"${tag}"` });
  assert.equal(saved.status, 200);
  const next = (await saved.json()).tag;
  assert.notEqual(next, tag);
  state.courses[0].memory.notes = "Page B";
  const stale = await post("state", state, { "If-Match": `"${tag}"` });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: "L’état a changé ailleurs (appel, autre onglet) : la page le relit.", conflict: true, tag: next });
  const invalid = await post("state", { version: 1 });
  assert.equal(invalid.status, 400);
});

test("settings never give a key back, and a key follows its provider", async () => {
  let info = await (await post("settings", { ai: { provider: "custom", baseUrl: "https://llm.test/v1", model: "stub-fast", apiKey: KEY } })).json();
  assert.equal(info.ai.configured, true);
  assert.equal(info.ai.hasKey, true);
  assert.doesNotMatch(JSON.stringify(info), new RegExp(KEY));
  assert.equal(await Vault.get("ai"), KEY);
  info = await (await post("settings", { ai: { baseUrl: "https://other.test/v1" } })).json();
  assert.equal(info.ai.hasKey, false, "another address forgets the key");
  info = await (await post("settings", { ai: { baseUrl: "https://llm.test/v1", apiKey: KEY } })).json();
  assert.equal(info.ai.hasKey, true);
  const refused = await post("settings", { ai: { apiKey: "sk with spaces" } });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /Clé d’API illisible/);
});

test("extra-high reasoning is a valid setting and an unknown one is refused", async () => {
  await plugModel();
  let info = await (await post("settings", { ai: { reasoning: "xhigh" } })).json();
  assert.equal(info.ai.reasoning, "xhigh");
  const refused = await post("settings", { ai: { reasoning: "énorme" } });
  assert.equal(refused.status, 400);
  info = await (await post("settings", { ai: { reasoning: "none" } })).json();
  assert.equal(info.ai.reasoning, "none");
});

test("model list and test go to the provider with the saved key", async () => {
  await plugModel();
  const models = await (await post("settings/models", { ai: { provider: "custom", baseUrl: "https://llm.test/v1" } })).json();
  assert.deepEqual(models.models.map((item) => item.id), ["stub-fast"]);
  assert.equal(providerCalls.at(-1).headers.authorization, `Bearer ${KEY}`);
  providerReply = ["ok"];
  const result = await (await post("settings/test", {})).json();
  assert.equal(result.ok, true);
  assert.equal(result.model, "stub-fast");
});

test("a chat turn streams the tutor's answer built from the saved state", async () => {
  await plugModel();
  const lesson = await openSession();
  providerReply = ["Bonjour, ", "c'est Kenobi."];
  const response = await post("chat/stream", { sessionId: "session-web-1", message: "Bonjour", terminal: "closed" });
  assert.equal(response.headers.get("Content-Type"), "text/event-stream; charset=utf-8");
  const list = await events(response);
  assert.deepEqual(list.filter(([kind]) => kind === "delta").map(([, data]) => data.text).join(""), "Bonjour, c'est Kenobi.");
  assert.equal(list.at(-1)[0], "done");
  const sent = providerCalls.at(-1).body;
  assert.equal(sent.model, "stub-fast");
  assert.match(sent.messages[0].content, /Tu es Kenobi/);
  assert.match(sent.messages[0].content, new RegExp(lesson.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("the call greets for the place the learner is at and answers apart from the session", async () => {
  await plugModel();
  const state = await (await api("state")).json();
  const lesson = state.courses[0].modules[0].lessons[0];
  const before = JSON.stringify(state.courses[0].sessions);
  const greeting = await (await post("call/greeting", { place: { view: "course", courseId: "python" } })).json();
  assert.match(greeting.text, /^Salut( \S+)? ! Comment ça se passe avec Python \? Où est-ce que tu en es \?/);
  assert.equal(greeting.audio, undefined, "no voice ready here: the sentence alone");
  providerReply = ["Le if ", "filtre."];
  const response = await post("call/turn", {
    text: "C'est quoi un if ?", place: { view: "lesson", courseId: "python", lessonId: lesson.id },
    history: [{ role: "assistant", content: greeting.text }]
  });
  const list = await events(response);
  assert.equal(list.find(([kind]) => kind === "transcript")[1].text, "C'est quoi un if ?");
  assert.equal(list.filter(([kind]) => kind === "delta").map(([, data]) => data.text).join(""), "Le if filtre.");
  assert.equal(list.at(-1)[0], "done");
  const sent = providerCalls.at(-1).body;
  assert.match(sent.messages[0].content, /L'APPEL — /);
  assert.match(sent.messages[0].content, new RegExp(`la leçon « ${lesson.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} »`));
  assert.deepEqual(sent.messages.slice(1).map((message) => message.role), ["user", "assistant", "user"]);
  assert.match(sent.messages.at(-1).content, /^C'est quoi un if \?\n\n\[Interface — appel/);
  assert.equal(JSON.stringify((await (await api("state")).json()).courses[0].sessions), before, "nothing written in the sessions");
  assert.equal((await post("call/turn", { audio: "pas du base64 !" })).status, 400);
  assert.equal((await post("call/turn", { audio: Buffer.from("pas un WAV").toString("base64") })).status, 400, "said before the stream answers 200");
  assert.equal((await post("call/turn", {})).status, 400);
});

test("documents, memory and template are served as Markdown", async () => {
  await saveState((state) => { state.courses[0].memory.notes = "Page A"; });
  const source = await api("courses/source?courseId=python");
  assert.equal(source.status, 200);
  assert.match(await source.text(), /^# Parcours de formation Python/);
  const linux = await api("courses/source?courseId=linux");
  assert.equal(linux.status, 200);
  assert.match(await linux.text(), /^# Parcours de formation Linux/);
  const git = await api("courses/source?courseId=git");
  assert.equal(git.status, 200);
  assert.match(await git.text(), /^# Parcours de formation Git/);
  const javascript = await api("courses/source?courseId=javascript");
  assert.equal(javascript.status, 200);
  assert.match(await javascript.text(), /^# Parcours de formation JavaScript/);
  const cpp = await api("courses/source?courseId=cpp");
  assert.equal(cpp.status, 200);
  assert.match(await cpp.text(), /## Module 19 — C\+\+ à l’ère de l’IA/);
  const memory = await api("memory?courseId=python&download=1");
  assert.match(memory.headers.get("Content-Disposition"), /python-MEMORY\.md/);
  assert.match(await memory.text(), /Page A/);
  const template = await api("courses/template");
  assert.match(await template.text(), /^# Titre du cours/);
  assert.equal((await api("memory?courseId=../x")).status, 400);
});

test("bridges are downloaded with this page's address written in them", async () => {
  const terminal = await (await api("terminal/pont")).text();
  assert.match(terminal, /EMBEDDED_KENOBI_URL = "https:\/\/example\.github\.io\/Kenobi-tutor-IA\/"/);
  assert.equal((await (await api("terminal")).json()).reason, "remote");
});

test("a backup holds everything but the keys, and restores", async () => {
  await plugModel();
  const backup = await (await api("backup")).json();
  assert.equal(backup.app, "kenobi");
  assert.doesNotMatch(JSON.stringify(backup), new RegExp(KEY));
  backup.state.courses[0].memory.notes = "Restaurée";
  const restored = await post("backup", backup);
  assert.equal(restored.status, 200);
  assert.equal((await (await api("state")).json()).courses[0].memory.notes, "Restaurée");
  assert.equal((await post("backup", { app: "autre" })).status, 400);
});

test("the vault locks with a passphrase and forgets on demand", async () => {
  await plugModel();
  await openSession();
  assert.equal((await Vault.status()).mode, "device");
  let info = await (await post("settings/vault", { action: "mode", mode: "passphrase", passphrase: "court" })).json();
  assert.match(info.error, /trop courte/);
  info = await (await post("settings/vault", { action: "mode", mode: "passphrase", passphrase: "une phrase assez longue" })).json();
  assert.equal(info.vault.mode, "passphrase");
  await post("settings/vault", { action: "lock" });
  const health = await (await api("health")).json();
  assert.match(health.agent.problem, /verrouillées/);
  const locked = await post("chat/stream", { sessionId: "session-web-1", message: "Bonjour" });
  assert.equal(locked.status, 423);
  assert.equal((await post("settings/vault", { action: "unlock", passphrase: "mauvaise phrase" })).status, 403);
  info = await (await post("settings/vault", { action: "unlock", passphrase: "une phrase assez longue" })).json();
  assert.equal(info.vault.locked, false);
  assert.equal(await Vault.get("ai"), KEY);
  info = await (await post("settings/vault", { action: "mode", mode: "session" })).json();
  assert.equal(info.vault.mode, "session");
  assert.equal(await Vault.get("ai"), KEY, "the visit keeps its keys in memory");
  info = await (await post("settings/vault", { action: "forget" })).json();
  assert.equal(info.ai.hasKey, false);
  assert.equal(info.vault.mode, "session", "forgetting the keys keeps the chosen mode");
});

test("the visit-only mode survives a reload of the page", async () => {
  const Store = require("../browser/store.js");
  await post("settings/vault", { action: "mode", mode: "session" });
  assert.equal(await Store.get("vault-mode"), "session");
  assert.equal(await Store.get("vault"), undefined, "nothing written");
  await post("settings/vault", { action: "mode", mode: "device" });
  assert.equal(await Store.get("vault-mode"), undefined);
});

test("voice bridge pairing codes are checked", async () => {
  const bad = await post("settings", { voice: { local: { code: "pas-un-code" } } });
  assert.equal(bad.status, 400);
  assert.doesNotMatch((await bad.json()).error, /819\d/, "the bridge shows its own code: an example of another port would mislead");
  const info = await (await post("settings", { voice: { engine: "local", local: { code: `8196-${"a".repeat(43)}` } } })).json();
  assert.equal(info.voice.local.paired, true);
  assert.equal(info.voice.local.url, "http://127.0.0.1:8196");
  assert.doesNotMatch(JSON.stringify(info), /aaaaaaaaaaaa/);
});

test("another speech server keeps the names of its models and voice, the paired bridge does not", async () => {
  const names = { sttModel: "Systran/faster-whisper-small", ttsModel: "speaches-ai/piper-fr_FR-siwis-medium", ttsVoice: "siwis" };
  const other = await (await post("settings", { voice: { engine: "local", local: { url: "http://127.0.0.1:8000", token: "jeton-secret", ...names } } })).json();
  assert.equal(other.voice.local.bridge, false);
  assert.deepEqual({ sttModel: other.voice.local.sttModel, ttsModel: other.voice.local.ttsModel, ttsVoice: other.voice.local.ttsVoice }, names);
  assert.doesNotMatch(JSON.stringify(other), /jeton-secret/);
  assert.equal((await post("settings", { voice: { local: { sttModel: "pas un nom !" } } })).status, 400);
  assert.equal((await post("settings", { voice: { local: { ttsVoice: "voix/avec/barres" } } })).status, 400);
  const paired = await (await post("settings", { voice: { local: { code: `8196-${"a".repeat(43)}` } } })).json();
  assert.equal(paired.voice.local.bridge, true);
  assert.deepEqual([paired.voice.local.sttModel, paired.voice.local.ttsModel, paired.voice.local.ttsVoice], ["", "", ""]);
  const again = await (await post("settings", { voice: { local: { url: "http://127.0.0.1:8000", ...names } } })).json();
  assert.equal(again.voice.local.ttsVoice, "siwis");
  const unpaired = await (await post("settings", { voice: { local: { clear: true } } })).json();
  assert.deepEqual([unpaired.voice.local.paired, unpaired.voice.local.sttModel, unpaired.voice.local.ttsVoice], [false, "", ""]);
});

test("an unknown path is a 404, a known one asked another way a 405 that says how to ask", async () => {
  for (const [method, route, status, allow] of [["GET", "nope", 404, null], ["PUT", "nope", 404, null], ["DELETE", "state", 405, "GET, HEAD, POST"],
    ["GET", "chat", 405, "POST"], ["HEAD", "chat", 405, "POST"], ["POST", "health", 405, "GET, HEAD"], ["PATCH", "settings/vault", 405, "POST"]]) {
    const response = await api(route, { method });
    assert.deepEqual([response.status, response.headers.get("Allow")], [status, allow], `${method} ${route}`);
    if (method !== "HEAD") assert.equal((await response.json()).error, status === 404 ? "Route API inconnue." : "Méthode HTTP non autorisée.");
  }
  const head = await api("courses/template", { method: "HEAD" });
  assert.deepEqual([head.status, head.headers.get("Content-Disposition"), await head.text()], [200, 'attachment; filename="modele-de-cours.md"', ""]);
});

test("a course document shows in a tab and downloads as Markdown", async () => {
  const shown = await api("courses/source?courseId=python");
  assert.deepEqual([shown.headers.get("Content-Type"), shown.headers.get("Content-Disposition")], ["text/plain; charset=utf-8", null]);
  const saved = await api("courses/source?courseId=python&download=1");
  assert.deepEqual([saved.headers.get("Content-Type"), saved.headers.get("Content-Disposition")],
    ["text/markdown; charset=utf-8", 'attachment; filename="python.md"']);
  assert.equal((await api(`courses/source?courseId=${"a".repeat(101)}`)).status, 400);
});

test("a version tag loses the quotes around it, not those inside", async () => {
  const { state, tag } = await openState();
  for (const header of [`"${tag}"`, ` "${tag}" `, tag]) assert.equal((await post("state", state, { "If-Match": header })).status, 200, header);
  assert.equal((await post("state", state, { "If-Match": `"${tag.slice(0, 5)}"${tag.slice(5)}"` })).status, 409);
});

test("half of an emoji, cut by a program, does not stay in the progress", async () => {
  const { state, tag } = await openState();
  state.courses[0].memory.notes = "coupé \ud83d, entier \ud83d\ude00, texte \\ud83d";
  assert.equal((await post("state", state, { "If-Match": `"${tag}"` })).status, 200);
  const { state: saved, tag: next } = await openState();
  assert.equal(saved.courses[0].memory.notes, "coupé \ufffd, entier \ud83d\ude00, texte \\ud83d");
  saved.courses[0].memory.notes = "";
  assert.equal((await post("state", saved, { "If-Match": `"${next}"` })).status, 200);
});

test("a stream that stops by itself says so", async (context) => {
  const Providers = require("../browser/providers.js");
  await plugModel();
  await openSession();
  context.mock.method(Providers, "streamChat", async function* () {
    yield ["delta", "Bon"];
    throw new Providers.ProviderError(499, "Réponse interrompue.", "cancelled");
  });
  const list = await events(await post("chat/stream", { sessionId: "session-web-1", message: "Bonjour" }));
  assert.deepEqual(list, [["delta", { text: "Bon" }], ["error", { message: "Réponse interrompue.", status: 499 }]]);
});

test("a request that the page gives up is over at once, and stops the model", async (context) => {
  await plugModel();
  await openSession();
  let asked = null;
  Backend._internals.setNativeFetch((input, init) => {
    if (!String(input).includes("llm.test")) return fakeFetch(input, init);
    asked = init.signal;
    return new Promise(() => {}); // a model that never answers
  });
  context.after(() => Backend._internals.setNativeFetch(fakeFetch));
  const controller = new AbortController();
  const answer = api("chat", { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: "session-web-1", message: "Bonjour" }) });
  while (!asked) await new Promise((resolve) => setTimeout(resolve, 1));
  controller.abort();
  await assert.rejects(answer, { name: "AbortError" });
  assert.equal(asked.aborted, true, "the provider is told to stop");
  await assert.rejects(api("health", { signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("a failure of the tutor is not taken for a model that works", async (context) => {
  await plugModel();
  const Tutor = require("../browser/tutor.js");
  const logged = context.mock.method(console, "error", () => {});
  context.mock.method(Tutor, "status", () => { throw new TypeError("bug"); });
  assert.equal((await api("health")).status, 500);
  assert.equal(logged.mock.callCount(), 1, "and it leaves a trace");
});

// The same refusals as server.py `_read_json_body` (tests/test_server.py): same status, same words.
test("a body must be a JSON object, in valid UTF-8, and is limited in bytes", async () => {
  const send = (route, body) => api(route, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  for (const route of ["state", "chat", "chat/stream", "settings", "settings/models", "settings/test", "settings/vault", "courses/import",
    "courses/write", "voice/install", "voice/test", "voice/voices", "call/phrases", "call/greeting", "call/turn"]) {
    for (const body of ["[]", "null", '"texte"', "3"]) {
      const response = await send(route, body);
      assert.equal(response.status, 400, `${route} ${body}`);
      assert.equal((await response.json()).error, "Un objet JSON est attendu.");
    }
  }
  for (const body of ["\ufeff{}", '{"a": NaN}', new Uint8Array([0x7b, 0xff, 0x7d])]) {
    const response = await send("state", body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "Corps JSON invalide.");
  }
  assert.equal((await post("backup", [])).status, 400, "a wrong backup file keeps its own message");
  assert.match((await (await post("backup", [])).json()).error, /pas une sauvegarde/);
  // 9 million accents are 9 million UTF-16 units but 18 MB in UTF-8: past 16 MiB, as for the server.
  const big = await send("settings", JSON.stringify({ text: "é".repeat(9000000) }));
  assert.equal(big.status, 413);
  assert.equal((await big.json()).error, "Le corps de la requête ne doit pas dépasser 16 Mio.");
});

test("the whole progress may weigh as much as on the server, and is refused before it is copied", async (context) => {
  const { Request } = globalThis;
  let copies = 0;
  context.after(() => { globalThis.Request = Request; });
  globalThis.Request = class extends Request {
    constructor(...args) {
      super(...args);
      copies += 1;
    }
  };
  const send = (route, body) => api(route, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const state = await (await api("state")).json();
  state.courses[0].memory.notes = "é".repeat(12 * 1024 * 1024); // 24 MiB
  assert.equal((await send("state", JSON.stringify(state))).status, 200);
  state.courses[0].memory.notes = "";
  assert.equal((await send("state", JSON.stringify(state))).status, 200);

  const tooBig = "Ton parcours dépasse 64 Mio et ne s’enregistre plus. Supprime un cours dont tu n’as plus besoin : une copie part à la corbeille, et le reste s’enregistre.";
  copies = 0;
  for (const [route, body, message] of [
    ["state", "x".repeat(64 * 1024 * 1024 + 1), tooBig],
    ["state", new Blob([new Uint8Array(64 * 1024 * 1024 + 1)]), tooBig],
    ["settings", new Uint8Array(16 * 1024 * 1024 + 1), "Le corps de la requête ne doit pas dépasser 16 Mio."],
    ["backup", "x".repeat(128 * 1024 * 1024 + 1), "Cette sauvegarde est trop lourde pour ce navigateur : 128 Mio au plus."]
  ]) {
    const refused = await send(route, body);
    assert.equal(refused.status, 413, route);
    assert.equal((await refused.json()).error, message);
  }
  assert.equal(copies, 0, "a size that is known is looked at first");
  // 34 million accents: under the limit in characters, over it in bytes.
  const accents = await send("state", JSON.stringify({ text: "é".repeat(34 * 1024 * 1024) }));
  assert.equal(accents.status, 413);
  assert.equal((await accents.json()).error, tooBig);
});

test("a call text is stripped as Python's strip() does", async () => {
  for (const [text, status] of [["\ufeff", 200], ["\u001c", 400], ["\u0085", 400], ["  \n", 400]]) {
    const response = await post("call/turn", { text, place: { view: "home" } });
    assert.equal(response.status, status, JSON.stringify(text));
    if (status === 400) assert.equal((await response.json()).error, "Message vide.");
    else await response.text();
  }
});

test("only the voice failing is told in the greeting; a bug is an internal error, as in server.py", async () => {
  const Voice = require("../browser/voice.js");
  const original = { status: Voice.status, speak: Voice.speak };
  const consoleError = console.error;
  console.error = () => {};
  try {
    Voice.status = async () => ({ ready: true });
    Voice.speak = async () => { throw new Voice.VoiceError("La voix ne répond pas.", 502); };
    const told = await post("call/greeting", { place: { view: "home" } });
    assert.equal(told.status, 200);
    assert.equal((await told.json()).problem, "La voix ne répond pas.");
    Voice.speak = async () => { throw new TypeError("bug"); };
    const bug = await post("call/greeting", { place: { view: "home" } });
    assert.equal(bug.status, 500);
    assert.equal((await bug.json()).error, "Erreur interne de Kenobi.");
  } finally {
    Object.assign(Voice, original);
    console.error = consoleError;
  }
});

// ── Importing a course ──────────────────────────────────────────────────────

const RUST = "# Rust\n\nUn cours pour apprendre Rust pas à pas, avec de petits programmes.\n\n## Module 1 — Les bases\n\n### Leçon 1 — Installer\n\n### Leçon 2 — Écrire\n";
const importCourse = async (markdown, extra = {}) => {
  const list = await events(await post("courses/import", { filename: "rust.md", markdown, useAi: false, ...extra }));
  assert.equal(list.at(-1)[0], "done", JSON.stringify(list.at(-1)));
  return list.at(-1)[1].course;
};

test("an import never takes the place of a document that no course has yet, even at the same time", async () => {
  const Store = require("../browser/store.js");
  const other = RUST.replace("Un cours pour", "Un autre cours pour");
  const [first, second] = await Promise.all([importCourse(RUST), importCourse(other)]);
  assert.notEqual(first.id, second.id);
  const kept = async (course) => (await api(`courses/source?courseId=${course.id}`)).text();
  assert.deepEqual([await kept(first), await kept(second)], [RUST, other]);
  assert.equal((await importCourse(RUST)).id, first.id, "given up, then imported again: the same document finds its place back");
  assert.equal((await importCourse(other)).id, second.id);
  assert.equal((await Store.keys("doc:")).length, 2);

  const { state, tag } = await openState();
  state.courses.push(first);
  assert.equal((await post("state", state, { "If-Match": `"${tag}"` })).status, 200);
  assert.notEqual((await importCourse(RUST)).id, first.id, "a course of the state keeps its document");
});

test("the analysis of a course reports as it goes, its last word included", async (context) => {
  const Providers = require("../browser/providers.js");
  await plugModel();
  let step;
  context.mock.method(Providers, "streamChat", async function* () {
    await new Promise((resolve) => { step = resolve; });
    yield ["delta", "x".repeat(120)]; // not a plan: the course then comes from the titles of the document
  });
  const timers = context.mock.method(globalThis, "setTimeout");
  const reader = (await post("courses/import", { markdown: RUST })).body.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.match(await read(), /^event: progress\ndata: \{"stage":"analysis","chars":/);
  const next = read();
  while (!step) await new Promise((resolve) => setTimeout(resolve, 1));
  step(); // the analysis reports, then ends at once
  assert.equal(await next, 'event: progress\ndata: {"stage":"analysis","received":120}\n\n');
  assert.match(await read(), /^event: done/);
  assert.equal(timers.mock.calls.filter((call) => call.arguments[1] === 200).length, 0, "told by the analysis, not found by looking again and again");
});

test("a key typed for the list of models is checked like a saved one", async () => {
  const calls = providerCalls.length;
  const ask = (apiKey) => post("settings/models", { ai: { provider: "custom", baseUrl: "https://llm.test/v1", apiKey } });
  for (const key of ["k".repeat(513), "clé", "deux mots"]) {
    const refused = await ask(key);
    assert.equal(refused.status, 400, key.slice(0, 9));
    assert.match((await refused.json()).error, /Clé d’API illisible/);
  }
  assert.equal(providerCalls.length, calls, "nothing leaves with it");
  assert.equal((await ask("\ufeff sk-colle \u00a0")).status, 200);
  assert.equal(providerCalls.at(-1).headers.authorization, "Bearer sk-colle", "what a copy leaves around it goes");
});

test("texts are cut between characters, never inside one", async (context) => {
  const Voice = require("../browser/voice.js");
  await plugModel();
  assert.equal((await importCourse(RUST, { filename: `${"a".repeat(119)}😀😀` })).source.file, `${"a".repeat(119)}😀`);
  let carry;
  context.mock.method(Voice, "turn", async function* (options) { carry = options.carry; yield ["done", {}]; });
  // One sample of silence, 16-bit mono at 16 kHz.
  const audio = Buffer.from("RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x02\0\0\0\0\0", "latin1").toString("base64");
  await (await post("call/turn", { audio, carry: `${"b".repeat(1999)}😀😀`, place: { view: "home" } })).text();
  assert.equal(carry, `${"b".repeat(1999)}😀`);
});

test("a call knows the learner's first name and the date of their day", async (context) => {
  const Voice = require("../browser/voice.js");
  const Tutor = require("../browser/tutor.js");
  const Store = require("../browser/store.js");
  await plugModel();
  let terms;
  let day;
  context.mock.method(Voice, "turn", async function* (options) {
    terms = options.terms;
    for await (const event of options.startReply("Bonjour", options.signal)) yield event;
  });
  context.mock.method(Tutor, "streamCallReply", async function* (state, payload) { day = payload.today; yield ["done", {}]; });
  await Store.set("settings", { learner: { name: " \u0085Léa Martin" }, ai: { provider: "custom", baseUrl: "https://llm.test/v1", model: "stub-fast" } });
  await (await post("call/turn", { text: "Bonjour", place: { view: "course", courseId: "python" }, today: "2026-12-24" })).text();
  assert.deepEqual([terms.slice(0, 3), day], [["Kenobi", "Léa", "Python"], "2026-12-24"]);
});

// ── Links to the routes ─────────────────────────────────────────────────────

test("a link to a route is answered in the page, opened with the wheel too, and its copies do not pile up", async (context) => {
  const { document, fetch, open, setTimeout } = globalThis;
  context.after(() => Object.assign(globalThis, { document, fetch, open, setTimeout }));
  // The copy of a downloaded document is released after 30 seconds: the test does not wait for it to end.
  globalThis.setTimeout = (action, delay) => (delay < 1000 ? setTimeout(action, delay) : setTimeout(action, delay).unref());
  const listeners = {};
  const saved = [];
  globalThis.document = {
    baseURI: PAGE, body: { append() {} }, addEventListener: (type, listener) => { listeners[type] = listener; },
    createElement: () => ({ click() { saved.push([this.download, this.href]); }, remove() {} })
  };
  const tabs = [];
  globalThis.open = () => tabs.at(tabs.push({ location: { href: "" }, close() {} }) - 1);
  const released = context.mock.method(URL, "revokeObjectURL");
  globalThis.fetch = fakeFetch;
  delete require.cache[require.resolve("../browser/backend.js")];
  require("../browser/backend.js").install();
  const press = async (type, button, attributes) => {
    const link = { target: attributes.target || "", getAttribute: (name) => attributes[name] ?? null, hasAttribute: (name) => name in attributes };
    const event = { target: { closest: () => link }, button, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    listeners[type]?.(event);
    const count = tabs.length + saved.length;
    for (let turn = 0; turn < 50 && event.defaultPrevented && (tabs.at(-1)?.location.href === "" || !count); turn += 1) await new Promise((resolve) => setTimeout(resolve, 2));
    return event.defaultPrevented;
  };
  const course = (id) => ({ href: `api/courses/source?courseId=${id}`, target: "_blank" });
  assert.equal(await press("click", 0, course("python")), true);
  assert.equal(await press("auxclick", 1, course("linux")), true, "the wheel would ask the static host, which has no such page");
  assert.equal(tabs.length, 2);
  assert.match(await (await fetch(tabs[1].location.href)).text(), /^# Parcours de formation Linux/);
  assert.equal(await press("auxclick", 2, course("linux")), false, "the right button opens the menu");
  assert.equal(await press("click", 0, { href: "https://ailleurs.test/", target: "_blank" }), false);

  assert.equal(released.mock.callCount(), 0, "a tab that shows a document can be reloaded");
  await press("click", 0, course("linux"));
  assert.deepEqual(released.mock.calls.map((call) => call.arguments[0]), [tabs[1].location.href], "opened again: one copy of each document at most");
  assert.equal(await press("auxclick", 1, { href: "api/courses/template", download: "" }), true);
  for (let turn = 0; turn < 50 && !saved.length; turn += 1) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.equal(saved[0][0], "modele-de-cours.md");
});
