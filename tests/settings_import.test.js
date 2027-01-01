// The course import dialog of settings.js (« Écrire avec mon IA », the file picker), run in Node with a tiny DOM
// (tests/helpers/settings_dom.js): no browser, no network, the server answered by fake responses.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mount, publicInfo, webInfo, tick, events, file, streamOf, q, qa, dialogHtml, type, MARKUP, poisoned } = require("./helpers/settings_app.js");

async function openWriting(options) {
  const app = mount(options);
  await app.settings.load();
  await app.settings.openImport();
  await tick();
  q(app.doc, '[data-import-mode="write"]').click();
  await tick();
  app.doc.getElementById("course-wish").value = "Je veux apprendre Python pour automatiser mes fichiers.";
  return app;
}

const writeRoute = (...pairs) => ({ "api/courses/write": () => streamOf(events(...pairs)) });
const COURSE = { id: "cours-a", title: "Cours A", shortTitle: "Cours A", description: "Essai", level: "débutant",
  goals: ["Écrire un script"], tools: { terminal: false }, modules: [{ title: "Module 1", lessons: [{ title: "Leçon 1" }] }] };

test("nothing of a course, of its document or of the model reaches the dialog as markup", async () => {
  const answers = [];
  const answer = () => answers.shift();
  const { doc } = await openWriting({ payload: poisoned(webInfo(), ["mode"]), backend: "browser",
    routes: { "api/courses/write": answer, "api/courses/import": answer } });
  const drawn = (what) => assert.equal(qa(doc, "img").length, 0, what);
  const click = async (action, ...pairs) => {
    answers.push(streamOf(events(...pairs)));
    q(doc, `[data-import="${action}"]`).click();
    drawn(`${action}: at work`);
    await tick(60);
  };
  drawn("the page where a course is asked for");
  doc.getElementById("course-wish").value = `Python${MARKUP}`;
  await click("write", ["delta", { text: `# Cours A${MARKUP}\n` }], ["error", { message: `Coupé.${MARKUP}` }]);
  assert.match(dialogHtml(doc, "import-dialog"), /Coupé/);
  drawn("a failure of the writing");
  q(doc, '[data-import="restart-write"]').click();
  await click("write", ["done", { ...poisoned({ markdown: "# Cours A\n", model: "m" }), truncated: false }]);
  assert.match(doc.getElementById("course-draft").value, /onerror/, "the draft itself is kept as it is");
  drawn("the draft");

  q(doc, '[data-import-mode="file"]').click();
  const input = doc.getElementById("import-file");
  input.files = [file(`cours${MARKUP}.md`, "# Cours A\n")];
  input.emit("change");
  await tick();
  drawn("the name of the file");
  await click("run", ["progress", poisoned({ stage: "analysis", received: 120 })], ["error", { message: `Refusé.${MARKUP}` }]);
  assert.match(dialogHtml(doc, "import-dialog"), /Refusé/);
  drawn("a failure of the analysis");
  await click("run", ["done", { course: poisoned({ ...COURSE, tools: { terminal: true, language: "autre", file: "notes.txt" } }, ["language"]), notice: `Remarque${MARKUP}` }]);
  assert.ok(q(doc, '[data-import="accept"]'), "the course is shown");
  drawn("the course");
});

