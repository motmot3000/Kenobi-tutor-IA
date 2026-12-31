// The terminal drawer's connection to the bridge: real terminal.js and core.js, fake DOM, fake WebSocket, virtual clock.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./fixtures/terminal-harness.js");

const TOKEN = "a".repeat(48);
const OTHER = "c".repeat(48);
const SESSION_KEY = "kenobi.terminal.pairing.v2";
const LEGACY_KEY = "kenobi.terminal.pairing.v1";
const health = (protocol = 3) => ({ ok: true, app: "kenobi-terminal", protocol, version: protocol >= 3 ? "1.4.0" : "1.3.0", shell: "bash", host: "poste", service: false, attached: false });

// A page of another computer (or the web version), already paired with a bridge on 8194.
const paired = (options = {}) => boot({
  routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } },
  session: { [SESSION_KEY]: `8194-${TOKEN}` },
  ...options
});
// The page opened on the computer that runs server.py: the server hands over the token.
const local = (options = {}) => boot({
  routes: { terminal: { available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN }, health: { 8194: health() } },
  ...options
});
const retry = (h) => h.el("term-overlay").dispatchEvent({ type: "click", target: { closest: (query) => (query === "[data-plug]" ? { dataset: { plug: "retry" } } : null) } });
const click = (h, action) => {
  const button = { dataset: { term: action }, closest: () => null };
  h.el("terminal-drawer").dispatchEvent({ type: "click", target: { closest: () => button } });
};

test("a bridge that answers /health but never opens the socket is given up on", async () => {
  const h = paired();
  await h.settle();
  assert.equal(h.sockets().length, 1);
  assert.equal(h.status(), "connecting");
  await h.clock.advance(5900);
  assert.equal(h.status(), "connecting");
  await h.clock.advance(200);
  assert.equal(h.status(), "offline");
  assert.equal(h.statusText(), "Pont injoignable");
  assert.match(h.overlay(), /Réessayer/);
  assert.equal(h.sockets()[0].readyState, 3);
  await h.clock.advance(2000); // the usual reconnection takes over
  assert.equal(h.sockets().length, 2);
});

test("a bridge that opens the socket but never says ready is given up on too, in the local mode as well", async () => {
  const h = local();
  await h.settle();
  const first = h.last();
  first.open();
  assert.equal(first.messages("hello").length, 1);
  await h.clock.advance(6100);
  assert.equal(h.status(), "offline");
  await h.clock.advance(2000);
  assert.equal(h.sockets().length, 2);
});

test("the « Branchement… » button does not stay stuck when the bridge never answers", async () => {
  const h = boot({ routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await h.settle();
  assert.equal(h.status(), "unpaired");
  h.el("term-overlay").dispatchEvent({
    type: "submit",
    target: { matches: () => true, elements: { code: { value: `Code : 8194-${TOKEN}` } } },
    preventDefault() {}
  });
  await h.settle();
  assert.match(h.overlay(), /Branchement…/);
  await h.clock.advance(6100);
  assert.doesNotMatch(h.overlay(), /Branchement…/);
  assert.equal(h.status(), "offline");
});

test("a page whose api/terminal never answers stops waiting", async () => {
  const h = boot({ routes: { terminal: "hang" } });
  await h.settle();
  await h.clock.advance(5100);
  assert.equal(h.status(), "offline");
});

test("a server or a bridge away when the page loads is tried again by itself", async () => {
  for (const reason of ["bridge", "offline"]) {
    const routes = { terminal: { available: false, reason }, health: { 8194: health() } };
    const h = local({ routes });
    await h.settle();
    assert.equal(h.status(), reason);
    routes.terminal = { available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN };
    await h.clock.advance(1600);
    assert.equal(h.sockets().length, 1);
  }
});

test("a frozen bridge is detected by its missing pongs and the usual reconnection starts", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  assert.equal(h.status(), "ready");
  const socket = h.last();
  for (let round = 1; round <= 2; round += 1) {
    await h.clock.advance(15000);
    assert.equal(socket.messages("ping").length, round);
    socket.replies("ping", { t: "pong" });
    await h.clock.settle();
  }
  assert.equal(h.status(), "ready");
  await h.clock.advance(15000); // third ping: no answer
  assert.equal(socket.messages("ping").length, 3);
  await h.clock.advance(5000);
  assert.equal(h.status(), "ready", "one missing answer is not a loss");
  await h.clock.advance(10000);
  assert.equal(socket.messages("ping").length, 4);
  await h.clock.advance(5000);
  assert.equal(h.status(), "offline");
  assert.equal(socket.readyState, 3);
  assert.deepEqual(h.toasts, []);
  await h.clock.advance(2000);
  assert.equal(h.sockets().length, 2);
});

test("an error of the bridge with no request to answer is shown, and « Terminal relancé. » waits for ready", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  const socket = h.last();
  const refused = "Le terminal ne lit plus son entrée : arrête le programme (Ctrl+C).";
  socket.says({ t: "error", message: refused, for: "input" });
  socket.says({ t: "error", message: refused, for: "input" });
  assert.deepEqual(h.toasts, [refused], "the same refusal is not repeated at each key");
  // A restart the bridge cannot do: its words, and no « relancé ».
  click(h, "restart");
  assert.equal(socket.messages("restart").length, 1);
  assert.ok(!h.toasts.includes("Terminal relancé."));
  socket.says({ t: "exit", code: null });
  socket.says({ t: "error", message: "Impossible de lancer le terminal : le dossier de travail est introuvable ou inaccessible.", for: "restart" });
  assert.equal(h.status(), "exited");
  assert.equal(h.toasts.length, 2);
  assert.match(h.toasts[1], /dossier de travail/);
  assert.ok(!h.toasts.includes("Terminal relancé."));
  // A restart that works: announced when the bridge says ready.
  click(h, "restart");
  socket.says({ t: "restarted" });
  assert.ok(!h.toasts.includes("Terminal relancé."));
  socket.says({ t: "ready", protocol: 3, shellLabel: "bash", host: "poste-test", integration: true, busy: false });
  assert.equal(h.toasts.filter((text) => text === "Terminal relancé.").length, 1);
  assert.equal(h.status(), "ready");
});

