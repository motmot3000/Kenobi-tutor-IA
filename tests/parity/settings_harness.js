// Calls of browser/backend.js for tests/test_parity_settings.py: settings patches applied one after the other to a
// fresh fake IndexedDB (a store without IndexedDB refuses to write), the public view (or the refusal) after each; and
// the view of settings that were stored as they are, by an older version or by hand.
"use strict";

const { createFakeIDB } = require("../idb_fake.js");

globalThis.indexedDB = createFakeIDB({ latency: 0 });
globalThis.document = { baseURI: "https://example.github.io/Kenobi-tutor-IA/" };
globalThis.location = new URL(globalThis.document.baseURI);

const Backend = require("../../browser/backend.js");
const Store = require("../../browser/store.js");

async function sequence(patches) {
  const answers = [];
  for (const patch of patches) {
    try {
      await Backend._internals.updateSettings(patch);
      const info = await Backend._internals.publicSettings();
      const { provider, baseUrl, model, reasoning, hasKey, configured } = info.ai;
      answers.push({ ai: { provider, baseUrl, model, reasoning, hasKey, configured }, learner: info.learner });
    } catch (error) {
      answers.push({ error: error.message });
    }
  }
  return answers;
}

async function stored(records) {
  const views = [];
  for (const record of records) {
    await Store.set("settings", record);
    const { ai, learner, voice } = await Backend._internals.publicSettings();
    const { provider, baseUrl, model, reasoning, configured } = ai;
    views.push({ ai: { provider, baseUrl, model, reasoning, configured }, learner,
      voice: { engine: voice.engine, swissNumbers: voice.swissNumbers, fillers: voice.fillers } });
  }
  return views;
}

module.exports = { sequence, stored };
