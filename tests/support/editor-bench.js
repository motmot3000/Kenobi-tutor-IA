// A bench for terminal.js: the real core.js, editor.js and terminal.js run in a fake DOM, against a fake bridge that
// proves that it knows the pairing code, then speaks the open / save / run messages (modification dates and conflicts
// included). No network, no browser.
// Timers are virtual: bench.advance(ms) moves the clock, so nothing here waits for a real 700 ms or 3 s.
"use strict";
const { createRealm, loadScript, jsonResponse } = require("./dom.js");

const LESSON = { id: "boucles-1", course: "python", title: "Boucles", language: "python", file: "exercice.py", terminal: true };
const LESSON_2 = { id: "boucles-2", course: "python", title: "Boucles 2", language: "python", file: "exercice.py", terminal: true };
const NO_TERMINAL = { id: "theorie-1", course: "python", title: "Théorie", language: "python", file: "exercice.py", terminal: false };
const READY = { t: "ready", shellLabel: "bash", host: "poste-test", osLabel: "Linux", sep: "/", workspace: "/tmp/kenobi-ws", root: "/tmp/kenobi-ws", cwd: "/tmp/kenobi-ws", integration: true, busy: false };

const TOKEN = "t".repeat(48);

const settle = () => new Promise((resolve) => setImmediate(resolve));

// The files of the bridge: "lesson/file" -> { code, mtime }, with the checks of terminal_bridge.save_file.
class FakeBridge {
  constructor(files) {
    this.clock = 1000;
    this.files = new Map(Object.entries(files).map(([key, code]) => [key, { code, mtime: this.clock }]));
    this.captured = true;
    this.saveReplies = true;
    this.refuseSaves = "";
    this.listing = [];
  }

  code(key) {
    return this.files.get(key)?.code;
  }

  // A change made outside Kenobi (another editor, a command of the terminal).
  external(key, code) {
    this.clock += 10;
    this.files.set(key, { code, mtime: this.clock });
  }

  handle(message) {
    const key = `${message.lesson}/${message.file}`;
    const file = this.files.get(key);
    if (message.t === "open") {
      const path = `/tmp/kenobi-ws/${key}`;
      return file ? { t: "file", exists: true, code: file.code, path, mtime: file.mtime } : { t: "file", exists: false, code: "", path };
    }
    if (message.t === "save") {
      if (this.refuseSaves) return { t: "error", message: this.refuseSaves, for: "save" };
      if (file && (!message.mtime || message.mtime !== file.mtime)) {
        return { t: "conflict", file: message.file, mtime: file.mtime, message: "Le fichier a changé sur le disque." };
      }
      this.clock += 10;
      this.files.set(key, { code: message.code, mtime: this.clock });
      return this.saveReplies ? { t: "saved", file: message.file, mtime: this.clock } : null;
    }
    if (message.t === "list") return { t: "files", files: this.listing, path: `/tmp/kenobi-ws/${message.lesson}` };
    if (message.t === "ping") return { t: "pong" };
    if (message.t === "run") {
      return { t: "run-started", runId: `run${message.id}`, command: `python3 ${message.file}`, captured: this.captured };
    }
    return null;
  }
}