test("a course cut before its end is shown as incomplete, whatever way it was cut", async () => {
  const partial = ["delta", { text: "# Cours partiel\n" }];
  const cases = {
    "the model stopped (truncated)": [[partial, ["done", { markdown: "# Cours partiel\n", model: "m", truncated: true }]], /coupée/],
    "the stream ended without any end": [[partial], /coupée/],
    "the server reported an error": [[partial, ["error", { message: "Le modèle ne répond plus." }]], /Le modèle ne répond plus\./]
  };
  for (const [name, [pairs, message]] of Object.entries(cases)) {
    const { doc } = await openWriting({ routes: writeRoute(...pairs) });
    q(doc, '[data-import="write"]').click();
    await tick(60);
    const html = dialogHtml(doc, "import-dialog");
    assert.ok(q(doc, "#import-dialog .is-error"), `${name}: a message is shown`);
    assert.match(html, message, `${name}: the message says what happened`);
    assert.match(html, /incomplet/, `${name}: the draft is marked as incomplete`);
    assert.equal(doc.getElementById("course-draft").value, "# Cours partiel\n", `${name}: the draft is kept`);
    assert.ok(q(doc, '[data-import="restart-write"]'), `${name}: starting again is offered`);
  }
});

test("a cut with nothing written says so, and a complete course says nothing", async () => {
  let app = await openWriting({ routes: writeRoute() });
  q(app.doc, '[data-import="write"]').click();
  await tick(60);
  assert.match(dialogHtml(app.doc, "import-dialog"), /coupée/);
  assert.equal(app.doc.getElementById("course-draft"), null);

  app = await openWriting({ routes: writeRoute(["delta", { text: "# Cours complet\n" }],
    ["done", { markdown: "# Cours complet\n", model: "m", truncated: false }]) });
  q(app.doc, '[data-import="write"]').click();
  await tick(60);
  const html = dialogHtml(app.doc, "import-dialog");
  assert.equal(q(app.doc, "#import-dialog .is-error"), null);
  assert.doesNotMatch(html, /incomplet|coupée/);
  assert.equal(app.doc.getElementById("course-draft").value, "# Cours complet\n");
});

test("an answer whose line ends are « \\r\\n », cut anywhere, is read like any other", async () => {
  // One character per piece: every line end is cut in two.
  const inPieces = (...pairs) => () => streamOf([...events(...pairs).join("").replace(/\n/g, "\r\n")]);
  const { doc } = await openWriting({ routes: {
    "api/courses/write": inPieces(["delta", { text: "# Cours A\n" }], ["done", { markdown: "# Cours A\n", model: "m", truncated: false }]),
    "api/courses/import": inPieces(["progress", { stage: "analysis", received: 12 }], ["done", { course: COURSE, notice: "" }])
  } });
  q(doc, '[data-import="write"]').click();
  await tick(400);
  assert.equal(doc.getElementById("course-draft")?.value, "# Cours A\n");
  assert.ok(!q(doc, "#import-dialog .is-error"), dialogHtml(doc, "import-dialog").match(/is-error.*/)?.[0]);
  q(doc, '[data-import="use-draft"]').click();
  await tick(800);
  assert.ok(q(doc, '[data-import="accept"]'), "the course is shown");
});

