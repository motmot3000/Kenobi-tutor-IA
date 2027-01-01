"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, LESSON } = require("./support/editor-bench.js");

const COMMAND = "python3 exercice.py";

function done(runId, extra = {}) {
  return { t: "command-done", cmd: COMMAND, exit: 0, output: "1", durationMs: 100, source: "run", runId, file: "exercice.py", lesson: "boucles-1", code: "print(1)\n", ...extra };
}

// ── Run ────────────────────────────────────────────────────────────────────

test("Ctrl+Enter does nothing, and says why, once the shell has exited", async () => {
  const bench = await boot();
  await bench.emit({ t: "exit", code: 0 });
  assert.equal(bench.$("run-button").disabled, true);
  bench.clearSent();
  await bench.ctrlEnter();
  assert.deepEqual(bench.of("run"), []);
  assert.match(bench.toasts.at(-1), /Le terminal s’est fermé/);
  bench.$("run-button").dispatchEvent({ type: "click" });
  await bench.settle();
  assert.deepEqual(bench.of("run"), []);
});

test("two Run gestures before the shell says the command started launch the program once", async () => {
  const bench = await boot();
  bench.clearSent();
  const button = bench.$("run-button");
  button.dispatchEvent({ type: "click" });
  button.dispatchEvent({ type: "click" });
  await bench.ctrlEnter();
  await bench.settle();
  assert.equal(bench.of("run").length, 1);
  assert.equal(bench.of("interrupt").length, 0);
});

test("a key held down launches once and never turns into an interruption", async () => {
  const bench = await boot();
  bench.clearSent();
  await bench.ctrlEnter();
  await bench.emit({ t: "command-start", cmd: COMMAND });
  assert.match(bench.$("run-button").innerHTML, /Arrêter/);
  await bench.ctrlEnter({ repeat: true });
  await bench.ctrlEnter({ repeat: true });
  assert.equal(bench.of("run").length, 1);
  assert.equal(bench.of("interrupt").length, 0);
  // A deliberate second gesture is the interruption it always was.
  await bench.ctrlEnter();
  assert.equal(bench.of("interrupt").length, 1);
});

test("the next Run is possible once the program is done, or when the shell never said it started", async () => {
  const bench = await boot();
  await bench.ctrlEnter();
  await bench.emit({ t: "command-start", cmd: COMMAND });
  await bench.emit(done("run1"));
  await bench.ctrlEnter();
  assert.equal(bench.of("run").length, 2);
  // No marker at all (a shell without integration): the window closes by itself.
  await bench.ctrlEnter();
  assert.equal(bench.of("run").length, 2);
  await bench.advance(1600);
  await bench.ctrlEnter();
  assert.equal(bench.of("run").length, 3);
});

test("a refused Run lets the next one through", async () => {
  const bench = await boot();
  bench.bridge.handle = ((handle) => (message) => (message.t === "run"
    ? { t: "run-refused", reason: "busy", message: "Un programme tourne encore dans le terminal : arrête-le (Ctrl+C), puis relance." }
    : handle.call(bench.bridge, message)))(bench.bridge.handle);
  await bench.ctrlEnter();
  assert.match(bench.toasts.at(-1), /Un programme tourne encore/);
  await bench.ctrlEnter();
  assert.equal(bench.of("run").length, 2);
});

test("local trials never send, and only the latest matching Run can be shared", async () => {
  const lesson = { ...LESSON, session: "s1" };
  const bench = await boot({ lesson, settings: { mode: "coach", own: true, editor: false } });
  assert.equal(bench.$("editor-pane").hidden, false);
  for (const exit of [1, 0]) {
    const code = exit ? "print(inconnu)" : "print(42)";
    await bench.type(code);
    await bench.ctrlEnter();
    const request = bench.of("run").at(-1);
    await bench.emit({ t: "command-start", cmd: COMMAND });
    await bench.action("show");
    await bench.emit(done(`run${request.id}`, { code, exit, output: exit ? "NameError" : "42" }));
  }
  assert.equal(bench.shares.length, 0);
  await bench.action("show");
  assert.equal(bench.shares.length, 1);
  assert.equal(bench.shares[0].run.output, "42");
  await bench.type("print(43)");
  await bench.action("show");
  assert.match(bench.toasts.at(-1), /Run/);
  await bench.type("print(42)");
  bench.terminal.setLesson({ ...lesson, session: "s2" });
  await bench.action("show");
  assert.equal(bench.shares.length, 1);
});

