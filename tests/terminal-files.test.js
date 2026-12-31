"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, LESSON_2, NO_TERMINAL } = require("./support/editor-bench.js");

const DRAFT = "print('brouillon hors ligne')\n";
const A = "boucles-1/exercice.py";
const B = "boucles-2/exercice.py";

test("the bench loads the lesson file once plugged in", async () => {
  const bench = await boot();
  assert.equal(bench.value(), "print('a')\n");
  assert.equal(bench.input().readOnly, false);
  assert.equal(bench.$("file-dirty").hidden, true);
});

// ── A draft typed offline belongs to its file ──────────────────────────────

test("a draft typed offline is kept when the lesson becomes none, and saved in its own file when the bridge is back", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  assert.equal(bench.$("file-dirty").hidden, false);
  bench.terminal.setLesson(null);
  assert.equal(bench.value(), "");
  assert.equal(bench.input().readOnly, true);
  assert.match(bench.toasts.join("\n"), /exercice\.py n’est pas enregistré : ton brouillon est gardé/);
  bench.clearSent();
  await bench.reconnect();
  const saves = bench.of("save");
  assert.deepEqual(saves.map((message) => [message.lesson, message.file, message.code]), [["boucles-1", "exercice.py", DRAFT]]);
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(bench.value(), "");
});

test("a draft typed offline never reaches the file of the next lesson", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.terminal.setLesson(LESSON_2);
  assert.equal(bench.value(), "", "the editor no longer shows the text of the old file");
  assert.equal(bench.input().readOnly, true, "and nothing can be typed before the new file is loaded");
  bench.clearSent();
  await bench.reconnect();
  assert.deepEqual(bench.of("save").map((message) => `${message.lesson}/${message.file}`), [A]);
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(bench.bridge.code(B), "print('boucles 2')\n");
  assert.equal(bench.value(), "print('boucles 2')\n");
  assert.equal(bench.input().readOnly, false);
  assert.equal(bench.$("file-dirty").hidden, true);
});

test("a draft typed offline stays with its file when the learner goes to another file of the lesson", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  const opening = bench.terminal.openFile("solution.py");
  await bench.settle();
  assert.equal(bench.value(), "");
  bench.clearSent();
  await bench.reconnect();
  await opening;
  assert.deepEqual(bench.of("save").map((message) => `${message.lesson}/${message.file}`), [A]);
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(bench.bridge.code("boucles-1/solution.py"), "print('solution')\n");
  assert.equal(bench.value(), "print('solution')\n");
});

test("coming back to a file left with a draft brings the draft back, saved once the bridge is there", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.terminal.setLesson(LESSON_2);
  bench.terminal.setLesson({ ...LESSON_2, id: "boucles-1" });
  assert.equal(bench.value(), DRAFT);
  assert.equal(bench.input().readOnly, false);
  assert.equal(bench.$("file-dirty").hidden, false);
  bench.clearSent();
  await bench.reconnect();
  assert.deepEqual(bench.of("save").map((message) => [message.lesson, message.code]), [["boucles-1", DRAFT]]);
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(bench.$("file-dirty").hidden, true);
});

test("a draft left while plugged in is sent to its own file before the next one opens", async () => {
  const bench = await boot();
  await bench.type(DRAFT);
  bench.terminal.setLesson(LESSON_2);
  await bench.settle();
  assert.deepEqual(bench.of("save").map((message) => `${message.lesson}/${message.file}`), [A]);
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(bench.value(), "print('boucles 2')\n");
  assert.doesNotMatch(bench.toasts.join("\n"), /non enregistré/);
});

