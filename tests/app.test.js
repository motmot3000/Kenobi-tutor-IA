// The page shell (app.js) run under Node against a fake server: see tests/support/.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { bootApp, createServer, addCourse, terminalStub, settingsStub, quiet, sleep, clone } = require("./support/app_harness.js");

// Lets pending promises and zero-delay timers run.
const settle = () => sleep(15);

// Streams a whole reply for the message just sent and waits for the page to be done with it.
async function answer(app, text, { index = 0 } = {}) {
  await settle();
  const stream = app.control.chatStreams[index];
  stream.event("delta", { text });
  stream.event("done", { elapsed: 0.2, firstToken: 0.1, mode: "test" });
  stream.end();
  await settle();
}

test("a failed health check is not shown as « no model plugged »", async () => {
  const app = await bootApp();
  app.run("newSession()");
  app.control.healthFails = true;
  const changed = await app.run("refreshHealth()");
  assert.equal(changed, true, "the indicator changed, the page must redraw");
  assert.equal(app.run("health.agent.configured"), true, "the last known answer is kept");
  assert.notEqual(app.node("model-button-label").textContent, "Brancher un modèle");
  assert.match(app.node("agent-status-text").textContent, /injoignable/i);

  const sending = app.run("sendMessage('Peux-tu vérifier ma boucle ?')");
  await settle();
  assert.equal(app.control.chatStreams.length, 1, "the message is sent to the model");
  app.control.chatStreams[0].event("delta", { text: "Oui." });
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  await sending;

  app.control.healthFails = false;
  assert.equal(await app.run("refreshHealth()"), true);
  assert.match(app.node("agent-status-text").textContent, /modele-test/);
});

test("a health answer without model still asks for one, and keeps the message", async () => {
  const app = await bootApp();
  app.run("newSession()");
  app.control.healthAnswer = { mode: "server", agent: { configured: false, detail: "Aucun modèle." } };
  await app.run("refreshHealth()");
  assert.equal(app.node("model-button-label").textContent, "Brancher un modèle");
  assert.equal(app.node("agent-status-text").textContent, "Aucun modèle branché");
  await app.run("sendMessage('Bonjour')");
  assert.equal(app.control.chatStreams.length, 0);
  assert.match(app.toastText(), /Branche un modèle/);
});

test("without a model, a message sent twice is kept once", async () => {
  const unplugged = { mode: "server", agent: { configured: false, detail: "Aucun modèle." } };
  const app = await bootApp({ control: { healthAnswer: unplugged } });
  app.run("newSession()");
  const first = app.run("sendMessage('Regarde mon terminal')");
  assert.equal(await app.run("sendMessage('Regarde mon terminal')"), null, "a double click");
  await first;
  assert.equal(await app.run("sendMessage('Regarde mon terminal')"), null, "and later");
  assert.match(app.toastText(), /déjà gardé.*Branche un modèle/);
  assert.deepEqual(app.json("activeSession().messages.map((item) => item.content)"), ["Regarde mon terminal"]);
  await app.run("sendMessage('Autre chose')");
  assert.equal(app.json("activeSession().messages.length"), 2);
  assert.match(app.toastText(), /^Message gardé/);
});

test("a second click on « Envoyer » neither stops nor repeats the reply", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Explique-moi les boucles')");
  const waiting = app.run("renderChat(activeSession())");
  assert.doesNotMatch(waiting, /data-action="stop"/, "no « Arrêter » while nothing has come yet");
  assert.match(waiting, /send-button[^>]*disabled/, "« Envoyer » stays, disabled");

  app.run("handleAction({ dataset: { action: 'stop' } })");
  await settle();
  assert.equal(app.control.chatStreams.length, 1, "the message is not sent twice");

  app.control.chatStreams[0].event("delta", { text: "Une boucle répète du code." });
  await settle();
  assert.match(app.run("renderChat(activeSession())"), /data-action="stop"/, "« Arrêter » once the reply has started");
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  const reply = await sending;
  assert.equal(reply.stopped, undefined);
  assert.equal(reply.content, "Une boucle répète du code.");
});

test("a reply that takes long can still be stopped", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Explique-moi les boucles')");
  await sleep(250);
  assert.match(app.run("renderChat(activeSession())"), /data-action="stop"/);
  app.run("handleAction({ dataset: { action: 'stop' } })");
  const reply = await sending;
  assert.equal(reply.stopped, true);
  assert.equal(reply.content, "_Réponse interrompue._");
});

test("a reply that stops coming gives the page back, with a message", { timeout: 5000 }, async () => {
  const patience = [];
  const app = await bootApp({ globals: { setTimeout: (fn, ms, ...args) => {
    if (ms >= 100000) patience.push(ms);
    return quiet(setTimeout(fn, ms >= 100000 ? 150 : ms, ...args));
  } } });
  const silent = app.run("sendMessage('Explique-moi les boucles')");
  await settle();
  const reply = await silent;
  assert.equal(reply.error, true);
  assert.match(reply.content, /Pas de réponse\s: vérifie ta connexion/);
  assert.equal(app.run("isBusy()"), false, "the learner can write again");
  assert.equal(reply.stopped, undefined, "the learner did not stop it");

  // Each piece that arrives gives it time again.
  patience.length = 0;
  const talking = app.run("sendMessage('Encore')");
  await settle();
  const stream = app.control.chatStreams[1];
  for (const text of ["Une ", "boucle ", "répète."]) {
    stream.event("delta", { text });
    await settle();
  }
  stream.event("done", { elapsed: 0.4, firstToken: 0.1, mode: "test" });
  assert.equal((await talking).content, "Une boucle répète.");
  assert.deepEqual(patience, [200000, 100000, 100000, 100000, 100000]);
});

test("a reply that breaks off keeps what was written, says why, and can be asked again", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Explique')");
  await settle();
  const written = "Une **boucle** répète du code.\n\n```kenobi-exercice\nattendu: bonjour\n```";
  app.control.chatStreams[0].event("delta", { text: written });
  app.control.chatStreams[0].event("error", { message: "Le modèle ne répond plus.", status: 504 });
  const reply = await sending;
  assert.equal(reply.error, true);
  assert.equal(reply.content, written);
  const html = app.run("renderMessage(activeSession().messages.at(-1), activeSession())");
  assert.match(html, /Une <strong>boucle<\/strong> répète du code/);
  assert.match(html, /La réponse de Kenobi a été coupée\. Le modèle ne répond plus\./);
  assert.match(html, /data-action="retry-message"/);
  assert.doesNotMatch(html, /exercise-card|is-error/, "its blocks count for nothing, and the text is not an error");
  assert.equal(app.run("C.openTask(activeSession())"), null);
  assert.equal(app.server.state.courses[0].sessions[0].messages.at(-1).content, written, "it is saved with the session");

  const closed = app.run("sendMessage('Encore')");
  await settle();
  app.control.chatStreams[1].event("delta", { text: "Une boucle" });
  app.control.chatStreams[1].end();
  await closed;
  assert.match(app.html(), /Une boucle<\/p><div class="tool-status" role="note">La réponse de Kenobi a été coupée\.<\/div>/, "said once");

  app.run("retryMessage(activeSession().messages.at(-1).id)");
  await answer(app, "Une boucle répète.", { index: 2 });
  assert.deepEqual(app.json("activeSession().messages.slice(-2).map((item) => [item.role, item.content, item.error])"),
    [["user", "Encore", null], ["tutor", "Une boucle répète.", null]]);
});

test("the page waits for a model that is slow to start longer than its server does", async () => {
  const python = fs.readFileSync(path.join(__dirname, "../providers.py"), "utf8");
  const deadline = Number(/^def stream_chat\([^)]*timeout=(\d+)/m.exec(python)[1]) * 1000;
  const silence = Number(/^READ_TIMEOUT = (\d+)/m.exec(python)[1]) * 1000;
  const app = await bootApp();
  assert.ok(app.run("SILENCE_BEFORE_ANSWER_MS") > deadline, "the server ends a request without an answer itself");
  assert.ok(app.run("SILENCE_WHILE_ANSWERING_MS") > silence, "and a model that goes quiet halfway");
});

test("a stream whose line ends arrive in two pieces is read whole, by the conversation and by the memory", async () => {
  const app = await bootApp();
  const cut = (stream, type, data) => { for (const piece of [`event: ${type}\r`, `\ndata: ${JSON.stringify(data)}\r`, "\n\r", "\n"]) stream.raw(piece); };
  const sending = app.run("sendMessage('Bonjour')");
  await settle();
  cut(app.control.chatStreams[0], "delta", { text: "Bonjour à toi." });
  cut(app.control.chatStreams[0], "done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  assert.equal((await sending).content, "Bonjour à toi.");

  app.run("validateLesson(activeSessionId)");
  await settle();
  cut(app.control.chatStreams[1], "delta", { text: "```kenobi-memoire\nprofil: Lit bien les erreurs.\n```" });
  app.control.chatStreams[1].end();
  await settle();
  assert.deepEqual(app.json("course().memory.profile"), ["Lit bien les erreurs."]);
});

test("another session keeps « Envoyer » while a reply is written, and a refusal says why", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Première question')");
  await settle();
  app.run("newSession()");
  const other = app.run("renderChat(activeSession())");
  assert.doesNotMatch(other, /data-action="stop"/);
  assert.doesNotMatch(other, /send-button[^>]*disabled/);

  app.run("document.getElementById('message-input').value = 'Deuxième question'");
  assert.equal(await app.run("sendMessage()"), null);
  assert.equal(app.control.chatStreams.length, 1);
  assert.equal(app.run("document.getElementById('message-input').value"), "Deuxième question", "the text stays");
  assert.match(app.toastText(), /répond encore.*autre séance/);

  app.run("handleAction({ dataset: { action: 'stop' } })");
  app.control.chatStreams[0].event("delta", { text: "Réponse." });
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  assert.equal((await sending).stopped, undefined, "the other session cannot stop this reply");

  await app.run("deleteCourse('python')").catch(() => {});
  assert.equal(app.json("state.courses.length"), 1);
});

test("deleting a course while Kenobi answers is refused with a message", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Une question')");
  await settle();
  await app.run("deleteCourse('python')");
  assert.match(app.toastText(), /répond encore/);
  assert.equal(app.json("state.courses.length"), 1);
  app.control.chatStreams[0].event("delta", { text: "Voilà." });
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  await sending;
});