test("a shell that stops says why, with its exit code", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  h.last().says({ t: "exit", code: 127 });
  assert.equal(h.status(), "exited");
  assert.match(h.overlay(), /code 127/);
  assert.doesNotMatch(h.overlay(), /commande exit/);
  h.last().says({ t: "exit", code: 0 });
  assert.match(h.overlay(), /commande exit/);
});

test("a bridge that cannot start the shell is a bridge in error, not a browser that blocks", async () => {
  const h = paired();
  await h.settle();
  const socket = h.last();
  socket.open();
  const hello = socket.messages("hello")[0];
  socket.says({ t: "challenge", nonce: "b".repeat(32), protocol: 3, proofs: [h.core.bridgeProof("bridge", TOKEN, 8194, hello.nonce, "b".repeat(32))] });
  socket.says({ t: "fatal", message: "Impossible de lancer le terminal : le dossier de travail est introuvable ou inaccessible." });
  socket.fall(1011);
  assert.equal(h.status(), "failed");
  assert.equal(h.statusText(), "Pont en erreur");
  assert.match(h.overlay(), /dossier de travail est introuvable/);
  assert.doesNotMatch(h.overlay(), /bloque/);
  assert.deepEqual(h.toasts, []);
});

test("the token never goes to the bridge: it is proved, and the bridge proves itself first", async () => {
  const h = paired();
  await h.settle();
  const socket = h.last();
  assert.deepEqual(Array.from(socket.protocols), ["kenobi-terminal.v1"]);
  assert.ok(!socket.url.includes(TOKEN));
  socket.open();
  assert.equal(socket.sent.length, 1);
  const hello = socket.sent[0];
  assert.equal(hello.t, "hello");
  assert.match(hello.nonce, /^[0-9a-f]{32}$/);
  assert.equal(socket.messages("auth").length, 0, "nothing but hello before the bridge has proved itself");
  socket.says({ t: "challenge", nonce: "b".repeat(32), protocol: 3, proofs: [h.core.bridgeProof("bridge", TOKEN, 8194, hello.nonce, "b".repeat(32))] });
  const auth = socket.messages("auth");
  assert.equal(auth.length, 1);
  assert.equal(auth[0].proof, h.core.bridgeProof("page", TOKEN, 8194, hello.nonce, "b".repeat(32)));
  assert.ok(!JSON.stringify(socket.sent).includes(TOKEN));
});