test("a file changed on disk while a draft waited asks the learner instead of being overwritten", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.bridge.external(A, "print('modifié ailleurs')\n");
  bench.clearSent();
  await bench.reconnect();
  assert.equal(bench.bridge.code(A), "print('modifié ailleurs')\n");
  assert.equal(bench.value(), DRAFT, "the draft stays on screen");
  assert.equal(bench.$("file-conflict").hidden, false);
  assert.equal(bench.$("file-dirty").hidden, false);
  // Typing more does not knock at the bridge again.
  bench.clearSent();
  await bench.type(`${DRAFT}print(2)\n`);
  await bench.advance(1000);
  assert.deepEqual(bench.of("save"), []);
  // Keep mine: saved over the version that was found, nothing else is lost.
  await bench.conflict("keep");
  assert.equal(bench.bridge.code(A), `${DRAFT}print(2)\n`);
  assert.equal(bench.$("file-conflict").hidden, true);
  assert.equal(bench.$("file-dirty").hidden, true);
});

test("the conflict notice can bring the version on disk, and Ctrl+Z gives the typed text back", async () => {
  const bench = await boot();
  await bench.type(DRAFT);
  bench.bridge.external(A, "print('modifié ailleurs')\n");
  await bench.advance(700);
  assert.equal(bench.$("file-conflict").hidden, false);
  assert.match(bench.toasts.at(-1), /exercice\.py n’est pas enregistré/);
  await bench.conflict("reload");
  assert.equal(bench.value(), "print('modifié ailleurs')\n");
  assert.equal(bench.$("file-conflict").hidden, true);
  assert.equal(bench.$("file-dirty").hidden, true);
  assert.equal(bench.bridge.code(A), "print('modifié ailleurs')\n");
});

// ── Code of Kenobi waiting for the terminal ────────────────────────────────

test("code asked for while the bridge is out goes to the lesson it was asked for, or nowhere", async () => {
  const bench = await boot();
  await bench.drop();
  bench.terminal.loadCode("print('reponse de Kenobi')");
  bench.terminal.setLesson(LESSON_2);
  assert.match(bench.toasts.at(-1), /changé de leçon/);
  bench.clearSent();
  await bench.reconnect();
  await bench.advance(1000);
  assert.deepEqual(bench.of("save").map((message) => `${message.lesson}/${message.file}`), []);
  assert.equal(bench.value(), "print('boucles 2')\n");
  assert.equal(bench.bridge.code(B), "print('boucles 2')\n");
});

test("code asked for while the bridge is out is placed in the same lesson once it is back", async () => {
  const bench = await boot();
  await bench.drop();
  bench.terminal.loadCode("print('reponse de Kenobi')");
  assert.equal(bench.value(), "print('a')\n");
  await bench.reconnect();
  assert.equal(bench.value(), "print('reponse de Kenobi')\n");
  await bench.advance(700);
  assert.equal(bench.bridge.code(A), "print('reponse de Kenobi')\n");
});

test("code waiting for the editor does not follow a change of file either", async () => {
  const bench = await boot();
  await bench.drop();
  bench.terminal.loadCode("print('reponse')");
  bench.terminal.openFile("solution.py");
  await bench.reconnect();
  await bench.advance(1000);
  assert.equal(bench.value(), "print('solution')\n");
  assert.equal(bench.bridge.code("boucles-1/solution.py"), "print('solution')\n");
});

test("code that waited never takes the place of a text in conflict: « Garder ma version » saves what was typed", async () => {
  const bench = await boot();
  await bench.type(DRAFT);
  bench.bridge.external(A, "print('modifié ailleurs')\n");
  await bench.advance(700);
  assert.equal(bench.$("file-conflict").hidden, false);
  await bench.drop();
  bench.terminal.loadCode("print('reponse de Kenobi')");
  await bench.reconnect();
  await bench.advance(1000);
  assert.equal(bench.value(), DRAFT, "the typed text is still on screen");
  assert.match(bench.toasts.join("\n"), /choisis d’abord/);
  await bench.conflict("keep");
  assert.equal(bench.bridge.code(A), DRAFT);
});

test("a conflict found when the bridge comes back keeps the typed text and says the code was not placed", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.terminal.loadCode("print('reponse de Kenobi')");
  bench.bridge.external(A, "print('modifié ailleurs')\n");
  await bench.reconnect();
  await bench.advance(1000);
  assert.equal(bench.value(), DRAFT);
  assert.equal(bench.$("file-conflict").hidden, false);
  assert.match(bench.toasts.at(-1), /Le code de Kenobi n’a pas été placé/);
  assert.equal(bench.bridge.code(A), "print('modifié ailleurs')\n");
});

