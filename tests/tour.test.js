// The welcome screen and the guided tour (tour.js), on the real page and with the real TourGuide library.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRealm } = require("./support/tree_dom.js");

const DONE_KEY = "kenobi.tour.v1";
// Twenty turns of the timers rather than twenty milliseconds: on a busy machine, a chain of timers moves one link per turn.
const later = async (turns = 20) => { for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setTimeout(resolve, 1)); };

function setup({ connected = true, ...options } = {}) {
  const realm = createRealm(options);
  realm.load("assets/vendor/tourguide/tour.js");
  realm.load("tour.js");
  const { document, window } = realm;
  const settings = [];
  const Tour = window.KenobiTour;
  Tour.init({ mode: () => "browser", connected: () => connected, openSettings: (tab) => settings.push({ tab, focus: document.activeElement }) });
  const card = () => document.querySelector(".tg-dialog");
  const button = (id) => document.getElementById(`tg-dialog-${id}-btn`);
  const close = () => card().querySelector(".tg-dialog-close-btn");
  const help = document.querySelector("[data-action=\"open-welcome\"]");
  return { ...realm, Tour, settings, card, button, close, help };
}

// The tour as one opens it from the rail.
async function touring(options) {
  const page = setup(options);
  page.help.focus();
  await page.Tour.start();
  return page;
}

test("the tour is a modal dialog with a name, and a close button one can reach and hear", async () => {
  const { card, close, document } = await touring();
  assert.equal(card().getAttribute("role"), "dialog");
  assert.equal(card().getAttribute("aria-modal"), "true");
  assert.equal(document.getElementById(card().getAttribute("aria-labelledby")).textContent, "Bienvenue sur Kenobi (étape 1 sur 7)");
  assert.match(document.getElementById(card().getAttribute("aria-describedby")).textContent, /Petite visite en six étapes/);
  assert.equal(close().localName, "button");
  assert.equal(close().getAttribute("aria-label"), "Fermer la visite");
  assert.equal(card().querySelectorAll("#tg-dialog-close-btn").length, 0, "the library's own cross is gone");
});

test("the tour takes the focus, keeps Tab in its card, and gives the focus back when Escape closes it", async () => {
  const { button, card, close, document, help, press } = await touring();
  assert.equal(document.activeElement, button("next"));
  await press("ArrowRight");
  await later();
  assert.equal(card().querySelector(".tg-dialog-title").textContent, "Tes cours (étape 2 sur 7)");
  const order = [close(), button("prev"), button("next")];
  for (const expected of [...order, order[0]]) {
    press("Tab");
    assert.equal(document.activeElement, expected);
  }
  for (const expected of [order[2], order[1], order[0], order[2]]) {
    press("Tab", { shiftKey: true });
    assert.equal(document.activeElement, expected);
  }
  press("Escape");
  await later();
  assert.equal(card(), null);
  assert.equal(document.activeElement, help);
});

test("the tour is a dialog as soon as it shows, and leaves nothing behind when it closes at once", async () => {
  const { Tour, card, close, document, help, press } = setup();
  help.focus();
  const started = Tour.start();
  await later();
  assert.equal(card().style.display, "block");
  assert.ok(card().contains(document.activeElement));
  close().click();
  await started;
  await later();
  assert.equal(document.activeElement, help);
  assert.ok(press("ArrowRight") && press("Escape"), "its library does not take the keys of the page");
});

test("the page behind the tour is out of reach until it closes, except the toast, which only speaks", async () => {
  const { Tour, close, document } = setup();
  document.getElementById("call-panel").inert = true;
  const asleep = () => document.body.children.filter((node) => node.inert).map((node) => node.id || node.className);
  await Tour.start();
  assert.ok(asleep().includes("app-shell") && asleep().includes("settings-dialog"));
  assert.ok(!asleep().includes("toast"));
  close().click();
  await later();
  assert.deepEqual(asleep(), ["call-panel"], "what was already out of reach stays so");
  assert.equal(document.activeElement, document.getElementById("main-content"), "opened by itself: the focus goes to the content");
});

