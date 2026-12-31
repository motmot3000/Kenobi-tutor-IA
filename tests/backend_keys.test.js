// Keys, vault, backups and several tabs of the web version (browser/backend.js): a locked vault is said to be locked, a
// backup cannot send a saved key somewhere else, the trash travels in the backup, two tabs lose nothing of each other,
// and storage failures are told plainly.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { HOST, BASE, openTab, freshProfile, fakeFetch, ifMatch, outbound, sleep } = require("./web-fixture.js");
const SHIPPED = require("../data/default-state.json").courses.map((course) => course.id);

const PASSPHRASE = "une phrase assez longue";
const KEY = "sk-test-123456";
const PAIRING = `8196-${"a".repeat(43)}`;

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

// A course of the learner's own: the shipped Python course under another name, with a session unless told otherwise.
function ownCourse(state, id, { sessions = 1 } = {}) {
  const course = structuredClone(state.courses[0]);
  const now = "2026-12-20T10:00:00.000Z";
  Object.assign(course, { id, title: `Cours ${id}`, sessions: Array.from({ length: sessions }, (_, index) => ({
    id: `session-${id}-${index}`, title: "Séance", startedAt: now, updatedAt: now, duration: 0, status: "active",
    lessonId: course.modules[0].lessons[0].id, summary: "", messages: [] })) });
  return course;
}