// `browser` and `bridge`: those of an earlier page, for a page loaded again. `plugged: false` leaves the bridge out.
async function boot({
  files = { "boucles-1/exercice.py": "print('a')\n", "boucles-2/exercice.py": "print('boucles 2')\n", "boucles-1/solution.py": "print('solution')\n" },
  lesson = LESSON,
  settings = {},
  ready = {},
  browser = new Map(),
  bridge = new FakeBridge(files),
  plugged = true
} = {}) {
  const sockets = [];
  const sent = [];
  const toasts = [];
  const shares = [];
  const timers = [];
  let now = 0;
  let timerId = 0;

  const virtual = {
    setTimeout(callback, delay = 0) {
      timerId += 1;
      timers.push({ id: timerId, at: now + Math.max(0, delay), callback });
      return timerId;
    },
    clearTimeout(id) {
      const at = timers.findIndex((timer) => timer.id === id);
      if (at >= 0) timers.splice(at, 1);
    },
    // The heartbeat of the page is an interval: virtual too, so that no real timer outlives a test.
    setInterval(callback, delay = 0) {
      timerId += 1;
      const id = timerId;
      const arm = () => timers.push({ id, at: now + Math.max(1, delay), callback: () => { arm(); callback(); } });
      arm();
      return id;
    },
    clearInterval(id) {
      virtual.clearTimeout(id);
    }
  };

  class FakeSocket {
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = FakeSocket.CONNECTING;
      this.listeners = new Map();
      this.closed = false;
      this.index = sockets.length;
      sockets.push(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    emit(type, event) {
      for (const fn of this.listeners.get(type) || []) fn(event);
    }

    send(text) {
      const message = JSON.parse(text);
      sent.push({ ...message, socket: this.index });
      const reply = bridge.handle(message);
      if (reply) this.reply({ ...reply, id: message.id });
    }

    reply(event) {
      Promise.resolve().then(() => {
        if (!this.closed) this.emit("message", { data: JSON.stringify(event) });
      });
    }

    close() {
      this.closed = true;
      this.readyState = FakeSocket.CLOSED;
    }
  }
  FakeSocket.CONNECTING = 0;
  FakeSocket.OPEN = 1;
  FakeSocket.CLOSING = 2;
  FakeSocket.CLOSED = 3;

  const realm = createRealm({
    storage: browser,
    fetch: async (url) => (url === "api/terminal"
      ? jsonResponse({ available: true, url: "ws://127.0.0.1:18200/terminal", token: TOKEN })
      : jsonResponse({ error: "unknown test route" }, { status: 404 })),
    globals: { WebSocket: FakeSocket, crypto: require("node:crypto").webcrypto,
      setTimeout: virtual.setTimeout, clearTimeout: virtual.clearTimeout, setInterval: virtual.setInterval, clearInterval: virtual.clearInterval }
  });
  loadScript(realm, "core.js");
  loadScript(realm, "editor.js");
  const RealEditor = realm.sandbox.KenobiEditor;
  const editors = [];
  realm.sandbox.KenobiEditor = {
    create(host, options) {
      const api = RealEditor.create(host, options);
      editors.push(api);
      return api;
    }
  };
  const chosen = JSON.parse(browser.get("kenobi.terminal.v1") || '{"open":true,"editor":true}');
  browser.set("kenobi.terminal.v1", JSON.stringify({ ...chosen, ...settings }));
  loadScript(realm, "terminal.js");

  const $ = (id) => realm.document.getElementById(id);
  // The drawer sits in a shell 800 px high, 300 px from the top (for the resize handle).
  $("terminal-drawer").parentElement = { getBoundingClientRect: () => ({ height: 800 }) };
  $("terminal-drawer").rect = { top: 400, bottom: 800, height: 400 };

  const terminal = realm.sandbox.KenobiTerminal;
  terminal.init({
    lesson,
    onShow: (snapshot) => shares.push(snapshot),
    toast: (message) => toasts.push(message)
  });

  const api = {
    $,
    realm,
    terminal,
    bridge,
    sockets,
    sent,
    toasts,
    shares,
    action(term) {
      const button = { dataset: { term }, closest: () => null };
      $("terminal-drawer").dispatchEvent({ type: "click", target: { closest: () => button } });
      return settle();
    },
    settle,
    // How many timers are still to come.
    waiting: () => timers.length,
    editor: () => editors[editors.length - 1],
    value: () => editors[editors.length - 1].getValue(),
    input: () => editors[editors.length - 1].element,
    last: () => sockets[sockets.length - 1],
    of(type) { return sent.filter((message) => message.t === type); },
    clearSent() { sent.length = 0; },
    // Moves the virtual clock and runs the timers that fall due, letting each one finish.
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        if (!timers.length || timers[0].at > target) break;
        const timer = timers.shift();
        now = Math.max(now, timer.at);
        timer.callback();
        await settle();
      }
      now = target;
      await settle();
    },
    // The bridge says ready on this socket: the page is plugged in and loads the lesson.
    async ready(socket = sockets[sockets.length - 1], extra = {}) {
      socket.readyState = FakeSocket.OPEN;
      socket.emit("open", {});
      // The page says hello with a nonce; the bridge proves it knows the code, and the page believes nothing before.
      const hello = sent.filter((message) => message.t === "hello" && message.socket === socket.index).pop();
      if (hello) {
        const bridgeNonce = "b".repeat(32);
        const proof = realm.sandbox.KenobiCore.bridgeProof("bridge", TOKEN, Number(new URL(socket.url).port), hello.nonce, bridgeNonce);
        socket.emit("message", { data: JSON.stringify({ t: "challenge", nonce: bridgeNonce, proofs: [proof] }) });
      }
      socket.emit("message", { data: JSON.stringify({ ...READY, ...extra }) });
      await settle();
    },
    // The link to the bridge falls (its window is closed, the computer is unplugged).
    async drop(socket = sockets[sockets.length - 1]) {
      socket.readyState = FakeSocket.CLOSED;
      socket.emit("close", { code: 1006 });
      await settle();
    },
    // The page comes back to the window: it tries the bridge at once, which is there again.
    async reconnect(extra = {}) {
      // Opening the drawer (« Mettre dans l’éditeur ») already tried: a socket is waiting for its ready.
      const waiting = sockets.at(-1)?.readyState === FakeSocket.CONNECTING;
      const before = sockets.length;
      if (!waiting) {
        realm.sandbox.dispatchEvent({ type: "focus" });
        await settle();
        await settle();
        if (sockets.length === before) throw new Error("the page did not try to reconnect");
      }
      await api.ready(sockets[sockets.length - 1], extra);
    },
    // F5: the page goes, and the same browser loads it again, with the same bridge.
    async reload(options = {}) {
      realm.sandbox.dispatchEvent({ type: "pagehide" });
      await settle();
      return boot({ lesson, browser, bridge, ...options });
    },
    // An event of the bridge (command-start, command-done, state, exit…).
    async emit(event, socket = sockets[sockets.length - 1]) {
      socket.emit("message", { data: JSON.stringify(event) });
      await settle();
    },
    // What the learner types: refused by a read-only editor, as a browser would.
    async type(text) {
      const input = api.input();
      if (input.readOnly) return false;
      input.value = text;
      input.dispatchEvent({ type: "input" });
      await settle();
      return true;
    },
    press(key, extra = {}) {
      const event = { type: "keydown", key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...extra };
      api.input().dispatchEvent(event);
      return settle();
    },
    async ctrlS() {
      await api.press("s", { ctrlKey: true });
    },
    async ctrlEnter(extra = {}) {
      await api.press("Enter", { ctrlKey: true, ...extra });
    },
    // A click on one of the buttons of the conflict notice.
    async conflict(action) {
      $("file-conflict").dispatchEvent({ type: "click", target: { closest: () => ({ dataset: { conflict: action } }) } });
      await settle();
    }
  };

  await settle();
  await settle();
  if (plugged && !sockets.length) throw new Error("the page did not open a socket");
  if (plugged) await api.ready(sockets[0], ready);
  return api;
}

module.exports = { boot, settle, LESSON, LESSON_2, NO_TERMINAL };
