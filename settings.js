// Réglages (modèle d'IA, voix, profil), import d'un cours Markdown et confirmation : trois dialogues.
// Les clés d'API ne reviennent jamais du serveur : la page sait seulement qu'une clé est enregistrée.
(function () {
  "use strict";

  const C = window.KenobiCore;
  const $ = (id) => document.getElementById(id);
  const e = (value) => C.escapeHtml(value);
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  // Course library: the official site is coming; until then, the courses/ folder of the repository.
  const LIBRARY_URL = "https://github.com/motmot3000/Kenobi-tutor-IA/tree/main/courses";
  const FORMAT_SAMPLE = `# Titre du cours
Une ou deux phrases : pour qui, pour apprendre quoi.
**Niveau :** débutant
**Langage et outils :** Python, dans l’éditeur et le terminal

## Objectifs du cours
- ce que l’apprenant saura faire à la fin…

## Module 1 — Titre du module
### Leçon 1 — Titre de la leçon
- Objectif : ce qu’il sait faire à la fin de la leçon.
- Notions : les notions abordées.
- Exercice type : une tâche qui prouve que c’est acquis.`;
  const REASONING = [
    ["none", "Désactivé (conseillé)"],
    ["auto", "Réglage par défaut du modèle"],
    ["low", "Léger"],
    ["medium", "Moyen"],
    ["high", "Poussé — plus lent"],
    ["xhigh", "Très poussé (xhigh) — le plus lent"]
  ];

  const MAX_BACKUP = 128 * 1024 * 1024; // bytes, the limit of browser/backend.js: told here before the file is read
  const MODELS_NOTE = "La liste vient du fournisseur, une fois la clé donnée.";
  const VOICES_NOTE = "Les voix viennent de ton compte ElevenLabs ; les françaises sont listées d’abord.";
  const CUT_WRITING = "L’écriture a été coupée avant la fin. Relis la fin du document, ou recommence avec une demande plus courte.";

  let hooks = { onSaved: () => {}, onCourse: () => {}, toast: () => {} };
  let info = null;        // réglages publics du serveur
  let voiceStatus = null;
  let tab = "ai";
  let models = [];
  let elevenVoices = [];
  let pollTimer = 0;
  let draftTimer = 0;
  let importState = null; // {name, text, lines, course, notice, running, controller, stage, received, error}
  let confirmResolve = null;
  let ready = false;      // the settings of this opening have arrived: nothing is drawn from those of the last one
  let drafts = {};        // what was typed in each tab and not saved yet, by tab
  let shownTab = "";      // the tab whose HTML is in the panel
  const pending = new Map(); // buttons whose request is in flight: data-settings → ticket

  async function requestJson(path, body) {
    const response = await fetch(path, body === undefined ? { cache: "no-store" } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw C.httpError(response, data);
    return data;
  }

  // Each of these answers holds the settings as a whole. They are asked for one at a time: a slow answer would otherwise
  // bring back the settings from before the next save.
  let settingsLine = Promise.resolve();
  function requestSettings(path, body) {
    const answer = settingsLine.then(() => requestJson(path, body)).then((value) => (info = value));
    settingsLine = answer.catch(() => {});
    return answer;
  }

  const load = () => requestSettings("api/settings");

  // The web version (everything in the browser), the self-hosted one (server.py) or the online one with accounts.
  const web = () => info?.mode === "browser";
  const cloud = () => info?.mode === "cloud";

  function provider(id) {
    return (info?.providers || []).find((item) => item.id === id) || null;
  }

  // A late answer never takes the place of something newer. Each subject (the file being read, the list of models, the form
  // of a tab…) counts what is asked and what the learner does: turn() adds one, watch() only looks. Both give a function
  // that is true while nothing came after.
  const turns = new Map();
  function watch(subject) {
    const number = turns.get(subject);
    return () => turns.get(subject) === number;
  }
  function turn(subject) {
    turns.set(subject, (turns.get(subject) || 0) + 1);
    return watch(subject);
  }

  const actionButton = (action) => document.querySelector(`[data-settings="${action}"]`);

  // A request in flight disables its button, so that a second click cannot send it twice (a model test is billed). A
  // failure that the task does not tell itself is told in `status`.
  async function once(action, task, status) {
    if (pending.has(action)) return;
    const ticket = {};
    const active = document.activeElement;
    const hadFocus = Boolean(active) && active === actionButton(action);
    pending.set(action, ticket);
    setDisabled(action, true);
    try {
      await task();
    } catch (error) {
      setStatus(status, C.userMessage(error), "error");
    } finally {
      if (pending.get(action) === ticket) {
        release(action);
        // A disabled button loses the focus: give it back, or to the panel if it is gone, unless the learner is elsewhere.
        const now = document.activeElement;
        if (hadFocus && (!now || now === document.body)) (actionButton(action) || $("settings-body"))?.focus();
      }
    }
  }

  function release(action) {
    if (pending.delete(action)) setDisabled(action, false);
  }

  function setDisabled(action, disabled) {
    const button = actionButton(action);
    if (button) button.disabled = disabled;
  }

  // What was typed in a tab survives a new rendering of the panel (another tab, a local action): the panel is built
  // again from the saved settings, then the typed values are put back.
  function fieldKey(control) {
    return control.type === "radio" ? `${control.name}=${control.value}` : control.id;
  }

  function typedValues() {
    const values = {};
    $("settings-body")?.querySelectorAll("input, select, textarea").forEach((control) => {
      const key = fieldKey(control);
      // The vault box applies its choices at once or not at all: its fields, passphrases included, are not carried over.
      if (!key || control.type === "file" || key.startsWith("vault-")) return;
      values[key] = control.type === "radio" || control.type === "checkbox" ? control.checked : control.value;
    });
    return values;
  }

  function putValues(values) {
    $("settings-body")?.querySelectorAll("input, select, textarea").forEach((control) => {
      const key = fieldKey(control);
      if (!(key in values)) return;
      if (control.type === "radio" || control.type === "checkbox") control.checked = values[key];
      else control.value = values[key];
    });
  }

  // Called before a part of a dialog is drawn again: gives the function that puts the focus back on the same control, or
  // on the panel when that control is gone or cannot be used any more.
  function keepFocus(part, panel = part) {
    const active = document.activeElement;
    if (!active?.closest(part)) return () => {};
    const { settings, import: action } = active.dataset;
    const same = active.id ? `#${active.id}` : settings ? `[data-settings="${settings}"]` : action ? `[data-import="${action}"]` : panel;
    return () => {
      const control = document.querySelector(same);
      (control && !control.disabled ? control : document.querySelector(panel))?.focus();
    };
  }

  // The selected tab is the only stop of the Tab key; the arrow keys, Home and End move from one tab to another.
  function handleTabKeys(event, select) {
    const current = event.target.closest?.("[role=tab]");
    if (!current || event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = [...current.closest("[role=tablist]").querySelectorAll("[role=tab]")].filter((button) => !button.hidden && !button.disabled);
    const at = tabs.indexOf(current);
    let to;
    if (event.key === "ArrowRight") to = (at + 1) % tabs.length;
    else if (event.key === "ArrowLeft") to = (at - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = tabs.length - 1;
    else return;
    event.preventDefault();
    select(tabs[to]);
  }

  // ── Dialogue des réglages ─────────────────────────────────────────────────

  function field(label, control, hint = "") {
    return `<div class="field"><span class="field-label">${label}</span>${control}${hint ? `<span class="field-hint">${hint}</span>` : ""}</div>`;
  }

  // Saved keys that cannot be read any more (`info.keyLost`). On the learner's own server, it means that the whole settings
  // file is ignored: a key pasted again would be refused, with what there is to repair.
  function lostKeyWarning(part, advice) {
    if (!info.keyLost?.some((path) => path.startsWith(part))) return "";
    return `<p class="sheet-warning">${icon("key")}<span>${info.mode === "server"
      ? "Kenobi n’a pas pu lire son fichier de réglages : il l’ignore. Enregistre un réglage pour savoir quoi réparer." : advice}</span></p>`;
  }

  function renderAi() {
    const ai = info.ai;
    // Nothing is plugged at first: no provider is shown as chosen until the learner picks one.
    const current = provider(ai.provider);
    const locked = !info.editable;
    const options = (current ? "" : `<option value="" selected disabled>Choisis un fournisseur</option>`)
      + info.providers.map((item) => `<option value="${e(item.id)}" ${item.id === current?.id ? "selected" : ""}>${e(item.label)}</option>`).join("");
    const reasoning = REASONING.map(([value, label]) => `<option value="${value}" ${value === ai.reasoning ? "selected" : ""}>${e(label)}</option>`).join("");
    return `
      <p class="sheet-intro">${web()
        ? "Kenobi répond avec le modèle que tu branches ici : un modèle rapide suffit. Ta clé reste dans ce navigateur, chiffrée, et part directement chez le fournisseur choisi : Kenobi n’a pas de serveur."
        : cloud()
          ? "Kenobi répond avec le modèle que tu branches ici : un modèle rapide suffit. Ta clé est chiffrée sur le serveur de Kenobi, ne revient jamais dans ton navigateur et ne part que chez le fournisseur choisi."
          : "Kenobi répond avec le modèle que tu branches ici : un modèle rapide suffit. La clé reste sur cet ordinateur et ne part que chez le fournisseur choisi."}</p>
      ${lostKeyWarning("ai.", "Ta clé enregistrée n’a pas pu être relue : colle-la de nouveau.")}
      ${info.vault?.locked ? renderUnlock() : ""}
      ${locked ? `<p class="sheet-warning">${icon("lock")}<span>Les réglages se modifient depuis l’ordinateur qui héberge Kenobi (http://127.0.0.1).</span></p>` : ""}
      <fieldset class="field-set" ${locked ? "disabled" : ""}>
        ${field(`<label for="ai-provider">Fournisseur</label>`, `<select id="ai-provider">${options}</select>`)}
        <div id="ai-provider-fields"></div>
        ${field(`<label for="ai-model">Modèle</label>`, `<div class="field-row"><input id="ai-model" type="text" autocomplete="off" spellcheck="false" value="${e(current ? ai.model : "")}" placeholder="nom du modèle, ou choisis-le dans la liste"><button class="button secondary" type="button" data-settings="load-models">${icon("repeat")}Charger la liste</button></div><div class="model-list" id="ai-model-list" role="listbox" aria-label="Modèles proposés" hidden></div>`,
          `<span id="ai-models-note">${MODELS_NOTE}</span>`)}
        ${field(`<label for="ai-reasoning">Raisonnement étendu</label>`, `<select id="ai-reasoning">${reasoning}</select>`, "Un tuteur doit répondre vite : laisse-le désactivé, sauf modèle qui l’impose.")}
        <div class="sheet-actions"><span class="sheet-status" id="ai-status" role="status"></span><button class="button primary" type="button" data-settings="save-ai">${icon("check")}Enregistrer et tester</button></div>
      </fieldset>
      ${web() ? renderVault() : ""}`;
  }

  // Web version: where the keys are kept (vault.js), and the unlock box of a passphrase-locked vault.
  function renderUnlock() {
    return `<div class="vault-unlock" role="group" aria-label="Déverrouiller les clés">
      <p class="sheet-warning">${icon("lock")}<span>Tes clés sont verrouillées par ta phrase secrète.</span></p>
      <div class="field-row"><input id="vault-unlock-pass" type="password" autocomplete="current-password" placeholder="Ta phrase secrète"><button class="button primary" type="button" data-settings="vault-unlock">${icon("check")}Déverrouiller</button></div>
      <span class="sheet-status" id="vault-unlock-status" role="status"></span>
    </div>`;
  }

  // Web version: a browser that refuses to store anything keeps nothing, keys and courses included.
  function storageWarning() {
    if (!web() || info.vault?.persistent !== false) return "";
    return `<p class="sheet-warning">${icon("info")}<span>Ce navigateur ne laisse pas Kenobi enregistrer ses données (navigation privée ou stockage bloqué) : rien n’est gardé d’une visite à l’autre, ni tes clés ni tes cours. Ouvre Kenobi dans une fenêtre normale.</span></p>`;
  }

  function renderVault() {
    const mode = info.vault?.mode || "device";
    const option = (id, title, text) => `
      <label class="engine-card ${mode === id ? "is-selected" : ""}">
        <input type="radio" name="vault-mode" value="${id}" ${mode === id ? "checked" : ""}>
        <span class="engine-copy"><strong>${title}</strong><span>${text}</span></span>
      </label>`;
    return `
      <section class="vault-box" aria-labelledby="vault-title">
        <h3 id="vault-title">${icon("lock")}Où garder tes clés</h3>
        ${storageWarning()}
        <div class="engine-list" role="radiogroup" aria-label="Où garder tes clés">
          ${option("device", "Sur cet appareil, chiffrées", "Le navigateur les chiffre avec une clé qu’il ne laisse jamais sortir. Pour ton ordinateur personnel.")}
          ${option("passphrase", "Verrouillées par une phrase secrète", "Demandée à chaque visite. Pour un ordinateur que tu partages.")}
          ${option("session", "Pour cette visite seulement", "Rien n’est enregistré : tu recolles la clé à chaque visite.")}
        </div>
        <div class="field vault-pass" ${mode === "passphrase" ? "" : "hidden"}><label class="field-label" for="vault-new-pass">Nouvelle phrase secrète</label><input id="vault-new-pass" type="password" autocomplete="new-password" minlength="8" placeholder="8 caractères au moins"></div>
        <div class="sheet-actions"><span class="sheet-status" id="vault-status" role="status"></span><button class="button ghost" type="button" data-settings="vault-forget">${icon("trash")}Oublier toutes les clés</button><button class="button secondary" type="button" data-settings="vault-save">${icon("check")}Appliquer</button></div>
        <p class="field-hint">Conseil : crée une clé réservée à Kenobi, avec une limite de dépense chez le fournisseur. Tu peux la révoquer à tout moment.</p>
      </section>`;
  }

  async function vault(action, extra = {}) {
    await requestSettings("api/settings/vault", { action, ...extra });
    hooks.onSaved(info);
  }

  async function unlockVault() {
    await vault("unlock", { passphrase: $("vault-unlock-pass")?.value || "" });
    renderPanel();
  }

  async function saveVault() {
    const mode = document.querySelector('input[name="vault-mode"]:checked')?.value || "device";
    await vault("mode", { mode, passphrase: $("vault-new-pass")?.value || "" });
    renderPanel();
    setStatus("vault-status", mode === "session" ? "Tes clés ne sont plus enregistrées : elles seront oubliées en fermant l’onglet." : "Enregistré.", "ok");
  }

  async function forgetKeys() {
    const before = info.vault?.mode;
    const reset = before === "passphrase" && info.vault?.locked ? " Les clés sont verrouillées : la phrase secrète ne peut pas être gardée, le mode reviendra à « sur cet appareil »." : "";
    const yes = await confirm({ title: "Oublier toutes les clés ?", text: `Les clés d’API du modèle et de la voix, et les codes du pont vocal et du pont du terminal, sont effacés de ce navigateur : le terminal et la voix locale se débranchent, dans tous les onglets. Tes cours restent.${reset}`, confirmLabel: "Oublier les clés", danger: true });
    if (!yes) return;
    const { paired, bridge } = info.voice.local;
    await vault("forget");
    // The keys are gone, what they opened goes too: the shell of the terminal, in every tab, and the voice bridge, whose
    // address alone would still pass for a voice that is ready.
    window.KenobiTerminal?.unplug?.();
    if (paired && bridge) await unpairVoice();
    renderPanel();
    const kept = info.vault?.mode === before;
    setStatus("vault-status", kept ? "Clés oubliées." : "Clés oubliées. Le mode est revenu à « sur cet appareil » : choisis de nouveau ta phrase secrète si tu en veux une.", "ok");
  }

  // An address that a backup file brought (`unconfirmed`): nothing goes there until the learner saves it.
  const importedAddress = (address, advice) => `<p class="sheet-warning">${icon("info")}<span>L’adresse <code>${e(address)}</code> vient d’une sauvegarde importée : ${advice}. Rien n’y est envoyé avant.</span></p>`;

  function renderProviderFields() {
    const box = $("ai-provider-fields");
    if (!box) return;
    const current = provider($("ai-provider").value);
    if (!current) {
      box.innerHTML = "";
      models = [];
      renderModels();
      return;
    }
    const refocus = keepFocus("#ai-provider-fields", "#ai-key");
    const same = info.ai.provider === current.id;
    const hasKey = same && info.ai.hasKey;
    const parts = [];
    if (current.editableUrl) {
      if (same && info.ai.unconfirmed) parts.push(importedAddress(info.ai.baseUrl, "vérifie-la, puis enregistre-la"));
      parts.push(field(`<label for="ai-base">Adresse de l’API</label>`,
        `<input id="ai-base" type="url" autocomplete="off" spellcheck="false" value="${e(same ? info.ai.baseUrl : current.baseUrl)}" placeholder="${cloud() ? "https://api.exemple.com/v1" : "http://127.0.0.1:11434/v1"}">`,
        "L’adresse qui se termine par /v1 : Ollama, LM Studio, llama.cpp, une passerelle…"));
    }
    if (!current.keyless) {
      const hint = [];
      if (hasKey && info.ai.keySource === "env") hint.push("Clé trouvée dans l’environnement du serveur.");
      else if (hasKey) hint.push(`Une clé est enregistrée. <button class="link-button" type="button" data-settings="forget-ai-key">L’oublier</button>`);
      else if (current.envKey) hint.push("Une clé est disponible dans l’environnement du serveur : tu peux laisser vide.");
      if (current.keyUrl) hint.push(`<a href="${e(current.keyUrl)}" target="_blank" rel="noopener noreferrer">Obtenir une clé chez ${e(current.label.replace(/ \(.+\)$/, ""))}</a>`);
      if (current.keyOptional) hint.push("Facultative pour un service local.");
      parts.push(field(`<label for="ai-key">Clé d’API</label>`,
        `<input id="ai-key" type="password" autocomplete="off" spellcheck="false" placeholder="${hasKey ? "Clé enregistrée — laisse vide pour la garder" : "Colle ta clé ici"}">`, hint.join(" · ")));
    }
    box.innerHTML = parts.join("");
    refocus();
    models = [];
    renderModels();
  }

  function renderModels({ typing = false } = {}) {
    const list = $("ai-model-list");
    const input = $("ai-model");
    if (!list || !input) return;
    // A name that is already one of the models filters nothing: the whole list stays visible around it. Nor does the name
    // of a model that the provider no longer has, until the learner types.
    const query = models.some((item) => item.id === input.value.trim()) ? "" : input.value.trim().toLowerCase();
    const found = models.filter((item) => !query || item.id.toLowerCase().includes(query) || item.label.toLowerCase().includes(query));
    const shown = (found.length || typing ? found : models).slice(0, 80);
    list.hidden = !models.length;
    list.innerHTML = shown.length
      ? shown.map((item) => `<button type="button" role="option" class="model-choice" data-model="${e(item.id)}" aria-selected="${item.id === input.value}"><code>${e(item.id)}</code>${item.label ? `<span>${e(item.label)}</span>` : ""}</button>`).join("")
      : `<p class="model-empty">Aucun modèle ne correspond : le nom saisi sera utilisé tel quel.</p>`;
  }

  function aiPatch() {
    const patch = { provider: $("ai-provider").value, model: $("ai-model").value.trim(), reasoning: $("ai-reasoning").value };
    if ($("ai-base")) patch.baseUrl = $("ai-base").value.trim();
    if ($("ai-key")?.value.trim()) patch.apiKey = $("ai-key").value.trim();
    return patch;
  }

  function setStatus(id, text, tone = "") {
    const box = $(id);
    if (!box) return;
    box.textContent = text;
    box.dataset.tone = tone;
  }

  // A list belongs to a provider, an address and a key: once one of them changes it goes away, shown or only awaited, and
  // the new one can be asked at once.
  function forgetModels() {
    turn("models");
    release("load-models");
    models = [];
    renderModels();
    setStatus("ai-models-note", MODELS_NOTE);
  }

  async function loadModels() {
    const { provider: id, baseUrl, apiKey } = aiPatch();
    if (!id) return setStatus("ai-models-note", "Choisis d’abord un fournisseur.", "error");
    const last = turn("models");
    setStatus("ai-models-note", "Lecture de la liste…");
    try {
      const data = await requestJson("api/settings/models", { ai: { provider: id, baseUrl, apiKey } });
      if (!last()) return;
      models = data.models || [];
      setStatus("ai-models-note", models.length ? `${C.plural(models.length, "modèle")} : clique pour choisir, ou tape pour filtrer.` : "Le fournisseur n’a renvoyé aucun modèle : saisis son nom.");
      renderModels();
    } catch (error) {
      if (!last()) return;
      models = [];
      renderModels();
      setStatus("ai-models-note", C.userMessage(error), "error");
    }
  }

  // A form changed since it was sent stays as it is: the status of the save then says that the change is not in it.
  function tellSaved(id, untouched) {
    return (text, tone) => setStatus(id, untouched() ? text : `${text} Ce que tu as changé depuis n’est pas encore enregistré.`, tone);
  }

  async function saveAi() {
    const patch = aiPatch();
    if (!patch.provider) return setStatus("ai-status", "Choisis un fournisseur.", "error");
    if (!patch.model) return setStatus("ai-status", "Choisis un modèle.", "error");
    const untouched = watch("ai");
    const tell = tellSaved("ai-status", untouched);
    setStatus("ai-status", "Enregistrement…");
    try {
      const { ai } = await requestSettings("api/settings", { ai: patch });
      if (untouched()) {
        delete drafts.ai;
        renderProviderFields(); // the key is saved: its field is empty and says so
      }
      hooks.onSaved(info);
      if (!ai.configured) return tell(`Enregistré, mais il manque ${ai.baseUrl ? "la clé d’API" : "l’adresse de l’API"}.`, "error");
      setStatus("ai-status", "Essai du modèle…");
      const result = await requestJson("api/settings/test", {});
      tell(`Branché : ${result.model} répond (premier mot en ${C.formatSeconds(result.firstToken) || "moins d’une seconde"}).`, "ok");
    } catch (error) {
      tell(C.userMessage(error), "error");
    }
    hooks.onSaved(info);
  }

  // The saved key only: what is being typed stays.
  async function forgetAiKey() {
    await requestSettings("api/settings", { ai: { clearKey: true } });
    hooks.onSaved(info);
    forgetModels();
    const typed = typedValues();
    renderProviderFields();
    putValues(typed);
  }

  // Voix

  // Another speech server names its models and its voice as it likes: empty, the bridge's names are used.
  function serverNameFields(local) {
    const name = (id, label, placeholder, hint) => field(`<label for="voice-local-${id}">${label}</label>`,
      `<input id="voice-local-${id}" type="text" autocomplete="off" spellcheck="false" placeholder="${placeholder}" value="${e(local[id] || "")}">`, hint);
    return name("sttModel", "Modèle de transcription", "whisper", "Le nom du modèle que ce serveur connaît, par exemple Systran/faster-whisper-small pour Speaches.")
      + name("ttsModel", "Modèle de synthèse", "piper", "Le nom du modèle de voix de ce serveur.")
      + name("ttsVoice", "Voix", "pierre", "L’identifiant de la voix de ce modèle.");
  }

  // Web version: the local voice is the voice bridge (kenobi-voice.py) the learner runs on their computer.
  function bridgeVoiceBlock() {
    const local = info.voice.local || {};
    const voices = info.localVoices.map((item) => `<option value="${e(item.id)}" ${item.id === local.voice ? "selected" : ""}>${e(item.label)}</option>`).join("");
    if (local.paired && local.bridge === false) {
      return `<div class="engine-fields">
        ${serverNameFields(local)}
        <p class="field-hint">Serveur vocal branché : <code>${e(local.url)}</code>. Il doit rester lancé pendant les appels. <button class="link-button" type="button" data-settings="voice-unpair">Le débrancher</button></p>
      </div>`;
    }
    if (local.paired) {
      return `<div class="engine-fields">
        ${field(`<label for="voice-local">Voix</label>`, `<select id="voice-local">${voices}</select>`)}
        <p class="field-hint">Pont vocal branché : <code>${e(local.url)}</code>. Il doit rester lancé pendant les appels. <button class="link-button" type="button" data-settings="voice-unpair">Le débrancher</button></p>
      </div>`;
    }
    return `<div class="engine-fields">
      <ol class="setup-steps">
        <li><strong>Télécharge le pont vocal</strong> : un seul fichier Python, qui fait tourner Whisper (il t’entend) et Piper (il te parle) sur ton ordinateur. <a class="text-button" href="api/voice/pont" download>${icon("download")}kenobi-voice.py</a></li>
        <li><strong>Lance-le</strong> dans un terminal, depuis ton dossier de téléchargements : <code>python3 kenobi-voice.py</code> (Python 3.10 à 3.14 pour la première installation, 3.8 ou plus ensuite ; <code>py kenobi-voice.py</code> sous Windows). La première fois, il installe Whisper et Piper : environ 1,1 Go, quelques minutes.</li>
        <li><strong>Colle le code</strong> qu’il affiche sous « Code à coller dans Kenobi » : il sert une seule fois. Le pont peut aussi ouvrir Kenobi déjà branché.</li>
      </ol>
      ${field(`<label for="voice-local-code">Code du pont vocal</label>`, `<input id="voice-local-code" type="password" autocomplete="off" spellcheck="false" placeholder="8196-…">`)}
      ${local.unconfirmed ? importedAddress(local.url, "si c’est bien celle de ton serveur vocal, saisis-la de nouveau ci-dessous") : ""}
      <details class="voice-custom" ${local.unconfirmed ? "open" : ""}><summary>Un autre serveur vocal compatible OpenAI</summary>
        ${field(`<label for="voice-local-url">Adresse</label>`, `<input id="voice-local-url" type="url" autocomplete="off" spellcheck="false" placeholder="http://127.0.0.1:8000">`, "Un serveur qui répond à /v1/audio/transcriptions et /v1/audio/speech (Speaches, LocalAI…).")}
        ${field(`<label for="voice-local-token">Clé (facultative)</label>`, `<input id="voice-local-token" type="password" autocomplete="off" spellcheck="false">`)}
        ${serverNameFields(local)}
      </details>
    </div>`;
  }

  function localVoiceBlock() {
    if (web()) return bridgeVoiceBlock();
    const local = voiceStatus?.local || {};
    if (local.installing) {
      const percent = Number.isFinite(local.percent) ? local.percent : 0;
      return `<div class="install-progress" role="status"><div class="progress-track"><span style="width:${percent}%"></span></div><span class="progress-label">${e(local.stepLabel || "Installation…")}</span></div>`;
    }
    if (local.installed) {
      const voices = info.localVoices.map((item) => `<option value="${e(item.id)}" ${item.id === info.voice.local.voice ? "selected" : ""}>${e(item.label)}</option>`).join("");
      return `<div class="engine-fields">${field(`<label for="voice-local">Voix</label>`, `<select id="voice-local">${voices}</select>`)}<p class="field-hint">Installée : Piper (${e(local.voice)}) pour parler, Whisper « ${e(local.stt)} » pour entendre.</p></div>`;
    }
    return `<div class="engine-fields">
      ${local.error ? `<p class="sheet-warning">${icon("info")}<span>${e(local.error)}</span></p>` : ""}
      <p class="field-hint">Pas encore installée : un environnement Python à part, une voix française et un modèle de transcription (environ 1,1 Go, quelques minutes). Rien d’autre n’est modifié.</p>
      <div class="field-row"><button class="button secondary" type="button" data-settings="install-voice" ${info.editable ? "" : "disabled"}>${icon("download")}Installer la voix locale</button><code class="install-command">${e(local.command || "")}</code></div>
    </div>`;
  }

  const NO_ELEVEN_VOICES = `<option value="">Charge d’abord les voix du compte</option>`;

  // The voices of the ElevenLabs account, and the saved one even when the list does not hold it (yet).
  function elevenVoiceOptions(selected) {
    const saved = info.voice.elevenlabs;
    return [
      ...(saved.voice && !elevenVoices.some((item) => item.id === saved.voice) ? [{ id: saved.voice, name: saved.voiceName || saved.voice }] : []),
      ...elevenVoices
    ].map((item) => `<option value="${e(item.id)}" data-name="${e(item.name)}" ${item.id === selected ? "selected" : ""}>${e(item.name)}${item.language ? ` · ${e(item.language)}` : ""}${item.gender ? ` · ${e(item.gender)}` : ""}</option>`).join("");
  }

  // Only the block of the local voice is drawn again (install, pairing): the rest of the tab keeps what was typed.
  function refreshLocalVoice() {
    const body = document.querySelector('.engine-body[data-engine="local"]');
    if (body) body.innerHTML = localVoiceBlock();
  }

  // The card and the body of the engine that is chosen; the other bodies are hidden.
  function syncEngines() {
    const chosen = document.querySelector('input[name="voice-engine"]:checked')?.value;
    document.querySelectorAll(".engine-card").forEach((card) => card.classList.toggle("is-selected", card.querySelector("input").checked));
    document.querySelectorAll(".engine-body").forEach((body) => { body.hidden = body.dataset.engine !== chosen; });
  }

  function renderVoice() {
    const voice = info.voice;
    const locked = !info.editable;
    const engine = (id, title, text, body) => `
      <label class="engine-card ${voice.engine === id ? "is-selected" : ""}">
        <input type="radio" name="voice-engine" value="${id}" ${voice.engine === id ? "checked" : ""}>
        <span class="engine-copy"><strong>${title}</strong><span>${text}</span></span>
      </label>
      <div class="engine-body" data-engine="${id}" ${voice.engine === id ? "" : "hidden"}>${body}</div>`;
    const mistralVoices = info.mistralVoices.map((item) => `<option value="${e(item.id)}" ${item.id === voice.mistral.voice ? "selected" : ""}>${e(item.label)}</option>`).join("");
    // No key of its own: it is the model's key if the model is Mistral's, else the server's environment (server only).
    const borrowed = voice.mistral.hasKey && !voice.mistral.ownKey;
    const shared = borrowed && info.ai.provider === "mistral";
    const fromEnvironment = borrowed && !shared;
    const mistral = `<div class="engine-fields">
      ${field(`<label for="voice-mistral-key">Clé d’API Mistral</label>`, `<input id="voice-mistral-key" type="password" autocomplete="off" spellcheck="false" placeholder="${voice.mistral.hasKey ? (shared ? "Celle du modèle Mistral est utilisée" : fromEnvironment ? "Celle de l’environnement du serveur est utilisée" : "Clé enregistrée — laisse vide pour la garder") : "Colle ta clé ici"}">`,
        shared ? "La clé Mistral du modèle sert aussi à la voix." : fromEnvironment ? "Clé trouvée dans l’environnement du serveur." : `<a href="https://console.mistral.ai/api-keys" target="_blank" rel="noopener noreferrer">Obtenir une clé chez Mistral</a>`)}
      ${field(`<label for="voice-mistral-voice">Voix</label>`, `<select id="voice-mistral-voice">${mistralVoices}</select>`, "Voix françaises préréglées de Voxtral.")}
    </div>`;
    const elevenOptions = elevenVoiceOptions(voice.elevenlabs.voice);
    const eleven = `<div class="engine-fields">
      ${field(`<label for="voice-eleven-key">Clé d’API ElevenLabs</label>`, `<input id="voice-eleven-key" type="password" autocomplete="off" spellcheck="false" placeholder="${voice.elevenlabs.hasKey ? "Clé enregistrée — laisse vide pour la garder" : "Colle ta clé ici"}">`,
        `<a href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noopener noreferrer">Obtenir une clé chez ElevenLabs</a>`)}
      ${field(`<label for="voice-eleven-voice">Voix</label>`, `<div class="field-row"><select id="voice-eleven-voice">${elevenOptions || NO_ELEVEN_VOICES}</select><button class="button secondary" type="button" data-settings="load-voices">${icon("repeat")}Charger les voix</button></div>`, `<span id="voice-eleven-note">${VOICES_NOTE}</span>`)}
    </div>`;
    return `
      <p class="sheet-intro">Pour l’appel avec Kenobi : il t’entend (transcription) et te répond à voix haute (synthèse). ${web()
        ? "Deux possibilités : Whisper sur ton ordinateur, gratuit et privé, avec le pont vocal ; ou une clé d’API vocale, Mistral (Voxtral) ou ElevenLabs."
        : cloud()
          ? "Avec ton compte, la voix passe par une clé d’API : Mistral (Voxtral) ou ElevenLabs. Comme celle du modèle, ta clé est chiffrée sur le serveur."
          : "La voix locale tourne sur cet ordinateur ; les deux autres passent par une clé d’API."}</p>
      ${lostKeyWarning("voice.", "Une clé de la voix enregistrée n’a pas pu être relue : colle-la de nouveau.")}
      ${info.vault?.locked ? renderUnlock() : ""}
      ${locked ? `<p class="sheet-warning">${icon("lock")}<span>Les réglages se modifient depuis l’ordinateur qui héberge Kenobi (http://127.0.0.1).</span></p>` : ""}
      <fieldset class="field-set" ${locked ? "disabled" : ""}>
        <div class="engine-list" role="radiogroup" aria-label="Moteur de voix">
          ${cloud() ? "" : engine("local", web() ? "Whisper sur ton ordinateur" : "Voix locale", web() ? "Gratuit, sans compte : le son ne quitte pas ton ordinateur. Un petit programme à lancer." : "Sur cet ordinateur, sans compte : rien ne sort de la machine.", localVoiceBlock())}
          ${engine("mistral", "Voxtral · Mistral", "Voix française naturelle et transcription rapide, par l’API de Mistral.", mistral)}
          ${engine("elevenlabs", "ElevenLabs", "Grand choix de voix, par l’API d’ElevenLabs.", eleven)}
        </div>
        <label class="check-row"><input id="voice-swiss" type="checkbox" ${voice.swissNumbers ? "checked" : ""}><span>Dire les nombres à la suisse (septante, huitante, nonante)</span></label>
        <label class="check-row"><input id="voice-fillers" type="checkbox" ${voice.fillers ? "checked" : ""}><span>Une courte phrase d’attente quand la réponse tarde (« Voyons voir. »)</span></label>
        <div class="sheet-actions"><span class="sheet-status" id="voice-status-line" role="status"></span><button class="button secondary" type="button" data-settings="test-voice">${icon("volume")}Écouter la voix</button><button class="button primary" type="button" data-settings="save-voice">${icon("check")}Enregistrer</button></div>
      </fieldset>
      <p class="sheet-note">${icon("info")}<span>${web()
        ? "Le micro n’est ouvert que pendant un appel. Avec une clé d’API, ce que tu dis part chez ce fournisseur pour être transcrit ; avec le pont vocal, rien ne sort de ton ordinateur."
        : cloud()
          ? "Le micro n’est ouvert que pendant un appel. Ce que tu dis part chez le fournisseur de la voix pour être transcrit ; rien n’est gardé sur le serveur."
          : "Le micro n’est ouvert que pendant un appel, et seulement sur une page sûre : l’ordinateur qui héberge Kenobi (http://127.0.0.1) ou une adresse en HTTPS."}</span></p>`;
  }

  function voicePatch() {
    const engine = document.querySelector('input[name="voice-engine"]:checked')?.value || info.voice.engine;
    const patch = { engine, swissNumbers: $("voice-swiss").checked, fillers: $("voice-fillers").checked, mistral: {}, elevenlabs: {}, local: {} };
    if ($("voice-local")) patch.local.voice = $("voice-local").value;
    for (const name of ["sttModel", "ttsModel", "ttsVoice"]) if ($(`voice-local-${name}`)) patch.local[name] = $(`voice-local-${name}`).value.trim();
    // A code left in the field while another engine is chosen must not keep that engine from being saved.
    if (engine === "local" && $("voice-local-code")?.value.trim()) patch.local.code = $("voice-local-code").value.trim();
    else if ($("voice-local-url")?.value.trim()) {
      patch.local.url = $("voice-local-url").value.trim();
      patch.local.token = $("voice-local-token")?.value.trim() || "";
    }
    if ($("voice-mistral-voice")) patch.mistral.voice = $("voice-mistral-voice").value;
    if ($("voice-mistral-key")?.value.trim()) patch.mistral.apiKey = $("voice-mistral-key").value.trim();
    const select = $("voice-eleven-voice");
    if (select) {
      patch.elevenlabs.voice = select.value;
      patch.elevenlabs.voiceName = select.selectedOptions[0]?.dataset.name || "";
    }
    if ($("voice-eleven-key")?.value.trim()) patch.elevenlabs.apiKey = $("voice-eleven-key").value.trim();
    return patch;
  }

  // The code of the voice bridge serves once: what the bridge gives for it is what is saved. It takes the place of the
  // code in the field, for the next time the same form is saved (« Écouter la voix », then « Enregistrer »).
  async function redeemTyped(local) {
    if (!local.code) return;
    const typed = local.code;
    local.code = await window.KenobiVoice.redeemCode(typed);
    const input = $("voice-local-code");
    if (input?.value.trim() === typed) input.value = local.code;
  }

  async function saveVoice({ quiet = false } = {}) {
    const untouched = watch("voice");
    try {
      const patch = voicePatch();
      await redeemTyped(patch.local);
      await requestSettings("api/settings", { voice: patch });
      voiceStatus = await requestJson("api/voice/status");
      hooks.onSaved(info);
      if (!quiet) {
        if (untouched() && shownTab === "voice") renderPanel({ discard: "voice" });
        else if (untouched()) delete drafts.voice;
        tellSaved("voice-status-line", untouched)(voiceStatus.ready ? "Enregistré : la voix est prête." : voiceStatus.problem, voiceStatus.ready ? "ok" : "error");
      }
      return true;
    } catch (error) {
      setStatus("voice-status-line", C.userMessage(error), "error");
      return false;
    }
  }

  async function unpairVoice() {
    await requestSettings("api/settings", { voice: { local: { clear: true } } });
    hooks.onSaved(info);
    refreshLocalVoice();
  }

  async function testVoice() {
    if (!(await saveVoice({ quiet: true }))) return;
    setStatus("voice-status-line", "Kenobi prépare sa voix…");
    try {
      const sample = await requestJson("api/voice/test", {});
      const audio = new Audio(`data:${sample.mime};base64,${sample.audio}`);
      await audio.play();
      setStatus("voice-status-line", `« ${sample.text} »`, "ok");
    } catch (error) {
      setStatus("voice-status-line", C.userMessage(error), "error");
    }
  }

  // Like the models, the voices of an account go away with its key: only the saved one stays in the list.
  function forgetVoices() {
    turn("voices");
    release("load-voices");
    elevenVoices = [];
    $("voice-eleven-voice").innerHTML = elevenVoiceOptions(info.voice.elevenlabs.voice) || NO_ELEVEN_VOICES;
    setStatus("voice-eleven-note", VOICES_NOTE);
  }

  async function loadVoices() {
    const last = turn("voices");
    setStatus("voice-eleven-note", "Lecture des voix…");
    try {
      const data = await requestJson("api/voice/voices", { apiKey: $("voice-eleven-key")?.value.trim() || "" });
      if (!last()) return;
      elevenVoices = data.voices || [];
      // Only the list of voices is drawn again: the engine, the keys and the boxes ticked stay as they are.
      const select = $("voice-eleven-voice");
      if (select) {
        const known = (id) => id && (id === info.voice.elevenlabs.voice || elevenVoices.some((item) => item.id === id));
        const chosen = [select.value, info.voice.elevenlabs.voice].find(known) || elevenVoices[0]?.id || "";
        select.innerHTML = elevenVoiceOptions(chosen) || NO_ELEVEN_VOICES;
        select.value = chosen;
      }
      setStatus("voice-eleven-note", `${elevenVoices.length} voix dans ce compte.`);
    } catch (error) {
      if (last()) setStatus("voice-eleven-note", C.userMessage(error), "error");
    }
  }

  async function installVoice() {
    try {
      voiceStatus = await requestJson("api/voice/install", {});
      refreshLocalVoice();
      pollInstall();
    } catch (error) {
      setStatus("voice-status-line", C.userMessage(error), "error");
    }
  }

  // Where the installation stands, every second and a half while the dialog is open; a server that no longer answers is
  // asked less and less often.
  function pollInstall(failures = 0) {
    clearTimeout(pollTimer);
    if (!$("settings-dialog").open) return;
    const last = turn("install");
    pollTimer = setTimeout(async () => {
      const status = await requestJson("api/voice/status").catch(() => null);
      if (!last()) return;
      if (!status) {
        setStatus("voice-status-line", "Le serveur ne répond plus : Kenobi réessaie tout seul.", "error");
        return pollInstall(failures + 1);
      }
      if (failures) setStatus("voice-status-line", "");
      voiceStatus = status;
      if (tab === "voice") refreshLocalVoice();
      if (voiceStatus.local?.installing) pollInstall();
      else hooks.onSaved(info);
    }, Math.min(1500 * 2 ** failures, 30000));
  }

  // Profil

  function renderProfile() {
    const learner = info.learner;
    return `
      <p class="sheet-intro">Ce que Kenobi sait de toi dès la première séance. Le reste, il l’apprend en travaillant avec toi et le note dans la mémoire de chaque cours.</p>
      <fieldset class="field-set" ${info.editable ? "" : "disabled"}>
        ${field(`<label for="learner-name">Ton prénom</label>`, `<input id="learner-name" type="text" maxlength="40" autocomplete="given-name" value="${e(learner.name)}" placeholder="Comment Kenobi t’appelle">`)}
        ${field(`<label for="learner-about">À propos de toi</label>`, `<textarea id="learner-about" rows="4" maxlength="600" placeholder="Ton niveau, ton métier, pourquoi tu apprends, ce que tu veux construire…">${e(learner.about)}</textarea>`, "Envoyé à Kenobi avec chaque message : reste bref.")}
        <div class="sheet-actions"><span class="sheet-status" id="profile-status" role="status"></span><button class="button primary" type="button" data-settings="save-profile">${icon("check")}Enregistrer</button></div>
      </fieldset>
      ${window.KenobiSounds ? `
      <div class="field-set settings-sounds">
        <span class="field-label">Sons</span>
        <label class="check-row"><input id="sounds-enabled" type="checkbox" ${window.KenobiSounds.enabled() ? "checked" : ""}><span>Un petit son pour les réponses aux QCM et les exercices que tu montres à Kenobi. Réglage gardé dans ce navigateur.</span></label>
      </div>` : ""}`;
  }

  async function saveProfile() {
    const untouched = watch("profile");
    try {
      await requestSettings("api/settings", { learner: { name: $("learner-name").value, about: $("learner-about").value } });
      hooks.onSaved(info);
      tellSaved("profile-status", untouched)("Enregistré.", "ok");
    } catch (error) {
      setStatus("profile-status", C.userMessage(error), "error");
    }
  }

  // Web version: everything lives in this browser; a backup file moves it or keeps it safe (never the keys).
  function renderData() {
    return `
      ${storageWarning()}
      <p class="sheet-intro">Dans la version web, tes cours, tes séances et la mémoire de Kenobi restent <strong>dans ce navigateur</strong>, sur cet ordinateur. Fais une sauvegarde de temps en temps : elle sert aussi à continuer sur un autre ordinateur ou un autre navigateur.</p>
      <div class="sheet-actions data-actions"><a class="button secondary" href="api/backup" download>${icon("download")}Exporter mes données</a><button class="button secondary" type="button" data-settings="pick-backup">${icon("upload")}Importer une sauvegarde</button><input id="backup-file" class="sr-only" type="file" accept=".json,application/json" tabindex="-1" aria-hidden="true"></div>
      <span class="sheet-status" id="data-status" role="status"></span>
      <p class="field-hint">La sauvegarde contient tes cours, tes séances, la mémoire, les cours retirés (la corbeille gardée dans ce navigateur) et tes réglages, jamais tes clés. Importer une sauvegarde remplace ce que ce navigateur contient.</p>
      <p class="sheet-note">${icon("info")}<span>Effacer les données du site dans le navigateur efface aussi Kenobi : pense à exporter avant.</span></p>`;
  }

  // A backup replaces everything this browser holds and cannot be undone: it is confirmed first.
  async function askBackup(input) {
    const file = input.files[0];
    input.value = ""; // the same file can be chosen again
    if (!file) return;
    if (file.size > MAX_BACKUP) return setStatus("data-status", "Cette sauvegarde est trop lourde pour ce navigateur : 128 Mio au plus.", "error");
    const yes = await confirm({
      title: "Remplacer les données de ce navigateur ?",
      text: `« ${file.name} » remplace tes cours, tes séances, la mémoire de Kenobi et tes réglages dans ce navigateur. Ce que tu as maintenant sera perdu : exporte-le d’abord si tu veux pouvoir y revenir.`,
      confirmLabel: "Remplacer mes données", danger: true
    });
    if (yes) once("pick-backup", () => importBackup(file), "data-status");
  }

  async function importBackup(file) {
    setStatus("data-status", "Lecture de la sauvegarde…");
    const response = await fetch("api/backup", { method: "POST", headers: { "Content-Type": "application/json" }, body: file });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw C.httpError(response, data);
    setStatus("data-status", `Sauvegarde importée : ${data.courses} cours. Rechargement…`, "ok");
    setTimeout(() => window.location.reload(), 900);
  }

  // The dialog opens or closes: what was typed in it goes away, and so does an answer still awaited by the last opening.
  function forgetPanel() {
    clearTimeout(pollTimer);
    turn("install");
    ready = false;
    drafts = {};
    shownTab = "";
    return turn("opening");
  }

  // `discard` names a panel whose typed values have just been saved: they are not carried over.
  function renderPanel({ discard = "" } = {}) {
    const body = $("settings-body");
    if (!body || !ready) return;
    const panel = tab === "voice" ? "voice" : tab === "profile" ? "profile" : tab === "data" && web() ? "data" : "ai";
    const refocus = keepFocus("#settings-body");
    if (shownTab && shownTab !== discard) drafts[shownTab] = typedValues();
    delete drafts[discard];
    body.innerHTML = panel === "voice" ? renderVoice() : panel === "profile" ? renderProfile() : panel === "data" ? renderData() : renderAi();
    shownTab = panel;
    const typed = drafts[panel];
    if (typed) putValues(typed); // the provider comes back first: the fields below depend on it
    if (panel === "ai") renderProviderFields();
    if (typed) {
      putValues(typed);
      syncEngines();
    }
    pending.forEach((ticket, action) => setDisabled(action, true));
    if (panel === "voice" && voiceStatus?.local?.installing) pollInstall();
    refocus();
  }

  function selectTab(name, { focus = false } = {}) {
    tab = name;
    document.querySelectorAll("#settings-dialog [role=tab]").forEach((button) => {
      const selected = button.dataset.tab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected && focus) button.focus();
    });
    $("settings-body").setAttribute("aria-labelledby", `settings-tab-${tab}`);
    renderPanel();
  }

  async function openSettings(wanted) {
    const dialog = $("settings-dialog");
    const last = forgetPanel();
    forgetModels(); // the key they were asked for may only have been typed
    dialog.innerHTML = `
      <div class="sheet-head"><h2 id="settings-title">Réglages</h2><button class="icon-button" type="button" data-settings="close" aria-label="Fermer les réglages">${icon("close")}</button></div>
      <div class="sheet-tabs" role="tablist" aria-label="Réglages">
        <button type="button" role="tab" id="settings-tab-ai" aria-controls="settings-body" data-tab="ai">${icon("bot")}Modèle d’IA</button>
        <button type="button" role="tab" id="settings-tab-voice" aria-controls="settings-body" data-tab="voice">${icon("volume")}Voix</button>
        <button type="button" role="tab" id="settings-tab-profile" aria-controls="settings-body" data-tab="profile">${icon("memory")}Profil</button>
        <button type="button" role="tab" id="settings-tab-data" aria-controls="settings-body" data-tab="data" ${window.KENOBI_BACKEND === "browser" ? "" : "hidden"}>${icon("download")}Données</button>
      </div>
      <div class="sheet-body" id="settings-body" role="tabpanel" tabindex="-1" autofocus><div class="loading-state"><span class="loading-line"></span><span class="loading-line short"></span></div></div>`;
    selectTab(["ai", "voice", "profile", "data"].includes(wanted) ? wanted : "ai");
    if (!dialog.open) dialog.showModal();
    try {
      const [, status] = await Promise.all([load(), requestJson("api/voice/status")]);
      if (!last()) return;
      voiceStatus = status;
      ready = true;
      renderPanel();
    } catch (error) {
      if (last()) $("settings-body").innerHTML = `<p class="sheet-warning">${icon("info")}<span>${e(C.userMessage(error))}</span></p>`;
    }
  }

  function handleSettingsClick(event) {
    const tabButton = event.target.closest("[role=tab]");
    if (tabButton) {
      selectTab(tabButton.dataset.tab);
      return;
    }
    const choice = event.target.closest("[data-model]");
    if (choice) {
      turn("ai");
      $("ai-model").value = choice.dataset.model;
      renderModels();
      return;
    }
    const action = event.target.closest("[data-settings]")?.dataset.settings;
    if (action === "close") $("settings-dialog").close();
    else if (action === "load-models") once(action, loadModels);
    else if (action === "save-ai") once(action, saveAi);
    else if (action === "forget-ai-key") once(action, forgetAiKey, "ai-status");
    else if (action === "save-voice") once(action, saveVoice);
    else if (action === "test-voice") once(action, testVoice);
    else if (action === "load-voices") once(action, loadVoices);
    else if (action === "install-voice") once(action, installVoice);
    else if (action === "voice-unpair") once(action, unpairVoice, "voice-status-line");
    else if (action === "save-profile") once(action, saveProfile);
    else if (action === "pick-backup") $("backup-file")?.click();
    else if (action === "vault-unlock") once(action, unlockVault, "vault-unlock-status");
    else if (action === "vault-save") once(action, saveVault, "vault-status");
    else if (action === "vault-forget") once(action, forgetKeys, "vault-status");
  }

  // Only the fieldset of a tab goes with its « Enregistrer »: the vault and the sounds apply their choices themselves.
  function noteChange(event) {
    if (event.target.closest("fieldset")) turn(shownTab);
  }

  function handleSettingsChange(event) {
    noteChange(event);
    if (event.target.id === "ai-provider") {
      forgetModels();
      $("ai-model").value = info.ai.provider === event.target.value ? info.ai.model : "";
      setStatus("ai-status", "");
      renderProviderFields();
    } else if (event.target.name === "vault-mode") {
      document.querySelectorAll(".vault-box .engine-card").forEach((card) => card.classList.toggle("is-selected", card.querySelector("input").checked));
      const pass = document.querySelector(".vault-pass");
      if (pass) pass.hidden = event.target.value !== "passphrase";
    } else if (event.target.id === "backup-file") {
      askBackup(event.target);
    } else if (event.target.name === "voice-engine") {
      syncEngines();
    } else if (event.target.id === "sounds-enabled") {
      window.KenobiSounds?.setEnabled(event.target.checked);
      if (event.target.checked) window.KenobiSounds?.play("success");
    }
  }

  function handleSettingsInput(event) {
    noteChange(event);
    if (event.target.id === "ai-model") renderModels({ typing: true });
    else if (event.target.id === "ai-key" || event.target.id === "ai-base") forgetModels();
    else if (event.target.id === "voice-eleven-key") forgetVoices();
  }

  // ── Import d'un cours ─────────────────────────────────────────────────────

  // What the model is doing: drawn with the dialog, then written again as its answer arrives.
  const analysisLabel = (state) => (state.stage === "analysis"
    ? `Analyse par ${info?.ai?.model || "le modèle"}…${state.received ? ` ${state.received.toLocaleString("fr-FR")} caractères reçus` : ""}`
    : "Lecture des titres du document…");
  const writingLabel = (state) => `${info?.ai?.model || "Le modèle"} écrit le cours…${state.draft ? ` ${state.draft.length.toLocaleString("fr-FR")} caractères` : ""}`;
  const progressBar = (label) => `<div class="install-progress" role="status"><div class="progress-track is-indeterminate"><span></span></div><span class="progress-label">${e(label)}</span></div>`;

  function setProgress(label) {
    const line = document.querySelector("#import-dialog .progress-label");
    if (line) line.textContent = label;
  }

  function renderImport() {
    const dialog = $("import-dialog");
    const state = importState;
    const ai = info?.ai;
    const analysed = Boolean(ai?.configured);
    let body;
    if (state.course) {
      const course = state.course;
      const lessons = course.modules.reduce((sum, module) => sum + module.lessons.length, 0);
      const tools = C.courseTools(course);
      body = `
        ${state.notice ? `<p class="sheet-warning">${icon("info")}<span>${e(state.notice)}</span></p>` : ""}
        <section class="import-result" aria-label="Cours analysé">
          <div class="import-result-head"><span class="course-monogram" aria-hidden="true">${e(C.courseMonogram(course))}</span><div><h3>${e(course.title)}</h3><p>${e(course.description || "")}</p></div></div>
          <dl class="import-facts">
            <div><dt>Plan</dt><dd>${C.plural(course.modules.length, "module")} · ${C.plural(lessons, "leçon")}</dd></div>
            <div><dt>Outils</dt><dd>${tools.terminal ? `Éditeur et terminal · ${e(tools.label)}` : "Sans terminal"}</dd></div>
            <div><dt>Niveau</dt><dd>${e(course.level)}</dd></div>
          </dl>
          ${course.goals.length ? `<h4>Objectifs</h4><ul class="import-goals">${course.goals.slice(0, 5).map((goal) => `<li>${e(goal)}</li>`).join("")}</ul>` : ""}
          <h4>Modules</h4>
          <ol class="import-modules">${course.modules.slice(0, 12).map((module) => `<li><strong>${e(module.title)}</strong><span>${C.plural(module.lessons.length, "leçon")}</span></li>`).join("")}${course.modules.length > 12 ? `<li><span>… et ${C.plural(course.modules.length - 12, "autre")}</span></li>` : ""}</ol>
        </section>
        <div class="sheet-actions"><button class="button ghost" type="button" data-import="reset">Choisir un autre document</button><button class="button primary" type="button" data-import="accept">${icon("check")}Ajouter ce cours</button></div>`;
    } else if (state.mode === "write") {
      body = renderWrite(state, ai, analysed);
    } else {
      body = `
        <p class="sheet-intro">Donne à Kenobi le document Markdown d’un cours d’informatique ou de code : ses objectifs, ses modules, ses leçons. Il en tire le plan, ce que chaque leçon doit t’apprendre, et ouvre une mémoire propre à ce cours.</p>
        <button class="drop-zone ${state.text ? "has-file" : ""}" id="import-drop" type="button" data-import="pick-file" ${state.running ? "disabled" : ""}>
          ${icon(state.text ? "file" : "upload")}
          ${state.text ? `<strong>${e(state.name)}</strong><span>${C.plural(state.lines, "ligne", state.lines.toLocaleString("fr-FR"))} · clique pour changer de fichier</span>` : `<strong>Dépose le fichier .md du cours</strong><span>ou clique pour le choisir</span>`}
        </button>
        <input id="import-file" class="sr-only" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" tabindex="-1" aria-hidden="true">
        ${state.error ? `<p class="sheet-warning is-error">${icon("info")}<span>${e(state.error)}</span></p>` : ""}
        <p class="sheet-note">${icon(analysed ? "spark" : "info")}<span>${analysed ? `Analyse par <strong>${e(ai.model)}</strong> (${e(ai.label)}). Le document part chez ce fournisseur.` : `Aucun modèle d’IA branché : le plan sera tiré des titres du document (## module, ### leçon). <button class="link-button" type="button" data-import="settings">Brancher un modèle</button>`}</span></p>
        ${state.running ? progressBar(analysisLabel(state)) : ""}
        <details class="format-help">
          <summary>${icon("info")}Le format d’un cours, et comment en faire écrire un par une IA</summary>
          <p>Un cours est un seul document Markdown : un titre <code>#</code>, une description, le niveau et les outils, les objectifs, puis des modules <code>##</code> qui contiennent des leçons <code>###</code>, chacune avec son objectif, ses notions et un exercice type.</p>
          <pre class="format-sample"><code>${e(FORMAT_SAMPLE)}</code></pre>
          <p>Tu peux l’écrire toi-même à partir du modèle de document, le faire écrire par ton IA dans l’onglet « Écrire avec mon IA », ou par une autre IA (ChatGPT, Claude, Le Chat…) : copie la consigne ci-dessous, colle-la dans la conversation, ajoute ce que tu veux apprendre, et enregistre sa réponse dans un fichier <code>.md</code>.</p>
          <div class="sheet-actions format-actions"><button class="button secondary" type="button" data-import="copy-prompt">${icon("copy")}Copier la consigne pour une IA</button><span class="sheet-status" id="prompt-status" role="status"></span></div>
        </details>
        <p class="sheet-note">${icon("book")}<span>Pas de cours sous la main ? La bibliothèque officielle des cours de Kenobi arrive bientôt. En attendant, des cours prêts à importer t’attendent dans la <a href="${LIBRARY_URL}" target="_blank" rel="noopener noreferrer">bibliothèque du projet</a>.</span></p>
        <div class="sheet-actions"><a class="text-button" href="api/courses/template" download>${icon("download")}Modèle de document</a><button class="button primary" type="button" data-import="run" ${state.text && !state.running ? "" : "disabled"}>${icon("spark")}${state.running ? "Analyse en cours…" : "Analyser et créer le cours"}</button></div>`;
    }
    // While the model works, the other tab cannot be chosen: what it is writing or analysing stays on screen.
    const tabButton = (mode, label) => `<button type="button" role="tab" id="import-tab-${mode}" aria-controls="import-body" data-import-mode="${mode}" ${mode === state.mode
      ? `aria-selected="true" tabindex="0"` : `aria-selected="false" tabindex="-1" ${state.running || state.writing ? "disabled" : ""}`}>${label}</button>`;
    const tabs = state.course ? "" : `
      <div class="sheet-tabs" role="tablist" aria-label="Ajouter un cours">
        ${tabButton("file", `${icon("upload")}Importer un document`)}
        ${tabButton("write", `${icon("spark")}Écrire avec mon IA`)}
      </div>`;
    const refocus = keepFocus("#import-dialog", "#import-body");
    dialog.innerHTML = `
      <div class="sheet-head"><h2 id="import-title">Ajouter un cours</h2><button class="icon-button" type="button" data-import="close" aria-label="Fermer">${icon("close")}</button></div>${tabs}
      <div class="sheet-body" id="import-body" ${state.course ? "" : `role="tabpanel" aria-labelledby="import-tab-${state.mode}"`} tabindex="-1" autofocus>${body}</div>`;
    refocus();
  }

  function selectImportTab(mode) {
    if (mode === importState.mode) return;
    turn("file");
    if (importState.mode === "write") importState.wish = $("course-wish")?.value || importState.wish;
    Object.assign(importState, { mode, error: "" });
    renderImport();
    $(`import-tab-${mode}`).focus();
  }

  // Sends a request answered by events, and hands them over as they arrive until `onEvent` returns true or the answer ends.
  async function readEvents(path, body, signal, onEvent) {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, signal, body: JSON.stringify(body) });
    if (!response.ok || !response.body) throw C.httpError(response, await response.json().catch(() => ({})));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const eventsOf = C.eventReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const event of eventsOf(decoder.decode(value, { stream: true }))) if (onEvent(event)) return;
    }
  }

  // « Écrire avec mon IA » : the learner says what they want to learn, the plugged model writes the course document
  // in Kenobi's format (api/courses/write), the learner reads or edits it, then it is imported like a file.
  function renderWrite(state, ai, analysed) {
    const writing = state.writing;
    const actions = writing
      ? `<button class="button secondary" type="button" data-import="stop-write">${icon("stop")}Arrêter</button>`
      : state.draft
        ? `<button class="button ghost" type="button" data-import="restart-write" ${state.running ? "disabled" : ""}>${icon("repeat")}Recommencer</button><button class="button secondary" type="button" data-import="download-draft">${icon("download")}Télécharger le .md</button><button class="button primary" type="button" data-import="use-draft" ${state.running ? "disabled" : ""}>${icon("check")}${state.running ? "Analyse en cours…" : "Créer ce cours"}</button>`
        : `<button class="button primary" type="button" data-import="write" ${analysed ? "" : "disabled"}>${icon("spark")}Écrire le cours</button>`;
    return `
      <p class="sheet-intro">Dis à ton IA ce que tu veux apprendre : le sujet, ton niveau, ton but, le temps que tu as. Elle écrit le document du cours au format de Kenobi ; tu le relis ou le modifies, puis Kenobi en tire le plan et ouvre le cours.</p>
      ${analysed ? "" : `<p class="sheet-warning">${icon("info")}<span>Branche d’abord un modèle d’IA : c’est lui qui écrit le cours. <button class="link-button" type="button" data-import="settings">Brancher un modèle</button></span></p>`}
      <div class="field"><label class="field-label" for="course-wish">Ce que tu veux apprendre</label>
        <textarea id="course-wish" rows="4" maxlength="4000" ${writing ? "readonly" : ""} placeholder="Exemple : je débute, je veux apprendre à automatiser mes fichiers Excel avec Python, 20 minutes par jour pendant un mois. Je connais un peu les formules.">${e(state.wish)}</textarea></div>
      ${state.draft || writing ? `<div class="field"><label class="field-label" for="course-draft">Le cours écrit par ${e(state.draftModel || ai?.model || "ton IA")}</label>
        <textarea id="course-draft" class="course-draft" rows="14" spellcheck="false" ${writing || state.running ? "readonly" : ""}>${e(state.draft)}</textarea>
        <span class="field-hint">${writing ? "Il s’écrit sous tes yeux." : state.incomplete ? "Ce document est incomplet : termine-le ici avant de créer le cours, ou clique sur « Recommencer »." : "Relis-le : tu peux le modifier ici avant de créer le cours, ou le télécharger pour le garder."}</span></div>` : ""}
      ${state.error ? `<p class="sheet-warning is-error">${icon("info")}<span>${e(state.error)}</span></p>` : ""}
      ${writing ? progressBar(writingLabel(state)) : ""}
      ${analysed ? `<p class="sheet-note">${icon("spark")}<span>Écrit par <strong>${e(ai.model)}</strong> (${e(ai.label)}) : ta demande part chez ce fournisseur.</span></p>` : ""}
      <div class="sheet-actions">${actions}</div>`;
  }

  // What has been written so far. The longer the text, the longer it takes to draw: ten times a second at most, not at
  // each piece that arrives. A reader who went back up is left there.
  function showDraft(state) {
    draftTimer = 0;
    const area = $("course-draft");
    if (importState !== state || !state.writing || !area) return;
    const follows = area.scrollHeight - area.scrollTop - area.clientHeight < 40;
    area.value = state.draft;
    if (follows) area.scrollTop = area.scrollHeight;
    setProgress(writingLabel(state));
  }

  async function writeDraft() {
    const state = importState;
    const wish = $("course-wish")?.value.trim() || "";
    if (state.writing) return;
    Object.assign(state, { wish, draft: "", draftModel: "", error: "", incomplete: false, writing: true, writeController: new AbortController() });
    renderImport();
    try {
      let finished = false;
      await readEvents("api/courses/write", { wish }, state.writeController.signal, ({ type, data }) => {
        if (type === "error") throw new Error(data.message || "Écriture du cours impossible.");
        if (type === "delta") {
          state.draft += data.text || "";
          if (!draftTimer) draftTimer = setTimeout(() => showDraft(state), 100);
        } else if (type === "done") {
          Object.assign(state, { draft: data.markdown || state.draft, draftModel: data.model || "" });
          // `truncated`: the model hit its limit, or the stream ended without any end (see providers.stream_chat).
          if (data.truncated) Object.assign(state, { error: CUT_WRITING, incomplete: true });
          finished = true;
        }
        return finished;
      });
      // No `done` and no `error`: the connection was cut. What was received is kept, but never passes for a whole course.
      if (!finished) throw new Error(state.draft ? CUT_WRITING : "L’écriture a été coupée avant la fin.");
    } catch (error) {
      if (error.name !== "AbortError") state.error = C.userMessage(error);
      if (state.draft) state.incomplete = true;
    }
    state.writing = false;
    state.writeController = null;
    if (importState === state) renderImport();
  }

  function draftName(markdown) {
    const title = /^#\s+(.+)$/m.exec(markdown || "")?.[1] || "cours";
    const slug = C.stripAccents(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "cours";
    return `${slug}.md`;
  }

  // The text of the field is what counts: a field emptied by hand is not given back the draft it started from.
  function draftText() {
    const area = $("course-draft");
    return (area ? area.value : importState.draft || "").replace(/\r\n?/g, "\n");
  }

  function refuseEmptyDraft() {
    Object.assign(importState, {
      wish: $("course-wish")?.value ?? importState.wish, draft: "", draftModel: "", incomplete: false,
      error: "Le document est vide : écris-le, ou demande-en un nouveau avec « Écrire le cours »."
    });
    renderImport();
  }

  function useDraft() {
    const state = importState;
    const text = draftText();
    if (!text.trim()) return refuseEmptyDraft();
    Object.assign(state, { draft: text, text, name: draftName(text), lines: text.split("\n").length, error: "" });
    runImport();
  }

  function downloadDraft() {
    const text = draftText();
    if (!text.trim()) return refuseEmptyDraft();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    link.download = draftName(text);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  // Without the clipboard API (a page in plain HTTP): a field, selected then copied. It goes in the dialog, because the page
  // behind is inert while it is open: the browser would answer yes without having copied anything.
  function copyFromField(text) {
    const active = document.activeElement;
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    $("import-dialog").append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    active?.focus();
    return copied;
  }

  // The instructions given to the plugged model, ready to paste into any other AI (ChatGPT, Claude, Le Chat…).
  async function copyPrompt() {
    const prompt = `${window.KenobiShared?.courses?.AUTHOR_SYSTEM || ""}\n\nCe que je veux apprendre :\n"""\n(décris ici le sujet, ton niveau, ton but et le temps que tu as)\n"""`;
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(prompt);
      else if (!copyFromField(prompt)) throw new Error("copie refusée");
      setStatus("prompt-status", "Consigne copiée : colle-la dans ton IA, ajoute ce que tu veux apprendre.", "ok");
    } catch {
      // The browser refused the clipboard: the text is shown, selected, ready for Ctrl+C.
      setStatus("prompt-status", "Copie automatique refusée par le navigateur : sélectionne le texte ci-dessous (Ctrl+C).", "error");
      const box = document.querySelector("#import-dialog .format-help");
      if (box && !box.querySelector(".prompt-text")) {
        const area = document.createElement("textarea");
        area.className = "prompt-text course-draft";
        area.setAttribute("aria-label", "Consigne à copier");
        area.readOnly = true;
        area.rows = 10;
        area.value = prompt;
        box.append(area);
        area.focus();
        area.select();
      }
    }
  }

  async function openImport() {
    turn("file");
    // Closed too soon, the dialog gives back what was asked for and what the model wrote.
    const before = importState || {};
    before.controller?.abort();
    before.writeController?.abort();
    const { wish = "", draft = "", draftModel = "" } = before;
    const state = { mode: draft ? "write" : "file", name: "", text: "", lines: 0, course: null, notice: "", running: false, controller: null, stage: "", received: 0, error: "",
      wish, draft, draftModel, incomplete: Boolean(before.incomplete || before.writing), writing: false, writeController: null };
    importState = state;
    const dialog = $("import-dialog");
    if (!info) {
      try { await load(); } catch { /* le dialogue le dira au moment d'analyser */ }
      if (importState !== state) return; // asked for again meanwhile: that opening draws the dialog
    }
    renderImport();
    if (!dialog.open) dialog.showModal();
  }

  // Not while the model works: the dialog shows what it is writing or analysing, and the way to stop it.
  const takesFile = () => !importState.running && !importState.writing && !importState.course;

  async function takeFile(file) {
    if (!file || !takesFile()) return;
    const last = turn("file");
    const found = await readCourseFile(file);
    if (!last()) return; // another file was chosen since, or the learner went elsewhere
    Object.assign(importState, { mode: "file", error: "", ...found });
    renderImport();
    $("import-drop")?.focus(); // the page was drawn again: the focus goes back to the button that opened the picker
  }

  // What a chosen file changes in the import: its text, or why it cannot be read.
  async function readCourseFile(file) {
    // In characters, as the import counts them (four bytes each at most). Unknown, the import checks it alone.
    const most = window.KenobiShared?.courses?.MAX_DOCUMENT ?? Infinity;
    const tooLong = { error: `Document trop long (${most.toLocaleString("fr-FR")} caractères au plus) : découpe-le en plusieurs cours.` };
    if (file.size > 4 * most) return tooLong;
    try {
      // Strict decoding: a Windows-1252 file would otherwise give « � » for every accented letter.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).replace(/\r\n?/g, "\n");
      if (text.includes("\u0000")) return { error: "Ce fichier n’est pas un document texte." };
      return Array.from(text).length > most ? tooLong : { name: file.name, text, lines: text.split("\n").length };
    } catch (error) {
      return { error: error instanceof TypeError
        ? "Ce fichier n’est pas en UTF-8 : enregistre-le au format UTF-8, puis dépose-le de nouveau."
        : "Lecture du fichier impossible." };
    }
  }

  async function runImport() {
    const state = importState;
    if (!state.text || state.running) return;
    turn("file");
    Object.assign(state, { running: true, error: "", stage: info?.ai?.configured ? "analysis" : "outline", received: 0, controller: new AbortController() });
    renderImport();
    try {
      await readEvents("api/courses/import", { filename: state.name, markdown: state.text }, state.controller.signal, ({ type, data }) => {
        if (type === "error") throw new Error(data.message || "Import impossible.");
        if (type === "progress") {
          state.stage = data.stage || state.stage;
          state.received = data.received || state.received;
          setProgress(analysisLabel(state));
        } else if (type === "done") Object.assign(state, { course: data.course, notice: data.notice || "" });
        return type === "done";
      });
      if (!state.course) throw new Error("L’analyse a été coupée avant la fin.");
    } catch (error) {
      if (error.name !== "AbortError") state.error = C.userMessage(error);
    }
    state.running = false;
    state.controller = null;
    if (importState === state) renderImport();
  }

  function handleImportClick(event) {
    const tabButton = event.target.closest("[role=tab]");
    if (tabButton) return selectImportTab(tabButton.dataset.importMode);
    const action = event.target.closest("[data-import]")?.dataset.import;
    if (!action) return;
    if (action === "close") $("import-dialog").close();
    else if (action === "run") runImport();
    else if (action === "pick-file") $("import-file")?.click();
    else if (action === "reset") {
      // Back to the file view, with the picker open: the document stays until another one is chosen.
      Object.assign(importState, { course: null, notice: "" });
      renderImport();
      $("import-drop")?.focus();
      $("import-file")?.click();
    }
    else if (action === "write") writeDraft();
    else if (action === "stop-write") importState.writeController?.abort();
    else if (action === "restart-write") { Object.assign(importState, { wish: $("course-wish")?.value || importState.wish, draft: "", draftModel: "", error: "", incomplete: false }); renderImport(); }
    else if (action === "use-draft") useDraft();
    else if (action === "download-draft") downloadDraft();
    else if (action === "copy-prompt") copyPrompt();
    else if (action === "settings") { $("import-dialog").close(); openSettings("ai"); }
    else if (action === "accept") {
      const { course, mode } = importState;
      if (mode === "write") importState = null; // the document written has served
      $("import-dialog").close();
      hooks.onCourse(course);
    }
  }

  // ── Confirmation ──────────────────────────────────────────────────────────

  // One at a time: another question waits for the answer to the first. Shown at once, its words would take the place of the
  // others under the pointer, and the first question would never be answered.
  let lastQuestion = Promise.resolve();
  function confirm(question) {
    const answer = lastQuestion.then(() => ask(question));
    lastQuestion = answer.catch(() => {});
    return answer;
  }

  function ask({ title, text, confirmLabel = "Confirmer", danger = false }) {
    const dialog = $("confirm-dialog");
    dialog.innerHTML = `
      <div class="sheet-head"><h2 id="confirm-title">${e(title)}</h2></div>
      <div class="sheet-body"><p class="sheet-intro">${e(text)}</p>
        <div class="sheet-actions"><button class="button ghost" type="button" data-confirm="no">Annuler</button><button class="button ${danger ? "danger" : "primary"}" type="button" data-confirm="yes">${e(confirmLabel)}</button></div>
      </div>`;
    dialog.showModal();
    dialog.querySelector('[data-confirm="no"]').focus();
    return new Promise((resolve) => { confirmResolve = resolve; });
  }

  function init(options = {}) {
    hooks = { ...hooks, ...options };
    const settingsDialog = $("settings-dialog");
    const importDialog = $("import-dialog");
    const confirmDialog = $("confirm-dialog");
    if (!settingsDialog || !importDialog || !confirmDialog) return;
    settingsDialog.addEventListener("click", handleSettingsClick);
    settingsDialog.addEventListener("change", handleSettingsChange);
    settingsDialog.addEventListener("keydown", (event) => handleTabKeys(event, (button) => selectTab(button.dataset.tab, { focus: true })));
    settingsDialog.addEventListener("input", handleSettingsInput);
    settingsDialog.addEventListener("close", () => {
      if (!settingsDialog.open) forgetPanel(); // the browser says it late: the dialog may be open again
    });
    importDialog.addEventListener("click", handleImportClick);
    importDialog.addEventListener("keydown", (event) => handleTabKeys(event, (button) => selectImportTab(button.dataset.importMode)));
    importDialog.addEventListener("change", (event) => { if (event.target.id === "import-file") takeFile(event.target.files[0]); });
    // What is typed is kept as it comes: the dialog is drawn again by a change of tab, a file dropped, a failed analysis.
    importDialog.addEventListener("input", (event) => {
      if (event.target.id === "course-wish") importState.wish = event.target.value;
      else if (event.target.id === "course-draft") importState.draft = event.target.value;
    });
    importDialog.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (takesFile()) $("import-drop")?.classList.add("is-drop");
      else event.dataTransfer.dropEffect = "none";
    });
    importDialog.addEventListener("dragleave", () => $("import-drop")?.classList.remove("is-drop"));
    importDialog.addEventListener("drop", (event) => {
      event.preventDefault();
      event.stopPropagation();
      $("import-drop")?.classList.remove("is-drop");
      takeFile(event.dataTransfer?.files?.[0]);
    });
    importDialog.addEventListener("close", () => { importState?.controller?.abort(); importState?.writeController?.abort(); });
    confirmDialog.addEventListener("click", (event) => {
      const answer = event.target.closest("[data-confirm]")?.dataset.confirm;
      if (!answer || event.detail > 1) return; // the end of a double click: the question it lands on has just appeared
      confirmDialog.close(answer);
    });
    confirmDialog.addEventListener("close", () => {
      confirmResolve?.(confirmDialog.returnValue === "yes");
      confirmResolve = null;
      confirmDialog.returnValue = "";
    });
  }

  // The voice bridge opens Kenobi with #voix=<port>-<one-time code>: the code is taken like a pasted one.
  async function pairVoice(code) {
    const pairing = await window.KenobiVoice.redeemCode(code);
    await requestSettings("api/settings", { voice: { engine: "local", local: { code: pairing } } });
    hooks.onSaved(info);
    return info;
  }

  window.KenobiSettings = { init, load, open: openSettings, openImport, confirm, pairVoice, info: () => info };
})();
