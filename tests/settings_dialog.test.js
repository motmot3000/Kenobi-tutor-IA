// The settings dialog of settings.js (model, voice, keys, tabs, backup), run in Node with a tiny DOM
// (tests/helpers/settings_dom.js): no browser, no network, the server answered by fake responses.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  mount, publicInfo, webInfo, tick, json, file, later, q, qa, dialogHtml, panelHtml, tabButton, choose, type, pick, VOICE_STATUS, MARKUP, poisoned
} = require("./helpers/settings_app.js");

test("nothing of the settings, of a provider or of a backup reaches the dialog as markup", async () => {
  const names = { sttModel: "whisper", ttsModel: "piper", ttsVoice: "pierre" };
  const local = { voice: "pierre", url: "http://127.0.0.1:8196", ...names };
  const eleven = { hasKey: true, voice: "v1", voiceName: "Léa", model: "m" };
  const variants = {
    "the server": [publicInfo({ ai: { provider: "custom" }, voice: { elevenlabs: eleven } }), "server"],
    "the web version, not paired": [webInfo({ ai: { provider: "custom", unconfirmed: true }, voice: { local: { ...local, paired: false, unconfirmed: true }, elevenlabs: eleven }, vault: { mode: "passphrase", locked: true } }), "browser"],
    "the web version, a paired bridge": [webInfo({ voice: { local: { ...local, paired: true } } }), "browser"],
    "the web version, another speech server": [webInfo({ voice: { local: { ...local, paired: true, bridge: false } } }), "browser"]
  };
  const statuses = [
    { installed: true, voice: "pierre", stt: "small" },
    { installed: false, installing: true, percent: 5, stepLabel: "Téléchargement…" },
    { installed: false, error: "Échec.", command: "python3 installer" }
  ];
  for (const [name, [payload, backend]] of Object.entries(variants)) {
    // What chooses the drawing stays as it is, or most of it would not be drawn.
    const poison = poisoned(payload, ["mode", "engine", "reasoning", "keySource", "provider"]);
    poison.providers.forEach((item, index) => { item.id = payload.providers[index].id; });
    for (const status of statuses) {
      const { settings, doc } = mount({ payload: poison, backend, voiceStatus: poisoned({ ...VOICE_STATUS, local: status }), routes: {
        "api/settings/models": () => json(200, poisoned({ models: [{ id: "gpt-4o", label: "Rapide" }] })),
        "api/voice/voices": () => json(200, poisoned({ voices: [{ id: "v2", name: "Max", language: "fr", gender: "male" }] })),
        "api/settings": (method) => (method === "POST" ? json(400, { error: `Refusé.${MARKUP}` }) : json(200, poison))
      } });
      const drawn = (what) => assert.equal(qa(doc, "img").length, 0, `${name}, ${what}`);
      await settings.open("ai");
      await tick();
      drawn("the model");
      doc.getElementById("ai-model").value = "";
      q(doc, '[data-settings="load-models"]').click();
      await tick();
      assert.equal(qa(doc, "[data-model]").length, 1, "the list of models is drawn");
      drawn("the list of models");
      q(doc, "[data-model]").click();
      q(doc, '[data-settings="save-ai"]').click();
      await tick();
      drawn("a refused model");
      tabButton(doc, "voice").click();
      drawn("the voice");
      q(doc, '[data-settings="load-voices"]').click();
      await tick();
      drawn("the voices of the account");
      tabButton(doc, "profile").click();
      drawn("the profile");
      if (backend === "browser") {
        tabButton(doc, "data").click();
        const input = doc.getElementById("backup-file");
        input.files = [file(`sauvegarde${MARKUP}.json`, "{}")];
        input.emit("change");
        await tick();
        assert.equal(doc.getElementById("confirm-dialog").open, true);
        drawn("the name of a backup file");
      }
    }
  }
});

test("a failure to read the settings and the words of a confirmation are shown as text", async () => {
  const { settings, doc } = mount({ routes: { "api/settings": () => json(500, { error: `Illisible.${MARKUP}` }) } });
  await settings.open("ai");
  await tick();
  assert.match(dialogHtml(doc, "settings-body"), /Illisible/);
  settings.confirm(poisoned({ title: "Supprimer « Cours A » ?", text: "Il quitte Kenobi.", confirmLabel: "Supprimer" }));
  await tick();
  assert.match(dialogHtml(doc, "confirm-dialog"), /Cours A/);
  assert.equal(qa(doc, "img").length, 0);
});

test("the backup is chosen with a button, and replaced only after a confirmation", async () => {
  const { settings, doc, posted } = mount({ payload: webInfo(), backend: "browser",
    routes: { "api/backup": () => json(200, { ok: true, tag: "b-1", courses: 2 }) } });
  await settings.open("data");
  await tick();
  const button = q(doc, '[data-settings="pick-backup"]');
  assert.equal(button.tag, "button");
  const input = doc.getElementById("backup-file");
  assert.ok(!("hidden" in input.attrs));
  button.click();
  assert.ok(doc.clicks.includes(input), "the button opens the file picker");

  input.files = [file("sauvegarde.json", '{"app":"kenobi"}')];
  input.emit("change");
  await tick();
  assert.equal(doc.getElementById("confirm-dialog").open, true, "a confirmation is asked");
  assert.match(dialogHtml(doc, "confirm-dialog"), /sauvegarde\.json/);
  assert.equal(posted("api/backup").length, 0, "nothing is replaced before the answer");
  q(doc, '[data-confirm="no"]').click();
  await tick();
  assert.equal(posted("api/backup").length, 0, "« Annuler » replaces nothing");

  input.files = [file("sauvegarde.json", '{"app":"kenobi"}')];
  input.emit("change");
  await tick();
  q(doc, '[data-confirm="yes"]').click();
  await tick();
  assert.equal(posted("api/backup").length, 1, "the backup is sent once it is confirmed");
});

test("a backup too heavy for the browser is refused before any question, and none is read twice", async () => {
  const answer = later();
  const { settings, doc, posted } = mount({ payload: webInfo(), backend: "browser", routes: { "api/backup": answer.route } });
  await settings.open("data");
  await tick();
  const input = doc.getElementById("backup-file");
  const pickFile = async (chosen) => { input.files = [chosen]; input.emit("change"); await tick(); };
  const unreadable = () => { throw new Error("the page read the file itself"); };
  const heavy = (size) => ({ name: "film.json", size, text: unreadable, arrayBuffer: unreadable });
  await pickFile(heavy(128 * 1024 * 1024 + 1));
  assert.equal(doc.getElementById("confirm-dialog").open, false);
  assert.match(doc.getElementById("data-status").textContent, /trop lourde pour ce navigateur\s: 128 Mio au plus/);

  const kept = heavy(128 * 1024 * 1024);
  await pickFile(kept);
  q(doc, '[data-confirm="yes"]').click();
  await tick();
  assert.ok(posted("api/backup")[0].body === kept, "the file itself is sent: whoever receives it reads it, once");
  assert.equal(q(doc, '[data-settings="pick-backup"]').disabled, true, "one import at a time");
  await pickFile(heavy(10));
  q(doc, '[data-confirm="yes"]').click();
  await tick();
  assert.equal(posted("api/backup").length, 1);
  answer.release(json(400, { error: "Ce fichier n’est pas une sauvegarde de Kenobi." }));
  await tick();
  assert.equal(doc.getElementById("data-status").textContent, "Ce fichier n’est pas une sauvegarde de Kenobi.");
  assert.equal(q(doc, '[data-settings="pick-backup"]').disabled, false);
});