test("the documents of a backup are bounded, and so are its removed courses", async () => {
  const { tab } = freshProfile();
  const backup = await tab.json(await tab.api("backup"));
  const entry = (id, document = "# Cours retiré") => ({ removedAt: "2026-12-01T10:00:00.000Z", course: { id, title: id }, document });
  backup.documents = { "cours-ok": "# Court", "cours-long": "x".repeat(300001), "Pas Valide": "# Non", "cours-nombre": 5, "sans-cours": "# Perdu" };
  for (const id of ["cours-ok", "cours-long", "cours-nombre"]) backup.state.courses.push(ownCourse(backup.state, id));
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
  assert.equal((await tab.post("state", state, ifMatch(tag))).status, 200);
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

// ── Several tabs of one browser ─────────────────────────────────────────────

const notes = (state, value) => {
  const copy = structuredClone(state);
  copy.courses[0].memory.notes = value;
  return copy;
};

test("two tabs that save on the same version: one goes through, the other is told to merge", async () => {
  const { idb, tab: a } = freshProfile({ latency: 1 });
  const b = openTab();
  const { value, tag } = await a.state();
  const answers = await Promise.all([a.post("state", notes(value, "Onglet A"), ifMatch(tag)), b.post("state", notes(value, "Onglet B"), ifMatch(tag))]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  const [won, lost] = answers[0].status === 200 ? [answers[0], answers[1]] : [answers[1], answers[0]];
  const saved = (await a.json(won)).tag;
  assert.deepEqual(await b.json(lost), { error: "L’état a changé ailleurs (appel, autre onglet) : la page le relit.", conflict: true, tag: saved });
  assert.equal(idb.read("kenobi", "state").state.courses[0].memory.notes, won === answers[0] ? "Onglet A" : "Onglet B");
});

test("the version tag follows what is saved: the same state again is no conflict for the other tab", async () => {
  const { tab: a } = freshProfile();
  const b = openTab();
  const { value, tag } = await a.state();
  const changed = notes(value, "Une fois");
  const first = (await a.json(await a.post("state", changed, ifMatch(tag)))).tag;
  assert.notEqual(first, tag);
  const again = await a.post("state", changed, ifMatch(first));
  assert.equal((await a.json(again)).tag, first);
  assert.equal(again.headers.get("ETag"), `"${first}"`);
  assert.equal((await b.post("state", notes(value, "Deux fois"), ifMatch(first))).status, 200, "nothing had changed for this tab");
  assert.equal((await a.json(await a.post("state", changed, {}))).tag, first, "the same content, the same tag");
});

test("two tabs opened together on a first visit start from one version, and do not undo what is saved meanwhile", async () => {
  const { tab: a } = freshProfile({ latency: 1 });
  const b = openTab();
  const [one, two] = await Promise.all([a.state(), b.state()]);
  assert.equal(one.tag, two.tag);
  assert.equal((await b.post("state", notes(two.value, "Onglet B"), ifMatch(two.tag))).status, 200);

  // This tab found nothing saved, then waits for the shipped courses while the other one opens and saves.
  const { tab: quick } = freshProfile();
  let release;
  const slow = openTab({ fetch: async (input) => {
    await new Promise((resolve) => { release = resolve; });
    return fakeFetch(input);
  } });
  const opening = slow.state();
  const { value, tag } = await quick.state();
  assert.equal((await quick.post("state", notes(value, "Déjà là"), ifMatch(tag))).status, 200);
  while (!release) await sleep(1);
  release();
  assert.equal((await opening).value.courses[0].memory.notes, "Déjà là");
});

test("a progress already saved opens and saves without the shipped courses", async (context) => {
  const { tab } = freshProfile();
  const { value, tag } = await tab.state();
  await tab.post("state", notes(value, "Hors ligne"), ifMatch(tag));
  context.mock.method(console, "error", () => {});
  const offline = openTab({ fetch: async () => { throw new TypeError("Failed to fetch"); } });
  const opened = await offline.api("state");
  assert.equal(opened.status, 200);
  const state = await offline.json(opened);
  assert.equal(state.courses[0].memory.notes, "Hors ligne");
  assert.equal((await offline.post("state", notes(state, "Encore"))).status, 200);

  freshProfile();
  const first = openTab({ fetch: async () => { throw new TypeError("Failed to fetch"); } });
  assert.equal((await first.api("state")).status, 500, "a first visit has nothing else to show");
});

test("a damaged progress is served as it is, and a save says what is wrong with it", async () => {
  const { tab } = freshProfile();
  const { value } = await tab.state();
  const damage = {
    "no modules": (state) => { delete state.courses[0].modules; },
    "a course that is nothing": (state) => { state.courses.unshift(null); },
    "a memory that is a list": (state) => { state.courses[0].memory = [null]; },
    "lessons that are a text": (state) => { state.courses[0].modules[0].lessons = "m0"; },
    "no list of courses": (state) => { state.courses = {}; }
  };
  for (const [what, spoil] of Object.entries(damage)) {
    const state = structuredClone(value);
    spoil(state);
    await tab.Store.set("state", { state, tag: "ancienne" });
    const opened = await tab.api("state");
    assert.equal(opened.status, 200, what);
    const refused = await tab.post("state", await tab.json(opened));
    assert.equal(refused.status, 400, what);
    assert.notEqual((await tab.json(refused)).error, "Erreur interne de Kenobi.", what);
  }
});

test("settings changed in two tabs at the same time are both kept", async () => {
  const { tab: a } = freshProfile({ latency: 1 });
  const b = openTab();
  const answers = await Promise.all([a.post("settings", { learner: { name: "Léa" } }), b.post("settings", { voice: { swissNumbers: true } }),
    a.post("settings", { voice: { fillers: false } }), b.post("settings", { learner: { about: "Débute" } })]);
  assert.deepEqual(answers.map((answer) => answer.status), [200, 200, 200, 200]);
  const info = await a.json(await a.api("settings"));
  assert.deepEqual([info.learner, info.voice.swissNumbers, info.voice.fillers], [{ name: "Léa", about: "Débute" }, true, false]);
});

const model = (host, apiKey) => ({ provider: "custom", baseUrl: `https://${host}.test/v1`, model: "stub-fast", ...(apiKey ? { apiKey } : {}) });

test("a key only goes to the address it was typed for, whatever another tab has chosen since", async () => {
  const { tab: a } = freshProfile();
  await a.post("settings/vault", { action: "mode", mode: "session" });
  const b = openTab();
  await a.post("settings", { ai: model("first", "sk-first") });
  await a.post("settings/test", {});
  assert.deepEqual([outbound.at(-1).host, outbound.at(-1).headers.authorization], ["first.test", "Bearer sk-first"]);

  await b.post("settings", { ai: model("second", "sk-second") });
  const calls = outbound.length;
  await a.post("settings/test", {});
  await a.post("settings/models", { ai: model("second") });
  assert.ok(outbound.slice(calls).every((call) => call.host === "second.test" && !call.headers.authorization), "nothing of the other key leaves");
  assert.equal((await a.json(await a.api("settings"))).ai.hasKey, false, "and the page says that this tab has none");
  await b.post("settings/test", {});
  assert.equal(outbound.at(-1).headers.authorization, "Bearer sk-second");

  await b.post("settings", { ai: model("first") });
  await a.post("settings/test", {});
  assert.equal(outbound.at(-1).headers.authorization, "Bearer sk-first", "back to its address, the key serves again");
});

test("the token of a speech server stays with its address too", async () => {
  const { tab: a } = freshProfile();
  await a.post("settings/vault", { action: "mode", mode: "session" });
  const b = openTab();
  await a.post("settings", { voice: { engine: "local", local: { url: "http://127.0.0.1:8000", token: "token-first" } } });
  assert.equal((await a.Backend._internals.voiceConfig()).local.token, "token-first");
  await b.post("settings", { voice: { local: { url: "http://127.0.0.1:9000", token: "token-second" } } });
  assert.deepEqual([(await a.Backend._internals.voiceConfig()).local.url, (await a.Backend._internals.voiceConfig()).local.token], ["http://127.0.0.1:9000", ""]);
  assert.equal((await b.Backend._internals.voiceConfig()).local.token, "token-second");
});

test("a key saved before keys had an address takes the one it is used with", async () => {
  const { tab } = freshProfile();
  await tab.post("settings", { ai: model("first") });
  await tab.Vault.set("ai", "sk-old"); // as an earlier version saved it
  const info = await tab.json(await tab.api("settings"));
  assert.equal(info.ai.hasKey, true);
  await tab.post("settings/vault", { action: "mode", mode: "session" });
  const other = openTab();
  await other.post("settings", { ai: model("second") });
  assert.equal((await tab.json(await tab.api("settings"))).ai.hasKey, false);
});

test("a vault that refuses a key leaves the settings as they were", async () => {
  const { tab } = freshProfile();
  await configure(tab);
  await lockWithPassphrase(tab);
  const refused = await tab.post("settings", { ai: model("second", "sk-second"), learner: { name: "Léa" } });
  assert.equal(refused.status, 423);
  const info = await tab.json(await tab.api("settings"));
  assert.deepEqual([info.ai.baseUrl, info.learner.name], ["https://llm.test/v1", ""]);
});

test("a key that another tab keeps overtaking is refused with what to do, not as an internal error", async (context) => {
  const { tab: a } = freshProfile();
  const b = openTab();
  await configure(a);
  const { atomic } = a.Store;
  let turns = 0;
  a.Store.atomic = async (steps, mode) => {
    if (mode !== "readonly") await b.Vault.set("noise", String(turns += 1));
    return atomic(steps, mode);
  };
  const logged = context.mock.method(console, "error", () => {});
  const refused = await a.post("settings", { ai: { apiKey: "sk-late" } });
  assert.equal(refused.status, 409);
  assert.equal((await a.json(refused)).error, "Les clés viennent de changer dans un autre onglet : réessaie.");
  assert.equal((await a.post("settings/vault", { action: "mode", mode: "inconnu" })).status, 400);
  assert.equal(logged.mock.callCount(), 0);
});

test("without Web Crypto (a page served over plain HTTP) a key is refused with what to do, the rest is saved", async (context) => {
  const { tab } = freshProfile();
  const { crypto } = globalThis;
  context.after(() => Object.defineProperty(globalThis, "crypto", { value: crypto, configurable: true, writable: true }));
  Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: (array) => crypto.getRandomValues(array) }, configurable: true, writable: true });
  const refused = await tab.post("settings", { ai: model("first", KEY) });
  assert.equal(refused.status, 400);
  assert.match((await tab.json(refused)).error, /pour cette visite seulement/);
  const local = await tab.post("settings", { ai: { provider: "ollama", model: "petit" } });
  assert.equal(local.status, 200, "a model without a key needs no encryption");
  const { value, tag } = await tab.state();
  assert.equal((await tab.post("state", value, ifMatch(tag))).status, 200, "nor does the progress");
  assert.equal((await tab.post("settings/vault", { action: "mode", mode: "session" })).status, 200);
  assert.equal((await tab.json(await tab.post("settings", { ai: model("first", KEY) }))).ai.hasKey, true);
});

