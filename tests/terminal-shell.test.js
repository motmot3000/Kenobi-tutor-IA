"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, LESSON } = require("./support/editor-bench.js");
const C = require("../core.js");

const GIT = { id: "premier-depot", course: "git", title: "Premier dépôt", session: "git-1", language: "shell", file: "exercice.sh" };
const LINUX = { ...GIT, id: "navigation", course: "linux", session: "linux-1" };
const done = (cmd, extra = {}) => ({ t: "command-done", cmd, source: "shell", exit: 0, cwd: "~/Kenobi", ...extra });
async function command(bench, cmd, extra) {
  await bench.emit({ t: "command-start", cmd });
  await bench.emit(done(cmd, extra));
}

test("shell uses the whole terminal without opening or running an editor file; Python restores its editor", async () => {
  const bench = await boot({ lesson: GIT });
  assert.equal(bench.$("editor-pane").hidden, true);
  assert.equal(bench.$("run-button").hidden, true);
  assert.equal(bench.$("pane-splitter").hidden, true);
  bench.$("run-button").dispatchEvent({ type: "click" });
  await command(bench, "git status", { exit: 128, output: "fatal: not a git repository" });
  for (const type of ["open", "save", "run"]) assert.equal(bench.of(type).length, 0);
  assert.equal(bench.runs.length, 0, "no Python-style auto-reply");
  bench.terminal.setLesson(LESSON);
  await bench.settle();
  assert.equal(bench.$("editor-pane").hidden, false);
  assert.equal(bench.$("run-button").hidden, false);
  assert.equal(bench.of("open").at(-1).file, "exercice.py");
});

test("shell activity keeps silent successes, failures and recovery in order, and only attaches new commands", async () => {
  const bench = await boot({ lesson: LINUX });
  await command(bench, "cd manquant", { exit: 1, output: "No such file or directory" });
  await command(bench, "mkdir atelier");
  await command(bench, "cd atelier");
  await bench.emit({ t: "cwd", cwd: "~/Kenobi/atelier" });
  const activity = bench.terminal.shellActivity({ pending: true });
  const text = C.formatShellActivity(activity, { attempt: 1 });
  assert.match(text, /tentative n° 1[\s\S]*cd manquant\nCode de retour : 1[\s\S]*mkdir atelier\nCode de retour : 0\nSortie : \(aucune sortie\)[\s\S]*cd atelier/);
  assert.match(text, /Dernier dossier signalé par le terminal : ~\/Kenobi\/atelier/);
  bench.terminal.acknowledgeShellActivity(activity);
  assert.equal(bench.terminal.shellActivity({ pending: true }), null);
  await command(bench, "pwd");
  assert.equal(bench.terminal.shellActivity({ pending: true }).commands.length, 1);
  assert.equal(bench.terminal.shellActivity().commands.length, 4);
});

test("activity never follows a command into another session or survives privacy, restart or drawer closure", async () => {
  const bench = await boot({ lesson: GIT });
  await command(bench, "git init");
  await bench.emit({ t: "command-start", cmd: "git status" });
  bench.terminal.setLesson({ ...GIT, session: "git-2" });
  await bench.emit(done("git status"));
  assert.equal(bench.terminal.shellActivity(), null);
  const mode = (value) => bench.$("mode-options").dispatchEvent({
    type: "click", target: { closest: () => ({ dataset: { mode: value } }) }
  });
  await command(bench, "git branch");
  mode("off");
  await bench.emit({ t: "command-start", cmd: "git log" });
  mode("coach");
  await bench.emit(done("git log"));
  assert.equal(bench.terminal.shellActivity(), null);
  await command(bench, "git status");
  await bench.emit({ t: "restarted" });
  assert.equal(bench.terminal.shellActivity(), null);
  await command(bench, "git status");
  bench.$("terminal-toggle").dispatchEvent({ type: "click" });
  assert.equal(bench.terminal.shellActivity(), null);
});

test("shell transcript masks command secrets printed back later and shortens long outputs", () => {
  const cwd = "~/Kenobi";
  const text = C.formatShellActivity({ cwd, commands: Array.from({ length: 12 }, (_, i) => ({
    cmd: i === 0 ? "TOKEN=demo-credential some-tool" : `printf ${i}`, cwd, exit: 0,
    output: `demo-credential\n${"x".repeat(30_000)}\nlast line`
  })) });
  assert.doesNotMatch(text, /demo-credential/);
  assert.match(text, /TOKEN=\[masqué\]/);
  assert.match(text, /\$ printf 11/);
  assert.ok(text.length < 7500);
});
