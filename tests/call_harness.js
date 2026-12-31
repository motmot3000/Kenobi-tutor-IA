"use strict";
// Test bench for the call page: loads vad.js, call.js and sounds.js in a vm context with the real core.js and
// browser/speech.js, a fake DOM, a fake AudioContext, a fake microphone, a fake fetch (scripted SSE streams) and a
// controlled clock. No network, no browser.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../core.js");
const Speech = require("../browser/speech.js");

const ROOT = path.join(__dirname, "..");
const flush = () => new Promise((resolve) => setImmediate(resolve));
async function flushAll(count = 6) {
  for (let index = 0; index < count; index += 1) await flush();
}

function sse(type, data) {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function jsonResponse(value) {
  return { ok: true, status: 200, body: null, json: async () => JSON.parse(JSON.stringify(value)) };
}

// A request that never answers, until its signal aborts it.
function hanging(options = {}) {
  return new Promise((resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });
}

function makeStream(signal) {
  const chunks = [];
  let waiting = null;
  let ended = false;
  let failure = null;
  const settle = () => {
    if (!waiting) return;
    const pending = waiting;
    if (failure) {
      waiting = null;
      pending.reject(failure);
    } else if (chunks.length) {
      waiting = null;
      pending.resolve({ done: false, value: chunks.shift() });
    } else if (ended) {
      waiting = null;
      pending.resolve({ done: true, value: undefined });
    }
  };
  signal?.addEventListener("abort", () => {
    failure = new DOMException("Aborted", "AbortError");
    settle();
  });
  return {
    push(text) {
      chunks.push(new TextEncoder().encode(text));
      settle();
    },
    end() {
      ended = true;
      settle();
    },
    getReader() {
      return { read: () => new Promise((resolve, reject) => { waiting = { resolve, reject }; settle(); }) };
    }
  };
}

// What the tabs of one browser share: the locks (none in an older browser) and the storage.
function createBrowser({ locks = true } = {}) {
  const held = new Set();
  const stored = new Map();
  return {
    locks: locks ? {
      async request(name, _options, work) { // `ifAvailable`, the only way the page asks
        if (held.has(name)) return work(null);
        held.add(name);
        try { return await work({ name }); } finally { held.delete(name); }
      }
    } : undefined,
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => { stored.set(key, String(value)); },
      removeItem: (key) => { stored.delete(key); }
    }
  };
}

function makeWorld() {
  const world = {
    now: 0,
    nextId: 1,
    timers: [],
    elements: new Map(),
    meters: [],
    contexts: [],
    started: [],
    gainTargets: [],
    decoded: [],
    requests: [],
    turns: [],
    streams: [],
    wakeLocks: [],
    toasts: [],
    mic: { error: null, prompt: null },
    worklet: { error: null },
    greeting: { text: "", audio: null },
    phrases: { fillers: [], delayMs: 1100 },
    voice: { ready: true, label: "Voix locale", problem: "" },
    health: { agent: { configured: true } },
    segmentSeconds: 0.5,
    sampleRate: 48000,
    decode: () => Promise.resolve({ duration: world.segmentSeconds }),
    analyserLevel: 0,
    reducedMotion: false,
    requestsAtContext: [],
    routes: {}
  };
  world.routes = {
    "api/voice/status": () => jsonResponse(world.voice),
    "api/health": () => jsonResponse(world.health),
    "api/call/greeting": () => jsonResponse(world.greeting),
    "api/call/phrases": () => jsonResponse(world.phrases),
    "api/call/turn": (options) => {
      const stream = makeStream(options.signal);
      world.turns.push({ stream, body: JSON.parse(options.body), signal: options.signal });
      return { ok: true, status: 200, body: stream, json: async () => ({}) };
    }
  };
  return world;
}

function setTimer(world, fn, delay, every = 0) {
  const id = world.nextId;
  world.nextId += 1;
  world.timers.push({ id, at: world.now + Math.max(0, Number(delay) || 0), fn, every });
  return id;
}

