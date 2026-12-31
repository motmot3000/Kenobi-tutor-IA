// The server of Kenobi, inside the page: the web version (static hosting, no Python) answers the same API
// routes as server.py, so the interface code stays the same in both versions.
//
// - config.js says which version runs: "browser" when the files are served as they are (GitHub Pages, any static
//   server), "server" when server.py serves them (it answers config.js itself).
// - In the browser version, window.fetch is wrapped: a request to api/… is answered here; anything else goes out
//   unchanged. Links to api/… (downloads) are answered here too.
// - Data stay in this browser (IndexedDB, store.js); keys are encrypted (vault.js) and only sent to the service
//   they open, directly from the browser (providers.js, voice.js).
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KenobiBackend = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const node = typeof module === "object" && module.exports;
  const load = (file, name) => (node ? require(`./${file}`) : root[name]);
  const Shared = load("shared.js", "KenobiShared");
  const Store = load("store.js", "KenobiStore");
  const Vault = load("vault.js", "KenobiVault");
  const lazy = {
    memory: () => load("memory.js", "KenobiMemory"),
    tutor: () => load("tutor.js", "KenobiTutor"),
    providers: () => load("providers.js", "KenobiProviders"),
    courses: () => load("courses.js", "KenobiCourses"),
    voice: () => load("voice.js", "KenobiVoice")
  };

  const VERSION = "0.8.0";
  const MAX_STATE_BYTES = 64 * 1024 * 1024; // the whole progress: the conversation keeps the files attached to its messages
  const MAX_BACKUP_BYTES = 2 * MAX_STATE_BYTES; // the progress, the documents and the trash
  const MAX_BODY_BYTES = 16 * 1024 * 1024; // any other request
  const mebibytes = (bytes) => `${bytes >> 20} Mio`;
  // Same words as server.py.
  const STATE_TOO_BIG = `Ton parcours dépasse ${mebibytes(MAX_STATE_BYTES)} et ne s’enregistre plus. Supprime un cours dont tu n’as ` +
    "plus besoin : une copie part à la corbeille, et le reste s’enregistre.";
  const BODY_LIMITS = {
    "/api/state": [MAX_STATE_BYTES, STATE_TOO_BIG],
    "/api/backup": [MAX_BACKUP_BYTES, `Cette sauvegarde est trop lourde pour ce navigateur : ${mebibytes(MAX_BACKUP_BYTES)} au plus.`]
  };
  const TRASH_MAX = 20;
  const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/;
  const VOICE_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const PAIRING_RE = /^(\d{2,5})-([A-Za-z0-9_-]{16,128})$/;
  const PROVIDERS = Shared.settings.PROVIDERS;
  const PROVIDER_IDS = Object.assign(Object.create(null), Object.fromEntries(PROVIDERS.map((item) => [item.id, item])));
  const MISTRAL_VOICES = Shared.settings.MISTRAL_VOICES;
  const LOCAL_VOICES = Shared.settings.LOCAL_VOICES;
  const VOICE_ENGINES = Shared.settings.VOICE_ENGINES;
  const REASONING = Shared.settings.REASONING;
  const ELEVENLABS_MODEL = Shared.settings.ELEVENLABS_MODEL;
  const KNOWN_ERRORS = ["ApiError", "SettingsError", "StateValidationError", "CourseError", "ChatError", "ProviderError",
    "VoiceError", "VaultLocked", "VaultError", "StorageError"];
  const LOCKED_TEXT = "Clés verrouillées : déverrouille-les dans les réglages.";
  const DOWNLOAD_FAILED = "Le téléchargement a échoué : réessaie dans un instant.";

  let nativeFetch = null;
  let basePath = "/";
  const staticCache = new Map();

  // ── Errors ────────────────────────────────────────────────────────────────

  // `details` join the body of the answer, `headers` its headers.
  class ApiError extends Error {
    constructor(status, message, { details = {}, headers = {} } = {}) {
      super(message);
      this.name = "ApiError";
      Object.assign(this, { status, details, headers });
    }
  }

  class SettingsError extends Error {
    constructor(message) {
      super(message);
      this.name = "SettingsError";
      this.status = 400;
    }
  }

  // Same mapping as server.py `_handle_errors`: every known error keeps its status and its French message.
  function errorStatus(error) {
    if (!error) return 500;
    if (["StateValidationError", "SettingsError", "CourseError"].includes(error.name)) return 400;
    if (error.name === "VaultLocked") return 423;
    if (Number.isInteger(error.status) && error.status >= 400) return error.status;
    return 500;
  }

  function errorMessage(error) {
    return error && KNOWN_ERRORS.includes(error.name) ? error.message : "Erreur interne de Kenobi.";
  }

  // ── Responses ─────────────────────────────────────────────────────────────

  function json(status, value, headers = {}) {
    return new Response(JSON.stringify(value), {
      status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers }
    });
  }

  function text(body, type, headers = {}) {
    return new Response(body, { status: 200, headers: { "Content-Type": type, ...headers } });
  }

  function errorResponse(error) {
    return json(errorStatus(error), { error: errorMessage(error), ...error?.details }, error?.headers);
  }

  // An event stream from an async generator of [kind, data]. Closing the stream on the page side (abort) stops
  // the generator, which stops the model and the voice.
  function sse(start, signal) {
    const encoder = new TextEncoder();
    const local = new AbortController();
    let iterator = null;
    let closed = false;
    const stop = () => {
      if (closed) return;
      closed = true;
      local.abort();
      try { iterator?.return?.(); } catch { /* already finished */ }
    };
    const stream = new ReadableStream({
      start(controller) {
        if (signal) {
          if (signal.aborted) {
            stop();
            controller.error(new DOMException("Aborted", "AbortError"));
            return;
          }
          signal.addEventListener("abort", () => {
            stop();
            try { controller.error(new DOMException("Aborted", "AbortError")); } catch { /* closed */ }
          }, { once: true });
        }
        iterator = start(local.signal);
      },
      async pull(controller) {
        if (closed) return;
        try {
          const { value, done } = await iterator.next();
          if (closed) return;
          if (done) {
            closed = true;
            controller.close();
            return;
          }
          const [kind, data] = value;
          controller.enqueue(encoder.encode(`event: ${kind}\ndata: ${JSON.stringify(data ?? {})}\n\n`));
        } catch (error) {
          if (closed) return;
          closed = true;
          local.abort();
          if (!KNOWN_ERRORS.includes(error?.name)) {
            try { root.console?.error?.("Kenobi (version web) :", error); } catch { /* no console */ }
          }
          const message = errorMessage(error);
          controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ message, status: errorStatus(error) })}\n\n`));
          controller.close();
        }
      },
      cancel() { stop(); }
    });
    return new Response(stream, {
      status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" }
    });
  }

  // ── Static files of the application ───────────────────────────────────────

  function appUrl(path) {
    return new URL(path, root.document ? root.document.baseURI : `http://localhost${basePath}`).href;
  }

  async function staticText(path, { optional = false } = {}) {
    if (staticCache.has(path)) return staticCache.get(path);
    const response = await nativeFetch(appUrl(path), { cache: "no-cache" });
    if (!response.ok) {
      if (optional) return null;
      throw new ApiError(500, `Fichier de l’application introuvable : ${path}.`);
    }
    const value = await response.text();
    staticCache.set(path, value);
    return value;
  }

  async function defaultState() {
    return JSON.parse(await staticText("data/default-state.json"));
  }

  // The same, or null when the file cannot be read: a progress already saved opens and saves without it (state_store.py).
  const shippedPlan = () => defaultState().catch(() => null);

  // ── Settings (same rules as settings.py; secrets in the vault) ────────────

  // What Python does to a text: strip() leaves U+FEFF and takes U+0085, unlike trim(); a cut counts characters, so an
  // emoji is never cut in two.
  const strip = (value) => lazy.providers()._py.strip(value);
  const cut = (value, limit) => lazy.providers()._py.slice(value, limit);
  const cleanText = (value, limit) => cut(strip(String(value || "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")), limit);

  // The rules below are the ones of settings.py (tests/test_parity_settings.py compares them).
  // Blanks removed at the edges of a key or an address, pasted ones included (no-break space, U+0085, U+FEFF).
  const EDGE = /^[\x00-\x20\x7f-\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\x00-\x20\x7f-\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$/g;
  // A key is visible ASCII text: an HTTP header holds nothing else.
  const KEY_RE = /^[\x21-\x7e]{1,512}$/;
  // An API address: ASCII host or bracketed IPv6, optional port, visible ASCII path.
  const URL_RE = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::([0-9]{1,5}))?(\/[\x21-\x7e]*)?$/i;
  // Plain HTTP only reaches this computer: elsewhere the key would travel in the clear (and the CSP of index.html
  // only lists these two hosts: it cannot name an IPv6 address, so `::1` is out). The server calls the model itself
  // and also accepts its owner's network (settings.py): the one rule that differs between the two versions.
  const PLAIN_HTTP_HOSTS = ["localhost", "127.0.0.1"];

  function cleanKey(value) {
    const key = String(value || "").replace(EDGE, "");
    if (!key) return "";
    if (!KEY_RE.test(key)) throw new SettingsError("Clé d’API illisible : colle-la sans espace, retour à la ligne ni caractère accentué.");
    return key;
  }

  function normalizeBaseUrl(value) {
    const text = String(value || "").replace(EDGE, "").replace(/\/+$/, "");
    if (!text) return "";
    const head = text.split(/[?#]/, 1)[0];
    const found = URL_RE.exec(head);
    if (!found || (found[3] && !(Number(found[3]) > 0 && Number(found[3]) < 65536))) {
      throw new SettingsError("Adresse de l’API invalide : attendu http(s)://hôte[:port]/v1.");
    }
    if (head !== text || text.length > 200) throw new SettingsError("Adresse de l’API invalide : sans paramètres ni ancre.");
    if (found[1].toLowerCase() === "http" && !PLAIN_HTTP_HOSTS.includes(found[2].toLowerCase())) {
      throw new SettingsError("Adresse de l’API invalide : le HTTP simple n’est accepté que vers cet ordinateur " +
        "(localhost ou 127.0.0.1) ; pour un autre hôte, utilise https://.");
    }
    return text;
  }

  // Another speech server (not the paired bridge): the names of its models and of its voice. Empty: the bridge's names.
  const SERVER_NAMES = { sttModel: "", ttsModel: "", ttsVoice: "" };

  // `unconfirmed`: the address came with a backup file, and nothing goes there until the learner saves it (see isForeign).
  function defaults() {
    return {
      version: 1,
      learner: { name: "", about: "" },
      ai: { provider: "", baseUrl: "", model: "", reasoning: "none", unconfirmed: false },
      voice: {
        engine: "local",
        local: { voice: LOCAL_VOICES[0], url: "", ...SERVER_NAMES, unconfirmed: false },
        mistral: { voice: MISTRAL_VOICES[0][0] },
        elevenlabs: { voice: "", voiceName: "", model: ELEVENLABS_MODEL },
        swissNumbers: false,
        fillers: true
      }
    };
  }

  const isPlain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  // Only known settings, of the right type: a `null` or a list never replaces a group of settings (settings.py ignores them too).
  function merge(base, extra) {
    if (!isPlain(extra)) return base;
    for (const [key, value] of Object.entries(extra)) {
      if (!hasOwn(base, key)) continue;
      if (isPlain(base[key])) {
        if (isPlain(value)) merge(base[key], value);
      } else if (typeof value === typeof base[key]) base[key] = value;
    }
    return base;
  }

  async function loadSettings() {
    return merge(defaults(), await Store.get("settings"));
  }

  const SECRET = { ai: "ai", mistral: "voice:mistral", elevenlabs: "voice:elevenlabs", local: "voice:local" };
  const KEY_PATHS = { [SECRET.ai]: "ai.apiKey", [SECRET.mistral]: "voice.mistral.apiKey", [SECRET.elevenlabs]: "voice.elevenlabs.apiKey" };

  // A key is saved with the address it opens, and serves nowhere else. The tabs share the settings, not the keys kept « for
  // this visit only »: a provider chosen in one of them must not receive the key typed in another.
  const homeOf = (name) => `${name}:for`;
  const placeOf = (address) => address || "none";

  // A secret, or why it cannot be read; with an address, only the one saved for it.
  async function secret(name, address = null) {
    let value;
    let home;
    try {
      [value, home] = await Vault.read(address === null ? [name] : [name, homeOf(name)]);
    } catch (error) {
      if (error.name === "VaultLocked") return { value: "", locked: true, known: await Vault.has(name) };
      throw error;
    }
    if (value && address !== null && home !== placeOf(address)) {
      if (home) value = "";
      // Saved before keys had their address: each change of address forgot it until now, so it is this one's.
      else await Vault.change((all) => (all[name] && !all[homeOf(name)] ? { [homeOf(name)]: placeOf(address) } : {})).catch(() => {});
    }
    return { value, locked: false, known: false };
  }

  // A backup may come from someone else: the address that it brings for the model or the speech server would receive the
  // conversation or the voice. Unless it is on this computer, it waits for the learner to save it in the settings.
  const hostOf = (address) => address.split("/")[2] || ""; // host[:port] of an address that normalizeBaseUrl accepted
  const isForeign = (address) => Boolean(address) && !PLAIN_HTTP_HOSTS.includes(hostOf(address).replace(/:[0-9]+$/, "").toLowerCase());
  const unconfirmed = (what, address, advice) => new ApiError(409, `L’adresse du ${what} (${hostOf(address)}) vient d’une sauvegarde ` +
    `importée : ${advice}. Rien n’y est envoyé avant.`);
  const unconfirmedModel = (address) => unconfirmed("modèle", address, "vérifie-la, puis enregistre-la dans Réglages › Modèle d’IA");
  const unconfirmedVoice = (address) => unconfirmed("serveur vocal", address, "si c’est bien la tienne, saisis-la de nouveau dans Réglages › Voix");

  // The model config as providers.js expects it (settings.py Settings.ai()).
  async function aiConfig(data) {
    data = data || (await loadSettings());
    const ai = data.ai;
    const preset = PROVIDER_IDS[ai.provider];
    if (!preset) {
      return { provider: "", label: "", kind: "openai", baseUrl: "", model: "", apiKey: "", keySource: "",
        reasoning: "none", configured: false, keyless: false, locked: false, unconfirmed: false };
    }
    const base = preset.editableUrl ? (ai.baseUrl || preset.baseUrl) : preset.baseUrl;
    const { value, locked, known } = await secret(SECRET.ai, base);
    const keyless = Boolean(preset.keyless || preset.keyOptional);
    const hasKey = Boolean(value) || Boolean(locked && known);
    return {
      provider: preset.id, label: preset.label, kind: preset.kind, baseUrl: base || "", model: ai.model,
      apiKey: value, keySource: hasKey ? "saved" : "", reasoning: ai.reasoning, keyless, locked: Boolean(locked && known),
      configured: Boolean(base && ai.model && (hasKey || keyless)), unconfirmed: Boolean(preset.editableUrl && ai.unconfirmed)
    };
  }

  function parsePairing(code) {
    const match = PAIRING_RE.exec(String(code || "").trim());
    if (!match) return null;
    const port = Number(match[1]);
    return port > 0 && port < 65536 ? { url: `http://127.0.0.1:${port}`, token: match[2] } : null;
  }

  // The voice config as voice.js expects it (settings.py Settings.voice(), plus the local bridge).
  async function voiceConfig(data) {
    data = data || (await loadSettings());
    const voice = data.voice;
    const engine = VOICE_ENGINES.includes(voice.engine) ? voice.engine : "local";
    let mistralKey = (await secret(SECRET.mistral)).value;
    if (!mistralKey && data.ai.provider === "mistral") mistralKey = (await secret(SECRET.ai, PROVIDER_IDS.mistral.baseUrl)).value;
    const localSecret = (await secret(SECRET.local, voice.local.url)).value;
    const pairing = parsePairing(localSecret);
    return {
      engine,
      local: {
        voice: LOCAL_VOICES.includes(voice.local.voice) ? voice.local.voice : LOCAL_VOICES[0],
        url: pairing ? pairing.url : voice.local.url,
        token: pairing ? pairing.token : localSecret,
        bridge: Boolean(pairing),
        sttModel: voice.local.sttModel,
        ttsModel: voice.local.ttsModel,
        ttsVoice: voice.local.ttsVoice
      },
      mistral: { apiKey: mistralKey, voice: voice.mistral.voice || MISTRAL_VOICES[0][0] },
      elevenlabs: { apiKey: (await secret(SECRET.elevenlabs)).value, voice: voice.elevenlabs.voice,
        model: voice.elevenlabs.model || ELEVENLABS_MODEL },
      swissNumbers: Boolean(voice.swissNumbers),
      fillers: Boolean(voice.fillers)
    };
  }

  // What the vault holds for the voice, said without opening it: a locked key counts as saved, so the page never
  // calls a key that is only locked "missing".
  async function voiceKeys(data) {
    const own = await secret(SECRET.mistral);
    const model = data.ai.provider === "mistral" ? await secret(SECRET.ai, PROVIDER_IDS.mistral.baseUrl) : null;
    const eleven = await secret(SECRET.elevenlabs);
    const local = await secret(SECRET.local, data.voice.local.url);
    const saved = (item) => Boolean(item && (item.value || (item.locked && item.known)));
    return {
      mistral: saved(own) || saved(model),
      ownMistral: saved(own),
      elevenlabs: saved(eleven),
      // A pairing code makes a paired bridge; any other address is a speech server typed by hand. Locked, the code
      // cannot be read: the saved secret stands for it.
      paired: local.locked ? local.known : Boolean(parsePairing(local.value)),
      locked: [own, model, eleven, local].some((item) => item && item.locked && item.known)
    };
  }

  // Why the voice in use cannot serve yet, or null: its key is saved but locked, its address is not confirmed.
  async function voiceRefusal(data) {
    const engine = VOICE_ENGINES.includes(data.voice.engine) ? data.voice.engine : "local";
    const names = engine === "mistral" ? [SECRET.mistral, ...(data.ai.provider === "mistral" ? [SECRET.ai] : [])]
      : engine === "elevenlabs" ? [SECRET.elevenlabs] : [SECRET.local];
    for (const name of names) {
      const item = await secret(name);
      if (item.locked && item.known) return new Vault.VaultLocked();
    }
    return engine === "local" && data.voice.local.unconfirmed ? unconfirmedVoice(data.voice.local.url) : null;
  }

  // The voice settings and its state: a locked key is said to be locked, never "missing".
  async function voiceState(data) {
    data = data || (await loadSettings());
    const config = await voiceConfig(data);
    const status = await lazy.voice().status({ config });
    const refusal = await voiceRefusal(data);
    if (refusal) Object.assign(status, { ready: false, problem: refusal.name === "VaultLocked" ? LOCKED_TEXT : refusal.message });
    return { data, config, status };
  }

  // The keys first: a vault that refuses them (locked, no room, no encryption) leaves the settings as they were. The patch
  // is then applied to what is stored at that moment, in one step: what another tab has just changed stays.
  function updateSettings(patch) {
    return withLock("kenobi-settings", async () => {
      if (!isPlain(patch)) throw new SettingsError("Réglages illisibles.");
      const secrets = applyPatch(await loadSettings(), patch);
      if (Object.keys(secrets).length) await Vault.change(() => secrets);
      return Store.atomic(function* (kv) {
        const data = merge(defaults(), yield kv.get("settings"));
        applyPatch(data, patch);
        yield kv.put(data, "settings");
        return data;
      });
    });
  }

  // Checks a patch and applies it to `data`. Returns the secrets that change with it: {name: value}, empty to forget one.
  // `imported`: it comes from a backup file, not from the learner.
  function applyPatch(data, patch, imported = false) {
    const secrets = {};
    const keep = (name, value, address) => Object.assign(secrets, { [name]: value, [homeOf(name)]: value && placeOf(address) });
    if (patch.learner && typeof patch.learner === "object") {
      if ("name" in patch.learner) data.learner.name = cleanText(patch.learner.name, 40);
      if ("about" in patch.learner) data.learner.about = cleanText(patch.learner.about, 600);
    }
    if (patch.ai && typeof patch.ai === "object") {
      const current = data.ai;
      const next = patch.ai;
      const provider = String(("provider" in next ? next.provider : current.provider) || "");
      if (provider && !PROVIDER_IDS[provider]) throw new SettingsError("Fournisseur inconnu.");
      const preset = PROVIDER_IDS[provider] || {};
      // Another provider without an address takes its own, not the previous one's.
      const kept = provider === current.provider ? current.baseUrl : "";
      const base = preset.editableUrl
        ? (normalizeBaseUrl("baseUrl" in next ? next.baseUrl : kept) || preset.baseUrl || "")
        : (preset.baseUrl || "");
      const previousBase = current.baseUrl || PROVIDER_IDS[current.provider]?.baseUrl || "";
      // A key stays tied to the address it was given for: another provider or address forgets it.
      if (provider !== current.provider || base !== previousBase || next.clearKey) keep(SECRET.ai, "");
      if (next.apiKey) keep(SECRET.ai, cleanKey(next.apiKey), base);
      let model = strip(String(("model" in next ? next.model : current.model) || ""));
      if (provider !== current.provider && !("model" in next)) model = "";
      if (model && !MODEL_RE.test(model)) throw new SettingsError("Nom de modèle invalide.");
      const reasoning = String(("reasoning" in next ? next.reasoning : current.reasoning) || "none");
      if (!REASONING.includes(reasoning)) throw new SettingsError("Réglage de raisonnement inconnu.");
      const waits = imported && base !== previousBase ? Boolean(preset.editableUrl) && isForeign(base)
        : current.unconfirmed && provider === current.provider && (imported || !("baseUrl" in next));
      Object.assign(current, { provider, baseUrl: preset.editableUrl ? base : "", model, reasoning, unconfirmed: waits });
    }
    if (patch.voice && typeof patch.voice === "object") {
      const current = data.voice;
      const next = patch.voice;
      const engine = String(("engine" in next ? next.engine : current.engine) || "local");
      if (!VOICE_ENGINES.includes(engine)) throw new SettingsError("Moteur de voix inconnu.");
      current.engine = engine;
      for (const flag of ["swissNumbers", "fillers"]) if (flag in next) current[flag] = Boolean(next[flag]);
      const local = next.local && typeof next.local === "object" ? next.local : {};
      if ("voice" in local) {
        if (!LOCAL_VOICES.includes(local.voice)) throw new SettingsError("Voix locale inconnue.");
        current.local.voice = local.voice;
      }
      for (const [name, pattern, message] of [["sttModel", MODEL_RE, "Nom de modèle invalide."],
        ["ttsModel", MODEL_RE, "Nom de modèle invalide."], ["ttsVoice", VOICE_RE, "Identifiant de voix invalide."]]) {
        if (!(name in local)) continue;
        const value = String(local[name] || "").trim();
        if (value && !pattern.test(value)) throw new SettingsError(message);
        current.local[name] = value;
      }
      if (local.clear) {
        keep(SECRET.local, "");
        Object.assign(current.local, { url: "", ...SERVER_NAMES, unconfirmed: false });
      }
      if (local.code) {
        const pairing = parsePairing(local.code);
        if (!pairing) throw new SettingsError("Code du pont vocal illisible : colle le code affiché dans sa fenêtre.");
        keep(SECRET.local, String(local.code).trim(), pairing.url);
        Object.assign(current.local, { url: pairing.url, ...SERVER_NAMES, unconfirmed: false });
      } else if ("url" in local) {
        // Any speech server that speaks the OpenAI audio API (address ending in /v1 or the bridge root).
        current.local.url = normalizeBaseUrl(local.url);
        current.local.unconfirmed = imported && isForeign(current.local.url);
        keep(SECRET.local, local.token ? cleanKey(local.token) : "", current.local.url);
      }
      for (const name of ["mistral", "elevenlabs"]) {
        const part = next[name] && typeof next[name] === "object" ? next[name] : {};
        if (part.clearKey) secrets[SECRET[name]] = "";
        if (part.apiKey) secrets[SECRET[name]] = cleanKey(part.apiKey);
        if ("voice" in part) {
          const value = strip(String(part.voice || ""));
          if (value && !VOICE_RE.test(value)) throw new SettingsError("Identifiant de voix invalide.");
          current[name].voice = value;
        }
      }
      const eleven = next.elevenlabs && typeof next.elevenlabs === "object" ? next.elevenlabs : {};
      if ("voiceName" in eleven) current.elevenlabs.voiceName = cleanText(eleven.voiceName, 60);
      if ("model" in eleven) {
        const model = strip(String(eleven.model || "")) || ELEVENLABS_MODEL;
        if (!MODEL_RE.test(model)) throw new SettingsError("Modèle ElevenLabs invalide.");
        current.elevenlabs.model = model;
      }
    }
    return secrets;
  }

  async function publicSettings(data) {
    data = data || (await loadSettings());
    const ai = await aiConfig(data);
    const voice = await voiceConfig(data);
    const keys = await voiceKeys(data);
    return {
      mode: "browser",
      editable: true,
      vault: await Vault.status(),
      // Saved keys that cannot be read any more (the browser lost its key): a sorted list of dotted paths, as the hosted
      // version gives it. A merely locked vault is not a lost key: it says so in `vault.locked`.
      keyLost: (await Vault.lost()).filter((name) => KEY_PATHS[name]).map((name) => KEY_PATHS[name]).sort(),
      learner: { ...data.learner },
      ai: {
        provider: ai.provider, label: ai.label, baseUrl: ai.baseUrl, model: ai.model, reasoning: ai.reasoning,
        hasKey: Boolean(ai.keySource), keySource: ai.keySource, configured: ai.configured, locked: ai.locked,
        unconfirmed: ai.unconfirmed
      },
      voice: {
        engine: voice.engine,
        locked: keys.locked,
        local: { voice: voice.local.voice, url: voice.local.url, paired: keys.paired, bridge: voice.local.bridge,
          sttModel: voice.local.sttModel, ttsModel: voice.local.ttsModel, ttsVoice: voice.local.ttsVoice,
          unconfirmed: data.voice.local.unconfirmed },
        mistral: { hasKey: keys.mistral, ownKey: keys.ownMistral, voice: voice.mistral.voice },
        elevenlabs: { hasKey: keys.elevenlabs, voice: voice.elevenlabs.voice,
          voiceName: data.voice.elevenlabs.voiceName, model: voice.elevenlabs.model },
        swissNumbers: voice.swissNumbers,
        fillers: voice.fillers
      },
      providers: PROVIDERS.map((item) => ({
        id: item.id, label: item.label, baseUrl: item.baseUrl, keyUrl: item.keyUrl || "", keyless: Boolean(item.keyless),
        keyOptional: Boolean(item.keyOptional), editableUrl: Boolean(item.editableUrl), envKey: false
      })),
      mistralVoices: MISTRAL_VOICES.map(([id, label]) => ({ id, label })),
      localVoices: LOCAL_VOICES.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1) }))
    };
  }

  // ── State (same contract as server.py, with a version tag) ────────────────

  // The tag of a version is a print of what is saved, as state_tag in state_store.py: the same state saved again is no new
  // version for the other tabs. Two 32-bit sums and the length: Web Crypto is missing from a page served over plain HTTP.
  function stateTag(text) {
    let [a, b] = [0xdeadbeef, 0x41c6ce57];
    for (let index = 0; index < text.length; index += 1) {
      const unit = text.charCodeAt(index);
      a = Math.imul(a ^ unit, 2654435761);
      b = Math.imul(b ^ unit, 1597334677);
    }
    const hex = (sum) => (sum >>> 0).toString(16).padStart(8, "0");
    return `b-${text.length.toString(36)}-${hex(a)}${hex(b)}`;
  }

  // The courses of a stored state: the entries that are an object with an id (state_store.py `_courses`).
  const coursesOf = (state) => (Array.isArray(state?.courses) ? state.courses : [])
    .filter((course) => isPlain(course) && typeof course.id === "string");

  async function loadStateRecord() {
    let record = await Store.get("state");
    if (!record?.state) {
      const state = await defaultState();
      record = { state, tag: stateTag(JSON.stringify(state)) };
      try {
        record = await Store.atomic(function* (kv) {
          const stored = yield kv.get("state");
          if (stored?.state) return stored; // another tab came first
          yield kv.put(record, "state");
          return record;
        });
      } catch (error) {
        // No storage: the course is still shown; every save then fails and says why.
        if (error.name !== "StorageError") throw error;
      }
    }
    align(record.state, await shippedPlan());
    return record;
  }

  // A stored state as the page reads it: its shipped courses up to date, its odd fields put right.
  function align(state, plan) {
    const Memory = lazy.memory();
    try {
      Memory.syncBuiltinPlan(state, plan);
    } catch { /* an incomplete state is served as it is: validation will say what is wrong */ }
    Memory.offerBuiltinCourses(state, plan);
    Memory.migrateMemory(state);
  }

  // Size in UTF-8 bytes, what server.py counts (a string length counts UTF-16 units: accents would weigh half).
  const byteLength = (value) => new TextEncoder().encode(value).length;
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

  // JSON text with every escaped half of a UTF-16 pair replaced by U+FFFD, whole pairs kept (server.py
  // `_repair_surrogates`). Read escape by escape: « \\ud83d » is a backslash, then text.
  const HALF = /\\u[dD][89a-fA-F][0-9a-fA-F]{2}/;
  const ESCAPE = /\\(?:u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|(u[dD][89a-fA-F][0-9a-fA-F]{2})|[^])/g;
  const repairSurrogates = (text) => (HALF.test(text) ? text.replace(ESCAPE, (escape, half) => (half ? "\\ufffd" : escape)) : text);

  // One writer at a time, inside this page and, where the browser has Web Locks, across tabs. A page served over plain
  // HTTP has none: what must hold between tabs is one transaction of the store.
  const queues = new Map();

  function withLock(name, action) {
    const locks = root.navigator?.locks;
    if (locks?.request) return locks.request(name, action);
    const turn = (queues.get(name) || Promise.resolve()).then(action);
    queues.set(name, turn.catch(() => {}));
    return turn;
  }

  const withStateLock = (action) => withLock("kenobi-state", action);

  // A valid state as it is stored: its shipped courses up to date, its odd fields put right, with its tag (serialize_state
  // in state_store.py).
  function stateRecord(state, defaults) {
    const Memory = lazy.memory();
    Memory.syncBuiltinPlan(state, defaults);
    Memory.offerBuiltinCourses(state, defaults);
    Memory.migrateMemory(state);
    const text = JSON.stringify(state);
    if (byteLength(text) > MAX_STATE_BYTES) throw new ApiError(413, STATE_TOO_BIG);
    return { state, tag: stateTag(text) };
  }

  // The check of the version, the state, the trash and the documents are one step: another tab writes before or after it,
  // and what cannot be written changes nothing.
  async function saveState(state, expectedTag) {
    lazy.memory().validateState(state);
    const defaults = await shippedPlan();
    return withStateLock(() => Store.atomic(function* (kv) {
      const previous = yield kv.get("state");
      if (expectedTag && previous?.tag && previous.tag !== expectedTag) {
        throw new ApiError(409, "L’état a changé ailleurs (appel, autre onglet) : la page le relit.",
          { details: { conflict: true, tag: previous.tag } });
      }
      // A page opened before the state kept this list does not send it back: the stored one stands, or a shipped course
      // that this page has just removed would come back.
      const offered = previous?.state?.builtinCourses;
      if (!hasOwn(state, "builtinCourses") && Array.isArray(offered)) state.builtinCourses = offered;
      const record = stateRecord(state, defaults);
      const kept = new Set(state.courses.map((course) => course.id));
      yield* discard(kv, coursesOf(previous?.state).filter((course) => !kept.has(course.id)));
      yield kv.put(record, "state");
      return record.tag;
    }));
  }

  // The trash with what is added after it: TRASH_MAX courses, or all those of `first` when they are more.
  const fillTrash = (first, then) => [...first, ...then].slice(0, Math.max(TRASH_MAX, first.length));

  // Courses that leave the state go to the trash with their document, ahead of those already there.
  function* discard(kv, courses) {
    if (!courses.length) return;
    const removedAt = new Date().toISOString();
    const entries = [];
    for (const course of courses) {
      entries.unshift({ removedAt, course, document: (yield kv.get(`doc:${course.id}`)) || null });
      yield kv.delete(`doc:${course.id}`);
    }
    yield kv.put(fillTrash(entries, (yield kv.get("trash")) || []), "trash");
  }

  async function courseDocument(courseId) {
    if (!lazy.memory().COURSE_ID_RE.test(String(courseId || ""))) return null;
    const own = await Store.get(`doc:${courseId}`);
    if (typeof own === "string") return own;
    return staticText(`data/plan-formation-${courseId}.md`, { optional: true });
  }

  async function documentForSession(state, sessionId) {
    const [course] = lazy.tutor().findSession(state, sessionId);
    return course ? courseDocument(course.id) : null;
  }

  // ── Routes ────────────────────────────────────────────────────────────────

  const pathOf = (url) => `/${new URL(url).pathname.slice(basePath.length)}`;

  function checkSize(path, size) {
    const [limit, message] = BODY_LIMITS[path] || [MAX_BODY_BYTES, `Le corps de la requête ne doit pas dépasser ${mebibytes(MAX_BODY_BYTES)}.`];
    if (size > limit) throw new ApiError(413, message);
  }

  // What a body weighs, as far as it can be told without reading it: a text weighs one byte per character at least.
  const knownSize = (body) => (typeof body === "string" ? body.length : body?.size ?? body?.byteLength ?? 0);

  // Like server.py `_read_json_body`: limited in bytes, strict UTF-8, and an object unless the route says otherwise.
  async function readJson(request, { object = true } = {}) {
    const type = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") throw new ApiError(415, "Content-Type application/json requis.");
    const bytes = new Uint8Array(await request.arrayBuffer());
    checkSize(pathOf(request.url), bytes.length);
    let value;
    try {
      value = JSON.parse(repairSurrogates(utf8.decode(bytes)));
    } catch {
      throw new ApiError(400, "Corps JSON invalide.");
    }
    if (object && (value === null || typeof value !== "object" || Array.isArray(value))) {
      throw new ApiError(400, "Un objet JSON est attendu.");
    }
    return value;
  }

  // `agent.problem` is the last error of the model, which tutor.js keeps (tutor.py `_remember`): typing errors
  // (empty message, incomplete setting) are not counted.
  async function health() {
    const ai = await aiConfig();
    const agent = lazy.tutor().status(ai);
    if (ai.configured && (ai.locked || ai.unconfirmed)) {
      agent.problem = ai.locked ? LOCKED_TEXT : unconfirmedModel(ai.baseUrl).message;
      agent.detail = agent.problem;
    }
    return { status: "ok", version: VERSION, mode: "browser", agent };
  }

  async function requireAi() {
    const ai = await aiConfig();
    if (ai.locked && ai.configured) throw new Vault.VaultLocked();
    if (ai.unconfirmed && ai.configured) throw unconfirmedModel(ai.baseUrl);
    return ai;
  }

  function learnerOf(data) {
    return { name: data.learner.name, about: data.learner.about };
  }

  function voiceTerms(state, courseId, name) {
    const Tutor = lazy.tutor();
    const wanted = courseId || state.activeCourseId; // on the home page, the course he is taking: see server.py
    const course = (state.courses || []).find((item) => item && item.id === wanted) || null;
    const terms = ["Kenobi"];
    if (strip(name)) terms.push(strip(name).split(new RegExp(`[${lazy.providers()._py.WS}]`, "u"))[0]);
    if (course) terms.push(...(Shared.voiceTerms[Tutor.courseTools(course).language] || []));
    return terms;
  }

  async function chatStream(request) {
    const payload = await readJson(request);
    const { state } = await loadStateRecord();
    const data = await loadSettings();
    const ai = await requireAi();
    const documentText = await documentForSession(state, String(payload.sessionId || ""));
    return sse((signal) => lazy.tutor().streamReply(state, payload, { ai, learner: learnerOf(data), signal, documentText }),
      request.signal);
  }

  async function chatOnce(request) {
    const payload = await readJson(request);
    const { state } = await loadStateRecord();
    const data = await loadSettings();
    const ai = await requireAi();
    const documentText = await documentForSession(state, String(payload.sessionId || ""));
    return json(200, await lazy.tutor().chat(state, payload, { ai, learner: learnerOf(data), signal: request.signal, documentText }));
  }

  async function listModels(request) {
    const payload = await readJson(request);
    const wanted = payload.ai && typeof payload.ai === "object" ? payload.ai : {};
    const preset = PROVIDER_IDS[String(wanted.provider || "")];
    if (!preset) throw new ApiError(400, "Fournisseur inconnu.");
    const data = await loadSettings();
    const base = preset.editableUrl ? (normalizeBaseUrl(wanted.baseUrl) || preset.baseUrl) : preset.baseUrl;
    let key = cleanKey(wanted.apiKey);
    if (!key && data.ai.provider === preset.id && (data.ai.baseUrl || preset.baseUrl) === base) {
      const saved = await secret(SECRET.ai, base);
      // A saved key that is only locked is not an absent key: nothing goes out without it.
      if (saved.locked && saved.known) throw new Vault.VaultLocked();
      key = saved.value;
    }
    if (!base) throw new ApiError(400, "Adresse de l’API manquante.");
    if (!key && !(preset.keyless || preset.keyOptional)) throw new ApiError(400, "Colle d’abord la clé d’API.");
    const config = { kind: preset.kind, label: preset.label, baseUrl: base, apiKey: key, model: "" };
    return json(200, { models: await lazy.providers().listModels(config) }, { "Cache-Control": "no-store" });
  }

  async function testModel(request) {
    await readJson(request);
    const ai = await requireAi();
    return json(200, await lazy.tutor().testConnection(ai), { "Cache-Control": "no-store" });
  }

  // The ids a new course cannot take: those of the state, of the trash, and of the other documents kept by an import (a
  // course joins the state when the page saves it). The same document finds its place back. As server.py `_taken_course_ids`.
  function* takenIds(kv, document) {
    const taken = new Set(coursesOf((yield kv.get("state"))?.state).map((course) => course.id));
    for (const item of (yield kv.get("trash")) || []) if (item?.course?.id) taken.add(item.course.id);
    for (const key of yield kv.getAllKeys()) {
      if (String(key).startsWith("doc:") && (yield kv.get(key)) !== document) taken.add(key.slice(4));
    }
    return taken;
  }

  // The id of a new course, or the first free one after it (courses._unique, 24 characters at most).
  function freeId(id, taken) {
    let free = id;
    for (let number = 2; taken.has(free); number += 1) {
      const suffix = `-${number}`;
      free = id.slice(0, 24 - suffix.length).replace(/^-+|-+$/g, "") + suffix;
    }
    return free;
  }

  async function importCourse(request) {
    const payload = await readJson(request);
    const Courses = lazy.courses();
    const filename = cut(String(payload.filename || "cours.md"), 120);
    const textValue = Courses.checkDocument(payload.markdown);
    const { state } = await loadStateRecord();
    const existing = (await Store.atomic((kv) => takenIds(kv, textValue), "readonly")) || coursesOf(state).map((course) => course.id);
    const ai = payload.useAi === false ? null : await requireAi();
    const usable = ai && ai.configured ? ai : null;
    return sse(async function* (signal) {
      yield ["progress", { stage: usable ? "analysis" : "outline", chars: [...textValue].length, model: usable ? usable.model : "" }];
      const reports = [];
      let last = 0;
      let over = false;
      let wake = () => {};
      const analysis = Courses.importCourse(textValue, filename, {
        ai: usable, existingIds: [...existing], signal,
        onProgress: (received) => {
          const now = Date.now();
          if (now - last <= 400) return;
          last = now;
          reports.push(received);
          wake();
        }
      });
      analysis.catch(() => {}).then(() => { over = true; wake(); });
      while (!over || reports.length) {
        if (reports.length) yield ["progress", { stage: "analysis", received: reports.shift() }];
        else await new Promise((resolve) => { wake = resolve; });
      }
      let course;
      let notice;
      try {
        [course, notice] = await analysis;
      } catch (error) {
        if (error.name === "CourseError" || error.name === "ProviderError") throw new ApiError(400, error.message);
        throw error;
      }
      course.id = await withStateLock(() => Store.atomic(function* (kv) {
        // Again: an analysis lasts, and another import may have taken the id meanwhile.
        const id = freeId(course.id, yield* takenIds(kv, textValue));
        yield kv.put(textValue, `doc:${id}`);
        return id;
      }));
      yield ["done", { course, notice }];
    }, request.signal);
  }

  // A course document written by the plugged model from what the learner wants (courses.write_course).
  async function writeCourse(request) {
    const payload = await readJson(request);
    const Courses = lazy.courses();
    const wish = Courses.checkWish(payload.wish);
    const ai = await requireAi();
    if (!ai.configured) throw new ApiError(409, "Branche d’abord un modèle d’IA dans les réglages : c’est lui qui écrit le cours.");
    return sse((signal) => Courses.writeCourse(wish, ai, { signal }), request.signal);
  }

  function courseIdParam(url) {
    const courseId = url.searchParams.get("courseId") || "";
    if (!courseId) throw new ApiError(400, "Le paramètre courseId est requis.");
    if (!lazy.memory().COURSE_ID_RE.test(courseId)) throw new ApiError(400, "courseId ne peut contenir que a-z, 0-9 et -.");
    return courseId;
  }

  async function memoryMarkdown(request, url) {
    const courseId = courseIdParam(url);
    const { state } = await loadStateRecord();
    const course = (state.courses || []).find((item) => item.id === courseId);
    if (!course) throw new ApiError(404, "MEMORY.md introuvable pour ce cours.");
    const headers = url.searchParams.get("download") === "1" ? { "Content-Disposition": `attachment; filename="${courseId}-MEMORY.md"` } : {};
    return text(lazy.memory().renderCourseMemory(state, course), "text/markdown; charset=utf-8", headers);
  }

  async function courseSource(request, url) {
    const courseId = courseIdParam(url);
    const value = await courseDocument(courseId);
    if (value == null) throw new ApiError(404, "Ce cours n’a pas de document Markdown.");
    if (url.searchParams.get("download") !== "1") return text(value, "text/plain; charset=utf-8"); // a tab shows it
    return text(value, "text/markdown; charset=utf-8", { "Content-Disposition": `attachment; filename="${courseId}.md"` });
  }

  // Voice and call

  async function voiceStatus() {
    return json(200, (await voiceState()).status, { "Cache-Control": "no-store" });
  }

  async function voiceTest(request) {
    await readJson(request);
    const data = await loadSettings();
    const refusal = await voiceRefusal(data);
    if (refusal) throw refusal;
    return json(200, await lazy.voice().test({ config: await voiceConfig(data) }), { "Cache-Control": "no-store" });
  }

  async function elevenVoices(request) {
    const payload = await readJson(request);
    let key = cut(strip(String(payload.apiKey || "")), 512);
    if (!key) {
      const saved = await secret(SECRET.elevenlabs);
      if (saved.locked && saved.known) throw new Vault.VaultLocked();
      key = saved.value;
    }
    if (!key) throw new ApiError(400, "Clé ElevenLabs manquante.");
    return json(200, { voices: await lazy.voice().elevenLabsVoices(key) }, { "Cache-Control": "no-store" });
  }

  async function callPhrases(request) {
    await readJson(request);
    const Voice = lazy.voice();
    const { data, config, status } = await voiceState();
    const phrases = status.ready ? await Voice.phrases({ config, name: data.learner.name }) : { greetings: [], fillers: [] };
    return json(200, { ...phrases, delayMs: status.fillerDelayMs, ready: status.ready, problem: status.problem,
      engine: status.label }, { "Cache-Control": "no-store" });
  }

  // What Kenobi says when he picks up, for the place the learner is at, already said in the chosen voice.
  async function callGreeting(request) {
    const payload = await readJson(request);
    const { state } = await loadStateRecord();
    const data = await loadSettings();
    const textValue = lazy.tutor().callGreeting(state, payload.place, learnerOf(data));
    const value = { text: textValue };
    const { config, status } = await voiceState(data);
    const Voice = lazy.voice();
    if (status.ready) {
      try {
        const { audio, mime } = await Voice.speak({ config, text: textValue });
        Object.assign(value, { audio: Voice.base64(audio), mime });
      } catch (error) {
        if (error?.name !== "VoiceError") throw error; // as server.py: only the voice failing is told, not a bug
        value.problem = errorMessage(error);
      }
    }
    return json(200, value, { "Cache-Control": "no-store" });
  }

  // A call turn, apart from the conversation: a recorded sentence (WAV in base64) or a text, where the learner is
  // and the exchanges of the call.
  async function callTurn(request) {
    const payload = await readJson(request);
    const Voice = lazy.voice();
    let audio = null;
    let textValue = null;
    if (payload.audio !== undefined && payload.audio !== null) {
      if (typeof payload.audio !== "string" || !payload.audio) throw new ApiError(400, "Enregistrement illisible.");
      if (payload.audio.length > Math.floor((Shared.voice.MAX_AUDIO + 2) / 3) * 4) throw new ApiError(413, "Enregistrement trop long.");
      audio = Voice.fromBase64(payload.audio);
      if (!audio) throw new ApiError(400, "Enregistrement illisible.");
      Voice.checkWav(audio); // refused with its own status, before the stream answers 200
    } else {
      textValue = strip(String(payload.text || ""));
      if (!textValue) throw new ApiError(400, "Message vide.");
    }
    const carry = audio ? cut(String(payload.carry || ""), 2000) : "";
    const { state } = await loadStateRecord();
    const Tutor = lazy.tutor();
    const place = Tutor.callPlace(state, payload.place);
    const { history, today } = payload;
    const data = await loadSettings();
    const ai = await requireAi();
    const refusal = await voiceRefusal(data);
    if (refusal) throw refusal;
    const config = await voiceConfig(data);
    const documentText = place.courseId ? await courseDocument(place.courseId) : null;
    const terms = voiceTerms(state, place.courseId, data.learner.name);
    return sse((signal) => Voice.turn({
      config, audio, text: textValue, carry, terms, signal,
      startReply: (heard, replySignal) => Tutor.streamCallReply(state, { message: heard, place, history, today },
        { ai, learner: learnerOf(data), signal: replySignal, documentText })
    }), request.signal);
  }

  // Terminal and voice bridges: the files to download carry this page's address, so the bridge lets it in.

  function terminalInfo() {
    return json(200, {
      available: false, reason: "remote", pairing: true, download: "api/terminal/pont",
      message: "Branche le terminal de cet ordinateur : télécharge le pont et lance-le."
    }, { "Cache-Control": "no-store" });
  }

  // The page of the app, path included (it may live in a sub-folder, e.g. on GitHub Pages): the bridges let its
  // origin in and open this address already paired.
  function pageAddress() {
    return root.document ? new URL(".", root.document.baseURI).href : "";
  }

  async function bridgeFile(source, filename) {
    const marker = 'EMBEDDED_KENOBI_URL = ""';
    const code = await staticText(source);
    if (code.split(marker).length !== 2) throw new ApiError(500, "Pont introuvable dans l’application.");
    // A function, so that a `$&` in the page's path is written as it is, not read as a replacement pattern.
    const body = code.replace(marker, () => `EMBEDDED_KENOBI_URL = ${JSON.stringify(pageAddress())}`);
    return text(body, "text/x-python; charset=utf-8", {
      "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store"
    });
  }

  // Backup of everything this browser keeps (never the keys): the state, the course documents, the trash and the settings.

  const pad = (number) => String(number).padStart(2, "0");
  // The learner's day, not the UTC one: a backup made at 00:30 in Geneva carries that day's date.
  const localDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

  async function exportData() {
    const { state: opened } = await loadStateRecord();
    // Read in one go: each course comes with its document, whatever another tab does meanwhile.
    const kept = (await Store.atomic(function* (kv) {
      const state = (yield kv.get("state"))?.state || opened;
      const documents = {};
      for (const { id } of coursesOf(state)) {
        const markdown = yield kv.get(`doc:${id}`);
        if (markdown) documents[id] = markdown;
      }
      return { state, documents, trash: (yield kv.get("trash")) || [], settings: yield kv.get("settings") };
    }, "readonly")) || { state: opened, documents: {}, trash: [] };
    align(kept.state, await shippedPlan());
    const { learner, ai, voice } = merge(defaults(), kept.settings);
    const value = {
      app: "kenobi", kind: "backup", version: 1, appVersion: VERSION, exportedAt: new Date().toISOString(),
      state: kept.state, documents: kept.documents, trash: kept.trash, settings: { learner, ai, voice }
    };
    const encode = (content) => new TextEncoder().encode(JSON.stringify(content, null, 2));
    let file = encode(value);
    // The import would refuse it: the courses thrown away are left out, the progress never is.
    if (file.length > MAX_BACKUP_BYTES) file = encode({ ...value, trash: [] });
    return text(file, "application/json; charset=utf-8", {
      "Content-Disposition": `attachment; filename="kenobi-sauvegarde-${localDate(new Date())}.json"`, "Cache-Control": "no-store"
    });
  }

  // The named settings of `source` that have the type of the default one (`null`, lists and the like are left out).
  const pick = (source, names, model) => Object.fromEntries(names
    .filter((name) => hasOwn(source, name) && typeof source[name] === typeof model[name]).map((name) => [name, source[name]]));
  const documentFits = (markdown) => typeof markdown === "string" && lazy.providers()._py.length(markdown) <= Shared.courses.MAX_DOCUMENT;

  // The removed courses of a backup, as the trash keeps them: {removedAt, course, document}.
  function cleanTrash(value) {
    const kept = [];
    for (const item of Array.isArray(value) ? value : []) {
      if (!isPlain(item) || !isPlain(item.course) || !lazy.memory().COURSE_ID_RE.test(String(item.course.id || ""))) continue;
      kept.push({ removedAt: cleanText(item.removedAt, 40), course: item.course, document: documentFits(item.document) ? item.document : null });
    }
    return kept;
  }

  // The settings once those of a backup have taken their place, and the secrets that change with them. They follow the
  // rules of the settings page: addresses checked, texts cut, and a saved key or token forgotten when its provider or
  // address changes (a backup file must never send a saved key somewhere else). A part that does not pass is left out.
  function settingsWith(file, current) {
    const saved = isPlain(file) ? file : {};
    const model = defaults();
    const parts = [];
    if (isPlain(saved.ai) && PROVIDER_IDS[saved.ai.provider]) parts.push({ ai: pick(saved.ai, ["provider", "baseUrl", "model", "reasoning"], model.ai) });
    if (isPlain(saved.voice)) {
      const group = (name) => (isPlain(saved.voice[name]) ? saved.voice[name] : {});
      const voice = {
        ...pick(saved.voice, ["engine", "swissNumbers", "fillers"], model.voice),
        local: pick(group("local"), ["voice"], model.voice.local),
        mistral: pick(group("mistral"), ["voice"], model.voice.mistral),
        elevenlabs: pick(group("elevenlabs"), ["voice", "voiceName", "model"], model.voice.elevenlabs)
      };
      // A bridge or speech server already set up stays, unless the backup names another address (its token goes with it).
      const url = typeof group("local").url === "string" ? group("local").url.trim().replace(/\/+$/, "") : "";
      if (url && url !== current.voice.local.url) voice.local.url = url;
      parts.push({ voice });
    }
    if (isPlain(saved.learner)) parts.push({ learner: pick(saved.learner, ["name", "about"], model.learner) });
    let data = current;
    const secrets = {};
    for (const part of parts) {
      const next = JSON.parse(JSON.stringify(data));
      try {
        Object.assign(secrets, applyPatch(next, part, true));
        data = next;
      } catch (error) {
        if (error.name !== "SettingsError") throw error;
      }
    }
    return { data, secrets };
  }

  // A shipped course that holds nothing of the learner yet: the application has it anyway.
  const untouched = (course) => !course.sessions?.length && !["facts", "profile", "skills", "journal"].some((key) => course.memory?.[key]?.length) &&
    !course.modules?.some((module) => module.lessons?.some((lesson) => lesson.status === "done"));

  // The state, the documents and the trash of a backup in place of those of this browser. What it changes goes to the
  // trash first, and the trash of the file comes after what this browser had thrown away.
  function* replaceState(kv, { record, documents, trash, shipped }) {
    const print = (course) => JSON.stringify({ ...course, updatedAt: "" });
    const incoming = new Map(record.state.courses.map((course) => [course.id, course]));
    const leaving = [];
    for (const course of coursesOf((yield kv.get("state"))?.state)) {
      const document = yield kv.get(`doc:${course.id}`);
      const same = incoming.has(course.id) && print(incoming.get(course.id)) === print(course) && document === documents[course.id];
      if (!same && (document || !shipped.has(course.id) || !untouched(course))) leaving.push(course);
    }
    yield* discard(kv, leaving);
    for (const id of incoming.keys()) yield hasOwn(documents, id) ? kv.put(documents[id], `doc:${id}`) : kv.delete(`doc:${id}`);
    const thrown = (yield kv.get("trash")) || [];
    const known = new Set(thrown.map((item) => `${item.removedAt} ${item.course?.id}`));
    const added = trash.filter((item) => !known.has(`${item.removedAt} ${item.course.id}`));
    if (added.length) yield kv.put(fillTrash(thrown, added), "trash");
    yield kv.put(record, "state");
  }

  // A backup file takes the place of what this browser keeps, in one step: a file, a vault or a storage that refuses it
  // leaves everything as it was. Its state passes the same rules as a save, under the same lock.
  async function importData(request) {
    const value = await readJson(request, { object: false });
    if (!value || value.app !== "kenobi" || value.kind !== "backup" || !value.state) {
      throw new ApiError(400, "Ce fichier n’est pas une sauvegarde de Kenobi.");
    }
    lazy.memory().validateState(value.state);
    const plan = await shippedPlan();
    const record = stateRecord(value.state, plan);
    const documents = Object.fromEntries(Object.entries(isPlain(value.documents) ? value.documents : {}).filter(([, markdown]) => documentFits(markdown)));
    const shipped = new Set(coursesOf(plan).map((course) => course.id));
    const forgets = (secrets) => Object.keys(secrets).length > 0;
    if (forgets(settingsWith(value.settings, await loadSettings()).secrets) && (await Vault.status()).locked) throw new Vault.VaultLocked();
    await withStateLock(() => withLock("kenobi-settings", async () => {
      const secrets = await Store.atomic(function* (kv) {
        yield* replaceState(kv, { record, documents, trash: cleanTrash(value.trash), shipped });
        const settings = settingsWith(value.settings, merge(defaults(), yield kv.get("settings")));
        yield kv.put(settings.data, "settings");
        return settings.secrets;
      });
      // The backup is there: a key that cannot be forgotten now still opens nothing but its own address.
      if (forgets(secrets)) await Vault.change(() => secrets).catch(() => {});
    }));
    return json(200, { ok: true, tag: record.tag, courses: record.state.courses.length });
  }

  async function vaultAction(request) {
    const payload = await readJson(request);
    const action = String(payload.action || "");
    if (action === "unlock") {
      if (!(await Vault.unlock(String(payload.passphrase || "")))) throw new ApiError(403, "Phrase secrète incorrecte.");
    } else if (action === "lock") await Vault.lock();
    else if (action === "mode") await Vault.setMode(String(payload.mode || ""), payload.passphrase);
    else if (action === "forget") await Vault.clearAll();
    else throw new ApiError(400, "Action inconnue.");
    return json(200, await publicSettings(), { "Cache-Control": "no-store" });
  }

  async function getState() {
    const record = await loadStateRecord();
    return json(200, record.state, { ETag: `"${record.tag}"`, "Cache-Control": "no-store" });
  }

  async function postState(request) {
    const expected = (request.headers.get("If-Match") || "").trim().replace(/^"+|"+$/g, "") || null;
    const tag = await saveState(await readJson(request), expected);
    return json(200, { ok: true, tag }, { ETag: `"${tag}"` });
  }

  async function postSettings(request) {
    const data = await updateSettings(await readJson(request));
    return json(200, await publicSettings(data), { "Cache-Control": "no-store" });
  }

  async function installVoice(request) {
    await readJson(request);
    throw new ApiError(501, "Dans la version web, la voix locale passe par le pont vocal : télécharge-le dans les réglages de la voix.");
  }

  // Each route gets the request and its address. tests/test_parity_routes.py compares these tables with those of server.py.
  const GET_ROUTES = {
    "/api/health": async () => json(200, await health(), { "Cache-Control": "no-store" }),
    "/api/state": getState,
    "/api/state/tag": async () => json(200, { tag: (await Store.get("state"))?.tag || null }, { "Cache-Control": "no-store" }),
    "/api/memory": memoryMarkdown,
    "/api/settings": async () => json(200, await publicSettings(), { "Cache-Control": "no-store" }),
    "/api/voice/status": voiceStatus,
    "/api/courses/template": () => text(Shared.courses.TEMPLATE, "text/markdown; charset=utf-8",
      { "Content-Disposition": 'attachment; filename="modele-de-cours.md"' }),
    "/api/courses/source": courseSource,
    "/api/terminal": terminalInfo,
    "/api/terminal/pont": () => bridgeFile("terminal_bridge.py", "kenobi-terminal.py"),
    "/api/voice/pont": () => bridgeFile("voice_bridge.py", "kenobi-voice.py"),
    "/api/backup": exportData
  };
  const POST_ROUTES = {
    "/api/state": postState,
    "/api/chat/stream": chatStream,
    "/api/chat": chatOnce,
    "/api/settings": postSettings,
    "/api/settings/models": listModels,
    "/api/settings/test": testModel,
    "/api/settings/vault": vaultAction,
    "/api/courses/import": importCourse,
    "/api/courses/write": writeCourse,
    "/api/voice/install": installVoice,
    "/api/voice/voices": elevenVoices,
    "/api/voice/test": voiceTest,
    "/api/call/phrases": callPhrases,
    "/api/call/greeting": callGreeting,
    "/api/call/turn": callTurn,
    "/api/backup": importData
  };

  // The route of a request, or the refusal of server.py: 405 with the ways to ask a path that exists, 404 for the others.
  function routeOf(method, path) {
    const route = method === "POST" ? POST_ROUTES[path] : ["GET", "HEAD"].includes(method) ? GET_ROUTES[path] : null;
    if (route) return route;
    const allowed = [...(GET_ROUTES[path] ? ["GET", "HEAD"] : []), ...(POST_ROUTES[path] ? ["POST"] : [])];
    if (!allowed.length) throw new ApiError(404, "Route API inconnue.");
    throw new ApiError(405, "Méthode HTTP non autorisée.", { headers: { Allow: allowed.join(", ") } });
  }

  async function handle(input, init) {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const response = await respond(method, url, input, init);
    return method === "HEAD" ? new Response(null, response) : response; // its headers alone
  }

  // Ends as fetch does: a request that the page gives up is over at once, whatever its route still does.
  async function respond(method, url, input, init) {
    const { abortable, abortError } = lazy.providers()._net;
    let request = null;
    try {
      const route = routeOf(method, pathOf(url));
      checkSize(pathOf(url), knownSize(init?.body)); // before the page copies it into a request
      request = input instanceof Request && !init ? input : new Request(input, init);
      if (request.signal.aborted) throw abortError();
      return await abortable(Promise.resolve(route(request, url)), request.signal);
    } catch (error) {
      if (request?.signal.aborted) throw abortError();
      if (!KNOWN_ERRORS.includes(error?.name)) {
        try { root.console?.error?.("Kenobi (version web) :", error); } catch { /* no console */ }
      }
      return errorResponse(error);
    }
  }

  function isApi(url) {
    const origin = root.location ? root.location.origin : url.origin;
    return url.origin === origin && url.pathname.startsWith(`${basePath}api/`);
  }

  // ── Installation in the page ──────────────────────────────────────────────

  // The document last opened in a tab, by address of its link.
  const opened = new Map();

  async function download(url, link) {
    const response = await handle(url.href, { method: "GET" });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || DOWNLOAD_FAILED);
    }
    const blob = await response.blob();
    const disposition = response.headers.get("Content-Disposition") || "";
    const match = /filename="([^"]+)"/.exec(disposition);
    if (link.hasAttribute("download") || match) {
      const anchor = root.document.createElement("a");
      anchor.href = URL.createObjectURL(blob);
      anchor.download = match ? match[1] : (link.getAttribute("download") || url.pathname.split("/").pop() || "kenobi.txt");
      root.document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
      return null;
    }
    // Shown in a new tab, which the learner may reload: this copy stays until the same document is opened again.
    const address = URL.createObjectURL(blob);
    if (opened.has(url.href)) URL.revokeObjectURL(opened.get(url.href));
    opened.set(url.href, address);
    return address;
  }

  // The left button, and the wheel that opens in a tab. « Open in a new tab » of the menu and an address typed by hand
  // cannot be answered here: they go to the static host, which has no such page.
  function interceptLinks() {
    const follow = (event) => {
      const link = event.target?.closest?.("a[href]");
      if (!link || event.defaultPrevented || event.button > 1) return;
      let url;
      try {
        url = new URL(link.getAttribute("href"), root.document.baseURI);
      } catch {
        return;
      }
      if (!isApi(url)) return;
      event.preventDefault();
      const tab = !link.hasAttribute("download") && link.target === "_blank" ? root.open("", "_blank") : null;
      download(url, link).then((blobUrl) => {
        if (blobUrl && tab) tab.location.href = blobUrl;
        else if (blobUrl) root.open(blobUrl, "_blank", "noopener");
      }).catch((error) => {
        tab?.close();
        // Only the sentences written above reach the learner; a browser error stays out of sight.
        root.dispatchEvent(new CustomEvent("kenobi:toast", { detail: error?.constructor === Error ? error.message : DOWNLOAD_FAILED }));
      });
    };
    root.document.addEventListener("click", follow, true);
    root.document.addEventListener("auxclick", follow, true);
  }

  function install() {
    if (nativeFetch) return true;
    nativeFetch = root.fetch.bind(root);
    root.__kenobiNativeFetch = nativeFetch;
    basePath = new URL(".", root.document.baseURI).pathname;
    root.fetch = (input, init) => {
      let url;
      try {
        url = new URL(input instanceof Request ? input.url : String(input), root.document.baseURI);
      } catch {
        return nativeFetch(input, init);
      }
      return isApi(url) ? handle(input instanceof Request ? input : url.href, init) : nativeFetch(input, init);
    };
    interceptLinks();
    Store.persistent();
    return true;
  }

  const enabled = !node && root.KENOBI_BACKEND === "browser";
  if (enabled) install();

  return {
    enabled,
    VERSION,
    install,
    handle,
    // Hooks for the Node tests: no page, an injected fetch and base path.
    _internals: {
      normalizeBaseUrl, cleanKey, parsePairing, updateSettings, publicSettings, aiConfig, voiceConfig, saveState,
      loadStateRecord, cleanText, withStateLock, repairSurrogates, checkSize, freeId, voiceTerms,
      routes: () => ({ GET: Object.keys(GET_ROUTES), POST: Object.keys(POST_ROUTES) }),
      setBasePath: (value) => { basePath = value; },
      setNativeFetch: (value) => { nativeFetch = value; root.__kenobiNativeFetch = value; }
    }
  };
});
