// Several pages can hold the same saved state (two tabs, a phone, a call through the voice gateway): how core.js merges
// what each one changed since the version both started from. Also the reader of server-sent events.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("../core.js");

const demo = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/demo-state.json"), "utf8"));
const clone = (value) => JSON.parse(JSON.stringify(value));

// The version both sides started from, then one copy per side, each changed by its callback.
function versions(changePage = () => {}, changeSaved = () => {}, base = clone(demo)) {
  const page = clone(base);
  const saved = clone(base);
  changePage(page.courses[0], page);
  changeSaved(saved.courses[0], saved);
  return { base, page, saved };
}

function merge({ base, page, saved }) {
  const news = C.mergeStates(base, page, saved);
  return { news, course: page.courses[0], page };
}

const lessonOf = (course, id) => course.modules.flatMap((module) => module.lessons).find((lesson) => lesson.id === id);
const statusOf = (course, id) => lessonOf(course, id).status;
const validate = (course, id) => {
  lessonOf(course, id).status = "done";
  C.normalizeCourseProgress(course);
};
const session = (course) => course.sessions.find((item) => item.id === "session-functions-1");
const ids = (list) => list.map((item) => item.id);
const skill = (course, name) => course.memory.skills.find((item) => item.name === name);
const message = (id, role, createdAt, extra = {}) => ({ id, role, createdAt, content: `Texte de ${id}`, ...extra });

test("a lesson validated elsewhere, the memory and the session that go with it reach an idle page", () => {
  const { news, course } = merge(versions(() => {}, (saved) => {
    validate(saved, "functions-write");
    session(saved).status = "completed";
    session(saved).validatedAt = "2026-11-03T10:00:00.000Z";
    C.upsertSkill(saved.memory, { name: "Différence entre print et return", level: "solide" }, { today: "2026-11-03" });
    saved.memory.journal.push({ id: "functions-write", title: "Écrire une fonction", date: "2026-11-03" });
    saved.memory.profile = ["Avance vite."];
    saved.memory.nextFocus = "Les arguments.";
    saved.memory.facts = ["Travaille le soir."];
  }));
  assert.equal(news.changed, true);
  assert.equal(statusOf(course, "functions-write"), "done");
  assert.equal(statusOf(course, "functions-return"), "current");
  assert.equal(session(course).status, "completed");
  assert.equal(session(course).validatedAt, "2026-11-03T10:00:00.000Z");
  assert.equal(course.memory.skills[0].name, "Différence entre print et return", "the notion seen last comes first, as saved");
  assert.equal(course.memory.skills[0].level, "solide");
  assert.deepEqual(ids(course.memory.journal), ["loops", "functions-write"]);
  assert.deepEqual(course.memory.profile, ["Avance vite."]);
  assert.equal(course.memory.nextFocus, "Les arguments.");
  assert.deepEqual(course.memory.facts, ["Travaille le soir."]);
});

test("what only this page changed stays, and an identical saved state is no news", () => {
  const { base, page, saved } = versions((course) => {
    validate(course, "functions-write");
    course.memory.nextFocus = "Autre chose.";
    session(course).messages.push(message("m-page", "user", "2026-11-03T10:00:00.000Z"));
  });
  const before = clone(page);
  const { news } = merge({ base, page, saved });
  assert.deepEqual(news, { changed: false, messages: 0, added: [], removed: [] });
  assert.deepEqual(page, before);
});

test("neither the order of the keys nor an undefined value is a change", () => {
  const { base, page, saved } = versions();
  page.courses[0].sessions[0].summary = saved.courses[0].sessions[0].summary;
  page.courses[0].sessions[0].stopped = undefined;
  saved.courses = saved.courses.map((course) => Object.fromEntries(Object.entries(course).reverse()));
  assert.equal(merge({ base, page, saved }).news.changed, false);
});

test("a course only opened elsewhere is no news: the page has nothing to draw again", () => {
  const { news, course, page } = merge(versions(() => {}, (saved, state) => {
    state.updatedAt = saved.updatedAt = "2026-12-30T10:00:00.000Z";
    saved.memory.lastSessionId = "session-loops-2";
  }));
  assert.equal(news.changed, false);
  assert.deepEqual([page.updatedAt, course.updatedAt, course.memory.lastSessionId], ["2026-12-30T10:00:00.000Z", "2026-12-30T10:00:00.000Z", "session-loops-2"]);
});