function clearTimer(world, id) {
  world.timers = world.timers.filter((timer) => timer.id !== id);
}

function advance(world, ms) {
  const end = world.now + ms;
  for (;;) {
    world.timers.sort((a, b) => a.at - b.at || a.id - b.id);
    const next = world.timers[0];
    if (!next || next.at > end) break;
    world.now = next.at;
    if (next.every) next.at += next.every;
    else world.timers.shift();
    next.fn();
  }
  world.now = end;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const unescape = (html) => html.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name]);

// An element holds HTML, then the children appended to it. `writes` counts how many times its HTML was set, `texts` keeps
// what its text was set to.
function makeElement(world, id) {
  const listeners = {};
  let html = "";
  const element = {
    id,
    children: [],
    parent: null,
    writes: 0,
    texts: [],
    get innerHTML() { return html + element.children.map((child) => child.outerHTML).join(""); },
    set innerHTML(value) { html = String(value); element.children = []; element.writes += 1; },
    get outerHTML() { return `<div class="${element.className}">${element.innerHTML}</div>`; },
    get textContent() { return unescape(element.innerHTML.replace(/<[^>]*>/g, "")); },
    set textContent(value) { html = Core.escapeHtml(value); element.children = []; element.texts.push(String(value)); },
    get innerText() { return element.textContent; },
    hidden: false,
    disabled: false,
    title: "",
    className: "",
    type: "",
    open: false,
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    dataset: {},
    attributes: {},
    style: { setProperty(key, value) { element.style[key] = value; } },
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    setAttribute(key, value) { element.attributes[key] = String(value); },
    getAttribute(key) { return element.attributes[key] ?? null; },
    querySelector() { return makeElement(world, "(child)"); },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    append(...nodes) { for (const node of nodes) { node.parent = element; element.children.push(node); } },
    replaceChildren(...nodes) { html = ""; element.children = []; element.append(...nodes); },
    remove() { if (element.parent) element.parent.children = element.parent.children.filter((child) => child !== element); },
    focus() {},
    show() { element.open = true; },
    close() { element.open = false; },
    click() { for (const fn of listeners.click || []) fn({ type: "click", target: element }); },
    listeners
  };
  return element;
}

function makeDocument(world) {
  return {
    hidden: false,
    getElementById(id) {
      if (!world.elements.has(id)) world.elements.set(id, makeElement(world, id));
      return world.elements.get(id);
    },
    createElement(tag) { return makeElement(world, tag); },
    addEventListener() {}
  };
}

function makeNavigator(world, browser) {
  return {
    locks: browser.locks,
    mediaDevices: {
      getUserMedia: async () => {
        world.requests.push({ url: "getUserMedia" });
        await world.mic.prompt;
        if (world.mic.error) throw world.mic.error;
        const track = {
          kind: "audio",
          enabled: true,
          readyState: "live",
          onended: null,
          stopped: false,
          stop() { this.readyState = "ended"; this.stopped = true; }
        };
        const stream = { track, getAudioTracks: () => [track], getTracks: () => [track] };
        world.streams.push(stream);
        return stream;
      }
    },
    wakeLock: {
      request: async () => {
        const lock = { released: false, addEventListener() {}, release: async () => { lock.released = true; } };
        world.wakeLocks.push(lock);
        await world.wakeLockDelay;
        return lock;
      }
    }
  };
}

