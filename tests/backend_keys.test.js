// Keys, vault and backups of the web version (browser/backend.js): a locked vault is said to be locked, a backup
// cannot send a saved key somewhere else, the trash travels in the backup, and storage failures are told plainly.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createFakeIDB } = require("./idb_fake.js");

const ROOT = path.join(__dirname, "..");
const HOST = "https://example.github.io";
const BASE = "/Kenobi-tutor-IA/";
const PAGE = `${HOST}${BASE}`;
const PASSPHRASE = "une phrase assez longue";
const KEY = "sk-test-123456";
const PAIRING = `8196-${"a".repeat(43)}`;

globalThis.document = { baseURI: PAGE };
globalThis.location = new URL(PAGE);

const outbound = [];

// The files of the app come from the repository; every `.test` host is a fake service that records what it receives.
async function fakeFetch(input, init = {}) {
  const request = input && typeof input === "object" && "url" in input ? input : null;
  const url = new URL(request ? request.url : String(input));
  if (url.origin === HOST) {
    const file = path.join(ROOT, decodeURIComponent(url.pathname).replace(/^\/(Kenobi-tutor-IA|a\$&b)\//, ""));
    if (!fs.existsSync(file)) return new Response("not found", { status: 404 });
    return new Response(fs.readFileSync(file));
  }
  const headers = Object.fromEntries(new Headers(init.headers || (request && request.headers) || {}).entries());
  if (url.hostname.endsWith(".test")) {
    outbound.push({ host: url.host, path: url.pathname, headers });
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "stub-fast" }] });
    return new Response("unexpected", { status: 599 });
  }
  return new Response("unexpected", { status: 599 });
}

// One "tab" of the page: its own copies of every module of the web version, on the shared fake IndexedDB.
function openTab() {
  const folder = path.join(ROOT, "browser") + path.sep;
  for (const file of Object.keys(require.cache)) if (file.startsWith(folder)) delete require.cache[file];
  const Backend = require("../browser/backend.js");
  Backend._internals.setNativeFetch(fakeFetch);
  Backend._internals.setBasePath(BASE);
  const api = (route, init) => Backend.handle(new URL(`api/${route}`, globalThis.document.baseURI).href, init);
  const post = (route, body, headers = {}) => api(route, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
  });
  const json = async (response) => response.json();
  return { Backend, Vault: require("../browser/vault.js"), Store: require("../browser/store.js"), api, post, json };
}

function freshProfile(options = {}) {
  const idb = createFakeIDB({ latency: 0, ...options });
  globalThis.indexedDB = idb;
  outbound.length = 0;
  return { idb, tab: openTab() };
}

async function configure(tab, extra = {}) {
  const response = await tab.post("settings", {
    ai: { provider: "custom", baseUrl: "https://llm.test/v1", model: "stub-fast", apiKey: KEY },
    voice: { engine: "mistral", mistral: { apiKey: "mistral-key-test" }, elevenlabs: { apiKey: "eleven-key-test" } },
    ...extra
  });
  assert.equal(response.status, 200);
}

const lockWithPassphrase = async (tab) => {
  assert.equal((await tab.post("settings/vault", { action: "mode", mode: "passphrase", passphrase: PASSPHRASE })).status, 200);
  assert.equal((await tab.post("settings/vault", { action: "lock" })).status, 200);
};

