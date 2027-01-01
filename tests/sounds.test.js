// The verdict sounds (sounds.js), with a fake audio context.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRealm } = require("./support/tree_dom.js");

// `allowed`: does the browser let the audio start?
function setup({ choice, localStorage, allowed = true } = {}) {
  const contexts = [];
  let notes = 0;
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  class AudioContext {
    constructor() {
      Object.assign(this, { state: "suspended", currentTime: 0, destination: {} });
      contexts.push(this);
    }
    change(state) {
      this.state = state;
      this.onstatechange?.();
    }
    resume() {
      if (allowed) this.change("running");
      return allowed ? Promise.resolve() : Promise.reject(new Error("no gesture yet"));
    }
    createOscillator() { return { frequency: param(), connect() {}, start() { notes += 1; }, stop() {} }; }
    createGain() { return { gain: param(), connect() {} }; }
    createBiquadFilter() { return { frequency: param(), connect() {} }; }
  }
  const realm = createRealm({ globals: { AudioContext, ...(localStorage && { localStorage }) }, stored: choice ? { "kenobi.sounds": choice } : {} });
  realm.load("sounds.js");
  const { window, storage } = realm;
  return {
    window, storage, contexts,
    sounds: window.KenobiSounds,
    notes: () => notes,
    gesture: (type = "pointerdown") => window.dispatchEvent({ type }),
    waiting: () => window.listeners.filter(({ type }) => ["pointerdown", "pointerup", "keydown"].includes(type)).length
  };
}

test("no audio is opened while the sounds are off, and they get it when they are turned on", () => {
  const page = setup({ choice: "off" });
  page.gesture();
  page.gesture("keydown");
  page.sounds.play("success");
  assert.equal(page.contexts.length, 0);
  assert.equal(page.waiting(), 0);
  page.sounds.setEnabled(true);
  page.sounds.play("success");
  assert.equal(page.contexts.length, 1);
  assert.ok(page.notes());
});

test("the first gesture opens the audio, then nothing listens to the page until the system suspends it", () => {
  const page = setup();
  assert.equal(page.waiting(), 3);
  page.gesture();
  assert.equal(page.contexts.length, 1);
  assert.equal(page.waiting(), 0);
  page.contexts[0].change("interrupted"); // a phone call, on iOS
  assert.equal(page.waiting(), 3);
  page.gesture("pointerup");
  assert.equal(page.contexts[0].state, "running");
  assert.equal(page.contexts.length, 1);
  assert.equal(page.waiting(), 0);
});

test("a gesture the browser does not take for one is followed by the next", () => {
  const page = setup({ allowed: false });
  page.gesture();
  assert.equal(page.waiting(), 3);
  page.gesture("pointerup");
  assert.equal(page.contexts.length, 1, "the same audio is tried again");
});

test("the sounds can be turned off in a browser that keeps nothing", () => {
  const refuse = () => { throw new Error("SecurityError"); };
  const page = setup({ localStorage: { getItem: refuse, setItem: refuse } });
  assert.equal(page.sounds.enabled(), true);
  page.sounds.setEnabled(false);
  assert.equal(page.sounds.enabled(), false);
  page.sounds.play("error");
  assert.equal(page.notes(), 0);
  page.sounds.setEnabled(true);
  page.sounds.play("error");
  assert.ok(page.notes());
});

test("the choice is read once, then follows the other tabs", () => {
  const kept = { "kenobi.sounds": "on" };
  let reads = 0;
  const page = setup({ localStorage: { getItem: (key) => { reads += 1; return kept[key] ?? null; }, setItem: (key, value) => { kept[key] = value; } } });
  for (let count = 0; count < 5; count += 1) page.gesture("keydown");
  page.sounds.play("success");
  assert.equal(reads, 1);
  kept["kenobi.sounds"] = "off";
  page.window.dispatchEvent({ type: "storage", key: "kenobi.layout.v1" });
  assert.equal(page.sounds.enabled(), true);
  page.window.dispatchEvent({ type: "storage", key: "kenobi.sounds" });
  assert.equal(page.sounds.enabled(), false);
  assert.equal(page.waiting(), 0);
  delete kept["kenobi.sounds"];
  page.window.dispatchEvent({ type: "storage", key: null }); // everything erased
  assert.equal(page.sounds.enabled(), true);
});
