"use strict";
// A tiny DOM to run settings.js in Node without a browser: ids, innerHTML (parsed with regular expressions),
// attributes, form properties (value, checked, hidden, disabled, tabIndex), simple selectors (comma lists, ids,
// classes, attributes, :checked, descendants) and events that bubble. It is not a complete DOM: it covers what the
// settings dialogs use, and nothing more.

const decode = (text) => String(text)
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const VOID = new Set(["input", "br", "img", "hr", "meta", "link", "use", "source", "col", "area", "embed", "wbr", "path"]);
const camel = (name) => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

function parseAttrs(source) {
  const attrs = {};
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(source))) {
    const raw = match[2] ?? match[3] ?? match[4];
    attrs[match[1].toLowerCase()] = raw === undefined ? "" : decode(raw);
  }
  return attrs;
}

// One compound selector: tag?, #id, .class, [attr], [attr=value], :checked
function compile(part) {
  const match = /^([a-zA-Z][\w-]*)?((?:#[\w-]+|\.[\w-]+|\[[^\]]+\]|:checked)*)$/.exec(part);
  if (!match) throw new Error(`selector not handled: ${part}`);
  const tag = match[1] ? match[1].toLowerCase() : null;
  const tests = [];
  const re = /#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\]|(:checked)/g;
  let x;
  while ((x = re.exec(match[2]))) {
    const [, id, cls, attr, quoted, singleQuoted, bare, checked] = x;
    if (id) tests.push((node) => node.id === id);
    else if (cls) tests.push((node) => node.classes.has(cls));
    else if (attr) {
      const name = attr.toLowerCase();
      const value = quoted ?? singleQuoted ?? bare;
      tests.push((node) => Object.prototype.hasOwnProperty.call(node.attrs, name)
        && (value === undefined || node.attrs[name] === value));
    } else if (checked) tests.push((node) => Boolean(node.checked));
  }
  return (node) => (!tag || node.tag === tag) && tests.every((test) => test(node));
}

class El {
  constructor(tag, attrs, parent, doc) {
    this.tag = tag;
    this.attrs = attrs;
    this.parent = parent;
    this.doc = doc;
    this.children = [];
    this.classes = new Set((attrs.class || "").split(/\s+/).filter(Boolean));
    this.dataset = {};
    for (const key of Object.keys(attrs)) if (key.startsWith("data-")) this.dataset[camel(key.slice(5))] = attrs[key];
    this._checked = "checked" in attrs;
    this._value = null;
    this._text = "";
    this._html = "";
    this._listeners = {};
    this.tabIndex = "tabindex" in attrs ? Number(attrs.tabindex) : 0;
    this.open = false;
    this.returnValue = "";
    this.files = [];
    this.style = {};
  }

  get id() { return this.attrs.id || ""; }
  get name() { return this.attrs.name || ""; }
  get type() {
    if (this.attrs.type) return this.attrs.type;
    return { input: "text", select: "select-one", textarea: "textarea" }[this.tag] || "";
  }
  get hidden() { return "hidden" in this.attrs; }
  set hidden(flag) { if (flag) this.attrs.hidden = ""; else delete this.attrs.hidden; }
  get disabled() { return "disabled" in this.attrs; }
  set disabled(flag) {
    if (flag) {
      this.attrs.disabled = "";
      // A browser drops the focus of a control that becomes disabled.
      if (this.doc.activeElement === this) this.doc.activeElement = null;
    } else delete this.attrs.disabled;
  }
  get checked() { return this._checked; }
  set checked(flag) { this._checked = Boolean(flag); }
  get value() {
    if (this._value !== null) return this._value;
    if (this.tag === "select") {
      const option = this.children.find((child) => child.tag === "option" && "selected" in child.attrs)
        || this.children.find((child) => child.tag === "option");
      return option ? (option.attrs.value ?? "") : "";
    }
    return this.attrs.value ?? "";
  }
  set value(text) {
    this._value = String(text);
    if (this.tag === "input") this.attrs.value = String(text);
  }
  get selectedOptions() {
    const options = this.children.filter((child) => child.tag === "option");
    const chosen = this._value === null
      ? options.find((option) => "selected" in option.attrs) || options[0]
      : options.find((option) => (option.attrs.value ?? "") === this._value);
    return chosen ? [chosen] : [];
  }
  get textContent() { return this._text; }
  set textContent(text) { this._text = String(text); }
  get innerHTML() { return this._html; }
  set innerHTML(html) {
    this.doc._drop(this.children);
    this.children = [];
    this._html = String(html);
    if (this.tag === "select") this._value = null;
    this.doc._parse(this._html, this);
  }
  get classList() {
    const self = this;
    return {
      add: (...names) => names.forEach((name) => self.classes.add(name)),
      remove: (...names) => names.forEach((name) => self.classes.delete(name)),
      toggle: (name, force) => {
        const on = force ?? !self.classes.has(name);
        if (on) self.classes.add(name); else self.classes.delete(name);
        return on;
      },
      contains: (name) => self.classes.has(name)
    };
  }
  setAttribute(name, text) {
    this.attrs[name] = String(text);
    if (name === "class") this.classes = new Set(String(text).split(/\s+/).filter(Boolean));
  }
  removeAttribute(name) { delete this.attrs[name]; }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
  // The listeners of this element only; emit() is the bubbling version.
  dispatch(type, event = {}) {
    event.target ??= this;
    event.currentTarget = this;
    event.preventDefault ??= () => { event.defaultPrevented = true; };
    event.stopPropagation ??= () => {};
    for (const fn of this._listeners[type] || []) fn(event);
    return event;
  }
  emit(type, extra = {}) {
    const event = { target: this, ...extra };
    for (let node = this; node; node = node.parent) if (node instanceof El) node.dispatch(type, event);
    return event;
  }
  showModal() { this.open = true; }
  close(value) {
    if (value !== undefined) this.returnValue = value;
    if (!this.open) return;
    this.open = false;
    this.dispatch("close", {});
  }
  focus() { this.doc.activeElement = this; }
  // Selecting a field gives it the focus, unless it is behind an open dialog: the page there is inert.
  select() {
    const open = this.doc.body.children.filter((node) => node.tag === "dialog" && node.open).pop();
    if (!open || this.closest("dialog") === open) this.focus();
  }
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = null; }
  remove() {
    this.doc._drop([this]);
    if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this);
    this.parent = null;
  }
  append(node) {
    node.parent = this;
    this.children.push(node);
  }
  get className() { return [...this.classes].join(" "); }
  set className(names) { this.setAttribute("class", names); }
  click() {
    if (this.disabled) return;
    this.doc.clicks.push(this);
    this.emit("click");
  }
  querySelector(selector) { return this.doc._select(selector, this, true)[0] || null; }
  querySelectorAll(selector) { return this.doc._select(selector, this, false); }
  closest(selector) {
    const test = compile(selector);
    for (let node = this; node; node = node.parent) if (node instanceof El && test(node)) return node;
    return null;
  }
}

