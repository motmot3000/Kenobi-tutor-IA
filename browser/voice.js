// Kenobi's voice in the browser: hearing (transcription) and speaking (synthesis) during a call. Port of voice.py.
// Engines: "mistral" (Voxtral) and "elevenlabs" by their APIs, and "local", a speech server on this computer that
// speaks the OpenAI audio API (Kenobi's voice bridge). The call turn follows voice.py: the sentence is transcribed,
// the model answers in a stream, each finished sentence is said while the rest is written, in order.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KenobiVoice = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  const node = typeof module === "object" && module.exports;
  const Shared = node ? require("./shared.js") : root.KenobiShared;
  const Providers = node ? require("./providers.js") : root.KenobiProviders;
  const Speech = node ? require("./speech.js") : root.KenobiSpeech;
  const Py = Providers._py;
  const Net = Providers._net;
  const V = Shared.voice;
  const { MAX_AUDIO, MAX_SECONDS, MIN_SECONDS, MAX_SPOKEN, FILLER_DELAY_MS, MISTRAL_API, MISTRAL_STT_MODEL, MISTRAL_TTS_MODEL,
    ELEVEN_API, ELEVEN_STT_MODEL, FILLERS, GREETINGS_NAMED, GREETINGS, TEST_SENTENCE } = V;
  const { LOCAL_VOICES } = Shared.settings;
  const MiB = 1024 * 1024;
  const LOCAL_TIMEOUT = 150000;
  const PCM_SUBFORMAT = [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

  // What speech recognitions write on noise or silence: never sent to the tutor (Python's re.I, \w and `$`).
  // Only whole typical phrases count: a real question that starts with one of these words goes to the tutor.
  const W = Py.WORD;
  const ci = Py.ignoreCase;
  const NOT_W = `[^${W}]`;
  const NOISE_TRANSCRIPTS = new RegExp(`^${NOT_W}*(${ci("sous-titr")}[${W}]*(?:${NOT_W}+${ci("réalis")}[${W}]*)?`
    + `(?:${NOT_W}+${ci("par")}${NOT_W}[^?\\n]{1,60}|${NOT_W}+${ci("st")}${NOT_W}*\\p{Nd}+|${NOT_W}+${ci("société")}${NOT_W}[^?\\n]{1,40})?`
    + `|${ci("merci d'avoir regardé")}(?:${NOT_W}+${ci("cette")}${NOT_W}+${ci("vidéo")})?`
    + `|${ci("abonnez-vous")}(?:${NOT_W}+${ci("à")}${NOT_W}+(?:${ci("la")}|${ci("ma")}|${ci("notre")})${NOT_W}+${ci("chaîne")})?`
    + `|${ci("amara.org")}|\\.{2,}|…|\\[[^\\n]*\\]|\\([^\\n]*\\))[^${W}?]*(?=\\n?$)`, "u");
  const SPEECH = new RegExp(`[${W.replace("_", "")}]`, "u");
  const CONTEXT_TERM = new RegExp(`^[${W}'’.-]{2,40}$`, "u");
  const NAME_UNSAFE = new RegExp(`[^${W}' -]`, "gu");

  // `message` says what went wrong to the learner, `code` ("auth", "credit"…) to the program.
  class VoiceError extends Error {
    constructor(message, status = 502, code = "") {
      super(message);
      this.name = "VoiceError";
      this.status = status;
      this.message = message;
      this.code = code;
    }
  }

  // The text holds no sound (a lone "…"): the piece is skipped, the rest of the reply is still said.
  const NOTHING_TO_SAY = "Rien à dire dans ce texte.";

  class NothingToSay extends VoiceError {
    constructor() {
      super(NOTHING_TO_SAY, 400);
    }
  }

  // Pause before the one new try of a piece (503, 504); a field, so that the tests do not wait for it.
  const timing = { retryMs: 500 };

  function pause(ms, signal) {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
      if (signal.aborted) done();
    });
  }

  const clock = root.performance && typeof root.performance.now === "function"
    ? () => root.performance.now() / 1000 : () => Date.now() / 1000;
  const round2 = (seconds) => Number(seconds.toFixed(2));

  function toBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (Array.isArray(value)) return Uint8Array.from(value);
    return null;
  }

  function base64(data) {
    const bytes = toBytes(data) || new Uint8Array(0);
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
  }

  // base64.b64decode(text, validate=True): only canonical base64, or null.
  function fromBase64(text) {
    if (typeof text !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) return null;
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  const isRiff = (bytes) => bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;

  // ── WAV check: the reading rules of Python's wave module ─────────────────

  class WavEOF extends Error {}
  class WavFormat extends Error {}

  function wavFile(bytes) {
    return {
      position: 0,
      read(size) {
        const out = bytes.subarray(this.position, Math.min(bytes.length, this.position + Math.max(0, size)));
        this.position += out.length;
        return out;
      },
      seek(position, whence = 0) {
        this.position = whence === 1 ? this.position + position : position;
      },
      tell() {
        return this.position;
      },
    };
  }

  // wave._Chunk: a RIFF chunk read through its parent, word-aligned.
  class WavChunk {
    constructor(file) {
      this.file = file;
      const name = file.read(4);
      if (name.length < 4) throw new WavEOF();
      this.name = String.fromCharCode(...name);
      const size = file.read(4);
      if (size.length < 4) throw new WavEOF();
      this.size = new DataView(size.buffer, size.byteOffset, 4).getUint32(0, true);
      this.done = 0;
      this.offset = file.tell();
    }

    read(size = -1) {
      if (this.done >= this.size) return new Uint8Array(0);
      if (size < 0 || size > this.size - this.done) size = this.size - this.done;
      const data = this.file.read(size);
      this.done += data.length;
      if (this.done === this.size && this.size % 2) this.done += this.file.read(1).length;
      return data;
    }

    tell() {
      return this.done;
    }

    seek(position, whence = 0) {
      if (whence === 1) position += this.done;
      else if (whence === 2) position += this.size;
      if (position < 0 || position > this.size) throw new WavFormat("seek out of the chunk");
      this.file.seek(this.offset + position, 0);
      this.done = position;
    }

    skip() {
      const step = this.size - this.done + (this.size % 2);
      this.file.seek(step, 1);
      this.done += step;
    }
  }

  function readFormat(chunk) {
    const head = chunk.read(14);
    if (head.length < 14) throw new WavEOF();
    const view = new DataView(head.buffer, head.byteOffset, 14);
    const format = view.getUint16(0, true);
    const channels = view.getUint16(2, true);
    const rate = view.getUint32(4, true);
    if (format !== 0x0001 && format !== 0xfffe) throw new WavFormat("unknown format");
    const bits = chunk.read(2);
    if (bits.length < 2) throw new WavEOF();
    const width = Math.floor((new DataView(bits.buffer, bits.byteOffset, 2).getUint16(0, true) + 7) / 8);
    if (format === 0xfffe) {
      if (chunk.read(8).length < 8) throw new WavEOF();
      const subformat = chunk.read(16);
      if (subformat.length < 16) throw new WavEOF();
      if (PCM_SUBFORMAT.some((byte, index) => subformat[index] !== byte)) throw new WavFormat("unknown extended format");
    }
    if (!width) throw new WavFormat("bad sample width");
    if (!channels) throw new WavFormat("bad # of channels");
    return { channels, rate, width };
  }

  function readWav(bytes) {
    const riff = new WavChunk(wavFile(bytes));
    if (riff.name !== "RIFF") throw new WavFormat("file does not start with RIFF id");
    if (String.fromCharCode(...riff.read(4)) !== "WAVE") throw new WavFormat("not a WAVE file");
    let format = null, frames = null;
    while (true) {
      let chunk;
      try {
        chunk = new WavChunk(riff);
      } catch (error) {
        if (error instanceof WavEOF) break;
        throw error;
      }
      if (chunk.name === "fmt ") {
        format = readFormat(chunk);
      } else if (chunk.name === "data") {
        if (!format) throw new WavFormat("data chunk before fmt chunk");
        frames = Math.floor(chunk.size / (format.channels * format.width));
        break;
      }
      chunk.skip();
    }
    if (!format || frames === null) throw new WavFormat("fmt chunk and/or data chunk missing");
    return { ...format, frames };
  }

  /** Length in seconds of a 16-bit WAV recording sent by the page, or VoiceError (same rules as check_wav). */
  function checkWav(audio) {
    const bytes = toBytes(audio);
    if (!bytes || !bytes.length || bytes.length > MAX_AUDIO) throw new VoiceError("Enregistrement vide ou trop volumineux.", 413);
    let wav;
    try {
      wav = readWav(bytes);
    } catch (error) {
      if (error instanceof WavEOF || error instanceof WavFormat) throw new VoiceError("Enregistrement audio illisible.", 400);
      throw error;
    }
    if (wav.width !== 2 || (wav.channels !== 1 && wav.channels !== 2)) throw new VoiceError("Format audio inattendu.", 400);
    if (!wav.rate) throw new VoiceError("Enregistrement audio illisible.", 400);
    const seconds = wav.frames / wav.rate;
    if (seconds > MAX_SECONDS) throw new VoiceError(`Phrase trop longue (${MAX_SECONDS} secondes au plus).`, 413);
    return seconds;
  }

  // ── HTTP ────────────────────────────────────────────────────────────────

  // What Kenobi's own voice bridge says in an error: {"error": {"message"}}, a fixed French text that never repeats the
  // request. "" if the body says nothing usable.
  async function bridgeText(response, timeout, signal) {
    try {
      const raw = await Net.readAtMost(response, 4097, Math.min(timeout, 5000), signal);
      if (raw.length > 4096) return "";
      const data = loadsBytes(raw);
      const error = Py.isDict(data) ? Py.get(data, "error") : null;
      const message = Py.isDict(error) ? Py.get(error, "message") : "";
      return typeof message === "string" ? Py.slice(Py.strip(message.replace(/[\u0000-\u001f\u007f]+/g, " ")), 300) : "";
    } catch (_error) {
      return "";
    }
  }

  function keyOf(key, service) {
    if (/[^\x21-\x7e]/u.test(key)) {  // no header can carry it: the request would fail as if the network was down
      throw new VoiceError(`Clé illisible pour ${service} : elle contient un caractère non permis. Retape-la dans les réglages de la voix.`,
        502, "auth");
    }
    return key;
  }

  // What ElevenLabs says of a 401 that is not about the key itself (`detail.code`, or the older `detail.status`).
  const NO_CREDIT = ["quota_exceeded", "insufficient_credits"];
  const NO_RIGHT = ["missing_permissions", "insufficient_permissions"];

  // Why the service refused, by its status and codes; never by its sentences, which may repeat the request.
  async function refusal(response, service, timeout, signal) {
    const status = response.status;
    let said = () => false;
    if (status === 401) {
      try {
        const detail = Py.get(loadsBytes(await Net.readAtMost(response, 4096, Math.min(timeout, 5000), signal)), "detail");
        said = (codes) => codes.includes(Py.get(detail, "code")) || codes.includes(Py.get(detail, "status"));
      } catch (_error) {
        // a body that never comes: the key it is
      }
    } else if (response.body) {
      response.body.cancel().catch(() => {});
    }
    if (status === 402 || said(NO_CREDIT)) {
      return new VoiceError(`Crédit épuisé chez ${service} : vérifie ton compte, ou change de voix dans les réglages.`, 502, "credit");
    }
    if (status === 403 || said(NO_RIGHT)) {
      return new VoiceError(`Accès refusé par ${service} : vérifie les droits de ta clé et ton abonnement.`, 502, "forbidden");
    }
    if (status === 401) return new VoiceError(`Clé refusée par ${service} : vérifie-la dans les réglages de la voix.`, 502, "auth");
    if (status === 429) return new VoiceError(`Limite ou crédit atteint chez ${service}.`, 503, "rate");
    return new VoiceError(`${service} a répondu par une erreur ${status}.`, 502, "upstream");
  }

  // Python's _send: size limit, short timeouts. `messages`: how a speech server of this computer says its errors.
  // Only `bridge` (Kenobi's own voice bridge) has its error message read from the body and shown as it is; a bridge
  // that is busy or restarting (503, 504) keeps that status, so that the call can ask again.
  async function send(url, init, { timeout, limit, service, messages = {}, bridge = false, signal = null, fetchImpl = null }) {
    const controller = new AbortController();
    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      controller.abort();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    let late = false;
    const interrupted = () => new VoiceError("Réponse interrompue.", 499);
    const unreachable = (error) => new VoiceError(late || error?.name === "TimeoutError" ? `${service} est injoignable (délai dépassé).`
      : messages.unreachable || `${service} est injoignable (erreur réseau).`, 503, "unreachable");
    const timer = setTimeout(() => {
      late = true;
      controller.abort();
    }, timeout);
    try {
      if (cancelled) throw interrupted();
      let response;
      try {
        // redirect "manual": a redirection would take the key to another host, it is never followed.
        const request = Net.fetcher(fetchImpl)(url, { ...init, redirect: "manual", signal: controller.signal });
        response = await Net.abortable(request, controller.signal);
      } catch (error) {
        throw cancelled ? interrupted() : unreachable(error);
      }
      clearTimeout(timer);
      if (!response.ok) {
        const code = response.status;
        const told = bridge && code !== 401 ? await bridgeText(response, timeout, controller.signal) : "";
        if (cancelled) throw interrupted();
        if (code === 400 && told === NOTHING_TO_SAY) throw new NothingToSay();
        if (told) throw new VoiceError(told, code === 503 || code === 504 ? code : 502);
        if (code === 0 || (code >= 300 && code < 400)) {  // 0: a browser hides the status of a redirection
          throw new VoiceError(`${service} répond par une redirection, que Kenobi ne suit pas pour protéger ta clé.`, 502, "redirect");
        }
        if (!messages.status) {
          const refused = await refusal(response, service, timeout, controller.signal);
          throw cancelled ? interrupted() : refused;
        }
        if (response.body) response.body.cancel().catch(() => {});
        if (code === 401 || code === 403) throw new VoiceError(messages.auth, 502, "auth");
        if (code === 429) throw new VoiceError(messages.rate, 503, "rate");
        throw new VoiceError(messages.status(code), bridge && (code === 503 || code === 504) ? code : 502, "upstream");
      }
      let raw;
      try {
        raw = await Net.readAtMost(response, limit + 1, timeout, controller.signal);
      } catch (error) {
        throw cancelled ? interrupted() : unreachable(error);
      }
      if (raw.length > limit) throw new VoiceError(messages.tooLarge || `Réponse de ${service} trop volumineuse.`);
      return raw;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      controller.abort();
    }
  }

  // json.loads(bytes): strict UTF-8 (a leading byte order mark is allowed), NaN and Infinity read.
  function loadsBytes(raw) {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch (_error) {
      return undefined;
    }
    return Py.loads(text);
  }

  function form(fields, audio) {
    const body = new FormData();
    for (const [name, value] of fields) body.append(name, value);
    body.append("file", new Blob([toBytes(audio) || new Uint8Array(0)], { type: "audio/wav" }), "voix.wav");
    return body;
  }

  // urllib.parse.quote(text, safe=""): only letters, digits and _.-~ stay as they are.
  function quote(text) {
    return encodeURIComponent(text).replace(/[!'()*]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  }

  function transcriptOf(raw, unreadable) {
    const data = loadsBytes(raw);
    if (!Py.isDict(data)) throw new VoiceError(unreadable);
    const text = Py.get(data, "text");
    return typeof text === "string" ? Py.strip(text) : "";
  }

  // ── Local voice: the speech server of this computer (OpenAI audio API) ───

  // fetch does not tell an unreachable bridge from one that refuses this page's address (no CORS header): both are said.
  const BRIDGE_MESSAGES = {
    auth: "Code refusé par le pont vocal : recolle le code affiché dans sa fenêtre.",
    unreachable: "Le pont vocal de cet ordinateur est injoignable, ou il refuse cette adresse de Kenobi : "
      + "vérifie qu’il est lancé, ou relance-le avec --kenobi suivi de l’adresse de cette page.",
    rate: "Le pont vocal est occupé : réessaie dans un instant.",
    status: (code) => `Le pont vocal a répondu par une erreur ${code}.`,
    tooLarge: "Réponse du pont vocal trop volumineuse.",
  };

  // Another server that speaks the OpenAI audio API (Speaches, LocalAI…): its messages name the server.
  const SERVER_MESSAGES = {
    auth: "Clé refusée par le serveur vocal : vérifie-la dans les réglages de la voix.",
    unreachable: "Le serveur vocal est injoignable, ou il refuse cette adresse de Kenobi : "
      + "vérifie qu’il est lancé et qu’il autorise cette page.",
    rate: "Le serveur vocal est occupé ou limité : réessaie dans un instant.",
    status: (code) => `Le serveur vocal a répondu par une erreur ${code}.`,
    tooLarge: "Réponse du serveur vocal trop volumineuse.",
  };

  function bridgeUrl(url) {
    let text = String(url || "").trim().replace(/\/+$/, "").replace(/\/v1$/, "");
    if (text && !/^https?:\/\//i.test(text)) text = "http://" + text;
    return text;
  }

  // `bridge` is false for another server: its models are named in the settings (the bridge's are "whisper" and "piper").
  class LocalVoice {
    constructor({ url = "", token = "", voice = "", fetchImpl = null, bridge = true, sttModel = "", ttsModel = "" } = {}) {
      this.name = "local";
      this.label = "Voix locale";
      this.url = bridgeUrl(url);
      this.token = String(token || "").trim();
      this.voice = voice || "";
      this.fetchImpl = fetchImpl;
      this.bridge = bridge !== false;
      this.sttModel = String(sttModel || "").trim() || "whisper";
      this.ttsModel = String(ttsModel || "").trim() || "piper";
    }

    request(limit, signal) {
      return { timeout: LOCAL_TIMEOUT, limit, service: this.bridge ? "Le pont vocal" : "Le serveur vocal",
        messages: this.bridge ? BRIDGE_MESSAGES : SERVER_MESSAGES, bridge: this.bridge, signal, fetchImpl: this.fetchImpl };
    }

    problem() {
      if (this.url) return null;
      return "La voix locale n’est pas branchée : lance le pont vocal de Kenobi sur ton ordinateur, puis colle son code dans les réglages de la voix.";
    }

    headers(json) {
      const headers = {};
      if (json) headers["Content-Type"] = "application/json";
      if (this.token) headers.Authorization = "Bearer " + this.token;
      return headers;
    }

    async transcribe(audio, terms = [], { signal = null } = {}) {
      const words = Array.from(terms || []);
      // Whisper follows a piece of sentence better than a dry list: the course words are given in context.
      const prompt = words.length ? Py.slice("Séance de tutorat en informatique. Vocabulaire : " + words.join(", ") + ".", 380) : "";
      const fields = [["model", this.sttModel], ["language", "fr"]];
      if (prompt) fields.push(["prompt", prompt]);
      const raw = await send(this.url + "/v1/audio/transcriptions",
        { method: "POST", headers: this.headers(false), body: form(fields, audio) }, this.request(65536, signal));
      const data = loadsBytes(raw);
      if (!Py.isDict(data)) {
        throw new VoiceError(this.bridge ? "Transcription locale impossible."
          : "Le serveur vocal n’a pas rendu de texte : vérifie le nom du modèle de transcription.");
      }
      const text = Py.get(data, "text");
      return Py.strip(Py.str(Py.truthy(text) ? text : ""));
    }

    async speak(text, voice = null, { signal = null } = {}) {
      let speaker = voice || this.voice || LOCAL_VOICES[0];
      // An unknown name gives the default voice, as in voice.py: the bridge would refuse it. Another server has its own names.
      if (this.bridge && !LOCAL_VOICES.includes(speaker)) speaker = LOCAL_VOICES[0];
      const payload = { model: this.ttsModel, input: Py.slice(String(text), MAX_SPOKEN), voice: speaker, response_format: "wav" };
      const audio = await send(this.url + "/v1/audio/speech",
        { method: "POST", headers: this.headers(true), body: JSON.stringify(payload) }, this.request(64 * MiB, signal));
      if (audio.length < 44 || !isRiff(audio)) {
        throw new VoiceError(this.bridge ? "Synthèse locale impossible."
          : "Le serveur vocal n’a pas rendu un son WAV : vérifie le nom du modèle et de la voix de synthèse.");
      }
      return { audio, mime: "audio/wav" };
    }
  }

  // What the bridge shows, in its window and in the link that opens Kenobi: a one-time code. Before its version 1.1, it
  // showed its token.
  const ONE_TIME_CODE = /^(\d{2,5})[-\s]+([a-z\d]{4})[-\s]*([a-z\d]{4})$/i;
  const BRIDGE_TOKEN = /^\d{2,5}-[\w-]{16,128}$/;

  /** "<port>-<token>", to save, for a code of the bridge: a one-time code is given to the bridge, which answers with its
   *  token; the token of an older bridge is taken as it is. */
  async function redeemCode(code, { signal = null, fetchImpl = null } = {}) {
    const text = String(code || "").trim();
    if (BRIDGE_TOKEN.test(text)) return text;
    const found = ONE_TIME_CODE.exec(text);
    if (!found) throw new VoiceError("Code du pont vocal illisible : colle le code affiché dans sa fenêtre, par exemple 8196-K7QF-2MXD.", 400);
    const raw = await send(`http://127.0.0.1:${found[1]}/pair`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: (found[2] + found[3]).toUpperCase() }) },
      new LocalVoice({ fetchImpl }).request(4096, signal));
    const data = loadsBytes(raw);
    const pairing = `${found[1]}-${Py.isDict(data) ? Py.get(data, "token") : ""}`;
    if (!BRIDGE_TOKEN.test(pairing)) throw new VoiceError("Réponse du pont vocal illisible.");
    return pairing;
  }

  // ── Voxtral (Mistral) ───────────────────────────────────────────────────

  class MistralVoice {
    constructor(key, voice, { fetchImpl = null } = {}) {
      this.name = "mistral";
      this.label = "Voxtral (Mistral)";
      this.key = key;
      this.voice = voice;
      this.fetchImpl = fetchImpl;
    }

    problem() {
      return this.key ? null : "Voix Voxtral : il manque la clé d’API Mistral dans les réglages de la voix.";
    }

    headers(headers) {
      return { ...headers, Authorization: "Bearer " + keyOf(this.key, "Mistral") };
    }

    async transcribe(audio, terms = [], { signal = null } = {}) {
      const fields = [["model", MISTRAL_STT_MODEL], ["language", "fr"]];
      for (const term of Array.from(terms || []).slice(0, 24)) {
        if (typeof term === "string" && CONTEXT_TERM.test(term)) fields.push(["context_bias", term]);
      }
      const raw = await send(MISTRAL_API + "/audio/transcriptions",
        { method: "POST", headers: this.headers({}), body: form(fields, audio) },
        { timeout: 60000, limit: 65536, service: "Mistral", signal, fetchImpl: this.fetchImpl });
      return transcriptOf(raw, "Réponse de transcription Voxtral illisible.");
    }

    async speak(text, voice = null, { signal = null } = {}) {
      const payload = { model: MISTRAL_TTS_MODEL, input: Py.slice(String(text), MAX_SPOKEN), voice_id: voice || this.voice,
        response_format: "wav" };
      const raw = await send(MISTRAL_API + "/audio/speech",
        { method: "POST", headers: this.headers({ "Content-Type": "application/json" }),
          body: JSON.stringify(payload) },
        { timeout: 60000, limit: 64 * MiB, service: "Mistral", signal, fetchImpl: this.fetchImpl });
      const data = loadsBytes(raw);
      const audio = Py.isDict(data) ? fromBase64(Py.has(data, "audio_data") ? data.audio_data : "") : null;
      if (!audio) throw new VoiceError("Réponse de synthèse Voxtral illisible.");
      if (audio.length < 44 || !isRiff(audio)) throw new VoiceError("Audio Voxtral invalide.");
      return { audio, mime: "audio/wav" };
    }
  }

  // ── ElevenLabs ──────────────────────────────────────────────────────────

  class ElevenLabsVoice {
    constructor(key, voice, model, { fetchImpl = null } = {}) {
      this.name = "elevenlabs";
      this.label = "ElevenLabs";
      this.key = key;
      this.voice = voice;
      this.model = model;
      this.fetchImpl = fetchImpl;
    }

    problem() {
      if (!this.key) return "Voix ElevenLabs : il manque la clé d’API dans les réglages de la voix.";
      if (!this.voice) return "Voix ElevenLabs : choisis une voix dans les réglages.";
      return null;
    }

    headers(headers) {
      return { ...headers, "xi-api-key": keyOf(this.key, "ElevenLabs") };
    }

    async transcribe(audio, terms = [], { signal = null } = {}) {
      const fields = [["model_id", ELEVEN_STT_MODEL], ["language_code", "fr"], ["tag_audio_events", "false"], ["diarize", "false"]];
      const raw = await send(ELEVEN_API + "/v1/speech-to-text",
        { method: "POST", headers: this.headers({}), body: form(fields, audio) },
        { timeout: 60000, limit: MiB, service: "ElevenLabs", signal, fetchImpl: this.fetchImpl });
      return transcriptOf(raw, "Réponse de transcription ElevenLabs illisible.");
    }

    async speak(text, voice = null, { signal = null } = {}) {
      const payload = { text: Py.slice(String(text), MAX_SPOKEN), model_id: this.model };
      if (/flash|turbo/u.test(String(this.model))) payload.language_code = "fr";
      const url = `${ELEVEN_API}/v1/text-to-speech/${quote(voice || this.voice || "")}?output_format=mp3_44100_128`;
      const audio = await send(url,
        { method: "POST", headers: this.headers({ "Content-Type": "application/json", Accept: "audio/mpeg" }),
          body: JSON.stringify(payload) },
        { timeout: 60000, limit: 32 * MiB, service: "ElevenLabs", signal, fetchImpl: this.fetchImpl });
      if (audio.length < 200) throw new VoiceError("Audio ElevenLabs invalide.");
      return { audio, mime: "audio/mpeg" };
    }

    /** The account's voices: [{id, name, language, french, gender, category}], French ones first. */
    async voices({ signal = null } = {}) {
      let raw = null;
      for (const path of ["/v2/voices?page_size=100", "/v1/voices"]) {
        try {
          raw = await send(ELEVEN_API + path, { method: "GET", headers: this.headers({}) },
            { timeout: 30000, limit: 8 * MiB, service: "ElevenLabs", signal, fetchImpl: this.fetchImpl });
          break;
        } catch (error) {
          if (!(error instanceof VoiceError) || error.status === 499 || ["auth", "credit", "forbidden"].includes(error.code)
              || path === "/v1/voices") throw error;
        }
      }
      const data = loadsBytes(raw);
      if (!Py.isDict(data)) throw new VoiceError("Liste des voix ElevenLabs illisible.");
      const items = Py.truthy(Py.get(data, "voices")) ? data.voices : [];
      const voices = [];
      for (const item of Py.iterate(items)) {
        if (!Py.isDict(item) || !Py.truthy(Py.get(item, "voice_id"))) continue;
        const labels = Py.isDict(Py.get(item, "labels")) ? item.labels : {};
        const verified = Py.truthy(Py.get(item, "verified_languages")) ? item.verified_languages : [];
        const languages = Py.iterate(verified).filter(Py.isDict)
          .map((entry) => Py.str(Py.truthy(Py.get(entry, "language")) ? entry.language : ""));
        const language = Py.str(Py.truthy(Py.get(labels, "language")) ? labels.language : languages.length ? languages[0] : "");
        voices.push({
          id: Py.str(item.voice_id),
          name: Py.slice(Py.str(Py.truthy(Py.get(item, "name")) ? item.name : item.voice_id), 60),
          language: Py.slice(language, 12),
          french: language.startsWith("fr") || languages.includes("fr"),
          gender: Py.slice(Py.str(Py.truthy(Py.get(labels, "gender")) ? labels.gender : ""), 12),
          category: Py.slice(Py.str(Py.truthy(Py.get(item, "category")) ? item.category : ""), 20),
        });
      }
      voices.sort((a, b) => (a.french !== b.french ? (a.french ? -1 : 1) : Py.compare(a.name.toLowerCase(), b.name.toLowerCase())));
      return voices.slice(0, 200);
    }
  }

  // ── Engine choice ───────────────────────────────────────────────────────

  /** [engine, voiceId] for the resolved voice config, like VoiceManager.engine. */
  function createEngine(config, { fetchImpl = null } = {}) {
    if (config.engine === "mistral") {
      return [new MistralVoice(config.mistral.apiKey, config.mistral.voice, { fetchImpl }), config.mistral.voice];
    }
    if (config.engine === "elevenlabs") {
      const eleven = config.elevenlabs;
      return [new ElevenLabsVoice(eleven.apiKey, eleven.voice, eleven.model, { fetchImpl }), eleven.voice];
    }
    const local = config.local || {};
    // Another server (not the paired bridge): the voice and the models may be named in the settings.
    const bridge = local.bridge !== false;
    const voice = bridge ? local.voice : local.ttsVoice || local.voice;
    return [new LocalVoice({ url: local.url, token: local.token, voice, fetchImpl, bridge,
      sttModel: bridge ? "" : local.sttModel, ttsModel: bridge ? "" : local.ttsModel }), voice];
  }

  // `engine` (tests, or a caller with its own engine): an engine object, or [engine, voiceId].
  function chooseEngine(config, engine, fetchImpl) {
    if (Array.isArray(engine)) return engine;
    if (engine) return [engine, config ? createEngine(config)[1] : undefined];
    return createEngine(config, { fetchImpl });
  }

  const spoken = (text, config) => (Py.truthy(config && config.swissNumbers) ? Speech.spokenFr(text) : text);

  // An error of the application carries its message and status; anything else is a fault, said generically.
  function isAppError(error) {
    return Boolean(error) && (typeof error.status === "number"
      || ["VoiceError", "ProviderError", "ChatError", "ApiError"].includes(error.name));
  }

  const messageOf = (error, fallback) => (isAppError(error) && error.message) || fallback;
  const statusOf = (error, fallback) => (error && typeof error.status === "number" ? error.status : fallback);

  /** The voice chosen in the settings says `text`: {audio: Uint8Array, mime}. */
  async function speak({ config, text, signal = null, engine = null, fetchImpl = null } = {}) {
    const [voiceEngine, voice] = chooseEngine(config, engine, fetchImpl);
    const problem = voiceEngine.problem();
    if (problem) throw new VoiceError(problem, 503);
    return voiceEngine.speak(spoken(text, config), voice, { signal });
  }

  /** The settings' test sentence: {audio: base64, mime, text}. */
  async function test(options = {}) {
    const { audio, mime } = await speak({ ...options, text: TEST_SENTENCE });
    return { audio: base64(audio), mime, text: TEST_SENTENCE };
  }

  /** ElevenLabs voices of the given key, or of the key in the settings. */
  async function voices({ config = null, apiKey = "", signal = null, fetchImpl = null } = {}) {
    const eleven = (config && config.elevenlabs) || {};
    const key = Py.truthy(apiKey) ? apiKey : eleven.apiKey;
    if (!Py.truthy(key)) throw new VoiceError("Clé ElevenLabs manquante.", 400);
    return new ElevenLabsVoice(key, eleven.voice, eleven.model, { fetchImpl }).voices({ signal });
  }

  /** The same, for a key only (the voice and model chosen do not change the list). */
  function elevenLabsVoices(apiKey, options = {}) {
    return voices({ ...options, apiKey });
  }

  /** Same shape as VoiceManager.status(). */
  function status({ config, engine = null } = {}) {
    const [voiceEngine] = chooseEngine(config, engine, null);
    const problem = voiceEngine.problem();
    const url = bridgeUrl(config.local && config.local.url);
    return {
      engine: config.engine, label: voiceEngine.label, ready: problem === null || problem === undefined, problem: problem || "",
      local: { installed: Boolean(url), running: false, installing: false, step: "", stepLabel: "", percent: null,
        error: "", voice: "", stt: "", folder: "", command: "" },
      fillers: config.fillers, fillerDelayMs: FILLER_DELAY_MS,
    };
  }

  // Greetings and waiting phrases already said in the chosen voice: kept in memory (one voice at a time).
  const phraseCache = new Map();

  async function mapInOrder(items, limit, work, onFailure) {
    const results = new Array(items.length);
    let next = 0, failure = null;
    const worker = async () => {
      while (next < items.length && !failure) {
        const index = next++;
        try {
          results[index] = await work(items[index]);
        } catch (error) {
          if (!failure) {
            failure = { error };
            onFailure();
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    if (failure) throw failure.error;
    return results;
  }

  /** {greetings, fillers}: [{text, mime, audio: base64}], built once per voice and name. */
  async function phrases({ config, name = "", signal = null, engine = null, fetchImpl = null } = {}) {
    const [voiceEngine, voice] = chooseEngine(config, engine, fetchImpl);
    if (voiceEngine.problem()) return { greetings: [], fillers: [] };
    const clean = Py.slice(Py.strip(String(name || "").replace(NAME_UNSAFE, "")), 30);
    const model = voiceEngine instanceof LocalVoice ? [voiceEngine.url, voiceEngine.sttModel, voiceEngine.ttsModel] : [voiceEngine.model];
    const key = JSON.stringify([config.engine, voice, clean, config.swissNumbers, config.fillers, ...model]);
    const cached = phraseCache.get(key);
    if (cached && (cached.greetings.length || clock() - cached.at < 60)) {
      return { greetings: cached.greetings, fillers: cached.fillers };
    }
    const greetings = clean ? GREETINGS_NAMED.map((text) => text.split("{name}").join(clean)) : [...GREETINGS];
    const texts = greetings.map((text) => ["greetings", text])
      .concat(Py.truthy(config.fillers) ? FILLERS.map((text) => ["fillers", text]) : []);
    const stop = new AbortController();
    const onAbort = () => stop.abort();
    if (signal) {
      if (signal.aborted) stop.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    let built = { greetings: [], fillers: [], at: clock() };
    try {
      // The local bridge says one sentence at a time; the APIs accept several at once.
      const entries = await mapInOrder(texts, voiceEngine instanceof LocalVoice ? 1 : 4, async ([kind, text]) => {
        const { audio, mime } = await voiceEngine.speak(spoken(text, config), voice, { signal: stop.signal });
        return [kind, { text, mime, audio: base64(audio) }];
      }, () => stop.abort());
      for (const [kind, entry] of entries) built[kind].push(entry);
    } catch (_error) {
      built = { greetings: [], fillers: [], at: clock() };  // never a half-said bank
    } finally {
      stop.abort();
      if (signal) signal.removeEventListener("abort", onAbort);
    }
    if (signal && signal.aborted) return { greetings: built.greetings, fillers: built.fillers };  // not kept: cut short
    phraseCache.clear();
    phraseCache.set(key, built);
    return { greetings: built.greetings, fillers: built.fillers };
  }

  // ── Call turn ───────────────────────────────────────────────────────────

  // Says the pieces in order, one at a time, and publishes each as soon as it is ready.
  // After a synthesis failure or a stop, nothing more is said: no gap, no piece out of order.
  // Two things are no failure: a piece without any letter or digit, or that the engine finds empty, is skipped; a
  // service that is busy or restarting (503, 504) is asked once more before the voice is given up.
  class Speaker {
    constructor(synth, publish, signal) {
      this.synth = synth;
      this.publish = publish;
      this.signal = signal;
      this.count = 0;
      this.failed = false;
      this.error = "";
      this.firstReady = null;
      this.started = clock();
      this.tail = Promise.resolve();
    }

    put(text) {
      this.tail = this.tail.then(() => this.say(text));
    }

    async attempt(text) {
      try {
        return await this.synth(text);
      } catch (error) {
        if (!error || (error.status !== 503 && error.status !== 504) || this.signal.aborted) throw error;
      }
      await pause(timing.retryMs, this.signal);
      if (this.signal.aborted) throw new VoiceError("Réponse interrompue.", 499);
      return this.synth(text);
    }

    // Nothing here may reject: `tail` would, and every piece after this one would be lost without a word.
    async say(text) {
      if (this.failed || this.signal.aborted || !SPEECH.test(text)) return;
      let segment;
      try {
        const { audio, mime } = await this.attempt(text);
        segment = { index: this.count, text, mime, audio: base64(audio) };
      } catch (error) {
        if (error instanceof NothingToSay) return;
        this.failed = true;
        this.error = messageOf(error, "") || "Voix indisponible.";
        return;
      }
      if (this.signal.aborted) return;
      if (this.count === 0) this.firstReady = round2(clock() - this.started);
      this.publish("segment", segment);
      this.count += 1;
    }

    // Waits until everything queued has been said (or dropped).
    close() {
      return this.tail;
    }
  }

  class Channel {
    constructor() {
      this.items = [];
      this.closed = false;
      this.waiting = null;
    }

    push(item) {
      if (this.closed) return;
      this.items.push(item);
      this.wake();
    }

    close(drop = false) {
      this.closed = true;
      if (drop) this.items = [];
      this.wake();
    }

    wake() {
      const resolve = this.waiting;
      this.waiting = null;
      if (resolve) resolve();
    }

    async next() {
      while (!this.items.length) {
        if (this.closed) return null;
        await new Promise((resolve) => { this.waiting = resolve; });
      }
      return this.items.shift();
    }
  }

  /**
   * One call turn, as events: stage, transcript, delta, segment, then done, empty or error (VoiceManager.turn).
   * `startReply(text, signal)` returns the tutor's reply as an async iterable of ["delta", {text}] / ["done", {...}].
   * Closing this generator early, or aborting `signal`, stops the model and the voice (no more events).
   */
  async function* turn({ config, startReply, audio = null, text = null, carry = "", terms = [], signal = null,
    engine = null, fetchImpl = null } = {}) {
    const [voiceEngine, voice] = chooseEngine(config, engine, fetchImpl);
    const cancel = new AbortController();
    const out = new Channel();
    const publish = (kind, data = {}) => out.push([kind, data]);
    const onAbort = () => cancel.abort();
    let finished = false;
    // Stopped from outside: what was not read yet is dropped. At the end of the work, `done` must still arrive.
    cancel.signal.addEventListener("abort", () => out.close(!finished), { once: true });
    if (signal) {
      if (signal.aborted) cancel.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    async function work() {
      const started = clock();
      try {
        const problem = voiceEngine.problem();
        let heard = text, sttMs = null;
        if (audio !== null && audio !== undefined) {
          if (problem) throw new VoiceError(problem, 503);
          if (checkWav(audio) < MIN_SECONDS) {
            publish("empty");  // too short to hold a word: nothing is sent to the engine
            return;
          }
          publish("stage", { name: "transcription" });
          const begin = clock();
          heard = await voiceEngine.transcribe(audio, terms, { signal: cancel.signal });
          sttMs = Math.round((clock() - begin) * 1000);
          if (!heard || NOISE_TRANSCRIPTS.test(heard)) {
            publish("empty");
            return;
          }
        }
        heard = Py.strip(String(heard || ""));
        if (!heard) {
          publish("empty");
          return;
        }
        if (cancel.signal.aborted) return;
        const full = carry ? Py.strip(`${Py.strip(String(carry))} ${heard}`) : heard;
        publish("transcript", { text: full, heard, sttMs });
        publish("stage", { name: "answer" });
        // A written turn (a Run during the call) without an available voice: the reply stays on screen.
        const speaker = problem ? null
          : new Speaker((piece) => voiceEngine.speak(spoken(piece, config), voice, { signal: cancel.signal }), publish, cancel.signal);
        const segmenter = new Speech.StreamSegmenter();
        const reply = [];
        let result = {};
        for await (const [kind, data] of await startReply(full, cancel.signal)) {
          if (kind === "delta") {
            reply.push(data.text);
            publish("delta", { text: data.text });
            if (speaker) for (const piece of segmenter.feed(data.text)) speaker.put(piece);
          } else if (kind === "done") {
            result = data;
          }
          if (cancel.signal.aborted) break;
        }
        if (speaker) {
          for (const piece of segmenter.finish()) speaker.put(piece);
          await speaker.close();
        }
        if (cancel.signal.aborted) return;
        // The turn's own fields go over whatever the model's reply says under the same name.
        publish("done", {
          ...result, reply: reply.join(""), segments: speaker ? speaker.count : 0,
          voiceError: speaker && speaker.failed ? speaker.error : problem || "",
          firstAudio: speaker ? speaker.firstReady : null, sttMs, total: round2(clock() - started),
        });
      } catch (error) {
        if (!cancel.signal.aborted) {
          publish("error", { message: messageOf(error, "Erreur pendant l’appel."), status: statusOf(error, 500) });
        }
      }
    }

    work().finally(() => {
      finished = true;
      out.close();
      cancel.abort();
    });
    try {
      while (true) {
        const item = await out.next();
        if (item === null) return;
        yield item;
      }
    } finally {
      cancel.abort();
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }

  return {
    VoiceError,
    NothingToSay,
    NOISE_TRANSCRIPTS,
    checkWav,
    redeemCode,
    LocalVoice,
    MistralVoice,
    ElevenLabsVoice,
    createEngine,
    turn,
    phrases,
    status,
    test,
    speak,
    voices,
    elevenLabsVoices,
    base64,
    fromBase64,
    _resetPhrases: () => phraseCache.clear(),
    _timing: timing,
  };
});
