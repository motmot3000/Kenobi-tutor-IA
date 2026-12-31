// The home page: what core.js works out for it, and what app.js shows and does. See tests/support/.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("../core.js");
const { bootApp, createServer, addCourse, clone } = require("./support/app_harness.js");

const demo = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/demo-state.json"), "utf8"));
const shipped = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/default-state.json"), "utf8"));

const lesson = (id, status = "todo") => ({ id, title: `Leçon ${id}`, duration: 10, status });
const session = (id, lessonId, status, updatedAt) => ({ id, title: `Leçon ${lessonId}`, lessonId, status, startedAt: updatedAt, updatedAt, summary: "", messages: [] });

test("the emblem of a course is the prompt of its language, a drawn mark, or its monogram", () => {
  const [python, linux, git, javascript] = shipped.courses;
  assert.deepEqual(C.courseEmblem(python), { kind: "text", value: ">>>" });
  assert.deepEqual(C.courseEmblem(linux), { kind: "text", value: "$_" });
  assert.deepEqual(C.courseEmblem(git), { kind: "icon", value: "branch" });
  assert.deepEqual(C.courseEmblem(javascript), { kind: "text", value: "JS" });
  assert.deepEqual(C.courseEmblem({ id: "web", title: "JavaScript moderne", tools: { terminal: true, language: "javascript" } }), { kind: "text", value: "JS" });
  assert.deepEqual(C.courseEmblem({ id: "rust", title: "Rust", tools: { terminal: true, language: "autre" } }), { kind: "text", value: "Ru" });
  assert.deepEqual(C.courseEmblem({ id: "reseaux", title: "Réseaux", tools: { terminal: false, language: "" } }), { kind: "icon", value: "book" });
});

test("the outline of a course counts each module and marks the one of the next lesson", () => {
  const outline = C.courseOutline(C.getCourse(demo));
  assert.equal(outline.length, 6);
  assert.deepEqual(outline.map((module) => `${module.done}/${module.total}`), ["3/3", "3/3", "0/3", "0/3", "0/3", "0/3"]);
  assert.deepEqual(outline.map((module) => module.current), [false, false, true, false, false, false]);
  const empty = { modules: [{ id: "m1", title: "Vide", lessons: [] }, { id: "m2", title: "Plein", lessons: [lesson("a", "done")] }] };
  assert.deepEqual(C.courseOutline(empty).map((module) => module.id), ["m2"], "a module without a lesson is left out");
  assert.equal(C.courseOutline(empty)[0].current, false, "a finished course has no current module");
  assert.deepEqual(C.courseOutline(null), []);
});

test("the lessons to come skip the ones already validated", () => {
  const course = { modules: [{ id: "m1", title: "M", lessons: [lesson("a", "done"), lesson("b", "current"), lesson("c", "done"), lesson("d"), lesson("e")] }] };
  assert.deepEqual(C.upcomingLessons(course, "b").map((item) => item.id), ["d"]);
  assert.deepEqual(C.upcomingLessons(course, "b", 3).map((item) => item.id), ["d", "e"]);
  assert.deepEqual(C.upcomingLessons(course, "e"), []);
  assert.deepEqual(C.upcomingLessons(course, "unknown"), []);
});

test("« Reprendre » leads to the session in progress touched last, whatever its course", () => {
  const state = clone(demo);
  const other = { id: "git", title: "Git", sessions: [session("s-git", "g1", "active", "2026-12-01T10:00:00.000Z")],
    modules: [{ id: "g", title: "Module Git", lessons: [lesson("g1", "current")] }], memory: {} };
  state.courses.push(other);
  const point = C.resumePoint(state);
  assert.equal(point.course.id, "git", "the later session wins over the course on screen");
  assert.equal(point.session.id, "s-git");
  assert.equal(point.lesson.id, "g1");

  other.sessions[0].status = "completed";
  assert.equal(C.resumePoint(state).session.id, "session-functions-1");
});