// An answer that sends its events when the test says so, and stops when the page gives up (the stop button).
function heldStream() {
  const encoder = new TextEncoder();
  const pieces = [];
  let wake = () => {};
  const send = (...pairs) => { pieces.push(...events(...pairs)); wake(); };
  const route = (method, body, init) => ({ ok: true, status: 200, json: async () => ({}), body: { getReader: () => ({
    read: async () => {
      while (!pieces.length) {
        await new Promise((resolve, reject) => {
          wake = resolve;
          init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      }
      return { done: false, value: encoder.encode(pieces.shift()) };
    }
  }) } });
  return { route, send };
}
const drop = (doc, ...files) => doc.getElementById("import-dialog").emit("drop", { dataTransfer: { files } });

test("stopping the writing marks the draft as incomplete, without an error", async () => {
  const stream = heldStream();
  const { doc } = await openWriting({ routes: { "api/courses/write": stream.route } });
  q(doc, '[data-import="write"]').click();
  stream.send(["delta", { text: "# Début\n" }]);
  await tick(20);
  q(doc, '[data-import="stop-write"]').click();
  await tick(20);
  assert.equal(q(doc, "#import-dialog .is-error"), null, "stopping is not an error");
  assert.match(dialogHtml(doc, "import-dialog"), /incomplet/);
  assert.equal(doc.getElementById("course-draft").value, "# Début\n");
});

test("the course being written is drawn a few times a second, not at each piece, and leaves the reader where they are", async () => {
  const stream = heldStream();
  const { doc } = await openWriting({ routes: { "api/courses/write": stream.route } });
  q(doc, '[data-import="write"]').click();
  const area = doc.getElementById("course-draft");
  const drawn = [];
  // 1000 px of text in a field of 200: the reader is at the bottom, then scrolls back up.
  Object.defineProperty(area, "value", { get: () => drawn[drawn.length - 1] || "", set: (text) => drawn.push(text) });
  Object.assign(area, { scrollHeight: 1000, clientHeight: 200, scrollTop: 800 });
  const pieces = Array.from({ length: 300 }, (_, index) => ["delta", { text: `ligne ${index}\n` }]);
  stream.send(...pieces.slice(0, 200));
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(drawn.length >= 1 && drawn.length < 10, `${drawn.length} drawings for 200 pieces`);
  assert.match(area.value, /ligne 199\n$/, "nothing that arrived is left out");
  assert.match(q(doc, "#import-dialog .progress-label").textContent, /écrit le cours…\s1\s890 caractères/);
  assert.equal(area.scrollTop, 1000, "at the bottom, the text is followed");
  area.scrollTop = 300;
  stream.send(...pieces.slice(200));
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.match(area.value, /ligne 299\n$/);
  assert.equal(area.scrollTop, 300, "higher up, the reader is left there");
});

test("a file dropped or chosen while the model works changes nothing on screen", async () => {
  const [writing, analysis] = [heldStream(), heldStream()];
  const { doc } = await openWriting({ routes: { "api/courses/write": writing.route, "api/courses/import": analysis.route } });
  q(doc, '[data-import="write"]').click();
  writing.send(["delta", { text: "# Début\n" }]);
  await tick(20);
  drop(doc, file("autre.md", "# Autre\n"));
  await tick(20);
  assert.ok(q(doc, '[data-import="stop-write"]'), "the writing can still be stopped");
  writing.send(["done", { markdown: "# Cours A\n", model: "m", truncated: false }]);
  await tick(20);
  assert.equal(doc.getElementById("course-draft")?.value, "# Cours A\n");

  q(doc, '[data-import="use-draft"]').click();
  await tick(20);
  assert.ok("readonly" in doc.getElementById("course-draft").attrs, "the document being analysed cannot be edited");
  drop(doc, file("autre.md", "# Autre\n"));
  await tick(20);
  assert.equal(doc.getElementById("course-draft")?.value, "# Cours A\n");
  analysis.send(["error", { message: "arrêt du test" }]);
  await tick(20);

  q(doc, '[data-import-mode="file"]').click();
  q(doc, '[data-import="run"]').click();
  await tick(20);
  assert.equal(doc.getElementById("import-drop").disabled, true, "no other file is asked for meanwhile");
  const input = doc.getElementById("import-file"); // its picker may have been open already
  input.files = [file("autre.md", "# Autre\n")];
  input.emit("change");
  await tick(20);
  assert.doesNotMatch(dialogHtml(doc, "import-dialog"), /autre\.md/);
});

test("what is asked for and the draft edited by hand survive another tab, and a file dropped", async () => {
  const { doc } = await openWriting({ routes: writeRoute(["done", { markdown: "# Cours A\n", model: "m", truncated: false }]) });
  type(doc.getElementById("course-wish"), "Python pour mes fichiers");
  q(doc, '[data-import="write"]').click();
  await tick(60);
  type(doc.getElementById("course-wish"), "Python pour mes images");
  type(doc.getElementById("course-draft"), "# Cours A, relu\n");
  const kept = () => ["course-wish", "course-draft"].map((id) => doc.getElementById(id)?.value);
  q(doc, '[data-import-mode="file"]').click();
  q(doc, '[data-import-mode="write"]').click();
  assert.deepEqual(kept(), ["Python pour mes images", "# Cours A, relu\n"]);
  drop(doc, file("autre.md", "# Autre\n"));
  await tick(20);
  assert.match(dialogHtml(doc, "import-dialog"), /autre\.md/);
  q(doc, '[data-import-mode="write"]').click();
  assert.deepEqual(kept(), ["Python pour mes images", "# Cours A, relu\n"]);
});

test("closed by mistake, the dialog gives back the document written by the model, until a course is made of it", async () => {
  const stream = heldStream();
  const answers = [stream.route, () => streamOf(events(["done", { markdown: "# Cours A\n", model: "m", truncated: false }]))];
  const { settings, doc } = await openWriting({ routes: {
    "api/courses/write": (...request) => answers.shift()(...request),
    "api/courses/import": () => streamOf(events(["done", { course: COURSE, notice: "" }]))
  } });
  const shown = () => ["course-wish", "course-draft"].map((id) => doc.getElementById(id)?.value);
  const reopen = async () => { doc.getElementById("import-dialog").close(); await tick(); await settings.openImport(); await tick(); };
  type(doc.getElementById("course-wish"), "Python");
  q(doc, '[data-import="write"]').click();
  stream.send(["delta", { text: "# Début\n" }]);
  await tick();
  await reopen();
  assert.deepEqual(shown(), ["Python", "# Début\n"]);
  assert.match(dialogHtml(doc, "import-dialog"), /incomplet/, "a writing that was cut is told as such");

  q(doc, '[data-import="restart-write"]').click();
  q(doc, '[data-import="write"]').click();
  await tick(60);
  type(doc.getElementById("course-draft"), "# Cours A, relu\n");
  await reopen();
  assert.deepEqual(shown(), ["Python", "# Cours A, relu\n"]);
  assert.doesNotMatch(dialogHtml(doc, "import-dialog"), /incomplet/);

  q(doc, '[data-import="use-draft"]').click();
  await tick(60);
  q(doc, '[data-import="accept"]').click();
  await settings.openImport();
  await tick();
  assert.ok(doc.getElementById("import-drop"), "the next course starts from an empty dialog");
  q(doc, '[data-import-mode="write"]').click();
  assert.deepEqual(shown(), ["", undefined]);
});

test("an emptied draft is refused, not replaced by the old one", async () => {
  const { doc, posted } = await openWriting({ routes: {
    ...writeRoute(["done", { markdown: "# Cours A\n\n## Module 1\n### Leçon 1\n", model: "m", truncated: false }]),
    "api/courses/import": () => streamOf(events(["error", { message: "arrêt du test" }]))
  } });
  q(doc, '[data-import="write"]').click();
  await tick(60);
  doc.getElementById("course-draft").value = "";
  q(doc, '[data-import="use-draft"]').click();
  await tick(30);
  assert.equal(posted("api/courses/import").length, 0, "nothing is analysed");
  assert.match(dialogHtml(doc, "import-dialog"), /vide/, "the learner is told why");
});

test("an emptied draft is not downloaded, an edited one is", async () => {
  const { doc } = await openWriting({ routes: writeRoute(["done", { markdown: "# Cours A\n", model: "m", truncated: false }]) });
  const links = [];
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag) => { const el = create(tag); if (tag === "a") links.push(el); return el; };
  q(doc, '[data-import="write"]').click();
  await tick(60);
  doc.getElementById("course-draft").value = "# Mon titre\n";
  q(doc, '[data-import="download-draft"]').click();
  assert.equal(links.length, 1);
  assert.equal(links[0].download, "mon-titre.md", "the text of the field is what is downloaded");
  doc.getElementById("course-draft").value = "  \n";
  q(doc, '[data-import="download-draft"]').click();
  assert.equal(links.length, 1, "an empty field downloads nothing");
  assert.match(dialogHtml(doc, "import-dialog"), /vide/);
});

test("the two tabs are reached with the arrow keys, and name the panel they show", async () => {
  const stream = heldStream();
  const { doc } = await openWriting({ routes: { "api/courses/write": stream.route } });
  const tabs = () => qa(doc, "#import-dialog [role=tab]");
  const states = () => tabs().map((button) => [button.dataset.importMode, button.tabIndex, button.attrs["aria-selected"], button.disabled].join(":"));
  const press = (key) => doc.activeElement.emit("keydown", { key });
  const panel = () => q(doc, "#import-dialog [role=tabpanel]");
  const named = () => {
    const selected = tabs().find((button) => button.attrs["aria-selected"] === "true");
    assert.deepEqual([selected.attrs["aria-controls"], panel().attrs["aria-labelledby"]], [panel().id, selected.id]);
  };
  assert.deepEqual(states(), ["file:-1:false:false", "write:0:true:false"]);
  assert.equal(doc.activeElement?.dataset.importMode, "write", "a click leaves the focus on the tab");
  named();
  for (const [key, mode] of [["ArrowRight", "file"], ["ArrowRight", "write"], ["ArrowLeft", "file"], ["End", "write"], ["Home", "file"]]) {
    assert.equal(press(key).defaultPrevented, true, key);
    assert.equal(doc.activeElement?.dataset.importMode, mode, key);
    named();
  }
  assert.ok(doc.getElementById("import-drop"), "the panel follows the tab");
  assert.equal(press("a").defaultPrevented, undefined, "other keys are left alone");

  press("End");
  type(doc.getElementById("course-wish"), "Python");
  q(doc, '[data-import="write"]').click();
  await tick();
  assert.deepEqual(states(), ["file:-1:false:true", "write:0:true:false"], "no other tab while the model writes");
  tabs()[1].focus();
  press("ArrowLeft");
  assert.equal(doc.activeElement?.dataset.importMode, "write");
  q(doc, '[data-import="stop-write"]').click();
  await tick();
});

test("asked for twice while the settings are read, the dialog is not drawn again over what is being typed", async () => {
  const { settings, doc } = mount();
  const dialog = doc.getElementById("import-dialog");
  const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(dialog), "innerHTML");
  let drawn = 0;
  Object.defineProperty(dialog, "innerHTML", { set(html) { drawn += 1; set.call(this, html); } });
  settings.openImport();
  settings.openImport();
  await tick();
  assert.deepEqual([dialog.open, drawn], [true, 1]);
});