test("two lessons validated on two sides are both validated, with one lesson in progress", () => {
  const { course } = merge(versions(
    (page) => validate(page, "functions-write"),
    (saved) => validate(saved, "functions-return")
  ));
  assert.equal(statusOf(course, "functions-write"), "done");
  assert.equal(statusOf(course, "functions-return"), "done");
  const current = course.modules.flatMap((module) => module.lessons).filter((lesson) => lesson.status === "current");
  assert.equal(current.length, 1);
  assert.equal(C.getProgress(course).current.id, current[0].id);
});

test("a lesson reopened on one side only is reopened; changed on both sides, the furthest status stays", () => {
  const reopened = merge(versions(() => {}, (saved) => {
    lessonOf(saved, "loops").status = "todo";
    C.normalizeCourseProgress(saved);
  }));
  assert.equal(statusOf(reopened.course, "loops"), "current");
  const both = merge(versions(
    (page) => validate(page, "functions-write"),
    (saved) => { lessonOf(saved, "first-script").status = "todo"; C.normalizeCourseProgress(saved); }
  ));
  assert.equal(statusOf(both.course, "functions-write"), "done", "validated here, « todo » there: it stays validated");
  assert.equal(statusOf(both.course, "first-script"), "current");
});

test("a notion changed on both sides keeps the reading made last, the page's on the same day", () => {
  const name = "Condition d’arrêt d’une boucle while";
  const change = (level, day) => (course) => { C.upsertSkill(course.memory, { name, level, note: `lu le ${day}` }, { today: day }); };
  const later = merge(versions(change("fragile", "2026-11-03"), change("solide", "2026-11-04"))).course;
  assert.deepEqual([skill(later, name).level, skill(later, name).note], ["solide", "lu le 2026-11-04"], "the whole reading, not a mix");
  const earlier = merge(versions(change("fragile", "2026-11-05"), change("solide", "2026-11-04"))).course;
  assert.equal(skill(earlier, name).level, "fragile");
  const same = merge(versions(change("acquis", "2026-11-04"), change("solide", "2026-11-04"))).course;
  assert.equal(skill(same, name).level, "acquis");
  assert.equal(same.memory.skills.filter((item) => C.sameItem(item.name, name)).length, 1);
});

test("notions and facts added on both sides are all there; a notion forgotten on one side goes", () => {
  const { course } = merge(versions(
    (page) => {
      C.upsertSkill(page.memory, { name: "Notion d’ici", level: "fragile" }, { today: "2026-11-03" });
      C.rememberFacts(page.memory, { retenir: ["Fait d’ici"] });
      page.memory.journal.push({ id: "functions-write", title: "Écrire une fonction", date: "2026-11-03" });
    },
    (saved) => {
      C.upsertSkill(saved.memory, { name: "Notion d’ailleurs", level: "acquis" }, { today: "2026-11-03" });
      C.removeSkill(saved.memory, "Appeler une fonction avec des arguments");
      C.rememberFacts(saved.memory, { retenir: ["Fait d’ailleurs"] });
      saved.memory.journal.push({ id: "functions-return", title: "Arguments", date: "2026-11-03" });
    }
  ));
  assert.deepEqual(course.memory.skills.slice(0, 2).map((item) => item.name).sort(), ["Notion d’ailleurs", "Notion d’ici"]);
  assert.equal(skill(course, "Appeler une fonction avec des arguments"), undefined);
  assert.deepEqual([...course.memory.facts].sort(), ["Fait d’ailleurs", "Fait d’ici"]);
  assert.deepEqual(ids(course.memory.journal).sort(), ["functions-return", "functions-write", "loops"]);
});

test("a notion forgotten on one side and read again on the other stays", () => {
  const name = "Appeler une fonction avec des arguments";
  const kept = (first, second) => skill(merge(versions(first, second)).course, name)?.level;
  const forget = (course) => { C.removeSkill(course.memory, name); };
  const read = (course) => { C.upsertSkill(course.memory, { name, level: "solide" }, { today: "2026-11-03" }); };
  assert.equal(kept(forget, read), "solide");
  assert.equal(kept(read, forget), "solide");
  assert.equal(kept(forget, () => {}), undefined);
});