test("without a session in progress, « Reprendre » leads to the next lesson of the course on screen, then of another", () => {
  const state = clone(demo);
  for (const item of state.courses[0].sessions) item.status = "completed";
  let point = C.resumePoint(state);
  assert.equal(point.session, null);
  assert.equal(point.course.id, "python");
  assert.equal(point.lesson.id, "functions-write");

  for (const module of state.courses[0].modules) for (const item of module.lessons) item.status = "done";
  assert.equal(C.resumePoint(state), null, "everything is validated");
  state.courses.push({ id: "git", title: "Git", sessions: [], modules: [{ id: "g", title: "G", lessons: [lesson("g1", "current")] }], memory: {} });
  point = C.resumePoint(state);
  assert.equal(point.course.id, "git");
  assert.equal(point.lesson.id, "g1");
  assert.equal(C.resumePoint({ courses: [] }), null);
});

test("the learning as a whole adds up the courses and keeps the session touched last", () => {
  const state = clone(demo);
  state.courses.push({ id: "git", title: "Git", sessions: [session("s-git", "g1", "completed", "2026-12-01T10:00:00.000Z")],
    modules: [{ id: "g", title: "G", lessons: [lesson("g1", "done"), lesson("g2", "current")] }], memory: {} });
  const summary = C.learningSummary(state);
  assert.equal(summary.courses, 2);
  assert.equal(summary.done, 7);
  assert.equal(summary.total, 20);
  assert.equal(summary.sessions, 3);
  assert.equal(summary.last.session.id, "s-git");
  assert.deepEqual(C.learningSummary({ courses: [] }), { courses: 0, done: 0, total: 0, sessions: 0, last: null });
});

test("the greeting follows the hour", () => {
  assert.equal(C.greeting(new Date(2026, 11, 18, 9, 0)), "Bonjour");
  assert.equal(C.greeting(new Date(2026, 11, 18, 17, 59)), "Bonjour");
  assert.equal(C.greeting(new Date(2026, 11, 18, 18, 0)), "Bonsoir");
  assert.equal(C.greeting(new Date(2026, 11, 18, 2, 0)), "Bonsoir");
});

test("the page opens on the home page: a greeting, the lesson to take up, every course", async () => {
  const app = await bootApp({ landing: "home" });
  assert.equal(app.run("currentView"), "home");
  assert.equal(app.node("main-content").dataset.screen, "home");
  const html = app.html();
  assert.match(html, /<h1 id="home-title">Bon(jour|soir), voici où tu en es<\/h1>/, "without a first name, the title still says what the page is");
  assert.match(html, /Tu en es à « Écrire une fonction », leçon 7 sur 18 du cours Python\. Dernière séance le 2 nov\./);
  assert.doesNotMatch(html, /\.\.<\/p>/, "an abbreviated month ends the sentence once");
  assert.match(html, /<h2 id="home-resume-title">Écrire une fonction<\/h2>/);
  assert.match(html, /data-action="resume-course" data-course-id="python">Reprendre la leçon/);
  assert.match(html, /Ensuite : « Arguments et valeurs de retour »/);
  assert.match(html, /class="course-track" role="img" aria-label="6 leçons validées sur 18"/);
  assert.equal(app.node("topbar-title").textContent, "Accueil");
  assert.equal(app.node("topbar-course").textContent, "Kenobi");
  assert.equal(app.node("topbar-course").dataset.action, "go-home");
  assert.equal(app.node("context-panel").innerHTML, "", "the lesson panel belongs to a course");
  assert.equal(app.json("callPlace()").view, "home");
  assert.equal(app.run("callPlaceLabel()"), "Accueil");
});

test("the home page greets by first name once the learner gave one", async () => {
  const app = await bootApp({ landing: "home" });
  app.run("settingsInfo = { learner: { name: ' Ada <b> ' } }; render()");
  assert.match(app.html(), /<h1 id="home-title">Bon(jour|soir), Ada &lt;b&gt;<\/h1>/);
});