test("a process on the port that does not know the code gets nothing and the page asks for the code", async () => {
  const h = paired();
  await h.settle();
  const socket = h.last();
  socket.open();
  const hello = socket.messages("hello")[0];
  socket.says({ t: "challenge", nonce: "b".repeat(32), protocol: 3, proofs: [h.core.bridgeProof("bridge", OTHER, 8194, hello.nonce, "b".repeat(32))] });
  assert.equal(socket.messages("auth").length, 0);
  assert.equal(socket.readyState, 3);
  assert.equal(h.status(), "rekey");
  // The same proof computed for another port is no proof either (a relay between the page and another bridge).
  const h2 = paired();
  await h2.settle();
  const relayed = h2.last();
  relayed.open();
  const hello2 = relayed.messages("hello")[0];
  relayed.says({ t: "challenge", nonce: "b".repeat(32), protocol: 3, proofs: [h2.core.bridgeProof("bridge", TOKEN, 8195, hello2.nonce, "b".repeat(32))] });
  assert.equal(relayed.messages("auth").length, 0);
  assert.equal(h2.status(), "rekey");
});

test("a bridge that says ready before it has proved itself is not believed", async () => {
  const h = paired();
  await h.settle();
  const socket = h.last();
  socket.open();
  socket.says({ t: "ready", protocol: 3, shellLabel: "bash", host: "intrus" });
  socket.says({ t: "paired", token: OTHER });
  assert.equal(h.status(), "connecting");
  assert.equal(h.tab.get(SESSION_KEY), `8194-${TOKEN}`);
  assert.equal(socket.messages("auth").length, 0);
});

test("a bridge older than the page is not sent anything and the learner is asked to download the new one", async () => {
  const h = paired({ routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health(2) } } });
  await h.settle();
  assert.equal(h.sockets().length, 0);
  assert.equal(h.status(), "outdated");
  assert.equal(h.statusText(), "Pont à mettre à jour");
  assert.match(h.overlay(), /Télécharge la nouvelle version du pont/);
  assert.match(h.overlay(), /version 1\.3\.0/);
  assert.match(h.overlay(), /kenobi-terminal\.py/);
  // The service of the computer that runs the server says how to update it instead.
  const service = local({ routes: { terminal: { available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN }, health: { 8194: health(2) } } });
  await service.settle();
  assert.equal(service.sockets().length, 0);
  assert.equal(service.status(), "stale");
  assert.match(service.overlay(), /trop ancien/);
  assert.match(service.overlay(), /systemctl --user restart kenobi-terminal\.service/);
});

test("an old bridge that could not be asked first is recognised by its refusal", async () => {
  const h = local({ routes: { terminal: { available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN }, health: {} } });
  await h.settle();
  const socket = h.last();
  socket.open();
  socket.says({ t: "denied", reason: "token", message: "Ce code n'est pas celui du pont.", version: "1.3.0" });
  socket.fall(4401);
  assert.equal(h.status(), "stale");
  // A bridge of this protocol that refuses the code is not an old one.
  const h2 = paired();
  await h2.settle();
  const fresh = h2.last();
  fresh.open();
  fresh.says({ t: "denied", reason: "token", message: "x", version: "1.4.0", protocol: 3 });
  fresh.fall(4401);
  assert.equal(h2.status(), "rekey");
});