test("the merge keeps the objects the page holds, the reply being written included", () => {
  const { base, page, saved } = versions((course) => {
    session(course).messages.push(message("question", "user", "2026-11-03T10:00:00.000Z"));
    session(course).messages.push(message("reply", "tutor", "2026-11-03T10:00:01.000Z", { content: "Une bou", pending: true }));
  }, (course) => {
    validate(course, "functions-write");
    session(course).status = "completed";
    session(course).messages.push(message("call-1", "user", "2026-11-03T09:00:00.000Z", { voice: true }), message("call-2", "tutor", "2026-11-03T09:00:02.000Z", { voice: true }));
  });
  const course = page.courses[0];
  const held = { course, session: session(course), messages: session(course).messages, reply: session(course).messages.at(-1), first: session(course).messages[0] };
  const { news } = merge({ base, page, saved });
  assert.equal(page.courses[0], held.course);
  assert.equal(session(page.courses[0]), held.session);
  assert.equal(held.session.messages, held.messages);
  assert.equal(held.messages[0], held.first);
  assert.equal(held.messages.at(-1), held.reply);
  assert.equal(held.reply.pending, true);
  assert.deepEqual(ids(held.messages).slice(-4), ["call-1", "call-2", "question", "reply"], "in time order");
  assert.equal(held.session.status, "completed");
  assert.equal(news.messages, 2);
});

test("an exchange that came in between never cuts a question from its answer", () => {
  // The learner handed in a run here; another tab, then a call, added their own exchanges after the same message.
  const attempt = message("attempt", "user", "2026-11-03T10:00:00.000Z", { run: { status: "ok" } });
  const verdict = message("verdict", "tutor", "2026-11-03T10:00:30.000Z", { content: "```kenobi-verdict\nresultat: reussi\n```\nBravo." });
  const other = [message("other-1", "user", "2026-11-03T10:00:10.000Z"), message("other-2", "tutor", "2026-11-03T10:00:20.000Z")];
  const add = (...list) => (course) => { session(course).messages.push(...list.map(clone)); };

  const base = clone(demo);
  add(attempt)(base.courses[0]);
  const writing = merge(versions(add({ ...verdict, pending: true }), add(...other), base));
  assert.deepEqual(ids(session(writing.course).messages).slice(-4), ["attempt", "verdict", "other-1", "other-2"]);
  assert.equal(C.answersAttempt(session(writing.course), "verdict"), true, "the verdict still answers the attempt");

  const reading = merge(versions(add(...other), add(verdict), base));
  assert.deepEqual(ids(session(reading.course).messages).slice(-4), ["attempt", "verdict", "other-1", "other-2"], "the same order from the other side");
});

test("exchanges added on both sides after the same message are put in time order", () => {
  const pair = (name, hour) => [message(`${name}-1`, "user", `2026-11-03T${hour}:00:00.000Z`), message(`${name}-2`, "tutor", `2026-11-03T${hour}:00:05.000Z`)];
  const { course } = merge(versions(
    (page) => session(page).messages.push(...pair("a", "09"), ...pair("c", "11")),
    (saved) => session(saved).messages.push(...pair("b", "10"), ...pair("d", "12"))
  ));
  assert.deepEqual(ids(session(course).messages).slice(-8), ["a-1", "a-2", "b-1", "b-2", "c-1", "c-2", "d-1", "d-2"]);
});

test("messages taken back by a retry do not return, and what this page saved without knowing it is not doubled", () => {
  const failed = [message("ask", "user", "2026-11-03T10:00:00.000Z"), message("fail", "tutor", "2026-11-03T10:00:01.000Z", { error: true })];
  const base = clone(demo);
  session(base.courses[0]).messages.push(...failed);
  const retried = merge(versions((page) => {
    session(page).messages.splice(-2, 2, message("again", "user", "2026-11-03T10:01:00.000Z"));
  }, (saved) => { saved.memory.nextFocus = "Ailleurs."; }, base));
  assert.deepEqual(ids(session(retried.course).messages).slice(-1), ["again"]);
  assert.equal(session(retried.course).messages.some((item) => item.id === "ask"), false);

  // The answer of the save was lost: the saved state holds this page's message, the version it started from does not.
  const lost = merge(versions(
    (page) => session(page).messages.push(message("ask", "user", "2026-11-03T10:00:00.000Z"), message("answer", "tutor", "2026-11-03T10:00:05.000Z")),
    (saved) => session(saved).messages.push(message("ask", "user", "2026-11-03T10:00:00.000Z"))
  ));
  assert.deepEqual(ids(session(lost.course).messages).slice(-2), ["ask", "answer"]);
});

