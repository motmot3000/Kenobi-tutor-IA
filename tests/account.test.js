// account/account.js (« Mon compte », online version) in Node: a small fake DOM that knows the ids, roles and data-*
// attributes of the markup the module writes, and a fake fetch. No network, no browser.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "account", "account.js"), "utf8");
const ACCOUNT = { email: "eleve@example.test", name: "Ada", hasPassword: true, google: false, createdAt: "2026-01-01T10:00:00Z" };
const SENT = { id: "m-9", from: "user", body: "Bonjour", at: "2026-12-04T10:00:00Z" };
const TAB_SELECTOR = "#account-dialog [role=tab]";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

class FakeElement {
  constructor(doc, tag, attributes = {}) {
    Object.assign(this, { doc, tagName: tag.toUpperCase(), id: "", attrs: {}, dataset: {}, hidden: false, disabled: false, isConnected: true, tabIndex: 0, value: "", textContent: "", open: false, owned: [] });
    for (const [name, value] of Object.entries(attributes)) this.setAttribute(name, value);
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "hidden") this.hidden = true;
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-(\w)/g, (_, letter) => letter.toUpperCase())] = String(value);
  }

  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }

  closest(selector) {
    if (selector === "[data-account]") return this.dataset.account !== undefined ? this : null;
    if (selector === TAB_SELECTOR) return this.attrs.role === "tab" ? this : null;
    return null;
  }

  focus() { this.doc.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  append(node) { this.owned.push(node); }
  get innerHTML() { return this._html || ""; }

  // Every tag of the markup that carries an id, a role or a data-* attribute becomes an element of the document.
  set innerHTML(html) {
    this._html = String(html);
    this.doc.drop(this);
    for (const [, tag, rest] of this._html.matchAll(/<(\w+)((?:\s[^<>]*)?)>/g)) {
      const attributes = {};
      for (const [, name, value] of rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attributes[name] = value ?? "";
      if (!("id" in attributes || "role" in attributes || Object.keys(attributes).some((name) => name.startsWith("data-")))) continue;
      this.owned.push(this.doc.register(new FakeElement(this.doc, tag, attributes)));
    }
  }
}

class FakeDocument {
  constructor(baseURI) {
    Object.assign(this, { baseURI, readyState: "complete", hidden: false, all: [], listeners: {}, activeElement: null });
    this.body = new FakeElement(this, "body");
  }

  register(element) {
    this.all.push(element);
    return element;
  }

  // The elements written by an innerHTML go away with it, and the focus falls back on the body like in a browser.
  drop(owner) {
    for (const element of owner.owned) {
      this.drop(element);
      element.isConnected = false;
      if (this.activeElement === element) this.activeElement = this.body;
    }
    owner.owned = [];
    this.all = this.all.filter((element) => element.isConnected);
  }

  createElement(tag) { return this.register(new FakeElement(this, tag)); }
  getElementById(id) { return this.all.find((element) => element.id === id) || null; }
  find(match) { return this.all.find(match) || null; }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  dispatch(type, event) { for (const handler of this.listeners[type] || []) handler(event); }

  querySelectorAll(selector) {
    if (selector !== TAB_SELECTOR) throw new Error(`Selector not supported by the fake: ${selector}`);
    return this.all.filter((element) => element.attrs.role === "tab");
  }
}

// `reply(url, init)` answers like the server: { status, body }, or a promise of it.
function boot({ baseURI = "https://exemple.test/", reply }) {
  const doc = new FakeDocument(baseURI);
  const base = new URL(baseURI);
  const replaced = [];
  const calls = [];
  const window = {
    KENOBI_BACKEND: "cloud",
    document: doc,
    history: { replaceState() {} },
    location: { origin: base.origin, pathname: base.pathname, search: "", replace: (url) => replaced.push(url), reload() {} },
    fetch: async (input, init = {}) => {
      const url = String(input);
      calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : undefined });
      const answer = await reply(url, init);
      return { status: answer.status, ok: answer.status < 400, json: async () => answer.body };
    },
    addEventListener() {},
    dispatchEvent: () => true,
    URL, URLSearchParams, Request, CustomEvent, Intl, clearTimeout,
    // The reload that follows an import never comes; the regular look at the account waits for the test to ask for it.
    setTimeout: (run, delay) => (delay > 100 ? 0 : setTimeout(run, delay)),
    setInterval: (run) => { window.refreshEvery = run; return 0; }
  };
  window.window = window;
  vm.runInContext(SOURCE, vm.createContext(window), { filename: "account/account.js" });
  return { doc, window, replaced, calls };
}

