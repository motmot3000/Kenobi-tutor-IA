// Terminal drawer: the default terminal of this computer (xterm.js + terminal_bridge.py), the lesson editor,
// Runs and command history stay in this tab until the learner explicitly shares them.
// On the computer that runs server.py the server hands over the bridge token; on any other computer (and in the
// web version) the page pairs once with the
// bridge downloaded from Kenobi (code or link), then finds it again on 127.0.0.1.
// The token never travels to the bridge: page and bridge prove to each other that they know it (core.js bridgeProof).
(function () {
  "use strict";

  const C = window.KenobiCore;
  const STORAGE_KEY = "kenobi.terminal.v1";
  const DRAFTS_KEY = "kenobi.terminal.drafts.v1"; // text not saved yet (see storeDraft)
  const DRAFTS_LIMIT = 2000000; // characters, less than half of what a browser gives a site
  const LEGACY_PAIRING_KEY = "kenobi.terminal.pairing.v1"; // the code in clear text in localStorage, before 1.4.0
  const PAIRING_KEY = "kenobi.terminal.pairing.v2"; // this tab's session storage, where the vault is not available
  const PAIRING_SECRET = "terminal-pairing"; // its name in the vault of the web version
  const UNPLUGGED_KEY = "kenobi.terminal.unplugged.v1"; // when a tab unplugged this browser, for the others
  const SUBPROTOCOL = "kenobi-terminal.v1";
  const BRIDGE_PORTS = [8194, 8195, 8196, 8197, 8198, 8199];
  const DEFAULT_FILE = "exercice.py";
  const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/; // the names the bridge takes
  const FILES_LISTED = 100; // the bridge lists no more
  const DEFAULTS = { open: false, height: 360, split: 0.52, fontSize: 13, theme: "kenobi", maximized: false };
  const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18];
  const SCROLLBAR = {
    scrollbarSliderBackground: "rgba(255, 247, 240, 0.14)",
    scrollbarSliderHoverBackground: "rgba(255, 247, 240, 0.26)",
    scrollbarSliderActiveBackground: "rgba(255, 169, 89, 0.45)"
  };
  const THEMES = {
    kenobi: {
      background: "#171c2e", foreground: "#f4ede6", cursor: "#ffa959", cursorAccent: "#171c2e",
      selectionBackground: "rgba(255, 169, 89, 0.34)", selectionInactiveBackground: "rgba(255, 169, 89, 0.18)",
      black: "#2a3350", red: "#f07a72", green: "#7fd396", yellow: "#ffc46b", blue: "#76a7ff", magenta: "#c9a0f5", cyan: "#69d4d1", white: "#d9dde8",
      brightBlack: "#7f89a6", brightRed: "#ff958c", brightGreen: "#a4e6b5", brightYellow: "#ffd893", brightBlue: "#a0c2ff", brightMagenta: "#dfc1ff", brightCyan: "#93e7e4", brightWhite: "#ffffff",
      ...SCROLLBAR
    },
    konsole: {
      background: "#232627", foreground: "#fcfcfc", cursor: "#fcfcfc", cursorAccent: "#232627",
      selectionBackground: "rgba(61, 174, 233, 0.38)", selectionInactiveBackground: "rgba(61, 174, 233, 0.2)",
      black: "#232627", red: "#ed1515", green: "#11d116", yellow: "#f67400", blue: "#1d99f3", magenta: "#9b59b6", cyan: "#1abc9c", white: "#fcfcfc",
      brightBlack: "#7f8c8d", brightRed: "#c0392b", brightGreen: "#1cdc9a", brightYellow: "#fdbc4b", brightBlue: "#3daee9", brightMagenta: "#8e44ad", brightCyan: "#16a085", brightWhite: "#ffffff",
      ...SCROLLBAR
    }
  };
  const STATUS_TEXT = {
    off: "Ctrl+J",
    idle: "Prêt",
    connecting: "Connexion…",
    unpaired: "Non branché",
    absent: "Pont pas lancé",
    foreign: "Pont à remplacer",
    rekey: "Code à renouveler",
    blocked: "Bloqué par le navigateur",
    bridge: "Pont du terminal arrêté",
    offline: "Pont injoignable",
    outdated: "Pont à mettre à jour",
    stale: "Pont à mettre à jour",
    failed: "Pont en erreur",
    exited: "Terminal fermé",
    replaced: "Ouvert dans un autre onglet"
  };
  // unpaired: no code yet · absent: nothing listens · foreign: something on the port ignores this page (a copy
  // of the bridge from before 1.3.0 set for another address, or another program) · rekey: the bridge refused the
  // code · blocked: the bridge answers but the browser stops the connection · outdated: the bridge speaks an older
  // protocol and cannot prove itself (stale: the same for the bridge service of the computer that runs server.py) ·
  // failed: the bridge could not start the shell.
  const NEEDS_PLUG = new Set(["unpaired", "absent", "foreign", "rekey", "blocked", "outdated"]);
  // A refused code is not retried by itself: the bridge would print a refusal in its window each time.
  const RETRY_ON_RETURN = new Set(["absent", "foreign", "blocked", "bridge", "offline", "outdated", "stale", "failed"]);
  const PROBE_TIMEOUT = 2500;
  // Looking for a bridge while none is paired: soon at first, then less and less often.
  const DETECT_FIRST = 300;
  const DETECT_AGAIN = 3000;
  const DETECT_LONGEST = 30000;
  // After a Run, how long a second one is ignored when the shell has not said yet that the command started.
  const LAUNCH_WINDOW = 1500;
  const UNTRACKED_DELAY = 3000;
  // The files of xterm.js, and what each script defines.
  const XTERM = { "xterm.css": "", "xterm.js": "Terminal", "addon-fit.js": "FitAddon" };
  const EARLY_LIMIT = 1024 * 1024;
  // A bridge that opens no socket, or that stops answering without closing it, is given up on.
  const API_TIMEOUT = 5000;
  const CONNECT_TIMEOUT = 6000;
  const PING_EVERY = 15000;
  const PING_TIMEOUT = 5000;
  const PING_MISSES = 2;
  const OS_NAMES = { windows: "Windows", macos: "macOS", linux: "Linux" };
  // Chrome and Edge refuse a page of the network (http) access to this computer (Local Network Access);
  // Firefox lets it through: checked with Firefox 153 ESR on 2026-11-10.
  const BLOCKS_LOCAL_ACCESS = /Chrome\//.test(navigator.userAgent) && !/Firefox\//.test(navigator.userAgent) && !window.isSecureContext;

  // Under this width styles.css hides the drawer (a phone): no terminal opens, no bridge is looked for.
  const noTerminalScreen = window.matchMedia?.("(max-width: 760px)");

  const $ = (id) => document.getElementById(id);
  const e = (value) => C.escapeHtml(value);
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const settings = readSettings();
  const pending = new Map();

  let hooks = { onShow: () => {}, toast: () => {} };
  let drawer;
  let editor = null;
  let term = null;
  let fitAddon = null;
  let termLoading = false;
  const xtermParts = new Map();
  // What the shell prints before xterm.js is there, its end only.
  let early = [];
  let earlySize = 0;
  // The focus was asked for in a terminal still loading.
  let focusWaits = false;
  let socket = null;
  let serverInfo = null;
  let config = null;
  let configReading = null;
  let status = "idle";
  let info = {};
  let busy = false;
  let lesson = { id: "", title: "", course: "", language: "python", file: DEFAULT_FILE };
  const shellOnly = () => !C.courseTools({ tools: lesson }).runs;
  let shellCommandStarted = false;
  let shellCommands = [];
  let sharedCommand = null;

  function resetShellActivity() {
    shellCommandStarted = false;
    shellCommands = [];
    sharedCommand = null;
  }

  function shellActivity({ pending = false } = {}) {
    if (!shellOnly() || !settings.open || status !== "ready") return null;
    const shared = pending ? shellCommands.indexOf(sharedCommand) + 1 : 0;
    const commands = shellCommands.slice(shared).filter((entry) => Date.now() - entry.at < 30 * 60 * 1000);
    return commands.length ? { commands, cwd: info.cwd || "" } : null;
  }
  let available = true;
  let currentFolder = "";
  let file = DEFAULT_FILE;
  let loadedKey = "";
  let savedText = "";
  // Date of the file version this page holds (0: no file yet): sent back with save, so that the bridge refuses
  // to replace a version it no longer has. conflict: the file on disk changed under the text being edited.
  let fileMtime = null;
  let conflict = null;
  let saveTimer = 0;
  let reconnectTimer = 0;
  let reconnectDelay = 1500;
  let requestCounter = 0;
  let fitFrame = 0;
  let lastRun = null;
  // Only the Run requested for this document and session can be submitted.
  let requestedRunId = null;
  let untrackedCode = null;
  let untrackedTimer = 0;
  function resetRun() {
    clearTimeout(untrackedTimer);
    requestedRunId = null;
    untrackedCode = null;
    lastRun = null;
    hideLast();
  }
  let barRunning = false;
  // Code of Kenobi waiting for the terminal: { key, text }, only for the file it was asked for.
  let queuedCode = null;
  // Text not saved yet that the browser refuses to keep (storage full or forbidden), by file key: it lives as long as
  // the page, which then asks before it closes.
  const unkept = new Map();
  // The file whose draft this page wrote or took up. One left by another tab is not this page's to forget.
  let draftKey = "";
  const saves = new Set();
  let offlineNoted = false;
  let launching = false;
  let launchTimer = 0;
  let markerCount = 0;
  let plugOs = C.clientOs(navigator);
  let plugError = "";
  let plugDetail = {};
  let plugBusy = false;
  let pasted = false;
  let typedCode = "";
  let overlayView = null;
  // The control of the overlay that had the focus when it was drawn again, until the focus finds a place.
  let overlayFocus = "";
  let detected = null;
  let detecting = false;
  let detectTimer = 0;
  let detectDelay = DETECT_FIRST;
  let probeCount = 0;
  let connectSeq = 0;
  let knownPairing = null;
  let heartbeat = 0;
  let missedPings = 0;
  let announceRestart = false;
  let exitCode = null;
  let lastToast = { text: "", at: 0 };

  function readJson(key) {
    try {
      return JSON.parse(localStorage.getItem(key)) || {};
    } catch {
      return {};
    }
  }

  function readSettings() {
    const saved = readJson(STORAGE_KEY);
    return Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, typeof saved[key] === typeof value ? saved[key] : value]));
  }

  function storeSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      /* Private mode: settings simply do not persist. */
    }
  }

  // ── Pairing with this computer's bridge ───────────────────────────────────

  // The pairing code opens a shell on this computer. It stays in the page's memory; it survives a reload only in the
  // encrypted vault (web version: « Oublier toutes les clés » empties it) or, where there is no vault, in this tab's
  // session storage. Never in localStorage, in an address or on a command line.
  const vault = () => (window.KENOBI_BACKEND === "browser" && window.KenobiVault) || null;

  function sessionGet() {
    try {
      return sessionStorage.getItem(PAIRING_KEY) || "";
    } catch {
      return "";
    }
  }

  function sessionSet(text) {
    try {
      if (text) sessionStorage.setItem(PAIRING_KEY, text);
      else sessionStorage.removeItem(PAIRING_KEY);
    } catch {
      /* Without storage the pairing lasts until the page is closed. */
    }
  }

  // An earlier version kept the code in clear text in localStorage: take it over, then wipe it.
  function takeLegacyPairing() {
    let value = null;
    try {
      value = readJson(LEGACY_PAIRING_KEY);
      localStorage.removeItem(LEGACY_PAIRING_KEY);
    } catch {
      /* Nothing stored. */
    }
    return value?.token ? C.parsePairing(`${value.port}-${value.token}`) : null;
  }

  // Read again each time: another tab may have saved a newer code, or forgotten it.
  async function loadPairing() {
    const legacy = takeLegacyPairing();
    if (legacy) savePairing(legacy);
    if (knownPairing?.opening) return knownPairing;
    // The session storage only holds a code that the vault refused (locked): the newer of the two.
    const refused = C.parsePairing(sessionGet());
    if (refused || !vault()) return (knownPairing = refused || knownPairing);
    const before = knownPairing;
    try {
      const text = await vault().get(PAIRING_SECRET);
      if (knownPairing === before) knownPairing = C.parsePairing(text);
    } catch {
      /* Vault locked, or no Web Crypto on this page: the code this page knows still holds. */
    }
    return knownPairing;
  }

  async function savePairing(pairing) {
    knownPairing = pairing;
    const text = `${pairing.port}-${pairing.token}`;
    sessionSet("");
    try {
      if (!vault()) throw new Error("no vault");
      await vault().set(PAIRING_SECRET, text);
    } catch {
      if (knownPairing === pairing) sessionSet(text);
    }
  }

  function forgetPairing() {
    knownPairing = null;
    sessionSet("");
    const keeper = vault();
    keeper?.get(PAIRING_SECRET).then((text) => text && keeper.set(PAIRING_SECRET, "")).catch(() => {});
  }

  // The bridge opens Kenobi with #terminal=<port>-<opening code>: good for one connection only, so it stays in
  // memory (the bridge then hands over the real code), and the address bar is cleaned.
  function takePairingFromUrl() {
    const pairing = C.parsePairing(location.hash);
    if (!pairing) return false;
    knownPairing = { ...pairing, opening: true };
    history.replaceState(null, "", location.pathname + location.search);
    settings.open = true;
    return true;
  }

  const wsUrl = (port) => `ws://127.0.0.1:${port}/terminal`;

  // One reading at a time, shared by all who ask: the slower of two would replace, with its failure maybe, the
  // configuration of a terminal already plugged in.
  function loadConfig() {
    if (!configReading) configReading = readConfig().finally(() => { configReading = null; });
    return configReading;
  }

  async function readConfig() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT);
    try {
      const response = await fetch("api/terminal", { cache: "no-store", signal: controller.signal });
      serverInfo = await response.json();
    } catch {
      serverInfo = { available: false, reason: "offline" };
    } finally {
      clearTimeout(timer);
    }
    if (serverInfo.available) config = { ...serverInfo, mode: "local" };
    else if (serverInfo.reason === "remote") {
      const pairing = await loadPairing();
      config = pairing ? { available: true, mode: "paired", ...pairing, url: wsUrl(pairing.port) } : { available: false, mode: "paired", reason: "unpaired" };
    } else config = { available: false, mode: "local", reason: serverInfo.reason || "offline" };
    // A plug panel stays until connect() knows better: rebuilding it would wipe the code being pasted.
    if (settings.open && !config.available) setStatus(unavailableStatus());
    else if (settings.open && status === "bridge") setStatus("idle");
    updateMenu();
    return config;
  }

  function unavailableStatus() {
    return config?.reason === "unpaired" ? "unpaired" : config?.reason === "bridge" ? "bridge" : "offline";
  }

  // One look at a port of this computer. Our bridge answers /health to this page (CORS); another program, or a
  // bridge from before 1.3.0 set for another address of Kenobi, does not. A loopback answer takes milliseconds:
  // a request still pending after PROBE_TIMEOUT is held by the browser, which waits for a permission.
  async function probe(port, mode = "cors") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { cache: "no-store", mode, signal: controller.signal });
      if (mode === "no-cors") return { listens: true };
      const data = await response.json().catch(() => null);
      return data?.ok ? { health: data } : { listens: true };
    } catch (error) {
      return { held: error?.name === "AbortError" };
    } finally {
      clearTimeout(timer);
    }
  }

  // What answers on this computer: bridges that let this page in (the paired port first), whether something holds
  // the paired port without letting the page in (an old copy of the bridge, another program), and whether the
  // browser holds the requests. The other ports are looked at now and then only: each failed look is logged by the
  // browser.
  async function findBridge(preferred, { scan = probeCount++ % 3 === 0 } = {}) {
    const ports = scan ? [preferred, ...BRIDGE_PORTS.filter((item) => item !== preferred)] : [preferred];
    const results = await Promise.all(ports.map((port) => probe(port)));
    const bridges = ports.map((port, index) => ({ port, health: results[index].health })).filter((item) => item.health);
    let held = Boolean(results[0].held);
    let foreign = [];
    if (!results[0].health && !held) {
      const look = results[0].listens ? { listens: true } : await probe(preferred, "no-cors");
      if (look.listens) foreign = [preferred];
      held = Boolean(look.held);
    }
    return { bridges, foreign, held: held && !bridges.length };
  }

  async function connect() {
    clearTimeout(reconnectTimer);
    if (!settings.open || (socket && socket.readyState <= WebSocket.OPEN)) return;
    // A newer attempt (code pasted, retry, drawer closed) makes this one give up at its next step.
    const attempt = ++connectSeq;
    if (!config) await loadConfig();
    if (attempt !== connectSeq || !settings.open) return;
    if (!config?.available) {
      if (config?.reason !== "unpaired") scheduleReconnect();
      return;
    }
    if (!NEEDS_PLUG.has(status)) setStatus("connecting");
    if (config.mode !== "paired") return connectLocal(attempt);
    const found = await findBridge(config.port);
    if (attempt !== connectSeq || !settings.open || socket) return;
    // Without a bridge of ours: what holds the paired port, if anything, says what to do.
    const missing = found.foreign.includes(config.port) ? "foreign" : "absent";
    // A bridge older than this page cannot prove it knows the code: the page sends it nothing and says so.
    const usable = found.bridges.filter((item) => !C.bridgeTooOld(item.health));
    if (!usable.length) {
      const old = found.bridges[0];
      if (old) return retryLater("outdated", { port: old.port, version: old.health.version });
      if (found.held) return retryLater("blocked", { held: true });
      // Chrome and Edge stop these requests before they leave the page: the bridge may well be running.
      if (missing === "absent" && BLOCKS_LOCAL_ACCESS) return retryLater("blocked", { chrome: true });
      return retryLater(missing, { port: config.port });
    }
    openSocket(usable.map((item) => ({ ...item, url: wsUrl(item.port) })), { missing, pairedRefused: false });
  }

  // The bridge service of the computer that runs server.py: its port comes with the token. Its health answer tells
  // whether it is too old to prove itself; without an answer, the socket itself will tell.
  async function connectLocal(attempt) {
    const address = new URL(config.url);
    const port = Number(address.port) || (address.protocol === "wss:" ? 443 : 80);
    const { health } = await probe(port);
    if (attempt !== connectSeq || !settings.open || socket) return;
    if (health && C.bridgeTooOld(health)) return retryLater("stale", { version: health.version });
    openSocket([{ url: config.url, port, health: health || null }]);
  }

  // Plug into the first candidate; if it refuses the code, the next bridge that answered (two bridges on this
  // computer) before saying the code is wrong. The port that lets the page in is remembered with the code.
  // Nothing is sent to a bridge before it has proved that it knows the code, and nothing it says is believed.
  function openSocket(candidates, chain = { missing: "absent", pairedRefused: false }) {
    const paired = config.mode === "paired";
    const [target, ...others] = candidates;
    let opened;
    try {
      opened = new WebSocket(target.url, [SUBPROTOCOL]);
    } catch {
      return retryLater(paired ? "blocked" : "offline");
    }
    socket = opened;
    let ready = false;
    let proven = false;
    let denied = null;
    let mismatch = false;
    let fatal = "";
    let pageNonce = "";
    opened.binaryType = "arraybuffer";
    // A bridge that answered /health yet never opens the socket, or never says ready, would leave « Connexion… » for good.
    const timer = setTimeout(() => {
      if (socket !== opened) return;
      socket = null;
      shellCommandStarted = false;
      opened.close();
      if (others.length) return openSocket(others, chain);
      retryLater("offline", { port: target.port });
    }, CONNECT_TIMEOUT);
    opened.addEventListener("open", () => {
      if (socket !== opened) return;
      pageNonce = C.randomHex(16);
      opened.send(JSON.stringify({ t: "hello", nonce: pageNonce }));
    });
    opened.addEventListener("message", (event) => {
      if (socket !== opened) return;
      if (typeof event.data !== "string") {
        if (ready) print(new Uint8Array(event.data));
        return;
      }
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return; /* Ignore a malformed event rather than break the terminal. */
      }
      if (data?.t === "denied") {
        denied = data;
        return;
      }
      if (data?.t === "challenge") {
        if (proven || !pageNonce) return;
        const expected = C.bridgeProof("bridge", config.token, target.port, pageNonce, data.nonce);
        if (!Array.isArray(data.proofs) || !data.proofs.some((proof) => C.sameText(proof, expected))) {
          // Not the bridge that made this code (someone else on the port, or a new code): it gets nothing.
          mismatch = true;
          opened.close();
          return;
        }
        proven = true;
        opened.send(JSON.stringify({ t: "auth", proof: C.bridgeProof("page", config.token, target.port, pageNonce, data.nonce) }));
        return;
      }
      if (!proven) return;
      if (data?.t === "paired") {
        // Let in with the opening code of the link: from now on, the bridge's own code.
        if (paired && /^[0-9a-f]{48}$/.test(String(data.token))) {
          config.token = data.token;
          savePairing({ port: target.port, token: data.token });
        }
        return;
      }
      if (data?.t === "fatal") fatal = String(data.message || "");
      if (data?.t === "ready") {
        ready = true;
        clearTimeout(timer);
        opened.isReady = true;
        reconnectDelay = 1500;
        probeCount = 0;
        plugDetail = {};
        plugError = "";
        typedCode = "";
        pasted = false;
        // The port of a bridge that has proved itself is the one to look for next time, and its code the right one: the
        // vault takes it now if it could not before.
        if (paired && (target.port !== config.port || (vault() && sessionGet()))) {
          Object.assign(config, { port: target.port, url: target.url });
          savePairing({ port: target.port, token: config.token });
        }
        sendResize();
        startHeartbeat();
      }
      handleEvent(data);
    });
    opened.addEventListener("close", (event) => {
      clearTimeout(timer);
      // An older socket closing after a new one was opened (new code, retry, unplug) changes nothing.
      if (socket !== opened) return;
      socket = null;
      stopHeartbeat();
      rejectPending("Le terminal s’est déconnecté.");
      if (event.code === 4000) return setStatus("replaced");
      // The bridge could not start the shell: its own words, not « le navigateur bloque ».
      if (fatal) return retryLater("failed", { message: fatal });
      // A bridge from before protocol 3 answers a page that sends no code with a refusal that carries no protocol.
      if (denied && C.bridgeTooOld(denied)) {
        return retryLater(paired ? "outdated" : "stale", { port: target.port, version: denied.version });
      }
      // A refusal on another port than the paired one comes from someone else's bridge: ours is not there (yet).
      if (denied || mismatch || event.code === 4401) {
        // On the computer that runs the server, the token comes from it: ask again, it may have been renewed.
        if (!paired) return retryLater("offline");
        if (target.port === config.port) chain.pairedRefused = true;
        if (others.length) return openSocket(others, chain);
        if (!chain.pairedRefused) return retryLater(chain.missing, { port: config.port });
        if (knownPairing?.opening) {
          // The code of a link serves once, for two minutes: this browser may know the bridge's own.
          knownPairing = config = null;
          plugBusy = pasted = false;
          return connect();
        }
        return settle("rekey", { port: config.port });
      }
      if (!ready && paired) {
        // The bridge answered /health, yet the socket fell before a word from it: the browser stopped the connection.
        if (others.length) return openSocket(others, chain);
        if (target.port !== config.port) return retryLater(chain.missing, { port: config.port });
        return retryLater("blocked", {});
      }
      retryLater(paired ? "absent" : "offline", { port: config?.port });
    });
  }

  // A plug status that waits for the learner (a new code): no retry, the bridge would print a refusal in its window at
  // each attempt.
  function settle(next, detail = {}) {
    plugDetail = detail;
    explainPaste(next);
    setStatus(next);
  }

  function retryLater(next, detail = {}) {
    plugDetail = detail;
    explainPaste(next);
    setStatus(next);
    scheduleReconnect();
  }

  // Right after « Brancher », say what happened to the code, even when the panel stays the same.
  function explainPaste(next) {
    plugBusy = false;
    if (!pasted) return;
    pasted = false;
    if (next === "rekey") plugError = "Le pont a refusé ce code : copie celui qu’affiche sa fenêtre, sous « Code à coller dans Kenobi ».";
    else if (next === "absent") plugError = `Rien ne répond sur le port ${plugDetail.port || ""} : la fenêtre du pont est-elle encore ouverte ?`;
    else plugError = "";
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    const paired = config?.mode === "paired";
    reconnectTimer = setTimeout(() => {
      // Nobody is looking: the page tries again as soon as it is back in front.
      if (!settings.open || socket || document.visibilityState === "hidden") return;
      config = null; // reread: another tab may hold a newer code, the server a renewed token
      connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, paired ? 4000 : 15000);
  }

  function rejectPending(message) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
      pending.delete(id);
    }
  }

  // Forget the current socket before closing it, so that its closing does not touch the status.
  function dropSocket() {
    shellCommandStarted = false;
    const closing = socket;
    socket = null;
    stopHeartbeat();
    closing?.close();
    rejectPending("Le terminal est débranché.");
  }

  // A frozen bridge keeps its socket open and says nothing. A ping every few seconds, and two missing answers in a
  // row, tell the page the bridge is lost: « Pont injoignable », with « Réessayer » and the usual reconnection.
  function startHeartbeat() {
    stopHeartbeat();
    missedPings = 0;
    heartbeat = setInterval(ping, PING_EVERY);
  }

  function stopHeartbeat() {
    clearInterval(heartbeat);
    heartbeat = 0;
  }

  async function ping() {
    const current = socket;
    if (!connected()) return;
    try {
      await request({ t: "ping" }, PING_TIMEOUT);
      missedPings = 0;
    } catch {
      if (socket !== current) return; /* The socket closed meanwhile: its closing handles it. */
      missedPings += 1;
      if (missedPings < PING_MISSES) return;
      dropSocket();
      busy = false;
      retryLater("offline", { port: config?.port });
    }
  }

  function reconnectNow() {
    clearTimeout(reconnectTimer);
    reconnectDelay = 1500;
    probeCount = 0;
    config = null;
    dropSocket();
    connect();
  }

  // `link`: the opening code of a bridge's link (one connection, kept in memory), not a code the learner pasted.
  function pairWith(text, { link = false } = {}) {
    const pairing = C.parsePairing(text);
    if (!pairing) {
      plugError = "Code illisible : copie toute la ligne que le pont affiche, par exemple 8194-3f9a…";
      overlayView = null;
      updateOverlay();
      return;
    }
    plugError = "";
    plugBusy = true;
    pasted = true;
    if (link) knownPairing = { ...pairing, opening: true };
    else savePairing(pairing);
    config = { available: true, mode: "paired", ...pairing, url: wsUrl(pairing.port) };
    clearTimeout(reconnectTimer);
    reconnectDelay = 1500;
    probeCount = 0;
    dropSocket();
    updateOverlay();
    connect();
  }

  // Forgets the pairing code in this browser, so in its other tabs too, and closes the terminal at once: the settings
  // call it when the learner forgets every key. A text not saved yet stays.
  function unplug() {
    leaveBridge();
    try {
      localStorage.setItem(UNPLUGGED_KEY, new Date().toISOString());
    } catch {
      /* No storage: the other tabs have nothing in common with this one. */
    }
  }

  function leaveBridge() {
    if (config?.available && config.mode === "local") return; // the code comes from the server, there is none to forget
    keepDraft();
    forgetPairing();
    config = { available: false, mode: "paired", reason: "unpaired" };
    connectSeq += 1;
    clearTimeout(reconnectTimer);
    dropSocket();
    busy = false;
    typedCode = "";
    plugError = "";
    setStatus(settings.open ? "unpaired" : "off");
    updateMenu();
  }

  // Not paired yet: look now and then for a bridge already running here, to say « colle son code » (or that an
  // old copy holds the port) instead of « télécharge ».
  function updateDetection() {
    clearTimeout(detectTimer);
    if (status !== "unpaired" || !settings.open || !available) {
      detected = null;
      detectDelay = DETECT_FIRST;
      return;
    }
    detectTimer = setTimeout(detectNow, detectDelay);
  }

  async function detectNow() {
    clearTimeout(detectTimer);
    if (status !== "unpaired" || !settings.open) return updateDetection();
    if (detecting || document.visibilityState === "hidden") return;
    detecting = true;
    // An old copy takes the first port, 8194: another program may well hold the next ones, it is not reported.
    const found = await findBridge(BRIDGE_PORTS[0], { scan: true });
    detecting = false;
    if (status !== "unpaired") return;
    const next = {
      port: found.bridges.find((item) => !C.bridgeTooOld(item.health))?.port || 0,
      old: found.bridges.find((item) => C.bridgeTooOld(item.health))?.port || 0,
      foreign: found.foreign[0] || 0,
      held: found.held
    };
    if (JSON.stringify(next) !== JSON.stringify(detected)) {
      detected = next;
      detectDelay = DETECT_AGAIN;
      updateOverlay();
    } else detectDelay = Math.min(detectDelay * 2, DETECT_LONGEST);
    updateDetection();
  }

  // Open and proved: before that, the bridge is not told anything but the proof.
  function connected() {
    return Boolean(socket && socket.readyState === WebSocket.OPEN && socket.isReady);
  }

  function send(message) {
    if (connected()) socket.send(JSON.stringify(message));
  }

  function request(message, timeout = 10000) {
    return new Promise((resolve, reject) => {
      if (!connected()) {
        reject(new Error("Le terminal n’est pas branché."));
        return;
      }
      const id = `r${++requestCounter}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Le pont du terminal ne répond pas."));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ ...message, id }));
    });
  }

  function handleEvent(event) {
    if (event.id) {
      // An answer to a request given up on would speak of something else by now.
      const entry = pending.get(event.id);
      if (!entry) return;
      pending.delete(event.id);
      clearTimeout(entry.timer);
      if (event.t === "error") entry.reject(new Error(event.message || "Demande refusée par le terminal."));
      else entry.resolve(event);
      return;
    }
    if (event.t === "error") {
      // A refusal with no request to answer (input, resize, interrupt, restart): shown, not lost.
      announceRestart = false;
      toastOnce(event.message || "Le pont du terminal a refusé la demande.");
    } else if (event.t === "ready") {
      // The bridge replays the end of the screen right after: start from a clean screen, not a double one.
      resetScreen();
      info = event;
      busy = Boolean(event.busy);
      offlineNoted = false;
      exitCode = null;
      setStatus("ready");
      if (announceRestart) {
        announceRestart = false;
        hooks.toast("Terminal relancé.");
      }
      updateTitle();
      updateMenu();
      if (!shellOnly()) resumeDocument();
      flushDrafts();
    } else if (event.t === "state") {
      busy = Boolean(event.busy);
      if (event.integration) {
        info.integration = true;
        markerCount += 1;
      }
      updateRunButton();
    } else if (event.t === "cwd") {
      info.cwd = event.cwd;
      updateTitle();
    } else if (event.t === "command-start") {
      markerCount += 1;
      endLaunch();
      busy = true;
      shellCommandStarted = shellOnly() && Boolean(lesson.session) && settings.open;
      updateRunButton();
      editor?.setDiagnostic(null);
      if (C.isCourseCommand(event.cmd, lesson.language)) showLast({ running: true, cmd: event.cmd });
    } else if (event.t === "command-done") {
      markerCount += 1;
      endLaunch();
      busy = false;
      updateRunButton();
      commandDone(event);
    } else if (event.t === "exit") {
      endLaunch();
      busy = false;
      exitCode = event.code;
      setStatus("exited");
    } else if (event.t === "restarted") {
      endLaunch();
      resetShellActivity();
      resetRun();
      resetScreen();
    }
  }

  // The same refusal repeated by a stuck terminal (each keystroke) is shown once in a while, not on every key.
  function toastOnce(text) {
    const now = Date.now();
    if (lastToast.text === text && now - lastToast.at < 4000) return;
    lastToast = { text, at: now };
    hooks.toast(text);
  }

  function restartTerminal() {
    if (!connected()) return hooks.toast("Le terminal n’est pas branché.");
    announceRestart = true;
    send({ t: "restart" });
  }

  function commandDone(event) {
    const run = {
      id: event.runId || `cmd-${Date.now()}`,
      cmd: event.cmd || "",
      exit: event.exit,
      output: event.output || "",
      truncated: Boolean(event.truncated),
      durationMs: event.durationMs,
      cwd: event.cwd || "",
      file: event.file || "",
      code: typeof event.code === "string" ? event.code : "",
      source: event.source || "shell",
      lesson: event.lesson || "",
      at: Date.now()
    };
    if (shellOnly()) {
      const captured = shellCommandStarted && settings.open && run.source === "shell" && run.cmd.trim();
      shellCommandStarted = false;
      if (!captured) return;
      lastRun = { ...run, file: "", code: "" };
      shellCommands = [...shellCommands.slice(-11), {
        cmd: run.cmd, cwd: run.cwd, output: run.output, exit: run.exit, truncated: run.truncated, at: run.at
      }];
      showLast({ run: lastRun });
      return;
    }
    if (run.source === "run" && (run.lesson !== lesson.id || run.file !== file || (event.course && event.course !== lesson.course))) {
      hideLast();
      return;
    }
    // Typed by hand: it belongs to this lesson in its own folder only, another course may have a lesson of the same name.
    if (!run.lesson && lessonFolder() && lastFolders(run.cwd) === lastFolders(lessonFolder())) run.lesson = lesson.id;
    if (run.source === "run" || C.isCourseCommand(run.cmd, lesson.language)) {
      lastRun = run;
      showDiagnostic(run);
      showLast({ run });
    }
    if (!dirty()) reloadFileIfChanged();
  }

  // The error of the last run, shown on its line in the editor until the next edit.
  function showDiagnostic(run) {
    if (!editor || run.file !== file || run.lesson !== lesson.id) return;
    const summary = C.summarizeRun(run);
    if (summary.status === "error" && summary.errorLine) {
      editor.setDiagnostic({ line: summary.errorLine, text: `${summary.errorType}${summary.errorMessage ? ` : ${summary.errorMessage}` : ""}` });
    } else editor.setDiagnostic(null);
  }

  // ── Status, bar and overlay ───────────────────────────────────────────────

  function setStatus(next) {
    if (next !== status && !NEEDS_PLUG.has(next)) plugBusy = false;
    status = next;
    drawer.dataset.status = next;
    $("terminal-status-text").textContent = next === "ready" ? `${info.shellLabel || info.shell || "Terminal"} · ${info.host || "cet ordinateur"}` : STATUS_TEXT[next] || next;
    $("terminal-plug").hidden = !NEEDS_PLUG.has(next) || !settings.open;
    updateOverlay();
    updateRunButton();
    updateDirty();
    updateDetection();
  }

  function simpleOverlay(title, text, action, label) {
    return `
      <div class="term-overlay-card">
        ${icon("terminal")}
        <strong>${e(title)}</strong>
        <p>${e(text)}</p>
        ${label ? `<button class="button primary" type="button" data-plug="${action}">${e(label)}</button>` : ""}
      </div>`;
  }

  function plugCopy() {
    const port = plugDetail.port || BRIDGE_PORTS[0];
    // Where the code is kept (see loadPairing) decides how often it is asked for.
    const kept = vault() ? "Le pont se télécharge une seule fois, et ce navigateur garde son code avec tes clés."
      : "Le pont se télécharge une seule fois ; son code est redemandé dans chaque nouvel onglet.";
    return {
      unpaired: ["Brancher le terminal de cet ordinateur", `Kenobi utilisera ton terminal habituel : PowerShell sous Windows, zsh ou bash sous macOS et Linux. ${kept}`],
      absent: ["Le pont de cet ordinateur n’est pas lancé", "Relance-le : le terminal se rebranche tout seul dans les secondes qui suivent."],
      foreign: ["Le pont lancé ne répond pas à cette page", `Sur le port ${port} tourne une ancienne copie du pont, réglée pour une autre adresse de Kenobi, ou un autre programme. Ferme la fenêtre de ce pont, puis lance celui que tu télécharges ici : il se branche tout seul.`],
      rekey: ["Le pont a changé de code", "Le code enregistré n’est plus valable. Colle celui qu’affiche la fenêtre du pont local."],
      outdated: ["Le pont est trop ancien", `Télécharge la nouvelle version du pont${plugDetail.version ? ` (ton pont est en version ${plugDetail.version})` : ""}, ferme la fenêtre de l’ancien, puis lance le nouveau : il se branche tout seul.`],
      blocked: ["Le navigateur bloque la connexion au pont", plugDetail.chrome
        ? "Chrome et Edge interdisent à une page du réseau de joindre cet ordinateur. Ouvre Kenobi dans Firefox, à la même adresse, puis colle le code du pont : le pont, lui, peut rester lancé."
        : plugDetail.held
          ? "Le navigateur attend ton accord pour que cette page joigne le pont de cet ordinateur : accepte sa demande (fenêtre ou icône à gauche de l’adresse), puis Réessayer."
          : "Le pont répond, mais le navigateur coupe la connexion. Autorise cette page à joindre les appareils locaux (icône à gauche de l’adresse) ou désactive l’extension qui bloque, puis Réessayer."]
    }[status];
  }

  // What the detection found while no code is set yet: a bridge to paste the code of, or an old copy in the way.
  function detectionNote() {
    if (status !== "unpaired" || !detected) return "";
    const notes = [];
    if (detected.port) notes.push(`<p class="plug-found">${icon("check")}Pont détecté sur le port ${e(detected.port)} : colle le code qu’affiche sa fenêtre.</p>`);
    if (detected.old) notes.push(`<p class="plug-warning">${icon("info")}Le pont du port ${e(detected.old)} est une ancienne version : télécharge la nouvelle, ferme la fenêtre de l’ancien, puis lance celle-ci.</p>`);
    if (detected.foreign) notes.push(`<p class="plug-warning">${icon("info")}Le port ${e(detected.foreign)} est pris par une ancienne copie du pont ou un autre programme. Si c’est un ancien pont, ferme sa fenêtre et lance celui que tu télécharges ici.</p>`);
    if (detected.held) notes.push(`<p class="plug-warning">${icon("info")}Le navigateur demande ton accord pour joindre cet ordinateur : accepte-le (icône à gauche de l’adresse).</p>`);
    return notes.join("");
  }

  function plugOverlay() {
    const launch = C.bridgeLaunch(plugOs);
    const download = `${serverInfo?.download || "api/terminal/pont"}?kenobi=${encodeURIComponent(location.origin)}`;
    const copy = plugCopy();
    const fresh = ["unpaired", "outdated", "foreign"].includes(status);
    const steps = [];
    if (fresh) {
      steps.push(`
        <li>
          <div class="plug-step-copy"><strong>Télécharge le pont</strong><span>Un seul fichier Python, réglé pour ce Kenobi.</span></div>
          <a class="button secondary plug-download" data-plug="download" href="${e(download)}" download="kenobi-terminal.py">${icon("download")}kenobi-terminal.py</a>
        </li>`);
    }
    if (fresh || status === "absent") {
      steps.push(`
        <li>
          <div class="plug-step-copy"><strong>${status === "absent" ? "Relance le pont" : "Lance-le"}</strong><span>${e(launch.where)} :</span></div>
          <div class="plug-command"><code>${e(launch.command)}</code><button type="button" data-plug="copy-command" aria-label="Copier la commande">${icon("copy")}<span>Copier</span></button></div>
          <p class="plug-note">${e(launch.note)}</p>
        </li>`);
    }
    if (status !== "blocked") {
      const lead = status === "rekey" ? ["Colle son code", "La fenêtre du pont l’affiche sous « Code à coller dans Kenobi »."]
        : status === "absent" ? ["S’il affiche un autre code", "Colle-le ici :"]
        : ["Colle le code du pont", "Kenobi s’ouvre souvent tout seul, déjà branché. Sinon, colle le code que la fenêtre du pont affiche :"];
      steps.push(`
        <li>
          <div class="plug-step-copy"><strong>${e(lead[0])}</strong><span>${e(lead[1])}</span></div>
          <form class="plug-code" data-plug-form>
            <input type="text" name="code" inputmode="text" autocomplete="off" spellcheck="false" placeholder="8194-3f9a…" aria-label="Code affiché par le pont">
            <button class="button primary" type="submit" data-plug="submit"${plugBusy ? " disabled" : ""}>${icon("plug")}${plugBusy ? "Branchement…" : "Brancher"}</button>
          </form>
          ${plugError ? `<p class="plug-error" role="alert">${e(plugError)}</p>` : ""}
        </li>`);
    }
    return `
      <section class="plug-panel" aria-labelledby="plug-title">
        <header class="plug-head">
          <span class="plug-icon">${icon("plug")}</span>
          <div><h3 id="plug-title">${e(copy[0])}</h3><p>${e(copy[1])}</p></div>
        </header>
        ${BLOCKS_LOCAL_ACCESS ? `<p class="plug-warning">${icon("info")}Chrome et Edge bloquent le branchement depuis une page du réseau : ouvre Kenobi dans Firefox.</p>` : ""}
        ${detectionNote()}
        ${fresh || status === "absent" ? `<div class="plug-os" role="radiogroup" aria-label="Système de cet ordinateur">${Object.entries(OS_NAMES).map(([os, name]) => `<button type="button" role="radio" data-plug-os="${os}" aria-checked="${os === plugOs}">${e(name)}</button>`).join("")}</div>` : ""}
        ${steps.length ? `<ol class="plug-steps">${steps.join("")}</ol>` : ""}
        <footer class="plug-foot">
          <p>${icon("lock")}Le pont n’écoute que cet ordinateur et ne laisse entrer que Kenobi. Kenobi ne tape jamais dans ton terminal.</p>
          ${status !== "unpaired" ? `<button class="text-button" type="button" data-plug="retry">${icon("repeat")}Réessayer</button>` : ""}
        </footer>
      </section>`;
  }

  // The same panel is not rebuilt: what is being typed and the focus stay in place during the retries.
  function updateOverlay() {
    const overlay = $("term-overlay");
    let view = "";
    if (NEEDS_PLUG.has(status)) view = plugOverlay();
    else if (status === "bridge") view = simpleOverlay("Le pont du terminal est arrêté", "Relance-le sur l’ordinateur qui fait tourner Kenobi : python3 terminal_bridge.py --service (ou son service, par exemple systemctl --user restart kenobi-terminal.service)", "retry", "Réessayer");
    else if (status === "offline") view = simpleOverlay("Le pont du terminal ne répond pas", config?.mode === "paired"
      ? "Nouvelle tentative automatique dans quelques secondes. S’il reste muet, ferme la fenêtre du pont et relance-le."
      : "Nouvelle tentative automatique dans quelques secondes. S’il reste arrêté, relance-le : python3 terminal_bridge.py --service (ou son service).", "retry", "Réessayer");
    else if (status === "stale") view = simpleOverlay("Le pont du terminal est trop ancien", "Mets Kenobi à jour sur l’ordinateur qui le fait tourner, puis relance le pont : systemctl --user restart kenobi-terminal.service (ou python3 terminal_bridge.py --service).", "retry", "Réessayer");
    else if (status === "failed") view = simpleOverlay("Le pont n’a pas pu lancer le terminal", plugDetail.message || "Le détail est dans la fenêtre du pont.", "retry", "Réessayer");
    else if (status === "exited") view = simpleOverlay("Le terminal s’est fermé", exitCode === 0 ? "Le shell a quitté (commande exit)." : exitCode ? `Le shell s’est arrêté avec le code ${exitCode}.` : "Le shell s’est arrêté.", "restart", "Relancer le terminal");
    else if (status === "replaced") view = simpleOverlay("Terminal ouvert dans un autre onglet", "Un seul onglet à la fois pilote le terminal.", "retry", "Le reprendre ici");
    const active = document.activeElement;
    if (overlay.contains(active)) overlayFocus = active.name || active.dataset.plugOs || active.dataset.plug || "";
    else if (active !== document.body) overlayFocus = ""; // the learner went elsewhere
    if (view !== overlayView) {
      overlayView = view;
      overlay.classList.toggle("is-plug", NEEDS_PLUG.has(status));
      overlay.hidden = !view;
      overlay.innerHTML = view;
      const field = overlay.querySelector("input[name=code]");
      if (field) field.value = typedCode;
    }
    if (overlayFocus && !overlay.contains(document.activeElement)) giveFocusBack(overlay);
  }

  // The control that had the focus is gone with the panel: the same one gets it back, and once the terminal is plugged in
  // the editor (or the terminal, in a command-line course) takes it.
  function giveFocusBack(overlay) {
    if (status === "ready") {
      overlayFocus = "";
      if (shellOnly()) focusTerminal();
      else editor?.focus();
      return;
    }
    const control = overlay.querySelector(`[data-plug-os="${overlayFocus}"], [data-plug="${overlayFocus}"]`);
    // « Brancher » is off while the code is checked: the field takes the focus.
    (control && !control.disabled ? control : overlay.querySelector("input[name=code]"))?.focus();
  }

  function updateTitle() {
    const where = info.cwd || info.workspace || "";
    $("term-title").textContent = shellOnly() ? where || "Terminal" : "Sortie";
    $("term-title").title = [where, info.python, info.osLabel, info.host].filter(Boolean).join(" · ");
  }

  function showLast({ run, running, cmd, delivery, reply = false, verdict = "" }) {
    const box = $("terminal-last");
    barRunning = Boolean(running);
    if (running) {
      box.className = "terminal-last is-running";
      box.innerHTML = `<span class="last-pulse" aria-hidden="true"></span><span class="last-cmd">${e(cmd)}</span><span>en cours</span>`;
      box.hidden = false;
      return;
    }
    const summary = C.summarizeRun(run);
    const tone = summary.status === "ok" ? "ok" : summary.status === "interrupted" ? "stopped" : "error";
    const seconds = C.formatSeconds(Math.max(run.durationMs || 0, 100) / 1000);
    const deliveryHtml = !delivery ? "" : reply
      ? `<button class="last-delivery is-reply ${verdict ? `is-${e(verdict)}` : ""}" type="button" data-term="show-reply"><img src="assets/kenobi.svg" alt="" width="16" height="16">${e(delivery)}</button>`
      : `<span class="last-delivery">${e(delivery)}</span>`;
    box.className = `terminal-last is-${tone}`;
    box.innerHTML = `${icon(tone === "ok" ? "check" : tone === "stopped" ? "stop" : "close")}<span class="last-label">${e(C.runLabel(summary, run.exit))}</span><span class="last-meta">${e(seconds)}</span>${deliveryHtml}`;
    box.title = run.cmd;
    box.hidden = false;
  }

  // The bar shows the run in progress while one runs: the answer to an earlier run does not take its place.
  function setDelivery(runId, label, options = {}) {
    if (barRunning || !lastRun || lastRun.id !== runId) return;
    showLast({ run: lastRun, delivery: label, reply: Boolean(options.reply), verdict: options.verdict || "" });
  }

  function hideLast() {
    barRunning = false;
    $("terminal-last").hidden = true;
  }

  function updateRunButton() {
    const button = $("run-button");
    if (!button) return;
    const usable = !shellOnly() && status === "ready" && Boolean(lesson.id);
    const stop = usable && busy;
    drawer.dataset.busy = String(status === "ready" && busy);
    button.hidden = shellOnly();
    button.disabled = !usable;
    button.classList.toggle("is-stop", stop);
    button.innerHTML = stop ? `${icon("stop")}<span>Arrêter</span>` : `${icon("play")}<span>Run local</span>`;
    button.title = !lesson.id ? "Ouvre une leçon pour lancer ton code" : stop ? "Arrêter le programme (Ctrl+C)" : "Exécuter sans envoyer à Kenobi (Ctrl+Entrée)";
  }

  function updateMenu() {
    const theme = document.querySelector('#terminal-menu [data-term="theme"] span');
    if (theme) theme.textContent = settings.theme === "konsole" ? "Couleurs de Kenobi" : "Couleurs de Konsole";
    const unplugItem = document.querySelector('#terminal-menu [data-term="unplug"]');
    if (unplugItem) unplugItem.hidden = config?.mode !== "paired" || !config?.available;
  }

  // ── Drawer layout ─────────────────────────────────────────────────────────

  // False when the terminal cannot open.
  function setOpen(open, { focus = false } = {}) {
    if (open && !settings.open && noTerminalScreen?.matches) {
      hooks.toast("L’éditeur et le terminal demandent un écran plus large : élargis la fenêtre, ou ouvre Kenobi sur un ordinateur.");
      return false;
    }
    settings.open = open;
    storeSettings();
    drawer.dataset.state = open ? "open" : "closed";
    document.body.classList.toggle("terminal-open", open);
    $("terminal-body").hidden = !open;
    $("terminal-resize").hidden = !open;
    $("terminal-maximize").hidden = !open;
    $("terminal-toggle").setAttribute("aria-expanded", String(open));
    $("terminal-toggle").title = open ? "Fermer et désactiver le terminal (Ctrl+J)" : "Ouvrir et activer le terminal (Ctrl+J)";
    if (!open) {
      deactivate();
      return true;
    }
    if (!shellOnly()) ensureEditor();
    updateEditable();
    scheduleFit();
    activate();
    if (focus) requestAnimationFrame(() => {
      if (NEEDS_PLUG.has(status)) $("term-overlay").querySelector("a, input, button")?.focus();
      else if (!shellOnly()) editor?.focus();
      else focusTerminal();
    });
    return true;
  }

  // Open: plug into the bridge (or show how to plug this computer).
  async function activate() {
    if (socket) return;
    if (!config) await loadConfig();
    if (!settings.open || socket) return;
    if (config?.available) connect();
    else if (config) setStatus(unavailableStatus());
  }

  // Closed: save the file, leave the bridge, forget what Kenobi would have received. The shell keeps running
  // in the bridge and comes back as it was when the drawer opens again.
  async function deactivate() {
    resetShellActivity();
    resetRun();
    endLaunch();
    clearTimeout(reconnectTimer);
    clearTimeout(saveTimer);
    connectSeq += 1;
    keepDraft();
    if (connected() && dirty()) await save();
    if (saves.size) await settleSaves();
    if (settings.open) return;
    dropSocket();
    busy = false;
    editor?.setReadOnly(true);
    setStatus("off");
  }

  function applyLayout() {
    describeSeparators(); // first: it reads sizes, which the lines below would make the browser compute again
    drawer.style.setProperty("--terminal-height", `${settings.height}px`);
    drawer.classList.toggle("is-maximized", settings.maximized);
    $("terminal-maximize").setAttribute("aria-pressed", String(settings.maximized));
    $("terminal-maximize").setAttribute("aria-label", settings.maximized ? "Réduire le terminal" : "Agrandir le terminal");
    $("terminal-maximize").querySelector("use").setAttribute("href", settings.maximized ? "#i-shrink" : "#i-expand");
    const shell = shellOnly();
    $("terminal-body").style.gridTemplateColumns = shell ? "minmax(0, 1fr)" : `minmax(270px, ${settings.split}fr) 7px minmax(0, ${1 - settings.split}fr)`;
    $("editor-pane").hidden = shell;
    $("pane-splitter").hidden = shell;
    $("shell-show").hidden = !shell;
    $("terminal-keys").classList.toggle("shell-only", shell);
    updateTitle();
    drawer.dataset.theme = settings.theme;
    drawer.style.setProperty("--editor-font-size", `${settings.fontSize}px`);
    scheduleFit();
  }

  // Where the two separators stand, for a screen reader: what shows, not only what was asked for.
  function describeSeparators() {
    const describe = (id, min, now, max, text) => {
      for (const [name, value] of Object.entries({ min, now, max, text })) $(id).setAttribute(`aria-value${name}`, value);
    };
    const height = shownHeight();
    const share = Math.round(clampSplit(settings.split) * 100);
    describe("terminal-resize", LOWEST, height, highest(), `${height} pixels`);
    describe("pane-splitter", Math.round(clampSplit(0) * 100), share, Math.round(clampSplit(1) * 100), `${share} %`);
  }

  function scheduleFit() {
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(() => {
      editor?.refresh();
      fit();
    });
  }

  function fit() {
    if (!term || !fitAddon || drawer.dataset.state !== "open") return;
    const host = $("xterm-host");
    if (!host.clientWidth || !host.clientHeight) return;
    try {
      fitAddon.fit();
    } catch {
      /* The terminal is hidden for a moment: the next resize fits it. */
    }
  }

  function sendResize() {
    if (term) send({ t: "resize", cols: term.cols, rows: term.rows });
  }

  function drag(event, onMove) {
    event.preventDefault();
    const move = (moveEvent) => {
      onMove(moveEvent);
      applyLayout();
    };
    // A gesture the browser cancels (a touch that becomes a scroll) ends like a release.
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      drawer.classList.remove("is-resizing");
      storeSettings();
    };
    drawer.classList.add("is-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  // The drawer is never lower than 190 px, nor higher than the shell minus 190 px, and the editor keeps 270 px (see
  // applyLayout and styles.css): mouse and keys alike.
  const LOWEST = 190;
  const highest = () => Math.max(LOWEST, Math.round(drawer.parentElement.getBoundingClientRect().height) - 190);
  const clampHeight = (height) => Math.max(LOWEST, Math.min(Math.round(height), highest()));
  const shownHeight = () => (settings.maximized ? highest() : clampHeight(settings.height));

  function clampSplit(split) {
    const editorShare = 270 / ($("terminal-body").clientWidth || Infinity);
    return Math.min(0.72, Math.max(0.25, editorShare, split));
  }

  function dragResize(event) {
    const bottom = drawer.getBoundingClientRect().bottom;
    drag(event, (moveEvent) => {
      settings.height = clampHeight(bottom - moveEvent.clientY);
      settings.maximized = false;
    });
  }

  function dragSplit(event) {
    const body = $("terminal-body").getBoundingClientRect();
    drag(event, (moveEvent) => {
      settings.split = clampSplit((moveEvent.clientX - body.left) / body.width);
    });
  }

  function nudge(key, step, apply) {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) return false;
    apply(key === "ArrowUp" || key === "ArrowRight" ? step : -step);
    applyLayout();
    storeSettings();
    return true;
  }

  // ── xterm.js ──────────────────────────────────────────────────────────────

  // It weighs 500 KB: fetched the first time the terminal is on screen, never on a phone, whose drawer stays hidden.
  // The bridge is plugged in meanwhile, and the editor works.
  async function loadTerminal() {
    if (term || termLoading || !$("xterm-host").clientWidth) return;
    termLoading = true;
    showWait("Chargement du terminal…");
    try {
      await Promise.all(Object.keys(XTERM).map(fetchPart));
      // Hidden meanwhile: created when it shows again, xterm.js has to measure its characters.
      if ($("xterm-host").clientWidth) createTerminal();
    } catch {
      term = null;
      focusWaits = false;
      showWait("Le terminal n’a pas pu se charger : vérifie ta connexion, puis réessaie.", true);
    }
    termLoading = false;
  }

  // One file, fetched once; a failure can be tried again.
  function fetchPart(name) {
    if (!xtermParts.has(name)) xtermParts.set(name, new Promise((resolve, reject) => {
      const url = `assets/vendor/xterm/${name}`;
      const node = Object.assign(document.createElement(XTERM[name] ? "script" : "link"), XTERM[name] ? { src: url } : { rel: "stylesheet", href: url });
      const fail = () => {
        node.remove();
        xtermParts.delete(name);
        reject(new Error(`${name} did not load.`));
      };
      node.addEventListener("load", () => (XTERM[name] && !window[XTERM[name]] ? fail() : resolve()));
      node.addEventListener("error", fail);
      // Before styles.css, which has the last word on the colours.
      document.head.insertBefore(node, document.querySelector('link[href="styles.css"]'));
    }));
    return xtermParts.get(name);
  }

  function showWait(text, failed = false) {
    $("xterm-host").innerHTML = `
      <div class="xterm-wait" role="${failed ? "alert" : "status"}">
        <p>${e(text)}</p>
        ${failed ? `<button class="button primary" type="button" data-term="load">Réessayer</button>` : ""}
      </div>`;
  }

  function print(bytes) {
    if (term) return term.write(bytes);
    early.push(bytes);
    earlySize += bytes.length;
    while (earlySize > EARLY_LIMIT) earlySize -= early.shift().length;
  }

  function resetScreen() {
    early = [];
    earlySize = 0;
    term?.reset();
  }

  // Still loading, the terminal takes the focus once it is there, unless the learner does something else meanwhile.
  function focusTerminal() {
    if (term) return term.focus();
    focusWaits = true;
    const giveUp = () => { focusWaits = false; };
    for (const type of ["keydown", "pointerdown"]) document.addEventListener(type, giveUp, { capture: true, once: true });
  }

  function createTerminal() {
    const host = $("xterm-host");
    host.innerHTML = "";
    term = new window.Terminal({
      fontFamily: '"DejaVu Sans Mono", "Cascadia Mono", Consolas, "SF Mono", Menlo, "Liberation Mono", monospace',
      fontSize: settings.fontSize,
      lineHeight: 1.18,
      cursorBlink: true,
      scrollback: 5000,
      theme: THEMES[settings.theme] || THEMES.kenobi,
      drawBoldTextInBrightColors: true,
      macOptionIsMeta: true
    });
    fitAddon = new window.FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    term.onData((data) => send({ t: "input", d: data }));
    term.onBinary((data) => {
      if (connected()) socket.send(Uint8Array.from(data, (character) => character.charCodeAt(0) & 255));
    });
    term.onResize(sendResize);
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const key = event.key.toLowerCase();
      if (event.ctrlKey && !event.altKey && key === "c" && (event.shiftKey || term.hasSelection())) {
        event.preventDefault();
        copy();
        return false;
      }
      if (event.ctrlKey && !event.altKey && key === "v") return false;
      if (event.ctrlKey && (key === "enter" || key === "j")) return false;
      return true;
    });
    fit(); // before the first line: its width is the one the shell will be told
    for (const bytes of early) term.write(bytes);
    early = [];
    earlySize = 0;
    if (focusWaits) term.focus();
    focusWaits = false;
  }

  function screenText() {
    if (!term) return { text: "", selection: false };
    const selected = term.getSelection();
    if (selected.trim()) return { text: selected, selection: true };
    const buffer = term.buffer.active;
    const lines = [];
    for (let row = buffer.viewportY; row < buffer.viewportY + term.rows; row += 1) {
      lines.push(buffer.getLine(row)?.translateToString(true) ?? "");
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return { text: lines.join("\n"), selection: false };
  }

  async function writeClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    if (!done) throw new Error("copie refusée");
  }

  async function copy() {
    const selected = term?.getSelection() || "";
    const text = selected || lastRun?.output || screenText().text;
    if (!text.trim()) return hooks.toast("Rien à copier pour l’instant.");
    try {
      await writeClipboard(text);
      term?.clearSelection();
      hooks.toast(selected ? "Sélection copiée." : lastRun?.output ? "Dernière sortie copiée." : "Écran du terminal copié.");
    } catch {
      hooks.toast("Le navigateur refuse la copie : sélectionne, puis Ctrl+C.");
    }
  }

  async function paste() {
    if (!term) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) term.paste(text);
      term.focus();
    } catch {
      hooks.toast("Le navigateur refuse la lecture du presse-papiers : clique dans le terminal, puis Ctrl+V.");
    }
  }

  // The shell clears its screen too (Ctrl+L), or it would go on writing where it was. cmd has no such key: « cls » is
  // typed for it, over what the prompt holds, and only at the prompt, since cmd does not say when a program runs.
  function clearScreen() {
    if (!term) return;
    const keys = info.shell !== "cmd" ? "\x0c" : /^[A-Z]:\\[^<>:"|?*]*>/i.test(cursorLine()) ? "\x1b[1;5F\x1b[1;5Hcls\r" : "";
    term.clear();
    if (keys && !busy) send({ t: "input", d: keys });
    term.focus();
  }

  // The line being typed, whole even when it wraps.
  function cursorLine() {
    const buffer = term.buffer.active;
    let text = "";
    for (let row = buffer.baseY + buffer.cursorY; row >= 0; row -= 1) {
      const line = buffer.getLine(row);
      text = (line?.translateToString(true) || "") + text;
      if (!line?.isWrapped) break;
    }
    return text;
  }

  function setFontSize(direction) {
    const index = FONT_SIZES.indexOf(settings.fontSize);
    settings.fontSize = FONT_SIZES[Math.max(0, Math.min(FONT_SIZES.length - 1, (index === -1 ? 2 : index) + direction))];
    storeSettings();
    applySettings();
  }

  function toggleTheme() {
    settings.theme = settings.theme === "konsole" ? "kenobi" : "konsole";
    storeSettings();
    applySettings();
  }

  function applySettings() {
    if (term) Object.assign(term.options, { fontSize: settings.fontSize, theme: THEMES[settings.theme] || THEMES.kenobi });
    applyLayout();
    updateMenu();
  }

  // ── Editor and lesson files ───────────────────────────────────────────────

  function ensureEditor() {
    if (editor || !window.KenobiEditor) return;
    editor = window.KenobiEditor.create($("code-editor"), {
      label: "Code du fichier de la leçon",
      placeholder: "Écris ton code ici, puis Run (Ctrl+Entrée).",
      onChange: () => {
        updateDirty();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 700);
      },
      onRun: run,
      onSave: () => save({ announce: true })
    });
    enterDocument();
    updateFileLabels();
  }

  const docKey = () => `${lesson.course}/${lesson.id}/${file}`;

  // The editor holds the text of the file named by the lesson and file once the bridge gave it (or a draft of it
  // came back); until then its text is nobody's and nothing of it may be saved.
  function loaded() {
    return Boolean(editor) && loadedKey !== "" && loadedKey === docKey();
  }

  function dirty() {
    return loaded() && editor.getValue() !== savedText;
  }

  const conflictHere = () => conflict !== null && conflict.key === docKey();

  function updateEditable() {
    editor?.setReadOnly(!loaded());
  }

  function updateDirty() {
    // Back to the version it was loaded from: nothing is left to protect from the file that changed.
    if (conflictHere() && !dirty()) conflict = null;
    const dot = $("file-dirty");
    dot.hidden = !dirty();
    dot.title = conflictHere() ? "Pas enregistré : le fichier a changé sur le disque"
      : connected() ? "Enregistrement en cours"
        : `Pas enregistré : le terminal n’est pas branché, ton texte est gardé dans ${unkept.has(docKey()) ? "cette page" : "ce navigateur"}`;
    const notice = $("file-conflict");
    if (notice) notice.hidden = !conflictHere();
  }

  // The lesson folder as the bridge names it; before the first answer, the one we expect.
  function lessonFolder() {
    if (currentFolder) return currentFolder;
    if (!lesson.id) return "";
    const sep = info.sep || "/";
    const base = lesson.course && lesson.course !== "python" && info.root ? `${info.root}${sep}${lesson.course}` : info.workspace;
    return base ? `${base}${sep}${lesson.id}` : "";
  }

  // Its course and its lesson: what comes before may be written in two ways, through a link for example.
  const lastFolders = (path) => path.split(/[\\/]/).slice(-2).join("/");

  function updateFileLabels() {
    $("file-name").textContent = file;
    const sep = info.sep || "/";
    const folder = lessonFolder();
    $("file-button").title = `Ouvrir ou créer un fichier · ${folder ? folder + sep : ""}${file}`;
    $("file-button").setAttribute("aria-label", `Fichiers de la leçon : ${file}`);
    $("file-new-name").placeholder = `nouveau_fichier${lesson.file.match(/\.[a-z0-9]+$/i)?.[0] || ""}`;
    editor?.setLanguage(/\.py$/i.test(file) ? "python" : "text");
  }

  function rememberFolder(path) {
    const text = String(path || "");
    const cut = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
    if (cut > 0) currentFolder = text.slice(0, cut);
  }

  async function loadFile({ force = false } = {}) {
    if (!editor || !lesson.id || !connected()) return;
    const key = docKey();
    if (!force && key === loadedKey && dirty()) return;
    try {
      const result = await request({ t: "open", lesson: lesson.id, course: lesson.course, file });
      if (docKey() !== key) return;
      // Typed while the file was coming: that text is newer than what the bridge answered.
      if (key === loadedKey && dirty()) return;
      savedText = result.code || "";
      fileMtime = result.exists ? result.mtime ?? null : 0;
      rememberFolder(result.path);
      editor.setValue(savedText, { keepPosition: key === loadedKey });
      if (key !== loadedKey) editor.setDiagnostic(null);
      loadedKey = key;
      conflict = null;
      updateEditable();
      applyQueuedCode();
      updateDirty();
      updateFileLabels();
    } catch (error) {
      hooks.toast(C.userMessage(error));
    }
  }

  async function reloadFileIfChanged() {
    if (shellOnly() || !editor || !lesson.id || !connected() || dirty()) return;
    if (!loaded()) return loadFile();
    const key = docKey();
    try {
      const result = await request({ t: "open", lesson: lesson.id, course: lesson.course, file });
      if (dirty() || docKey() !== key || loadedKey !== key) return;
      fileMtime = result.exists ? result.mtime ?? null : 0;
      if ((result.code || "") !== savedText) {
        savedText = result.code || "";
        editor.setValue(savedText, { keepPosition: true });
        updateDirty();
      }
    } catch {
      /* The next command or focus will try again. */
    }
  }

  // ── Saving, and the text that must not be lost ────────────────────────────

  // Text not saved yet (the bridge is out, the file changed on disk, the save failed), by file key: { lesson, title,
  // course, file, text, savedText, mtime, conflict }. The browser keeps it until the bridge has it: a reload, a closed
  // tab or a crash loses nothing. Read again each time, because another tab may have saved it since.
  function drafts() {
    const stored = Object.entries(readJson(DRAFTS_KEY))
      .filter(([, entry]) => ["lesson", "course", "file", "text", "savedText"].every((name) => typeof entry?.[name] === "string"));
    return new Map([...stored, ...unkept]);
  }

  // Without an entry, forgets the draft of that file.
  function storeDraft(key, entry) {
    const all = { ...readJson(DRAFTS_KEY) };
    if (!entry && !(key in all) && !unkept.has(key)) return;
    unkept.delete(key);
    if (entry) all[key] = entry;
    else delete all[key];
    try {
      const text = JSON.stringify(all);
      if (entry && text.length > DRAFTS_LIMIT) throw new Error("Too much text to keep.");
      localStorage.setItem(DRAFTS_KEY, text);
    } catch {
      if (entry) unkept.set(key, entry);
    }
    if (unkept.size) window.addEventListener("beforeunload", confirmLeaving);
    else window.removeEventListener("beforeunload", confirmLeaving);
  }

  function confirmLeaving(event) {
    event.preventDefault();
    event.returnValue = "";
  }

  // The text on screen: kept while it is not saved, forgotten once it is.
  function keepDraft() {
    if (!loaded()) return;
    const key = docKey();
    if (dirty()) {
      draftKey = key;
      storeDraft(key, {
        lesson: lesson.id, title: lesson.title, course: lesson.course, file, text: editor.getValue(), savedText, mtime: fileMtime,
        conflict: conflictHere() ? conflict.mtime : null
      });
    } else if (draftKey === key) {
      draftKey = "";
      storeDraft(key, null);
    }
  }

  // The save on its way, followed until it is answered: the socket is not closed on it (that would report a
  // failure for a request that had already left).
  function track(work) {
    saves.add(work);
    const done = () => saves.delete(work);
    work.then(done, done);
    return work;
  }

  async function settleSaves() {
    while (saves.size) await Promise.allSettled([...saves]);
  }

  // Our own earlier write, whose answer was lost with the connection, looks like a conflict: the same text on
  // disk is none.
  async function sameOnDisk(entry) {
    try {
      const result = await request({ t: "open", lesson: entry.lesson, course: entry.course, file: entry.file });
      return result.exists && result.code === entry.text ? result : null;
    } catch {
      return null;
    }
  }

  // Sends one file { key, lesson, course, file, text } and tells where the answer goes: the file being edited,
  // or the draft kept for it. Resolves "saved" or "conflict"; a failure rejects.
  function commit(entry, expected) {
    return track((async () => {
      let result = await request({ t: "save", lesson: entry.lesson, course: entry.course, file: entry.file, code: entry.text, mtime: expected ?? undefined });
      if (result.t === "conflict") {
        const same = await sameOnDisk(entry);
        if (same) result = { t: "saved", mtime: same.mtime };
      }
      return afterSave(entry.key, entry.text, result) ? "saved" : "conflict";
    })());
  }

  function afterSave(key, text, result) {
    const refused = result.t === "conflict";
    if (loadedKey === key && docKey() === key) {
      if (refused) conflict = { key, mtime: result.mtime };
      else {
        savedText = text;
        fileMtime = result.mtime ?? fileMtime;
        conflict = null;
      }
      keepDraft();
      return !refused;
    }
    const kept = drafts().get(key);
    if (kept && refused) storeDraft(key, { ...kept, conflict: result.mtime });
    else if (kept) storeDraft(key, kept.text === text ? null : { ...kept, mtime: result.mtime ?? kept.mtime, savedText: text });
    return !refused;
  }

  function noteOffline(always = false) {
    if (offlineNoted && !always) return;
    offlineNoted = true;
    hooks.toast(unkept.has(docKey())
      ? "Ce navigateur ne peut pas garder ton texte : laisse cette page ouverte, il sera enregistré dès que le terminal sera branché."
      : "Le terminal n’est pas branché : ton texte est gardé dans ce navigateur et sera enregistré dès qu’il le sera.");
  }

  async function save({ announce = false, overwrite = false, create = false } = {}) {
    clearTimeout(saveTimer);
    if (!loaded()) {
      if (announce) hooks.toast("Rien à enregistrer : le fichier de la leçon n’est pas encore chargé.");
      return false;
    }
    const text = editor.getValue();
    if (text === savedText || !connected() || conflictHere()) keepDraft();
    if (text === savedText && !announce && !(create && fileMtime === 0)) return true;
    if (!connected()) {
      noteOffline(announce);
      return false;
    }
    if (conflictHere() && !overwrite) {
      if (announce) hooks.toast("Le fichier a changé sur le disque : choisis « Garder ma version » ou « Recharger le fichier ».");
      return false;
    }
    const name = file;
    const expected = conflictHere() ? conflict.mtime : fileMtime;
    try {
      const outcome = await commit({ key: docKey(), lesson: lesson.id, course: lesson.course, file: name, text }, expected);
      updateDirty();
      if (outcome === "conflict") {
        hooks.toast(`${name} n’est pas enregistré : le fichier a changé sur le disque depuis que tu l’as ouvert.`);
        return false;
      }
      if (announce) hooks.toast(`${name} enregistré.`);
      return true;
    } catch (error) {
      keepDraft();
      hooks.toast(`${name} non enregistré : ${C.userMessage(error)}`);
      return false;
    }
  }

  // The learner left the file (another lesson or file) with text not saved yet: it is put aside under the key of
  // that file and sent there, never kept on screen for the next file to be saved with. Whatever cannot be sent
  // stays, and is sent when the bridge is back or the file is opened again.
  function leaveDocument() {
    clearTimeout(saveTimer);
    keepDraft();
    if (!dirty()) return;
    if (conflictHere()) hooks.toast(`${file} n’est pas enregistré : le fichier a changé sur le disque. Ton brouillon est gardé, rouvre le fichier pour choisir.`);
    else if (connected()) flushDraft(docKey());
    else hooks.toast(`${file} n’est pas enregistré : ton brouillon est gardé, il le sera dès que le terminal sera de nouveau branché.`);
  }

  async function flushDraft(key) {
    const entry = drafts().get(key);
    if (!entry || typeof entry.conflict === "number" || !connected()) return;
    // Every lesson has a file of the same name: one left behind is told by its lesson.
    const elsewhere = entry.lesson !== lesson.id || entry.course !== lesson.course;
    const name = elsewhere && entry.title ? `${entry.file} (« ${entry.title} »)` : entry.file;
    try {
      const outcome = await commit({ key, lesson: entry.lesson, course: entry.course, file: entry.file, text: entry.text }, entry.mtime);
      if (outcome === "conflict") hooks.toast(`${name} a changé sur le disque : ton brouillon est gardé, rouvre ce fichier pour choisir.`);
    } catch (error) {
      hooks.toast(`${name} non enregistré : ${C.userMessage(error)} Ton brouillon est gardé.`);
    }
  }

  // The file on screen is saved from the editor.
  function flushDrafts() {
    for (const key of drafts().keys()) if (!loaded() || key !== docKey()) flushDraft(key);
  }

  // The editor now shows the file named by the lesson and file, which just changed: its draft if one was kept,
  // otherwise nothing until the bridge gives the file.
  function enterDocument() {
    const key = docKey();
    const draft = drafts().get(key);
    loadedKey = "";
    savedText = "";
    fileMtime = null;
    conflict = null;
    if (queuedCode && queuedCode.key !== key) {
      queuedCode = null;
      hooks.toast("Le code de Kenobi n’a pas été placé dans l’éditeur : tu as changé de leçon ou de fichier entre-temps.");
    }
    if (editor) {
      editor.setDiagnostic(null);
      draftKey = draft ? key : "";
      if (draft) {
        ({ savedText, mtime: fileMtime } = draft);
        loadedKey = key;
        if (typeof draft.conflict === "number") conflict = { key, mtime: draft.conflict };
        editor.setValue(draft.text);
      } else editor.setValue("");
    }
    updateEditable();
    updateDirty();
  }

  // Back from the bridge (or the drawer opened again): save what was typed in the meantime where it belongs,
  // otherwise read the file.
  function resumeDocument() {
    if (!loaded()) enterDocument();
    if (dirty()) save().then(applyQueuedCode);
    else loadFile();
    updateEditable();
    updateDirty();
  }

  // After a file change: bring the draft of the new file back to the bridge, or read the file.
  function openDocument() {
    if (shellOnly() || status !== "ready" || !available) return Promise.resolve();
    if (!loaded()) return loadFile({ force: true });
    if (dirty() && !conflictHere()) save();
    return Promise.resolve();
  }

  // Never over a text that is not saved: it would only be left in the undo history, and « Garder ma version » would
  // then save Kenobi's code.
  function applyQueuedCode() {
    if (!queuedCode || !loaded() || !connected()) return;
    const { key, text } = queuedCode;
    queuedCode = null;
    if (key !== docKey()) return;
    if (dirty()) return hooks.toast("Le code de Kenobi n’a pas été placé dans l’éditeur : ton texte n’est pas encore enregistré. Quand il le sera, clique de nouveau sur « Éditeur ».");
    const active = document.activeElement;
    editor.replaceAll(text);
    active?.focus?.({ preventScroll: true }); // the learner may be writing to Kenobi meanwhile
    hooks.toast("Code de Kenobi placé dans l’éditeur. Ctrl+Z pour retrouver le tien.");
  }

  async function keepMine() {
    if (conflictHere()) await save({ overwrite: true, announce: true });
  }

  // Takes the version on disk; Ctrl+Z in the editor brings the typed one back.
  async function takeDisk() {
    if (!conflictHere() || !connected()) return;
    const key = docKey();
    try {
      const result = await request({ t: "open", lesson: lesson.id, course: lesson.course, file });
      if (docKey() !== key || !conflictHere()) return;
      savedText = result.code || "";
      fileMtime = result.exists ? result.mtime ?? null : 0;
      conflict = null;
      editor.replaceAll(savedText);
      keepDraft();
      updateDirty();
      hooks.toast("Version du disque rechargée. Ctrl+Z pour retrouver la tienne.");
    } catch (error) {
      hooks.toast(C.userMessage(error));
    }
  }

  async function switchFile(name) {
    if (name === file) return;
    leaveDocument();
    resetRun();
    file = name;
    enterDocument();
    updateFileLabels();
    await openDocument();
  }

  async function refreshFileList() {
    const list = $("file-list");
    $("file-error").hidden = true;
    list.innerHTML = `<li class="file-empty">Lecture du dossier…</li>`;
    try {
      const result = await request({ t: "list", lesson: lesson.id, course: lesson.course });
      $("file-popover-path").textContent = result.path || "";
      const names = result.files.map((item) => item.name);
      if (!names.includes(file)) names.unshift(file);
      list.innerHTML = names.map((name) => `<li><button type="button" class="file-choice" data-file="${e(name)}" aria-current="${name === file}">${icon("file")}<span>${e(name)}</span>${name === file ? icon("check") : ""}</button></li>`).join("");
      if (result.files.length >= FILES_LISTED) list.innerHTML += `<li class="file-empty">Les ${FILES_LISTED} premiers fichiers seulement : pour un autre, tape son nom ci-dessous.</li>`;
    } catch (error) {
      list.innerHTML = `<li class="file-empty">${e(C.userMessage(error))}</li>`;
    }
  }

  async function createFile(event) {
    event.preventDefault();
    const input = $("file-new-name");
    const error = $("file-error");
    const refuse = (reason) => {
      error.textContent = reason;
      error.hidden = false;
      input.focus();
    };
    let name = input.value.trim();
    if (!name) return refuse("Donne un nom au fichier.");
    if (!/\.[A-Za-z0-9]+$/.test(name)) name += (lesson.file || DEFAULT_FILE).match(/\.[A-Za-z0-9]+$/)?.[0] || ".py";
    if (!FILE_NAME.test(name)) return refuse("Nom refusé : lettres sans accent, chiffres, point, tiret ou souligné, 64 caractères au plus.");
    error.hidden = true;
    try {
      const opened = await request({ t: "open", lesson: lesson.id, course: lesson.course, file: name });
      if (!opened.exists) await request({ t: "save", lesson: lesson.id, course: lesson.course, file: name, code: "", mtime: 0 });
      input.value = "";
      $("file-popover").hidePopover();
      await switchFile(name);
      editor?.focus();
    } catch (failure) {
      refuse(C.userMessage(failure));
    }
  }

  // ── Run ───────────────────────────────────────────────────────────────────

  function endLaunch() {
    clearTimeout(launchTimer);
    launching = false;
  }

  // The shell says nothing about its commands (no integration): Kenobi would not see the output. Said only when
  // no marker came since the Run, as the first prompt of a shell just started may still be on its way.
  function watchUntracked(code) {
    const before = markerCount;
    untrackedTimer = setTimeout(() => {
      if (connected() && markerCount === before && !info.integration) {
        untrackedCode = code;
        hooks.toast("Sortie non capturée. « Montrer à Kenobi » enverra seulement le fichier.");
      }
    }, UNTRACKED_DELAY);
  }

  async function run() {
    if (shellOnly()) return;
    if (busy && status === "ready") {
      send({ t: "interrupt" });
      return;
    }
    if (launching) return;
    if (!lesson.id) return hooks.toast("Ouvre une leçon pour lancer ton code.");
    if (drawer.dataset.state !== "open") setOpen(true);
    if (!connected()) return hooks.toast(NEEDS_PLUG.has(status) ? "Branche d’abord le terminal de cet ordinateur." : "Le terminal n’est pas encore branché.");
    if (status !== "ready") return hooks.toast(status === "exited" ? "Le terminal s’est fermé : relance-le, puis lance ton code." : "Le terminal n’est pas encore prêt : réessaie dans un instant.");
    if (editor && !loaded()) return hooks.toast("Le fichier de la leçon n’est pas encore chargé : réessaie dans un instant.");
    if (conflictHere()) return hooks.toast("Le fichier a changé sur le disque : choisis « Garder ma version » ou « Recharger le fichier » avant de lancer.");
    // One gesture, one launch: until the shell says the command started, another Run is ignored.
    resetRun();
    launching = true;
    let started = false;
    const session = lesson.session;
    const key = docKey();
    try {
      // The file goes through save, which refuses to replace a version changed on disk; the bridge then runs
      // what is in the file, and never writes the page's text over it.
      if (editor && !(await save({ create: true }))) return;
      if (shellOnly() || docKey() !== key || session !== lesson.session || !settings.open) return;
      const code = savedText;
      const result = await request({ t: "run", lesson: lesson.id, course: lesson.course, file });
      if (result.t === "run-refused") {
        hooks.toast(result.message);
        return;
      }
      if (docKey() !== key || session !== lesson.session || !settings.open) return;
      requestedRunId = result.runId;
      started = true;
      updateDirty();
      if (!result.captured) watchUntracked(code);
      focusTerminal();
    } catch (error) {
      hooks.toast(C.userMessage(error));
    } finally {
      if (started) launchTimer = setTimeout(endLaunch, LAUNCH_WINDOW);
      else endLaunch();
    }
  }

  // ── Popovers ──────────────────────────────────────────────────────────────

  // Opens toward the side with more room (the bar moves with the drawer), never past the window.
  function place(popover, anchor, { alignEnd = false } = {}) {
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const up = below < 320 && above > below;
    Object.assign(popover.style, { position: "fixed", margin: "0", inset: "auto", maxHeight: `${Math.max(160, up ? above : below)}px` });
    if (up) popover.style.bottom = `${window.innerHeight - rect.top + 6}px`;
    else popover.style.top = `${rect.bottom + 6}px`;
    if (alignEnd) popover.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
    else popover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 300))}px`;
  }

  // ── Public API ────────────────────────────────────────────────────────────

  function setLesson(next) {
    const id = next?.id || "";
    const course = next?.course || "";
    if ((next?.session || "") !== (lesson.session || "")) {
      resetShellActivity();
      resetRun();
    }
    const same = id === lesson.id && course === lesson.course && (next?.language || "python") === lesson.language;
    if (same) {
      lesson.title = next?.title || lesson.title;
      lesson.session = next?.session || "";
      const before = lesson.file;
      lesson.file = next?.file || DEFAULT_FILE;
      if (lesson.file !== before && file === before) switchFile(lesson.file);
    } else {
      // The text on screen is the old file's: put it aside before the editor shows the new one.
      leaveDocument();
      resetShellActivity();
      lesson = { id, title: next?.title || "", course, session: next?.session || "", language: next?.language || "python", file: next?.file || DEFAULT_FILE };
      file = lesson.file;
      currentFolder = "";
      resetRun();
      if (!shellOnly()) {
        if (settings.open) ensureEditor();
        enterDocument();
      }
    }
    setAvailable(next ? next.terminal !== false : true);
    if (same) return;
    updateFileLabels();
    updateRunButton();
    updateMenu();
    applyLayout();
    openDocument();
  }

  // A course without terminal hides the drawer; the choice « open » comes back with the next course that has one.
  function setAvailable(next) {
    if (next === available || !drawer) return;
    available = next;
    drawer.hidden = !next;
    document.body.classList.toggle("terminal-open", next && settings.open);
    if (!next) {
      clearTimeout(reconnectTimer);
      connectSeq += 1;
      if (connected() && dirty()) save();
      busy = false;
      resetRun();
      // The saves on their way are answered first: closing the socket now would report them as failed.
      if (!saves.size) dropSocket();
      else settleSaves().then(() => { if (!available) dropSocket(); });
    } else if (settings.open) setOpen(true);
    else setStatus("off");
  }

  function loadCode(code) {
    if (shellOnly() || !setOpen(true) || !editor) return;
    const text = String(code || "").replace(/\n?$/, "\n");
    if (conflictHere()) return hooks.toast("Le fichier a changé sur le disque : choisis d’abord « Garder ma version » ou « Recharger le fichier », puis clique de nouveau sur « Éditeur ».");
    if (status !== "ready" || !loaded()) {
      // Kept for the file open now, and for that one only: another lesson or file must never receive it.
      queuedCode = { key: docKey(), text };
      hooks.toast(NEEDS_PLUG.has(status) ? "Branche le terminal : le code ira dans l’éditeur." : "Le code ira dans l’éditeur dès que le terminal sera prêt.");
      return;
    }
    editor.replaceAll(text);
    editor.focus();
    hooks.toast("Code placé dans l’éditeur. Ctrl+Z pour revenir en arrière.");
  }

  async function openFile(name) {
    if (shellOnly() || !setOpen(true, { focus: true })) return;
    if (name && name !== file && FILE_NAME.test(name)) await switchFile(name);
    if (status === "ready") editor?.focus();
  }

  async function goToLine(name, line, lessonId) {
    if (shellOnly()) return;
    if (lessonId && lessonId !== lesson.id) return hooks.toast("Ce code appartient à une autre leçon que celle ouverte.");
    if (!setOpen(true)) return;
    if (name && name !== file && FILE_NAME.test(name)) await switchFile(name);
    if (status === "ready") editor?.goToLine(line);
  }

  function currentFile() {
    if (shellOnly() || !editor || !lesson.id || !loaded()) return null;
    return { file, code: editor.getValue(), lesson: lesson.id, course: lesson.course };
  }

  function placeAndShow(popoverId, anchor, options) {
    const popover = $(popoverId);
    place(popover, anchor, options);
    popover.showPopover();
  }

  function shareWork() {
    if (!lesson.session) return hooks.toast("Ouvre une leçon pour montrer ton travail à Kenobi.");
    if (!settings.open || status !== "ready") return hooks.toast("Branche d’abord le terminal.");
    if (shellOnly()) {
      const snapshot = screenText();
      if (snapshot.selection) return hooks.onShow(snapshot);
      if (busy) return hooks.toast("Attends le retour de l’invite ou quitte le lecteur avec q.");
      const activity = shellActivity({ pending: true });
      if (activity) return hooks.onShow({ activity });
      if (info.integration) return hooks.toast("Tape une nouvelle commande ou sélectionne le texte à montrer.");
      if (!snapshot.text.trim()) return hooks.toast("L’écran du terminal est vide.");
      return hooks.onShow(snapshot);
    }
    if (busy || launching) return hooks.toast("Attends la fin du programme.");
    const current = currentFile();
    if (!current) return hooks.toast("Attends le chargement du fichier.");
    if (!lastRun && untrackedCode === current.code) return hooks.onShow({ file: current });
    if (!lastRun || lastRun.source !== "run" || lastRun.id !== requestedRunId || lastRun.code !== current.code) {
      return hooks.toast("Lance ce fichier avec Run avant de le montrer à Kenobi.");
    }
    return hooks.onShow({ run: lastRun });
  }

  async function editCode(action) {
    if (!loaded()) return hooks.toast("Attends le chargement du fichier.");
    const key = docKey();
    const input = editor.element;
    const selected = input.value.slice(input.selectionStart, input.selectionEnd);
    if (action === "clear-code") {
      if (!input.value) return;
      editor.replaceAll("");
      return hooks.toast("Code effacé. Ctrl+Z pour annuler.");
    }
    try {
      if (action === "copy-code") {
        if (!input.value) return hooks.toast("Aucun code à copier.");
        await writeClipboard(selected || input.value);
        hooks.toast(selected ? "Sélection copiée." : "Code copié.");
      } else {
        const text = await navigator.clipboard.readText();
        if (text && loaded() && key === docKey()) editor.replaceSelection(text);
      }
    } catch {
      hooks.toast(action === "copy-code" ? "Sélectionne le code, puis Ctrl+C." : "Clique dans l’éditeur, puis Ctrl+V.");
    }
  }

  function handleTerminalAction(action, button) {
    if (["copy-code", "paste-code", "clear-code"].includes(action)) editCode(action);
    else if (action === "copy") copy();
    else if (action === "paste") paste();
    else if (action === "clear") clearScreen();
    else if (action === "interrupt") send({ t: "interrupt" });
    else if (action === "show") shareWork();
    else if (action === "show-reply") hooks.onShowReply?.();
    else if (action === "restart") restartTerminal();
    else if (action === "load") {
      loadTerminal();
      focusTerminal(); // the button is gone
    } else if (action === "font-up") setFontSize(1);
    else if (action === "font-down") setFontSize(-1);
    else if (action === "theme") toggleTheme();
    else if (action === "unplug") {
      unplug();
      hooks.toast("Ce navigateur est débranché du terminal de cet ordinateur.");
    }
    else if (action === "keys") {
      $("terminal-menu").hidePopover?.();
      placeAndShow("terminal-keys", document.querySelector('[popovertarget="terminal-menu"]'), { alignEnd: true });
      return;
    }
    if (button?.closest("#terminal-menu")) $("terminal-menu").hidePopover?.();
  }

  function handlePlugAction(target) {
    const os = target.closest("[data-plug-os]")?.dataset.plugOs;
    if (os) {
      plugOs = os;
      updateOverlay();
      $("term-overlay").querySelector(`[data-plug-os="${os}"]`)?.focus();
      return;
    }
    const action = target.closest("[data-plug]")?.dataset.plug;
    if (action === "copy-command") {
      writeClipboard(C.bridgeLaunch(plugOs).command)
        .then(() => hooks.toast("Commande copiée : colle-la dans ton terminal."))
        .catch(() => hooks.toast("Copie refusée : sélectionne la commande à la main."));
    } else if (action === "retry") reconnectNow();
    else if (action === "restart") restartTerminal();
  }

  function init(options = {}) {
    hooks = { ...hooks, ...options };
    drawer = $("terminal-drawer");
    if (!drawer) return;
    if (noTerminalScreen?.matches) settings.open = false;
    noTerminalScreen?.addEventListener?.("change", () => {
      if (!noTerminalScreen.matches && available && readJson(STORAGE_KEY).open) setOpen(true);
    });
    takePairingFromUrl();
    updateMenu();
    applyLayout();
    setLesson(options.lesson);

    if (!settings.open) setStatus("off");
    $("terminal-toggle").addEventListener("click", () => setOpen(drawer.dataset.state !== "open", { focus: true }));
    $("terminal-plug").addEventListener("click", () => setOpen(true, { focus: true }));
    $("terminal-maximize").addEventListener("click", () => {
      settings.maximized = !settings.maximized;
      storeSettings();
      applyLayout();
    });
    $("terminal-resize").addEventListener("pointerdown", dragResize);
    $("terminal-resize").addEventListener("keydown", (event) => {
      if (nudge(event.key, 24, (delta) => {
        if (settings.maximized && delta > 0) return;
        settings.height = clampHeight(shownHeight() + delta);
        settings.maximized = false;
      })) event.preventDefault();
    });
    $("pane-splitter").addEventListener("pointerdown", dragSplit);
    $("pane-splitter").addEventListener("keydown", (event) => {
      if (nudge(event.key, 0.04, (delta) => { settings.split = clampSplit(clampSplit(settings.split) + delta); })) event.preventDefault();
    });
    $("run-button").addEventListener("click", run);
    $("term-overlay").addEventListener("click", (event) => handlePlugAction(event.target));
    $("term-overlay").addEventListener("submit", (event) => {
      if (!event.target.matches("[data-plug-form]")) return;
      event.preventDefault();
      pairWith(event.target.elements.code.value);
    });
    // A whole code pasted (or dropped) plugs at once: no need to look for the button.
    $("term-overlay").addEventListener("input", (event) => {
      if (event.target.name !== "code") return;
      typedCode = event.target.value;
      if (/^insertFrom(Paste|Drop)/.test(event.inputType || "") && C.parsePairing(typedCode)) pairWith(typedCode);
    });
    drawer.addEventListener("click", (event) => {
      const button = event.target.closest("[data-term]");
      if (button) handleTerminalAction(button.dataset.term, button);
    });
    $("terminal-menu").addEventListener("click", (event) => {
      const button = event.target.closest("[data-term]");
      if (button) handleTerminalAction(button.dataset.term, button);
    });
    $("file-list").addEventListener("click", (event) => {
      const choice = event.target.closest("[data-file]");
      if (!choice) return;
      $("file-popover").hidePopover();
      switchFile(choice.dataset.file);
    });
    $("file-new-form").addEventListener("submit", createFile);
    $("file-conflict")?.addEventListener("click", (event) => {
      const action = event.target.closest("[data-conflict]")?.dataset.conflict;
      if (action === "keep") keepMine();
      else if (action === "reload") takeDisk();
    });

    $("terminal-menu").addEventListener("beforetoggle", (event) => {
      if (event.newState === "open") place(event.currentTarget, document.querySelector('[popovertarget="terminal-menu"]'), { alignEnd: true });
    });
    $("file-popover").addEventListener("beforetoggle", (event) => {
      if (event.newState !== "open") return;
      place(event.currentTarget, $("file-button"));
      refreshFileList();
    });

    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === "j" && !event.shiftKey) {
        // Not shown (the home page, a phone): the shortcut must not open a drawer nobody sees.
        if (!available || drawer.getClientRects?.().length === 0) return;
        event.preventDefault();
        setOpen(drawer.dataset.state !== "open", { focus: true });
      } else if (!shellOnly() && key === "enter" && drawer.contains(event.target) && !event.target.closest("#term-overlay")) {
        event.preventDefault();
        if (!event.repeat) run();
      }
    });
    // Back from the bridge's window: try at once instead of waiting for the next retry.
    const comeBack = () => {
      loadTerminal();
      if (status === "ready") reloadFileIfChanged();
      else if (settings.open && available && RETRY_ON_RETURN.has(status) && !plugBusy) reconnectNow();
      else if (status === "unpaired") {
        detectDelay = DETECT_AGAIN;
        detectNow();
      }
    };
    new ResizeObserver(() => {
      loadTerminal();
      scheduleFit();
      describeSeparators();
    }).observe($("xterm-host"));
    window.addEventListener("resize", describeSeparators);
    // Changed in another tab: followed here, or the next change made in this one would undo it. Not « open »: the bridge
    // takes one tab at a time, and this one would take it from the other.
    window.addEventListener("storage", ({ key }) => {
      if (key === UNPLUGGED_KEY) return leaveBridge();
      if (key !== STORAGE_KEY && key !== null) return;
      Object.assign(settings, readSettings(), { open: settings.open });
      applySettings();
    });
    window.addEventListener("pagehide", keepDraft);
    window.addEventListener("focus", comeBack);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") comeBack();
    });
    // The bridge's link opened in a tab where Kenobi was already loaded.
    window.addEventListener("hashchange", () => {
      const pairing = C.parsePairing(location.hash);
      if (!pairing) return;
      history.replaceState(null, "", location.pathname + location.search);
      setOpen(true);
      pairWith(`${pairing.port}-${pairing.token}`, { link: true });
    });

    loadConfig().then(() => {
      if (settings.open && available) setOpen(true);
    });
  }

  window.KenobiTerminal = {
    init,
    setLesson,
    setDelivery,
    loadCode,
    openFile,
    goToLine,
    currentFile,
    unplug,
    ready: () => available && status === "ready",
    shellActivity,
    acknowledgeShellActivity: ({ commands }) => {
      if (shellCommands.includes(commands.at(-1))) sharedCommand = commands.at(-1);
    },
    // Command-line courses open directly on the shell.
    open: () => { if (setOpen(true)) requestAnimationFrame(focusTerminal); },
  };
})();