test("a second confirmation waits for the answer of the first, and each one gets its own", async () => {
  const { settings, doc } = mount();
  const dialog = doc.getElementById("confirm-dialog");
  const answers = [];
  for (const title of ["Oublier les clés ?", "Remplacer les données ?", "Supprimer le cours ?"]) {
    settings.confirm({ title, text: "" }).then((yes) => answers.push([title, yes]));
  }
  await tick();
  const asked = () => dialogHtml(doc, "confirm-dialog").match(/confirm-title">([^<]*)/)[1];
  assert.equal(asked(), "Oublier les clés ?", "the words do not change under the pointer");
  q(doc, '[data-confirm="yes"]').click();
  await tick();
  assert.deepEqual([dialog.open, asked()], [true, "Remplacer les données ?"]);
  q(doc, '[data-confirm="yes"]').emit("click", { detail: 2 });
  assert.equal(dialog.open, true, "the second click of a double click does not answer a question just shown");
  dialog.close(); // the Escape key
  await tick();
  assert.equal(asked(), "Supprimer le cours ?");
  q(doc, '[data-confirm="yes"]').click();
  await tick();
  assert.equal(dialog.open, false);
  assert.deepEqual(answers, [["Oublier les clés ?", true], ["Remplacer les données ?", false], ["Supprimer le cours ?", true]]);
});

test("nothing is chosen at first: no provider is shown, and none is sent", async () => {
  const empty = publicInfo({ ai: { provider: "", label: "", baseUrl: "", model: "", hasKey: false, keySource: "", configured: false } });
  const { settings, doc, posted } = mount({ payload: empty });
  await settings.open("ai");
  await tick();
  const select = doc.getElementById("ai-provider");
  assert.equal(select.value, "", "the list shows no provider");
  assert.match(panelHtml(doc), /Choisis un fournisseur/);
  doc.getElementById("ai-model").value = "un-modele";
  q(doc, '[data-settings="save-ai"]').click();
  await tick();
  assert.equal(posted("api/settings").length, 0, "nothing is saved without a provider");
  assert.match(doc.getElementById("ai-status").textContent, /fournisseur/);
  q(doc, '[data-settings="load-models"]').click();
  await tick();
  assert.equal(posted("api/settings/models").length, 0, "no list is asked without a provider");
  choose(select, "openai");
  assert.ok(doc.getElementById("ai-key"), "choosing a provider shows its fields");
});

test("a device that cannot change the settings has every button of the forms off, « Écouter la voix » included", async () => {
  const { settings, doc } = mount({ payload: publicInfo({ editable: false }) });
  await settings.open("ai");
  await tick();
  for (const [tab, actions] of [["ai", ["load-models", "save-ai"]], ["voice", ["test-voice", "save-voice", "load-voices"]], ["profile", ["save-profile"]]]) {
    tabButton(doc, tab).click();
    for (const action of actions) assert.equal(q(doc, `[data-settings="${action}"]`).closest("fieldset")?.disabled, true, action);
  }
});

test("the list of models only asks for the provider, the address and the key", async () => {
  const { settings, doc, posted } = mount({ routes: { "api/settings/models": () => json(200, { models: [] }) } });
  await settings.open("ai");
  await tick();
  doc.getElementById("ai-key").value = "cle-factice";
  q(doc, '[data-settings="load-models"]').click();
  await tick();
  assert.deepEqual(posted("api/settings/models").map((call) => call.body),
    [{ ai: { provider: "openai", apiKey: "cle-factice" } }]);
});

test("the models note counts one model in the singular", async () => {
  for (const [models, expected] of [[[{ id: "gpt-4o", label: "" }], /^1 modèle\s: /], [[{ id: "gpt-4o", label: "" }, { id: "gpt-4.1", label: "" }], /^2 modèles\s: /]]) {
    const { settings, doc } = mount({ routes: { "api/settings/models": () => json(200, { models }) } });
    await settings.open("ai");
    await tick();
    doc.getElementById("ai-model").value = "";
    q(doc, '[data-settings="load-models"]').click();
    await tick();
    assert.match(doc.getElementById("ai-models-note").textContent, expected);
  }
});

test("a server that does not answer, or answers without a sentence, is told in French with no code", async () => {
  const failures = [
    [() => { throw new TypeError("Failed to fetch"); }, /^Pas de réponse : vérifie ta connexion/, /fetch/i],
    [() => json(502, {}), /^Le serveur n’a pas répondu correctement/, /502|HTTP|Erreur \d/]
  ];
  for (const [route, expected, forbidden] of failures) {
    const { settings, doc } = mount({ routes: { "api/settings/models": route } });
    await settings.open("ai");
    await tick();
    q(doc, '[data-settings="load-models"]').click();
    await tick();
    const note = doc.getElementById("ai-models-note").textContent;
    assert.match(note, expected);
    assert.doesNotMatch(note, forbidden);
  }
});

test("a list that arrives for another provider or address is ignored", async () => {
  for (const change of ["provider", "address"]) {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const payload = publicInfo({ ai: { provider: change === "address" ? "custom" : "openai", baseUrl: "https://llm.test/v1" } });
    const { settings, doc } = mount({ payload, routes: {
      "api/settings/models": async () => { await held; return json(200, { models: [{ id: "gpt-4o", label: "" }, { id: "gpt-4.1", label: "" }] }); }
    } });
    await settings.open("ai");
    await tick();
    doc.getElementById("ai-model").value = ""; // a name typed would filter the list
    q(doc, '[data-settings="load-models"]').click();
    await tick(5);
    if (change === "provider") choose(doc.getElementById("ai-provider"), "mistral");
    else type(doc.getElementById("ai-base"), "https://autre.test/v1");
    release();
    await tick();
    assert.equal(qa(doc, "#ai-model-list [data-model]").length, 0, `${change}: the old list is not shown`);
    assert.equal(doc.getElementById("ai-model-list").hidden, true);
  }
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { settings, doc } = mount({ routes: { "api/settings/models": async () => { await held; return json(200, { models: [{ id: "gpt-4o", label: "" }] }); } } });
  await settings.open("ai");
  await tick();
  doc.getElementById("ai-model").value = "";
  q(doc, '[data-settings="load-models"]').click();
  release();
  await tick();
  assert.deepEqual(qa(doc, "#ai-model-list [data-model]").map((button) => button.dataset.model), ["gpt-4o"], "unchanged: the list is shown");
});

test("a list without the saved model is shown whole, and what is typed filters it", async () => {
  const models = ["gpt-5", "gpt-5-mini", "o9"].map((id) => ({ id, label: "" }));
  const { settings, doc } = mount({ payload: publicInfo({ ai: { model: "modele-retire" } }), routes: { "api/settings/models": () => json(200, { models }) } });
  await settings.open("ai");
  await tick();
  const shown = () => qa(doc, "#ai-model-list [data-model]").map((item) => item.dataset.model);
  const load = async () => { q(doc, '[data-settings="load-models"]').click(); await tick(); };
  await load();
  assert.deepEqual(shown(), ["gpt-5", "gpt-5-mini", "o9"]);
  type(doc.getElementById("ai-model"), "rien de tel");
  assert.deepEqual(shown(), []);
  assert.match(dialogHtml(doc, "ai-model-list"), /Aucun modèle ne correspond/);
  type(doc.getElementById("ai-model"), "mini");
  assert.deepEqual(shown(), ["gpt-5-mini"]);
  await load();
  assert.deepEqual(shown(), ["gpt-5-mini"], "typed before the list comes, it filters it too");
});

test("the models of one key are not shown for another, whether they are awaited or already there", async () => {
  const old = later();
  const { settings, doc, posted } = mount({ routes: { "api/settings/models": (method, body) => (body.ai.apiKey === "cle-ancienne"
    ? old.promise : json(200, { models: [{ id: `modele-${body.ai.apiKey}`, label: "" }] })) } });
  await settings.open("ai");
  await tick();
  const shown = () => qa(doc, "#ai-model-list [data-model]").map((item) => item.dataset.model);
  const button = q(doc, '[data-settings="load-models"]');
  type(doc.getElementById("ai-model"), "");
  type(doc.getElementById("ai-key"), "cle-ancienne");
  button.click();
  await tick(3);
  assert.equal(button.disabled, true);
  type(doc.getElementById("ai-key"), "cle-nouvelle");
  assert.equal(button.disabled, false, "the list of the new key can be asked at once");
  assert.doesNotMatch(doc.getElementById("ai-models-note").textContent, /Lecture/, "nothing is awaited any more");
  old.release(json(200, { models: [{ id: "ancien-modele", label: "Ancien compte" }] }));
  await tick();
  assert.deepEqual(shown(), []);
  button.click();
  await tick();
  assert.deepEqual(shown(), ["modele-cle-nouvelle"]);
  type(doc.getElementById("ai-key"), "cle-autre");
  assert.deepEqual(shown(), [], "the list on screen goes away with its key");
  assert.equal(doc.getElementById("ai-model-list").hidden, true);
  assert.equal(posted("api/settings/models").length, 2);
});

test("a failure that comes late, for the key typed before, is not told under the new one", async () => {
  for (const [tab, key, action, route, note] of [["ai", "ai-key", "load-models", "api/settings/models", "ai-models-note"],
    ["voice", "voice-eleven-key", "load-voices", "api/voice/voices", "voice-eleven-note"]]) {
    const old = later();
    const { settings, doc } = mount({ routes: { [route]: old.route } });
    await settings.open(tab);
    await tick();
    type(doc.getElementById(key), "cle-ancienne");
    q(doc, `[data-settings="${action}"]`).click();
    await tick(3);
    type(doc.getElementById(key), "cle-nouvelle");
    old.release(json(502, { error: "Clé refusée par le fournisseur." }));
    await tick();
    assert.doesNotMatch(doc.getElementById(note).textContent, /refusée|Lecture/, tab);
  }
});

test("after a change of provider, the list of the new one can be asked while the old request runs", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { settings, doc, posted } = mount({ routes: { "api/settings/models": async (method, body) => {
    if (body.ai.provider === "openai") await held;
    return json(200, { models: [{ id: `modele-${body.ai.provider}`, label: "" }] });
  } } });
  await settings.open("ai");
  await tick();
  const button = () => q(doc, '[data-settings="load-models"]');
  button().click();
  await tick(3);
  assert.equal(button().disabled, true, "the button waits for its request");
  choose(doc.getElementById("ai-provider"), "mistral");
  assert.equal(button().disabled, false, "a new provider releases it");
  doc.getElementById("ai-key").value = "cle-factice";
  button().click();
  await tick();
  release();
  await tick();
  assert.equal(posted("api/settings/models").length, 2);
  assert.deepEqual(qa(doc, "#ai-model-list [data-model]").map((item) => item.dataset.model), ["modele-mistral"]);
});