const ok = (body) => ({ status: 200, body });
// The usual answers of the server; `extra` overrides them, keyed by « METHOD url » or by url alone.
const server = (extra = {}) => (url, init = {}) => {
  const method = init.method || "GET";
  const key = `${method} ${url}` in extra ? `${method} ${url}` : url;
  if (key in extra) return typeof extra[key] === "function" ? extra[key]() : extra[key];
  if (url === "api/account") return ok({ account: ACCOUNT, unread: 0 });
  if (url === "api/account/sessions") return ok({ sessions: [] });
  if (url === "api/account/messages" && method === "GET") return ok({ messages: [] });
  return { status: 404, body: { error: "inconnu" } };
};
const later = () => {
  const gate = {};
  gate.promise = new Promise((resolve) => { gate.release = resolve; });
  return gate;
};

async function opened(options, tab = "account") {
  const page = boot(options);
  await tick();
  await page.window.KenobiAccount.open(tab);
  await tick();
  return page;
}

const click = (doc, target) => doc.dispatch("click", { target, preventDefault() {} });
const action = (doc, name) => doc.find((element) => element.dataset.account === name);
const tabs = (doc) => doc.querySelectorAll(TAB_SELECTOR);
const press = (doc, target, key) => {
  const event = { target, key, prevented: false, preventDefault() { this.prevented = true; } };
  doc.dispatch("keydown", event);
  return event;
};
const sentMessages = (calls) => calls.filter((call) => call.method === "POST" && call.url === "api/account/messages").length;

test("a 401 on the API sends the learner back to the home page, whatever the folder the app is served from", async () => {
  for (const baseURI of ["https://exemple.test/", "https://lecagibi.ch/Kenobi-tutor-IA/"]) {
    const { replaced } = boot({ baseURI, reply: () => ({ status: 401, body: { error: "Session expirée." } }) });
    await tick();
    assert.deepEqual(replaced, ["./?session=expiree"], baseURI);
  }
});

test("a 401 on the sign-in routes does not end the session, and a 401 anywhere else does", async () => {
  const reply = (url) => (url === "api/account" ? ok({ account: ACCOUNT, unread: 0 }) : { status: 401, body: {} });
  const { window, replaced } = boot({ baseURI: "https://lecagibi.ch/Kenobi-tutor-IA/", reply });
  await tick();
  await window.fetch("api/auth/login", { method: "POST" });
  assert.deepEqual(replaced, []);
  await window.fetch("api/account/password", { method: "POST" });
  assert.deepEqual(replaced, ["./?session=expiree"]);
});

test("a 401 from another server of this computer (a bridge) does not end the session", async () => {
  const reply = (url) => (url.startsWith("http://127.0.0.1") ? { status: 401, body: { error: "Code refusé." } } : server()(url));
  const { window, replaced } = boot({ reply });
  await tick();
  for (const url of ["http://127.0.0.1:8194/health", "http://127.0.0.1:8196/api/v1/audio/speech"]) await window.fetch(url);
  assert.deepEqual(replaced, []);
});

// The messages of the server, answered when the test says so: one gate for each request.
const lateMessages = (gates) => ({ "GET api/account/messages": () => { const gate = later(); gates.push(gate); return gate.promise; } });
const thread = (...bodies) => ok({ messages: bodies.map((body, index) => ({ id: `m-${index}`, from: "team", body, at: SENT.at })) });
const selected = (doc) => tabs(doc).find((tab) => tab.getAttribute("aria-selected") === "true").dataset.tab;

test("messages that arrive once another tab is shown do not draw it again, whether they come or fail", async () => {
  for (const late of [thread("Bonjour"), { status: 500, body: { error: "Erreur serveur." } }]) {
    const gates = [];
    const { doc } = await opened({ reply: server(lateMessages(gates)) });
    const [account, messages] = tabs(doc);
    click(doc, messages);
    assert.equal(selected(doc), "messages");
    click(doc, account);
    const field = doc.getElementById("account-new");
    field.value = "nouveau-mot-de-passe";
    gates[0].release(late);
    await tick();
    assert.ok(doc.getElementById("account-new") === field, "the form being filled in stays");
    assert.equal(selected(doc), "account");
  }
});