test("a C++ lesson opens the editor and shares the matching compiler diagnostic only on request", async () => {
  const lesson = { ...LESSON, id: "cpp0-compiler", course: "cpp", session: "s1", language: "cpp", file: "exercice.cpp" };
  const bench = await boot({ lesson, files: {} });
  assert.equal(bench.$("editor-pane").hidden, false);
  const code = "int main() { return 0 }";
  await bench.type(code);
  await bench.ctrlEnter();
  const request = bench.of("run").at(-1);
  assert.equal(request.file, lesson.file);
  assert.equal(request.course, "cpp");
  const cmd = "g++ -std=c++20 exercice.cpp -o demo && ./demo";
  await bench.emit({ t: "command-start", cmd });
  await bench.emit(done(`run${request.id}`, { cmd, code, course: "cpp", lesson: lesson.id, file: lesson.file,
    exit: 1, output: "exercice.cpp:1:22: error: expected ';'" }));
  assert.equal(bench.shares.length, 0);
  await bench.action("show");
  assert.equal(bench.shares[0].run.code, code);
  assert.match(bench.shares[0].run.output, /expected ';'/);
});

test("no capture warning when the shell starts reporting right after Run", async () => {
  const bench = await boot({ ready: { integration: false } });
  bench.bridge.captured = false;
  await bench.ctrlEnter();
  assert.equal(bench.of("run").length, 1);
  await bench.emit({ t: "state", busy: false, integration: true });
  await bench.emit({ t: "command-start", cmd: COMMAND });
  await bench.emit(done("run1", { output: "premier" }));
  await bench.advance(5000);
  assert.doesNotMatch(bench.toasts.join("\n"), /non capturée/);
  assert.equal(bench.shares.length, 0);
});

test("without capture, only the unmodified file can be shared after the warning", async () => {
  const bench = await boot({ lesson: { ...LESSON, session: "s1" }, ready: { integration: false } });
  bench.bridge.captured = false;
  await bench.type("print(10)");
  await bench.ctrlEnter();
  await bench.advance(1000);
  assert.doesNotMatch(bench.toasts.join("\n"), /non capturée/);
  await bench.advance(3000);
  assert.equal(bench.toasts.filter((message) => /non capturée/.test(message)).length, 1);
  assert.equal(bench.shares.length, 0);
  await bench.action("show");
  assert.equal(bench.shares[0].file.code, "print(10)");
  await bench.type("print(20)");
  await bench.action("show");
  assert.equal(bench.shares.length, 1);
});

// ── The bar ────────────────────────────────────────────────────────────────

test("the answer to an earlier run does not rewrite the bar while a new run is in progress", async () => {
  const bench = await boot();
  await bench.emit({ t: "command-start", cmd: COMMAND });
  await bench.emit(done("r1"));
  const bar = bench.$("terminal-last");
  assert.match(bar.className, /is-ok/);
  await bench.emit({ t: "command-start", cmd: COMMAND });
  assert.match(bar.className, /is-running/);
  bench.terminal.setDelivery("r1", "Kenobi a répondu");
  assert.match(bar.className, /is-running/);
  assert.match(bar.innerHTML, /en cours/);
  assert.doesNotMatch(bar.innerHTML, /Kenobi a répondu/);
  // The new run ends: its own bar, then its own answer.
  await bench.emit(done("r2"));
  assert.match(bar.className, /is-ok/);
  bench.terminal.setDelivery("r1", "Kenobi a répondu à r1");
  assert.doesNotMatch(bar.innerHTML, /répondu à r1/);
  bench.terminal.setDelivery("r2", "Kenobi a répondu");
  assert.match(bar.innerHTML, /Kenobi a répondu/);
});

test("the answer to the last run still shows on the bar when nothing runs", async () => {
  const bench = await boot();
  await bench.emit({ t: "command-start", cmd: COMMAND });
  await bench.emit(done("r1"));
  bench.terminal.setDelivery("r1", "Kenobi a répondu");
  assert.match(bench.$("terminal-last").innerHTML, /Kenobi a répondu/);
});

test("the answer to a run shows when the command now running is not one of the course", async () => {
  const bench = await boot();
  await bench.emit({ t: "command-start", cmd: COMMAND });
  await bench.emit(done("r1"));
  await bench.emit({ t: "command-start", cmd: "sleep 100" });
  bench.terminal.setDelivery("r1", "Kenobi a répondu");
  assert.match(bench.$("terminal-last").innerHTML, /Kenobi a répondu/);
});

// ── The handle ─────────────────────────────────────────────────────────────