test("code that waited never takes the place of a text whose save failed", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.terminal.loadCode("print('reponse de Kenobi')");
  bench.bridge.refuseSaves = "Le pont du terminal n’a pas pu traiter la demande.";
  await bench.reconnect();
  assert.equal(bench.value(), DRAFT);
  assert.match(bench.toasts.at(-1), /Le code de Kenobi n’a pas été placé/);
  bench.bridge.refuseSaves = "";
  await bench.ctrlS();
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(bench.value(), DRAFT);
});

test("code that waited goes in once the typed text is saved, says so and leaves the focus where it was", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.terminal.loadCode("print('reponse de Kenobi')");
  const message = bench.$("message-input");
  bench.realm.document.activeElement = message;
  await bench.reconnect();
  assert.equal(bench.value(), "print('reponse de Kenobi')\n");
  assert.deepEqual(bench.of("save").map((save) => save.code), [DRAFT], "the typed text was saved first");
  assert.match(bench.toasts.at(-1), /Ctrl\+Z/);
  assert.equal(bench.realm.focused, message);
});

test("code asked for over a text in conflict waits for the choice", async () => {
  const bench = await boot();
  bench.bridge.external(A, "print('autre')\n");
  await bench.type("print('moi')\n");
  await bench.advance(700);
  bench.terminal.loadCode("print('reponse')");
  assert.equal(bench.value(), "print('moi')\n");
  assert.match(bench.toasts.at(-1), /choisis d’abord «\sGarder ma version\s» ou «\sRecharger le fichier\s»/);
});

// ── Saving before the socket closes ────────────────────────────────────────

test("leaving for a lesson without terminal saves first and closes the socket after, without a false failure", async () => {
  const bench = await boot();
  await bench.type(DRAFT);
  const socket = bench.last();
  bench.terminal.setLesson(NO_TERMINAL);
  assert.equal(socket.closed, false, "the save is still on its way");
  await bench.settle();
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(socket.closed, true);
  assert.doesNotMatch(bench.toasts.join("\n"), /non enregistré/);
});

// ── A file changed on disk, and the date that tells it ─────────────────────

test("every save carries the date of the version the page holds, and the next one the new date", async () => {
  const bench = await boot();
  await bench.type("print(1)\n");
  await bench.advance(700);
  await bench.type("print(2)\n");
  await bench.advance(700);
  assert.deepEqual(bench.of("save").map((message) => message.mtime), [1000, 1010]);
  assert.equal(bench.bridge.code(A), "print(2)\n");
  assert.doesNotMatch(bench.toasts.join("\n"), /non enregistré|changé sur le disque/);
});

test("a save refused because the file changed on disk keeps the text and says so, once", async () => {
  const bench = await boot();
  bench.bridge.external(A, "print('autre')\n");
  await bench.type("print('moi')\n");
  await bench.advance(700);
  assert.equal(bench.bridge.code(A), "print('autre')\n");
  assert.equal(bench.value(), "print('moi')\n");
  assert.equal(bench.$("file-conflict").hidden, false);
  await bench.type("print('moi encore')\n");
  await bench.advance(700);
  assert.equal(bench.of("save").length, 1);
  assert.equal(bench.toasts.filter((message) => /n’est pas enregistré/.test(message)).length, 1);
  await bench.ctrlS();
  assert.match(bench.toasts.at(-1), /Garder ma version/);
});

test("an answer lost with the connection is not taken for a conflict: the same text is on disk", async () => {
  const bench = await boot();
  bench.bridge.saveReplies = false;
  await bench.type(DRAFT);
  await bench.advance(700);
  assert.equal(bench.bridge.code(A), DRAFT, "the bridge wrote the file");
  await bench.drop();
  bench.bridge.saveReplies = true;
  await bench.reconnect();
  assert.equal(bench.$("file-conflict").hidden, true);
  assert.equal(bench.$("file-dirty").hidden, true);
  assert.equal(bench.bridge.code(A), DRAFT);
});

