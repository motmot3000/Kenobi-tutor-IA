// The recalls (« révisions à la demande »): how core.js packs the weak notions of the memory, closes a recall, and how
// the page offers them. See tests/support/ for the fake server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("../core.js");
const { bootApp, createServer, clone } = require("./support/app_harness.js");

const demo = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/demo-state.json"), "utf8"));
const NOW = new Date(2026, 11, 18, 10, 0);

const skill = (name, level, extra = {}) => ({ name, level, ...extra });
const WEAK = [
  skill("Écrire une boucle for", "difficulte", { note: "oublie les deux-points", lessonId: "loops" }),
  skill("Comparer avec ==", "fragile", { lessonId: "conditions" }),
  skill("Lire une trace d'erreur", "fragile", { lessonId: "debug-flow" }),
  skill("Découper une chaîne", "fragile"),
  skill("Choisir une structure", "fragile")
];

function courseWith(skills, recalls) {
  const course = clone(demo.courses[0]);
  course.memory.skills = clone(skills);
  if (recalls) course.memory.recalls = clone(recalls);
  return course;
}

const rappel = (result, lines, resume = "") => ({ type: "rappel", fields: { resultat: result, revu: lines, ...(resume ? { resume } : {}) } });

test("a pack is made once three weak notions wait, the ones in difficulty first, four at most", () => {
  const course = courseWith(WEAK.slice(0, 2));
  assert.deepEqual(C.syncRecalls(course, { now: NOW }), [], "two notions are not enough");
  assert.equal(course.memory.recalls, undefined, "nothing is written while there is nothing to keep");

  course.memory.skills = clone([skill("Afficher avec print", "solide"), ...WEAK.slice(1), WEAK[0]]);
  const [made, ...more] = C.syncRecalls(course, { now: NOW });
  assert.equal(more.length, 0, "the fifth notion waits for two more");
  assert.equal(made.number, 1);
  assert.equal(made.status, "todo");
  assert.equal(made.attempts, 0);
  assert.equal(made.madeAt, "2026-12-18");
  assert.deepEqual(made.items, ["Écrire une boucle for", "Comparer avec ==", "Lire une trace d'erreur", "Découper une chaîne"]);
  assert.deepEqual(C.syncRecalls(course, { now: NOW }), [], "the same memory makes no second pack");

  course.memory.skills.push(skill("Nommer une fonction", "fragile"), skill("Lire un message d'erreur", "difficulte"));
  const [second] = C.syncRecalls(course, { now: NOW });
  assert.equal(second.number, 2);
  assert.deepEqual(second.items, ["Lire un message d'erreur", "Choisir une structure", "Nommer une fonction"]);
});

test("no more than three packs wait in a course", () => {
  const names = Array.from({ length: 20 }, (_, index) => skill(`Notion ${index}`, "fragile"));
  const course = courseWith(names);
  assert.equal(C.syncRecalls(course, { now: NOW }).length, 3);
  assert.equal(C.pendingRecalls(course).length, 3);
  course.memory.recalls[0].status = "done";
  assert.equal(C.syncRecalls(course, { now: NOW }).length, 1, "a pack done makes room for the next one");
  assert.equal(C.pendingRecalls(course).at(-1).number, 4);
});

test("a notion that got better leaves its pack, and a pack with nothing left goes", () => {
  const course = courseWith(WEAK);
  C.syncRecalls(course, { now: NOW });
  C.upsertSkill(course.memory, { name: "écrire une BOUCLE for", level: "acquis" }, { today: "2026-12-19" });
  assert.deepEqual(C.pendingRecalls(course)[0].items, ["Comparer avec ==", "Lire une trace d'erreur", "Découper une chaîne"]);
  C.removeSkill(course.memory, "Comparer avec ==");
  for (const name of ["Lire une trace d'erreur", "Découper une chaîne"]) C.upsertSkill(course.memory, { name, level: "solide" }, {});
  assert.deepEqual(C.pendingRecalls(course), []);
  C.syncRecalls(course, { now: NOW });
  assert.deepEqual(course.memory.recalls, [], "the empty pack is dropped");
});