function makeAudioContextClass(world) {
  return class FakeAudioContext {
    constructor() {
      this.state = "running";
      this.sampleRate = world.sampleRate;
      this.destination = {};
      this.onstatechange = null;
      this.audioWorklet = { addModule: async () => { if (world.worklet.error) throw world.worklet.error; } };
      world.contexts.push(this);
      world.requestsAtContext.push(world.requests.length);
    }
    get currentTime() { return world.now / 1000; }
    resume() { this.state = "running"; return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
    createGain() {
      return {
        gain: {
          value: 1,
          setTargetAtTime(value) { this.value = value; world.gainTargets.push({ value, at: world.now }); },
          setValueAtTime() {},
          exponentialRampToValueAtTime() {}
        },
        connect() {},
        disconnect() {}
      };
    }
    createAnalyser() {
      return { fftSize: 2048, connect() {}, disconnect() {}, getByteTimeDomainData(array) { array.fill(128 + world.analyserLevel); } };
    }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createBufferSource() {
      return {
        buffer: null,
        onended: null,
        stopped: false,
        startedAt: null,
        connect() {},
        disconnect() {},
        start(at) {
          this.startedAt = at;
          world.started.push(this);
          this.end = setTimer(world, () => this.onended?.(), (at + this.buffer.duration) * 1000 - world.now);
        },
        stop() { this.stopped = true; clearTimer(world, this.end); }
      };
    }
    decodeAudioData(buffer) {
      world.decoded.push(buffer.byteLength);
      return world.decode(buffer);
    }
  };
}

function makeWorkletNodeClass(world) {
  return class FakeAudioWorkletNode {
    constructor(context, name) {
      this.context = context;
      this.name = name;
      this.disconnected = false;
      this.port = { onmessage: null, postMessage() {} };
      world.meters.push(this);
    }
    connect() {}
    disconnect() { this.disconnected = true; }
  };
}

function makeSandbox(world, windowListeners, browser = createBrowser()) {
  const sandbox = {
    console,
    setTimeout: (fn, delay, ...args) => setTimer(world, () => fn(...args), delay),
    clearTimeout: (id) => clearTimer(world, id),
    setInterval: (fn, delay) => setTimer(world, fn, delay, delay),
    clearInterval: (id) => clearTimer(world, id),
    requestAnimationFrame: (fn) => setTimer(world, () => fn(world.now), 16),
    cancelAnimationFrame: (id) => clearTimer(world, id),
    performance: { now: () => world.now },
    Date: class extends Date { static now() { return world.now; } },
    atob,
    btoa,
    TextDecoder,
    TextEncoder,
    AbortController,
    DOMException,
    Promise,
    Uint8Array,
    Float32Array,
    Int16Array,
    DataView,
    ArrayBuffer,
    queueMicrotask,
    fetch: async (url, options = {}) => {
      world.requests.push({ url, method: options.method || "GET" });
      const route = world.routes[url];
      if (!route) throw new TypeError(`no route for ${url}`);
      return route(options);
    },
    document: makeDocument(world),
    navigator: makeNavigator(world, browser),
    isSecureContext: true,
    AudioContext: makeAudioContextClass(world),
    AudioWorkletNode: makeWorkletNodeClass(world),
    KenobiCore: { ...Core, localDate: () => "2026-12-04" },
    KenobiSpeech: Speech,
    localStorage: browser.localStorage,
    matchMedia: (query) => ({ media: query, matches: world.reducedMotion, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type, fn) => { (windowListeners[type] ||= []).push(fn); }
  };
  sandbox.window = sandbox;
  return sandbox;
}

function load(sandbox, file) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file });
}

function createEnv({ browser } = {}) {
  const world = makeWorld();
  const windowListeners = {};
  const sandbox = makeSandbox(world, windowListeners, browser);
  vm.createContext(sandbox);
  load(sandbox, "vad.js");
  load(sandbox, "call.js");
  const fire = (type, event = { type }) => (windowListeners[type] || []).forEach((fn) => fn(event));
  return { world, sandbox, api: sandbox.KenobiCall, windowListeners, fire };
}

// sounds.js alone, with its stored choice ("on", "off" or nothing) and a counter of audio contexts.
function createSoundsEnv(stored = null) {
  const world = makeWorld();
  const windowListeners = {};
  const sandbox = makeSandbox(world, windowListeners);
  sandbox.localStorage = { getItem: () => stored, setItem(key, value) { stored = value; } };
  vm.createContext(sandbox);
  load(sandbox, "sounds.js");
  const fire = (type, event = { type }) => (windowListeners[type] || []).forEach((fn) => fn(event));
  return { world, sandbox, sounds: sandbox.KenobiSounds, fire };
}