test("Run saves the file first and runs what is in it, never the text of the page over the disk", async () => {
  const bench = await boot();
  await bench.type("print('v2')\n");
  bench.clearSent();
  await bench.ctrlEnter();
  assert.deepEqual(bench.sent.map((message) => message.t), ["save", "run"]);
  assert.equal(bench.of("run")[0].code, undefined);
  assert.equal(bench.bridge.code(A), "print('v2')\n");
  // The date moved with the save: the next save is not mistaken for a conflict.
  await bench.type("print('v3')\n");
  await bench.advance(700);
  assert.equal(bench.bridge.code(A), "print('v3')\n");
  assert.equal(bench.$("file-conflict").hidden, true);
});

test("Run does not overwrite a file changed on disk: it asks first", async () => {
  const bench = await boot();
  bench.bridge.external(A, "print('autre')\n");
  await bench.type("print('moi')\n");
  bench.clearSent();
  await bench.ctrlEnter();
  assert.deepEqual(bench.of("run"), []);
  assert.equal(bench.bridge.code(A), "print('autre')\n");
  assert.equal(bench.$("file-conflict").hidden, false);
  bench.clearSent();
  await bench.ctrlEnter();
  assert.deepEqual(bench.of("run"), []);
  assert.match(bench.toasts.at(-1), /avant de lancer/);
});

test("Run on an unchanged file runs the file on disk and leaves it alone", async () => {
  const bench = await boot();
  bench.bridge.external(A, "print('autre')\n");
  bench.clearSent();
  await bench.ctrlEnter();
  assert.deepEqual(bench.sent.map((message) => message.t), ["run"]);
  assert.equal(bench.bridge.code(A), "print('autre')\n");
});

test("Run on a new empty file creates it, and the date is known for the next save", async () => {
  const bench = await boot({ files: {} });
  assert.equal(bench.value(), "");
  bench.clearSent();
  await bench.ctrlEnter();
  assert.deepEqual(bench.sent.map((message) => [message.t, message.mtime]), [["save", 0], ["run", undefined]]);
  assert.equal(bench.bridge.code(A), "");
  await bench.type("print(1)\n");
  await bench.advance(700);
  assert.equal(bench.bridge.code(A), "print(1)\n");
  assert.equal(bench.$("file-conflict").hidden, true);
});

// ── Creating a file ────────────────────────────────────────────────────────

test("« Créer » with an empty name says what is missing and puts the focus back on the field", async () => {
  const bench = await boot();
  const field = bench.$("file-new-name");
  field.value = "   ";
  bench.$("file-new-form").dispatchEvent({ type: "submit" });
  await bench.settle();
  assert.equal(bench.$("file-error").hidden, false);
  assert.equal(bench.$("file-error").textContent, "Donne un nom au fichier.");
  assert.equal(bench.realm.focused, field);
  assert.deepEqual(bench.of("save"), []);
  field.value = "autre";
  bench.$("file-new-form").dispatchEvent({ type: "submit" });
  await bench.settle();
  assert.equal(bench.$("file-error").hidden, true);
  assert.equal(bench.bridge.code("boucles-1/autre.py"), "");
  assert.equal(bench.of("save").at(-1).mtime, 0);
});

test("typing back to the text that was loaded takes the conflict notice away", async () => {
  const bench = await boot();
  await bench.type("print('moi')\n");
  bench.bridge.external(A, "print('autre')\n");
  await bench.advance(700);
  assert.equal(bench.$("file-conflict").hidden, false);
  await bench.type("print('a')\n");
  assert.equal(bench.$("file-conflict").hidden, true);
  assert.equal(bench.$("file-dirty").hidden, true);
});

test("Ctrl+S on a file that is not loaded yet says so instead of staying silent", async () => {
  const bench = await boot();
  await bench.drop();
  bench.terminal.setLesson(LESSON_2);
  await bench.ctrlS();
  assert.match(bench.toasts.at(-1), /pas encore chargé/);
});
