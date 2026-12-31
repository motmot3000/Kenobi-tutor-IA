// Boots the real core.js and app.js in a vm context, against a fake server (state, tag, health, settings, memory,
// chat stream). No network, no browser. Several pages can share one `server` to play two tabs.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { ROOT, createRealm, loadScript, evaluate, jsonResponse, sseResponse, sleep, clone } = require("./fake_dom.js");

const demoState = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/demo-state.json"), "utf8"));

function createServer(state = demoState) {
  return { state: clone(state), tag: 1, trash: [] };
}

// A second course, copied from the first one: same module ids, no session, an empty memory.
function addCourse(server, id, changes = {}) {
  const copy = clone(server.state.courses[0]);
  Object.assign(copy, { id, title: `Cours ${id}`, shortTitle: id, sessions: [], memory: { facts: [] } }, changes);
  server.state.courses.push(copy);
  return copy;
}

// What server.py does with a saved state: version tag checked with If-Match, removed courses go to the trash.
function saveState(server, init) {
  const sent = String((init.headers || {})["If-Match"] || "").replace(/"/g, "");
  if (sent && sent !== String(server.tag)) {
    return jsonResponse({ error: "L’état a changé ailleurs.", conflict: true, tag: String(server.tag) }, { status: 409 });
  }
  const next = JSON.parse(init.body);
  const kept = new Set(next.courses.map((item) => item.id));
  for (const item of server.state.courses) if (!kept.has(item.id)) server.trash.push(item.id);
  server.state = next;
  server.tag += 1;
  return jsonResponse({ ok: true, tag: String(server.tag) }, { tag: String(server.tag) });
}

// What the page waits for on its own (its polling, a save to try again) must not keep the test process alive.
const quiet = (timer) => {
  timer.unref?.();
  return timer;
};
// Long delays run fast: 10 s and more (the request limit) in 250 ms, 1.5 s and more (the copy label, the stop
// button, the toast) in 150 ms; short ones keep their length.
const fastTimeout = (fn, ms, ...args) => (ms >= 1500 ? quiet(setTimeout(fn, ms >= 10000 ? 250 : 150, ...args)) : setTimeout(fn, ms, ...args));
const quietInterval = (fn, ms, ...args) => quiet(setInterval(fn, ms, ...args));

// A promise of the page that a test waits for keeps the process alive until it settles, ten seconds at most.
function awaited(value) {
  if (typeof value?.then !== "function") return value;
  const alive = setTimeout(() => {}, 10000);
  value.then(() => clearTimeout(alive), () => clearTimeout(alive));
  return value;
}

// The page opens on the home page. Most tests are about a course: they start where « Reprendre » leads, in the
// session in progress, or on the plan when there is none. `landing: "home"` keeps the page as it opened.
const OPEN_COURSE = `(() => {
  const item = course();
  if (!item) return;
  const last = item.sessions.find((session) => session.id === item.memory?.lastSessionId);
  const session = last?.status === "active" ? last : C.sortedSessions(item).find((entry) => entry.status === "active");
  activeSessionId = session ? session.id : null;
  currentView = session ? "chat" : "overview";
  scrollChatAfterRender = Boolean(session);
  render();
})()`;

// `answer(url, init)` takes the place of the fake server for the requests it answers (it returns null for the others).
async function bootApp({ backend = "server", server = createServer(), matches, globals = {}, control: start = {}, landing = "course", answer = () => null } = {}) {
  const log = [];
  const control = {
    healthFails: false, healthAnswer: null, holdPosts: false, heldPosts: [], failPosts: false, chatStreams: [], chatStatus: 200,
    memory: { status: 200, body: "# Mémoire du cours\n\nCe que Kenobi sait." }, memoryHeld: null, memoryFails: false,
    // The failures a browser reports in English (offline) or a proxy in HTML (a status with no JSON in it).
    offlinePosts: false, htmlPosts: false, stateFails: false, chatOffline: false,
    // A save refused with this answer: { status, error } (no `error`: an answer that is not Kenobi's).
    refusePosts: null,
    // A save that goes through, but whose answer never reaches the page.
    loseAnswers: false,
    // The Content-Length that the answer to GET api/state announces (none by default).
    stateLength: null, ...start
  };
  const fetch = (url, init = {}) => {
    const method = String(init.method || "GET").toUpperCase();
    log.push(`${method} ${url}`);
    const answered = answer(url, init);
    if (answered) return answered;
    if (method === "GET" && url === "api/state" && control.stateFails) return Promise.reject(new TypeError("Failed to fetch"));
    if (method === "GET" && url === "api/state") return Promise.resolve(jsonResponse(clone(server.state), { tag: String(server.tag), length: control.stateLength }));
    if (method === "GET" && url === "api/state/tag") return Promise.resolve(jsonResponse({ tag: String(server.tag) }));
    if (method === "POST" && url === "api/state") {
      if (control.offlinePosts) return Promise.reject(new TypeError("Failed to fetch"));
      if (control.htmlPosts) return Promise.resolve({ ...jsonResponse({}, { status: 502 }), json: async () => { throw new SyntaxError("Unexpected token '<'"); } });
      if (control.holdPosts) return new Promise((resolve) => control.heldPosts.push(resolve));
      if (control.failPosts) return Promise.resolve(jsonResponse({ error: "Disque plein." }, { status: 500 }));
      if (control.refusePosts) return Promise.resolve(jsonResponse({ error: control.refusePosts.error }, { status: control.refusePosts.status }));
      const saved = saveState(server, init);
      return control.loseAnswers ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(saved);
    }
    if (method === "GET" && url === "api/health") {
      if (control.healthFails) return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve(jsonResponse(control.healthAnswer || { mode: backend, agent: { configured: true, model: "modele-test", provider: "Test", problem: "" } }));
    }
    if (method === "GET" && url === "api/settings") return Promise.resolve(jsonResponse({ mode: backend, ai: { provider: "test" } }));
    if (method === "GET" && url.startsWith("api/memory")) {
      if (control.memoryFails) return Promise.reject(new TypeError("Failed to fetch"));
      const { status, body } = control.memory;
      const answer = () => (status === 200 ? jsonResponse(body) : jsonResponse({ error: body }, { status }));
      if (control.memoryHeld) return new Promise((resolve) => control.memoryHeld.push({ url, release: () => resolve(answer()) }));
      return Promise.resolve(answer());
    }
    if (method === "POST" && url === "api/chat/stream") {
      if (control.chatOffline) return Promise.reject(new TypeError("Failed to fetch"));
      if (control.chatStatus !== 200) return Promise.resolve(jsonResponse({ error: "Modèle indisponible." }, { status: control.chatStatus }));
      const stream = Object.assign(sseResponse(init.signal), { body: JSON.parse(init.body || "{}"), signal: init.signal });
      control.chatStreams.push(stream);
      return Promise.resolve(stream.response);
    }
    return Promise.resolve(jsonResponse({ error: `Unknown test route: ${method} ${url}` }, { status: 404 }));
  };

  const realm = createRealm({
    fetch,
    matches,
    globals: { KENOBI_BACKEND: backend, setTimeout: fastTimeout, setInterval: quietInterval, ...globals }
  });
  loadScript(realm, "core.js");
  loadScript(realm, "app.js");
  await sleep(40);
  const status = realm.byId.get("save-status");
  if (!status || status.textContent === "Serveur indisponible") {
    throw new Error(`app.js failed to start: ${status && status.textContent}`);
  }
  if (landing !== "home") evaluate(realm, OPEN_COURSE);
  return {
    realm,
    log,
    server,
    control,
    run: (code) => awaited(evaluate(realm, code)),
    // The value of an expression, copied out of the page's realm so that deepEqual compares plain objects.
    json: (code) => JSON.parse(evaluate(realm, `JSON.stringify(${code})`)),
    count: (request) => log.filter((line) => line === request).length,
    node: (id) => realm.byId.get(id),
    html: () => realm.byId.get("main-content").innerHTML,
    toastText: () => realm.byId.get("toast").querySelector("span").textContent
  };
}

// A terminal that is plugged, so the page offers its buttons.
function terminalStub(overrides = {}) {
  return {
    init() {}, setLesson() {}, ready: () => true,
    open() {}, openFile() {}, loadCode() {}, goToLine() {}, setDelivery() {},
    ...overrides
  };
}

// The settings panel, reduced to what app.js calls: confirm() answers yes and keeps what it was asked.
function settingsStub(asked = []) {
  return {
    init() {}, open() {}, openImport() {}, pairVoice: async () => {}, asked,
    confirm(options) { asked.push(options); return Promise.resolve(true); }
  };
}

module.exports = { bootApp, createServer, addCourse, terminalStub, settingsStub, quiet, sleep, sseResponse, jsonResponse, clone, demoState };
