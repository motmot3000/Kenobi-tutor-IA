// The body of index.html as a real tree inside a vm context: parsed markup, events that bubble up to the window, a focus
// that `disabled`, `hidden` and `inert` refuse. For the scripts that build their own nodes, like the guided tour and its
// library. No layout: every box is empty, unless a test gives it a size.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "../..");
const VOID = new Set(["br", "hr", "img", "input"]);
const TOKEN = /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|[^<]+/g;
const ATTRIBUTE = /([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g;
// Selectors: compounds of a tag, #id, .class, [attribute] and :last-child, with spaces and commas between them.
const COMPOUND = /(:last-child)|([#.]?)([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;

function matchesCompound(node, compound) {
  if (compound.replace(COMPOUND, "") !== "") throw new Error(`selector not simulated: ${compound}`);
  return [...compound.matchAll(COMPOUND)].every(([, last, kind, name, attribute, value]) => {
    if (last) return node === node.parentElement?.children.at(-1);
    if (attribute) return node.hasAttribute(attribute) && (value === undefined || node.getAttribute(attribute) === value);
    if (kind === "#") return node.id === name;
    if (kind === ".") return node.classList.contains(name);
    return node.localName === name;
  });
}

function matchesSelector(node, selector) {
  return selector.split(",").some((one) => {
    const compounds = one.trim().split(/\s+/);
    if (!matchesCompound(node, compounds.pop())) return false;
    for (let at = node.parentElement; at && compounds.length; at = at.parentElement) {
      if (matchesCompound(at, compounds[compounds.length - 1])) compounds.pop();
    }
    return !compounds.length;
  });
}

function createRealm({ html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8"), globals = {}, stored = {} } = {}) {
  let focused = null;

  class Target {
    constructor() { this.listeners = []; }
    addEventListener(type, fn) { if (!this.listeners.some((item) => item.type === type && item.fn === fn)) this.listeners.push({ type, fn }); }
    removeEventListener(type, fn) { this.listeners = this.listeners.filter((item) => item.type !== type || item.fn !== fn); }
    dispatchEvent(init) {
      let stopped = false;
      const event = Object.assign({ target: this, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; }, stopPropagation() { stopped = true; } }, init);
      for (let at = this; at && !stopped; at = at.parentNode) {
        for (const { type, fn } of [...at.listeners]) if (type === event.type) fn.call(at, event);
        at[`on${event.type}`]?.(event);
      }
      return !event.defaultPrevented;
    }
  }

  class Node extends Target {
    constructor(tag) {
      super();
      Object.assign(this, { localName: tag, tagName: tag.toUpperCase(), attributes: new Map(), childNodes: [], parentNode: null, style: {}, offsetWidth: 0, offsetHeight: 0, clientWidth: 0, clientHeight: 0 });
    }
    get children() { return this.childNodes.filter((child) => typeof child !== "string"); }
    get parentElement() { return this.parentNode instanceof Node ? this.parentNode : null; }
    get isConnected() { return this === body || Boolean(this.parentElement?.isConnected); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    removeAttribute(name) { this.attributes.delete(name); }
    hasAttribute(name) { return this.attributes.has(name); }
    get dataset() { return Object.fromEntries([...this.attributes].filter(([name]) => name.startsWith("data-")).map(([name, value]) => [name.slice(5).replace(/-(\w)/g, (all, letter) => letter.toUpperCase()), value])); }
    get classList() {
      const names = () => this.className.split(/\s+/).filter(Boolean);
      return {
        contains: (name) => names().includes(name),
        add: (name) => { if (!names().includes(name)) this.className = [...names(), name].join(" "); },
        remove: (name) => { this.className = names().filter((item) => item !== name).join(" "); }
      };
    }
    append(...items) {
      for (const item of items) {
        if (typeof item !== "string") {
          item.remove();
          item.parentNode = this;
        }
        this.childNodes.push(item);
      }
    }
    remove() {
      const parent = this.parentElement;
      if (!parent) return;
      parent.childNodes = parent.childNodes.filter((child) => child !== this);
      this.parentNode = null;
    }
    replaceWith(node) {
      const parent = this.parentElement;
      node.remove();
      node.parentNode = parent;
      parent.childNodes[parent.childNodes.indexOf(this)] = node;
      this.parentNode = null;
    }
    get textContent() { return this.childNodes.map((child) => (typeof child === "string" ? child : child.textContent)).join(""); }
    get innerHTML() { return this.childNodes.map((child) => (typeof child === "string" ? child : child.outerHTML)).join(""); }
    set innerHTML(markup) {
      for (const child of this.children) child.parentNode = null;
      this.childNodes = [];
      const open = [this];
      for (const [all, closing, tag, attributes, selfClosing] of String(markup).matchAll(TOKEN)) {
        if (closing) {
          while (open.length > 1 && open.pop().localName !== closing);
        } else if (tag) {
          const node = new Node(tag);
          for (const [, name, double, single] of attributes.matchAll(ATTRIBUTE)) node.setAttribute(name, double ?? single ?? "");
          open[open.length - 1].append(node);
          if (!selfClosing && !VOID.has(tag)) open.push(node);
        } else if (!all.startsWith("<!--")) open[open.length - 1].append(all);
      }
    }
    get outerHTML() { return `<${this.localName}${[...this.attributes].map(([name, value]) => ` ${name}="${value}"`).join("")}>${VOID.has(this.localName) ? "" : `${this.innerHTML}</${this.localName}>`}`; }
    matches(selector) { return matchesSelector(this, selector); }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
    contains(node) { return node === this || Boolean(node?.parentElement && this.contains(node.parentElement)); }
    querySelectorAll(selector) { return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    scrollIntoView() {}
    get isAsleep() { return this.inert || this.hidden || Boolean(this.parentElement?.isAsleep); }
    focus() {
      const reachable = this.isConnected && !this.disabled && !this.isAsleep;
      if (reachable && (this.hasAttribute("tabindex") || ["button", "input", "textarea", "select"].includes(this.localName) || this.matches("a[href]"))) focused = this;
    }
    click() { if (!this.disabled && !this.isAsleep) this.dispatchEvent({ type: "click" }); }
    // A <dialog>: the focus goes to the element that asks for it, and back where it was. Its « close » event comes later.
    showModal() {
      this.open = true;
      this.focusBefore = document.activeElement;
      this.querySelector("[autofocus]")?.focus();
    }
    close() {
      this.open = false;
      this.focusBefore?.focus();
      setTimeout(() => this.dispatchEvent({ type: "close" }));
    }
  }
  for (const [property, name] of [["id", "id"], ["className", "class"], ["type", "type"]]) {
    Object.defineProperty(Node.prototype, property, { get() { return this.getAttribute(name) || ""; }, set(value) { this.setAttribute(name, value); } });
  }
  for (const name of ["inert", "hidden", "disabled", "open"]) {
    Object.defineProperty(Node.prototype, name, { get() { return this.hasAttribute(name); }, set(value) { if (value) this.setAttribute(name, ""); else this.removeAttribute(name); } });
  }

  const body = new Node("body");
  const window = new Target();
  const document = Object.assign(new Target(), {
    body,
    documentElement: new Node("html"),
    parentNode: window,
    createElement: (tag) => new Node(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelector: (selector) => body.querySelector(selector),
    querySelectorAll: (selector) => body.querySelectorAll(selector)
  });
  // What leaves the page, or falls asleep, loses the focus.
  Object.defineProperty(document, "activeElement", { get: () => (focused?.isConnected && !focused.isAsleep ? focused : body) });
  body.parentNode = document;
  body.innerHTML = html.slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"));

  const storage = new Map(Object.entries(stored));
  const sandbox = Object.assign(window, {
    window, self: window, document, console, setTimeout, clearTimeout, innerWidth: 1280, innerHeight: 800, scrollX: 0, scrollY: 0,
    addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); }
    },
    ...globals
  });
  vm.createContext(sandbox);
  return {
    window: sandbox,
    document,
    storage,
    load: (file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file }),
    // A key pressed where the focus is.
    press: (key, more = {}) => document.activeElement.dispatchEvent({ type: "keydown", key, ...more })
  };
}

module.exports = { createRealm };