test("the focus stays in the dialog when it is drawn again", async () => {
  const stream = heldStream();
  const { doc } = await openWriting({ routes: { "api/courses/write": stream.route } });
  const button = q(doc, '[data-import="write"]');
  button.focus();
  button.click();
  assert.equal(doc.activeElement?.id, "import-body", "the button is gone: the panel takes the focus");
  doc.getElementById("course-wish").focus();
  stream.send(["done", { markdown: "# Cours A\n", model: "m", truncated: false }]);
  await tick();
  assert.equal(doc.activeElement?.id, "course-wish", "a field that is still there keeps it");
});

test("the course file is chosen with a button, and the focus comes back to it", async () => {
  const { settings, doc } = mount({ payload: webInfo(), backend: "browser" });
  await settings.load();
  await settings.openImport();
  await tick();
  const zone = doc.getElementById("import-drop");
  assert.equal(zone.tag, "button", "a control that takes the focus");
  assert.equal(zone.attrs.type, "button");
  const input = doc.getElementById("import-file");
  assert.ok(!("hidden" in input.attrs), "the file field is hidden by style, not by the hidden attribute");
  assert.equal(input.tabIndex, -1, "and it is not a second stop for the Tab key");
  zone.click();
  assert.ok(doc.clicks.includes(input), "the button opens the file picker");
  input.files = [file("cours-a.md", "# Cours A\n\n## Module 1\n### Leçon 1\n- Objectif : x\n")];
  input.emit("change");
  await tick();
  assert.equal(doc.activeElement?.id, "import-drop", "the focus returns to the button after the choice");
  assert.match(dialogHtml(doc, "import-dialog"), /cours-a\.md/);
});