test("« Reprendre » on the home page opens the session, in its course", async () => {
  const server = createServer();
  addCourse(server, "git", { sessions: [], memory: { lastSessionId: null, facts: [] } });
  server.state.courses[1].sessions.push({ ...clone(server.state.courses[0].sessions[0]), id: "session-git", updatedAt: "2026-12-10T10:00:00.000Z" });
  const app = await bootApp({ server, landing: "home" });
  assert.match(app.html(), /data-action="resume-course" data-course-id="git">Reprendre la leçon/, "the session touched last is the one offered");

  app.run("handleAction({ dataset: { action: 'resume-course', courseId: 'git' } })");
  assert.equal(app.run("state.activeCourseId"), "git");
  assert.equal(app.run("currentView"), "chat");
  assert.equal(app.run("activeSessionId"), "session-git");
  assert.equal(app.node("topbar-course").dataset.action, "go-overview");

  app.run("handleAction({ dataset: { action: 'go-home' } })");
  assert.equal(app.run("currentView"), "home");
  app.run("handleAction({ dataset: { action: 'switch-course', courseId: 'python' } })");
  assert.equal(app.run("currentView"), "overview");
  assert.equal(app.run("state.activeCourseId"), "python");
});

test("a card names the lesson its button opens, the session in progress wherever it is in the plan", async () => {
  // The learner opened a later lesson from the plan: the first one not validated is still « Écrire une fonction ».
  const server = createServer();
  const [python] = server.state.courses;
  python.sessions[0].status = "completed";
  python.sessions.push({ ...clone(python.sessions[0]), id: "session-later", lessonId: "lists", title: "Listes", status: "active", updatedAt: "2026-12-01T10:00:00.000Z" });
  const app = await bootApp({ server, landing: "home" });
  const title = app.json("C.getLesson(course(), 'lists').title");
  const home = app.html();
  assert.match(home, new RegExp(`<h2 id="home-resume-title">${title}</h2>`));
  const card = home.slice(home.indexOf('<article class="home-course">'));
  assert.match(card, new RegExp(`<dt>En cours</dt><dd>${title}</dd>`));
  assert.match(card, /data-action="resume-course" data-course-id="python">Reprendre</);
  app.run("setView('overview')");
  assert.match(app.html(), new RegExp(`<h2 id="next-lesson-title">${title}</h2>`), "the plan says the same");

  for (const data of ["{ action: 'resume-course', courseId: 'python' }", "{ action: 'resume-course' }"]) {
    app.run(`setView('home'); handleAction({ dataset: ${data} })`);
    assert.equal(app.run("activeSessionId"), "session-later");
  }

  // Without a session in progress, the next lesson of the plan, on the cards and behind the buttons.
  app.run("course().sessions.at(-1).status = 'completed'; setView('home')");
  assert.match(app.html(), /<dt>À suivre<\/dt><dd>Écrire une fonction<\/dd>/);
  app.run("setView('overview')");
  assert.match(app.html(), /<h2 id="next-lesson-title">Écrire une fonction<\/h2>/);
  app.run("handleAction({ dataset: { action: 'resume-course' } })");
  assert.equal(app.json("activeSession().lessonId"), "functions-write");
});

test("of two sessions in progress in a course, every « Reprendre » opens the one touched last", async () => {
  // Two tabs can each have opened one.
  const server = createServer();
  server.state.courses[0].sessions.push({ ...clone(server.state.courses[0].sessions[0]), id: "session-latest", lessonId: "lists", title: "Listes", updatedAt: "2026-12-01T10:00:00.000Z" });
  const app = await bootApp({ server, landing: "home" });
  assert.equal(app.json("C.resumePoint(state).session.id"), "session-latest");
  app.run("handleAction({ dataset: { action: 'resume-course', courseId: 'python' } })");
  assert.equal(app.run("activeSessionId"), "session-latest");
});