test("the pack that is saved loses its notions that got better too, a pack done keeps them all", () => {
  const course = courseWith(WEAK);
  const done = { id: "recall-0", number: 1, items: ["Afficher avec print"], attempts: 1, status: "done" };
  course.memory.recalls = [done];
  const [recall] = C.syncRecalls(course, { now: NOW });
  const session = C.createRecallSession(course, recall);
  course.sessions.push(session);
  C.upsertSkill(course.memory, { name: "écrire une BOUCLE for", level: "acquis" });
  C.syncRecalls(course, { now: NOW });
  assert.deepEqual(C.sessionRecall(course, session).items, ["Comparer avec ==", "Lire une trace d'erreur", "Découper une chaîne"]);
  assert.deepEqual(course.memory.recalls[0], { ...done, items: ["Afficher avec print"] });
  // What the review took up is what is left of its pack: three notions out of three.
  const result = C.applyRecall(course, session, rappel("", C.sessionRecall(course, session).items.map((name) => `${name} | ok`)).fields, { now: NOW });
  assert.deepEqual([result.passed, result.items.length], [true, 3]);
});

test("what a pack shows: its notions, their modules, about how long it takes", () => {
  const course = courseWith(WEAK);
  const [recall] = C.syncRecalls(course, { now: NOW });
  const details = C.recallDetails(course, recall);
  assert.deepEqual(details.items.map((item) => [item.name, item.level, item.lesson?.title || ""]), [
    ["Écrire une boucle for", "difficulte", "Boucles for et while"],
    ["Comparer avec ==", "fragile", "Conditions et comparaisons"],
    ["Lire une trace d'erreur", "fragile", "Lire et corriger une erreur"],
    ["Découper une chaîne", "fragile", ""]
  ]);
  assert.deepEqual(details.modules, ["Contrôler le déroulement"]);
  assert.equal(details.minutes, 9);
  assert.equal(details.session, null);
  assert.equal(C.recallDetails(course, { items: ["Seule"] }).minutes, 5);
});

test("a recall session belongs to its pack, has no lesson, and never becomes the course to resume", () => {
  const state = clone(demo);
  const course = state.courses[0];
  course.memory.skills = clone(WEAK);
  const [recall] = C.syncRecalls(course, { now: NOW });
  const session = C.createRecallSession(course, recall, new Date("2026-12-18T11:00:00Z"), "session-recall");
  assert.equal(session.title, "Révision 1");
  assert.equal(session.lessonId, "");
  assert.equal(session.recallId, recall.id);
  assert.equal(session.summary, "Révision à la demande : 4 notions.");
  course.sessions.push(session);
  assert.equal(C.sessionRecall(course, session), recall);
  assert.equal(C.getResumeSession(course, "functions-write").id, "session-functions-1");
  assert.equal(C.resumePoint(state).session.id, "session-functions-1", "the lesson in progress stays the one to resume");
  assert.equal(C.recallDetails(course, recall).session, session);
});

test("about 80 % of the notions right is a pass, whatever the result line says or omits", () => {
  const recall = { items: ["a", "b", "c", "d", "e"] };
  const four = ["a | ok", "b | OK", "c | réussi", "d | acquis", "e | à revoir"];
  assert.equal(C.recallOutcome(recall, rappel("", four).fields).passed, true);
  assert.equal(C.recallOutcome(recall, rappel("", ["a | ok", "b | ok", "c | ok", "d | a-revoir", "e | raté"]).fields).passed, false);
  assert.equal(C.recallOutcome(recall, rappel("réussie", ["a | a-revoir"]).fields).passed, true, "Kenobi's result wins");
  assert.equal(C.recallOutcome(recall, rappel("à refaire", four).fields).passed, false);
  assert.equal(C.recallOutcome(recall, rappel("", []).fields).passed, false, "nothing readable is not a pass");
  // A pack holds four notions at most: three out of four is « about 80 % », two out of three is not.
  const passes = (items, lines) => C.recallOutcome({ items }, rappel("", lines).fields).passed;
  assert.equal(passes(["a", "b", "c", "d"], ["a | ok", "b | ok", "c | ok", "d | a-revoir"]), true);
  assert.equal(passes(["a", "b", "c", "d"], ["a | ok", "b | ok", "c | a-revoir", "d | a-revoir"]), false);
  assert.equal(passes(["a", "b", "c"], ["a | ok", "b | ok", "c | a-revoir"]), false);
  // The whole pack counts: a notion Kenobi says nothing of is not one that came back.
  assert.equal(passes(["a", "b", "c", "d"], ["a | ok"]), false);
  assert.equal(passes(["a", "b", "c", "d"], ["a | ok", "b | ok"]), false);
  const outcome = C.recallOutcome(recall, rappel("", ["A | ok", "x | ok", " b  | a-revoir"]).fields);
  assert.deepEqual(outcome.items, [{ name: "a", ok: true }, { name: "b", ok: false }, { name: "c", ok: null }, { name: "d", ok: null }, { name: "e", ok: null }]);
});