// A file whose reading ends when the test says so.
function slowFile(name, content) {
  const ready = file(name, content);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  return { ...ready, arrayBuffer: () => held.then(() => ready.arrayBuffer()), release };
}

async function openFiles(options) {
  const app = mount(options);
  await app.settings.openImport();
  await tick();
  const choose = async (chosen) => {
    const input = app.doc.getElementById("import-file");
    input.files = [chosen];
    input.emit("change");
    await tick();
  };
  return { ...app, choose };
}

test("the last file chosen is the one kept, whatever the order in which they are read", async () => {
  const { doc, choose, posted } = await openFiles({ routes: { "api/courses/import": () => streamOf(events(["error", { message: "arrêt du test" }])) } });
  const [slow, broken] = [slowFile("a.md", "# Cours A\n"), slowFile("illisible.md", "# Cours\n")];
  broken.arrayBuffer = () => new Promise((resolve, reject) => { broken.fail = () => reject(new Error("illisible")); });
  await choose(slow);
  await choose(broken);
  await choose(file("b.md", "# Cours B\n"));
  assert.match(dialogHtml(doc, "import-dialog"), /b\.md/);
  slow.release();
  broken.fail();
  await tick();
  const html = dialogHtml(doc, "import-dialog");
  assert.match(html, /b\.md/);
  assert.doesNotMatch(html, /a\.md|impossible/);
  q(doc, '[data-import="run"]').click();
  await tick(30);
  assert.deepEqual(posted("api/courses/import").map((call) => call.body), [{ filename: "b.md", markdown: "# Cours B\n" }]);
});