test("the message does not go to the model when it could not be saved", async () => {
  const app = await bootApp();
  app.control.failPosts = true;
  const reply = await app.run("sendMessage('Bonjour')");
  assert.equal(app.control.chatStreams.length, 0, "the model is not called");
  assert.equal(reply.error, true);
  assert.match(reply.content, /pas parti vers Kenobi/);
  assert.match(app.node("save-status").textContent, /Échec/);

  app.control.failPosts = false;
  app.run(`retryMessage(${JSON.stringify(reply.id)})`);
  await answer(app, "Bonjour à toi.");
  assert.equal(app.control.chatStreams.length, 1, "retrying sends it");
});

test("a course of one lesson says « 1 leçon », in the sidebar and in the plan", async () => {
  const server = createServer();
  addCourse(server, "mini", { modules: [{ id: "m1", title: "Module un", description: "", lessons: [
    { id: "l1", title: "Seule leçon", duration: 5, status: "todo" }] }] });
  const app = await bootApp({ server });
  const sidebar = () => app.node("course-list").innerHTML;
  assert.match(sidebar(), /0\/1 leçon</, "the course of one lesson is in the singular");
  assert.match(sidebar(), /\d+\/\d+ leçons</, "a longer course keeps the plural");
  app.run("switchCourse('mini')");
  assert.match(app.html(), /0 sur 1 leçon</);
  assert.match(app.html(), /<span>1 leçon · 1 module<\/span>/);
});

test("blocks of a reply go to the course that owns the session, not the one on screen", async () => {
  const server = createServer();
  addCourse(server, "cours-b", { tools: { terminal: false } });
  const app = await bootApp({ server });
  const sending = app.run("sendMessage('Salut')");
  await settle();
  app.control.chatStreams[0].event("delta", { text: "Bien noté.\n\n```kenobi-memoire\nretenir: Fait propre au cours A\n```" });
  app.run("switchCourse('cours-b')");
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  await sending;
  assert.deepEqual(app.json("state.courses.map((item) => [item.id, item.memory.facts || []])"), [
    ["python", ["Fait propre au cours A"]],
    ["cours-b", []]
  ]);
});

test("a memory that cannot be read shows the error with a retry, never the loading line", async () => {
  const app = await bootApp();
  app.control.memory = { status: 404, body: "MEMORY.md introuvable pour ce cours." };
  app.run("setView('memory')");
  await settle();
  assert.match(app.html(), /pas encore disponible/);
  assert.match(app.html(), /data-action="retry-memory"/);
  assert.doesNotMatch(app.html(), /Lecture du document/);

  app.control.memory = { status: 200, body: "# Mémoire\n\nTexte de la mémoire." };
  app.run("handleAction({ dataset: { action: 'retry-memory' } })");
  assert.match(app.html(), /Lecture du document/, "loading again while the retry runs");
  await settle();
  assert.match(app.html(), /Texte de la mémoire/);
  assert.doesNotMatch(app.html(), /retry-memory|data-action="copy-memory" disabled/);

  app.control.memory = { status: 500, body: "Disque illisible." };
  app.run("setView('memory')");
  await settle();
  assert.match(app.html(), /Disque illisible/);
  app.control.memoryFails = true;
  app.run("handleAction({ dataset: { action: 'retry-memory' } })");
  await settle();
  assert.match(app.html(), /Pas de réponse/);
  assert.doesNotMatch(app.html(), /fetch/i, "the browser's own English is not shown");
});

test("a memory answer that comes after a change of course is dropped", async () => {
  const server = createServer();
  addCourse(server, "cours-b");
  const app = await bootApp({ server });
  app.control.memoryHeld = [];
  app.control.memory = { status: 200, body: "# Mémoire du cours python" };
  app.run("setView('memory')");
  app.run("switchCourse('cours-b')");
  app.control.memory = { status: 200, body: "# Mémoire du cours B" };
  app.run("setView('memory')");
  await settle();
  assert.equal(app.control.memoryHeld.length, 2);
  app.control.memoryHeld[0].release();
  await settle();
  assert.equal(app.run("memoryText"), "", "the old course's memory is not shown for the new one");
  assert.doesNotMatch(app.html(), /cours python/);
  app.control.memoryHeld[1].release();
  await settle();
  assert.match(app.html(), /Mémoire du cours B/);
});

test("« Copier » of the memory gives feedback and keeps its resting label", async () => {
  const copied = [];
  const app = await bootApp({ globals: { navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } } } });
  app.run("memoryText = '# Mémoire'");
  assert.match(app.run("renderMemory()"), /data-action="copy-memory"[^>]*><svg[^>]*>.*?<\/svg><span>Copier<\/span>/);
  app.run("globalThis.__label = { textContent: 'Copier', dataset: {} }; globalThis.__button = { querySelector: () => __label }");
  await app.run("copyText('# Mémoire', __button)");
  assert.deepEqual(copied, ["# Mémoire"]);
  assert.equal(app.run("__label.textContent"), "Copié");
  await sleep(40);
  await app.run("copyText('# Mémoire', __button)");
  await sleep(300);
  assert.equal(app.run("__label.textContent"), "Copier", "two quick clicks do not freeze « Copié »");
});

