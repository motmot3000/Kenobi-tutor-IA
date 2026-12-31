// Runs the real core.js and terminal.js in a node vm, with a minimal fake DOM, a fake WebSocket that the test
// drives, a fake fetch, a virtual clock (a 15 s heartbeat takes no real time) and a fake xterm.js that arrives when the
// test says so. Anything not simulated is absent (undefined), so a missing piece shows at once instead of being hidden.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "../..");

function makeNode(registry) {
  const listeners = new Map();
  const attributes = new Map();
  const node = {
    value: "", textContent: "", title: "", hidden: false, disabled: false, innerHTML: "", className: "",
    dataset: {}, style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    clientWidth: 0, clientHeight: 0,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    querySelector(selector) {
      if (!registry.has(selector)) registry.set(selector, makeNode(registry));
      return registry.get(selector);
    },
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    getAttribute: (name) => (attributes.has(name) ? attributes.get(name) : null),
    setAttribute: (name, value) => attributes.set(name, String(value)),
    focus() {},
    hidePopover() {},
    showPopover() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
  };
  return node;
}

function makeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const clock = {
    setTimeout(fn, ms = 0) {
      const id = next++;
      timers.set(id, { at: now + ms, fn, every: 0 });
      return id;
    },
    setInterval(fn, ms) {
      const id = next++;
      timers.set(id, { at: now + ms, fn, every: ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    clearInterval: (id) => timers.delete(id),
    pending: () => timers.size,
    settle,
    // Runs every timer due within `ms`, in order, letting promises settle between them.
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        const [id, timer] = due;
        now = Math.max(now, timer.at);
        if (timer.every) timer.at += timer.every;
        else timers.delete(id);
        timer.fn();
        await settle();
      }
      now = end;
      await settle();
    }
  };
  return clock;
}

class FakeSocket {
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.readyState = FakeSocket.CONNECTING;
    this.sent = [];
    this.listeners = new Map();
    FakeSocket.all.push(this);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  emit(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }

  send(data) {
    this.sent.push(typeof data === "string" ? JSON.parse(data) : data);
  }

  close() {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.emit("close", { code: 1000 });
  }

  // What the test plays: the browser opens the connection, the bridge speaks.
  open() {
    this.readyState = FakeSocket.OPEN;
    this.emit("open");
  }

  says(message) {
    this.emit("message", { data: typeof message === "string" ? message : JSON.stringify(message) });
  }

  fall(code = 1006) {
    this.readyState = FakeSocket.CLOSED;
    this.emit("close", { code });
  }

  messages(type) {
    return this.sent.filter((message) => message && message.t === type);
  }

  // The answer to the last request of this type, with its id (the bridge answers requests by id).
  replies(type, body) {
    const request = this.messages(type).filter((message) => message.id).pop();
    if (request) this.says({ ...body, id: request.id });
  }
}

Object.assign(FakeSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, all: [] });

// What terminal.js uses of xterm.js. `screen` is what the learner sees: the text of the lines, the cursor on the last one.
class FakeTerminal {
  constructor(options) {
    this.options = options;
    this.cols = 80;
    this.rows = 24;
    this.screen = "";
    this.focused = 0;
    this.selection = "";
    FakeTerminal.all.push(this);
  }

  get buffer() {
    const lines = this.screen.split("\n");
    const line = (row) => (lines[row] === undefined ? undefined : { translateToString: () => lines[row] });
    return { active: { baseY: 0, viewportY: 0, cursorY: lines.length - 1, cursorX: lines[lines.length - 1].length, getLine: line } };
  }

  loadAddon() {}
  open(host) { this.host = host; }
  onData(fn) { this.types = fn; }
  onBinary() {}
  onResize(fn) { this.resized = fn; }
  attachCustomKeyEventHandler() {}
  write(data) { this.screen += typeof data === "string" ? data : new TextDecoder().decode(data); }
  reset() { this.screen = ""; }
  clear() { this.screen = this.screen.split("\n").pop(); }
  focus() { this.focused += 1; }
  hasSelection() { return Boolean(this.selection); }
  getSelection() { return this.selection; }
  clearSelection() { this.selection = ""; }
  paste(text) { this.types(text); }
}

