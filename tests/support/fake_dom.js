// A minimal fake DOM inside a vm context, to run the real page scripts (app.js…) under Node without a browser.
// Whatever is not simulated is undefined: a gap shows at once, it is never hidden.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "../..");

function classSet() {
  const names = new Set();
  return {
    add(...list) { for (const name of list) names.add(name); },
    remove(...list) { for (const name of list) names.delete(name); },
    toggle(name, force) {
      const on = force === undefined ? !names.has(name) : Boolean(force);
      if (on) names.add(name); else names.delete(name);
      return on;
    },
    contains(name) { return names.has(name); },
    toString() { return [...names].join(" "); }
  };
}

function makeNode(tag, realm) {
  const listeners = new Map();
  const subnodes = new Map();
  const attributes = new Map();
  const appended = [];
  const node = {
    tagName: String(tag).toUpperCase(),
    id: "", className: "", value: "", textContent: "", title: "", placeholder: "", name: "", type: "", href: "",
    hidden: false, disabled: false, checked: false, readOnly: false, selected: false, tabIndex: 0, open: false,
    selectionStart: 0, selectionEnd: 0, scrollTop: 0, scrollLeft: 0, scrollHeight: 0, clientHeight: 0, clientWidth: 0,
    offsetWidth: 0, offsetHeight: 0, files: [], dataset: {}, children: appended, parentNode: null,
    style: {
      setProperty(name, value) { this[name] = String(value); },
      removeProperty(name) { delete this[name]; }
    },
    isConnected: true, _html: "", classList: classSet(), __listeners: listeners,
    get innerHTML() { return this._html; },
    // The nodes that were inside leave the page, and the focus one of them held goes with it.
    set innerHTML(value) {
      this._html = String(value);
      for (const child of [...appended, ...subnodes.values()]) {
        if (child?.contains?.(realm?.focused)) realm.focused = null;
        if (child && typeof child === "object") Object.assign(child, { isConnected: false, parentNode: null });
      }
      appended.length = 0;
      subnodes.clear();
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      if (!listeners.get(type).includes(fn)) listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    dispatchEvent(event) {
      const ev = Object.assign({
        target: node, currentTarget: node, defaultPrevented: false,
        preventDefault() { ev.defaultPrevented = true; }, stopPropagation() {}
      }, event);
      for (const fn of [...(listeners.get(ev.type) || [])]) fn.call(node, ev);
      return !ev.defaultPrevented;
    },
    querySelector(selector) {
      if (!subnodes.has(selector)) subnodes.set(selector, Object.assign(makeNode(selector, realm), { parentNode: node }));
      return subnodes.get(selector);
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    matches() { return false; },
    contains(other) {
      for (let at = other; at; at = at.parentNode) if (at === node) return true;
      return false;
    },
    getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    removeAttribute(name) { attributes.delete(name); },
    hasAttribute(name) { return attributes.has(name); },
    focus() { if (realm) realm.focused = node; },
    blur() { if (realm && realm.focused === node) realm.focused = null; },
    click() { node.dispatchEvent({ type: "click" }); },
    select() { node.selectionStart = 0; node.selectionEnd = String(node.value).length; },
    setSelectionRange(start, end) { node.selectionStart = start; node.selectionEnd = end; },
    scrollIntoView() {},
    scrollTo() {},
    getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    appendChild(child) {
      appended.push(child);
      if (child && typeof child === "object") child.parentNode = node;
      return child;
    },
    insertBefore(child) { return node.appendChild(child); },
    append(...items) { for (const item of items) node.appendChild(item); },
    prepend(...items) { for (const item of items) node.appendChild(item); },
    remove() {},
    replaceChildren() { appended.length = 0; },
    cloneNode() { return makeNode(tag, realm); },
    show() {}, close() {}, showModal() {}
  };
  return node;
}

// `matches` maps a media query to a boolean (default: no query matches).
function createRealm({ fetch, globals = {}, matches = () => false } = {}) {
  const realm = { focused: null, byId: new Map() };
  const doc = makeNode("document", realm);
  doc.hidden = false;
  doc.visibilityState = "visible";
  Object.defineProperty(doc, "activeElement", { get: () => realm.focused || doc.body });
  doc.body = makeNode("body", realm);
  doc.documentElement = makeNode("html", realm);
  doc.head = makeNode("head", realm);
  doc.getElementById = (id) => {
    if (!realm.byId.has(id)) {
      const node = makeNode("div", realm);
      node.id = id;
      realm.byId.set(id, node);
    }
    return realm.byId.get(id);
  };
  doc.createElement = (tag) => makeNode(tag, realm);
  doc.execCommand = () => false;
  realm.document = doc;

  const storage = new Map();
  const windowNode = makeNode("window", realm);
  const sandbox = {};
  Object.assign(sandbox, {
    window: sandbox,
    self: sandbox,
    document: doc,
    addEventListener: windowNode.addEventListener,
    removeEventListener: windowNode.removeEventListener,
    dispatchEvent: windowNode.dispatchEvent,
    location: { href: "http://127.0.0.1:18200/", origin: "http://127.0.0.1:18200", protocol: "http:", host: "127.0.0.1:18200", hostname: "127.0.0.1", pathname: "/", search: "", hash: "" },
    history: { replaceState() {}, pushState() {} },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); },
      clear: () => storage.clear()
    },
    navigator: { userAgent: "node-test", platform: "Linux x86_64", language: "fr-CH", languages: ["fr-CH"], onLine: true },
    matchMedia: (query) => ({ matches: Boolean(matches(query)), media: query, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ lineHeight: "20px", paddingTop: "0px", paddingLeft: "0px", getPropertyValue: () => "" }),
    requestAnimationFrame: (callback) => setTimeout(callback, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    Event: class Event {
      constructor(type, init = {}) { this.type = type; Object.assign(this, init); }
      preventDefault() { this.defaultPrevented = true; }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
    },
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1, isSecureContext: true,
    console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    AbortController, TextEncoder, TextDecoder, URL, URLSearchParams, performance, structuredClone,
    crypto: require("node:crypto").webcrypto,
    CSS: { escape: (value) => String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`) },
    fetch: fetch || (async () => { throw new TypeError("Failed to fetch"); }),
    ...globals
  });
  realm.sandbox = sandbox;
  vm.createContext(sandbox);
  return realm;
}

function loadScript(realm, file) {
  const absolute = path.isAbsolute(file) ? file : path.join(ROOT, file);
  vm.runInContext(fs.readFileSync(absolute, "utf8"), realm.sandbox, { filename: absolute });
}

function evaluate(realm, code) {
  return vm.runInContext(code, realm.sandbox);
}

function jsonResponse(data, { status = 200, tag = null, length = null } = {}) {
  const headers = { etag: tag ? `"${tag}"` : null, "content-length": length ? String(length) : null };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
    json: async () => data,
    text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
    body: null
  };
}

// A server-sent stream driven by the test: event() adds one event, raw() a piece cut anywhere, end() closes. An abort
// rejects the pending read.
function sseResponse(signal) {
  const encoder = new TextEncoder();
  const queue = [];
  let waiting = null;
  const deliver = (item) => {
    if (waiting) { const resolve = waiting.resolve; waiting = null; resolve(item); } else queue.push(item);
  };
  if (signal) {
    signal.addEventListener("abort", () => {
      if (!waiting) return;
      const reject = waiting.reject;
      waiting = null;
      reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
    });
  }
  const reader = {
    read: () => new Promise((resolve, reject) => {
      if (queue.length) resolve(queue.shift());
      else waiting = { resolve, reject };
    })
  };
  return {
    response: { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), body: { getReader: () => reader } },
    event(type, data) { deliver({ done: false, value: encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`) }); },
    raw(text) { deliver({ done: false, value: encoder.encode(text) }); },
    end() { deliver({ done: true, value: undefined }); }
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (value) => JSON.parse(JSON.stringify(value));

module.exports = { ROOT, createRealm, loadScript, evaluate, jsonResponse, sseResponse, sleep, clone, makeNode };