test("storage texts name the place of the version in use", async () => {
  const texts = {};
  for (const backend of ["server", "browser", "cloud"]) {
    const asked = [];
    const server = createServer();
    addCourse(server, "cours-b");
    const app = await bootApp({ backend, server, globals: { KenobiSettings: settingsStub(asked) } });
    await app.run("deleteCourse('cours-b')");
    texts[backend] = { memory: app.run("memoryNote('python')"), confirm: asked[0].text, toast: app.toastText() };
  }
  assert.match(texts.server.memory, /data\/runtime\/python\/MEMORY\.md/);
  assert.match(texts.server.confirm, /data\/runtime\/corbeille\//);
  assert.doesNotMatch(texts.browser.memory + texts.browser.confirm + texts.browser.toast, /data\/runtime/);
  assert.match(texts.browser.memory, /dans ce navigateur/);
  assert.match(texts.browser.confirm, /dans ce navigateur.*20 derniers cours.*sauvegarde exportée/);
  assert.match(texts.browser.toast, /ce navigateur/);
  assert.doesNotMatch(texts.cloud.memory + texts.cloud.confirm, /data\/runtime/);
});

const moduleTag = (html, key) => html.match(new RegExp(`<details[^>]*data-module="${key}"[^>]*>`))[0];
const unfold = (app, key, current, open) => app.node("main-content").dispatchEvent({
  type: "toggle", target: { dataset: { module: key, current: current ? "1" : "0" }, open }
});

test("a module folded or unfolded by hand keeps its state when a lesson is ticked", async () => {
  const app = await bootApp();
  app.run("setView('overview')");
  assert.doesNotMatch(moduleTag(app.html(), "python\\/data-structures"), /\sopen/);
  assert.match(moduleTag(app.html(), "python\\/functions"), /\sopen/, "the module of the next lesson starts open");

  unfold(app, "python/data-structures", false, true);
  unfold(app, "python/functions", true, false);
  app.run("toggleLesson('lists')");
  assert.match(moduleTag(app.html(), "python\\/data-structures"), /\sopen/, "unfolded by hand: still open");
  assert.doesNotMatch(moduleTag(app.html(), "python\\/functions"), /\sopen/, "folded by hand: still folded");
  assert.doesNotMatch(moduleTag(app.html(), "python\\/foundations"), /\sopen/);
  assert.equal(
    app.realm.focused,
    app.node("main-content").querySelector('[data-action="toggle-lesson"][data-lesson-id="lists"]'),
    "the focus stays on the box that was ticked"
  );

  unfold(app, "python/data-structures", false, false);
  app.run("render()");
  assert.doesNotMatch(moduleTag(app.html(), "python\\/data-structures"), /\sopen/, "folded again by hand");
});

test("a lesson ticked in the plan closes its session in progress, and a slip undone at once gives it back", async () => {
  const app = await bootApp();
  const session = () => app.json("course().sessions.find((item) => item.id === 'session-functions-1')");
  app.run("setView('overview'); toggleLesson('functions-write')");
  assert.equal(session().status, "completed");
  assert.ok(session().validatedAt);
  assert.match(app.toastText(), /séance en cours est close/);
  assert.equal(app.json("C.resumePoint(state).session"), null, "« Reprendre » leads to the next lesson");
  assert.equal(app.json("C.resumePoint(state).lesson.id"), "functions-return");
  app.run("openSession('session-functions-1')");
  assert.match(app.node("topbar-sub").textContent, /^Leçon validée/);

  app.run("setView('overview'); toggleLesson('functions-write')");
  assert.equal(session().status, "active", "the box was ticked by mistake");
  assert.equal(session().validatedAt, undefined);
  assert.equal(app.json("C.resumePoint(state).session.id"), "session-functions-1");
  await app.run("saveQueue");
  assert.equal(app.server.state.courses[0].sessions[0].status, "active");

  // Ticked again, and another lesson started since: the slip is old, the session stays closed.
  app.run("toggleLesson('functions-write'); startLesson('functions-return'); toggleLesson('functions-write')");
  assert.equal(session().status, "completed");
  assert.equal(app.json("course().sessions.filter((item) => item.status === 'active').length"), 1);
});

test("a module choice belongs to its course", async () => {
  const server = createServer();
  addCourse(server, "cours-b");
  const app = await bootApp({ server });
  app.run("setView('overview')");
  unfold(app, "python/data-structures", false, true);
  app.run("switchCourse('cours-b')");
  assert.doesNotMatch(moduleTag(app.html(), "cours-b\\/data-structures"), /\sopen/);
});

async function twoTabs({ withSettings = true } = {}) {
  const server = createServer();
  addCourse(server, "cours-b");
  const globals = withSettings ? { KenobiSettings: settingsStub() } : {};
  return { server, tabA: await bootApp({ server, globals }), tabB: await bootApp({ server }) };
}
const courseIds = (app) => app.json("state.courses.map((item) => item.id)");

test("a course deleted in one tab leaves the other tab and is not saved back", async () => {
  const { server, tabA, tabB } = await twoTabs();
  await tabA.run("deleteCourse('cours-b')");
  assert.deepEqual(server.state.courses.map((item) => item.id), ["python"]);

  await tabB.run("checkRemoteState()");
  assert.deepEqual(courseIds(tabB), ["python"]);
  assert.match(tabB.toastText(), /supprimé ailleurs/);
  await tabB.run("persist()");
  assert.deepEqual(server.state.courses.map((item) => item.id), ["python"], "the course does not come back");
  assert.deepEqual(server.trash, ["cours-b"], "and the server trashed it only once");
});

test("a save from a tab that still shows a deleted course does not bring it back", async () => {
  const { server, tabA, tabB } = await twoTabs();
  await tabA.run("deleteCourse('cours-b')");
  await tabB.run("persist()");
  assert.deepEqual(server.state.courses.map((item) => item.id), ["python"]);
  assert.deepEqual(courseIds(tabB), ["python"]);
});

test("the course on screen deleted elsewhere gives way to the next one", async () => {
  const { tabA, tabB } = await twoTabs();
  await tabB.run("switchCourse('cours-b')");
  await tabB.run("persist()");
  await tabA.run("checkRemoteState()");
  await tabA.run("deleteCourse('cours-b')");
  await tabB.run("checkRemoteState()");
  assert.deepEqual(courseIds(tabB), ["python"]);
  assert.equal(tabB.run("state.activeCourseId"), "python");
  assert.equal(tabB.run("currentView"), "overview");
});

test("a course added here and not saved yet survives the merge of a newer state", async () => {
  const { server, tabA, tabB } = await twoTabs();
  await tabA.run("persist()");
  tabB.run("state.courses.push({ ...JSON.parse(JSON.stringify(state.courses[0])), id: 'cours-c' })");
  await tabB.run("checkRemoteState()");
  assert.deepEqual(courseIds(tabB), ["python", "cours-b", "cours-c"]);
  await tabB.run("persist()");
  assert.deepEqual(server.state.courses.map((item) => item.id), ["python", "cours-b", "cours-c"]);
});

// What the other tab does while this one stays open: a lesson validated, and Kenobi's reading of it in the memory.
const VALIDATE_ELSEWHERE = `(() => {
  const session = course().sessions.find((item) => item.id === "session-functions-1");
  C.completeLesson(course(), session);
  C.recordJournal(course(), session);
  C.upsertSkill(course().memory, { name: "return", level: "solide", note: "du premier coup" }, { today: "2026-12-30" });
  course().memory.profile = ["Profil relu."];
})()`;
const progressOf = (state) => {
  const [python] = state.courses;
  const lesson = python.modules.flatMap((module) => module.lessons).find((item) => item.id === "functions-write");
  return {
    lesson: lesson.status, profile: python.memory.profile, journal: python.memory.journal.map((entry) => entry.id),
    skill: python.memory.skills.find((item) => item.name === "return")?.level
  };
};
const VALIDATED = { lesson: "done", profile: ["Profil relu."], journal: ["loops", "functions-write"], skill: "solide" };

test("a lesson validated in another tab is never undone by this one, whichever way it saves", async () => {
  // 1. A message came with the validation: the tab merges it and saves at once.
  const first = await twoTabs();
  first.tabB.run(VALIDATE_ELSEWHERE);
  first.tabB.run("course().sessions[0].messages.push({ id: 'm-b', role: 'user', createdAt: '2026-12-30T10:00:00.000Z', content: 'Depuis B' })");
  await first.tabB.run("persist()");
  await first.tabA.run("checkRemoteState()");
  await first.tabA.run("saveQueue");
  assert.deepEqual(progressOf(first.server.state), VALIDATED);
  assert.match(first.tabA.toastText(), /message est arrivé d’ailleurs/);

  // 2. Nothing but the validation: the tab reads it, then saves something of its own.
  const second = await twoTabs();
  second.tabB.run(VALIDATE_ELSEWHERE);
  await second.tabB.run("persist()");
  second.tabA.run("setView('overview')");
  await second.tabA.run("checkRemoteState()");
  assert.match(second.tabA.html(), /Rouvrir la leçon Écrire une fonction/, "the plan on screen shows the lesson validated");
  second.tabA.run("course().memory.nextFocus = 'Depuis A.'");
  await second.tabA.run("persist()");
  assert.deepEqual(progressOf(second.server.state), VALIDATED);
  assert.equal(second.server.state.courses[0].memory.nextFocus, "Depuis A.");

  // 3. The tab saves without having read anything: the save is refused, merged, then sent again.
  const third = await twoTabs();
  third.tabB.run(VALIDATE_ELSEWHERE);
  await third.tabB.run("persist()");
  third.tabA.run("course().memory.nextFocus = 'Depuis A.'");
  assert.equal(await third.tabA.run("persist()"), true);
  assert.deepEqual(progressOf(third.server.state), VALIDATED);
  assert.equal(third.server.state.courses[0].memory.nextFocus, "Depuis A.");
  assert.deepEqual(progressOf(third.tabA.json("state")), VALIDATED, "and the tab shows what it saved");
});

test("a reply being written survives what another tab saves meanwhile", async () => {
  const { server, tabA, tabB } = await twoTabs();
  const sending = tabA.run("sendMessage('Une question')");
  await settle();
  tabA.control.chatStreams[0].event("delta", { text: "Le début" });
  tabB.run(VALIDATE_ELSEWHERE);
  await tabB.run("persist()");
  await tabA.run("checkRemoteState()");
  tabA.control.chatStreams[0].event("delta", { text: " et la fin." });
  tabA.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  tabA.control.chatStreams[0].end();
  assert.equal((await sending).content, "Le début et la fin.");
  await tabA.run("saveQueue");
  const messages = server.state.courses[0].sessions[0].messages;
  assert.deepEqual(messages.slice(-2).map((item) => [item.role, item.content]), [["user", "Une question"], ["tutor", "Le début et la fin."]]);
  assert.deepEqual(progressOf(server.state), VALIDATED);
});

test("a course deleted here, then imported again in another tab, shows up here", async () => {
  const { server, tabA, tabB } = await twoTabs();
  await tabA.run("deleteCourse('cours-b')");
  await tabB.run("checkRemoteState()");
  tabB.run("addCourse({ ...JSON.parse(JSON.stringify(state.courses[0])), id: 'cours-b', title: 'Cours B', sessions: [] })");
  await tabB.run("saveQueue");
  await tabA.run("checkRemoteState()");
  assert.deepEqual(courseIds(tabA), ["python", "cours-b"]);
  assert.match(tabA.toastText(), /Un cours a été ajouté ailleurs/);
  await tabA.run("persist()");
  assert.deepEqual(server.state.courses.map((item) => item.id), ["python", "cours-b"]);
});

test("the answer to a check never arrives behind a save of this page", async () => {
  const { server, tabA, tabB } = await twoTabs();
  tabB.run(VALIDATE_ELSEWHERE);
  await tabB.run("persist()");
  const check = tabA.run("checkRemoteState()");
  tabA.run("course().memory.nextFocus = 'Depuis A.'; persist()");
  await check;
  await tabA.run("saveQueue");
  assert.equal(tabA.json("course().memory.nextFocus"), "Depuis A.", "an older answer does not undo what was just saved");
  assert.equal(server.state.courses[0].memory.nextFocus, "Depuis A.");
  assert.deepEqual(progressOf(server.state), VALIDATED);
});

test("a save that gets no answer fails after a delay and the next one goes through", async () => {
  const app = await bootApp();
  app.control.holdPosts = true;
  assert.equal(await app.run("persist()"), false);
  assert.match(app.node("save-status").textContent, /Échec/);
  assert.match(app.toastText(), /Pas de réponse/);

  app.control.holdPosts = false;
  assert.equal(await app.run("persist()"), true);
  assert.equal(app.node("save-status").textContent, "Enregistré localement");
  assert.equal(app.count("POST api/state"), 3, "the startup save, the one that hung, the one that went through");
});

const savedTick = (app) => app.server.state.courses[0].modules.flatMap((module) => module.lessons).find((item) => item.id === "lists").status;

test("a save that failed is tried again on its own, less and less often, and says it once", { timeout: 10000 }, async () => {
  // A thousand times faster than the page thinks; the delays it asks for before each new try are kept.
  const delays = [];
  const app = await bootApp({ globals: { setTimeout: (fn, ms, ...args) => {
    if (fn.name === "save") delays.push(ms);
    return quiet(setTimeout(fn, ms / 1000, ...args));
  } } });
  app.control.failPosts = true;
  app.run("toggleLesson('lists')");
  await settle();
  assert.match(app.toastText(), /non enregistrée\s: Disque plein\. Kenobi réessaie aussi tout seul\./);
  app.run("toast.querySelector('span').textContent = ''");
  while (delays.length < 5) await sleep(5);
  assert.deepEqual(delays.slice(0, 5), [5000, 10000, 20000, 30000, 30000]);
  assert.equal(app.toastText(), "", "one message, not one per try");
  assert.match(app.node("save-status").textContent, /Échec/, "the bar keeps saying it");

  app.control.failPosts = false;
  while (app.run("hasUnsaved()")) await sleep(5);
  assert.equal(savedTick(app), "done", "the change is saved without a gesture");
  assert.equal(app.node("save-status").textContent, "Enregistré localement");
  const [sent, asked] = [app.count("POST api/state"), delays.length];
  await sleep(80);
  assert.deepEqual([app.count("POST api/state"), delays.length], [sent, asked], "and nothing more is sent");
});

test("what is undone after a save whose answer was lost stays undone", async () => {
  for (const times of [1, 2]) {
    const app = await bootApp();
    app.control.loseAnswers = true;
    for (let index = 0; index < times; index += 1) {
      app.run(index ? "course().memory.nextFocus = 'Autre chose.'; persist()" : "toggleLesson('lists')");
      await settle();
    }
    assert.equal(savedTick(app), "done", "the server has it, the page does not know");
    app.control.loseAnswers = false;
    app.run("toggleLesson('lists')");
    await app.run("saveQueue");
    assert.equal(savedTick(app), "todo", `after ${times} lost answers`);
    assert.equal(app.json("C.getLesson(course(), 'lists').status"), "todo");
  }
});

test("a change made while the lost answer is still awaited does not hide which version was saved", async () => {
  const app = await bootApp();
  // The save goes through at once, its answer takes for ever: the page gives up after the limit of a request.
  app.control.holdPosts = true;
  app.run("toggleLesson('lists')");
  await settle();
  const { state } = app.server;
  app.run("globalThis.sentState = snapshotState()");
  Object.assign(app.server, { state: JSON.parse(app.run("sentState")), tag: app.server.tag + 1 });
  assert.notEqual(app.server.state, state);
  app.control.holdPosts = false;
  await sleep(20);
  app.run("toggleLesson('lists')");
  await app.run("saveQueue");
  assert.equal(savedTick(app), "todo");
});

test("coming back to the page or online saves at once what is not saved yet", async () => {
  for (const back of ["window.dispatchEvent({ type: 'online' })", "window.dispatchEvent({ type: 'focus' })", "document.dispatchEvent({ type: 'visibilitychange' })"]) {
    const app = await bootApp();
    app.control.offlinePosts = true;
    app.run("toggleLesson('lists')");
    await settle();
    assert.equal(savedTick(app), "todo");
    app.control.offlinePosts = false;
    app.run(back);
    await settle();
    assert.equal(savedTick(app), "done", back);
  }
});

test("leaving the page asks for a confirmation only while something is not saved", async () => {
  const app = await bootApp();
  const leave = () => app.run("window.dispatchEvent({ type: 'beforeunload' })");
  assert.equal(leave(), true, "everything is saved");
  app.control.failPosts = true;
  app.run("toggleLesson('lists')");
  assert.equal(leave(), false, "a save in progress is not saved yet");
  await settle();
  assert.equal(leave(), false, "nor is a save that failed");
  app.control.failPosts = false;
  await app.run("persist()");
  assert.equal(leave(), true);
});

test("a state refused as it is says what to do and is not sent again and again", async () => {
  const app = await bootApp();
  app.control.refusePosts = { status: 413, error: "Ton parcours est trop lourd : supprime un cours." };
  assert.equal(await app.run("persist()"), false);
  assert.match(app.toastText(), /non enregistrée\s: Ton parcours est trop lourd : supprime un cours\.$/, "the words of the server, no promise to try again");
  const sent = app.count("POST api/state");
  await sleep(400);
  assert.equal(app.count("POST api/state"), sent);
  assert.equal(app.run("window.dispatchEvent({ type: 'beforeunload' })"), false, "it is still not saved");

  app.control.refusePosts = { status: 413 };
  await app.run("persist()");
  assert.match(app.toastText(), /trop lourd pour être enregistré.*supprime un cours/, "a proxy that answers without a word");
  app.control.refusePosts = null;
  assert.equal(await app.run("persist()"), true);
});

test("changes made while a save is on its way go together in the next one", async () => {
  const app = await bootApp();
  app.control.holdPosts = true;
  const first = app.run("persist()");
  await settle();
  const last = app.run("(() => { persist(); toggleLesson('lists'); return persist(); })()");
  app.control.holdPosts = false;
  const before = app.count("POST api/state");
  assert.equal(await first, false, "the held one gives up");
  assert.equal(await last, true);
  assert.equal(app.count("POST api/state") - before, 1);
  assert.equal(savedTick(app), "done");
});

test("a large state gets the time it needs to travel, when it is sent and when it is read", async () => {
  const delays = [];
  const recorded = (fn, ms, ...args) => {
    if (ms >= 10000) delays.push(ms);
    return setTimeout(fn, ms >= 10000 ? 250 : ms >= 1500 ? 150 : ms, ...args);
  };
  const app = await bootApp({ globals: { setTimeout: recorded } });
  const base = 20000;
  const forBytes = (bytes) => base + Math.ceil(bytes / (32 * 1024)) * 1000;
  const during = async (code) => {
    delays.length = 0;
    await app.run(code);
    return delays.slice();
  };

  const small = await during("persist()");
  assert.deepEqual(small, [forBytes(app.run("snapshotState().length")), base], "the state sent, then a short answer");
  app.run("state.courses[0].padding = 'x'.repeat(40 * 32 * 1024)");
  const large = await during("persist()");
  assert.deepEqual(large, [forBytes(app.run("snapshotState().length")), base]);
  assert.ok(large[0] >= small[0] + 40000, "one more second for every 32 KiB sent");

  app.control.stateLength = 64 * 32 * 1024;
  assert.deepEqual(await during("fetchState()"), [base, base + 64000], "the answer that starts gets the time its size needs");
});

test("a save the browser cannot send says so in French, and a bare HTTP failure gives no status code", async () => {
  const app = await bootApp();
  app.control.offlinePosts = true;
  assert.equal(await app.run("persist()"), false);
  assert.match(app.toastText(), /non enregistrée : Pas de réponse : vérifie ta connexion/);
  assert.doesNotMatch(app.toastText(), /fetch/i);
  assert.doesNotMatch(app.node("save-status").title, /fetch/i, "nor the tooltip of the status");

  app.control.offlinePosts = false;
  app.control.htmlPosts = true;
  assert.equal(await app.run("persist()"), false);
  assert.match(app.toastText(), /Le serveur n’a pas répondu correctement/);
  assert.doesNotMatch(app.toastText(), /502|HTTP/);
});

test("a reply that cannot start says it in French, in the bubble and in the toast", async () => {
  const app = await bootApp();
  app.control.chatOffline = true;
  await app.run("sendMessage('Explique-moi les boucles')");
  await settle();
  const last = app.run("activeSession().messages.at(-1).content");
  assert.match(last, /^Kenobi n’a pas pu répondre : Pas de réponse : vérifie ta connexion/);
  assert.doesNotMatch(last, /fetch/i);
  assert.doesNotMatch(app.toastText(), /fetch/i);
});

test("the opening failure names the storage in the web version, the server elsewhere, and shows no browser text", async () => {
  const web = await bootApp({ backend: "browser", control: { stateFails: true } });
  assert.equal(web.node("save-status").textContent, "Stockage indisponible");
  assert.match(web.html(), /Impossible d’ouvrir Kenobi/);
  assert.match(web.html(), /Pas de réponse : vérifie ta connexion, puis réessaie\. Recharge la page/);
  assert.doesNotMatch(web.html(), /fetch/i);
  await assert.rejects(bootApp({ control: { stateFails: true } }), /Serveur indisponible/);
});

test("a copy the browser refuses tells what to do, not what the browser said", async () => {
  const refuse = async () => { throw new DOMException("Write permission denied.", "NotAllowedError"); };
  const app = await bootApp({ globals: { navigator: { clipboard: { writeText: refuse } } } });
  await app.run("copyText('texte', null)");
  assert.match(app.toastText(), /^Impossible de copier automatiquement : sélectionne le texte, puis copie-le à la main\.$/);
});

test("the check for a newer state does not wait for ever behind a hung save", async () => {
  const app = await bootApp();
  app.control.holdPosts = true;
  app.run("persist()");
  const check = app.run("checkRemoteState()");
  await sleep(400);
  await check;
  assert.equal(app.run("checkingRemote"), false);
  assert.equal(app.count("GET api/state/tag"), 1, "the check went on once the save gave up");
});

// A message of Kenobi in the first session of a course, drawn the way the conversation does.
function tutorMessage(app, content, courseId) {
  if (courseId) app.run(`switchCourse(${JSON.stringify(courseId)}); newSession();`);
  return app.run(`(() => {
    const session = activeSession();
    const message = { id: "message-test", role: "tutor", createdAt: new Date().toISOString(), content: ${JSON.stringify(content)} };
    session.messages.push(message);
    return renderMessage(message, session);
  })()`);
}
const EXERCISE = "Essaie.\n\n```kenobi-exercice\nattendu: afficher bonjour\n```";
const phone = (query) => query === "(max-width: 760px)";

test("a command-line exercise offers the terminal buttons where a terminal exists", async () => {
  const server = createServer();
  addCourse(server, "ligne", { tools: { terminal: true, language: "shell" } });
  const desktop = await bootApp({ server, globals: { KenobiTerminal: terminalStub() } });
  const html = tutorMessage(desktop, EXERCISE, "ligne");
  assert.match(html, /data-action="open-terminal"/);
  assert.match(html, /Montrer à Kenobi/);
  assert.doesNotMatch(html, /data-action="check-task"/);
});

test("only explicit sharing sends command activity, never an ordinary question", async () => {
  const server = createServer();
  addCourse(server, "git", { tools: { terminal: true, language: "shell" } });
  const activity = { cwd: "~/Kenobi/demo", commands: [
    { cmd: "git init", exit: 0, output: "Initialized empty Git repository", cwd: "~/Kenobi/demo" },
    { cmd: "git status --short", exit: 0, output: "", cwd: "~/Kenobi/demo" }
  ] };
  let acknowledged = 0;
  let share;
  const app = await bootApp({ server, globals: { KenobiTerminal: terminalStub({
    init({ onShow }) { share = onShow; },
    acknowledgeShellActivity: () => { acknowledged += 1; }
  }) } });
  tutorMessage(app, EXERCISE, "git");
  assert.equal(app.run("renderAttachments(activeSession())"), "");
  const question = app.run(`sendMessage("Pourquoi rien ne s’affiche ?")`);
  await answer(app, "C’est normal ici.");
  await question;
  const check = share({ activity });
  await answer(app, "```kenobi-verdict\nresultat: reussi\n```\nBien joué.", { index: 1 });
  await check;
  const sent = app.json("activeSession().messages.filter(message => message.role === 'user')");
  assert.equal(sent.at(-2).content, "Pourquoi rien ne s’affiche ?");
  assert.match(sent.at(-1).content, /tentative n° 1[\s\S]*git init[\s\S]*git status --short/);
  assert.doesNotMatch(sent.at(-1).content, /old unrelated viewport|exercice\.sh/);
  assert.equal(sent.at(-1).attempt, 1);
  assert.equal(acknowledged, 1);
});

test("no terminal buttons on a phone, where the drawer is hidden: the card says where to do it", async () => {
  const server = createServer();
  addCourse(server, "ligne", { tools: { terminal: true, language: "shell" } });
  const app = await bootApp({ server, matches: phone, globals: { KenobiTerminal: terminalStub() } });
  const lineCard = tutorMessage(app, EXERCISE, "ligne");
  assert.doesNotMatch(lineCard, /data-action="(open-terminal|check-task)"/);
  assert.match(lineCard, /sur ordinateur/);
  const runCard = tutorMessage(app, EXERCISE, "python");
  assert.doesNotMatch(runCard, /data-action="open-editor"/);
  assert.match(runCard, /sur ordinateur/);
});

// A backup file can hold anything: every value of the state ends with markup, the ones that should be numbers included.
const MARKUP = "\"'><img src=x onerror=alert(1)>";
const poisoned = (value) => Array.isArray(value) ? value.map(poisoned)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "role" ? item : poisoned(item)]))
  : typeof value === "string" || typeof value === "number" ? `${value}${MARKUP}` : value;