test("a recall passed is done, and its notions that came back go up to acquis", () => {
  const course = courseWith([...WEAK, skill("Afficher avec print", "solide")]);
  const [recall] = C.syncRecalls(course, { now: NOW });
  recall.items.push("Afficher avec print");
  const session = C.createRecallSession(course, recall);
  course.sessions.push(session);
  const result = C.applyRecall(course, session, rappel("reussie", [
    "Écrire une boucle for | ok", "Comparer avec == | ok", "Lire une trace d'erreur | a-revoir", "Afficher avec print | ok"
  ], "Bien revenu.").fields, { now: NOW });
  assert.equal(result.passed, true);
  assert.equal(recall.status, "done");
  assert.equal(recall.attempts, 1);
  assert.equal(recall.doneAt, "2026-12-18");
  const level = (name) => course.memory.skills.find((item) => C.sameItem(item.name, name)).level;
  assert.equal(level("Écrire une boucle for"), "acquis");
  assert.equal(level("Comparer avec =="), "acquis");
  assert.equal(level("Lire une trace d'erreur"), "fragile", "a notion missed stays as the memory has it");
  assert.equal(level("Découper une chaîne"), "acquis", "a notion the result does not mention came back with the rest");
  assert.equal(level("Afficher avec print"), "solide", "a notion is never lowered");
  assert.equal(course.memory.skills.find((item) => item.name === "Écrire une boucle for").note, "retrouvée en révision");
  assert.equal(session.status, "completed");
  assert.equal(session.summary, "Bien revenu.");
  assert.equal(C.applyRecall(course, session, rappel("reussie", []).fields), null, "a recall closes once");
  assert.deepEqual(C.pendingRecalls(course), []);
  assert.equal(C.syncRecalls(course, { now: NOW }).length, 0, "one weak notion left: no new pack");
});

test("a recall missed stays as it is, to be tried again another day", () => {
  const course = courseWith(WEAK);
  const [recall] = C.syncRecalls(course, { now: NOW });
  const before = clone(course.memory.skills);
  const session = C.createRecallSession(course, recall);
  course.sessions.push(session);
  const result = C.applyRecall(course, session, rappel("a-refaire", ["Écrire une boucle for | ok"]).fields, { now: NOW });
  assert.equal(result.passed, false);
  assert.equal(recall.status, "todo");
  assert.equal(recall.attempts, 1);
  assert.equal(recall.triedAt, "2026-12-18");
  assert.deepEqual(course.memory.skills, before, "nothing changes in the memory");
  assert.equal(session.status, "completed");
  assert.equal(session.summary, "Révision à refaire un autre jour.");
  assert.deepEqual(C.pendingRecalls(course).map((item) => item.items), [recall.items]);

  const again = C.createRecallSession(course, recall);
  course.sessions.push(again);
  assert.equal(C.applyRecall(course, again, rappel("reussie", []).fields).passed, true);
  assert.equal(recall.attempts, 2);
});

test("a model that ends a recall with a bilan is read the same way", () => {
  const fields = C.recallFields({ type: "bilan", fields: { statut: "acquise", acquis: ["a"], a_revoir: ["b"], resume: "R." } });
  assert.deepEqual(fields, { resultat: "reussie", revu: ["a | ok", "b | a-revoir"], resume: "R." });
  assert.equal(C.recallFields({ type: "bilan", fields: { statut: "a-consolider" } }).resultat, "a-refaire");
  assert.equal(C.recallFields({ type: "qcm", fields: {} }), null);
  assert.equal(C.extractKenobiBlocks("```kenobi-rappel\nresultat: reussie\nrevu: a | ok\nrevu: b | ok\n```").blocks[0].type, "rappel");
});