test("a second click while a model is being saved and tested changes nothing", async () => {
  const { settings, doc, posted } = mount({ routes: {
    "api/settings": (method) => json(200, publicInfo()),
    "api/settings/test": () => json(200, { ok: true, model: "gpt-test", provider: "OpenAI", firstToken: 0.4 })
  } });
  await settings.open("ai");
  await tick();
  const button = q(doc, '[data-settings="save-ai"]');
  button.focus();
  button.click();
  button.click();
  assert.equal(button.disabled, true);
  await tick(60);
  assert.equal(posted("api/settings").length, 1, "one save");
  assert.equal(posted("api/settings/test").length, 1, "one test of the model");
  assert.equal(button.disabled, false, "the button is available again");
  assert.equal(doc.activeElement, button, "and it keeps the focus");
  button.click();
  await tick(60);
  assert.equal(posted("api/settings").length, 2, "a later click works");
});

// The settings as a server keeps them: each save is taken when it arrives, and its answer waits for its gate, if it has one.
function savingServer(start = publicInfo()) {
  const saved = JSON.parse(JSON.stringify(start));
  const gates = {};
  const route = async (method, body = {}) => {
    if (method === "POST") for (const part of ["ai", "voice", "learner"]) Object.assign(saved[part], body[part]);
    const answer = json(200, JSON.parse(JSON.stringify(saved)));
    const [part] = Object.keys(method === "POST" ? body : {});
    await gates[part]?.promise;
    return answer;
  };
  return { saved, gates, routes: { "api/settings": route, "api/settings/test": () => json(200, { model: saved.ai.model, firstToken: 0.4 }) } };
}