test("nothing of the saved state reaches the page as markup", async () => {
  const at = "2026-12-30T10:00:00.000Z";
  const said = (id, role, extra) => ({ id, role, createdAt: at, content: `Message ${id}`, ...extra });
  const server = createServer();
  const [python] = server.state.courses;
  python.goals = ["Écrire un programme"];
  python.memory.recalls = [{ id: "recall-1", number: 1, items: python.memory.skills.slice(0, 3).map((skill) => skill.name), attempts: 1, triedAt: "2026-12-29", status: "todo" }];
  python.sessions[0].messages = [
    said("run", "user", { reason: "exercise", run: { cmd: "python3 a.py", file: "a.py", lesson: "functions-write", status: "error", errorType: "NameError", errorLine: 3, errorMessage: "x", exit: 1, attempt: 1 } }),
    said("check", "user", { attempt: 2 }),
    said("files", "user", { text: "Regarde", files: [{ name: "a.py", lines: 3, chars: 12 }] }),
    said("quiz", "tutor", { content: "Quoi ?\n\n```kenobi-qcm\nquestion: Quoi ?\nchoix: a\nchoix: b\nreponse: 1\nexplication: ainsi\n```" }),
    said("picked", "user", { qcm: { messageId: `quiz${MARKUP}`, choice: "a", correct: true } }),
    said("cut", "tutor", { error: true, failure: "Coupée." }),
    said("blocks", "tutor", { elapsed: 2, firstToken: 1, content: "Voilà.\n\n```kenobi-lecon\nobjectif: Boucler\ncritere: Sans aide\n```\n\n```kenobi-exercice\nfichier: b.py\nattendu: 3\n```\n\n```kenobi-memoire\nretenir: Un fait\n```\n\n```kenobi-bilan\nstatut: acquise\nacquis: Boucler\nprochaine_etape: Lire\n```" })
  ];
  const poison = poisoned(server.state);
  // Whole sessions are told apart by these words.
  poison.courses[0].sessions.forEach((session, index) => { session.status = index ? "completed" : "active"; });
  poison.courses[0].memory.recalls[0].status = "todo";
  poison.courses[0].memory.skills.forEach((skill) => { skill.level = "fragile"; });
  const app = await bootApp({ server: createServer(poison), landing: "home", globals: { KenobiTerminal: terminalStub() } });
  app.run("activeSessionId = course().sessions[0].id");
  for (const view of ["home", "recalls", "overview", "sessions", "memory", "chat"]) {
    app.run(`setView("${view}")`);
    const drawn = `${app.html()}${app.node("context-panel").innerHTML}${app.node("course-list").innerHTML}`;
    assert.doesNotMatch(drawn, /<img src=x/, view);
  }
  assert.match(app.html(), /data-action="goto-line"/, "the link to the line of the error is drawn");
  assert.match(app.html(), /Vérification n° 2&quot;/);
});