test("the opening code of the link stays in memory until the bridge hands over its own code", async () => {
  const code = "d".repeat(48);
  const h = boot({ hash: `#terminal=8194-${code}`, routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await h.settle();
  assert.equal([...h.local.values(), ...h.tab.values()].some((value) => value.includes(code)), false);
  const socket = h.last();
  await h.plug(socket, { token: code, port: 8194, extra: [{ t: "paired", token: OTHER }] });
  assert.equal(h.status(), "ready");
  assert.equal(h.tab.get(SESSION_KEY), `8194-${OTHER}`);
  assert.equal([...h.local.values()].some((value) => value.includes(OTHER) || value.includes(code)), false);
  // The next connection proves with the bridge's own code.
  socket.fall(1006);
  await h.clock.advance(2000);
  const again = h.last();
  again.open();
  const hello = again.messages("hello")[0];
  again.says({ t: "challenge", nonce: "e".repeat(32), protocol: 3, proofs: [h.core.bridgeProof("bridge", OTHER, 8194, hello.nonce, "e".repeat(32))] });
  assert.equal(again.messages("auth")[0].proof, h.core.bridgeProof("page", OTHER, 8194, hello.nonce, "e".repeat(32)));
});

test("an opening code refused (too old, already used) gives way to the code this browser knows", async () => {
  const h = paired({ hash: `#terminal=8194-${"d".repeat(48)}` });
  await h.settle();
  const refuse = (socket) => {
    socket.open();
    socket.says({ t: "denied", reason: "token", message: "x", version: "1.5.0", protocol: 3 });
    socket.fall(4401);
  };
  refuse(h.last());
  await h.settle();
  assert.equal(h.sockets().length, 2);
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  assert.equal(h.status(), "ready");
  // Without any other code, the panel asks for it, and says that the bridge is there.
  const alone = boot({ hash: `#terminal=8194-${"d".repeat(48)}`, routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await alone.settle();
  refuse(alone.last());
  await alone.clock.advance(400);
  assert.equal(alone.status(), "unpaired");
  assert.match(alone.overlay(), /Pont détecté sur le port 8194/);
});

test("the code of an earlier version, in clear text in localStorage, is moved and wiped", async () => {
  const h = boot({
    stored: { [LEGACY_KEY]: JSON.stringify({ port: 8194, token: TOKEN, at: "2026-11-01T10:00:00Z" }) },
    routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } }
  });
  await h.settle();
  assert.equal(h.local.has(LEGACY_KEY), false);
  assert.equal([...h.local.values()].some((value) => value.includes(TOKEN)), false);
  assert.equal(h.tab.get(SESSION_KEY), `8194-${TOKEN}`);
  assert.equal(h.sockets().length, 1);
});

test("in the web version the code goes to the encrypted vault, and « Oublier » empties it", async () => {
  const secrets = {};
  const vault = {
    get: async (name) => secrets[name] || "",
    set: async (name, value) => { if (value) secrets[name] = value; else delete secrets[name]; }
  };
  const h = boot({ backend: "browser", vault, routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await h.settle();
  h.el("term-overlay").dispatchEvent({
    type: "submit",
    target: { matches: () => true, elements: { code: { value: `8194-${TOKEN}` } } },
    preventDefault() {}
  });
  await h.settle();
  assert.equal(secrets["terminal-pairing"], `8194-${TOKEN}`);
  assert.equal(h.tab.size + [...h.local.keys()].filter((key) => key.includes("pairing")).length, 0);
  // « Oublier toutes les clés » clears the vault; the page finds no code the next time.
  delete secrets["terminal-pairing"];
  const again = boot({ backend: "browser", vault, routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await again.settle();
  assert.equal(again.status(), "unpaired");
});

test("the panel says how long the code is kept: with the keys in the web version, for the tab elsewhere", async () => {
  const routes = { terminal: { available: false, reason: "remote" }, health: {} };
  const web = boot({ backend: "browser", vault: { get: async () => "", set: async () => {} }, routes });
  await web.settle();
  assert.equal(web.status(), "unpaired");
  assert.match(web.el("term-overlay").innerHTML, /ce navigateur garde son code avec tes clés/);
  const hosted = boot({ routes });
  await hosted.settle();
  assert.equal(hosted.status(), "unpaired");
  assert.match(hosted.el("term-overlay").innerHTML, /son code est redemandé dans chaque nouvel onglet/);
  assert.doesNotMatch(hosted.el("term-overlay").innerHTML, /Une seule fois par ordinateur/);
});

test("« Débrancher » forgets the code everywhere", async () => {
  const h = paired();
  await h.settle();
  assert.equal(h.sockets().length, 1);
  click(h, "unplug");
  assert.equal(h.status(), "unpaired");
  assert.equal(h.tab.size, 0);
  assert.equal(h.local.has(LEGACY_KEY), false);
});

// ── xterm.js, fetched when the terminal first shows ────────────────────────

test("the page does not carry xterm.js: it is fetched the first time the terminal is on screen, once", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.doesNotMatch(html, /vendor\/xterm/);
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  assert.equal(h.status(), "ready");
  assert.deepEqual(h.asked(), [], "an open drawer that does not show (a phone, the home page) loads nothing");
  h.show(0, 0);
  assert.deepEqual(h.asked(), []);
  h.show();
  assert.deepEqual(h.asked().sort(), ["addon-fit.js", "xterm.css", "xterm.js"]);
  assert.match(h.el("xterm-host").innerHTML, /Chargement du terminal/);
  await h.deliver("xterm.css", "xterm.js", "addon-fit.js");
  assert.equal(h.el("xterm-host").innerHTML, "");
  assert.equal(h.term().host, h.el("xterm-host"));
  h.show(700, 300);
  assert.equal(h.asked().length, 3);
});

test("a drawer closed while xterm.js loads gets its terminal when it shows again, without fetching anything twice", async () => {
  const h = local();
  await h.settle();
  h.show();
  h.show(0, 0);
  await h.deliver("xterm.css", "xterm.js", "addon-fit.js");
  assert.equal(h.term(), null, "xterm.js measures its characters: not in a hidden place");
  h.show();
  await h.settle();
  assert.ok(h.term());
  assert.equal(h.asked().length, 3);
});

test("what the shell prints before xterm.js is there is shown once it is, from a clean screen", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  const socket = h.last();
  socket.prints("ancien écran");
  socket.says({ t: "ready", protocol: 3, shellLabel: "bash", host: "poste-test", integration: true, busy: false });
  socket.prints("$ ls\n");
  h.show();
  socket.prints("exercice.py\n");
  await h.deliver("xterm.css", "xterm.js", "addon-fit.js");
  socket.prints("$ ");
  assert.equal(h.term().screen, "$ ls\nexercice.py\n$ ");
});

test("a long output printed before xterm.js is there keeps its end only", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  for (let index = 0; index < 40; index += 1) h.last().prints(`${String(index).padStart(2, "0")}${"x".repeat(65534)}`);
  await h.shown();
  const { screen } = h.term();
  assert.ok(screen.length <= 1024 * 1024 + 65536, `${screen.length} characters kept`);
  assert.ok(screen.includes("39xxx"));
  assert.ok(!screen.includes("00xxx"));
});

test("a terminal that cannot load says so; « Réessayer » fetches what is missing and nothing is lost", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  h.show();
  await h.deliver("xterm.css", "addon-fit.js");
  await h.refuse("xterm.js");
  assert.match(h.el("xterm-host").innerHTML, /n’a pas pu se charger/);
  assert.match(h.el("xterm-host").innerHTML, /data-term="load"/);
  assert.equal(h.status(), "ready", "the editor and the bridge still work");
  h.last().prints("$ ");
  click(h, "load");
  assert.match(h.el("xterm-host").innerHTML, /Chargement du terminal/);
  assert.deepEqual(h.asked().filter((name) => name === "xterm.js").length, 2);
  assert.equal(h.asked().length, 4);
  await h.deliver("xterm.js");
  assert.equal(h.el("xterm-host").innerHTML, "");
  assert.equal(h.term().screen, "$ ");
  assert.equal(h.term().focused, 1, "the button is gone: the focus goes to the terminal");
});

test("a script that arrives without what it should define counts as a failure, and can be fetched again", async () => {
  const h = local();
  await h.settle();
  h.show();
  await h.deliver("xterm.css", "addon-fit.js");
  h.arrivesEmpty("xterm.js");
  await h.settle();
  assert.match(h.el("xterm-host").innerHTML, /n’a pas pu se charger/);
  click(h, "load");
  await h.deliver("xterm.js");
  assert.ok(h.term());
});

test("the focus asked for while xterm.js loads goes to the terminal, unless the learner does something else meanwhile", async () => {
  const shell = { id: "navigation", course: "linux", title: "Navigation", language: "shell", file: "exercice.sh", terminal: true };
  for (const other of [null, "keydown", "pointerdown"]) {
    const h = local();
    await h.settle();
    h.terminal.setLesson(shell);
    h.terminal.open();
    await h.clock.advance(1);
    h.show();
    if (other) h.document.dispatchEvent({ type: other });
    await h.deliver("xterm.css", "xterm.js", "addon-fit.js");
    assert.equal(h.term().focused, other ? 0 : 1);
  }
});

// ── A phone, where styles.css hides the drawer ─────────────────────────────

test("on a phone the page looks for no bridge, even if the terminal was left open in this browser", async () => {
  const h = boot({ narrow: true, routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } }, session: { [SESSION_KEY]: `8194-${TOKEN}` } });
  await h.settle();
  await h.clock.advance(30000);
  assert.deepEqual(h.fetches, ["api/terminal"]);
  assert.equal(h.sockets().length, 0);
  assert.equal(h.status(), "off");
  h.resize(false); // turned to landscape, or a window made wider
  await h.settle();
  assert.equal(h.sockets().length, 1, "it opens as it was left");
});