test("what is typed while the model is being saved stays, and the status says it is not saved", async () => {
  const server = savingServer(publicInfo({ ai: { provider: "custom", baseUrl: "https://llm.test/v1" } }));
  const { settings, doc, posted } = mount({ routes: server.routes });
  await settings.open("ai");
  await tick();
  type(doc.getElementById("ai-key"), "cle-envoyee");
  server.gates.ai = later();
  q(doc, '[data-settings="save-ai"]').click();
  await tick(5);
  type(doc.getElementById("ai-model"), "modele-nouveau");
  type(doc.getElementById("ai-key"), "cle-nouvelle");
  type(doc.getElementById("ai-base"), "https://autre.test/v1");
  server.gates.ai.release();
  await tick();
  assert.equal(settings.info().ai.model, "gpt-test", "the page knows what was saved");
  assert.deepEqual(["ai-model", "ai-key", "ai-base"].map((id) => doc.getElementById(id).value), ["modele-nouveau", "cle-nouvelle", "https://autre.test/v1"]);
  const status = doc.getElementById("ai-status").textContent;
  assert.match(status, /^Branché\s: gpt-test répond/);
  assert.match(status, /n’est pas encore enregistré/);
  server.gates.ai = null;
  q(doc, '[data-settings="save-ai"]').click();
  await tick();
  assert.equal(posted("api/settings")[1].body.ai.apiKey, "cle-nouvelle");
  assert.equal(doc.getElementById("ai-key").value, "", "a key that was saved is not kept in the field");
  assert.match(doc.getElementById("ai-key").attrs.placeholder, /Clé enregistrée/);
  assert.doesNotMatch(doc.getElementById("ai-status").textContent, /pas encore/);
});

test("a model chosen in the list while another one is being tested is told as not saved", async () => {
  const server = savingServer();
  const { settings, doc } = mount({ routes: { ...server.routes, "api/settings/models": () => json(200, { models: [{ id: "gpt-autre", label: "" }] }) } });
  await settings.open("ai");
  await tick();
  type(doc.getElementById("ai-model"), "gpt");
  server.gates.ai = later();
  q(doc, '[data-settings="save-ai"]').click();
  q(doc, '[data-settings="load-models"]').click();
  await tick();
  q(doc, '[data-model="gpt-autre"]').click();
  server.gates.ai.release();
  await tick();
  assert.equal(doc.getElementById("ai-model").value, "gpt-autre");
  assert.match(doc.getElementById("ai-status").textContent, /^Branché\s: gpt répond.*pas encore enregistré/);
});

test("what is typed while the voice or the profile is being saved stays too", async () => {
  const server = savingServer();
  const { settings, doc } = mount({ routes: server.routes });
  await settings.open("voice");
  await tick();
  pick(doc, "voice-engine", "mistral");
  server.gates.voice = later();
  q(doc, '[data-settings="save-voice"]').click();
  await tick(5);
  pick(doc, "voice-engine", "elevenlabs");
  type(doc.getElementById("voice-eleven-key"), "cle-factice-eleven");
  server.gates.voice.release();
  await tick();
  assert.equal(q(doc, 'input[name="voice-engine"][value="elevenlabs"]').checked, true);
  assert.equal(doc.getElementById("voice-eleven-key").value, "cle-factice-eleven");
  assert.match(doc.getElementById("voice-status-line").textContent, /^Enregistré.*pas encore enregistré/);

  tabButton(doc, "profile").click();
  type(doc.getElementById("learner-name"), "Grace");
  server.gates.learner = later();
  q(doc, '[data-settings="save-profile"]').click();
  await tick(5);
  type(doc.getElementById("learner-about"), "Je débute.");
  server.gates.learner.release();
  await tick();
  assert.equal(doc.getElementById("learner-about").value, "Je débute.");
  assert.match(doc.getElementById("profile-status").textContent, /^Enregistré\. .*pas encore enregistré/);
});

test("a voice saved while the learner fills in another tab leaves that tab alone", async () => {
  const server = savingServer();
  const { settings, doc } = mount({ routes: server.routes });
  await settings.open("voice");
  await tick();
  pick(doc, "voice-engine", "mistral");
  type(doc.getElementById("voice-mistral-key"), "cle-factice");
  server.gates.voice = later();
  q(doc, '[data-settings="save-voice"]').click();
  tabButton(doc, "profile").click();
  const name = doc.getElementById("learner-name");
  type(name, "Gra");
  server.gates.voice.release();
  await tick();
  assert.ok(doc.getElementById("learner-name") === name, "the field being filled in is not drawn again");
  tabButton(doc, "voice").click();
  assert.equal(doc.getElementById("voice-mistral-key").value, "", "a key that was saved is not kept in the field");
  assert.equal(q(doc, 'input[name="voice-engine"][value="mistral"]').checked, true);
});

test("two saves in a row: a slow first answer does not undo the second", async () => {
  const server = savingServer();
  const { settings, doc } = mount({ routes: server.routes });
  await settings.open("ai");
  await tick();
  type(doc.getElementById("ai-model"), "modele-choisi");
  server.gates.ai = later();
  q(doc, '[data-settings="save-ai"]').click();
  await tick(5);
  tabButton(doc, "voice").click();
  pick(doc, "voice-engine", "mistral");
  q(doc, '[data-settings="save-voice"]').click();
  await tick();
  server.gates.ai.release();
  await tick();
  assert.deepEqual([server.saved.ai.model, server.saved.voice.engine], ["modele-choisi", "mistral"]);
  assert.deepEqual([settings.info().ai.model, settings.info().voice.engine], ["modele-choisi", "mistral"]);
});

const named = (name) => publicInfo({ learner: { name, about: "" } });

test("a save that is refused does not hold the next one", async () => {
  const server = savingServer();
  const { settings, doc } = mount({ routes: { ...server.routes, "api/settings": (method, body) => (body?.ai ? json(400, { error: "Adresse invalide." }) : server.routes["api/settings"](method, body)) } });
  await settings.open("ai");
  await tick();
  q(doc, '[data-settings="save-ai"]').click();
  await tick();
  assert.equal(doc.getElementById("ai-status").textContent, "Adresse invalide.");
  tabButton(doc, "profile").click();
  type(doc.getElementById("learner-name"), "Grace");
  q(doc, '[data-settings="save-profile"]').click();
  await tick();
  assert.equal(doc.getElementById("profile-status").textContent, "Enregistré.");
  assert.equal(settings.info().learner.name, "Grace");
});

test("opened twice in a row, the dialog shows what the last opening read", async () => {
  for (const older of [() => json(200, named("Ancien")), () => json(500, { error: "Illisible." })]) {
    const gates = [later(), later()];
    let asked = 0;
    const { settings, doc } = mount({ routes: { "api/settings": () => gates[asked++].promise } });
    settings.open("profile");
    settings.open("profile");
    await tick();
    gates[1].release(json(200, named("Nouveau")));
    await tick();
    gates[0].release(older());
    await tick();
    assert.equal(doc.getElementById("learner-name")?.value, "Nouveau");
    assert.equal(settings.info().learner.name, "Nouveau");
  }
});