test("a session opened on each side: both are kept, with their messages", () => {
  const opened = (id) => (course) => {
    course.sessions.push({ ...C.createSession(course, "functions-write", new Date("2026-11-03T10:00:00Z"), id), messages: [message(`${id}-1`, "user", "2026-11-03T10:00:00.000Z")] });
  };
  const { news, course } = merge(versions(opened("session-page"), opened("session-saved")));
  assert.deepEqual(ids(course.sessions).sort(), ["session-functions-1", "session-loops-2", "session-page", "session-saved"]);
  assert.equal(news.messages, 1);
});

const pack = (id, extra = {}) => ({ id, number: 1, madeAt: "2026-12-18", items: ["Notion a", "Notion b", "Notion c"], attempts: 0, status: "todo", ...extra });

test("a review passed on one side is done on both, whatever the other side tried", () => {
  const base = clone(demo);
  base.courses[0].memory.recalls = [pack("recall-1")];
  const { course } = merge(versions(
    (page) => Object.assign(page.memory.recalls[0], { attempts: 1, triedAt: "2026-12-20" }),
    (saved) => Object.assign(saved.memory.recalls[0], { attempts: 2, triedAt: "2026-12-19", status: "done", doneAt: "2026-12-19" }),
    base
  ));
  assert.deepEqual(course.memory.recalls, [pack("recall-1", { attempts: 2, triedAt: "2026-12-20", status: "done", doneAt: "2026-12-19" })]);
});

test("two pages that open on the same memory make one pack of its weak notions, not two", () => {
  const twin = (id, items) => (course) => { course.memory.recalls = [pack(id, { items })]; };
  const { course } = merge(versions(twin("recall-1-10", ["Notion a", "Notion b", "Notion c"]), twin("recall-1-20", ["notion B", "Notion c", "Notion a"])));
  assert.deepEqual(ids(course.memory.recalls), ["recall-1-20"], "the one already saved");

  const started = merge(versions((page) => {
    twin("recall-1-10", ["Notion a", "Notion b", "Notion c"])(page);
    page.sessions.push(C.createRecallSession(page, page.memory.recalls[0], new Date("2026-12-18T10:00:00Z"), "session-recall"));
  }, twin("recall-1-20", ["Notion a", "Notion b", "Notion c"])));
  assert.deepEqual(ids(started.course.memory.recalls).sort(), ["recall-1-10", "recall-1-20"], "a pack already started stays with its session");
});

test("a course deleted on one side goes, unless the other side worked in it", () => {
  const withSecond = clone(demo);
  withSecond.courses.push({ ...clone(demo.courses[0]), id: "second" });
  const drop = (_course, state) => { state.courses = state.courses.filter((item) => item.id !== "second"); };
  const opened = (_course, state) => {
    state.courses[1].updatedAt = "2026-12-30T10:00:00.000Z";
    state.courses[1].memory.lastSessionId = "session-loops-2";
  };
  const worked = (_course, state) => { session(state.courses[1]).messages.push(message("new", "user", "2026-12-30T10:00:00.000Z")); };

  const elsewhere = merge(versions(() => {}, drop, withSecond));
  assert.deepEqual([ids(elsewhere.page.courses), elsewhere.news.removed], [["python"], ["second"]]);
  assert.deepEqual(ids(merge(versions(opened, drop, withSecond)).page.courses), ["python"], "having it on screen is not a change");
  assert.deepEqual(ids(merge(versions(drop, opened, withSecond)).page.courses), ["python"], "nor is it on the other side");
  assert.deepEqual(ids(merge(versions(worked, drop, withSecond)).page.courses), ["python", "second"], "an exchange not saved yet is not thrown away");
  assert.deepEqual(ids(merge(versions(drop, worked, withSecond)).page.courses), ["python", "second"]);
});