test("what asks for the terminal on a phone says that it needs a wider screen, and opens nothing", async () => {
  const h = boot({ narrow: true, stored: { "kenobi.terminal.v1": "{}" }, routes: { terminal: { available: false, reason: "remote" } } });
  await h.settle();
  h.terminal.loadCode("print(1)");
  h.terminal.openFile("solution.py");
  h.terminal.goToLine("exercice.py", 3, "boucles-1");
  h.terminal.open();
  await h.settle();
  assert.equal(h.toasts.length, 4);
  for (const text of h.toasts) assert.match(text, /écran plus large/);
  assert.equal(h.status(), "off");
  assert.equal(JSON.parse(h.local.get("kenobi.terminal.v1")).open, undefined);
  assert.deepEqual(h.fetches, ["api/terminal"]);
});

// ── One configuration, the newest code ─────────────────────────────────────

test("two readings of the configuration at once are one: a slow failure does not unplug a terminal that works", async () => {
  const h = boot({ routes: { terminal: "hold", health: { 8194: health() } } });
  await h.settle();
  h.terminal.open();
  await h.settle();
  await h.answer({ available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN });
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  assert.equal(h.status(), "ready");
  while (h.held()) await h.answer(null);
  assert.equal(h.status(), "ready");
  assert.equal(h.sockets().length, 1);
  assert.equal(h.fetches.filter((url) => url === "api/terminal").length, 1);
});