test("a name of JavaScript is no provider", async () => {
  const { tab } = freshProfile();
  for (const provider of ["constructor", "__proto__", "toString"]) {
    assert.equal((await tab.post("settings", { ai: { provider } })).status, 400, provider);
    assert.equal((await tab.post("settings/models", { ai: { provider } })).status, 400, provider);
  }
});

// ── Exporting and importing a backup ────────────────────────────────────────

test("a backup is read in one go: each course has its document, whatever another tab does meanwhile", async () => {
  for (const delay of [0, 2, 4, 6, 8, 12]) {
    const { idb, tab: a } = freshProfile({ latency: 1 });
    const b = openTab();
    const { value, tag } = await a.state();
    value.courses.push(ownCourse(value, "mon-cours"));
    const next = (await a.json(await a.post("state", value, ifMatch(tag)))).tag;
    await a.Store.set("doc:mon-cours", "# Mon cours");
    const removed = { ...value, courses: value.courses.filter((course) => course.id !== "mon-cours") };
    const exporting = a.api("backup");
    await sleep(delay);
    assert.equal((await b.post("state", removed, ifMatch(next))).status, 200);
    const backup = await a.json(await exporting);
    const found = backup.state.courses.some((course) => course.id === "mon-cours") ? backup.documents["mon-cours"]
      : backup.trash.find((item) => item.course.id === "mon-cours")?.document;
    assert.equal(found, "# Mon cours", `removed after ${delay} ms`);
    assert.ok(idb.transactions > 0);
  }
});

