"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, LESSON, LESSON_2, NO_TERMINAL } = require("./support/editor-bench.js");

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

// ── A text not saved yet outlives the page ─────────────────────────────────

const DRAFTS = "kenobi.terminal.drafts.v1";
const kept = (bench) => Object.values(JSON.parse(bench.realm.storage.get(DRAFTS) || "{}")).map((entry) => `${entry.course}/${entry.lesson}/${entry.file}`);

test("a draft typed while the bridge is out survives a reload and goes to its file when the bridge is back", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  await bench.advance(700);
  assert.match(bench.toasts.at(-1), /gardé dans ce navigateur/);
  const again = await bench.reload({ plugged: false });
  assert.equal(again.value(), DRAFT, "shown before the bridge answers");
  assert.equal(again.input().readOnly, false);
  assert.equal(again.$("file-dirty").hidden, false);
  await again.ready();
  assert.deepEqual(again.of("save").map((message) => [message.lesson, message.course, message.file, message.code, message.mtime]),
    [["boucles-1", "python", "exercice.py", DRAFT, 1000]]);
  assert.equal(again.bridge.code(A), DRAFT);
  assert.equal(again.$("file-dirty").hidden, true);
  assert.deepEqual(kept(again), [], "nothing is kept once it is saved");
});

test("text typed just before a reload is not lost either, bridge or not", async () => {
  const bench = await boot();
  await bench.type(DRAFT);
  const again = await bench.reload();
  assert.equal(again.bridge.code(A), DRAFT);
  assert.equal(again.value(), DRAFT);
  assert.equal(again.$("file-conflict").hidden, true);
  assert.deepEqual(kept(again), []);
});

test("a draft comes back with its conflict, and both choices still work after a reload", async () => {
  for (const action of ["keep", "reload"]) {
    const bench = await boot();
    await bench.type(DRAFT);
    bench.bridge.external(A, "print('modifié ailleurs')\n");
    await bench.advance(700);
    const again = await bench.reload();
    assert.equal(again.value(), DRAFT);
    assert.equal(again.$("file-conflict").hidden, false);
    assert.equal(again.bridge.code(A), "print('modifié ailleurs')\n");
    await again.conflict(action);
    const expected = action === "keep" ? DRAFT : "print('modifié ailleurs')\n";
    assert.equal(again.value(), expected);
    assert.equal(again.bridge.code(A), expected);
    assert.equal(again.$("file-conflict").hidden, true);
    assert.deepEqual(kept(again), []);
  }
});

test("a file changed on disk while the page was closed is not overwritten by the draft", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.bridge.external(A, "print('modifié ailleurs')\n");
  const again = await bench.reload();
  assert.equal(again.bridge.code(A), "print('modifié ailleurs')\n");
  assert.equal(again.value(), DRAFT);
  assert.equal(again.$("file-conflict").hidden, false);
});

test("drafts of files left behind go to their own files after a reload, whatever lesson is open", async () => {
  const files = { [A]: "print('a')\n", [B]: "print('boucles 2')\n", "boucles-1/solution.py": "print('solution')\n" };
  const bench = await boot({ files });
  await bench.drop();
  await bench.type(DRAFT);
  bench.terminal.setLesson(LESSON_2);
  const shell = { id: "navigation", course: "linux", title: "Navigation", session: "linux-1", language: "shell", file: "exercice.sh" };
  const again = await bench.reload({ lesson: shell });
  assert.equal(again.bridge.code(A), DRAFT);
  assert.equal(again.bridge.code(B), "print('boucles 2')\n");
  assert.deepEqual(kept(again), []);
});

test("two courses whose lessons bear the same name keep their drafts apart", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  const other = { ...LESSON, course: "javascript", language: "javascript", file: "exercice.py" };
  const again = await bench.reload({ lesson: other, plugged: false });
  assert.notEqual(again.value(), DRAFT);
  assert.deepEqual(kept(again), ["python/boucles-1/exercice.py"]);
});

test("a draft waits for a drawer opened later", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  const again = await bench.reload({ settings: { open: false }, plugged: false });
  assert.equal(again.sockets.length, 0);
  again.$("terminal-toggle").dispatchEvent({ type: "click" });
  await again.settle();
  await again.ready();
  assert.equal(again.value(), DRAFT);
  assert.equal(again.bridge.code(A), DRAFT);
});

test("a draft that comes back is coloured in the language of its file", async () => {
  const lesson = { ...LESSON, course: "javascript", language: "javascript", file: "exercice.js" };
  const bench = await boot({ lesson, files: { "boucles-1/exercice.js": "let a = 1;\n" } });
  await bench.drop();
  await bench.type("return in\n");
  const again = await bench.reload({ settings: { open: false }, plugged: false });
  again.$("terminal-toggle").dispatchEvent({ type: "click" });
  await again.settle();
  assert.equal(again.value(), "return in\n");
  assert.equal(again.$("code-editor").querySelector(".editor-highlight code").innerHTML, "return in\n\n");
});

test("a draft in conflict in another lesson is told with the name of that lesson, once", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type(DRAFT);
  bench.bridge.external(A, "print('modifié ailleurs')\n");
  const again = await bench.reload({ lesson: LESSON_2 });
  assert.match(again.toasts.join("\n"), /exercice\.py \(«\sBoucles\s»\) a changé sur le disque/);
  const third = await again.reload({ lesson: LESSON_2 });
  assert.doesNotMatch(third.toasts.join("\n"), /changé sur le disque/);
  third.terminal.setLesson(LESSON);
  assert.equal(third.value(), DRAFT);
  assert.equal(third.$("file-conflict").hidden, false);
});