test("closed then opened at once, the dialog is not emptied by the late « close » of the browser", async () => {
  const { settings, doc } = mount();
  const dialog = doc.getElementById("settings-dialog");
  await settings.open("profile");
  dialog.open = false;
  settings.open("profile");
  dialog.dispatch("close");
  await tick();
  assert.equal(doc.getElementById("learner-name")?.value, "Ada");
});

test("a tab chosen while the settings are read again waits for them", async () => {
  const again = later();
  const answers = [json(200, named("Ancien")), again.promise];
  const { settings, doc } = mount({ routes: { "api/settings": () => answers.shift() } });
  await settings.open("ai");
  doc.getElementById("settings-dialog").close();
  settings.open("ai");
  await tick();
  tabButton(doc, "profile").click();
  assert.deepEqual(["ai", "profile"].map((name) => tabButton(doc, name).attrs["aria-selected"]), ["false", "true"], "the choice is shown at once");
  assert.ok(!doc.getElementById("learner-name"), "nothing is drawn from the last opening");
  again.release(json(200, named("Nouveau")));
  await tick();
  assert.equal(doc.getElementById("learner-name").value, "Nouveau");
});

test("a second click on a button that forgets, unplugs or unlocks sends nothing more", async () => {
  const pairedVoice = { local: { voice: "pierre", url: "http://127.0.0.1:8196", paired: true, bridge: true } };
  const cases = [
    ["forget-ai-key", "ai", webInfo(), "api/settings", { ai: { clearKey: true } }],
    ["voice-unpair", "voice", webInfo({ voice: pairedVoice }), "api/settings", { voice: { local: { clear: true } } }],
    ["vault-unlock", "ai", webInfo({ vault: { mode: "passphrase", locked: true } }), "api/settings/vault", { action: "unlock", passphrase: "" }],
    ["vault-save", "ai", webInfo(), "api/settings/vault", { action: "mode", mode: "device", passphrase: "" }]
  ];
  for (const [action, tab, payload, route, body] of cases) {
    const answer = later();
    const { settings, doc, posted } = mount({ payload, backend: "browser", routes: { [route]: (method) => (method === "POST" ? answer.promise : json(200, payload)) } });
    await settings.open(tab);
    await tick();
    const button = q(doc, `[data-settings="${action}"]`);
    button.focus();
    button.click();
    await tick(3);
    assert.equal(button.disabled, true, `${action}: off while its request runs`);
    button.click();
    answer.release(json(200, webInfo()));
    await tick();
    assert.deepEqual(posted(route).map((call) => call.body), [body], action);
    assert.ok(doc.activeElement?.closest("#settings-dialog"), `${action}: the focus stays in the dialog`);
  }
});

test("a failure to forget, unplug or unlock is told next to its button", async () => {
  for (const [action, tab, status] of [["forget-ai-key", "ai", "ai-status"], ["voice-unpair", "voice", "voice-status-line"],
    ["vault-unlock", "ai", "vault-unlock-status"], ["vault-save", "ai", "vault-status"]]) {
    const payload = webInfo({ voice: { local: { voice: "pierre", url: "http://127.0.0.1:8196", paired: true, bridge: true } }, vault: { mode: "passphrase", locked: true } });
    const refuse = (method) => (method === "POST" ? json(500, { error: "Refus du test." }) : json(200, payload));
    const { settings, doc } = mount({ payload, backend: "browser", routes: { "api/settings": refuse, "api/settings/vault": refuse } });
    await settings.open(tab);
    await tick();
    const button = q(doc, `[data-settings="${action}"]`);
    button.click();
    await tick();
    assert.deepEqual([doc.getElementById(status).textContent, button.disabled], ["Refus du test.", false], action);
  }
});

test("forgetting the saved key leaves the one being typed, and its address", async () => {
  const payload = publicInfo({ ai: { provider: "custom", baseUrl: "https://llm.test/v1" } });
  const without = publicInfo({ ai: { ...payload.ai, hasKey: false } });
  const { settings, doc } = mount({ payload, routes: { "api/settings": (method) => json(200, method === "POST" ? without : payload) } });
  await settings.open("ai");
  await tick();
  type(doc.getElementById("ai-key"), "cle-nouvelle");
  type(doc.getElementById("ai-base"), "https://autre.test/v1");
  q(doc, '[data-settings="forget-ai-key"]').click();
  await tick();
  assert.doesNotMatch(panelHtml(doc), /Clé enregistrée|forget-ai-key/, "the page knows that the key is gone");
  assert.deepEqual(["ai-key", "ai-base"].map((id) => doc.getElementById(id).value), ["cle-nouvelle", "https://autre.test/v1"]);
});

test("« Oublier toutes les clés » also unplugs the terminal and the voice bridge", async () => {
  const bridge = { voice: "pierre", url: "http://127.0.0.1:8196", paired: true, bridge: true };
  const other = { voice: "pierre", url: "http://127.0.0.1:8000", paired: true, bridge: false };
  const cases = [
    // [the voice in use, the answer of the learner, the vault, what must be sent after the vault, the terminal unplugged]
    [bridge, "yes", 200, [{ voice: { local: { clear: true } } }], 1],
    [other, "yes", 200, [], 1], // its address was typed by hand: it is not a key
    [bridge, "no", 200, [], 0],
    [bridge, "yes", 500, [], 0]
  ];
  for (const [local, answer, vaultStatus, sent, unplugged] of cases) {
    const payload = webInfo({ voice: { local } });
    const order = [];
    const { settings, doc, ctx, posted } = mount({ payload, backend: "browser", routes: {
      "api/settings/vault": () => { order.push("vault"); return json(vaultStatus, vaultStatus === 200 ? webInfo({ voice: { local: { ...local, paired: false, bridge: false } } }) : { error: "Refus du test." }); },
      "api/settings": () => json(200, payload)
    } });
    ctx.KenobiTerminal = { unplug() { order.push("terminal"); } };
    await settings.open("ai");
    await tick();
    const button = q(doc, '[data-settings="vault-forget"]');
    button.click();
    button.click();
    await tick();
    assert.match(dialogHtml(doc, "confirm-dialog"), /tous les onglets/);
    q(doc, `[data-confirm="${answer}"]`).click();
    await tick();
    assert.equal(doc.getElementById("confirm-dialog").open, false, "asked once for two clicks");
    assert.deepEqual(posted("api/settings").map((call) => call.body), sent);
    assert.deepEqual(order, answer === "no" ? [] : unplugged ? ["vault", "terminal"] : ["vault"]);
    assert.match(doc.getElementById("vault-status").textContent, answer === "no" ? /^$/ : unplugged ? /^Clés oubliées/ : /Refus du test/);
  }
});