test("the last list of messages asked for is the one shown", async () => {
  const gates = [];
  const { doc } = await opened({ reply: server(lateMessages(gates)) });
  const [account, messages] = tabs(doc);
  for (const target of [messages, account, messages]) click(doc, target);
  gates[1].release(thread("Première", "Seconde"));
  await tick();
  gates[0].release(thread("Première"));
  await tick();
  assert.match(doc.getElementById("account-thread").innerHTML, /Seconde/);
});

test("a tab chosen while the dialog opens is not drawn again when the account arrives", async () => {
  let gate = null;
  const page = boot({ reply: server({ "api/account": () => (gate ? gate.promise : ok({ account: ACCOUNT, unread: 0 })) }) });
  await tick();
  gate = later();
  page.window.KenobiAccount.open("account");
  click(page.doc, tabs(page.doc)[2]);
  const field = page.doc.getElementById("account-delete-check");
  field.value = "mot-de-passe";
  gate.release(ok({ account: ACCOUNT, unread: 0 }));
  await tick();
  assert.ok(page.doc.getElementById("account-delete-check") === field);
  assert.equal(selected(page.doc), "data");
});

test("the dialog closed before the messages arrive does not mark them as read", async () => {
  const gates = [];
  const { doc, calls } = await opened({ reply: server({ ...lateMessages(gates), "api/account": ok({ account: ACCOUNT, unread: 2 }), "api/account/messages/read": ok({ ok: true }) }) });
  click(doc, tabs(doc)[1]);
  doc.getElementById("account-dialog").close();
  gates[0].release(thread("Bonjour"));
  await tick();
  assert.equal(calls.filter((call) => call.url === "api/account/messages/read").length, 0);
});

test("messages that cannot be marked as read are tried again at the next visit, not at each drawing", async () => {
  const { doc, calls } = await opened({ reply: server({
    "api/account": ok({ account: ACCOUNT, unread: 2 }), "GET api/account/messages": thread("Bonjour"),
    "api/account/messages/read": { status: 500, body: {} }, "POST api/account/messages": { status: 201, body: { message: SENT } }
  }) }, "messages");
  const reads = () => calls.filter((call) => call.url === "api/account/messages/read").length;
  assert.equal(reads(), 1);
  doc.getElementById("account-body").value = "Merci";
  click(doc, action(doc, "send-message"));
  await tick();
  await tick();
  assert.equal(reads(), 1, "sending a message asks for nothing more");
  click(doc, tabs(doc)[0]);
  click(doc, tabs(doc)[1]);
  await tick();
  assert.equal(reads(), 2);
  assert.equal(doc.getElementById("account-tab-badge").hidden, false, "they are still told as unread");
});

test("what is typed while a message is being sent stays, and what was sent leaves its field", async () => {
  const gate = later();
  const { doc } = await opened({ reply: server({ "POST api/account/messages": () => gate.promise }) }, "messages");
  doc.getElementById("account-subject").value = "Un bug";
  doc.getElementById("account-body").value = "Bonjour";
  click(doc, action(doc, "send-message"));
  doc.getElementById("account-body").value = "Bonjour, encore une chose";
  gate.release({ status: 201, body: { message: SENT } });
  await tick();
  await tick();
  assert.match(doc.getElementById("account-thread").innerHTML, /Bonjour/);
  assert.deepEqual(["account-subject", "account-body"].map((id) => doc.getElementById(id).value), ["", "Bonjour, encore une chose"]);
});

test("a message sent while its tab is read again appears once, whichever answer comes first", async () => {
  for (const sentFirst of [true, false]) {
    const gates = [];
    const sent = later();
    const { doc } = await opened({ reply: server({ ...lateMessages(gates), "POST api/account/messages": () => sent.promise }) });
    click(doc, tabs(doc)[1]);
    gates[0].release(thread());
    await tick();
    doc.getElementById("account-body").value = "Bonjour";
    click(doc, action(doc, "send-message"));
    click(doc, tabs(doc)[0]);
    click(doc, tabs(doc)[1]);
    const answers = [() => sent.release({ status: 201, body: { message: SENT } }), () => gates[1].release(sentFirst ? thread() : ok({ messages: [SENT] }))];
    for (const answer of sentFirst ? answers : answers.reverse()) {
      answer();
      await tick();
      await tick();
    }
    gates[2]?.release(ok({ messages: [SENT] }));
    await tick();
    assert.equal(doc.getElementById("account-thread").innerHTML.match(/Bonjour/g)?.length, 1, sentFirst ? "sent, then read" : "read, then sent");
  }
});