test("a code the vault could not keep wins over the older one it holds, then takes its place once accepted", async () => {
  const secrets = { "terminal-pairing": `8194-${OTHER}` };
  let locked = true;
  const vault = {
    get: async (name) => { if (locked) throw new Error("locked"); return secrets[name] || ""; },
    set: async (name, value) => { if (locked) throw new Error("locked"); if (value) secrets[name] = value; else delete secrets[name]; }
  };
  const routes = { terminal: { available: false, reason: "remote" }, health: { 8194: health() } };
  const h = boot({ backend: "browser", vault, routes });
  await h.settle();
  h.el("term-overlay").dispatchEvent({ type: "submit", target: { matches: () => true, elements: { code: { value: `8194-${TOKEN}` } } }, preventDefault() {} });
  await h.settle();
  assert.equal(h.tab.get(SESSION_KEY), `8194-${TOKEN}`);
  locked = false; // the passphrase given in the settings, then the page loaded again
  const again = boot({ backend: "browser", vault, routes, session: Object.fromEntries(h.tab) });
  await again.settle();
  assert.equal(secrets["terminal-pairing"], `8194-${OTHER}`, "not replaced before the bridge says it is the right one");
  await again.plug(again.last(), { token: TOKEN, port: 8194 });
  assert.equal(again.status(), "ready");
  assert.equal(secrets["terminal-pairing"], `8194-${TOKEN}`);
  assert.equal(again.tab.has(SESSION_KEY), false);
});

