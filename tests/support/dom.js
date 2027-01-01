// A minimal fake DOM in a vm context, to run the real scripts of the page (editor.js, terminal.js) under Node
// without a browser. What is not simulated is absent (undefined): a gap shows at once, it is never hidden.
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
    hidden: false, disabled: false, checked: false, readOnly: false, tabIndex: 0, open: false,
    selectionStart: 0, selectionEnd: 0, scrollTop: 0, scrollLeft: 0, clientHeight: 0, clientWidth: 0,
    dataset: {}, children: appended, parentNode: null, parentElement: null, isConnected: true, _html: "",
    style: {
      setProperty(name, value) { this[name] = String(value); },
      removeProperty(name) { delete this[name]; }
    },
    classList: classSet(),
    rect: { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 },
    get innerHTML() { return appended.length ? appended.map((child) => child.innerHTML || child.textContent).join("") : this._html; },
    set innerHTML(value) { this._html = String(value); appended.length = 0; subnodes.clear(); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      if (!listeners.get(type).includes(fn)) listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    listenerCount(type) { return (listeners.get(type) || []).length; },
    dispatchEvent(event) {
      const ev = Object.assign({
        target: node, currentTarget: node, defaultPrevented: false,
        preventDefault() { ev.defaultPrevented = true; }, stopPropagation() {}
      }, event);
      for (const fn of [...(listeners.get(ev.type) || [])]) fn.call(node, ev);
      return !ev.defaultPrevented;
    },
    querySelector(selector) {
      if (!subnodes.has(selector)) subnodes.set(selector, makeNode(selector, realm));
      return subnodes.get(selector);
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    matches() { return false; },
    contains() { return false; },
    getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    removeAttribute(name) { attributes.delete(name); },
    hasAttribute(name) { return attributes.has(name); },
    focus() { if (realm) realm.focused = node; },
    blur() { if (realm && realm.focused === node) realm.focused = null; },
    click() { node.dispatchEvent({ type: "click" }); },
    select() { node.selectionStart = 0; node.selectionEnd = String(node.value).length; },
    setSelectionRange(start, end) { node.selectionStart = start; node.selectionEnd = end; },
    // Like the DOM: setRangeText is not stopped by readonly (only what the user types is).
    setRangeText(text, start, end) {
      const value = String(node.value);
      node.value = value.slice(0, start) + String(text) + value.slice(end);
      node.selectionStart = node.selectionEnd = start + String(text).length;
    },
    getBoundingClientRect() { return node.rect; },
    appendChild(child) {
      appended.push(child);
      if (child && typeof child === "object") child.parentNode = node;
      return child;
    },
    insertBefore(child, next) {
      appended.splice(appended.includes(next) ? appended.indexOf(next) : appended.length, 0, child);
      child.parentNode = node;
      return child;
    },
    get lastElementChild() { return appended[appended.length - 1] || null; },
    remove() {
      const siblings = node.parentNode?.children;
      if (siblings?.includes(node)) siblings.splice(siblings.indexOf(node), 1);
      node.parentNode = null;
    },
    showPopover() {},
    hidePopover() {}
  };
  return node;
}

// A vm context with a document, a window and a storage; `fetch` comes from the test. Pages given the same `storage` are the
// same browser: a page loaded again, another tab.
function createRealm({ fetch, globals = {}, storage = new Map() } = {}) {
  const realm = { focused: null, byId: new Map(), storage };
  const doc = makeNode("document", realm);
  doc.visibilityState = "visible";
  doc.activeElement = null;
  doc.body = makeNode("body", realm);
  doc.getElementById = (id) => {
    if (!realm.byId.has(id)) {
      const node = makeNode("div", realm);
      node.id = id;
      realm.byId.set(id, node);
    }
    return realm.byId.get(id);
  };
  doc.createElement = (tag) => makeNode(tag, realm);
  // Like a browser: execCommand refuses to edit a read-only field, and reports the typing.
  doc.execCommand = (command, _ui, value) => {
    const target = realm.focused;
    if (!target || target.readOnly) return false;
    if (command === "insertText") target.setRangeText(String(value ?? ""), target.selectionStart, target.selectionEnd);
    else if (command === "delete") target.setRangeText("", target.selectionStart, target.selectionEnd);
    else return false;
    target.dispatchEvent({ type: "input" });
    return true;
  };
  realm.document = doc;

  const windowNode = makeNode("window", realm);
  const sandbox = {};
  Object.assign(sandbox, {
    window: sandbox,
    document: doc,
    addEventListener: windowNode.addEventListener,
    removeEventListener: windowNode.removeEventListener,
    dispatchEvent: windowNode.dispatchEvent,
    listenerCount: windowNode.listenerCount,
    location: { origin: "http://127.0.0.1:18200", protocol: "http:", host: "127.0.0.1:18200", pathname: "/", search: "", hash: "" },
    history: { replaceState() {} },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); }
    },
    navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/153.0", platform: "Linux x86_64", language: "fr-CH", onLine: true },
    getComputedStyle: () => ({ lineHeight: "20px", paddingTop: "0px", paddingLeft: "0px" }),
    ResizeObserver: class { observe() {} },
    requestAnimationFrame: (callback) => setTimeout(callback, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    innerWidth: 1280, innerHeight: 800, isSecureContext: true,
    console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    AbortController, TextEncoder, TextDecoder, URL, URLSearchParams,
    fetch: fetch || (async () => { throw new TypeError("Failed to fetch"); }),
    ...globals
  });
  realm.sandbox = sandbox;
  realm.windowNode = windowNode;
  vm.createContext(sandbox);
  return realm;
}

function loadScript(realm, file) {
  const absolute = path.isAbsolute(file) ? file : path.join(ROOT, file);
  vm.runInContext(fs.readFileSync(absolute, "utf8"), realm.sandbox, { filename: absolute });
}

function jsonResponse(data, { status = 200 } = {}) {
  return { ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = { ROOT, createRealm, loadScript, jsonResponse, sleep, makeNode };