test("drawing a conversation reads each message a few times, however long it is", async () => {
  const app = await bootApp();
  const readsOf = (count) => {
    // Each exchange brings an instruction, an attempt, a verdict and a QCM: all that asks about the rest of the session.
    let reads = 0;
    const content = "```kenobi-verdict\nresultat: pas-encore\n```\nEncore.\n\n```kenobi-exercice\nattendu: N\n```\n\n```kenobi-qcm\nchoix: a\nchoix: b\nreponse: 1\n```";
    app.realm.sandbox.long = Array.from({ length: count }, (_, index) => {
      const base = { id: `m${index}`, createdAt: "2026-12-30T10:00:00.000Z", role: index % 2 ? "tutor" : "user", ...(index % 2 ? {} : { attempt: 1 }) };
      return Object.defineProperty(base, "content", { enumerable: true, get() { reads += 1; return index % 2 ? content.replace("N", `résultat ${index}`) : "Voilà"; } });
    });
    app.run("activeSession().messages = long; render()");
    reads = 0;
    app.run("render()");
    return reads / count;
  };
  const [short, long] = [readsOf(40), readsOf(400)];
  assert.ok(long < 6, `${long.toFixed(1)} readings of each message`);
  assert.ok(long <= short * 1.2, `${short.toFixed(1)}, then ${long.toFixed(1)} in a session ten times longer`);
});

test("growing past the phone width redraws the exercise cards, not the whole page", async () => {
  const listeners = [];
  const narrow = { matches: true };
  const app = await bootApp({ globals: { KenobiTerminal: terminalStub(), matchMedia: (query) => ({
    get matches() { return query === "(max-width: 760px)" && narrow.matches; },
    addEventListener: (type, fn) => { if (query === "(max-width: 760px)") listeners.push(fn); }, removeEventListener() {}
  }) } });
  tutorMessage(app, EXERCISE, "python");
  app.run("render()");
  assert.match(app.html(), /sur ordinateur/);
  const node = app.node("main-content").querySelector('[data-message-id="message-test"]');
  app.run("globalThis.renders = 0; { const whole = render; render = () => { renders += 1; whole(); }; }");
  narrow.matches = false;
  for (const listener of listeners) listener();
  assert.match(node.outerHTML, /data-action="open-editor"/, "the card offers the editor again");
  assert.equal(app.run("renders"), 0);
});

test("no terminal buttons for a course without terminal", async () => {
  const server = createServer();
  addCourse(server, "theorie", { tools: { terminal: false } });
  const app = await bootApp({ server, globals: { KenobiTerminal: terminalStub() } });
  const html = tutorMessage(app, EXERCISE, "theorie");
  assert.doesNotMatch(html, /data-action="(open-terminal|check-task|open-editor)"/);
  assert.match(html, /dans la discussion/);
});

test("« Valider la leçon » stays on the bilan after another session is opened", async () => {
  const app = await bootApp();
  const bilan = "Bien joué.\n\n```kenobi-bilan\nstatut: acquise\nacquis: Écrire une fonction\n```";
  const first = tutorMessage(app, bilan);
  const sessionId = app.run("activeSessionId");
  assert.match(first, /data-action="validate-lesson"/);
  assert.match(first, new RegExp(`data-session-id="${sessionId}"`));

  app.run("newSession()");
  const old = app.run(`renderMessage(course().sessions.find((item) => item.id === ${JSON.stringify(sessionId)}).messages.at(-1), course().sessions.find((item) => item.id === ${JSON.stringify(sessionId)}))`);
  assert.equal(app.json(`course().sessions.find((item) => item.id === ${JSON.stringify(sessionId)}).status`), "completed");
  assert.match(old, /data-action="validate-lesson"/, "the closed session keeps the button");

  app.run(`handleAction({ dataset: { action: 'validate-lesson', messageId: 'message-test', sessionId: ${JSON.stringify(sessionId)} } })`);
  assert.equal(app.json("C.getLesson(course(), 'functions-write').status"), "done");
  assert.ok(app.json(`course().sessions.find((item) => item.id === ${JSON.stringify(sessionId)}).validatedAt`));
  assert.match(app.toastText(), /Leçon validée/);
});

