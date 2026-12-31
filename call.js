// Appel vocal avec Kenobi. Une boucle simple :
//   écoute → la personne parle → réflexion → parole → écoute.
// - Parler par-dessus Kenobi l'interrompt : sa voix baisse aussitôt, elle est coupée dès que la parole est
//   confirmée. Reparler pendant qu'il réfléchit remplace le tour : les mots restés sans réponse ouvrent le suivant.
// - Le micro est lu par un AudioWorklet ; la phrase part en WAV 16 kHz. La réponse arrive en flux (SSE) : chaque
//   phrase est jouée dès qu'elle est prête, bout à bout en WebAudio, sans trou.
// - Si la réponse tarde, une courte phrase d'attente est dite dans la même voix, au plus une toutes les 8 s.
// - Un tour raté ne raccroche jamais : un mot à l'écran, et la ligne écoute de nouveau.
// - Un seul appel à la fois dans le navigateur, quel que soit l'onglet.
// L'appel est à part de la discussion écrite : Kenobi y répond aux questions et explique. Il sait où l'apprenant est
// dans l'application (crochet `place`, renvoyé à chaque tour) et la mémoire du parcours ; ses échanges restent dans le
// fil du panneau, le temps de l'appel, et ne touchent ni la séance ni sa progression.
(function () {
  "use strict";

  const VoiceActivity = window.KenobiVoiceActivity;
  const C = window.KenobiCore;
  const Speech = window.KenobiSpeech;
  const $ = (id) => document.getElementById(id);
  const PREROLL_MS = 500;        // son gardé avant le début de la parole (première syllabe)
  const MIN_VOICED_MS = 300;     // plus court : un bruit, une toux, un clic ; jamais envoyé
  const BARGE_CONFIRM_MS = 450;  // parole tenue avant de couper la voix de Kenobi
  const TARGET_RATE = 16000;     // what the recognition engines listen to
  const FILTER_HZ = 7200;        // low-pass before 16 kHz: whole up to 6 kHz, nothing left from 8.5 kHz
  const FILTER_LOBES = 12;       // its half-width, in samples at 16 kHz
  const FILLER_GAP_MS = 8000;
  const BEFORE_TURN_MS = 8000;     // longest wait for the pending save: the turn then goes out anyway
  const TURN_IDLE_MS = 60000;      // a turn silent this long is given up (the server's own limit is 90 s)
  const SEGMENT_WAIT_MS = 1500;    // a segment still missing this long after a later one came is skipped
  const READY_TIMEOUT_MS = 8000;   // availability check
  const LINE = "kenobi.call";      // the one line that the tabs of a browser share
  const LINE_STALE_MS = 5000;      // without Web Locks: a mark this old was left by a tab that is gone
  const FOLLOW_PX = 40;            // the thread follows the reply while it is this close to the bottom
  const QUIET_NOTICE = "Je ne t’entends pas. Vérifie le micro.";
  const OFFLINE_NOTICE = "Réseau perdu. L’appel attend…";
  const QUIET_MS = 9000;           // silence of the learner before the microphone is questioned
  const YOUR_TURN_MS = 1500;       // after « Interrompre », the line is the learner's
  const GREETING_WINDOW_MS = 9000; // passé ce délai sans accueil prêt, Kenobi attend qu'on lui parle
  const HISTORY_SENT = 12;         // échanges de l'appel renvoyés à chaque tour (le serveur borne aussi)
  const THREAD_MAX = 40;
  const STATUS = { off: "Prêt", listen: "Écoute", think: "Réfléchit", speak: "Parle" };

  let hooks = { place: () => ({ view: "home" }), placeLabel: () => "", beforeTurn: async () => {}, toast: () => {},
    openSettings: () => {} };
  let panel, orb;
  let call = null;               // {serial, ctx, stream, source, meter, gain, analyser, startedAt, rate, encode}
  let serial = 0;
  let starting = false, muted = false, suspended = false;
  let micLevel = 0, heardSpeech = false;
  let quietTimer = 0, noticeTimer = 0, clockTimer = 0, levelFrame = 0, fillerTimer = 0;
  let fillerDelay = 1100, fillerBank = [], fillerNext = 0, lastFillerAt = -1e9;
  let ring = [], ringMs = 0;     // dernières trames du micro (pré-écoute)
  let utt = null;                // la phrase en train d'être dite
  let turn = null;               // le tour que la ligne attend ou dit
  let carry = "";                // mots d'un tour remplacé avant toute réponse
  let exchange = null;           // the last sentence understood and its reply, until what had no sound is announced
  let interruptedAt = -1e9;      // the last « Interrompre »
  let wakeLock = null;
  let freeLine = null;           // gives back the line held by this tab
  let readiness = { ready: false, problem: "", label: "" };
  let checks = 0;                // availability checks running
  // Les échanges de l'appel en cours ({role: user | assistant, content}), et leur fil à l'écran.
  let transcript = [];
  let thread = [];
  let vad = null;                // one per call, like the audio clock it follows

  // ── Voix de Kenobi ────────────────────────────────────────────────────────

  const player = {
    sources: new Map(), // each sound on its way out, with the timer of its `onStart`
    until: 0, chain: Promise.resolve(), gen: 0, pending: 0, lastEnd: -1e9,
    playing() { return this.sources.size > 0 || this.pending > 0; },
    // `wanted()` est redemandé une fois le son décodé : une réponse interrompue ne s'entend jamais.
    // `onStart()` est appelé au moment où ce morceau commence vraiment à s'entendre (sous-titre), `onEnd()` once it was
    // heard to its end.
    enqueue(b64, wanted, onStart, onEnd) {
      if (!call || typeof b64 !== "string" || !b64) return;
      const gen = this.gen;
      const owned = call;
      let decoded;
      try {
        const bytes = Uint8Array.from(atob(b64), (character) => character.charCodeAt(0));
        decoded = owned.ctx.decodeAudioData(bytes.buffer);
        decoded.catch(() => {}); // a sound that cannot be read is left out when its turn comes, below
      } catch {
        return;
      }
      this.pending += 1;
      this.chain = this.chain.then(() => decoded).then((buffer) => {
        if (gen !== this.gen || call !== owned || (wanted && !wanted())) return;
        const source = owned.ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(owned.gain);
        const at = Math.max(owned.ctx.currentTime + 0.02, this.until);
        source.start(at);
        this.until = at + buffer.duration;
        this.sources.set(source, onStart && setTimeout(onStart, Math.max(0, (at - owned.ctx.currentTime) * 1000)));
        source.onended = () => { this.sources.delete(source); this.lastEnd = performance.now(); onEnd?.(); display(); };
      }).catch(() => {}).then(() => {
        if (gen === this.gen) this.pending -= 1; // stop() starts a new count
        display();
      });
    },
    stop() {
      this.gen += 1;
      for (const [source, timer] of this.sources) { clearTimeout(timer); source.onended = null; try { source.stop(); } catch { /* déjà fini */ } }
      this.sources.clear();
      this.until = 0;
      this.chain = Promise.resolve();
      this.pending = 0;
      this.lastEnd = -1e9;
      this.level(1);
      display();
    },
    level(value) {
      if (call) call.gain.gain.setTargetAtTime(value, call.ctx.currentTime, 0.03);
    }
  };

  // ── Écran ─────────────────────────────────────────────────────────────────

  function notice(text, ms) {
    clearTimeout(noticeTimer);
    const box = $("call-notice");
    if (!box) return;
    box.textContent = text || "";
    if (text && ms) noticeTimer = setTimeout(() => { if (box.textContent === text) box.textContent = ""; }, ms);
    // Panneau réduit pendant l'appel : le message passe par l'interface, sinon personne ne le verrait.
    if (text && call && panel && !panel.open) hooks.toast(text);
  }

  // Removes a notice that has become false, but only while it is the one on screen.
  function clearNotice(text) {
    const box = $("call-notice");
    if (box && box.textContent === text) notice("");
  }

  function caption(text) {
    const box = $("voice-caption");
    if (box) box.textContent = text || "";
  }

  // Said by screen readers, seen by no one.
  function announce(text) {
    const box = $("call-unsaid");
    if (box) box.textContent = text || "";
  }

  // What had no sound in a reply. It is cut here as it is on its way to the voice, into the same pieces: those that were not
  // heard to their end are left. With none heard, it is the reply as the thread shows it, code included.
  function unsaid(t) {
    if (!t.ended.length) return t.answer.body.innerText;
    const pieces = [...t.pieces, ...t.segmenter.finish()];
    let from = 0;
    for (const text of t.ended) {
      const at = pieces.indexOf(text, from);
      if (at !== -1) { pieces.splice(at, 1); from = at; }
    }
    return pieces.filter((piece) => /[\p{L}\p{N}]/u.test(piece)).join(" ");
  }

  // L'endroit que Kenobi connaît : rappelé dans le panneau, pour que l'apprenant sache de quoi il peut lui parler.
  function syncPlace() {
    const box = $("call-place");
    if (!box) return;
    const label = String(hooks.placeLabel() || "");
    box.hidden = !label;
    const text = box.querySelector("[data-place]");
    if (text) text.textContent = label;
  }

  // ── Fil de l'appel : ce qui s'est dit, code compris (affiché ici, jamais lu) ──

  function renderSpoken(text) {
    return C.renderMarkdown(C.extractKenobiBlocks(text).text, {
      code: (content, language) => `<pre class="call-code"><code>${C.highlightCode(content, language)}</code></pre>`
    });
  }

  // `follow` forces the thread to the bottom (a new line); otherwise it only follows a reader who is already there.
  function changeThread(change, follow = false) {
    const box = $("call-thread");
    if (!box) return;
    const atBottom = follow || box.scrollHeight - box.scrollTop - box.clientHeight <= FOLLOW_PX;
    const top = box.scrollTop;
    change(box);
    box.hidden = !thread.length;
    box.scrollTop = atBottom ? box.scrollHeight : top;
  }

  function fillLine(item) {
    cancelAnimationFrame(item.frame);
    item.frame = 0;
    item.who.innerHTML = `${item.role === "assistant" ? "Kenobi" : "Toi"}${item.stopped ? "<em> · interrompu</em>" : ""}`;
    item.body.innerHTML = item.text ? renderSpoken(item.text)
      : item.pending ? `<span class="call-dots" role="img" aria-label="Kenobi réfléchit"><i></i><i></i><i></i></span>` : "";
  }

  function drawLine(item) {
    changeThread(() => fillLine(item));
  }

  // While a reply is being written, its own line is drawn again, once per frame, and no other.
  function scheduleLine(item) {
    if (!item.frame) item.frame = requestAnimationFrame(() => drawLine(item));
  }

  function addLine(role, text, extra = {}) {
    const make = (tag, className) => Object.assign(document.createElement(tag), { className });
    const item = {
      role, text, frame: 0, ...extra, who: make("span", "call-who"), body: make("div", "call-text"),
      node: make("div", `call-line ${role === "assistant" ? "is-kenobi" : "is-learner"}`)
    };
    item.node.append(item.who, item.body);
    fillLine(item);
    thread.push(item);
    changeThread((list) => {
      list.append(item.node);
      while (thread.length > THREAD_MAX) thread.shift().node.remove();
    }, true);
    return item;
  }

  function dropLine(item) {
    if (!item) return;
    thread = thread.filter((entry) => entry !== item);
    changeThread(() => item.node.remove());
  }

  function phase() {
    if (!call) return "off";
    if (player.playing()) return "speak";
    // Entre deux phrases d'une même réponse : il parle encore, pas de clignotement.
    if (turn && !turn.finished && turn.received && performance.now() - player.lastEnd < 900) return "speak";
    if (turn && !turn.finished) return "think";
    return "listen";
  }

  function display() {
    if (!panel) return;
    const mode = phase();
    if (orb.dataset.state !== mode) orb.dataset.state = mode;
    const active = Boolean(call);
    const status = checks > 0 && !active ? "Vérification…"
      : starting ? "Connexion…"
      : active && suspended ? "Micro suspendu"
      : active && muted && mode === "listen" ? "Micro coupé"
      : !active && !readiness.ready ? "Indisponible"
      : STATUS[mode];
    if ($("voice-status").textContent !== status) $("voice-status").textContent = status;
    $("call-start").hidden = active || starting;
    $("call-start").disabled = !readiness.ready;
    $("call-hangup").hidden = !active && !starting;
    $("call-mute").hidden = !active;
    $("call-mute").setAttribute("aria-pressed", String(muted));
    const resume = muted || suspended;
    $("call-mute").querySelector("span").textContent = resume ? "Reprendre le micro" : "Couper le micro";
    $("call-mute").querySelector("use").setAttribute("href", resume ? "#i-mic-off" : "#i-mic");
    $("call-skip").hidden = mode !== "speak";
    $("call-minimize").hidden = !active;
    const button = $("call-button");
    if (button) {
      button.classList.toggle("is-live", active);
      button.dataset.state = active ? mode : "";
      button.title = active ? "Appel en cours : afficher le panneau" : "";
    }
    if (active) tickClock();
    // A screen reader announces what had no sound, never what is heard: over Kenobi's voice it would say it twice, and
    // without headphones the microphone would take it for the learner's. So only once the line is quiet.
    if (exchange && mode === "listen" && !utt && performance.now() - interruptedAt >= YOUR_TURN_MS) {
      const t = exchange;
      exchange = null;
      announce(unsaid(t));
    }
  }

  // Ce que fait la ligne, en un mot : lisible dans la barre du haut même quand le panneau est réduit.
  function liveWord() {
    if (suspended) return "Suspendu";
    const mode = phase();
    if (muted && mode === "listen") return "Micro coupé";
    return STATUS[mode] || "En appel";
  }

  function tickClock() {
    const label = $("call-button-label");
    const timer = $("call-timer");
    if (!call) {
      if (label) label.textContent = "Appeler le tuteur";
      if (timer) timer.textContent = "";
      return;
    }
    const seconds = Math.floor((performance.now() - call.startedAt) / 1000);
    const text = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    if (timer) timer.textContent = text;
    if (label) label.textContent = `${liveWord()} · ${text}`;
  }

  let motionQuery;

  function reducedMotion() {
    if (motionQuery === undefined) motionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    return Boolean(motionQuery && motionQuery.matches); // live: follows the system setting
  }

  // La bouche de Kenobi suit sa voix (niveau du son joué), l'anneau d'écoute suit le micro.
  function animate() {
    cancelAnimationFrame(levelFrame);
    if (!call) {
      orb.style.setProperty("--voice", "0");
      orb.style.setProperty("--mic", "0");
      return;
    }
    const data = new Uint8Array(call.analyser.fftSize);
    let smooth = 0;
    const step = () => {
      if (!call) return animate();
      call.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let index = 0; index < data.length; index += 1) {
        const value = (data[index] - 128) / 128;
        sum += value * value;
      }
      const level = Math.min(1, Math.sqrt(sum / data.length) * 5);
      smooth += (level - smooth) * 0.4;
      // The voice level moves the head and the mouth: with reduced motion the orb keeps still, its state still shows.
      orb.style.setProperty("--voice", reducedMotion() ? "0" : smooth.toFixed(3));
      orb.style.setProperty("--mic", (muted ? 0 : Math.min(1, micLevel * 14)).toFixed(3));
      levelFrame = requestAnimationFrame(step);
    };
    levelFrame = requestAnimationFrame(step);
  }

  // ── Formats audio ─────────────────────────────────────────────────────────

  const divisor = (a, b) => (b ? divisor(b, a % b) : a);

  // Turns the microphone's frames, as they come, into 16-bit samples at 16 kHz (a slower microphone keeps its rate). A
  // low-pass comes first: without it, what is heard above 8 kHz (a hiss, « s », « ch ») would fold back into the voice.
  // It is a windowed sinc, with one set of weights for each place a sample can take between two of the microphone's (one
  // place at 48 kHz, 160 at 44.1 kHz). The end of a frame is kept to filter the next one: a sentence has no seam, and
  // nothing is left to compute when it ends.
  function voiceEncoder(rate) {
    const sample = (value) => Math.max(-1, Math.min(1, value)) * 0x7fff;
    if (rate <= TARGET_RATE) return (frame) => Int16Array.from(frame, sample);
    const unit = divisor(rate, TARGET_RATE);
    const places = TARGET_RATE / unit;
    const step = rate / unit;
    const half = Math.ceil(FILTER_LOBES * rate / TARGET_RATE);
    const cutoff = 2 * FILTER_HZ / rate;
    const filters = Array.from({ length: places }, (_, place) => {
      const weights = Array.from({ length: 2 * half }, (__, index) => {
        const distance = index - half + 1 - place / places;
        const sinc = distance ? Math.sin(Math.PI * cutoff * distance) / (Math.PI * distance) : cutoff;
        return sinc * (0.54 + 0.46 * Math.cos(Math.PI * distance / half));
      });
      const sum = weights.reduce((total, weight) => total + weight);
      return Float32Array.from(weights, (weight) => weight / sum);
    });
    let kept = new Float32Array(2 * half - 1);
    let from = 0;
    let place = 0;
    return (frame) => {
      const input = new Float32Array(kept.length + frame.length);
      input.set(kept);
      input.set(frame, kept.length);
      const out = [];
      while (from + 2 * half <= input.length) {
        const weights = filters[place];
        let sum = 0;
        for (let index = 0; index < weights.length; index += 1) sum += weights[index] * input[from + index];
        out.push(sample(sum));
        place += step;
        from += Math.floor(place / places);
        place %= places;
      }
      from -= frame.length;
      kept = input.slice(frame.length);
      return Int16Array.from(out);
    };
  }

  // La phrase en WAV mono 16 bits, encodée en base64 pour partir dans le corps JSON du tour.
  function wavBase64(frames, rate) {
    const size = 2 * frames.reduce((total, frame) => total + frame.length, 0);
    const buffer = new ArrayBuffer(44 + size);
    const view = new DataView(buffer);
    const text = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
    text(0, "RIFF"); view.setUint32(4, 36 + size, true); text(8, "WAVE"); text(12, "fmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true);
    view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, size, true);
    const samples = new Int16Array(buffer, 44);
    let at = 0;
    for (const frame of frames) { samples.set(frame, at); at += frame.length; }
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  }

  // ── Micro ─────────────────────────────────────────────────────────────────

  // `ms` is the time of the frame on the audio clock: when the page was busy, frames arrive all at once.
  function onFrame({ rms, ms, pcm }) {
    if (!call || muted || suspended) return;
    micLevel = rms;
    const sound = call.encode(pcm);
    const length = (frame) => frame.length / call.rate * 1000;
    ring.push(sound);
    ringMs += length(sound);
    while (ring.length > 1 && ringMs - length(ring[0]) >= PREROLL_MS) ringMs -= length(ring.shift());
    const speaking = player.playing();
    const event = vad.tick(rms, ms, speaking);
    if (event === "start") beginUtterance(speaking);
    else if (utt) utt.frames.push(sound);
    if (utt && utt.barge && !utt.confirmed && vad.voicedMs >= BARGE_CONFIRM_MS) confirmBarge();
    if (utt?.before && vad.voicedMs >= MIN_VOICED_MS) sendBefore();
    if (event === "end") endUtterance(vad.lastVoicedMs);
    else if (event === "cut") cutUtterance();
  }

  function beginUtterance(barge) {
    heardSpeech = true;
    clearNotice(QUIET_NOTICE);
    utt = { frames: [...ring], barge, confirmed: !barge };
    if (barge) player.level(0.2); // sa voix baisse le temps de savoir si c'est bien une parole
    display();
  }

  // La personne parle vraiment par-dessus Kenobi : sa voix est coupée, le reste de cette réponse ne sera pas dit.
  function confirmBarge() {
    utt.confirmed = true;
    silence(turn);
    clearTimeout(fillerTimer);
    player.stop();
  }

  // The speech in progress is dropped without being sent (noise, mic muted or lost): Kenobi's voice comes back to
  // its level and the segments held back meanwhile are said.
  function cancelUtterance() {
    const dropped = utt;
    utt = null;
    if (dropped?.barge) player.level(1);
    releaseHeld();
  }

  function endUtterance(voiced) {
    const spoken = utt;
    if (!spoken) return;
    if (!spoken.before && (voiced < MIN_VOICED_MS || !spoken.confirmed)) {
      // Un bruit, ou l'écho de sa propre voix : rien n'est envoyé, Kenobi continue.
      cancelUtterance();
      display();
      return;
    }
    utt = null;
    sendTurn({ frames: [...(spoken.before || []), ...spoken.frames] });
  }

  // The sentence is as long as one request takes (the server refuses more than a minute): what follows is a new one, from
  // the very next frame. What was said before leaves once the voice really goes on, or with the end of its last word.
  function cutUtterance() {
    if (utt) utt = { frames: [], barge: false, confirmed: true, before: utt.frames };
  }

  function sendBefore() {
    const frames = utt.before;
    utt.before = null;
    sendTurn({ frames });
  }

  // What was heard before the microphone closed never leaves with what is said once it opens again.
  function forgetSound() {
    vad?.reset();
    ring = [];
    ringMs = 0;
    if (call) call.encode = voiceEncoder(call.ctx.sampleRate); // the filter holds the end of the last frame
  }

  // The learner's silence since the microphone opened, counted once Kenobi has finished speaking (its greeting can last).
  function watchQuiet(delay = QUIET_MS) {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (!call || heardSpeech || muted || suspended) return; // starts again with the microphone
      const busy = player.playing() || turn;
      const quietFor = performance.now() - Math.max(player.lastEnd, call.startedAt);
      if (busy || quietFor < QUIET_MS) watchQuiet(busy ? 3000 : QUIET_MS - quietFor);
      else notice(QUIET_NOTICE);
    }, Math.max(500, delay));
  }

  async function connectMic(owned, captured) {
    owned.source?.disconnect?.();
    if (owned.meter) { owned.meter.port.onmessage = null; owned.meter.disconnect(); }
    owned.source = owned.ctx.createMediaStreamSource(captured);
    owned.meter = new window.AudioWorkletNode(owned.ctx, "vad-meter");
    owned.meter.port.onmessage = ({ data }) => { if (call === owned) onFrame(data); };
    owned.source.connect(owned.meter);
    owned.meter.connect(owned.ctx.destination); // le processeur sort du silence, jamais le micro
    captured.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
      track.onended = () => { if (call === owned) suspend("Le micro s’est coupé. Clique sur « Reprendre le micro »."); };
    });
  }

  function suspend(message) {
    suspended = true;
    forgetSound();
    cancelUtterance();
    notice(message);
    display();
  }

  // What the browser's getUserMedia refusals mean for the learner, without the English technical text.
  function micProblem(error) {
    const name = error?.name;
    if (name === "NotAllowedError" || name === "SecurityError") return "Micro refusé : autorise-le pour cette page dans le navigateur";
    if (name === "NotFoundError") return "Aucun micro détecté : branche-en un";
    if (name === "NotReadableError") return "Le micro est pris par une autre application : ferme-la";
    return "Le micro ne répond pas : vérifie-le";
  }

  async function resumeMic() {
    if (!call) return;
    const owned = call;
    let asking = false;
    try {
      await owned.ctx.resume();
      if (owned.stream.getAudioTracks().some((track) => track.readyState === "ended")) {
        asking = true;
        const captured = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
        asking = false;
        if (call !== owned) { captured.getTracks().forEach((track) => track.stop()); return; }
        owned.stream.getTracks().forEach((track) => track.stop());
        owned.stream = captured;
        await connectMic(owned, captured);
      }
      if (call !== owned) return;
      suspended = owned.ctx.state !== "running";
      forgetSound();
      watchQuiet();
      notice(suspended ? "Le micro attend le navigateur. Clique sur « Reprendre le micro »." : "Appel repris.", 2500);
    } catch (error) {
      if (call === owned) {
        suspended = true;
        notice(asking ? `${micProblem(error)}, puis clique sur « Reprendre le micro ».`
          : "Le micro n’a pas repris. L’appel est conservé : clique sur « Reprendre le micro ».");
      }
    }
    display();
  }

  // ── Un tour ───────────────────────────────────────────────────────────────

  function live(t) {
    return !t.dead && call && t.serial === call.serial && (turn === t || t.replaced);
  }

  // What Kenobi really said: the segments that began to play. The text received after a cut stays in the thread only.
  function saidText(t) {
    return t.said.filter(Boolean).join(" ").trim();
  }

  // Ce qui s'est dit pendant ce tour entre dans les échanges de l'appel (renvoyés au tour suivant) et dans son fil.
  // A reply that was cut is remembered as far as it was said: the learner never heard the rest.
  function remember(t, { stopped = false } = {}) {
    if (t.remembered || !t.heard) return;
    t.remembered = true;
    const shown = C.extractKenobiBlocks(t.reply).text;
    const reply = stopped ? saidText(t) : shown;
    transcript.push(t.question = { role: "user", content: t.heard });
    if (reply) transcript.push(t.entry = { role: "assistant", content: reply });
    if (transcript.length > THREAD_MAX) transcript = transcript.slice(-THREAD_MAX);
    if (!t.answer) return;
    if (!shown) { dropLine(t.answer); return; }
    Object.assign(t.answer, { pending: false, text: t.reply, stopped });
    drawLine(t.answer);
  }

  // The voice is cut for this turn: the rest of the reply will not be said. A reply already remembered whole (the
  // end of the stream usually arrives before the end of the speech) is trimmed to what was heard, and shown as cut.
  function silence(t) {
    if (!t) return;
    t.silenced = true;
    t.held.length = 0;
    if (!t.entry || t.said.length >= t.received) return;
    const said = saidText(t);
    if (said) t.entry.content = said;
    else transcript = transcript.filter((item) => item !== t.entry);
    t.entry = null;
    t.answer.stopped = true;
    drawLine(t.answer);
  }

  // Le tour est remplacé par une nouvelle phrase : la page coupe le flux, le serveur arrête le modèle et la voix.
  function abandon(t) {
    if (t.dead) return;
    t.dead = true;
    clearTimers(t);
    if (t.finished) return; // déjà répondu : seul le son qui restait est abandonné
    t.controller.abort();
    const unanswered = !t.reply.trim();
    if (t.heard && unanswered) carry = t.heard;
    if (unanswered) {
      // Ses mots ouvrent le tour suivant : le fil ne garde qu'une seule phrase.
      dropLine(t.line);
      dropLine(t.answer);
    } else remember(t, { stopped: true });
    t.resolve();
  }

  // A new sentence takes over from this turn, and opens with its words if they got no answer. A turn whose words are still
  // on their way (a long sentence takes a while to transcribe) goes on until they are known. Resolves when it is over.
  function replace(t) {
    silence(t); // what is held back will not be said
    t.replaced = true;
    if (t.heard || t.finished) abandon(t);
    return t.over;
  }

  // Waits for `task()` at most `ms`: a hook that never answers must not block the call. A failure is ignored.
  function within(task, ms) {
    let timer = 0;
    const limit = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
    return Promise.race([Promise.resolve().then(task).catch(() => {}), limit]).then(() => clearTimeout(timer));
  }

  function clearTimers(t) {
    clearTimeout(t.idleTimer);
    clearTimeout(t.segmentTimer);
  }

  // A turn that stays silent is given up: without this the screen would stay on « Réfléchit » and the request open.
  function watch(t) {
    clearTimeout(t.idleTimer);
    t.idleTimer = setTimeout(() => {
      if (live(t) && !t.finished) endTurn(t, "Kenobi ne répond pas.");
    }, TURN_IDLE_MS);
  }

  // `request` : {frames}, la phrase dite par la personne, ou {text}, des mots déjà entendus.
  async function sendTurn(request) {
    if (!call) return;
    const t = {
      serial: call.serial, controller: new AbortController(), received: 0, heard: "", reply: "", line: null,
      answer: null, remembered: false, held: [], said: [], question: null, entry: null, dead: false, finished: false,
      silenced: false, replaced: false, before: turn, over: null, resolve: null, idleTimer: 0, segmentTimer: 0,
      nextSegment: 0, early: new Map(), segmenter: new Speech.StreamSegmenter(), pieces: [], ended: []
    };
    t.over = new Promise((resolve) => { t.resolve = resolve; });
    turn = t;
    caption("");
    announce("");
    display();
    try {
      if (t.before) await replace(t.before);
      await within(() => hooks.beforeTurn(), BEFORE_TURN_MS);
      if (!live(t)) return;
      const body = {
        place: hooks.place(), history: transcript.slice(-HISTORY_SENT), today: C.localDate(),
        ...(request.text ? { text: request.text } : { audio: wavBase64(request.frames, call.rate), carry })
      };
      watch(t);
      const response = await fetch("api/call/turn", {
        method: "POST", signal: t.controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      if (!response.ok || !response.body) {
        endTurn(t, C.httpError(response, await response.json().catch(() => ({}))).message);
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const eventsOf = C.eventReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || !live(t)) break;
        watch(t);
        for (const event of eventsOf(decoder.decode(chunk.value, { stream: true }))) if (live(t)) handleEvent(t, event);
      }
      if (live(t) && !t.finished) endTurn(t, "La réponse a été coupée.");
    } catch (error) {
      if (!t.dead) endTurn(t, error.name === "AbortError" ? "" : "Connexion perdue avec Kenobi.");
    }
  }

  function handleEvent(t, event) {
    const { type, data } = event;
    if (type === "transcript") {
      t.heard = data.text || "";
      t.before = null;
      if (t.replaced) { abandon(t); return; }
      carry = "";
      caption(`« ${t.heard} »`);
      t.line = addLine("user", t.heard);
      t.answer = addLine("assistant", "", { pending: true });
      exchange = t;
      // S'il doit réfléchir, il le dit : la phrase d'attente part si rien n'est prêt à dire après le délai.
      armFiller(t);
    } else if (type === "delta") {
      t.reply += data.text || "";
      t.pieces.push(...t.segmenter.feed(data.text));
      if (t.answer) {
        t.answer.text = t.reply;
        scheduleLine(t.answer);
      }
    } else if (type === "segment") {
      if (!Number.isInteger(data.index) || data.index < t.nextSegment) return; // dans l'ordre, une seule fois
      t.early.set(data.index, data);
      takeSegments(t);
    } else if (type === "empty") nothingHeard(t);
    else if (type === "done") finishTurn(t, data);
    else if (type === "error") endTurn(t, data.message || "Le tour a échoué.");
    display();
  }

  // Nothing clear in that sentence: a cough, a door. The question it cut off before any answer was heard is asked again,
  // in writing this time.
  function nothingHeard(t) {
    const { before } = t;
    const cutOff = before?.heard && !before.said.length && (before.received || !before.finished);
    const question = carry || (cutOff ? before.heard : "");
    if (question && !t.replaced) exchange = null; // its answer is still to come
    endTurn(t, "");
    if (t.replaced) return;
    if (!question) { notice("Je n’ai rien entendu de clair.", 2500); return; }
    if (cutOff) {
      dropLine(before.line);
      dropLine(before.answer);
      transcript = transcript.filter((item) => item !== before.question);
    }
    carry = question; // until it is understood: if this turn fails, it opens the next one
    sendTurn({ text: question });
  }

  // Takes the segments that are next in order. When one is missing, those that follow wait a moment for it, then do
  // without (`skip`): one sentence is lost, not the rest of the reply.
  function takeSegments(t, skip = false) {
    clearTimeout(t.segmentTimer);
    if (skip) t.nextSegment = Math.min(...t.early.keys());
    while (t.early.has(t.nextSegment)) {
      const segment = t.early.get(t.nextSegment);
      t.early.delete(t.nextSegment);
      t.nextSegment += 1;
      t.received += 1;
      clearTimeout(fillerTimer);
      if (t.silenced) continue;
      if (utt) t.held.push(segment); // la personne parle : attendre de savoir si c'était un bruit
      else speakSegment(t, segment);
    }
    if (t.early.size) t.segmentTimer = setTimeout(() => takeSegments(t, true), SEGMENT_WAIT_MS);
  }

  function speakSegment(t, segment) {
    const started = () => {
      t.said.push(segment.text || "");
      if (segment.text) caption(segment.text);
    };
    player.enqueue(segment.audio, () => !t.dead && !t.silenced, started, () => t.ended.push(segment.text));
  }

  function finishTurn(t, result) {
    while (t.early.size) takeSegments(t, true); // nothing more will come
    t.finished = true;
    clearTimeout(fillerTimer);
    clearTimers(t);
    if (result.voiceError) {
      if (!t.received) notice(`${result.voiceError} La réponse est dans le fil de l’appel.`, 6000);
      else if (!t.silenced) notice("La voix s’est arrêtée. La suite est dans le fil de l’appel.", 6000);
    }
    t.reply = result.reply || t.reply;
    remember(t, { stopped: t.silenced });
    t.resolve();
    // Segments held back by a noise are still to be said: the turn stays until they are released.
    if (turn === t && !player.playing() && !t.held.length) turn = null;
    display();
  }

  function endTurn(t, message) {
    if (t.finished && t.dead) return;
    t.finished = true;
    t.dead = true;
    clearTimeout(fillerTimer);
    clearTimers(t);
    try { t.controller.abort(); } catch { /* déjà fermé */ }
    if (t.reply.trim()) remember(t, { stopped: true });
    else dropLine(t.answer);
    t.resolve();
    if (turn === t) turn = null;
    if (message) {
      notice(`${message} L’appel continue.`, 6000);
      exchange = t.answer ? t : null; // not the reply before, which the learner had left
    }
    display();
  }

  // Un bruit a été pris pour une parole pendant qu'une réponse arrivait : dire ce qui a été retenu.
  function releaseHeld() {
    const t = turn;
    if (!t || t.dead || t.silenced || !t.held.length) return;
    for (const segment of t.held.splice(0)) speakSegment(t, segment);
  }

  // ── Phrase d'attente et accueil, dans la voix de Kenobi ───────────────────

  // Said when the reply is late, then every FILLER_GAP_MS for as long as nothing comes. While someone is speaking, or too
  // soon after the last one, it is only put off.
  function armFiller(t, delay = Math.max(400, fillerDelay)) {
    clearTimeout(fillerTimer);
    if (!fillerBank.length) return;
    fillerTimer = setTimeout(() => {
      if (!live(t) || t.received || t.finished) return;
      const early = lastFillerAt + FILLER_GAP_MS - performance.now();
      if (utt || player.playing() || early > 0) { armFiller(t, Math.max(500, early)); return; }
      lastFillerAt = performance.now();
      if (fillerNext >= fillerBank.length) fillerNext = 0;
      player.enqueue(fillerBank[fillerNext++], () => live(t) && !t.received && !utt);
      armFiller(t, FILLER_GAP_MS);
    }, delay);
  }

  async function loadPhrases(owned) {
    try {
      const response = await fetch("api/call/phrases", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const info = await response.json();
      if (call !== owned) return;
      const audio = (list) => (Array.isArray(list) ? list : []).map((item) => item && item.audio).filter((value) => typeof value === "string" && value);
      fillerBank = audio(info.fillers);
      fillerNext = Math.floor(Math.random() * Math.max(1, fillerBank.length));
      if (Number.isFinite(info.delayMs)) fillerDelay = info.delayMs;
    } catch {
      /* Sans phrases d'attente, la ligne reste simplement silencieuse quand la réponse tarde. */
    }
  }

  // Décroche comme une personne : une phrase selon l'endroit (« Tu es en train de travailler… »), si rien ne s'est
  // encore dit. Elle n'entre dans les échanges de l'appel qu'une fois vraiment dite.
  async function loadGreeting(owned) {
    try {
      const response = await fetch("api/call/greeting", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ place: hooks.place() })
      });
      const info = await response.json();
      const text = typeof info.text === "string" ? info.text.trim() : "";
      const quiet = () => !utt && !turn && !heardSpeech;
      if (call !== owned || !text || !quiet() || performance.now() - owned.startedAt > GREETING_WINDOW_MS) return;
      let said = false;
      const greet = () => {
        if (said || call !== owned) return;
        said = true;
        caption(text);
        transcript.push({ role: "assistant", content: text });
        addLine("assistant", text);
      };
      if (typeof info.audio === "string" && info.audio) player.enqueue(info.audio, quiet, greet);
      else { greet(); announce(text); }
    } catch {
      /* Sans accueil, la ligne attend simplement qu'on lui parle. */
    }
  }

  // ── Appel ─────────────────────────────────────────────────────────────────

  // One call at a time: two tabs on the line would hear each other, and each sentence would be paid twice. The browser
  // frees its lock with the tab, however it ends. Resolves to what frees the line, or to null when another tab holds it.
  function takeLine() {
    if (!navigator.locks) return markLine();
    return new Promise((resolve) => {
      navigator.locks.request(LINE, { ifAvailable: true }, (lock) => (lock ? new Promise((free) => resolve(free)) : resolve(null)))
        .catch(() => resolve(() => {})); // the browser refuses the lock itself: no reason to refuse the call
    });
  }

  // Older browsers: a mark in the storage of the tabs, renewed every second for as long as the call lasts.
  function markLine() {
    try {
      const mark = localStorage.getItem(LINE);
      if (mark && Math.abs(Date.now() - mark) < LINE_STALE_MS) return null;
      const renew = () => localStorage.setItem(LINE, Date.now());
      renew();
      const timer = setInterval(renew, 1000);
      return () => { clearInterval(timer); localStorage.removeItem(LINE); };
    } catch {
      return () => {};
    }
  }

  function leaveLine() {
    freeLine?.();
    freeLine = null;
  }

  async function keepAwake(on) {
    try {
      if (on && !wakeLock && navigator.wakeLock) {
        const lock = await navigator.wakeLock.request("screen");
        if (!call || wakeLock) { await lock.release(); return; } // hung up meanwhile, or asked for twice
        wakeLock = lock;
        wakeLock.addEventListener?.("release", () => { wakeLock = null; });
      } else if (!on && wakeLock) {
        const lock = wakeLock;
        wakeLock = null;
        await lock.release();
      }
    } catch {
      wakeLock = null; // facultatif : l'écran peut simplement se mettre en veille
    }
  }

  // What the server says about the call: a problem to show, or the label of the voice that will speak.
  // The check is bounded: a server that does not answer is a problem too, not an endless wait.
  async function checkServer() {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), READY_TIMEOUT_MS);
    try {
      const ask = (path) => fetch(path, { cache: "no-store", signal: limit.signal }).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`); // a server that fails is not « no model plugged »
        return response.json();
      });
      const [voice, health] = await Promise.all([ask("api/voice/status"), ask("api/health")]);
      const label = voice.label || "";
      if (!health.agent?.configured) return { problem: "Branche d’abord un modèle d’IA dans les réglages.", label };
      return { problem: voice.ready ? "" : voice.problem || "La voix n’est pas prête.", label };
    } catch {
      return { problem: window.KENOBI_BACKEND === "browser" ? "Kenobi ne répond pas dans ce navigateur : recharge la page."
        : "Le serveur de Kenobi ne répond pas.", label: "" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshReadiness() {
    let problem = "";
    let label = "";
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      problem = "Le micro demande une page sûre : ouvre Kenobi sur l’ordinateur qui l’héberge (http://127.0.0.1) ou en HTTPS.";
    } else if (!window.AudioWorkletNode || !(window.AudioContext || window.webkitAudioContext) || !VoiceActivity) {
      problem = "Ce navigateur est trop ancien pour l’appel : mets-le à jour ou essaie-en un autre.";
    } else {
      checks += 1;
      display();
      try {
        ({ problem, label } = await checkServer());
      } finally {
        checks -= 1;
      }
    }
    readiness = { ready: !problem, problem, label };
    const foot = $("call-foot");
    if (foot) {
      foot.innerHTML = "";
      if (problem) {
        const link = document.createElement("button");
        link.type = "button";
        link.className = "text-button";
        link.textContent = "Ouvrir les réglages";
        link.addEventListener("click", () => hooks.openSettings(problem.includes("modèle") ? "ai" : "voice"));
        foot.append(link);
      } else foot.textContent = label === "Voix locale" ? "Voix locale · rien ne quitte cet ordinateur" : `Voix : ${label}`;
    }
    if (!call) notice(problem);
    display();
    return readiness;
  }

  // What went wrong while starting the call, in words for the learner (the browser's own text is English and technical).
  function startProblem(step, error) {
    if (step === "line") return "Un appel est déjà en cours dans un autre onglet. Raccroche là-bas, puis rappelle.";
    if (step === "mic") return `${micProblem(error)}, puis rappelle.`;
    if (step === "worklet") return "Le module audio de l’appel n’a pas pu se charger. Recharge la page, puis rappelle.";
    if (step === "suspended") return "Le navigateur garde l’audio suspendu. Clique de nouveau sur « Appeler ».";
    return "L’appel n’a pas pu démarrer. Recharge la page, puis rappelle.";
  }

  async function start() {
    if (call || starting) return;
    starting = true;
    const mine = ++serial;
    let ctx = null;
    let captured = null;
    let step = "audio";
    try {
      // Créé et repris dans le clic, avant tout await : certains navigateurs n'autorisent le son que pendant le
      // geste. La voix de Kenobi peut ensuite jouer à tout moment. Fermé plus bas si l'appel n'a pas lieu.
      const Context = window.AudioContext || window.webkitAudioContext;
      ctx = Context ? new Context() : null;
      const resumed = ctx ? ctx.resume() : Promise.resolve();
      resumed.catch(() => {});
      display();
      await refreshReadiness();
      if (mine !== serial) throw new Error("annulé");
      if (!readiness.ready) {
        ctx?.close().catch(() => {});
        starting = false;
        display();
        return;
      }
      step = "line";
      const free = await takeLine();
      if (mine !== serial) { free?.(); throw new Error("annulé"); }
      if (!free) throw new Error("occupé");
      freeLine = free;
      step = "mic";
      captured = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      step = "worklet";
      await ctx.audioWorklet.addModule("vad-worklet.js");
      if (mine !== serial) throw new Error("annulé");
      step = "suspended";
      await within(() => resumed, 3000);
      if (ctx.state !== "running") throw new Error("audio suspendu");
      step = "connect";
      const gain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      gain.connect(analyser);
      analyser.connect(ctx.destination);
      const owned = {
        serial: mine, ctx, stream: captured, source: null, meter: null, gain, analyser, startedAt: performance.now(),
        rate: Math.min(ctx.sampleRate, TARGET_RATE), encode: voiceEncoder(ctx.sampleRate)
      };
      call = owned;
      await connectMic(owned, captured);
      ctx.onstatechange = () => {
        if (call !== owned) return;
        if (ctx.state !== "running") suspend("Audio suspendu par le navigateur. L’appel est conservé.");
        else if (suspended) resumeMic();
      };
      starting = false; muted = false; suspended = false;
      vad = new VoiceActivity();
      forgetSound(); utt = null; turn = null; carry = ""; exchange = null; heardSpeech = false; micLevel = 0;
      transcript = []; thread = [];
      changeThread((box) => box.replaceChildren());
      syncPlace();
      keepAwake(true);
      clearInterval(clockTimer);
      clockTimer = setInterval(display, 1000); // the time, and « Parle » that ends a moment after the last sound
      animate();
      watchQuiet();
      notice("");
      caption("");
      announce("");
      display();
      loadGreeting(owned);
      loadPhrases(owned);
    } catch (error) {
      captured?.getTracks().forEach((track) => track.stop());
      ctx?.close().catch(() => {});
      if (mine === serial) {
        leaveLine();
        call = null;
        starting = false;
        notice(startProblem(step, error));
        display();
      }
    }
  }

  function hangup(reason) {
    serial += 1;
    const ended = call;
    call = null;
    starting = false; muted = false; suspended = false;
    clearTimeout(fillerTimer); clearTimeout(quietTimer); clearInterval(clockTimer);
    for (let t = turn; t; t = t.before) abandon(t);
    turn = null;
    utt = null; carry = ""; exchange = null;
    forgetSound();
    player.stop();
    leaveLine();
    if (ended) {
      if (ended.meter) { ended.meter.port.onmessage = null; ended.meter.disconnect(); }
      ended.source?.disconnect?.();
      ended.stream?.getTracks().forEach((track) => track.stop());
      ended.ctx.onstatechange = null;
      ended.ctx.close().catch(() => {});
    }
    keepAwake(false);
    tickClock();
    animate();
    caption("");
    announce("");
    if (panel) notice(reason || (ended ? "Appel terminé. Micro fermé." : readiness.problem));
    if (reason && panel && !panel.open) hooks.toast(reason);
    display();
  }

  function interrupt() {
    interruptedAt = performance.now();
    silence(turn);
    clearTimeout(fillerTimer);
    player.stop();
    notice("À toi.", YOUR_TURN_MS);
  }

  function toggleMute() {
    if (!call) return;
    if (suspended) { resumeMic(); return; }
    muted = !muted;
    call.stream.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    forgetSound();
    cancelUtterance();
    if (!muted) watchQuiet();
    micLevel = 0;
    notice(muted ? "Micro coupé. Kenobi peut finir sa réponse." : "Micro ouvert.", 2500);
    display();
  }

  // ── API ───────────────────────────────────────────────────────────────────

  function open({ autostart = true } = {}) {
    if (!panel) return;
    if (!panel.open) {
      panel.show();
      changeThread(() => {}, true); // on what was said last, maybe while the panel was put away
    }
    syncPlace();
    if (call || starting) return;
    // start() checks the server itself, after creating the audio context while this click is still the gesture.
    if (autostart) start();
    else refreshReadiness();
  }

  function close() {
    hangup();
    notice("");
    if (panel?.open) panel.close();
  }

  // L'appel continue, le panneau laisse la place au travail ; le bouton de la barre du haut le rouvre.
  function minimize() {
    if (panel?.open) panel.close();
  }

  function init(options = {}) {
    hooks = { ...hooks, ...options };
    panel = $("call-panel");
    orb = $("voice-orb");
    if (!panel || !orb) return;
    $("call-start").addEventListener("click", () => start());
    $("call-hangup").addEventListener("click", () => hangup());
    $("call-skip").addEventListener("click", interrupt);
    $("call-mute").addEventListener("click", toggleMute);
    // A shortcut of « Interrompre » for the mouse: the button says it, and takes the keyboard.
    orb.addEventListener("click", () => { if (!$("call-skip").hidden) interrupt(); });
    window.addEventListener("offline", () => { if (call) notice(OFFLINE_NOTICE); });
    window.addEventListener("online", () => clearNotice(OFFLINE_NOTICE));
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && call) { keepAwake(true); if (suspended || call.ctx.state !== "running") resumeMic(); }
    });
    window.addEventListener("pagehide", () => hangup());
    display();
  }

  window.KenobiCall = {
    init,
    open,
    close,
    minimize,
    hangup,
    active: () => Boolean(call),
    // L'apprenant a changé d'endroit (vue, cours, leçon) : le panneau le redit ; le tour suivant le porte.
    syncPlace,
    refresh: refreshReadiness
  };
})();