// ── The page ────────────────────────────────────────────────────────────────

function serverWithRecall({ attempts = 0 } = {}) {
  const state = clone(demo);
  state.courses[0].memory.skills = clone(WEAK.slice(0, 4));
  state.courses[0].memory.recalls = [{ id: "recall-1-1", number: 1, madeAt: "2026-12-17", items: WEAK.slice(0, 4).map((item) => item.name), attempts, status: "todo" }];
  return createServer(state);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

async function answer(app, text, index) {
  await settle();
  const stream = app.control.chatStreams[index];
  stream.event("delta", { text });
  stream.event("done", { elapsed: 0.2, firstToken: 0.1, mode: "test" });
  stream.end();
  await settle();
}

test("the home page shows the recalls ready, and the rail counts them", async () => {
  const app = await bootApp({ server: serverWithRecall(), landing: "home" });
  const html = app.html();
  assert.match(html, /class="home-recalls is-ready"/);
  assert.match(html, /Une révision prête, de 5 à 10 minutes, pour réactiver ce qui t’a résisté\. Rien d’obligatoire\./);
  assert.match(html, /<strong>Révision 1<\/strong><span>Python · 4 notions<\/span>/);
  assert.match(html, /<p class="home-recall-notions">Écrire une boucle for\u00a0· Comparer avec ==/, "a single review shows its notions");
  assert.match(html, /data-view="recalls">.*Voir les révisions/);
  assert.equal(app.node("recall-count").textContent, "1");
  assert.equal(app.node("recall-count").hidden, false);
});

test("without a recall the home page says when one will come", async () => {
  const state = clone(demo);
  state.courses[0].memory.skills = clone([WEAK[1], skill("Afficher avec print", "solide")]);
  const app = await bootApp({ server: createServer(state), landing: "home" });
  assert.match(app.html(), /class="home-recalls"/);
  assert.match(app.html(), /Rien à revoir pour l’instant/);
  assert.equal(app.node("recall-count").hidden, true);
  app.run("setView('recalls')");
  assert.match(app.html(), /Rien à réviser pour l’instant/);
  assert.equal(app.node("context-panel").innerHTML, "");
});

test("a memory with enough weak notions gets its recall when the page opens, and it is saved", async () => {
  const state = clone(demo);
  state.courses[0].memory.skills = clone(WEAK.slice(0, 3));
  const app = await bootApp({ server: createServer(state), landing: "home" });
  assert.match(app.html(), /<strong>Révision 1<\/strong><span>Python · 3 notions<\/span>/);
  await settle();
  assert.deepEqual(app.server.state.courses[0].memory.recalls.map((recall) => recall.items.length), [3]);
});

test("the recalls page lists each pack with its modules and notions, and what waits", async () => {
  const server = serverWithRecall({ attempts: 1 });
  server.state.courses[0].memory.skills.push(skill("Choisir une structure", "fragile"));
  server.state.courses[0].memory.recalls[0].triedAt = "2026-12-17";
  const app = await bootApp({ server, landing: "home" });
  app.run("setView('recalls')");
  const html = app.html();
  assert.equal(app.node("topbar-title").textContent, "Révisions");
  assert.match(html, /<h3>Révision 1<\/h3><span>Python · 4 notions · 9 min environ · dernier essai /);
  assert.match(html, /Contrôler le déroulement/);
  assert.match(html, /<li class="is-difficulte"><span>Écrire une boucle for<\/span><\/li>/);
  assert.match(html, /À retenter/);
  assert.match(html, /data-action="start-recall" data-course-id="python" data-recall-id="recall-1-1">Réessayer/);
  assert.match(html, /En attente : 1 notion en Python\. Une révision se prépare dès qu’un cours en compte 3\./);
});

test("a recall opens its own session, beside the lesson in progress, and closes with its result", async () => {
  const app = await bootApp({ server: serverWithRecall(), landing: "home" });
  app.run("handleAction({ dataset: { action: 'start-recall', courseId: 'python', recallId: 'recall-1-1' } })");
  assert.equal(app.run("currentView"), "chat");
  const sessionId = app.run("activeSessionId");
  assert.equal(app.json("activeSession().recallId"), "recall-1-1");
  assert.equal(app.json("course().sessions.find((item) => item.id === 'session-functions-1').status"), "active", "the lesson keeps its session");
  assert.match(app.html(), /Commencer la révision/);
  assert.match(app.node("context-panel").innerHTML, /Révision en cours/);
  assert.equal(app.node("topbar-sub").textContent.startsWith("Révision en cours"), true);
  assert.equal(app.json("callPlace()").view, "course", "the call knows the course, not a lesson");

  app.run("handleAction({ dataset: { action: 'start-session' } })");
  await answer(app, "Première question.\n\n```kenobi-qcm\nquestion: Quoi ?\nchoix: a\nchoix: b\nchoix: c\nreponse: 1\n```", 0);
  assert.equal(app.json("activeSession().messages[0].content"), "Commençons la révision.");
  assert.equal(app.control.chatStreams[0].body.sessionId, sessionId);

  app.run("sendMessage('Je pense que oui.')");
  await answer(app, "Bien.\n\n```kenobi-rappel\nresultat: reussie\nrevu: Écrire une boucle for | ok\nrevu: Comparer avec == | ok\n"
    + "revu: Lire une trace d'erreur | ok\nrevu: Découper une chaîne | a-revoir\nresume: Revu en cinq minutes.\n```", 1);
  const html = app.html();
  assert.match(html, /class="verdict-card recall-result is-ok"/);
  assert.match(html, /Révision réussie/);
  assert.match(html, /Elle quitte ta liste/);
  assert.match(app.toastText(), /Révision réussie : elle quitte ta liste\./);
  assert.equal(app.json("activeSession().status"), "completed");
  await settle();
  const saved = app.server.state.courses[0];
  assert.equal(saved.memory.recalls[0].status, "done");
  assert.equal(saved.memory.skills.find((item) => item.name === "Comparer avec ==").level, "acquis");
  assert.equal(saved.memory.skills.find((item) => item.name === "Découper une chaîne").level, "fragile");
  assert.equal(app.node("recall-count").hidden, true);
});

test("a recall missed tells to try again another day and stays in the list", async () => {
  const app = await bootApp({ server: serverWithRecall(), landing: "home" });
  app.run("startRecall('python', 'recall-1-1')");
  app.run("sendMessage('Commençons la révision.')");
  await answer(app, "Ce n'est pas encore revenu, on la refait un autre jour.\n\n```kenobi-rappel\nresultat: a-refaire\n"
    + "revu: Écrire une boucle for | a-revoir\n```", 0);
  assert.match(app.html(), /class="verdict-card recall-result is-near"/);
  assert.match(app.html(), /Réessaie demain, ou quand tu veux : rien d’obligatoire\./);
  assert.match(app.toastText(), /Révision à refaire : elle reste dans ta liste, telle quelle\./);
  assert.equal(app.node("toast").querySelector("use").getAttribute("href"), "#i-repeat", "no check mark for a review to do again");
  assert.match(app.html(), /class="closed-notice is-retry"/);
  app.run("setView('recalls')");
  assert.match(app.html(), /Réessayer/);
  app.run("startRecall('python', 'recall-1-1')");
  assert.equal(app.json("activeSession().messages.length"), 0, "trying again opens a new session");
  assert.equal(app.json("course().sessions.filter((item) => item.recallId === 'recall-1-1').length"), 2);
});

test("a recall that is not to do any more is refused with a word", async () => {
  const app = await bootApp({ server: serverWithRecall(), landing: "home" });
  app.run("course().memory.skills.forEach((item) => { item.level = 'solide'; })");
  app.run("startRecall('python', 'recall-1-1')");
  assert.equal(app.run("currentView"), "recalls");
  assert.match(app.toastText(), /Cette révision n’est plus à faire\./);
});