// vad-worklet.js in an audio thread of its own: `hear(samples)` passes them block by block, `messages` keeps what it posts.
function createMeter() {
  const messages = [];
  const sandbox = {
    currentTime: 0,
    AudioWorkletProcessor: class {
      constructor() { this.port = { postMessage: (data, transfer = []) => messages.push({ data, transfer }) }; }
    },
    registerProcessor: (_name, Processor) => { sandbox.meter = new Processor(); }
  };
  vm.createContext(sandbox);
  load(sandbox, "vad-worklet.js");
  const hear = (samples) => {
    for (let at = 0; at < samples.length; at += 128) {
      sandbox.meter.process([[samples.subarray(at, at + 128)]]);
      sandbox.currentTime += 128 / 48000;
    }
  };
  return { messages, hear };
}

function initCall(env, overrides = {}) {
  env.api.init({
    place: () => ({ view: "lesson", lessonId: "l1" }),
    placeLabel: () => "Leçon 1 · Python",
    beforeTurn: async () => {},
    toast: (message) => env.world.toasts.push(message),
    openSettings: () => {},
    ...overrides
  });
}

async function startCall(env, overrides) {
  initCall(env, overrides);
  env.api.open();
  await flushAll(30);
  return env.api.active();
}

function element(env, id) {
  return env.sandbox.document.getElementById(id);
}

// Makes the microphone hear something: one 40 ms frame every 40 ms of simulated time (constant rms). `sound(index)`
// gives the samples of a frame; by default they hold the rms.
async function feed(env, rms, ms, sound = () => new Float32Array(env.world.sampleRate * 0.04).fill(rms)) {
  for (let index = 0; index * 40 < ms; index += 1) {
    advance(env.world, 40);
    const meter = env.world.meters[env.world.meters.length - 1];
    meter?.port.onmessage?.({ data: { rms, ms: env.world.now, pcm: sound(index) } });
    await flush();
  }
}

// A sentence from the learner (clear speech), then enough silence for it to be closed and sent.
async function speak(env, ms = 1200) {
  await feed(env, 0.2, ms);
  await feed(env, 0.001, 800);
  await flushAll();
}

function lastTurn(env) {
  return env.world.turns[env.world.turns.length - 1];
}

// The sentence a turn carries: its samples (16 bits), their rate and its length.
function recording(turn) {
  const bytes = Buffer.from(turn.body.audio, "base64");
  const rate = bytes.readUInt32LE(24);
  const samples = Int16Array.from({ length: (bytes.length - 44) / 2 }, (_, index) => bytes.readInt16LE(44 + 2 * index));
  return { rate, samples, seconds: samples.length / rate };
}

const notice = (env) => element(env, "call-notice").textContent;
const status = (env) => element(env, "voice-status").textContent;
const lastGain = (env) => env.world.gainTargets.at(-1)?.value;

// A call with one sentence from the learner already sent: returns the turn the page is waiting on.
async function callWithTurn(overrides) {
  const env = createEnv();
  await startCall(env, overrides);
  await speak(env);
  const turn = lastTurn(env);
  turn.stream.push(sse("transcript", { text: "Parle-moi des listes", heard: "Parle-moi des listes" }));
  await flushAll();
  return { env, turn };
}

const SEGMENT_A = { audio: "AAAA" };      // decodes to 3 bytes
const SEGMENT_B = { audio: "AAAAAAAA" };  // decodes to 6 bytes

function plain(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

module.exports = {
  flush, flushAll, sse, createBrowser, createEnv, createSoundsEnv, createMeter, startCall, initCall, element, feed, speak, advance, lastTurn, plain,
  hanging, recording, notice, status, lastGain, callWithTurn, SEGMENT_A, SEGMENT_B
};