test("a key that cannot be read any more is told in its own tab, and a settings file that is ignored for what it is", async () => {
  const [again, ignored] = [/colle-la de nouveau/, /n’a pas pu lire son fichier de réglages/];
  const all = ["ai.apiKey", "voice.elevenlabs.apiKey", "voice.mistral.apiKey"];
  for (const [mode, keyLost, model, voice] of [
    ["browser", ["voice.mistral.apiKey"], null, again], ["cloud", ["ai.apiKey"], again, null], ["server", all, ignored, ignored], ["server", [], null, null]
  ]) {
    const { settings, doc } = mount({ payload: publicInfo({ mode, keyLost }) });
    for (const [tab, expected] of [["ai", model], ["voice", voice]]) {
      await settings.open(tab);
      await tick();
      const shown = [again, ignored].filter((text) => text.test(dialogHtml(doc, "settings-body")));
      assert.deepEqual(shown, expected ? [expected] : [], `${mode}, ${keyLost.length} lost, ${tab}`);
    }
  }
});

test("an address that a backup brought is told where it is to be saved, until it is", async () => {
  const waiting = webInfo({
    ai: { provider: "custom", baseUrl: "https://inconnu.test/v1", unconfirmed: true },
    voice: { local: { voice: "pierre", url: "https://voix.test", paired: false, unconfirmed: true } }
  });
  const confirmed = webInfo({ ai: { ...waiting.ai, unconfirmed: false } });
  const { settings, doc } = mount({ payload: waiting, backend: "browser", routes: {
    "api/settings": (method) => json(200, method === "POST" ? confirmed : waiting), "api/settings/test": () => json(200, { model: "m", firstToken: 1 })
  } });
  await settings.open("ai");
  await tick();
  const told = /L’adresse <code>([^<]+)<\/code> vient d’une sauvegarde importée/;
  assert.equal(panelHtml(doc).match(told)?.[1], "https://inconnu.test/v1");
  tabButton(doc, "voice").click();
  assert.equal(panelHtml(doc).match(told)?.[1], "https://voix.test");
  assert.ok("open" in q(doc, ".voice-custom").attrs, "the field to type it again is in sight");
  tabButton(doc, "ai").click();
  choose(doc.getElementById("ai-provider"), "ollama");
  assert.doesNotMatch(panelHtml(doc), told, "another provider has its own address");
  choose(doc.getElementById("ai-provider"), "custom");
  doc.getElementById("ai-model").value = "m";
  q(doc, '[data-settings="save-ai"]').click();
  await tick();
  assert.doesNotMatch(panelHtml(doc), told);
});

test("the message names what is missing: the address, not a key the service does not ask for", async () => {
  const custom = publicInfo({ ai: { provider: "custom", label: "Autre", baseUrl: "", model: "", hasKey: false, keySource: "", configured: false } });
  const missingAddress = { ...custom, ai: { ...custom.ai, model: "m" } };
  const { settings, doc } = mount({ payload: custom, routes: { "api/settings": () => json(200, missingAddress) } });
  await settings.open("ai");
  await tick();
  doc.getElementById("ai-model").value = "m";
  q(doc, '[data-settings="save-ai"]').click();
  await tick(30);
  assert.match(doc.getElementById("ai-status").textContent, /l’adresse de l’API/);
  assert.doesNotMatch(doc.getElementById("ai-status").textContent, /clé/);

  const noKey = publicInfo({ ai: { provider: "openai", hasKey: false, keySource: "", configured: false } });
  const keyless = mount({ payload: noKey, routes: { "api/settings": () => json(200, noKey) } });
  await keyless.settings.open("ai");
  await tick();
  q(keyless.doc, '[data-settings="save-ai"]').click();
  await tick(30);
  assert.match(keyless.doc.getElementById("ai-status").textContent, /la clé d’API/);
});

test("loading the ElevenLabs voices keeps the engine and the keys typed", async () => {
  const { settings, doc } = mount({ routes: {
    "api/voice/voices": () => json(200, { voices: [{ id: "v1", name: "Léa", language: "fr", gender: "female" }, { id: "v2", name: "Max" }] })
  } });
  await settings.open("voice");
  await tick();
  pick(doc, "voice-engine", "elevenlabs");
  doc.getElementById("voice-eleven-key").value = "cle-factice-eleven";
  doc.getElementById("voice-swiss").checked = true;
  const button = q(doc, '[data-settings="load-voices"]');
  button.focus();
  button.click();
  await tick();
  assert.equal(q(doc, 'input[name="voice-engine"][value="elevenlabs"]').checked, true, "the engine chosen stays chosen");
  assert.equal(q(doc, '.engine-body[data-engine="elevenlabs"]').hidden, false);
  assert.equal(q(doc, '.engine-body[data-engine="local"]').hidden, true);
  assert.equal(doc.getElementById("voice-eleven-key").value, "cle-factice-eleven");
  assert.equal(doc.getElementById("voice-swiss").checked, true);
  assert.deepEqual(qa(doc, "#voice-eleven-voice option").map((option) => option.attrs.value), ["v1", "v2"]);
  assert.equal(doc.getElementById("voice-eleven-voice").value, "v1", "a voice is selected");
  assert.equal(doc.activeElement, button, "the button that was used keeps the focus");
});

test("a voice chosen in the list is still chosen after loading the list again", async () => {
  const { settings, doc } = mount({ routes: {
    "api/voice/voices": () => json(200, { voices: [{ id: "v1", name: "Léa" }, { id: "v2", name: "Max" }] })
  } });
  await settings.open("voice");
  await tick();
  q(doc, '[data-settings="load-voices"]').click();
  await tick();
  choose(doc.getElementById("voice-eleven-voice"), "v2");
  q(doc, '[data-settings="load-voices"]').click();
  await tick();
  assert.equal(doc.getElementById("voice-eleven-voice").value, "v2");
});

test("the voices of one key are not shown for another, whether they are awaited or already there", async () => {
  const old = later();
  const saved = publicInfo({ voice: { engine: "elevenlabs", elevenlabs: { hasKey: true, voice: "v0", voiceName: "Celle d’avant", model: "m" } } });
  const { settings, doc } = mount({ payload: saved, routes: { "api/voice/voices": (method, body) => (body.apiKey === "cle-ancienne"
    ? old.promise : json(200, { voices: [{ id: `voix-${body.apiKey}`, name: "Max" }] })) } });
  await settings.open("voice");
  await tick();
  const listed = () => qa(doc, "#voice-eleven-voice option").map((option) => option.attrs.value);
  const button = q(doc, '[data-settings="load-voices"]');
  type(doc.getElementById("voice-eleven-key"), "cle-ancienne");
  button.click();
  await tick(3);
  type(doc.getElementById("voice-eleven-key"), "cle-nouvelle");
  assert.equal(button.disabled, false);
  button.click();
  await tick();
  old.release(json(200, { voices: [{ id: "voix-ancienne", name: "Ancien compte" }] }));
  await tick();
  assert.deepEqual(listed(), ["v0", "voix-cle-nouvelle"]);
  choose(doc.getElementById("voice-eleven-voice"), "voix-cle-nouvelle");
  type(doc.getElementById("voice-eleven-key"), "cle-autre");
  assert.deepEqual([listed(), doc.getElementById("voice-eleven-voice").value], [["v0"], "v0"], "only the saved voice stays");
  assert.doesNotMatch(doc.getElementById("voice-eleven-note").textContent, /dans ce compte|Lecture/);
});

