// Petits sons de l'interface : juste (deux notes qui montent) et faux (deux notes graves qui descendent), joués
// quand un QCM est corrigé et quand Kenobi rend son verdict sur un lancement. Synthétisés en WebAudio : aucun fichier,
// rien à télécharger. Coupés dans Réglages › Profil ; le choix est gardé dans ce navigateur.
(function () {
  "use strict";

  const KEY = "kenobi.sounds";
  const Audio = window.AudioContext || window.webkitAudioContext;
  // The choice, read once. A browser that keeps nothing (private mode) forgets it with the page, not before.
  let on = stored();
  let ctx = null;

  function stored() {
    try {
      return localStorage.getItem(KEY) !== "off";
    } catch {
      return true;
    }
  }

  const enabled = () => on;

  function setEnabled(value) {
    on = Boolean(value);
    try {
      localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      /* Kept in this page only. */
    }
    listen();
  }

  function context() {
    if (!Audio) return null;
    if (!ctx) {
      try {
        ctx = new Audio();
      } catch {
        return null;
      }
      ctx.onstatechange = listen;
    }
    if (ctx.state !== "running") ctx.resume().catch(() => {});
    listen();
    return ctx;
  }

  // Une note : attaque brève, extinction douce ; filtrée pour les sons graves.
  function tone(audio, { at, frequency, to = frequency, duration, type = "sine", gain = 0.12, filter = 0 }) {
    const oscillator = audio.createOscillator();
    const envelope = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, at);
    if (to !== frequency) oscillator.frequency.exponentialRampToValueAtTime(to, at + duration);
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(gain, at + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    oscillator.connect(envelope);
    let output = envelope;
    if (filter) {
      const lowpass = audio.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = filter;
      envelope.connect(lowpass);
      output = lowpass;
    }
    output.connect(audio.destination);
    oscillator.start(at);
    oscillator.stop(at + duration + 0.03);
  }

  const SOUNDS = {
    success(audio, now) {
      tone(audio, { at: now, frequency: 880, duration: 0.18, gain: 0.11 });
      tone(audio, { at: now, frequency: 1760, duration: 0.09, gain: 0.025 });
      tone(audio, { at: now + 0.1, frequency: 1318.5, duration: 0.42, gain: 0.12 });
      tone(audio, { at: now + 0.1, frequency: 2637, duration: 0.15, gain: 0.02 });
    },
    error(audio, now) {
      tone(audio, { at: now, frequency: 311, to: 294, duration: 0.16, type: "triangle", gain: 0.2, filter: 1400 });
      tone(audio, { at: now + 0.17, frequency: 233, to: 196, duration: 0.34, type: "triangle", gain: 0.2, filter: 1000 });
    }
  };

  function play(kind) {
    if (!on || !SOUNDS[kind]) return;
    const audio = context();
    if (!audio) return;
    try {
      SOUNDS[kind](audio, audio.currentTime + 0.02);
    } catch {
      /* Pas de son possible ici : la carte à l'écran suffit. */
    }
  }

  // A page may only make sound after a gesture (a finger counts when it lifts, a mouse when it presses): the first one opens
  // the audio, and a verdict that comes later, after a Run, can be heard. Nothing listens once it runs, unless the system
  // suspends it (a phone call), nor while the sounds are off.
  const GESTURES = ["pointerdown", "pointerup", "keydown"];
  const unlock = () => { context(); };
  let listening = false;

  function listen() {
    const needed = Boolean(on && Audio && ctx?.state !== "running");
    if (needed === listening) return;
    listening = needed;
    for (const type of GESTURES) {
      if (needed) window.addEventListener(type, unlock, true);
      else window.removeEventListener(type, unlock, true);
    }
  }
  listen();

  // Turned off or on in another tab.
  window.addEventListener("storage", ({ key }) => {
    if (key !== KEY && key !== null) return;
    on = stored();
    listen();
  });

  window.KenobiSounds = { play, enabled, setEnabled };
})();