const height = (bench) => bench.$("terminal-drawer").style["--terminal-height"];
const stored = (bench) => JSON.parse(bench.realm.sandbox.localStorage.getItem("kenobi.terminal.v1"));
const pointer = (bench, type, clientY) => bench.realm.sandbox.dispatchEvent({ type, clientY });

test("a cancelled gesture ends the resize: no listener is left and the pointer no longer drags", async () => {
  const bench = await boot();
  const handle = bench.$("terminal-resize");
  handle.dispatchEvent({ type: "pointerdown", clientY: 500 });
  assert.equal(bench.realm.sandbox.listenerCount("pointermove"), 1);
  pointer(bench, "pointermove", 600);
  assert.equal(height(bench), "200px");
  pointer(bench, "pointercancel");
  assert.equal(bench.realm.sandbox.listenerCount("pointermove"), 0);
  assert.equal(bench.realm.sandbox.listenerCount("pointerup"), 0);
  assert.equal(bench.realm.sandbox.listenerCount("pointercancel"), 0);
  assert.equal(bench.$("terminal-drawer").classList.contains("is-resizing"), false);
  pointer(bench, "pointermove", 300);
  assert.equal(height(bench), "200px");
  assert.equal(stored(bench).height, 200);
});

test("a released gesture still ends the resize and drops its listeners", async () => {
  const bench = await boot();
  bench.$("pane-splitter").dispatchEvent({ type: "pointerdown", clientX: 100 });
  assert.equal(bench.realm.sandbox.listenerCount("pointercancel"), 1);
  pointer(bench, "pointerup");
  assert.equal(bench.realm.sandbox.listenerCount("pointermove"), 0);
  assert.equal(bench.realm.sandbox.listenerCount("pointercancel"), 0);
});

test("the arrow keys keep the handle between the same bounds as the mouse", async () => {
  const bench = await boot({ settings: { height: 1080 } });
  const handle = bench.$("terminal-resize");
  const press = (key) => handle.dispatchEvent({ type: "keydown", key });
  press("ArrowDown");
  assert.equal(stored(bench).height, 586, "one step below what shows: styles.css stops at the shell height minus 190");
  for (let index = 0; index < 30; index += 1) press("ArrowUp");
  assert.equal(stored(bench).height, 610);
  assert.equal(height(bench), "610px");
  for (let index = 0; index < 40; index += 1) press("ArrowDown");
  assert.equal(stored(bench).height, 190);
  press("ArrowUp");
  assert.equal(stored(bench).height, 214);
});

// ── What a screen reader is told of the two separators ─────────────────────

const range = (bench, id) => ["min", "now", "max"].map((name) => Number(bench.$(id).getAttribute(`aria-value${name}`)));

test("both separators tell where they stand, at first and after each move of the keys or the mouse", async () => {
  const bench = await boot({ settings: { height: 360, split: 0.52 } });
  const handle = bench.$("terminal-resize");
  const splitter = bench.$("pane-splitter");
  assert.deepEqual(range(bench, "terminal-resize"), [190, 360, 610]);
  assert.deepEqual(range(bench, "pane-splitter"), [25, 52, 72]);
  assert.equal(handle.getAttribute("aria-valuetext"), "360 pixels");
  assert.match(splitter.getAttribute("aria-valuetext"), /^52\s%$/);
  handle.dispatchEvent({ type: "keydown", key: "ArrowUp" });
  splitter.dispatchEvent({ type: "keydown", key: "ArrowLeft" });
  assert.deepEqual(range(bench, "terminal-resize"), [190, 384, 610]);
  assert.deepEqual(range(bench, "pane-splitter"), [25, 48, 72]);
  handle.dispatchEvent({ type: "pointerdown", clientY: 500 });
  pointer(bench, "pointermove", 600);
  assert.deepEqual(range(bench, "terminal-resize"), [190, 200, 610]);
  pointer(bench, "pointerup");
  bench.$("terminal-body").rect = { left: 0, width: 1000 };
  splitter.dispatchEvent({ type: "pointerdown", clientX: 480 });
  bench.realm.sandbox.dispatchEvent({ type: "pointermove", clientX: 610 });
  assert.deepEqual(range(bench, "pane-splitter"), [25, 61, 72]);
});