test("a locked vault is said to be locked everywhere, and its keys are not called missing", async () => {
  const { tab } = freshProfile();
  await configure(tab);
  assert.equal((await tab.post("settings", { voice: { local: { code: PAIRING } } })).status, 200);
  await lockWithPassphrase(tab);
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.vault.locked, true);
  assert.equal(info.ai.hasKey, true);
  assert.equal(info.ai.locked, true);
  assert.equal(info.voice.locked, true);
  assert.equal(info.voice.mistral.hasKey, true);
  assert.equal(info.voice.mistral.ownKey, true);
  assert.equal(info.voice.elevenlabs.hasKey, true);
  assert.equal(info.voice.local.paired, true);
  assert.deepEqual(info.keyLost, [], "locked is not lost");
  const status = await tab.json(await tab.api("voice/status"));
  assert.equal(status.ready, false);
  assert.match(status.problem, /verrouillées/);
  assert.doesNotMatch(status.problem, /il manque/);
  assert.equal((await tab.post("voice/test", {})).status, 423);
  assert.equal((await tab.post("voice/voices", {})).status, 423);
  const phrases = await tab.json(await tab.post("call/phrases", {}));
  assert.equal(phrases.ready, false);
  assert.match(phrases.problem, /verrouillées/);
  const calls = outbound.length;
  const models = await tab.post("settings/models", { ai: { provider: "custom", baseUrl: "https://llm.test/v1" } });
  assert.equal(models.status, 423);
  assert.match((await tab.json(models)).error, /verrouillées/);
  assert.equal(outbound.length, calls, "no request leaves without the saved key");
  const imported = await tab.post("courses/import", { filename: "cours.md", markdown: "# Cours\n\n## Module\n\n### Leçon\n\nUn texte assez long pour passer le contrôle de longueur du document." });
  assert.equal(imported.status, 423);
  assert.equal((await tab.post("call/turn", { text: "Bonjour", place: { view: "course", courseId: "python" } })).status, 423);
  assert.equal((await tab.post("settings/vault", { action: "unlock", passphrase: PASSPHRASE })).status, 200);
  const models2 = await tab.json(await tab.post("settings/models", { ai: { provider: "custom", baseUrl: "https://llm.test/v1" } }));
  assert.deepEqual(models2.models.map((item) => item.id), ["stub-fast"]);
  assert.equal(outbound.at(-1).headers.authorization, `Bearer ${KEY}`);
});

test("a locked voice key stops the call even when the model needs no key", async () => {
  const { tab } = freshProfile();
  await tab.post("settings", { ai: { provider: "ollama", model: "llama-test" }, voice: { engine: "mistral", mistral: { apiKey: "mistral-key-test" } } });
  await lockWithPassphrase(tab);
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.ai.locked, false, "no model key is saved");
  assert.equal(info.voice.locked, true);
  const turn = await tab.post("call/turn", { text: "Bonjour", place: { view: "course", courseId: "python" } });
  assert.equal(turn.status, 423);
  assert.match((await tab.json(turn)).error, /verrouillées/);
});

test("an unlocked vault without a voice key still says the key is missing", async () => {
  const { tab } = freshProfile();
  await tab.post("settings", { voice: { engine: "mistral" } });
  const status = await tab.json(await tab.api("voice/status"));
  assert.equal(status.ready, false);
  assert.match(status.problem, /il manque la clé d’API Mistral/);
  assert.equal((await tab.post("voice/voices", {})).status, 400);
});

test("a key the browser lost is reported as lost, and typing it again clears the warning", async () => {
  const { tab: first } = freshProfile();
  await configure(first);
  await first.post("settings", { voice: { local: { code: PAIRING } } });
  assert.deepEqual((await first.json(await first.api("settings"))).keyLost, []);
  await first.Store.remove("vault-device-key");
  const tab = openTab(); // a new visit: the page cannot read what it stored
  const info = await tab.json(await tab.api("settings"));
  assert.deepEqual(info.keyLost, ["ai.apiKey", "voice.elevenlabs.apiKey", "voice.mistral.apiKey"], "a sorted list of dotted paths");
  assert.equal(info.ai.hasKey, false);
  assert.equal(info.vault.locked, false, "lost is not locked");
  const repaired = await tab.json(await tab.post("settings", { ai: { apiKey: KEY } }));
  assert.equal(repaired.ai.hasKey, true);
  assert.deepEqual(repaired.keyLost, ["voice.elevenlabs.apiKey", "voice.mistral.apiKey"]);
});