test("a password saved, or a message sent, while the learner is in another tab leaves that tab alone", async () => {
  for (const [start, prepare, name, route, answer] of [
    [0, "account-new", "save-password", "api/account/password", ok({ account: ACCOUNT })],
    [1, "account-body", "send-message", "POST api/account/messages", { status: 201, body: { message: SENT } }]
  ]) {
    const gate = later();
    const { doc } = await opened({ reply: server({ [route]: () => gate.promise }) }, ["account", "messages"][start]);
    doc.getElementById(prepare).value = "nouveau-mot-de-passe";
    click(doc, action(doc, name));
    click(doc, tabs(doc)[2]);
    const field = doc.getElementById("account-delete-check");
    field.value = "mot-de-passe";
    field.focus();
    gate.release(answer);
    await tick();
    await tick();
    assert.ok(doc.getElementById("account-delete-check") === field, name);
    assert.ok(doc.activeElement === field, `${name}: the focus stays where the learner is`);
  }
});

test("a first name being typed survives a change of password", async () => {
  const { doc } = await opened({ reply: server({ "api/account/password": ok({ account: ACCOUNT }) }) });
  doc.getElementById("account-name").value = "Grace";
  doc.getElementById("account-new").value = "nouveau-mot-de-passe";
  click(doc, action(doc, "save-password"));
  await tick();
  await tick();
  assert.equal(doc.getElementById("account-name").value, "Grace");
  assert.equal(doc.getElementById("account-new").value, "");
});

test("a message being written is still there after a look at another tab, and a click on its own tab", async () => {
  const { doc } = await opened({ reply: server() }, "messages");
  const write = (id, value) => { doc.getElementById(id).value = value; doc.dispatch("input", { target: doc.getElementById(id) }); };
  write("account-subject", "Une idée");
  write("account-body", "Et si…");
  const written = () => ["account-subject", "account-body"].map((id) => doc.getElementById(id)?.value);
  click(doc, tabs(doc)[1]);
  await tick();
  assert.deepEqual(written(), ["Une idée", "Et si…"]);
  click(doc, tabs(doc)[0]);
  click(doc, tabs(doc)[1]);
  await tick();
  assert.deepEqual(written(), ["Une idée", "Et si…"]);
});

test("an account read before a change of name does not bring the old one back", async () => {
  let gate = null;
  const renamed = { ...ACCOUNT, name: "Grace" };
  const { doc, window } = await opened({ reply: server({
    "api/account": () => (gate ? gate.promise : ok({ account: ACCOUNT, unread: 0 })), "api/account/profile": ok({ account: renamed })
  }) });
  const label = doc.register(new FakeElement(doc, "span", { id: "account-button-label" }));
  doc.register(new FakeElement(doc, "span", { id: "account-badge" }));
  doc.register(new FakeElement(doc, "button", { id: "account-button" }));
  gate = later();
  window.refreshEvery(); // the regular look at the account
  click(doc, action(doc, "save-name"));
  await tick();
  assert.equal(label.textContent, "Grace");
  gate.release(ok({ account: ACCOUNT, unread: 0 }));
  await tick();
  assert.equal(label.textContent, "Grace");
});

test("a backup over the limit of an account is refused before it is read", async () => {
  const { doc, calls } = await opened({ reply: server({ "POST api/backup": ok({ courses: 2 }) }) }, "data");
  let read = 0;
  const choose = async (size, text = "{}") => {
    doc.getElementById("account-import-file").files = [{ name: "sauvegarde.json", size, text: async () => { read += 1; return text; } }];
    click(doc, action(doc, "import"));
    await tick();
    await tick();
    return doc.getElementById("account-import-status").textContent;
  };
  assert.match(await choose(24 * 1024 * 1024 + 1), /trop lourde.*24 Mio/);
  assert.equal(read, 0);
  assert.equal(await choose(10, "pas du JSON"), "Ce fichier n’est pas une sauvegarde de Kenobi.");
  assert.match(await choose(24 * 1024 * 1024), /^Sauvegarde reprise/);
  assert.equal(calls.filter((call) => call.url === "api/backup").length, 1);
});