test("a course deleted here, then imported again elsewhere, comes back", () => {
  const without = { ...clone(demo), courses: [] };
  const { page, news } = merge(versions(() => {}, (_course, state) => { state.courses.push(clone(demo.courses[0])); }, without));
  assert.deepEqual(ids(page.courses), ["python"]);
  assert.deepEqual(news.added, ["python"]);
});

test("the course on screen is the page's own, the rest of the state follows the same rules", () => {
  const { page } = merge(versions(
    (_course, state) => { state.activeCourseId = "python"; state.updatedAt = "2026-11-04T10:00:00.000Z"; },
    (_course, state) => { state.activeCourseId = "ailleurs"; state.updatedAt = "2026-11-05T10:00:00.000Z"; state.builtinCourses = ["python", "linux"]; }
  ));
  assert.equal(page.activeCourseId, "python");
  assert.equal(page.updatedAt, "2026-11-05T10:00:00.000Z");
  assert.deepEqual(page.builtinCourses, ["python", "linux"]);
});

test("two sessions that share an identifier are never mixed up", () => {
  const base = clone(demo);
  const twin = (title, text) => ({ ...C.createSession(base.courses[0], "loops", new Date("2026-11-03T10:00:00Z"), "session-1"), title, messages: [message(text, "user", "2026-11-03T10:00:00.000Z")] });
  base.courses[0].sessions.push(twin("Première", "first"), twin("Deuxième", "second"));
  const { course } = merge(versions(() => {}, (saved) => {
    saved.sessions.filter((item) => item.id === "session-1")[1].messages.push(message("second-reply", "tutor", "2026-11-03T10:00:05.000Z"));
  }, base));
  const [first, second] = course.sessions.filter((item) => item.id === "session-1");
  assert.deepEqual([first.title, ids(first.messages)], ["Première", ["first"]]);
  assert.deepEqual([second.title, ids(second.messages)], ["Deuxième", ["second", "second-reply"]]);
});

test("random changes on both sides lose nothing, double nothing, and settle once saved", () => {
  let seed = 7;
  const random = (count) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % count; };
  const lessons = demo.courses[0].modules.flatMap((module) => ids(module.lessons));
  const act = (side, step, course) => {
    const at = new Date(Date.UTC(2026, 11, 1, 10, step)).toISOString();
    const kind = random(5);
    if (kind === 0) validate(course, lessons[random(lessons.length)]);
    else if (kind === 1) C.upsertSkill(course.memory, { name: `Notion ${random(6)}`, level: C.SKILL_LEVELS[random(4)] }, { today: at.slice(0, 10) });
    else if (kind === 2) C.rememberFacts(course.memory, { retenir: [`Fait ${side} ${step}`] });
    else if (kind === 3) course.sessions.push(C.createSession(course, "functions-write", new Date(at), `session-${side}-${step}`));
    else course.sessions[random(course.sessions.length)].messages.push(message(`${side}-${step}-q`, "user", at), message(`${side}-${step}-r`, "tutor", at));
  };
  for (let round = 0; round < 200; round += 1) {
    const base = clone(demo);
    const page = clone(base);
    const saved = clone(base);
    for (let step = 0; step < 6; step += 1) {
      if (random(2)) act("page", step, page.courses[0]);
      if (random(2)) act("saved", step, saved.courses[0]);
    }
    const all = (state) => state.courses[0].sessions.flatMap((item) => ids(item.messages));
    const expected = [...new Set([...all(page), ...all(saved)])].sort();
    const done = (state) => lessons.filter((id) => statusOf(state.courses[0], id) === "done");
    const validated = [...new Set([...done(page), ...done(saved)])].sort();
    const facts = [...new Set([...(page.courses[0].memory.facts || []), ...(saved.courses[0].memory.facts || [])])].sort();
    C.mergeStates(base, page, saved);
    assert.deepEqual(all(page).sort(), expected);
    assert.deepEqual(done(page).sort(), validated);
    assert.deepEqual([...(page.courses[0].memory.facts || [])].sort(), facts);
    assert.equal(new Set(page.courses[0].memory.skills.map((item) => item.name)).size, page.courses[0].memory.skills.length);
    // The other page then reads what this one saved: it has nothing of its own left, so it ends up the same.
    const other = clone(saved);
    C.mergeStates(saved, other, clone(page));
    assert.deepEqual(other, page);
  }
});