test("a code pasted in another tab is found at the next try, and a vault emptied there empties this page", async () => {
  const secrets = { "terminal-pairing": `8194-${OTHER}` };
  const vault = { get: async (name) => secrets[name] || "", set: async (name, value) => { if (value) secrets[name] = value; else delete secrets[name]; } };
  const h = boot({ backend: "browser", vault, routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await h.settle();
  h.last().open();
  h.last().says({ t: "denied", reason: "token", message: "x", version: "1.5.0", protocol: 3 });
  h.last().fall(4401);
  assert.equal(h.status(), "rekey");
  secrets["terminal-pairing"] = `8194-${TOKEN}`;
  retry(h);
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  assert.equal(h.status(), "ready");
  delete secrets["terminal-pairing"];
  h.last().fall(1006);
  await h.clock.advance(2000);
  assert.equal(h.status(), "unpaired");
});

// ── « Débrancher », here and from the settings (« Oublier toutes les clés ») ─

test("unplug() forgets the code everywhere, closes the terminal and tries nothing more, without a word", async () => {
  const h = paired();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  h.terminal.unplug();
  await h.settle();
  assert.equal(h.status(), "unpaired");
  assert.equal(h.last().readyState, 3);
  assert.equal(h.tab.size, 0);
  assert.deepEqual(h.toasts, []);
  await h.clock.advance(60000);
  assert.equal(h.sockets().length, 1);
  h.terminal.open();
  await h.settle();
  assert.equal(h.status(), "unpaired");
});

test("unplug() also empties the vault of the web version, and writes nothing in one that is already empty", async () => {
  const secrets = { "terminal-pairing": `8194-${TOKEN}` };
  const written = [];
  const vault = { get: async (name) => secrets[name] || "", set: async (name, value) => { written.push(value); if (value) secrets[name] = value; else delete secrets[name]; } };
  const h = boot({ backend: "browser", vault, routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await h.settle();
  h.terminal.unplug();
  await h.settle();
  h.terminal.unplug();
  await h.settle();
  assert.deepEqual(secrets, {});
  assert.deepEqual(written, [""]);
  assert.equal(h.status(), "unpaired");
});

test("the other tabs of the browser are unplugged too, a closed drawer stays closed", async () => {
  const h = paired();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  const other = paired({ stored: { "kenobi.terminal.v1": '{"open":false}' } });
  await other.settle();
  h.terminal.unplug();
  const [key] = [...h.local.keys()].filter((name) => /unplugged/.test(name));
  assert.ok(key, "a word is left for the other tabs");
  assert.ok(![...h.local.values()].some((value) => value.includes(TOKEN)));
  other.tellStorage(key);
  await other.settle();
  assert.equal(other.tab.size, 0);
  assert.equal(other.status(), "off");
});

test("unplug() forgets the code even while the server does not answer", async () => {
  const h = paired({ routes: { terminal: "hold", health: { 8194: health() } } });
  await h.settle();
  await h.answer(null);
  assert.equal(h.status(), "offline");
  h.terminal.unplug();
  await h.settle();
  assert.equal(h.tab.size, 0);
  assert.equal(h.status(), "offline", "the page does not know yet which computer it is on");
  await h.clock.advance(1600);
  await h.answer({ available: false, reason: "remote" });
  assert.equal(h.status(), "unpaired");
  assert.equal(h.sockets().length, 0);
});

test("unplug() on the computer that runs the server, its bridge stopped: the page still waits for that bridge", async () => {
  const routes = { terminal: { available: false, reason: "bridge" }, health: { 8194: health() } };
  const h = local({ routes });
  await h.settle();
  assert.equal(h.status(), "bridge");
  h.terminal.unplug();
  await h.settle();
  assert.equal(h.status(), "bridge");
  routes.terminal = { available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN };
  await h.clock.advance(1600);
  assert.equal(h.sockets().length, 1);
});

test("on the computer that runs the server there is no code to forget: the terminal stays", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  h.terminal.unplug();
  await h.settle();
  assert.equal(h.status(), "ready");
});

// ── Answers that come too late ─────────────────────────────────────────────

test("the refusal of a request given up on is not shown: it would speak of something else by now", async () => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  const socket = h.last();
  await h.clock.advance(15000);
  const { id } = socket.messages("ping")[0];
  await h.clock.advance(5000);
  socket.says({ t: "error", id, message: "Fichier trop grand pour l’éditeur (512 Kio au plus).", for: "save" });
  assert.deepEqual(h.toasts, []);
  socket.says({ t: "error", message: "Le terminal ne lit plus son entrée.", for: "input" });
  assert.equal(h.toasts.length, 1, "a refusal that answers no request still shows");
});

// ── Clearing the screen ────────────────────────────────────────────────────

const typed = (socket) => socket.messages("input").map((message) => message.d);
const plugged = async (ready, screen) => {
  const h = local();
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194, extra: [] });
  h.last().says({ t: "ready", protocol: 3, shellLabel: "x", host: "poste-test", integration: true, busy: false, ...ready });
  await h.shown();
  h.last().prints(screen);
  return h;
};

test("« Effacer » asks the shell to clear its screen: Ctrl+L, and « cls » at the prompt of cmd", async () => {
  const bash = await plugged({ shell: "bash" }, "ancien\n$ ");
  click(bash, "clear");
  assert.deepEqual(typed(bash.last()), ["\x0c"]);
  const cmd = await plugged({ shell: "cmd", integration: false }, "ancien\nC:\\Users\\zoé\\Kenobi\\python>dir /w");
  click(cmd, "clear");
  // The keys that empty the line being typed, as the bridge sends them before a Run, then the command.
  assert.deepEqual(typed(cmd.last()), ["\x1b[1;5F\x1b[1;5Hcls\r"]);
  assert.doesNotMatch(cmd.term().screen, /ancien/);
});

test("« Effacer » types nothing into a program that runs, in cmd either, which does not tell", async () => {
  const program = await plugged({ shell: "cmd", integration: false }, "C:\\Kenobi>python exercice.py\nTon nom : ");
  click(program, "clear");
  assert.deepEqual(typed(program.last()), []);
  assert.doesNotMatch(program.term().screen, /exercice/, "the display is cleared all the same");
  const busy = await plugged({ shell: "bash", busy: true }, "ancien\n");
  click(busy, "clear");
  assert.deepEqual(typed(busy.last()), []);
});

// ── Looking for a bridge ───────────────────────────────────────────────────

const probes = (h) => h.fetches.filter((url) => url.includes("/health")).length;
const unpaired = async () => {
  const h = boot({ routes: { terminal: { available: false, reason: "remote" }, health: {} } });
  await h.settle();
  await h.clock.advance(400);
  return h;
};

