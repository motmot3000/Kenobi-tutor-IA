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
  return { editor, input: editor.element, host, realm };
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

// ── Colouring ──────────────────────────────────────────────────────────────

const coloured = ({ host }) => host.querySelector(".editor-highlight code");
const gutter = ({ host }) => host.querySelector(".editor-gutter-lines");
const numbers = (made) => gutter(made).children.map((line) => Number(line.textContent));
const overlay = ({ host }, name) => host.querySelector(".editor-surface").children.find((node) => node.className === name);
// What the whole text gives when it is coloured in one go: the reference, whatever was typed before.
const whole = ({ realm }, text, language = "python") => `${realm.sandbox.KenobiCore.highlightCode(text, language)}\n`;

function typeOver(made, text, caret = text.length) {
  made.input.value = text;
  made.input.setSelectionRange(caret, caret);
  made.input.dispatchEvent({ type: "input" });
}

test("line by line, the colours are those of the whole text, whatever is typed, strings on several lines included", () => {
  const pieces = ['"""', "'''", '"', "'", "#", "\n", "\n", "\\", " ", "def f():", "x = 1", 'f"', "return 4.5", "<b>&", "\t", "é", "for i in range(3):", "or", "str", "bar", "0b"];
  let seed = 11;
  const random = (count) => {
    seed = (seed * 48271) % 2147483647;
    return seed % count;
  };
  const made = makeEditor();
  let text = "";
  for (let step = 0; step < 3000; step += 1) {
    const from = random(text.length + 1);
    const to = random(3) ? from : Math.min(text.length, from + random(12));
    text = text.slice(0, from) + (random(4) ? pieces[random(pieces.length)] : "") + text.slice(to);
    if (step % 150 === 149) text = "";
    typeOver(made, text, Math.min(from, text.length));
    assert.equal(coloured(made).innerHTML, whole(made, text), JSON.stringify(text));
    assert.deepEqual(numbers(made), Array.from(text.split("\n"), (_, index) => index + 1));
  }
});

test("a key repaints its line only, and Enter adds one, in a file of 2,000 lines", () => {
  const made = makeEditor();
  const lines = Array.from({ length: 2000 }, (_, index) => `valeur_${index} = ${index}  # ligne`);
  made.editor.setValue(lines.join("\n"));
  let created = 0;
  const { createElement } = made.realm.document;
  made.realm.document.createElement = (tag) => {
    created += 1;
    return createElement(tag);
  };
  lines[1000] += "!";
  typeOver(made, lines.join("\n"));
  assert.equal(created, 1);
  lines.splice(1000, 0, "print(1)");
  typeOver(made, lines.join("\n"));
  assert.equal(created, 3, "the new line and its number");
  assert.equal(coloured(made).innerHTML, whole(made, lines.join("\n")));
  assert.equal(numbers(made).length, 2001);
  const { value } = made.input;
  Object.defineProperty(made.input, "value", { configurable: true, get() { throw new Error("read again"); } });
  made.editor.refresh();
  made.editor.setLanguage("python");
  Object.defineProperty(made.input, "value", { configurable: true, writable: true, value });
  assert.equal(created, 3, "another size, the same text: nothing is read nor painted");
  made.editor.setLanguage("text");
  assert.equal(coloured(made).innerHTML, whole(made, lines.join("\n"), "text"));
});

test("scrolling moves the colours, the numbers and the error without measuring the page again", () => {
  const made = makeEditor();
  made.editor.setValue("a\nprint(inconnu)\nb\n");
  made.editor.setDiagnostic({ line: 2, text: "NameError" });
  let measured = 0;
  const { getComputedStyle } = made.realm.sandbox;
  made.realm.sandbox.getComputedStyle = (node) => {
    measured += 1;
    return getComputedStyle(node);
  };
  made.input.scrollTop = 30;
  made.input.scrollLeft = 12;
  made.input.dispatchEvent({ type: "scroll" });
  assert.equal(coloured(made).style.transform, "translate(-12px, -30px)");
  assert.equal(gutter(made).style.transform, "translateY(-30px)");
  assert.equal(overlay(made, "editor-error-band").hidden, false);
  assert.match(overlay(made, "editor-error-band").style.transform, /^translateY\(-?[\d.]+px\)$/);
  assert.equal(measured, 0);
});

test("the error leaves its line at the next key, with the words that explained it", () => {
  const made = makeEditor();
  made.editor.setValue("a\nprint(inconnu)\n");
  made.editor.setDiagnostic({ line: 2, text: "NameError" });
  const line = gutter(made).children[1];
  assert.equal(line.classList.contains("is-error"), true);
  assert.equal(line.title, "NameError");
  typeOver(made, "a\nprint(1)\n");
  assert.equal(line.classList.contains("is-error"), false);
  assert.equal(line.title, "");
  made.editor.setDiagnostic({ line: 9, text: "Hors du fichier" });
  assert.equal(overlay(made, "editor-error-note").hidden, true);
});