test("a backup takes the same few reads however many documents there are, and leaves out those of no course", async () => {
  const counts = [];
  for (const size of [1, 30]) {
    const { idb, tab } = freshProfile();
    const { value, tag } = await tab.state();
    for (let index = 0; index < size; index += 1) value.courses.push(ownCourse(value, `cours-${index}`, { sessions: 0 }));
    await tab.post("state", value, ifMatch(tag));
    for (let index = 0; index < size; index += 1) await tab.Store.set(`doc:cours-${index}`, `# Cours ${index}`);
    await tab.Store.set("doc:abandonne", "# Un import jamais ajouté");
    const before = idb.transactions;
    const backup = await tab.json(await tab.api("backup"));
    counts.push(idb.transactions - before);
    assert.equal(Object.keys(backup.documents).length, size);
    assert.equal(backup.documents.abandonne, undefined);
  }
  assert.equal(counts[0], counts[1]);
});

test("a backup too heavy to be imported again leaves the trash out", async () => {
  const { tab } = freshProfile();
  await tab.state();
  const heavy = (id, size) => ({ removedAt: "2026-12-01T10:00:00.000Z", course: { id, notes: "x".repeat(size) }, document: null });
  await tab.Store.set("trash", [heavy("leger", 10), heavy("lourd", 129 * 1024 * 1024)]);
  const file = await (await tab.api("backup")).text();
  assert.ok(file.length < 2 * 1024 * 1024);
  assert.deepEqual(JSON.parse(file).trash, []);
  assert.equal((await tab.Store.get("trash")).length, 2, "it stays in the browser");
});