test("a page not paired yet looks for a bridge less and less often", async () => {
  const h = await unpaired();
  const first = probes(h);
  assert.ok(first >= 6);
  await h.clock.advance(60000);
  assert.ok(probes(h) - first <= 5 * 7, `${probes(h) - first} requests in a minute`);
  await h.clock.advance(300000);
  const before = probes(h);
  await h.clock.advance(31000);
  assert.ok(probes(h) > before, "it never gives up while the page is looked at");
});

test("a hidden page looks for no bridge and tries no reconnection; back in front, it does both at once", async () => {
  const h = await unpaired();
  h.see(false);
  await h.clock.advance(5000);
  const before = probes(h);
  await h.clock.advance(120000);
  assert.equal(probes(h), before);
  h.see(true);
  await h.settle();
  assert.ok(probes(h) > before);
  const lost = paired({ routes: { terminal: { available: false, reason: "remote" }, health: {} } });
  await lost.settle();
  assert.equal(lost.status(), "absent");
  lost.see(false);
  await lost.clock.advance(10000);
  const quiet = lost.fetches.length;
  await lost.clock.advance(120000);
  assert.equal(lost.fetches.length, quiet);
  lost.see(true);
  await lost.settle();
  assert.ok(lost.fetches.length > quiet);
});

test("a service stopped on the server's computer is tried again when the page comes back in front", async () => {
  let body = { available: false, reason: "bridge" };
  const h = boot({ routes: { terminal: () => body, health: { 8194: health() } } });
  await h.settle();
  assert.equal(h.status(), "bridge");
  h.see(false);
  await h.clock.advance(60000);
  body = { available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN };
  h.see(true);
  await h.settle();
  assert.equal(h.sockets().length, 1);
});

// ── The focus, when the panel is drawn again ───────────────────────────────

test("every control of the plug panel can get its focus back", async () => {
  for (const routes of [{ health: {} }, { health: { 8194: health(2) } }]) {
    const h = boot({ routes: { terminal: { available: false, reason: "remote" }, ...routes }, session: routes.health[8194] ? { [SESSION_KEY]: `8194-${TOKEN}` } : {} });
    await h.settle();
    const controls = h.overlay().match(/<(?:a|button|input)\b[^>]*>/g);
    assert.ok(controls.length >= 6);
    for (const control of controls) assert.match(control, /\s(?:name|data-plug|data-plug-os)="/);
  }
});

// The focus on a control of the overlay, lost like in a browser when the overlay is drawn again.
function focusOn(h, plug) {
  const overlay = h.el("term-overlay");
  const control = { dataset: { plug } };
  const { body } = h.document;
  let html = overlay.innerHTML;
  Object.defineProperty(overlay, "innerHTML", { configurable: true, get: () => html, set: (value) => {
    html = value;
    if (h.document.activeElement === control) h.document.activeElement = body;
  } });
  overlay.contains = (node) => node === control;
  h.document.activeElement = control;
  return overlay;
}

test("« Brancher » pressed from the keyboard does not lose the focus: the field while the code is checked, then the editor", async () => {
  const h = boot({ routes: { terminal: { available: false, reason: "remote" }, health: { 8194: health() } } });
  await h.settle();
  const overlay = focusOn(h, "submit");
  const focused = [];
  overlay.querySelector("input[name=code]").focus = () => focused.push("code");
  Object.assign(overlay.querySelector('[data-plug-os="submit"], [data-plug="submit"]'), { disabled: true, focus: () => focused.push("submit") });
  overlay.dispatchEvent({ type: "submit", target: { matches: () => true, elements: { code: { value: `8194-${TOKEN}` } } }, preventDefault() {} });
  assert.deepEqual(focused, ["code"], "its button is off");
  await h.settle();
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  assert.equal(h.status(), "ready");
  assert.equal(h.editorFocused(), 1);
});

test("« Réessayer » keeps the focus through a try that fails, and gives it to the editor when one works", async () => {
  const h = boot({ routes: { terminal: "hold", health: { 8194: health() } } });
  await h.settle();
  await h.answer({ available: false, reason: "bridge" });
  assert.equal(h.status(), "bridge");
  const overlay = focusOn(h, "retry");
  let focused = 0;
  overlay.querySelector('[data-plug-os="retry"], [data-plug="retry"]').focus = () => { focused += 1; };
  retry(h);
  await h.settle();
  await h.answer(null);
  assert.equal(h.status(), "offline");
  assert.equal(focused, 1);
  retry(h);
  await h.settle();
  await h.answer({ available: true, url: "ws://127.0.0.1:8194/terminal", token: TOKEN });
  await h.plug(h.last(), { token: TOKEN, port: 8194 });
  assert.equal(h.status(), "ready");
  assert.equal(h.editorFocused(), 1);
});