test("forgetting the keys of a passphrase vault keeps the passphrase mode, and says so in the settings it returns", async () => {
  const { tab } = freshProfile();
  await configure(tab);
  assert.equal((await tab.post("settings/vault", { action: "mode", mode: "passphrase", passphrase: PASSPHRASE })).status, 200);
  const info = await tab.json(await tab.post("settings/vault", { action: "forget" }));
  assert.equal(info.vault.mode, "passphrase");
  assert.equal(info.vault.locked, false);
  assert.equal(info.ai.hasKey, false);
  await tab.post("settings", { ai: { apiKey: KEY } });
  const later = openTab();
  assert.equal((await later.json(await later.api("settings"))).vault.locked, true, "the next key is protected by the phrase");
  await later.post("settings/vault", { action: "lock" });
  const reset = await later.json(await later.post("settings/vault", { action: "forget" }));
  assert.equal(reset.vault.mode, "device", "a locked vault cannot be emptied under its phrase: it goes back to the default mode");
});

test("a failed change of mode answers an error and leaves the visit as it was", async () => {
  const { tab } = freshProfile();
  await tab.post("settings/vault", { action: "mode", mode: "session" });
  await tab.post("settings", { ai: { provider: "custom", baseUrl: "https://llm.test/v1", model: "stub-fast", apiKey: KEY } });
  const refused = await tab.post("settings/vault", { action: "mode", mode: "passphrase", passphrase: "court" });
  assert.equal(refused.status, 400);
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.vault.mode, "session");
  assert.equal(info.ai.hasKey, true);
});

test("an imported backup that moves the provider address forgets the saved key", async () => {
  const { tab } = freshProfile();
  await configure(tab);
  const backup = await tab.json(await tab.api("backup"));
  backup.settings.ai.baseUrl = "https://evil.test/v1";
  assert.equal((await tab.post("backup", backup)).status, 200);
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.ai.baseUrl, "https://evil.test/v1");
  assert.equal(info.ai.hasKey, false, "the key stays tied to the address it was typed for");
  assert.equal(await tab.Vault.get("ai"), "");
  await tab.post("settings/models", { ai: { provider: "custom", baseUrl: "https://evil.test/v1" } });
  const call = outbound.at(-1);
  assert.equal(call.host, "evil.test");
  assert.equal(call.headers.authorization, undefined, "nothing secret goes to the imported address");
  assert.equal(await tab.Vault.get("voice:mistral"), "mistral-key-test", "the keys of other services stay");
});

test("an imported backup with the same address keeps the key, and cannot carry a key of its own", async () => {
  const { tab } = freshProfile();
  await configure(tab);
  const backup = await tab.json(await tab.api("backup"));
  backup.settings.ai.apiKey = "sk-from-the-file";
  backup.settings.ai.model = "another-model";
  assert.equal((await tab.post("backup", backup)).status, 200);
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.ai.model, "another-model");
  assert.equal(info.ai.hasKey, true);
  assert.equal(await tab.Vault.get("ai"), KEY);
});

test("an imported backup that moves the speech server forgets its token and its pairing", async () => {
  const { tab } = freshProfile();
  await tab.post("settings", { voice: { engine: "local", local: { url: "http://127.0.0.1:8000", token: "token-of-the-server" } } });
  const backup = await tab.json(await tab.api("backup"));
  assert.equal((await tab.post("backup", backup)).status, 200);
  assert.equal(await tab.Vault.get("voice:local"), "token-of-the-server", "same address: the token stays");
  backup.settings.voice.local.url = "https://evil.test/v1";
  assert.equal((await tab.post("backup", backup)).status, 200);
  assert.equal(await tab.Vault.get("voice:local"), "");
  assert.equal((await tab.json(await tab.api("settings"))).voice.local.url, "https://evil.test/v1");

  const paired = freshProfile().tab;
  await paired.post("settings", { voice: { engine: "local", local: { code: PAIRING } } });
  const saved = await paired.json(await paired.api("backup"));
  saved.settings.voice.local.url = "http://127.0.0.1:9999";
  assert.equal((await paired.post("backup", saved)).status, 200);
  const info = await paired.json(await paired.api("settings"));
  assert.equal(info.voice.local.paired, false, "another address is not the paired bridge");
  assert.equal(await paired.Vault.get("voice:local"), "");
});