test("installing the local voice does not undo what was chosen", async () => {
  const waiting = { ...VOICE_STATUS, ready: false, problem: "Pas installée", local: { installed: false, installing: false, command: "python3 installer" } };
  const { settings, doc } = mount({ voiceStatus: waiting, routes: {
    "api/voice/install": () => json(200, { ...waiting, local: { installed: false, installing: true, percent: 5, stepLabel: "Téléchargement…" } })
  } });
  await settings.open("voice");
  await tick();
  pick(doc, "voice-engine", "mistral");
  doc.getElementById("voice-mistral-key").value = "cle-factice-mistral";
  q(doc, '[data-settings="install-voice"]').click();
  await tick();
  assert.match(q(doc, '.engine-body[data-engine="local"]').innerHTML, /Téléchargement/, "the progress is shown");
  assert.equal(q(doc, 'input[name="voice-engine"][value="mistral"]').checked, true);
  assert.equal(doc.getElementById("voice-mistral-key").value, "cle-factice-mistral");
  doc.getElementById("settings-dialog").close();
});

test("a server that no longer answers during the installation is asked less and less often, and the page says so", async () => {
  const step = (percent) => json(200, { ...VOICE_STATUS, ready: false, local: { installed: false, installing: true, percent, stepLabel: `Étape ${percent}` } });
  let answer = () => step(5);
  const { settings, doc, timers, calls } = mount({ routes: { "api/voice/status": () => answer() } });
  await settings.open("voice");
  await tick();
  const next = async () => {
    assert.equal(timers.length, 1, "one look at a time");
    const [{ run, delay }] = timers.splice(0, 1);
    run();
    await tick(3);
    return delay;
  };
  const shown = () => [q(doc, '.engine-body[data-engine="local"]').innerHTML.match(/Étape \d+/)?.[0], doc.getElementById("voice-status-line").textContent];
  answer = () => step(20);
  assert.equal(await next(), 1500);
  assert.deepEqual(shown(), ["Étape 20", ""]);
  answer = () => { throw new TypeError("Failed to fetch"); };
  const delays = [];
  for (let look = 0; look < 7; look += 1) delays.push(await next());
  assert.deepEqual(delays, [1500, 3000, 6000, 12000, 24000, 30000, 30000]);
  assert.equal(shown()[0], "Étape 20", "the last progress known stays");
  assert.match(shown()[1], /ne répond plus/);
  answer = () => step(40);
  await next();
  assert.deepEqual([...shown(), timers[0].delay], ["Étape 40", "", 1500]);

  const late = later();
  answer = late.route;
  await next();
  doc.getElementById("settings-dialog").close();
  late.release(step(60));
  await tick();
  assert.equal(timers.length, 0, "closed, the dialog asks nothing more");
  assert.equal(calls.filter((call) => call.path === "api/voice/status").length, 11);
});

test("closed before the installation has answered, the dialog does not follow it", async () => {
  const started = later();
  const voiceStatus = { ...VOICE_STATUS, ready: false, local: { installed: false, installing: false, command: "python3 installer" } };
  const { settings, doc, timers } = mount({ voiceStatus, routes: { "api/voice/install": started.route } });
  await settings.open("voice");
  await tick();
  q(doc, '[data-settings="install-voice"]').click();
  await tick(3);
  doc.getElementById("settings-dialog").close();
  started.release(json(200, { ...voiceStatus, local: { installed: false, installing: true, percent: 1 } }));
  await tick();
  assert.equal(timers.length, 0);
});

test("what is typed in a tab is still there when the learner comes back to it", async () => {
  const { settings, doc } = mount();
  await settings.open("ai");
  await tick();
  choose(doc.getElementById("ai-provider"), "mistral");
  doc.getElementById("ai-model").value = "mistral-small";
  doc.getElementById("ai-key").value = "cle-factice";
  choose(doc.getElementById("ai-reasoning"), "high");
  tabButton(doc, "voice").click();
  pick(doc, "voice-engine", "mistral");
  doc.getElementById("voice-mistral-key").value = "cle-voix";
  tabButton(doc, "profile").click();
  doc.getElementById("learner-name").value = "Grace";
  tabButton(doc, "ai").click();
  assert.equal(doc.getElementById("ai-provider").value, "mistral");
  assert.equal(doc.getElementById("ai-model").value, "mistral-small");
  assert.equal(doc.getElementById("ai-key").value, "cle-factice");
  assert.equal(doc.getElementById("ai-reasoning").value, "high");
  tabButton(doc, "voice").click();
  assert.equal(q(doc, 'input[name="voice-engine"][value="mistral"]').checked, true);
  assert.equal(q(doc, '.engine-body[data-engine="mistral"]').hidden, false);
  assert.equal(doc.getElementById("voice-mistral-key").value, "cle-voix");
  tabButton(doc, "profile").click();
  assert.equal(doc.getElementById("learner-name").value, "Grace");
});

test("a saved voice shows what was saved, and a new opening starts from the saved settings", async () => {
  const before = publicInfo();
  const saved = publicInfo({ voice: { engine: "mistral", mistral: { hasKey: true, ownKey: true, voice: "voice_589" } } });
  const { settings, doc } = mount({ payload: before, routes: { "api/settings": (method) => json(200, method === "POST" ? saved : before) } });
  await settings.open("voice");
  await tick();
  pick(doc, "voice-engine", "mistral");
  doc.getElementById("voice-mistral-key").value = "cle-factice";
  q(doc, '[data-settings="save-voice"]').click();
  await tick(30);
  assert.equal(doc.getElementById("voice-mistral-key").value, "", "a key that was saved is not kept in the field");
  assert.match(panelHtml(doc), /Clé enregistrée/);
  assert.equal(q(doc, 'input[name="voice-engine"][value="mistral"]').checked, true);
  doc.getElementById("voice-mistral-key").value = "pas-enregistree";
  tabButton(doc, "ai").click();
  tabButton(doc, "voice").click();
  assert.equal(doc.getElementById("voice-mistral-key").value, "pas-enregistree", "what is not saved stays while the dialog is open");
  tabButton(doc, "ai").click();
  doc.getElementById("settings-dialog").close();
  await settings.open("voice");
  await tick();
  assert.equal(doc.getElementById("voice-mistral-key").value, "", "a new opening forgets what was typed");
});