test("a file still being read when the learner goes elsewhere does not come back later", async () => {
  const app = await openFiles();
  const { settings, doc, choose } = app;
  let slow = slowFile("a.md", "# Cours A\n");
  await choose(slow);
  q(doc, '[data-import-mode="write"]').click();
  const wish = doc.getElementById("course-wish");
  wish.value = "Je veux apprendre";
  slow.release();
  await tick();
  assert.ok(doc.getElementById("course-wish") === wish, "the page being filled in is not drawn again");
  assert.equal(wish.value, "Je veux apprendre");

  q(doc, '[data-import-mode="file"]').click();
  slow = slowFile("a.md", "# Cours A\n");
  await choose(slow);
  doc.getElementById("import-dialog").close();
  await settings.openImport();
  await tick();
  slow.release();
  await tick();
  assert.doesNotMatch(dialogHtml(doc, "import-dialog"), /a\.md/, "a new opening starts without it");
});

test("a document is measured in characters, like the server does, and a file that cannot fit is not even read", async () => {
  const most = 300000;
  const { doc, choose } = await openFiles();
  const refusal = () => q(doc, "#import-dialog .is-error") && dialogHtml(doc, "import-dialog").match(/Document trop long \(300\s000 caractères au plus\)/)?.[0];
  await choose(file("euros.md", "€".repeat(most))); // three bytes each
  assert.match(dialogHtml(doc, "import-dialog"), /euros\.md/);
  assert.ok(!q(doc, "#import-dialog .is-error"), "300 000 characters are accepted, whatever they weigh");
  await choose(file("emojis.md", "😀".repeat(most)));
  assert.match(dialogHtml(doc, "import-dialog"), /emojis\.md/, "an emoji is one character");
  await choose(file("long.md", "a".repeat(most + 1)));
  assert.ok(refusal(), "one more is refused before anything is sent");
  assert.doesNotMatch(dialogHtml(doc, "import-dialog"), /long\.md/);
  let read = false;
  await choose({ ...file("video.md", ""), size: 2 ** 31, arrayBuffer: async () => { read = true; return new ArrayBuffer(0); } });
  assert.ok(refusal());
  assert.equal(read, false);
});