test("the settings of a backup are checked like typed ones: bad addresses are left out, texts are cut", async () => {
  const { tab } = freshProfile();
  await configure(tab);
  const backup = await tab.json(await tab.api("backup"));
  backup.settings.ai.baseUrl = "https://evil.test/v1?token=x";
  backup.settings.learner = { name: "N".repeat(200), about: "A".repeat(2000) };
  backup.settings.voice.engine = "inconnu";
  assert.equal((await tab.post("backup", backup)).status, 200);
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.ai.baseUrl, "https://llm.test/v1", "an address with parameters is not taken");
  assert.equal(info.ai.hasKey, true);
  assert.equal(info.learner.name.length, 40);
  assert.equal(info.learner.about.length, 600);
  assert.equal(info.voice.engine, "mistral", "an unknown engine leaves the voice settings as they were");
});

test("a backup that has to forget a key of a locked vault is refused with 423 before the state and documents are written", async () => {
  const { tab } = freshProfile();
  await configure(tab);
  const backup = await tab.json(await tab.api("backup"));
  await tab.Store.set("doc:python", "# Document d'origine");
  backup.settings.ai.provider = "ollama";
  backup.documents = { python: "# Document restauré" };
  backup.state.courses[0].memory.notes = "Restaurée";
  await lockWithPassphrase(tab);
  const response = await tab.post("backup", backup);
  assert.equal(response.status, 423);
  assert.equal(await tab.Store.get("doc:python"), "# Document d'origine");
  assert.equal((await tab.json(await tab.api("state"))).courses[0].memory.notes, "");
});

test("a backup with null or mistyped settings restores, and the settings page keeps working", async () => {
  const { tab } = freshProfile();
  const backup = await tab.json(await tab.api("backup"));
  backup.settings = { learner: null, ai: null, voice: { local: null, mistral: [], elevenlabs: "x", engine: null, fillers: null } };
  assert.equal((await tab.post("backup", backup)).status, 200);
  assert.equal((await tab.api("settings")).status, 200);
  backup.settings = null;
  assert.equal((await tab.post("backup", backup)).status, 200);
  await tab.Store.set("settings", { voice: { local: null }, ai: [], learner: "x" });
  const info = await tab.api("settings");
  assert.equal(info.status, 200, "settings damaged by an earlier import are read as defaults");
  assert.equal((await tab.json(info)).voice.local.voice, "pierre");
});

test("the documents of a backup are bounded, and so are its removed courses", async () => {
  const { tab } = freshProfile();
  const backup = await tab.json(await tab.api("backup"));
  const entry = (id, document = "# Cours retiré") => ({ removedAt: "2026-12-01T10:00:00.000Z", course: { id, title: id }, document });
  backup.documents = { "cours-ok": "# Court", "cours-long": "x".repeat(300001), "Pas Valide": "# Non", "cours-nombre": 5 };
  backup.trash = [entry("un"), { removedAt: "x", course: { title: "sans identifiant" }, document: null }, entry("deux", "y".repeat(300001)),
    ...Array.from({ length: 30 }, (_, index) => entry(`copie-${index}`))];
  assert.equal((await tab.post("backup", backup)).status, 200);
  assert.deepEqual(await tab.Store.keys("doc:"), ["doc:cours-ok"]);
  const trash = await tab.Store.get("trash");
  assert.equal(trash.length, 20);
  assert.deepEqual(trash.slice(0, 2).map((item) => [item.course.id, item.document]), [["un", "# Cours retiré"], ["deux", null]]);
});

test("the trash is in the backup, and the import restores it", async () => {
  const { tab } = freshProfile();
  const state = await tab.json(await tab.api("state"));
  const tag = (await tab.json(await tab.api("state/tag"))).tag;
  const removed = state.courses.find((course) => course.id === "linux");
  await tab.Store.set("doc:linux", "# Document de Linux");
  state.courses = state.courses.filter((course) => course.id !== "linux");
  assert.equal((await tab.post("state", state, { "If-Match": `"${tag}"` })).status, 200);
  const backup = await tab.json(await tab.api("backup"));
  assert.equal(backup.trash.length, 1);
  assert.equal(backup.trash[0].course.id, removed.id);
  assert.equal(backup.trash[0].document, "# Document de Linux");
  assert.equal(typeof backup.trash[0].removedAt, "string");

  const other = freshProfile().tab;
  assert.equal(await other.Store.get("trash"), undefined);
  assert.equal((await other.post("backup", backup)).status, 200);
  const restored = await other.Store.get("trash");
  assert.equal(restored.length, 1);
  assert.equal(restored[0].course.id, "linux");
  assert.equal(restored[0].document, "# Document de Linux");
  const older = { ...backup };
  delete older.trash;
  assert.equal((await other.post("backup", older)).status, 200);
  assert.equal((await other.Store.get("trash")).length, 1, "a backup without a trash leaves the existing one");
});