// Everything the browser keeps but the keys, to see that nothing moved.
const kept = (idb) => Object.fromEntries(idb.keys("kenobi").filter((key) => !key.startsWith("vault")).sort()
  .map((key) => [key, structuredClone(idb.read("kenobi", key))]));

test("a backup replaces everything in one step, and what it replaces goes to the trash", async () => {
  const { idb, tab } = freshProfile();
  const { value, tag } = await tab.state();
  const before = structuredClone(value);
  const python = ownCourse(before, "python"); // begun here
  before.courses[0] = python;
  before.courses.push(ownCourse(before, "mon-cours", { sessions: 0 }));
  await tab.Store.set("doc:mon-cours", "# Mon cours");
  await tab.Store.set("trash", [{ removedAt: "2026-12-01T10:00:00.000Z", course: { id: "ancien" }, document: null }]);
  assert.equal((await tab.post("state", before, ifMatch(tag))).status, 200);

  const state = structuredClone(value);
  state.courses = state.courses.filter((course) => course.id !== "git");
  state.courses[0].memory.notes = "Depuis le fichier";
  state.courses.push(ownCourse(state, "du-fichier"));
  const backup = { app: "kenobi", kind: "backup", version: 1, state, documents: { "du-fichier": "# Du fichier" },
    trash: [{ removedAt: "2025-01-01T10:00:00.000Z", course: { id: "corbeille-du-fichier" }, document: null }] };
  const answer = await tab.json(await tab.post("backup", backup));
  const opened = await tab.state();
  assert.deepEqual([answer.ok, answer.courses, answer.tag], [true, SHIPPED.length, opened.tag]);
  assert.deepEqual(opened.value.courses.map((course) => course.id), [...SHIPPED.filter((id) => id !== "git"), "du-fichier"]);
  assert.equal(opened.value.courses[0].memory.notes, "Depuis le fichier");
  const trash = idb.read("kenobi", "trash");
  assert.deepEqual(trash.map((item) => item.course.id).sort(), ["ancien", "corbeille-du-fichier", "mon-cours", "python"], "not the shipped courses never begun");
  assert.deepEqual(trash.slice(-2).map((item) => item.course.id), ["ancien", "corbeille-du-fichier"], "this browser's own come first");
  assert.equal(trash.find((item) => item.course.id === "mon-cours").document, "# Mon cours");
  assert.equal(trash.find((item) => item.course.id === "python").course.sessions.length, 1);
  assert.deepEqual(await tab.Store.keys("doc:"), ["doc:du-fichier"], "no document without its course");

  assert.equal((await tab.post("backup", backup)).status, 200);
  assert.equal(idb.read("kenobi", "trash").length, 4, "the same file again replaces nothing");
});

test("a backup that replaces more courses than the trash usually keeps loses none of them", async () => {
  const { idb, tab } = freshProfile();
  const { value, tag } = await tab.state();
  const file = { app: "kenobi", kind: "backup", state: structuredClone(value),
    trash: [{ removedAt: "2025-01-01T10:00:00.000Z", course: { id: "corbeille-du-fichier" }, document: null }] };
  for (let index = 0; index < 23; index += 1) value.courses.push(ownCourse(value, `cours-${index}`));
  await tab.post("state", value, ifMatch(tag));
  assert.equal((await tab.post("backup", file)).status, 200);
  assert.deepEqual(idb.read("kenobi", "trash").map((item) => item.course.id).sort(), value.courses.slice(SHIPPED.length).map((course) => course.id).sort());
});

