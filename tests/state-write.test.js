// The web version saves its state as one locked step (browser/backend.js saveState): one writer at a time, and a removed
// course leaves nothing behind if the state cannot be written.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Backend, Store, api, post, currentTag, ifMatch, sleep, withLatency } = require("./web-fixture.js");

test("two saves on the same version: one wins, the other is told to reload", async () => {
  const state = await (await api("state")).json();
  const tag = await currentTag();
  const first = structuredClone(state);
  const second = structuredClone(state);
  first.courses[0].memory.notes = "Onglet A";
  second.courses[0].memory.notes = "Onglet B";
  const answers = await withLatency(() => Promise.all([
    post("state", first, ifMatch(tag)), post("state", second, ifMatch(tag))
  ]));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  const winner = answers[0].status === 200 ? "Onglet A" : "Onglet B";
  assert.equal((await (await api("state")).json()).courses[0].memory.notes, winner);
  const refused = await answers.find((answer) => answer.status === 409).json();
  assert.equal(refused.conflict, true);
  assert.equal(refused.tag, await currentTag());
});

test("saves run one after the other, a failed one does not block the next", async () => {
  const order = [];
  const failure = Backend._internals.withStateLock(async () => { order.push("first"); await sleep(10); throw new Error("boom"); });
  const next = Backend._internals.withStateLock(async () => { order.push("second"); return "done"; });
  await assert.rejects(failure, /boom/);
  assert.equal(await next, "done");
  assert.deepEqual(order, ["first", "second"]);
});

test("a state that cannot be written leaves the removed course, its document and the trash alone", async () => {
  const state = await (await api("state")).json();
  const extra = structuredClone(state.courses[0]);
  extra.id = "cours-test";
  extra.title = "Cours test";
  state.courses.push(extra);
  assert.equal((await post("state", state, ifMatch(await currentTag()))).status, 200);
  await Store.set("doc:cours-test", "# Document du cours");
  const before = await Store.get("state");

  state.courses = state.courses.filter((course) => course.id !== "cours-test");
  const original = Store.set;
  Store.set = async (key, value) => {
    if (key === "state") throw new Error("QuotaExceededError");
    return original(key, value);
  };
  let failed;
  try {
    failed = await post("state", state, ifMatch(before.tag));
  } finally {
    Store.set = original;
  }
  assert.equal(failed.status, 500);
  assert.equal(await Store.get("doc:cours-test"), "# Document du cours");
  assert.deepEqual(await Store.get("state"), before);
  assert.deepEqual((await Store.get("trash")) || [], []);

  assert.equal((await post("state", state, ifMatch(before.tag))).status, 200);
  assert.equal(await Store.get("doc:cours-test"), undefined, "the document left its key once the state was written");
  const [entry] = await Store.get("trash");
  assert.equal(entry.course.id, "cours-test");
  assert.equal(entry.document, "# Document du cours");
});

test("two tabs of the web version on the same browser: neither undoes what the other validated", async () => {
  const { bootApp } = require("./support/app_harness.js");
  const open = () => bootApp({ backend: "browser", answer: (url, init) => (url.startsWith("api/state") ? api(url.slice(4), init) : null) });
  const tabA = await open();
  const tabB = await open();
  const lesson = (state) => state.courses.find((course) => course.id === "python").modules[0].lessons[0];
  const { id } = lesson(await (await api("state")).json());

  tabB.run(`state.activeCourseId = "python"; toggleLesson(${JSON.stringify(id)}); course().memory.profile = ["Depuis B."]`);
  await tabB.run("persist()");
  tabA.run("state.activeCourseId = 'python'; course().memory.nextFocus = 'Depuis A.'");
  assert.equal(await tabA.run("persist()"), true, "refused once, merged, then saved");
  const saved = await (await api("state")).json();
  assert.equal(lesson(saved).status, "done");
  const { memory } = saved.courses.find((course) => course.id === "python");
  assert.deepEqual([memory.profile, memory.nextFocus], [["Depuis B."], "Depuis A."]);
  await tabB.run("checkRemoteState()");
  assert.equal(tabB.json("course().memory.nextFocus"), "Depuis A.");
});