// The voice tab of the web version, ready for the code of the voice bridge. `given` receives the codes exchanged.
async function voiceBridgeTab(redeemCode, routes = {}) {
  const app = mount({ payload: webInfo(), backend: "browser", routes: {
    "api/settings": (method) => json(200, webInfo()), "api/voice/test": () => json(200, { mime: "audio/wav", audio: "", text: "Salut." }), ...routes
  } });
  app.ctx.KenobiVoice = { redeemCode };
  await app.settings.open("voice");
  await tick();
  return app;
}

test("the one-time code of the voice bridge is exchanged once, and the pairing is what is saved", async () => {
  const given = [];
  const { doc, posted } = await voiceBridgeTab(async (code) => {
    given.push(code);
    return code.startsWith("8196-K7QF") ? "8196-jeton" : code;
  });
  doc.getElementById("voice-local-code").value = " 8196-K7QF-2MXD ";
  q(doc, '[data-settings="test-voice"]').click();
  await tick();
  q(doc, '[data-settings="save-voice"]').click();
  await tick();
  assert.deepEqual(posted("api/settings").map((call) => call.body.voice.local.code), ["8196-jeton", "8196-jeton"]);
  assert.deepEqual(given, ["8196-K7QF-2MXD", "8196-jeton"], "the code that has served is not given again");
});

test("a refused code of the voice bridge is told and nothing is saved; it does not keep another engine from being saved", async () => {
  const { doc, posted } = await voiceBridgeTab(async () => { throw new Error("Ce code ne sert plus."); });
  doc.getElementById("voice-local-code").value = "8196-K7QF-2MXD";
  q(doc, '[data-settings="save-voice"]').click();
  await tick();
  assert.equal(doc.getElementById("voice-status-line").textContent, "Ce code ne sert plus.");
  assert.equal(posted("api/settings").length, 0);
  pick(doc, "voice-engine", "mistral");
  q(doc, '[data-settings="save-voice"]').click();
  await tick();
  const [saved] = posted("api/settings");
  assert.deepEqual([saved.body.voice.engine, "code" in saved.body.voice.local], ["mistral", false]);
});

test("a code typed while the previous one is exchanged stays in the field", async () => {
  let release;
  const { doc } = await voiceBridgeTab(() => new Promise((resolve) => { release = resolve; }));
  const input = doc.getElementById("voice-local-code");
  input.value = "8196-K7QF-2MXD";
  q(doc, '[data-settings="test-voice"]').click();
  await tick(3);
  input.value = "8197-AAAA-CCCC";
  release("8196-jeton");
  await tick();
  assert.equal(doc.getElementById("voice-local-code").value, "8197-AAAA-CCCC");
});

test("the code in the link of the voice bridge is exchanged, then saved with the local voice", async () => {
  const { settings, posted } = await voiceBridgeTab(async (code) => `${code}-échangé`);
  await settings.pairVoice("8196-K7QF-2MXD");
  assert.deepEqual(posted("api/settings").map((call) => call.body), [{ voice: { engine: "local", local: { code: "8196-K7QF-2MXD-échangé" } } }]);
});

test("the Mistral key of the server's environment is not presented as the model's key", async () => {
  const fromEnvironment = { mistral: { hasKey: true, ownKey: false, voice: "voice_589" } };
  let app = mount({ payload: publicInfo({ voice: fromEnvironment }) });
  await app.settings.open("voice");
  await tick();
  let html = panelHtml(app.doc);
  assert.doesNotMatch(html, /La clé Mistral du modèle sert aussi à la voix/);
  assert.doesNotMatch(html, /Celle du modèle Mistral est utilisée/);
  assert.match(html, /environnement du serveur/);

  app = mount({ payload: publicInfo({ ai: { provider: "mistral", label: "Mistral", baseUrl: "https://api.mistral.ai/v1" }, voice: fromEnvironment }) });
  await app.settings.open("voice");
  await tick();
  html = panelHtml(app.doc);
  assert.match(html, /La clé Mistral du modèle sert aussi à la voix/);
  assert.match(html, /Celle du modèle Mistral est utilisée/);
});

test("when the passphrase mode is already on, the field for a new passphrase is shown", async () => {
  let app = mount({ payload: webInfo({ vault: { mode: "passphrase", locked: false } }), backend: "browser" });
  await app.settings.open("ai");
  await tick();
  assert.equal(q(app.doc, ".vault-pass").hidden, false);

  app = mount({ payload: webInfo(), backend: "browser" });
  await app.settings.open("ai");
  await tick();
  assert.equal(q(app.doc, ".vault-pass").hidden, true, "hidden while another mode is on");
  pick(app.doc, "vault-mode", "passphrase");
  assert.equal(q(app.doc, ".vault-pass").hidden, false);
  pick(app.doc, "vault-mode", "session");
  assert.equal(q(app.doc, ".vault-pass").hidden, true);
});

test("the tabs are reached with the arrow keys, Home and End", async () => {
  const { settings, doc } = mount({ payload: webInfo(), backend: "browser" });
  await settings.open("ai");
  await tick();
  const states = () => qa(doc, "#settings-dialog [role=tab]").map((button) => `${button.dataset.tab}:${button.tabIndex}:${button.attrs["aria-selected"]}`);
  assert.deepEqual(states(), ["ai:0:true", "voice:-1:false", "profile:-1:false", "data:-1:false"]);
  const press = (key) => doc.activeElement.emit("keydown", { key });
  tabButton(doc, "ai").focus();
  press("ArrowRight");
  assert.equal(doc.activeElement.dataset.tab, "voice");
  assert.deepEqual(states(), ["ai:-1:false", "voice:0:true", "profile:-1:false", "data:-1:false"]);
  assert.match(dialogHtml(doc, "settings-body"), /voice-engine/, "the panel follows the tab");
  press("ArrowRight");
  press("ArrowRight");
  assert.equal(doc.activeElement.dataset.tab, "data");
  press("ArrowRight");
  assert.equal(doc.activeElement.dataset.tab, "ai", "after the last tab, the first");
  press("ArrowLeft");
  assert.equal(doc.activeElement.dataset.tab, "data", "before the first tab, the last");
  press("Home");
  assert.equal(doc.activeElement.dataset.tab, "ai");
  press("End");
  assert.equal(doc.activeElement.dataset.tab, "data");
  const ignored = doc.activeElement.emit("keydown", { key: "a" });
  assert.equal(ignored.defaultPrevented, undefined, "other keys are left alone");
  assert.equal(doc.getElementById("settings-body").attrs["aria-labelledby"], "settings-tab-data");
});

test("a tab that is not shown is skipped by the arrow keys", async () => {
  const { settings, doc } = mount();
  await settings.open("ai");
  await tick();
  tabButton(doc, "profile").focus();
  tabButton(doc, "profile").emit("keydown", { key: "ArrowRight" });
  assert.equal(doc.activeElement.dataset.tab, "ai", "« Données » is hidden outside the web version");
});