test("a validated lesson is read again by Kenobi, and his reading goes to the memory, not to the session", async () => {
  const app = await bootApp();
  tutorMessage(app, "Bien joué.\n\n```kenobi-bilan\nstatut: acquise\nacquis: Écrire une fonction\n```");
  const sessionId = app.run("activeSessionId");
  const session = `course().sessions.find((item) => item.id === ${JSON.stringify(sessionId)})`;
  const count = app.json(`${session}.messages.length`);
  app.run(`handleAction({ dataset: { action: 'validate-lesson', messageId: 'message-test', sessionId: ${JSON.stringify(sessionId)} } })`);
  await settle();
  assert.equal(app.control.chatStreams.length, 1);
  const stream = app.control.chatStreams[0];
  assert.equal(stream.body.purpose, "memory");
  assert.equal(stream.body.sessionId, sessionId);
  assert.match(stream.body.message, /la leçon « Écrire une fonction » vient d'être validée/);
  assert.match(stream.body.message, /un seul bloc kenobi-memoire/);
  stream.event("delta", { text: "```kenobi-memoire\njournal: Fonction écrite seul.\nprofil: Avance par petits pas.\n"
    + "competence: écrire une fonction qui renvoie | solide | du premier coup\ncompetence: return | fragile | l'oublie\n```" });
  stream.event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  stream.end();
  await settle();
  const memory = app.json("course().memory");
  assert.deepEqual(memory.profile, ["Avance par petits pas."]);
  assert.deepEqual(memory.skills.slice(0, 2).map((skill) => [skill.name, skill.level, skill.note]),
    [["return", "fragile", "l'oublie"], ["écrire une fonction qui renvoie", "solide", "du premier coup"]]);
  assert.deepEqual(memory.journal.at(-1), { id: "functions-write", title: "Écrire une fonction", date: app.run("C.localDate()"), note: "Fonction écrite seul." });
  assert.equal(app.json(`${session}.messages.length`), count, "the reading is not a message of the session");
  assert.match(app.toastText(), /Mémoire mise à jour.*2 notions à jour, profil refait/);
  assert.deepEqual(app.server.state.courses[0].memory.profile, ["Avance par petits pas."], "and it is saved");
});

test("a memory that cannot be read again leaves the lesson validated and says why", async () => {
  const app = await bootApp({ control: { chatStatus: 500 } });
  tutorMessage(app, "Bien joué.\n\n```kenobi-bilan\nstatut: acquise\n```");
  const sessionId = app.run("activeSessionId");
  const before = app.json("course().memory.skills || []");
  app.run(`validateLesson(${JSON.stringify(sessionId)})`);
  await settle();
  assert.equal(app.json("C.getLesson(course(), 'functions-write').status"), "done");
  assert.match(app.toastText(), /Leçon validée. La mémoire n’a pas pu être mise à jour.*Modèle indisponible/);
  assert.deepEqual(app.json("course().memory.skills || []"), before);

  const silent = await bootApp();
  tutorMessage(silent, "Bien joué.");
  silent.run(`validateLesson(${JSON.stringify(silent.run("activeSessionId"))})`);
  await settle();
  silent.control.chatStreams[0].event("delta", { text: "Je n'ai rien à ajouter." });
  silent.control.chatStreams[0].end();
  await settle();
  assert.match(silent.toastText(), /pas pu être mise à jour.*pas lisible/, "a reply without its block changes nothing");

  const unplugged = await bootApp({ control: { healthAnswer: { mode: "server", agent: { configured: false, detail: "Aucun modèle." } } } });
  tutorMessage(unplugged, "Bien joué.");
  unplugged.run(`validateLesson(${JSON.stringify(unplugged.run("activeSessionId"))})`);
  await settle();
  assert.equal(unplugged.control.chatStreams.length, 0, "no model, no reading: the bilan is what the memory keeps");
  assert.match(unplugged.toastText(), /Leçon validée/);
});

// A file whose reading ends when the test says so.
const slowFile = (name) => {
  let finish;
  const read = new Promise((resolve) => { finish = resolve; });
  return { name, size: 10, text: () => read, finish };
};
const chips = (app) => [...app.run("renderAttachments(activeSession())").matchAll(/<strong>([^<]+)<\/strong>/g)].map((match) => match[1]);

test("a file read slowly joins the session it was dropped in, never the one opened since", async () => {
  const app = await bootApp();
  const [first, second] = [slowFile("de-a.py"), slowFile("de-b.py")];
  app.realm.sandbox.files = { first, second };
  const sessionA = app.run("activeSessionId");
  const readingA = app.run("addFiles([files.first])");
  app.run("newSession()");
  const readingB = app.run("addFiles([files.second])");
  second.finish("b = 2");
  await readingB;
  first.finish("a = 1");
  await readingA;
  assert.deepEqual(chips(app), ["de-b.py"]);
  const sending = app.run("sendMessage('Regarde')");
  await answer(app, "Vu.");
  await sending;
  assert.doesNotMatch(app.control.chatStreams[0].body.message, /de-a\.py/);

  app.run(`openSession(${JSON.stringify(sessionA)})`);
  assert.deepEqual(chips(app), ["de-a.py"], "it waits in its own session");
  const back = app.run("sendMessage('Et celui-ci')");
  await answer(app, "Vu aussi.", { index: 1 });
  await back;
  assert.match(app.control.chatStreams[1].body.message, /de-a\.py[\s\S]*a = 1/);
  assert.deepEqual(chips(app), [], "sent once");
});

test("a one-click answer leaves the files waiting for the next message", async () => {
  const app = await bootApp();
  const file = slowFile("note.py");
  file.finish("x = 1");
  app.realm.sandbox.files = [file];
  await app.run("addFiles(files)");
  const sending = app.run("sendQuickReply('On continue')");
  await answer(app, "Bien.");
  await sending;
  assert.doesNotMatch(app.control.chatStreams[0].body.message, /note\.py/);
  assert.deepEqual(chips(app), ["note.py"]);
});

test("files read at the same time are all kept, within the limits", async () => {
  const app = await bootApp();
  const files = ["1.py", "2.py", "3.py", "4.py", "5.py", "6.py"].map(slowFile);
  app.realm.sandbox.files = files;
  const reading = app.run("Promise.all(files.map((file) => addFiles([file])))");
  for (const file of [...files].reverse()) file.finish("x = 1");
  await reading;
  assert.equal(chips(app).length, 5, "five files at most, whatever the order they are read in");
  assert.match(app.toastText(), /5 fichiers au plus/);

  const again = slowFile("6.py");
  app.realm.sandbox.files = [again];
  app.run("dropDraft(sessionDrafts(activeSession())[0].id)");
  const last = app.run("addFiles(files)");
  again.finish("x = 2");
  await last;
  assert.equal(chips(app).filter((name) => name === "6.py").length, 1, "the same name replaces the older reading");
});

test("the files waiting in a deleted course leave with it", async () => {
  const app = await bootApp({ globals: { KenobiSettings: settingsStub() } });
  const file = slowFile("note.py");
  app.realm.sandbox.files = [file];
  file.finish("x = 1");
  await app.run("addFiles(files)");
  await app.run("deleteCourse('python')");
  assert.equal(app.run("drafts.size"), 0);
});

test("the choices made in the plan of a course leave with it, deleted here or elsewhere", async () => {
  const { tabA, tabB } = await twoTabs();
  for (const tab of [tabA, tabB]) {
    unfold(tab, "cours-b/data-structures", false, true);
    unfold(tab, "python/data-structures", false, true);
  }
  await tabA.run("deleteCourse('cours-b')");
  await tabB.run("checkRemoteState()");
  for (const tab of [tabA, tabB]) assert.deepEqual(tab.json("[...moduleChoices.keys()]"), ["python/data-structures"]);
});

const memoryReply = (stream, profile) => {
  stream.event("delta", { text: `\`\`\`kenobi-memoire\nprofil: ${profile}\n\`\`\`` });
  stream.event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  stream.end();
};

test("a lesson cannot be validated while Kenobi is answering", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Fais le bilan')");
  await settle();
  const card = tutorMessage(app, "Bien joué.\n\n```kenobi-bilan\nstatut: acquise\n```");
  assert.match(card, /data-action="validate-lesson"[^>]*disabled/, "the button waits for the reply");
  app.run("validateLesson(activeSessionId)");
  await settle();
  assert.equal(app.control.chatStreams.length, 1, "no second call to the model");
  assert.notEqual(app.json("C.getLesson(course(), 'functions-write').status"), "done");
  assert.match(app.toastText(), /répond encore/);
  app.control.chatStreams[0].event("delta", { text: "Voilà." });
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  await sending;
  assert.doesNotMatch(app.run("renderMessage(activeSession().messages.find((item) => item.id === 'message-test'), activeSession())"), /validate-lesson"[^>]*disabled/);
});

test("two lessons validated in a row are read one after the other: the last reading stays", async () => {
  const app = await bootApp();
  app.run("validateLesson('session-functions-1'); validateLesson('session-loops-2')");
  await settle();
  const { chatStreams } = app.control;
  assert.equal(chatStreams.length, 1, "the second reading waits for the first");
  memoryReply(chatStreams[0], "Lu après la première.");
  await settle();
  assert.equal(chatStreams.length, 2);
  assert.equal(chatStreams[1].body.sessionId, "session-loops-2");
  assert.deepEqual(app.server.state.courses[0].memory.profile, ["Lu après la première."], "it starts from the memory the first one left");
  memoryReply(chatStreams[1], "Lu après la deuxième.");
  await settle();
  assert.deepEqual(app.json("course().memory.profile"), ["Lu après la deuxième."]);
});

test("a course deleted while Kenobi reads its lesson again is not an error", async () => {
  const server = createServer();
  addCourse(server, "cours-b");
  const app = await bootApp({ server, globals: { KenobiSettings: settingsStub() } });
  app.run("validateLesson(activeSessionId)");
  await settle();
  await app.run("deleteCourse('python')");
  memoryReply(app.control.chatStreams[0], "Trop tard.");
  await settle();
  assert.match(app.toastText(), /^Cours supprimé/);
});

test("a message sent while Kenobi updates the memory goes first, and the reading starts again after the reply", async () => {
  const app = await bootApp();
  app.run("validateLesson(activeSessionId)");
  await settle();
  const { chatStreams } = app.control;
  chatStreams[0].event("delta", { text: "```kenobi-memoire\nprofil: Lecture" });
  const sending = app.run("sendMessage('La suite')");
  await settle();
  assert.deepEqual(chatStreams.map((stream) => [stream.body.purpose || "chat", stream.signal.aborted]), [["memory", true], ["chat", false]], "one call at a time");
  memoryReply(chatStreams[0], "Lecture abandonnée.");
  chatStreams[1].event("delta", { text: "Voici la suite." });
  chatStreams[1].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  await sending;
  await settle();
  assert.doesNotMatch(app.toastText(), /pas pu être mise à jour/, "giving way is not a failure");
  assert.equal(chatStreams.length, 3);
  assert.equal(chatStreams[2].body.purpose, "memory");
  memoryReply(chatStreams[2], "Lecture reprise.");
  await settle();
  assert.deepEqual(app.json("course().memory.profile"), ["Lecture reprise."]);
});

test("any bilan card lets the learner validate the lesson, and no review is scheduled or shown", async () => {
  const app = await bootApp();
  const bilan = "Bien avancé.\n\n```kenobi-bilan\nstatut: a-consolider\nacquis: Naviguer avec cd et ls\na_revoir: Distinguer / et ~\n"
    + "revision: Ce que liste ls sans argument | J+7\n```";
  const html = tutorMessage(app, bilan);
  app.run("applyReplyBlocks(activeSession().messages.at(-1), activeSession())");
  const sessionId = app.run("activeSessionId");
  assert.match(html, /data-action="validate-lesson"/, "a bilan never traps the learner without validation");
  assert.match(html, /Distinguer \/ et ~/);
  assert.doesNotMatch(html, /Ce que liste ls sans argument|dans \d+ j|J\+/, "the reviews an old bilan asks for are not shown");
  assert.deepEqual(app.json("course().memory.skills.slice(0, 2).map((skill) => [skill.name, skill.level])"),
    [["Distinguer / et ~", "fragile"], ["Naviguer avec cd et ls", "acquis"]]);
  assert.equal(app.run("course().memory.reviews === undefined"), true, "nothing is scheduled for the next lesson");

  app.run(`handleAction({ dataset: { action: 'validate-lesson', messageId: 'message-test', sessionId: ${JSON.stringify(sessionId)} } })`);
  assert.equal(app.json("C.getLesson(course(), 'functions-write').status"), "done");
  const validatedHtml = app.run(`renderMessage(course().sessions.find((item) => item.id === ${JSON.stringify(sessionId)}).messages.at(-1), course().sessions.find((item) => item.id === ${JSON.stringify(sessionId)}))`);
  assert.match(validatedHtml, /Leçon validée/);

  // The next lesson opens on its course: no review comes first.
  const nextId = app.json("C.getProgress(course()).current.id");
  app.run(`startLesson(${JSON.stringify(nextId)})`);
  assert.doesNotMatch(app.node("main-content").innerHTML, /révisions? (de consolidation|due)/i);

  // A reply saved with the review block of before shows nothing of it.
  const old = tutorMessage(app, "On y reviendra.\n\n```kenobi-revision\nrevu: Distinguer / et ~ | a-revoir\n```");
  assert.match(old, /On y reviendra/);
  assert.doesNotMatch(old, /À revoir|Révision réussie|kenobi-revision/);
});

test("trying again sends the same attempt, with all it carried", async () => {
  const server = createServer();
  addCourse(server, "ligne", { tools: { terminal: true, language: "shell" } });
  const app = await bootApp({ server, globals: { KenobiTerminal: terminalStub() } });
  tutorMessage(app, EXERCISE, "ligne");
  app.control.chatStatus = 500;
  await app.run("handleShow({ text: '$ echo bonjour\\nbonjour', selection: false })");
  const failed = app.json("activeSession().messages.slice(-2)");
  assert.deepEqual([failed[0].attempt, failed[1].error], [1, true]);

  app.control.chatStatus = 200;
  app.run(`retryMessage(${JSON.stringify(failed[1].id)})`);
  await answer(app, "```kenobi-verdict\nresultat: reussi\n```\nBien joué.");
  const [sent, reply] = app.json("activeSession().messages.slice(-2)");
  assert.equal(sent.content, failed[0].content);
  assert.equal(sent.attempt, 1);
  assert.equal(sent.id, failed[0].id, "the same message, not a second one");
  assert.match(app.run(`renderMessage(activeSession().messages.at(-2), activeSession())`), /Vérification n° 1/);
  assert.match(app.run(`renderMessage(activeSession().messages.at(-1), activeSession())`), /verdict-card is-ok/);
  assert.equal(app.run("C.openTask(activeSession())"), null, "the verdict closes the instruction");
  assert.equal(app.json("activeSession().messages.length"), 3);
  assert.equal(reply.error, undefined);
});

test("a run sent again after a failure tells the terminal bar how it went", async () => {
  const said = [];
  const app = await bootApp({ globals: { KenobiTerminal: terminalStub({ setDelivery: (id, label, options) => said.push([id, label, options?.verdict || ""]) }) } });
  tutorMessage(app, EXERCISE, "python");
  app.control.chatStatus = 500;
  await app.run(`handleShow({ run: { id: "3f9a", cmd: "python3 test.py", file: "test.py", code: "print('bonjour')", output: "bonjour", exit: 0, source: "run" } })`);
  assert.deepEqual(said, [["3f9a", "Envoi…", ""], ["3f9a", "Envoi à réessayer", ""]]);

  app.control.chatStatus = 200;
  app.run("retryMessage(activeSession().messages.at(-1).id)");
  await answer(app, "```kenobi-verdict\nresultat: reussi\n```\nBien joué.");
  assert.deepEqual(said.slice(2), [["3f9a", "Envoi…", ""], ["3f9a", "Bravo, c’est réussi\u00a0!", "reussi"]]);
});

test("sharing a run submits the executed file and output as a single graded attempt", async () => {
  const app = await bootApp({ globals: { KenobiTerminal: terminalStub() } });
  tutorMessage(app, EXERCISE, "python");
  const check = app.run(`handleShow({ run: { id: "r", cmd: "python3 test.py", file: "test.py",
    code: "print('bonjour')", output: "bonjour", exit: 0, source: "run" } })`);
  await answer(app, "```kenobi-verdict\nresultat: reussi\n```\nBien joué.");
  await check;
  const message = app.json("activeSession().messages.at(-2)");
  assert.match(message.content, /tentative n° 1[\s\S]*test\.py[\s\S]*print\('bonjour'\)[\s\S]*Sortie du terminal[\s\S]*bonjour/);
  assert.equal(message.run.attempt, 1);
  assert.equal(app.run("C.openTask(activeSession())"), null);
});

// A course with a review of four weak notions, tried through the page.
const NOTIONS = ["Écrire une boucle for", "Comparer avec ==", "Lire une trace d'erreur", "Découper une chaîne"];
function serverWithReview() {
  const server = createServer();
  const { memory } = server.state.courses[0];
  memory.skills = NOTIONS.map((name) => ({ name, level: "fragile" }));
  memory.recalls = [{ id: "recall-1-1", number: 1, madeAt: "2026-12-17", items: [...NOTIONS], attempts: 0, status: "todo" }];
  return server;
}
async function review(app, closing) {
  app.run("startRecall('python', 'recall-1-1')");
  const sending = app.run("sendMessage('Commençons la révision.')");
  await answer(app, closing, { index: app.control.chatStreams.length });
  await sending;
  return app.run("activeSessionId");
}

test("a past review shows what it covered then, whatever became of its notions since", async () => {
  const app = await bootApp({ server: serverWithReview() });
  const missed = await review(app, `On la refera.\n\n\`\`\`kenobi-rappel\nresultat: a-refaire\nrevu: ${NOTIONS[0]} | ok\nrevu: ${NOTIONS[1]} | a-revoir\n\`\`\``);
  const passed = await review(app, "Tout est revenu.\n\n```kenobi-rappel\nresultat: reussie\n```");
  const open = (id) => { app.run(`openSession(${JSON.stringify(id)})`); return app.html(); };
  assert.match(open(passed), /Révision réussie[\s\S]*closed-notice"[\s\S]*Révision réussie\./);

  const checkMissed = (when) => {
    const html = open(missed);
    assert.match(html, /recall-result is-near" aria-label="Résultat de la révision\s: À refaire un autre jour"/, when);
    assert.match(html, /is-ok"><svg[^>]*>.*?<\/svg><span>Écrire une boucle for/, when);
    assert.match(html, /is-miss"><svg[^>]*>.*?<\/svg><span>Comparer avec ==/, when);
    assert.equal((html.match(/recall-marks[\s\S]*?<\/ul>/)[0].match(/<li/g) || []).length, 4, `${when}: the four notions of the pack`);
    assert.doesNotMatch(html, /Elle reste dans ta liste|Révision réussie\./, when);
    assert.match(html, /Comparer avec ==<span class="sr-only">\s: à revoir<\/span>/, `${when}: in words for a screen reader`);
    assert.match(html, /réussie depuis/, when);
    assert.match(app.node("context-panel").innerHTML, /Révision terminée[\s\S]*Comparer avec ==/, when);
  };
  checkMissed("passed since");
  app.run("course().memory.recalls[0].items = ['Découper une chaîne']; C.removeSkill(course().memory, 'Comparer avec ==')");
  checkMissed("the pack changed");
  assert.equal(app.server.state.courses[0].sessions.find((item) => item.id === missed).recallResult.passed, false, "kept with the session");

  // Reviews made before the result was kept: read again from the reply that closed them.
  app.run(`course().memory.recalls[0].items = ${JSON.stringify(NOTIONS)}; for (const item of course().sessions) delete item.recallResult`);
  checkMissed("an older review");
});

test("a review shows neither a lesson contract nor the end of an opening course", async () => {
  const app = await bootApp({ server: serverWithReview() });
  app.run("startRecall('python', 'recall-1-1')");
  const sending = app.run("sendMessage('Commençons la révision.')");
  await answer(app, "Première question.\n\n```kenobi-lecon\nobjectif: Écrire une boucle\ncritere: Sans aide\n```\n\n```kenobi-pret\nbouton: C'est parti !\n```");
  await sending;
  assert.match(app.html(), /Première question\./);
  assert.doesNotMatch(app.html(), /lesson-card|ready-bar/);
  assert.match(app.html(), /class="quick-actions"/, "the help stays at hand");
  assert.equal(app.json("activeSession().contract || null"), null);
});

test("the verdict on an attempt is heard once, as soon as it is written", async () => {
  const played = [];
  const app = await bootApp({ globals: { KenobiTerminal: terminalStub(), KenobiSounds: { play: (name) => played.push(name) } } });
  tutorMessage(app, EXERCISE, "python");
  const check = app.run(`handleShow({ run: { id: "r", cmd: "python3 a.py", file: "a.py", code: "print(1)", output: "1", exit: 0, source: "run" } })`);
  await settle();
  const stream = app.control.chatStreams[0];
  stream.event("delta", { text: "```kenobi-verdict\nresultat: reussi\n```\n" });
  await settle();
  assert.deepEqual(played, ["success"]);
  stream.event("delta", { text: "Bien joué, " });
  stream.event("delta", { text: "la boucle est juste." });
  stream.event("done", { elapsed: 0.2, firstToken: 0.1, mode: "test" });
  await check;
  assert.deepEqual(played, ["success"]);
});

const VIEWS = ["home", "recalls", "overview", "sessions", "memory", "chat"];
const UNPLUGGED = { mode: "server", agent: { configured: false, detail: "Aucun modèle." } };

test("every view opens on its own title, with nothing above it, and names only what can be named", async () => {
  for (const healthAnswer of [null, UNPLUGGED]) {
    const app = await bootApp({ server: serverWithReview(), control: { healthAnswer } });
    for (const view of VIEWS) {
      app.run(`setView("${view}")`);
      const headings = [...app.html().matchAll(/<h([1-6])\b[^>]*>([^<]*)/g)].map((match) => `h${match[1]}`);
      assert.equal(headings[0], "h1", `${view}: ${headings.join(" ")}`);
      assert.equal(headings.filter((name) => name === "h1").length, 1, view);
      const bare = [...app.html().matchAll(/<(?:div|span|p|ul|ol|li)\b[^>]*aria-label=[^>]*>/g)].filter((match) => !/role=/.test(match[0]));
      assert.deepEqual(bare.map((match) => match[0]), [], view);
    }
    assert.match(app.html(), /<h1 class="sr-only" id="chat-title">Les fonctions, première approche<\/h1>/);
    assert.match(app.html(), /class="chat-view" aria-labelledby="chat-title"/);
  }
});

test("the titles Kenobi writes come under those of the conversation, without a gap", async () => {
  const app = await bootApp({ landing: "chat" });
  tutorMessage(app, "# Le cours\n\nVoici.\n\n### À retenir\n\nUne liste garde l'ordre.");
  app.run('setView("chat")');
  const levels = [...app.html().matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
  assert.ok(levels.includes(3) && levels.includes(4), levels.join(" "));
  levels.forEach((level, index) => assert.ok(level <= (levels[index - 1] || 0) + 1, levels.join(" ")));
});

test("the plan offers to begin a lesson, and to resume only one that is open", async () => {
  const app = await bootApp();
  const label = () => { app.run('setView("overview")'); return app.html().match(/<div class="next-lesson-action">[\s\S]*?data-action="resume-course">([^<]*)/)[1]; };
  assert.equal(label(), "Reprendre la leçon");
  app.run('course().sessions.forEach((session) => { session.status = "completed"; })');
  assert.equal(label(), "Commencer la leçon");
});

test("« Bien démarrer » can be hidden without a model too, and leaves the way to plug one", async () => {
  const app = await bootApp({ control: { healthAnswer: UNPLUGGED } });
  for (const view of ["overview", "home"]) {
    app.run(`setView("${view}")`);
    assert.match(app.html(), /class="get-started"[\s\S]*data-action="hide-start">Masquer/, view);
  }
  app.run("handleAction({ dataset: { action: 'hide-start' } })");
  for (const view of ["overview", "home"]) {
    app.run(`setView("${view}")`);
    assert.doesNotMatch(app.html(), /class="get-started"/, view);
    assert.match(app.html(), /class="setup-banner"/, view);
  }
  app.control.healthAnswer = null;
  await app.run("refreshHealth()");
  app.run("render()");
  assert.doesNotMatch(app.html(), /get-started|setup-banner/);
});

test("the card of a QCM the interface cannot judge says where Kenobi answered", async () => {
  const app = await bootApp();
  tutorMessage(app, "Quoi ?\n\n```kenobi-qcm\nquestion: Quoi ?\nchoix: a\nchoix: b\n```");
  const card = () => app.run("renderMessage(activeSession().messages.find((item) => item.id === 'message-test'), activeSession())");
  app.run("answerQuiz('message-test', 0)");
  await settle();
  assert.match(card(), /Réponse envoyée\s: Kenobi te dit si c’est juste\./);
  await answer(app, "Oui, c’est juste.");
  assert.match(card(), /Kenobi t’a répondu juste après, dans la discussion\./);
  assert.doesNotMatch(card(), /Réponse envoyée/);
});

test("the layout chosen in another tab is followed", async () => {
  const app = await bootApp();
  const layout = (value) => app.run(`localStorage.setItem(LAYOUT_KEY, '${JSON.stringify(value)}'); window.dispatchEvent({ type: "storage", key: LAYOUT_KEY })`);
  layout({ sidebar: "rail", context: false });
  assert.deepEqual(app.json("[...['sidebar-rail', 'context-hidden'].map((name) => document.body.classList.contains(name))]"), [true, true]);
  app.run("handleAction({ dataset: { action: 'toggle-sidebar' } })");
  assert.deepEqual(app.json("JSON.parse(localStorage.getItem(LAYOUT_KEY))"), { sidebar: "open", context: false }, "and is not written over");
  app.run("localStorage.setItem(START_KEY, '1'); window.dispatchEvent({ type: 'storage', key: START_KEY })");
  assert.equal(app.run("currentView"), "chat");
});

test("a redraw gives the focus back: to the same button, to the message box after « Envoyer », to the page otherwise", async () => {
  const app = await bootApp();
  const main = app.node("main-content");
  // Three « Copier » in the page, before and after it is drawn again: the fake page tells them apart by their rank.
  main.querySelectorAll = (selector) => [0, 1, 2].map((rank) => main.querySelector(`${selector} ${rank}`));
  const focused = (selector, data, place = "") => {
    const node = main.querySelector(selector);
    Object.assign(node, { dataset: data, closest: (wanted) => (wanted === place ? node : null) });
    node.focus();
    return node;
  };
  focused("[data-action=\"copy-code\"] 1", { action: "copy-code" });
  app.run("render()");
  assert.equal(app.realm.focused, main.querySelector("[data-action=\"copy-code\"] 1"), "the same one of the three buttons, drawn again");

  // « Un indice » is drawn again too, but it waits for the reply: the message box takes over, as after « Envoyer ».
  const [hint, hintData] = ["[data-action=\"quick\"][data-quick=\"hint\"]", { action: "quick", quick: "hint" }];
  focused(`${hint} 0`, hintData, ".composer-wrap");
  const drawAgain = main.querySelectorAll;
  main.querySelectorAll = (selector) => drawAgain(selector).map((node) => Object.assign(node, { disabled: !node.dataset.action }));
  app.run("render()");
  assert.equal(app.realm.focused, app.node("message-input"));
  main.querySelectorAll = drawAgain;

  focused(".send-button", {}, ".composer-wrap");
  const sending = app.run("sendMessage('Bonjour')");
  assert.equal(app.realm.focused, app.node("message-input"), "during the reply too");
  await answer(app, "Bonjour.");
  await sending;

  app.node("message-input").focus();
  app.run("render()");
  assert.equal(app.realm.focused, app.node("message-input"));
  const outside = app.node("model-button");
  outside.focus();
  app.run("render()");
  assert.equal(app.realm.focused, outside, "a focus outside what is drawn is left alone");
});

test("a sliding panel keeps the keyboard to itself, and is out of reach once closed", async () => {
  const app = await bootApp({ matches: (query) => ["(max-width: 960px)", "(max-width: 760px)"].includes(query) });
  const inert = () => app.json(`Object.fromEntries(["#sidebar", ".main-shell", "#context-panel", ".topbar", ".primary-panel", ".terminal-drawer"]
    .map((selector) => [selector, Boolean((selector[0] === "#" ? document.getElementById(selector.slice(1)) : document.querySelector(selector)).inert)]))`);
  const closed = { "#sidebar": true, ".main-shell": false, "#context-panel": true, ".topbar": false, ".primary-panel": false, ".terminal-drawer": false };
  assert.deepEqual(inert(), closed, "from the start");
  app.run("openPanel('sidebar', document.getElementById('menu'))");
  assert.deepEqual(inert(), { ...closed, "#sidebar": false, ".main-shell": true });
  app.run("openPanel('context', document.getElementById('toggle'))");
  assert.deepEqual(inert(), { "#sidebar": true, ".main-shell": false, "#context-panel": false, ".topbar": true, ".primary-panel": true, ".terminal-drawer": true });
  app.run("closePanels()");
  assert.deepEqual(inert(), closed);

  const wide = await bootApp();
  assert.equal(wide.run("Boolean(document.getElementById('sidebar').inert || contextPanel.inert)"), false, "plain columns on a wide screen");
});

test("deleting a course is asked at the end of its plan, away from what one uses every day", async () => {
  const app = await bootApp();
  app.run("setView('overview')");
  const html = app.html();
  const header = html.slice(html.indexOf('<header class="course-heading">'), html.indexOf("</header>"));
  assert.doesNotMatch(header, /delete-course/);
  assert.ok(html.indexOf('data-action="delete-course"') > html.indexOf('class="module-list"'));
  assert.match(html, /data-action="delete-course" data-course-id="python"><svg[^>]*>.*?<\/svg>Supprimer ce cours<\/button>/);
});

test("a new view is in place before anything else reads it, even while the page animates the change", async () => {
  let finish = null;
  const app = await bootApp({ landing: "home" });
  app.run("document.startViewTransition = (update) => { finishTransition = update; }; globalThis.finishTransition = null");
  app.run("openSession('session-functions-1')");
  finish = app.run("finishTransition");
  assert.equal(app.run("currentView"), "chat");
  assert.equal(app.json("callPlace()").view, "lesson", "a call turn sent now knows the lesson");
  finish();
  assert.equal(app.node("main-content").dataset.screen, "chat");
});

test("the course panel follows validation across modules without past sessions or reviews", async () => {
  const app = await bootApp();
  const panel = () => app.run("renderContext()");
  app.run(`currentView = "overview"; course().modules = [
    { id: "a", title: "Module 0 — Début", lessons: [{id: "intro", title: "Introduction", duration: 20, status: "current"}] },
    { id: "b", title: "Module 1 — Suite", lessons: [{id: "code", title: "Écrire"}, {id: "end", title: "Relire"}] }
  ]`);
  assert.match(panel(), /Leçon en cours[\s\S]*20 min environ[\s\S]*Avant[\s\S]*Début du cours[\s\S]*Maintenant[\s\S]*Introduction[\s\S]*Ensuite[\s\S]*Écrire/);
  assert.doesNotMatch(panel(), /Relire|Reprendre le fil|Révisions|Dernières séances/);
  app.run(`course().modules[0].lessons[0].status = "done"; C.normalizeCourseProgress(course())`);
  assert.match(panel(), /Module 1 — Suite[\s\S]*Module 0 validé[\s\S]*Maintenant[\s\S]*Écrire[\s\S]*Ensuite[\s\S]*Relire/);
  app.run(`course().modules[1].lessons[0].status = "done"; C.normalizeCourseProgress(course())`);
  assert.match(panel(), /Avant · validée[\s\S]*Écrire[\s\S]*Fin du cours/);
  app.run(`course().modules[1].lessons[1].status = "done"`);
  assert.match(panel(), /Cours validé/);
});

test("the link of the voice bridge pairs the web version, and leaves the address", async () => {
  const token = "0123456789abcdef".repeat(3);
  const open = async (hash, backend = "browser") => {
    const paired = [], addresses = [];
    const location = { href: `https://example.test/kenobi/${hash}`, origin: "https://example.test", protocol: "https:", pathname: "/kenobi/", search: "", hash };
    await bootApp({ backend, globals: {
      location, history: { replaceState: (...args) => addresses.push(args[2]), pushState() {} },
      KenobiSettings: { ...settingsStub(), pairVoice: async (code) => { paired.push(code); } }
    } });
    return { paired, addresses };
  };
  // A one-time code, and the token that bridges before version 1.1 put in their link.
  for (const code of ["8196-K7QF-2MXD", `8197-${token}`]) {
    assert.deepEqual(await open(`#voix=${code}`), { paired: [code], addresses: ["/kenobi/"] });
  }
  for (const [hash, backend] of [["", "browser"], ["#voix=", "browser"], ["#voix=bonjour", "browser"], ["#voix=8196-K7QF-2MXD", "server"]]) {
    assert.deepEqual(await open(hash, backend), { paired: [], addresses: [] });
  }
});