test("a tour opened again shows its text and answers its buttons", async () => {
  const { Tour, button, card, close, document } = await touring();
  close().click();
  await later();
  await Tour.start();
  assert.equal(document.querySelectorAll(".tg-dialog").length, 1);
  assert.equal(document.querySelectorAll(".tg-backdrop").length, 1);
  assert.match(card().querySelector(".tg-dialog-body").textContent, /Kenobi est ton tuteur/);
  button("next").click();
  await later();
  assert.match(card().querySelector(".tg-dialog-title").textContent, /^Tes cours/);
});

test("a tour started over another one takes its place", async () => {
  const { Tour, card, document, help, press } = await touring();
  await Tour.start({ fromWelcome: true });
  await later();
  assert.equal(document.querySelectorAll(".tg-dialog").length, 1);
  assert.equal(card().querySelector(".tg-dialog-title").textContent, "Tes cours (étape 1 sur 6)");
  press("Escape");
  await later();
  assert.equal(document.activeElement, help);
  assert.ok(!document.querySelector(".app-shell").inert);
});

test("« Retour » does not keep the focus once it is switched off", async () => {
  const { button, document } = await touring();
  button("next").click();
  await later();
  button("prev").focus();
  button("prev").click();
  await later();
  assert.ok(button("prev").disabled);
  assert.equal(document.activeElement, button("next"));
});

test("the last button opens the settings only when no model is plugged, once the page has its focus back", async () => {
  for (const connected of [false, true]) {
    const { button, card, document, help, settings } = await touring({ connected });
    for (let step = 1; step < 7; step += 1) {
      button("next").click();
      await later();
    }
    assert.equal(button("next").textContent, connected ? "C’est parti" : "Brancher mon IA");
    button("next").click();
    await later();
    assert.equal(card(), null);
    assert.equal(document.activeElement, help);
    assert.deepEqual(settings, connected ? [] : [{ tab: "ai", focus: help }]);
  }
});

test("the card comes back inside the window when its library places it out", async () => {
  const { card, press, window } = await touring();
  Object.assign(window, { innerWidth: 360, innerHeight: 420 });
  Object.assign(card(), { offsetWidth: 336, offsetHeight: 250, clientWidth: 900, clientHeight: 1200 });
  press("ArrowRight"); // the library centres the card by its inner size: out of the window on both sides
  await later();
  assert.equal(card().style.top, "8px");
  assert.equal(card().style.left, "8px");
  assert.equal(card().querySelector(".tg-arrow").style.display, "none");
});

test("Escape, « Plus tard » and the cross all count as seen, and the welcome screen stays one click away", async () => {
  const ways = {
    Escape: ({ dialog }) => dialog.close(), // what the browser does
    "Plus tard": ({ dialog }) => dialog.querySelectorAll("[data-welcome=\"close\"]")[1].click(),
    cross: ({ dialog }) => dialog.querySelector("[aria-label=\"Fermer\"]").click()
  };
  for (const [name, leave] of Object.entries(ways)) {
    const { Tour, document, storage } = setup();
    Tour.maybeStart();
    await later(450);
    const dialog = document.getElementById("welcome-dialog");
    assert.ok(dialog.open);
    assert.equal(document.activeElement, dialog.querySelector(".welcome-body"), "the focus goes in");
    leave({ dialog });
    await later();
    assert.ok(storage.has(DONE_KEY), name);
    Tour.maybeStart();
    await later(450);
    assert.ok(!dialog.open, `${name}: not shown again by itself`);
    Tour.welcome();
    assert.ok(dialog.open, "« Comment ça marche »");
  }
});

test("the welcome screen answered in another tab goes away here, unless it was asked for", async () => {
  const { Tour, document, storage, window } = setup();
  const dialog = document.getElementById("welcome-dialog");
  const answeredElsewhere = () => {
    storage.set(DONE_KEY, "2026-12-31T10:00:00.000Z");
    window.dispatchEvent({ type: "storage", key: DONE_KEY });
  };
  Tour.maybeStart();
  await later(450);
  window.dispatchEvent({ type: "storage", key: "kenobi.layout.v1" });
  assert.ok(dialog.open);
  answeredElsewhere();
  assert.ok(!dialog.open);
  await later();
  Tour.welcome();
  answeredElsewhere();
  assert.ok(dialog.open);
});