test("the announced range is the one the window allows, and follows it", async () => {
  const bench = await boot({ settings: { height: 600, split: 0.3 } });
  bench.$("terminal-drawer").parentElement = { getBoundingClientRect: () => ({ height: 700 }) };
  bench.$("terminal-body").clientWidth = 675; // the editor keeps 270 px: 40 % of it
  bench.realm.sandbox.dispatchEvent({ type: "resize" });
  assert.deepEqual(range(bench, "terminal-resize"), [190, 510, 510]);
  assert.deepEqual(range(bench, "pane-splitter"), [40, 40, 72]);
  bench.$("pane-splitter").dispatchEvent({ type: "keydown", key: "ArrowRight" });
  assert.deepEqual(range(bench, "pane-splitter"), [40, 44, 72], "a key moves from what shows");
});

test("a drawer grown to the window stands at the top of its range; the keys start from there", async () => {
  const bench = await boot({ settings: { height: 360 } });
  bench.$("terminal-maximize").dispatchEvent({ type: "click" });
  assert.deepEqual(range(bench, "terminal-resize"), [190, 610, 610]);
  bench.$("terminal-resize").dispatchEvent({ type: "keydown", key: "ArrowUp" });
  assert.equal(stored(bench).maximized, true, "it cannot grow");
  bench.$("terminal-resize").dispatchEvent({ type: "keydown", key: "ArrowDown" });
  assert.equal(stored(bench).maximized, false);
  assert.deepEqual(range(bench, "terminal-resize"), [190, 586, 610]);
});

// ── Two tabs, one set of settings ──────────────────────────────────────────

test("a setting changed in another tab is followed, and the next change made here does not undo it", async () => {
  const here = await boot({ settings: { height: 300 } });
  const there = await boot({ browser: here.realm.storage, bridge: here.bridge });
  await there.action("theme");
  there.$("terminal-resize").dispatchEvent({ type: "keydown", key: "ArrowUp" });
  const told = (bench) => bench.realm.sandbox.dispatchEvent({ type: "storage", key: "kenobi.terminal.v1" });
  told(here);
  assert.equal(here.$("terminal-drawer").dataset.theme, "konsole");
  assert.equal(height(here), "324px");
  assert.deepEqual(range(here, "terminal-resize"), [190, 324, 610]);
  await here.action("font-up");
  assert.deepEqual([stored(here).theme, stored(here).height, stored(here).fontSize], ["konsole", 324, 14]);
});

test("a drawer closed or opened in another tab stays as it is here: the bridge takes one tab at a time", async () => {
  const here = await boot();
  const there = await boot({ browser: here.realm.storage, bridge: here.bridge });
  there.$("terminal-toggle").dispatchEvent({ type: "click" });
  assert.equal(stored(here).open, false);
  here.realm.sandbox.dispatchEvent({ type: "storage", key: "kenobi.terminal.v1" });
  await here.settle();
  assert.equal(here.$("terminal-drawer").dataset.state, "open");
  assert.equal(here.last().closed, false);
});

test("settings damaged in the browser give way to the usual ones", async () => {
  const bench = await boot({ settings: { height: "haut", split: null, fontSize: {}, theme: 3 } });
  assert.deepEqual(range(bench, "terminal-resize"), [190, 360, 610]);
  assert.deepEqual(range(bench, "pane-splitter"), [25, 52, 72]);
  assert.equal(bench.$("terminal-drawer").dataset.theme, "kenobi");
});

// ── Which lesson a typed command belongs to ────────────────────────────────

test("the error of a typed command shows in the editor of its lesson only, not of another course's lesson of the same name", async () => {
  const failed = (cwd) => done("x", { source: "shell", lesson: undefined, runId: undefined, cwd, exit: 1, output: 'File "exercice.py", line 1\nNameError: x', code: "print('a')\n" });
  const marked = (bench) => bench.$("code-editor").querySelector(".editor-gutter-lines").children[0].classList.contains("is-error");
  for (const [cwd, expected] of [["/tmp/kenobi-ws/boucles-1", true], ["/tmp/kenobi-ws/javascript/boucles-1", false], ["/tmp/boucles-1", false]]) {
    const bench = await boot();
    await bench.emit({ t: "command-start", cmd: COMMAND });
    await bench.emit(failed(cwd));
    assert.equal(marked(bench), expected, cwd);
  }
});

// ── What a closed drawer leaves behind ─────────────────────────────────────

test("closing the drawer right after a Run leaves no timer behind", async () => {
  const bench = await boot({ ready: { integration: false } });
  bench.bridge.captured = false;
  await bench.ctrlEnter();
  assert.ok(bench.waiting() > 0);
  bench.$("terminal-toggle").dispatchEvent({ type: "click" });
  await bench.settle();
  assert.equal(bench.waiting(), 0);
});