test("what the server says of the account, its messages and its devices is shown as text", async () => {
  const MARKUP = "\"'><img src=x onerror=alert(1)>";
  const refused = { status: 500, body: { error: MARKUP } };
  const routes = {
    "api/account": ok({ account: { ...ACCOUNT, email: MARKUP, name: MARKUP, hasPassword: false, google: true }, unread: 0 }),
    "api/account/sessions": ok({ sessions: [{ agent: MARKUP, lastSeenAt: MARKUP, current: true }] }),
    "GET api/account/messages": ok({ messages: [{ id: "m-1", from: "team", subject: MARKUP, body: MARKUP, at: MARKUP }] })
  };
  for (const [tab, extra] of [["account", {}], ["messages", {}], ["data", {}],
    ["account", { "api/account/sessions": refused }], ["messages", { "GET api/account/messages": refused }]]) {
    const { doc } = await opened({ reply: server({ ...routes, ...extra }) }, tab);
    for (const id of ["account-body-panel", "account-devices", "account-thread"]) {
      const part = doc.getElementById(id);
      if (!part) continue; // the list of another tab
      assert.doesNotMatch(part.innerHTML, /<img/, `${tab}, ${id}`);
      assert.match(part.innerHTML, /&lt;img/, `${tab}, ${id}`);
    }
  }
});

test("the ways to sign in make a sentence", async () => {
  for (const [hasPassword, google, said] of [[true, false, "avec un mot de passe"], [false, true, "avec Google"],
    [true, true, "avec un mot de passe ou avec Google"], [false, false, "avec ton adresse e-mail"]]) {
    const { doc } = await opened({ reply: server({ "api/account": ok({ account: { ...ACCOUNT, hasPassword, google }, unread: 0 }) }) }, "account");
    assert.ok(doc.getElementById("account-body-panel").innerHTML.includes(`Tu te connectes ${said}. Ton parcours`), said);
  }
});

test("a request the browser cannot send, or an answer with no sentence, is told in French with no code", async () => {
  const offline = await opened({ reply: server({ "POST api/account/profile": () => { throw new TypeError("Failed to fetch"); } }) });
  offline.doc.getElementById("account-name").value = "Ada";
  click(offline.doc, action(offline.doc, "save-name"));
  await tick();
  const status = offline.doc.getElementById("account-name-status").textContent;
  assert.equal(status, "Pas de réponse : vérifie ta connexion, puis réessaie.");

  const html = await opened({ reply: server({ "POST api/account/profile": { status: 502, body: {} } }) });
  html.doc.getElementById("account-name").value = "Ada";
  click(html.doc, action(html.doc, "save-name"));
  await tick();
  const text = html.doc.getElementById("account-name-status").textContent;
  assert.equal(text, "Le serveur n’a pas répondu correctement : réessaie dans un instant.");
  assert.doesNotMatch(text, /502|Erreur \d/);
});

test("a wrong current password is reported in the form, and the learner stays on the page", async () => {
  // The server answers 403 to a wrong password: a 401 is reserved for « no session », which ends the visit.
  const wrong = { status: 403, body: { error: "Mot de passe actuel incorrect." } };
  const { doc, replaced } = await opened({ reply: server({ "api/account/password": wrong }) });
  doc.getElementById("account-new").value = "nouveau-mot-de-passe";
  doc.getElementById("account-current").value = "mauvais";
  click(doc, action(doc, "save-password"));
  await tick();
  assert.deepEqual(replaced, []);
  assert.equal(doc.getElementById("account-password-status").textContent, "Mot de passe actuel incorrect.");
});

