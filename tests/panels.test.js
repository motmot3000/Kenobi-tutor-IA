// The sliding panels of app.js (navigation under 760 px, lesson context under 960 px): the focus goes in when one
// opens and back to its button when it closes, and a panel left open is closed when the window grows past its
// breakpoint. The functions are cut out of app.js, which is a page script, and run against a small fake page.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const FIRST = "const panelsOpen =";
const LAST = 'sidebarDrawer.addEventListener("change", dropPanelsOutOfRange);';
assert.ok(SOURCE.includes(FIRST) && SOURCE.includes(LAST), "panel functions moved: update this test");
const PANELS = SOURCE.slice(SOURCE.indexOf(FIRST), SOURCE.indexOf(LAST) + LAST.length);

function setup({ narrow = true, drawer = true } = {}) {
  const classes = new Set();
  const page = { activeElement: null };
  const element = (inPanel = false) => ({
    inPanel,
    isConnected: true,
    closest: () => (inPanel ? {} : null),
    focus() { page.activeElement = this; }
  });
  const body = Object.assign(element(), { classList: { contains: (name) => classes.has(name), add: (name) => classes.add(name), remove: (...names) => names.forEach((name) => classes.delete(name)) } });
  const backdrop = { hidden: true };
  const sidebarClose = element(true);
  const contextClose = element(true);
  const query = (matches) => ({ matches, listeners: [], addEventListener(type, handler) { this.listeners.push(handler); } });
  const narrowScreen = query(narrow);
  const sidebarDrawer = query(drawer);
  const document = {
    body,
    get activeElement() { return page.activeElement; },
    getElementById: (id) => (id === "page-backdrop" ? backdrop : null),
    querySelector: (selector) => (selector === ".sidebar-close" ? sidebarClose : null)
  };
  const contextPanel = { querySelector: (selector) => (selector === ".context-close" ? contextClose : null) };
  const code = vm.runInNewContext(`let panelOpener = null;\n${PANELS}\n({ closePanels, openPanel })`, { document, narrowScreen, sidebarDrawer, contextPanel });
  const resize = (queries) => { for (const mql of queries) mql.listeners.forEach((handler) => handler()); };
  return { ...code, classes, page, body, backdrop, element, sidebarClose, contextClose, narrowScreen, sidebarDrawer, resize };
}

test("an opened panel takes the focus, and closing it gives the focus back to the button that opened it", () => {
  const env = setup();
  const menu = env.element();
  menu.focus();
  env.openPanel("sidebar", menu);
  assert.ok(env.classes.has("sidebar-open"));
  assert.equal(env.backdrop.hidden, false);
  assert.equal(env.page.activeElement, env.sidebarClose);
  env.closePanels();
  assert.equal(env.classes.size, 0);
  assert.equal(env.backdrop.hidden, true);
  assert.equal(env.page.activeElement, menu);

  const toggle = env.element();
  env.openPanel("context", toggle);
  assert.equal(env.page.activeElement, env.contextClose);
  env.page.activeElement = env.body;
  env.closePanels();
  assert.equal(env.page.activeElement, toggle, "the focus lost with the panel returns to the button");
});

test("closing a panel leaves the focus alone when it is elsewhere, and does nothing when no panel is open", () => {
  const env = setup();
  const menu = env.element();
  env.openPanel("sidebar", menu);
  const composer = env.element();
  composer.focus();
  env.closePanels();
  assert.equal(env.page.activeElement, composer);

  env.closePanels();
  assert.equal(env.page.activeElement, composer);
  assert.equal(env.backdrop.hidden, true);
});

test("a panel left open is closed, veil included, when the window grows past its breakpoint", () => {
  const env = setup();
  env.openPanel("context", env.element());
  env.narrowScreen.matches = false;
  env.resize([env.narrowScreen]);
  assert.equal(env.classes.size, 0);
  assert.equal(env.backdrop.hidden, true);

  const side = setup();
  side.openPanel("sidebar", side.element());
  side.sidebarDrawer.matches = false;
  side.resize([side.sidebarDrawer]);
  assert.equal(side.classes.size, 0);
  assert.equal(side.backdrop.hidden, true);
});

test("a panel that is still under its breakpoint stays open when another breakpoint is crossed", () => {
  const env = setup({ narrow: true, drawer: true });
  env.openPanel("context", env.element());
  env.sidebarDrawer.matches = false;
  env.resize([env.sidebarDrawer]);
  assert.ok(env.classes.has("context-open"));
  assert.equal(env.backdrop.hidden, false);
});