test("saving a file does not throw away the draft another tab left for it", async () => {
  const bench = await boot();
  const left = await boot({ browser: bench.realm.storage, bridge: bench.bridge });
  await left.drop();
  await left.type(DRAFT);
  await left.advance(700);
  await bench.type("print('ici')\n");
  await bench.advance(700);
  assert.equal(bench.bridge.code(A), "print('ici')\n");
  assert.deepEqual(kept(bench), ["python/boucles-1/exercice.py"]);
  bench.terminal.setLesson(LESSON_2);
  bench.terminal.setLesson(LESSON);
  await bench.settle();
  assert.equal(bench.value(), DRAFT, "opened again, the file shows it");
  assert.equal(bench.$("file-conflict").hidden, false, "and leaves the choice");
  assert.equal(bench.bridge.code(A), "print('ici')\n");
});

test("a browser that cannot keep the text says so and asks before the page closes, until it is saved", async () => {
  const bench = await boot();
  const store = bench.realm.sandbox.localStorage;
  const write = store.setItem;
  store.setItem = (key, value) => {
    if (key === DRAFTS) throw new Error("QuotaExceededError");
    write(key, value);
  };
  const leaving = () => !bench.realm.sandbox.dispatchEvent({ type: "beforeunload" });
  assert.equal(leaving(), false);
  await bench.drop();
  await bench.type(DRAFT);
  await bench.advance(700);
  assert.equal(leaving(), true, "the browser asks first");
  assert.match(bench.toasts.at(-1), /laisse cette page ouverte/);
  bench.terminal.setLesson(LESSON_2);
  bench.terminal.setLesson(LESSON);
  assert.equal(bench.value(), DRAFT, "it lives as long as the page");
  await bench.reconnect();
  assert.equal(bench.bridge.code(A), DRAFT);
  assert.equal(leaving(), false);
});

test("the text kept is bounded: beyond, the page asks before it closes", async () => {
  const bench = await boot();
  await bench.drop();
  await bench.type("x".repeat(2100000));
  await bench.advance(700);
  assert.equal(bench.realm.storage.has(DRAFTS), false);
  assert.equal(bench.realm.sandbox.dispatchEvent({ type: "beforeunload" }), false);
});

test("damaged drafts are ignored: the file on disk opens as usual", async () => {
  for (const damaged of ['"texte"', "[1,2]", "{", '{"python/boucles-1/exercice.py":{"file":"exercice.py"}}', '{"python/boucles-1/exercice.py":null}', "7"]) {
    const bench = await boot({ browser: new Map([[DRAFTS, damaged]]) });
    assert.equal(bench.value(), "print('a')\n", damaged);
    assert.deepEqual(bench.of("save"), [], damaged);
    await bench.drop();
    await bench.type(DRAFT);
    const again = await bench.reload();
    assert.equal(again.bridge.code(A), DRAFT, damaged);
  }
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

test("a name no file can have is refused before it is sent, and the field gets the focus back", async () => {
  const bench = await boot();
  const field = bench.$("file-new-name");
  bench.clearSent();
  for (const name of ["été.py", "mon fichier.py", "../ailleurs.py", ".cache", "a/b.py", `${"x".repeat(62)}`]) {
    field.value = name;
    bench.realm.focused = null;
    bench.$("file-new-form").dispatchEvent({ type: "submit" });
    await bench.settle();
    assert.match(bench.$("file-error").textContent, /lettres sans accent/, name);
    assert.equal(bench.$("file-error").hidden, false);
    assert.equal(bench.realm.focused, field);
  }
  assert.deepEqual(bench.sent, []);
  field.value = "Ma_solution-2";
  bench.$("file-new-form").dispatchEvent({ type: "submit" });
  await bench.settle();
  assert.equal(bench.bridge.code("boucles-1/Ma_solution-2.py"), "");
});

test("a folder with more files than the bridge lists says so, and how to open another", async () => {
  const bench = await boot();
  const list = async (count) => {
    bench.bridge.listing = Array.from({ length: count }, (_, index) => ({ name: `f${index}.py` }));
    bench.$("file-popover").dispatchEvent({ type: "beforetoggle", newState: "open" });
    await bench.settle();
    return bench.$("file-list").innerHTML;
  };
  assert.doesNotMatch(await list(99), /premiers fichiers/);
  assert.match(await list(100), /Les 100 premiers fichiers seulement\s: pour un autre, tape son nom/);
});

test("a lesson whose file changes name shows the new one, and keeps the text of the old one", async () => {
  const bench = await boot({ files: { [A]: "print('a')\n", "boucles-1/main.py": "print('main')\n" } });
  await bench.type("print('tapé')\n");
  bench.terminal.setLesson({ ...LESSON, file: "main.py" });
  await bench.settle();
  assert.equal(bench.value(), "print('main')\n");
  assert.equal(bench.$("file-name").textContent, "main.py");
  assert.equal(bench.bridge.code(A), "print('tapé')\n");
  // Another file open: it stays, only the default name changes.
  await bench.terminal.openFile("exercice.py");
  bench.terminal.setLesson({ ...LESSON, file: "app.py" });
  await bench.settle();
  assert.equal(bench.$("file-name").textContent, "exercice.py");
});