test("a second click on « Envoyer » while the first message is on its way sends nothing more", async () => {
  const gate = later();
  const { doc, calls } = await opened({ reply: server({ "POST api/account/messages": () => gate.promise.then(() => ({ status: 201, body: { message: SENT } })) }) }, "messages");
  doc.getElementById("account-body").value = "Bonjour, ça ne marche pas.";
  const send = action(doc, "send-message");
  click(doc, send);
  click(doc, send);
  assert.equal(send.disabled, true);
  assert.equal(sentMessages(calls), 1);
  gate.release();
  await tick();
  await tick();
  assert.equal(sentMessages(calls), 1);
});

test("after a message is sent, the focus is on the emptied message field", async () => {
  const { doc } = await opened({ reply: server({ "POST api/account/messages": { status: 201, body: { message: SENT } } }) }, "messages");
  doc.getElementById("account-body").value = "Bonjour";
  click(doc, action(doc, "send-message"));
  await tick();
  await tick();
  assert.equal(doc.activeElement, doc.getElementById("account-body"));
  assert.equal(doc.getElementById("account-message-status").textContent, "Message envoyé. L’équipe te répond ici ou par e-mail.");
});

test("after the password changed, the focus stays in the dialog, on the emptied field", async () => {
  const { doc } = await opened({ reply: server({ "api/account/password": ok({ account: ACCOUNT }) }) });
  doc.getElementById("account-new").value = "nouveau-mot-de-passe";
  click(doc, action(doc, "save-password"));
  await tick();
  await tick();
  assert.equal(doc.activeElement, doc.getElementById("account-new"));
});

test("the three tabs are reached with the arrow keys, Home and End, and the one reached is selected", async () => {
  const { doc } = await opened({ reply: server() });
  const [account, messages, data] = tabs(doc);
  assert.deepEqual(tabs(doc).map((tab) => tab.tabIndex), [0, -1, -1]);

  assert.equal(press(doc, account, "ArrowRight").prevented, true);
  await tick();
  assert.equal(doc.activeElement, messages);
  assert.deepEqual(tabs(doc).map((tab) => tab.getAttribute("aria-selected")), ["false", "true", "false"]);
  assert.deepEqual(tabs(doc).map((tab) => tab.tabIndex), [-1, 0, -1]);

  press(doc, messages, "End");
  await tick();
  assert.equal(doc.activeElement, data);
  press(doc, data, "ArrowRight");
  await tick();
  assert.equal(doc.activeElement, account, "wraps around to the first tab");
  press(doc, account, "ArrowLeft");
  await tick();
  assert.equal(doc.activeElement, data, "wraps around to the last tab");
  press(doc, data, "Home");
  await tick();
  assert.equal(doc.activeElement, account);
  assert.equal(press(doc, account, "a").prevented, false);
  assert.equal(doc.getElementById("account-body-panel").getAttribute("aria-labelledby"), "account-tab-account");
});

test("the unread count on the « Messages » tab goes away once the messages are read", async () => {
  const gate = later();
  const reply = server({
    "api/account": ok({ account: ACCOUNT, unread: 2 }),
    "api/account/messages/read": () => gate.promise.then(() => ok({ ok: true }))
  });
  const { doc, window } = boot({ reply });
  await tick();
  await window.KenobiAccount.open("messages");
  await tick();
  assert.equal(doc.getElementById("account-tab-badge").hidden, false);
  assert.equal(doc.getElementById("account-tab-badge").textContent, "2");
  gate.release();
  await tick();
  await tick();
  assert.equal(doc.getElementById("account-tab-badge").hidden, true);
});

test("a sign-out the server did not confirm keeps the learner on the page, with the error", async () => {
  const { doc, replaced } = await opened({ reply: server({ "api/auth/logout": { status: 500, body: { error: "Erreur serveur." } } }) });
  click(doc, action(doc, "logout"));
  await tick();
  await tick();
  assert.deepEqual(replaced, []);
  assert.equal(doc.getElementById("account-devices-status").textContent, "Erreur serveur.");
  assert.equal(doc.getElementById("account-devices-status").dataset.tone, "error");
});

test("a confirmed sign-out, or a session that was already over, goes to the farewell page", async () => {
  for (const answer of [ok({ ok: true }), { status: 401, body: { error: "Session expirée." } }]) {
    const { doc, replaced } = await opened({ reply: server({ "api/auth/logout": answer }) });
    click(doc, action(doc, "logout"));
    await tick();
    await tick();
    assert.deepEqual(replaced, ["./?au-revoir=1"]);
  }
});