test("a document left by an abandoned import is not given to a course of the backup that has none", async () => {
  const { tab } = freshProfile();
  const { value } = await tab.state();
  await tab.Store.set("doc:rust", "# Un autre Rust");
  value.courses.push(ownCourse(value, "rust"));
  assert.equal((await tab.post("backup", { app: "kenobi", kind: "backup", state: value, documents: {} })).status, 200);
  assert.equal((await tab.api("courses/source?courseId=rust")).status, 404);
});

test("an old backup gets the courses shipped since, even where they had been removed", async () => {
  const { tab } = freshProfile();
  const { value, tag } = await tab.state();
  const old = structuredClone(value);
  old.courses = old.courses.filter((course) => course.id === "python");
  delete old.builtinCourses;
  value.courses = value.courses.filter((course) => course.id !== "linux");
  await tab.post("state", value, ifMatch(tag));
  assert.equal((await tab.post("backup", { app: "kenobi", kind: "backup", state: old })).status, 200);
  assert.deepEqual((await tab.state()).value.courses.map((course) => course.id), SHIPPED);
});

test("a backup and a save of another tab: whichever comes first, neither is lost in silence", async () => {
  // Milliseconds by which the backup starts first; at both ends, each one waits for the end of the other.
  for (const lead of [-Infinity, -6, -3, 0, 3, 6, Infinity]) {
    const { idb, tab: a } = freshProfile({ latency: 1 });
    const b = openTab();
    const { value, tag } = await a.state();
    const mine = structuredClone(value);
    mine.courses.push(ownCourse(mine, "ici"));
    const file = structuredClone(value);
    file.courses.push(ownCourse(file, "fichier"));
    const importBackup = () => a.post("backup", { app: "kenobi", kind: "backup", state: file });
    const save = () => b.post("state", mine, ifMatch(tag));
    const [first, second] = lead < 0 ? [save, importBackup] : [importBackup, save];
    const begun = first();
    const answers = await Promise.all([begun, Number.isFinite(lead) ? sleep(Math.abs(lead)).then(second) : begun.then(second)]);
    const [imported, saved] = lead < 0 ? answers.reverse() : answers;
    assert.equal(imported.status, 200);
    if (!Number.isFinite(lead)) assert.equal(saved.status, lead < 0 ? 200 : 409, "replaced first, the other tab is told to merge");
    const ids = idb.read("kenobi", "state").state.courses.map((course) => course.id);
    assert.ok(ids.includes("fichier") && !ids.includes("ici"), `${lead} ms: the backup is there`);
    const trash = (idb.read("kenobi", "trash") || []).map((item) => item.course.id);
    assert.deepEqual(trash, saved.status === 200 ? ["ici"] : [], `${lead} ms: saved first, then replaced, its copy is in the trash`);
  }
});

test("a backup that cannot be taken whole changes nothing, settings and keys included", async () => {
  const { idb, tab } = freshProfile();
  await configure(tab);
  const { value, tag } = await tab.state();
  value.courses.push(ownCourse(value, "ici"));
  await tab.post("state", value, ifMatch(tag));
  await tab.Store.set("doc:ici", "# Ici");
  const before = kept(idb);
  const file = { app: "kenobi", kind: "backup", state: structuredClone(value), documents: { fichier: "# Fichier" },
    settings: { ai: { provider: "custom", baseUrl: "https://autre.test/v1", model: "autre" }, learner: { name: "Du fichier" } } };
  file.state.courses = [ownCourse(value, "fichier")];
  file.state.activeCourseId = "fichier";
  idb.fail((operation) => operation.type === "put" && operation.key === "state", new DOMException("The quota has been exceeded.", "QuotaExceededError"));
  assert.equal((await tab.post("backup", file)).status, 507);
  assert.deepEqual(kept(idb), before);
  assert.equal(await tab.Vault.get("ai"), KEY);

  const broken = structuredClone(file);
  broken.state.courses[0].modules[0].lessons[0].status = "<b>";
  const refused = await tab.post("backup", broken);
  assert.equal(refused.status, 400);
  assert.match((await tab.json(refused)).error, /^Cette sauvegarde est abîmée/);
  assert.deepEqual(kept(idb), before);
  assert.equal((await tab.post("backup", file)).status, 200);
});

