"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRealm, loadScript } = require("./support/dom.js");

function makeEditor(options = {}) {
  const realm = createRealm();
  loadScript(realm, "core.js");
  loadScript(realm, "editor.js");
  const host = realm.document.createElement("div");
  const editor = realm.sandbox.KenobiEditor.create(host, options);
  return { editor, input: editor.element };
}

// Types text into a fresh editor, the cursor (and selection) at the given offsets.
function setup(text, start = text.length, end = start, options = {}) {
  const made = makeEditor(options);
  made.editor.setValue(text);
  made.input.setSelectionRange(start, end);
  return made;
}

// Presses a key; true when the editor handled it (the browser's own action is cancelled).
function press(input, key, extra = {}) {
  const event = { type: "keydown", key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...extra };
  return !input.dispatchEvent(event);
}

test("Tab at the very start of a text whose first line is empty indents by 4, not 5", () => {
  const { input } = setup("\nprint(1)", 0);
  assert.equal(press(input, "Tab"), true);
  assert.equal(input.value, "    \nprint(1)");
  assert.equal(input.selectionStart, 4);
});

test("Tab on the second line still aligns on the next multiple of 4", () => {
  const { input } = setup("x\nprint(1)", 2);
  press(input, "Tab");
  assert.equal(input.value, "x\n    print(1)");
  const lone = setup("\n  a", 0).input;
  press(lone, "Tab");
  assert.equal(lone.value, "    \n  a");
});

test("indenting several lines keeps the selection start when the first line is empty", () => {
  const text = "\nprint(1)\nprint(2)";
  const { input } = setup(text, 0, text.length);
  press(input, "Tab");
  assert.equal(input.value, "\n    print(1)\n    print(2)");
  assert.equal(input.selectionStart, 0);
  assert.equal(input.selectionEnd, text.length + 8);
  press(input, "Tab", { shiftKey: true });
  assert.equal(input.value, text);
  assert.equal(input.selectionStart, 0);
});

test("Enter and Backspace at position 0 of a text starting with a newline behave as on any first line", () => {
  const enter = setup("\n    x", 0).input;
  press(enter, "Enter");
  assert.equal(enter.value, "\n\n    x");
  const back = setup("\n    ", 5).input;
  press(back, "Backspace");
  assert.equal(back.value, "\n");
  const first = setup("    y", 0).input;
  press(first, "Backspace");
  assert.equal(first.value, "    y");
});

test("Enter after a colon inside a comment adds no indentation", () => {
  for (const line of ["# Affiche le résultat :", "print(1)  # Résultat :", "x = 1 # a : b :", "    # Étape :"]) {
    const { input } = setup(line);
    press(input, "Enter");
    assert.equal(input.value, `${line}\n${line.match(/^ */)[0]}`, line);
  }
});

test("Enter after a real block opener still indents, comment or not", () => {
  const cases = [["if x:", "    "], ["if x:  # ok", "    "], ["    for i in range(3):", "        "], ['if s == "#":', "    "],
    ["else:   ", "    "], ["def f():  # Résultat :", "    "]];
  for (const [line, expected] of cases) {
    const { input } = setup(line);
    press(input, "Enter");
    assert.equal(input.value, `${line}\n${expected}`, line);
  }
  const plain = setup("print(1)").input;
  press(plain, "Enter");
  assert.equal(plain.value, "print(1)\n");
});

test("a read-only editor ignores Enter, Tab, Backspace and Ctrl+/", () => {
  const changes = [];
  const { editor, input } = setup("print(1)", "print(1)".length, "print(1)".length, { onChange: (value) => changes.push(value) });
  editor.setReadOnly(true);
  assert.equal(press(input, "Enter"), false);
  assert.equal(press(input, "Tab"), false); // the focus can still leave the field
  assert.equal(press(input, "Tab", { shiftKey: true }), false);
  assert.equal(press(input, "Backspace"), false);
  assert.equal(press(input, "/", { ctrlKey: true }), false);
  assert.equal(input.value, "print(1)");
  const indented = setup("    x", 5);
  indented.editor.setReadOnly(true);
  press(indented.input, "Backspace");
  assert.equal(indented.input.value, "    x");
  assert.deepEqual(changes, []);
  editor.setReadOnly(false);
  press(input, "/", { ctrlKey: true });
  assert.equal(input.value, "# print(1)"); // witness: the same key works when editable
  assert.equal(changes.length, 1);
});

test("a read-only editor still answers Ctrl+Enter and Ctrl+S, and the program can replace the file", () => {
  const calls = [];
  const { editor, input } = setup("print(1)", 0, 0, { onRun: () => calls.push("run"), onSave: () => calls.push("save") });
  editor.setReadOnly(true);
  assert.equal(press(input, "Enter", { ctrlKey: true }), true);
  assert.equal(press(input, "s", { ctrlKey: true }), true);
  assert.equal(press(input, "Enter", { metaKey: true }), true);
  assert.deepEqual(calls, ["run", "save", "run"]);
  editor.replaceAll("print(2)\n");
  assert.equal(input.value, "print(2)\n");
});

test("Ctrl+Enter held down runs once: the repeats are not a second Run", () => {
  const calls = [];
  const { editor, input } = setup("print(1)", 0, 0, { onRun: () => calls.push("run") });
  press(input, "Enter", { ctrlKey: true });
  press(input, "Enter", { ctrlKey: true, repeat: true });
  press(input, "Enter", { ctrlKey: true, repeat: true });
  assert.deepEqual(calls, ["run"]);
  editor.setReadOnly(true);
  press(input, "Enter", { ctrlKey: true, repeat: true });
  assert.deepEqual(calls, ["run"]);
});