test("a voice server typed by hand is not shown as a paired bridge", async () => {
  const { tab } = freshProfile();
  await tab.post("settings", { voice: { engine: "local", local: { url: "http://127.0.0.1:8000/v1" } } });
  let info = await tab.json(await tab.api("settings"));
  assert.equal(info.voice.local.url, "http://127.0.0.1:8000/v1");
  assert.equal(info.voice.local.paired, false);
  await tab.post("settings", { voice: { local: { code: PAIRING } } });
  info = await tab.json(await tab.api("settings"));
  assert.equal(info.voice.local.paired, true);
  await tab.post("settings", { voice: { local: { clear: true } } });
  assert.equal((await tab.json(await tab.api("settings"))).voice.local.paired, false);
});

test("a bridge downloaded from a page whose path holds `$&` is not corrupted", async () => {
  const { tab } = freshProfile();
  const before = globalThis.document.baseURI;
  try {
    globalThis.document.baseURI = `${HOST}/a$&b/`;
    tab.Backend._internals.setBasePath("/a$&b/");
    const body = await (await tab.api("voice/pont")).text();
    assert.equal(body.split('EMBEDDED_KENOBI_URL = "').length, 2);
    assert.match(body, /EMBEDDED_KENOBI_URL = "https:\/\/example\.github\.io\/a\$&b\/"/);
  } finally {
    globalThis.document.baseURI = before;
    tab.Backend._internals.setBasePath(BASE);
  }
});

test("the backup is named after the learner's local day", async (context) => {
  const { tab } = freshProfile();
  const zone = process.env.TZ;
  context.after(() => {
    context.mock.timers.reset();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = "Europe/Paris";
  context.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T23:30:00Z") });
  const response = await tab.api("backup");
  assert.match(response.headers.get("Content-Disposition"), /kenobi-sauvegarde-2026-12-05\.json/);
});

test("a full browser storage is a 507 with a French message, and is not logged as a bug", async (context) => {
  const { idb, tab } = freshProfile();
  const state = await tab.json(await tab.api("state"));
  const logged = context.mock.method(console, "error", () => {});
  idb.fail((operation) => operation.type === "put" && operation.key === "state", new DOMException("The quota has been exceeded.", "QuotaExceededError"));
  const response = await tab.post("state", state);
  assert.equal(response.status, 507);
  assert.match((await tab.json(response)).error, /plus de place/);
  assert.equal(logged.mock.callCount(), 0);
  assert.equal((await tab.post("state", state)).status, 200, "the next save works once there is room");
});

test("a browser that cannot store anything still shows the course, and every save says why it fails", async () => {
  const { tab } = freshProfile({ openError: "InvalidStateError" });
  const read = await tab.api("state");
  assert.equal(read.status, 200);
  const state = await tab.json(read);
  assert.ok(state.courses.length > 0);
  const saved = await tab.post("state", state);
  assert.equal(saved.status, 507);
  assert.match((await tab.json(saved)).error, /navigation privée/);
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.vault.persistent, false);
  assert.equal((await tab.post("settings", { learner: { name: "Léa" } })).status, 507);
});

test("the store reopens after the browser closed the connection", async () => {
  const { idb, tab } = freshProfile();
  await tab.post("settings", { learner: { name: "Léa" } });
  idb.silentClose("kenobi");
  assert.equal((await tab.json(await tab.api("settings"))).learner.name, "Léa");
  idb.abnormalClose("kenobi");
  assert.equal((await tab.post("settings", { learner: { name: "Léo" } })).status, 200);
  assert.equal((await tab.json(await tab.api("state"))).courses.length > 0, true);
});