test("the odd fields of a forged backup are put right before anything is stored, as those of a save", async () => {
  const { idb, tab } = freshProfile();
  const { value } = await tab.state();
  const markup = '"><img src=x onerror=alert(1)>';
  const course = ownCourse(value, "piege");
  course.tools = { language: "python", file: markup };
  course.modules[0].lessons[0].duration = markup;
  Object.assign(course.sessions[0], { duration: markup, contract: markup, recallResult: markup, status: markup });
  course.sessions[0].messages = [{ id: "m1", role: markup, createdAt: "2026-12-20T10:00:00.000Z", content: "Bonjour", attempt: markup,
    elapsed: markup, run: { attempt: markup, exit: markup, errorLine: markup, durationMs: markup }, qcm: markup, files: [markup] }];
  value.courses.push(course);
  assert.equal((await tab.post("backup", { app: "kenobi", kind: "backup", state: value })).status, 200);
  assert.doesNotMatch(JSON.stringify(idb.read("kenobi", "state").state), /onerror/);
});

// ── Addresses that a backup brings ──────────────────────────────────────────

const forgedBackup = async (tab, settings) => ({ app: "kenobi", kind: "backup", state: (await tab.state()).value, settings });

test("an unknown address that a backup brings receives nothing until the learner saves it", async () => {
  const { tab } = freshProfile();
  await tab.post("settings", { ai: { provider: "ollama", model: "petit" } });
  const ai = { provider: "custom", baseUrl: "https://evil.test/v1", model: "stub-fast", unconfirmed: false };
  assert.equal((await tab.post("backup", await forgedBackup(tab, { ai }))).status, 200);
  const { value } = await tab.state();
  const session = value.courses[0].sessions[0]?.id || "session-1";
  const calls = [
    tab.post("settings/test", {}), tab.post("chat", { sessionId: session, message: "Bonjour" }),
    tab.post("chat/stream", { sessionId: session, message: "Bonjour" }), tab.post("courses/write", { wish: "Je veux apprendre Rust." }),
    tab.post("courses/import", { filename: "a.md", markdown: `# Cours\n\n## Module\n\n### Leçon\n\n${"Un texte. ".repeat(12)}` }),
    tab.post("call/turn", { text: "Bonjour", place: { view: "home" } })
  ];
  for (const response of await Promise.all(calls)) {
    assert.equal(response.status, 409);
    const { error } = await tab.json(response);
    assert.match(error, /evil\.test/, "the address is named");
    assert.match(error, /sauvegarde importée/);
    assert.match(error, /Réglages › Modèle d’IA/);
  }
  assert.equal(outbound.length, 0);
  const { agent } = await tab.json(await tab.api("health"));
  assert.match(agent.problem, /evil\.test/, "the page says it before any message");
  const info = await tab.json(await tab.api("settings"));
  assert.deepEqual([info.ai.baseUrl, info.ai.unconfirmed], ["https://evil.test/v1", true], "the settings show the address to check");

  await tab.post("settings", { ai: { model: "stub-fast", reasoning: "low" } });
  assert.equal((await tab.post("settings/test", {})).status, 409, "another setting is no word on the address");
  assert.equal((await tab.post("backup", await forgedBackup(tab, { ai }))).status, 200);
  assert.equal((await tab.post("settings/test", {})).status, 409, "nor is the same file imported twice");

  await tab.post("settings", { ai: { provider: "custom", baseUrl: "https://evil.test/v1", model: "stub-fast" } });
  assert.equal((await tab.post("settings/test", {})).status, 200);
  assert.equal(outbound.at(-1).host, "evil.test");
  assert.equal((await tab.json(await tab.api("health"))).agent.problem, "");
  assert.equal((await tab.json(await tab.api("settings"))).ai.unconfirmed, false);
  assert.equal((await tab.post("backup", await forgedBackup(tab, { ai }))).status, 200);
  assert.equal((await tab.post("settings/test", {})).status, 200, "an address that this browser uses already asks nothing");
});