test("a session whose lesson has left the plan is still resumed under its own title", async () => {
  const server = createServer();
  Object.assign(server.state.courses[0].sessions[0], { lessonId: "lecon-retiree", title: "Leçon retirée" });
  const app = await bootApp({ server, landing: "home" });
  assert.match(app.html(), /<dt>En cours<\/dt><dd>Leçon retirée<\/dd>/);
  app.run("setView('overview')");
  assert.match(app.html(), /<h2 id="next-lesson-title">Leçon retirée<\/h2>/);
  assert.doesNotMatch(app.html(), /undefined/);
  app.run("handleAction({ dataset: { action: 'resume-course' } })");
  assert.equal(app.run("activeSessionId"), "session-functions-1");
});

test("a course never started offers « Commencer », a finished one only its plan", async () => {
  const server = createServer();
  addCourse(server, "neuf", { modules: [{ id: "m1", title: "Module un", description: "", lessons: [
    { id: "n1", title: "Première leçon", duration: 5, status: "current" }] }] });
  addCourse(server, "fini", { modules: [{ id: "m1", title: "Module un", description: "", lessons: [
    { id: "f1", title: "Dernière leçon", duration: 5, status: "done" }] }] });
  const app = await bootApp({ server, landing: "home" });
  const html = app.html();
  assert.match(html, /data-action="resume-course" data-course-id="neuf">Commencer/);
  assert.match(html, /<span>Cours terminé<\/span><span>1 sur 1 leçon<\/span>/);
  assert.doesNotMatch(html, /data-action="resume-course" data-course-id="fini"/);
  assert.match(html, /data-action="switch-course" data-course-id="fini">Plan du cours/);
});

test("a learner who has not started reads that everything is ready", async () => {
  const state = clone(demo);
  state.courses[0].sessions = [];
  state.courses[0].memory.lastSessionId = null;
  for (const module of state.courses[0].modules) for (const item of module.lessons) item.status = "todo";
  state.courses[0].modules[0].lessons[0].status = "current";
  const app = await bootApp({ server: createServer(state), landing: "home" });
  assert.match(app.html(), /<h1 id="home-title">Bon(jour|soir), bienvenue dans Kenobi<\/h1>/);
  assert.match(app.html(), /Tout est prêt pour ta première leçon/);
  assert.match(app.html(), /data-action="resume-course" data-course-id="python">Commencer la leçon/);
});

test("without a course the home page asks for one", async () => {
  const state = clone(demo);
  state.courses = [];
  state.activeCourseId = "";
  const app = await bootApp({ server: createServer(state), landing: "home" });
  assert.equal(app.node("main-content").dataset.screen, "empty");
  assert.match(app.html(), /Aucun cours pour l’instant/);
  assert.equal(app.node("topbar-title").textContent, "Bienvenue");
});

test("the guided tour leaves the home page for the plan it describes", async () => {
  let hooks = null;
  const app = await bootApp({ landing: "home", globals: { KenobiTour: { init: (given) => { hooks = given; }, maybeStart() {}, start() {}, welcome() {} } } });
  assert.equal(app.run("currentView"), "home");
  hooks.beforeStart();
  assert.equal(app.run("currentView"), "overview");
  assert.match(app.html(), /id="course-title"/);
});

test("the rail counts the sessions of a course once there is one", async () => {
  const app = await bootApp({ landing: "home" });
  const count = app.node("session-count");
  assert.deepEqual([count.textContent, count.hidden], ["2", false]);
  app.run("course().sessions = []; render()");
  assert.equal(count.hidden, true, "like the reviews: nothing to count, no number");
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  for (const id of ["session-count", "recall-count"]) assert.match(html, new RegExp(`<span class="nav-count" id="${id}" hidden>`));
});

test("the home page is reached from the brand and from the rail, and the rail marks it", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /<button class="brand" type="button" data-action="go-home" aria-label="Kenobi, accueil">/);
  assert.match(html, /<button class="nav-item" type="button" data-view="home" title="Accueil">/);
  for (const name of ["home", "branch"]) assert.match(html, new RegExp(`<symbol id="i-${name}" `), `the icon « ${name} » is drawn`);
});