test("server-sent events are read whatever the line ends and wherever the pieces are cut", () => {
  const events = [["delta", { text: "Bonjour\u00a0: é" }], ["delta", { text: "deux\nlignes" }], ["done", { elapsed: 1.5 }]];
  for (const end of ["\n", "\r\n", "\r"]) {
    const stream = events.map(([type, data]) => `event: ${type}${end}data: ${JSON.stringify(data)}${end}${end}`).join("");
    for (const size of [1, 2, 3, 7, stream.length]) {
      const read = C.eventReader();
      const seen = [];
      for (let at = 0; at < stream.length; at += size) seen.push(...read(stream.slice(at, at + size)), ...read(""));
      assert.deepEqual(seen.map((event) => [event.type, event.data]), events, `${JSON.stringify(end)}, pieces of ${size}`);
    }
  }
});

test("comments, unnamed events and data that is not JSON do not stop the reading", () => {
  const read = C.eventReader();
  assert.deepEqual(read(": ping\n\ndata: {\"a\": 1}\n\nevent: delta\ndata: <html>\n\nevent: delta\ndata: {\"b\":\ndata: 2}\n\nevent: done\n"),
    [{ type: "message", data: { a: 1 } }, { type: "delta", data: { b: 2 } }]);
});

// A session where everything happens: instructions said again, attempts, verdicts, QCM answered or not, two replies in a
// row, a reply that failed, one being written.
function busySession() {
  let id = 0;
  const say = (role, content, extra = {}) => ({ id: `m${(id += 1)}`, role, createdAt: "2026-12-30T10:00:00.000Z", content, ...extra });
  const task = (expected, file = "") => `Essaie.\n\n\`\`\`kenobi-exercice\n${file ? `fichier: ${file}\n` : ""}attendu: ${expected}\n\`\`\``;
  const verdict = (result, more = "") => `\`\`\`kenobi-verdict\nresultat: ${result}\n\`\`\`\nVoilà.${more}`;
  const quiz = "Quoi ?\n\n```kenobi-qcm\nquestion: Quoi ?\nchoix: a\nchoix: b\nreponse: 1\n```";
  const run = { run: { status: "error" }, reason: "exercise" };
  return { id: "s", status: "active", messages: [
    say("tutor", quiz), say("user", "a", { qcm: { messageId: "m1", choice: "a", correct: true } }),
    say("tutor", task("bonjour", "a.py")), say("user", "Voilà", run), say("tutor", verdict("pas-encore", `\n\n${task("bonjour")}`)),
    say("user", "Voilà", { attempt: 2 }), say("tutor", verdict("reussi", `\n\n${task("au revoir")}`)),
    say("user", "Une question"), say("tutor", verdict("reussi")), say("tutor", quiz),
    say("user", "Voilà", run), say("tutor", "Kenobi n’a pas pu répondre.", { error: true }), say("tutor", verdict("sortie-juste")),
    say("user", "Voilà", run), say("tutor", `${verdict("reussi")}\n\n${task("la suite")}`, { pending: true })
  ] };
}

test("a session read in one pass says what each message would say on its own", () => {
  const session = busySession();
  const reading = C.readSession(session);
  assert.equal(reading.latestQuiz, C.latestQuiz(session));
  assert.ok(reading.answering.size > 2 && reading.tasks.size === 2 && reading.quizAnswers.size === 1, "the session has something to say");
  for (const { id, role, content, pending, error } of session.messages) {
    assert.deepEqual(reading.tasks.get(id) || null, C.taskState(session, id), id);
    assert.equal(reading.quizAnswers.get(id) || null, C.quizAnswer(session, id), id);
    if (role !== "tutor") continue;
    assert.equal(reading.answering.has(id), C.answersAttempt(session, id), id);
    const block = C.extractKenobiBlocks(content).blocks.find((item) => item.type === "exercice");
    if (block && !pending && !error) assert.equal(!reading.tasks.has(id), C.repeatsOpenTask(session, id, block.fields), `${id}: said again`);
  }
  assert.deepEqual(C.readSession(null), { tasks: new Map(), answering: new Set(), quizAnswers: new Map(), latestQuiz: null });
});