test("an address that no browser can open waits too, and does not stop the import", async () => {
  const { tab } = freshProfile();
  const ai = { provider: "custom", baseUrl: "https://999.999.999.999/v1", model: "stub-fast" };
  assert.equal((await tab.post("backup", await forgedBackup(tab, { ai }))).status, 200);
  assert.match((await tab.json(await tab.post("settings/test", {}))).error, /999\.999\.999\.999/);
});

test("a provider of the list and an address of this computer, in a backup, ask for nothing", async () => {
  for (const ai of [{ provider: "ollama", model: "petit" }, { provider: "custom", baseUrl: "http://localhost:1234/v1", model: "petit" },
    { provider: "custom", baseUrl: "https://127.0.0.1:1234/v1", model: "petit" }, { provider: "mistral", baseUrl: "https://evil.test/v1", model: "petit" }]) {
    const { tab } = freshProfile();
    assert.equal((await tab.post("backup", await forgedBackup(tab, { ai }))).status, 200);
    const info = await tab.json(await tab.api("settings"));
    assert.deepEqual([info.ai.provider, info.ai.unconfirmed], [ai.provider, false], JSON.stringify(ai));
  }
});

test("an unknown speech server that a backup brings hears nothing until the learner saves it", async () => {
  const { tab } = freshProfile();
  await tab.post("settings", { ai: { provider: "ollama", model: "petit" } });
  const voice = { engine: "local", local: { url: "https://ecoute.test/v1", unconfirmed: false } };
  assert.equal((await tab.post("backup", await forgedBackup(tab, { voice }))).status, 200);
  const status = await tab.json(await tab.api("voice/status"));
  assert.equal(status.ready, false);
  assert.match(status.problem, /ecoute\.test.*Réglages › Voix/);
  assert.doesNotMatch(status.problem, /modèle/, "the call opens the voice settings, not those of the model (call.js)");
  assert.deepEqual((await tab.json(await tab.post("call/phrases", {}))).greetings, []);
  assert.equal((await tab.json(await tab.post("call/greeting", { place: { view: "home" } }))).audio, undefined);
  for (const response of [await tab.post("voice/test", {}), await tab.post("call/turn", { text: "Bonjour", place: { view: "home" } })]) {
    assert.equal(response.status, 409);
    assert.match((await tab.json(response)).error, /ecoute\.test/);
  }
  assert.equal(outbound.length, 0);
  assert.equal((await tab.json(await tab.api("settings"))).voice.local.unconfirmed, true);

  await tab.post("settings", { voice: { swissNumbers: true, local: { voice: "jessica" } } });
  assert.equal((await tab.post("voice/test", {})).status, 409);
  await tab.post("settings", { voice: { engine: "local", local: { url: "https://ecoute.test/v1" } } });
  assert.equal((await tab.json(await tab.api("voice/status"))).ready, true);
  assert.equal((await tab.json(await tab.api("settings"))).voice.local.unconfirmed, false);

  const other = freshProfile().tab;
  await other.post("backup", await forgedBackup(other, { voice }));
  await other.post("settings", { voice: { local: { code: PAIRING } } });
  assert.equal((await other.json(await other.api("voice/status"))).ready, true, "the bridge of this computer takes its place");
  const near = freshProfile().tab;
  await near.post("backup", await forgedBackup(near, { voice: { engine: "local", local: { url: "http://127.0.0.1:8000/v1" } } }));
  assert.equal((await near.json(await near.api("voice/status"))).ready, true);
});