const fakeEditor = () => {
  let value = "";
  return {
    focused: 0,
    getValue: () => value, setValue: (text) => { value = text; }, replaceAll: (text) => { value = text; },
    setReadOnly() {}, setDiagnostic() {}, setLanguage() {}, refresh() {}, focus() { this.focused += 1; }, goToLine() {}
  };
};

// routes: { terminal: <body of api/terminal, a function, or "hold": answered by h.answer>, health: { [port]: <body> | null | "hang" } }
function boot({ backend = "server", routes = {}, hash = "", stored = {}, session = {}, vault = null, narrow = false } = {}) {
  FakeSocket.all = [];
  FakeTerminal.all = [];
  const registry = new Map();
  const nodes = new Map();
  const clock = makeClock();
  const toasts = [];
  const fetches = [];
  const held = [];
  const documentNode = makeNode(registry);
  documentNode.getElementById = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(registry));
    return nodes.get(id);
  };
  // The drawer sits in a shell 800 px high.
  documentNode.getElementById("terminal-drawer").parentElement = { getBoundingClientRect: () => ({ height: 800 }) };
  documentNode.visibilityState = "visible";
  documentNode.body = makeNode(registry);
  documentNode.activeElement = documentNode.body;
  // The scripts and style sheets the page adds: the test delivers them, or makes them fail.
  const asked = [];
  documentNode.createElement = (tag) => Object.assign(makeNode(registry), { tag, remove() {} });
  documentNode.head = { insertBefore: (node) => asked.push(node) };
  const nameOf = (node) => String(node.src || node.href).split("/").pop();
  const observers = [];
  const editors = [];
  const width = { matches: narrow, listeners: [], addEventListener: (_, fn) => width.listeners.push(fn) };
  const local = new Map(Object.entries({ "kenobi.terminal.v1": JSON.stringify({ open: true, editor: false }), ...stored }));
  const tab = new Map(Object.entries(session));
  const storage = (map) => ({
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key)
  });
  const fakeFetch = (url, options = {}) => new Promise((resolve, reject) => {
    fetches.push(String(url));
    const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (options.signal) options.signal.addEventListener("abort", abort);
    const answer = (body) => resolve({ ok: true, status: 200, json: async () => body });
    const health = String(url).match(/^http:\/\/127\.0\.0\.1:(\d+)\/health$/);
    if (health) {
      const body = routes.health?.[health[1]];
      if (body === "hang") return;
      if (body) return answer(body);
      return reject(new TypeError("Failed to fetch"));
    }
    if (url === "api/terminal") {
      const body = typeof routes.terminal === "function" ? routes.terminal() : routes.terminal;
      if (body === "hang") return;
      if (body === "hold") return held.push({ answer, abort });
      return answer(body || { available: false, reason: "remote" });
    }
    reject(new TypeError(`fetch inattendu : ${url}`));
  });
  const windowNode = makeNode(registry);
  const sandbox = {
    console, AbortController, TextEncoder, TextDecoder, URL, URLSearchParams, Promise, JSON, Date, Math, Uint8Array,
    crypto: require("node:crypto").webcrypto,
    WebSocket: FakeSocket,
    fetch: fakeFetch,
    document: documentNode,
    localStorage: storage(local),
    sessionStorage: storage(tab),
    history: { replaceState() { sandbox.location.hash = ""; } },
    location: { origin: "http://127.0.0.1:8192", pathname: "/", search: "", hash },
    navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/150.0", platform: "Linux x86_64" },
    isSecureContext: true,
    KENOBI_BACKEND: backend,
    KenobiEditor: { create: () => { editors.push(fakeEditor()); return editors[editors.length - 1]; } },
    KenobiVault: vault || undefined,
    matchMedia: () => width,
    ResizeObserver: class { constructor(fn) { observers.push(fn); } observe() {} },
    requestAnimationFrame: (fn) => clock.setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clock.clearTimeout(id),
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    addEventListener: (type, fn) => windowNode.addEventListener(type, fn),
    removeEventListener() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ["core.js", "terminal.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file });
  }
  const terminal = sandbox.KenobiTerminal;
  const toBytes = (text) => new TextEncoder().encode(text).buffer;
  FakeSocket.prototype.prints = function (text) { this.emit("message", { data: toBytes(text) }); };
  terminal.init({ lesson: { id: "boucles-1", course: "python", title: "Boucles", language: "python", file: "exercice.py", terminal: true }, toast: (text) => toasts.push(text) });
  return {
    terminal, clock, toasts, fetches, local, tab, core: sandbox.KenobiCore,
    // The terminal's place on screen: nothing while the drawer is closed or hidden (a phone, the home page).
    show(width = 640, height = 300) {
      Object.assign(documentNode.getElementById("xterm-host"), { clientWidth: width, clientHeight: height });
      for (const fn of observers) fn();
    },
    // The window gets wider, or narrower than what the drawer needs.
    resize(small) {
      width.matches = small;
      for (const fn of width.listeners) fn();
    },
    // The oldest request held gets its answer, or none at all.
    async answer(body) {
      const request = held.shift();
      if (body) request.answer(body);
      else request.abort();
      for (let i = 0; i < 6; i += 1) await clock.settle();
    },
    held: () => held.length,
    // The tab goes behind another one, or comes back in front.
    see(visible) {
      documentNode.visibilityState = visible ? "visible" : "hidden";
      documentNode.dispatchEvent({ type: "visibilitychange" });
    },
    editorFocused: () => editors.reduce((sum, editor) => sum + editor.focused, 0),
    // Another tab of the same browser wrote this key.
    tellStorage: (key) => windowNode.dispatchEvent({ type: "storage", key }),
    asked: () => asked.map(nameOf),
    async deliver(...names) {
      for (const node of asked.filter((item) => names.includes(nameOf(item)) && !item.done)) {
        node.done = true;
        if (nameOf(node) === "xterm.js") sandbox.Terminal = FakeTerminal;
        if (nameOf(node) === "addon-fit.js") sandbox.FitAddon = { FitAddon: class { fit() {} } };
        node.dispatchEvent({ type: "load" });
      }
      await clock.settle();
    },
    // The file is not what it should be (the page of a Wi-Fi portal): the browser says « load » all the same.
    arrivesEmpty(name) {
      const node = asked.filter((item) => nameOf(item) === name && !item.done).pop();
      node.done = true;
      node.dispatchEvent({ type: "load" });
    },
    async refuse(name) {
      const node = asked.filter((item) => nameOf(item) === name && !item.done).pop();
      node.done = true;
      node.dispatchEvent({ type: "error" });
      await clock.settle();
    },
    // The terminal on screen, xterm.js there.
    async shown() {
      this.show();
      await this.deliver("xterm.css", "xterm.js", "addon-fit.js");
      return this.term();
    },
    term: () => FakeTerminal.all[FakeTerminal.all.length - 1] || null,
    document: documentNode,
    sockets: () => FakeSocket.all,
    last: () => FakeSocket.all[FakeSocket.all.length - 1],
    el: (id) => documentNode.getElementById(id),
    status: () => documentNode.getElementById("terminal-drawer").dataset.status,
    statusText: () => documentNode.getElementById("terminal-status-text").textContent,
    overlay: () => documentNode.getElementById("term-overlay").innerHTML,
    // Lets the page start (config, probes) until it has opened a socket or settled.
    async settle(times = 6) {
      for (let i = 0; i < times; i += 1) await clock.settle();
    },
    // The bridge proves it knows `token`, the page answers, the bridge says ready: a plugged terminal.
    async plug(socket, { token, port, extra = [] }) {
      socket.open();
      const hello = socket.messages("hello")[0];
      const bridgeNonce = "b".repeat(32);
      socket.says({ t: "challenge", nonce: bridgeNonce, version: "1.4.0", protocol: 3,
        proofs: [sandbox.KenobiCore.bridgeProof("bridge", token, port, hello.nonce, bridgeNonce)] });
      for (const message of extra) socket.says(message);
      socket.says({ t: "ready", version: "1.4.0", protocol: 3, shellLabel: "bash", host: "poste-test", sep: "/", workspace: "/home/t/Kenobi/python", cwd: "~", integration: true, busy: false });
      await clock.settle();
      socket.replies("open", { t: "file", exists: true, code: "", path: "/home/t/Kenobi/python/boucles-1/exercice.py" });
      await clock.settle();
    }
  };
}

module.exports = { boot, FakeSocket };