test("without a model, the dialog does not say that one is at work", async () => {
  for (const [configured, label] of [[true, />Analyse par gpt-test…</], [false, />Lecture des titres du document…</]]) {
    const { doc, choose } = await openFiles({ payload: publicInfo({ ai: { configured } }), routes: { "api/courses/import": heldStream().route } });
    await choose(file("cours-a.md", "# Cours A\n"));
    q(doc, '[data-import="run"]').click();
    assert.match(dialogHtml(doc, "import-dialog"), label);
    doc.getElementById("import-dialog").close();
  }
});

test("the file and the preview count one line, one lesson and one more module in the singular", async () => {
  const modules = Array.from({ length: 13 }, (_, index) => ({ title: `Module ${index + 1}`, lessons: [{ title: "Leçon" }] }));
  const { settings, doc } = mount({ routes: { "api/courses/import": () => streamOf(events(["done", { course: { ...COURSE, modules }, notice: "" }])) } });
  await settings.load();
  await settings.openImport();
  await tick();
  const input = doc.getElementById("import-file");
  input.files = [file("cours-a.md", "# Cours A")];
  input.emit("change");
  await tick();
  assert.match(dialogHtml(doc, "import-dialog"), /<span>1 ligne\s· clique/);
  q(doc, '[data-import="run"]').click();
  await tick(30);
  const html = dialogHtml(doc, "import-dialog");
  assert.match(html, /… et 1 autre</);
  assert.match(html, /<span>1 leçon<\/span>/);
  assert.match(html, /13 modules · 13 leçons/);
});

test("without the clipboard API, the instructions are copied from inside the dialog, and no field is left behind", async () => {
  for (const allowed of [true, false]) {
    const { doc, ctx } = await openFiles();
    ctx.KenobiShared = { courses: { AUTHOR_SYSTEM: "Tu écris un cours." } };
    let copied = "";
    // A browser says yes even when nothing is selected: it is what is selected that counts.
    doc.execCommand = () => { if (allowed) copied = doc.activeElement.value; return allowed; };
    const button = q(doc, '[data-import="copy-prompt"]');
    button.focus();
    button.click();
    await tick();
    const fields = qa(doc, "textarea");
    const status = doc.getElementById("prompt-status").textContent;
    if (allowed) {
      assert.match(copied, /^Tu écris un cours\./);
      assert.match(status, /copiée/);
      assert.equal(fields.length, 0);
      assert.ok(doc.activeElement === button, "the button that was used keeps the focus");
    } else {
      assert.match(status, /refusée/);
      assert.deepEqual(fields.map((field) => field.className), ["prompt-text course-draft"], "only the text to copy by hand is there");
      assert.ok(doc.activeElement === fields[0]);
    }
  }
});

test("« Choisir un autre document » opens the file picker", async () => {
  const { settings, doc } = mount({ routes: { "api/courses/import": () => streamOf(events(["done", { course: COURSE, notice: "" }])) } });
  await settings.load();
  await settings.openImport();
  await tick();
  const input = doc.getElementById("import-file");
  input.files = [file("cours-a.md", "# Cours A\n\n## Module 1\n### Leçon 1\n- Objectif : x\n")];
  input.emit("change");
  await tick();
  q(doc, '[data-import="run"]').click();
  await tick(30);
  assert.ok(q(doc, '[data-import="reset"]'), "the preview is shown");
  doc.clicks.length = 0;
  q(doc, '[data-import="reset"]').click();
  await tick();
  assert.ok(doc.clicks.some((el) => el.id === "import-file"), "the picker opens");
});