class Doc {
  constructor() {
    this.ids = new Map();
    this.clicks = [];
    this.activeElement = null;
    this.body = new El("body", {}, null, this);
  }
  getElementById(id) { return this.ids.get(id) || null; }
  querySelector(selector) { return this._select(selector, this.body, true)[0] || null; }
  querySelectorAll(selector) { return this._select(selector, this.body, false); }
  createElement(tag) { return new El(tag.toLowerCase(), {}, null, this); }
  // A fixed container (the dialogs of the page), attached to the body.
  createStatic(id, tag = "div") {
    const el = new El(tag, { id }, this.body, this);
    this.body.children.push(el);
    this.ids.set(id, el);
    return el;
  }
  _drop(nodes) {
    for (const node of nodes) {
      if (node.id && this.ids.get(node.id) === node) this.ids.delete(node.id);
      if (this.activeElement === node) this.activeElement = null;
      this._drop(node.children);
    }
  }
  _parse(html, parent) {
    const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
    const stack = [parent];
    let match;
    while ((match = re.exec(html))) {
      const name = match[2].toLowerCase();
      if (match[1]) {
        for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === name) { stack.length = i; break; }
        continue;
      }
      const selfClosing = /\/\s*$/.test(match[3]);
      const node = new El(name, parseAttrs(selfClosing ? match[3].replace(/\/\s*$/, "") : match[3]),
        stack[stack.length - 1], this);
      stack[stack.length - 1].children.push(node);
      if (node.id) this.ids.set(node.id, node);
      if (name === "textarea") {
        const start = re.lastIndex;
        const end = html.indexOf("</textarea>", start);
        const stop = end < 0 ? html.length : end;
        node._value = decode(html.slice(start, stop));
        re.lastIndex = stop;
        continue;
      }
      if (!selfClosing && !VOID.has(name)) stack.push(node);
    }
  }
  _select(selector, root, firstOnly) {
    const chains = selector.split(",").map((part) => part.trim().split(/\s+/).map(compile));
    const out = [];
    const matchesChain = (chain, node) => {
      if (!chain[chain.length - 1](node)) return false;
      let index = chain.length - 2;
      for (let parent = node.parent; parent && index >= 0; parent = parent.parent) {
        if (chain[index](parent)) index--;
      }
      return index < 0;
    };
    const walk = (node) => {
      for (const child of node.children) {
        if (chains.some((chain) => matchesChain(chain, child))) {
          out.push(child);
          if (firstOnly) return true;
        }
        if (walk(child) && firstOnly) return true;
      }
      return false;
    };
    walk(root);
    return out;
  }
}

module.exports = { Doc, El, compile };
