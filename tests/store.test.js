// The browser store (browser/store.js) against a fake IndexedDB: reconnection, honest failures, quota, transactions.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeIDB } = require("./idb_fake.js");

function freshStore(options) {
  const idb = createFakeIDB(options);
  globalThis.indexedDB = idb;
  delete require.cache[require.resolve("../browser/store.js")];
  return { idb, Store: require("../browser/store.js") };
}

test("a connection closed by the browser is opened again by the next operation", async () => {
  const { idb, Store } = freshStore();
  await Store.set("note", "one");
  idb.abnormalClose("kenobi");
  assert.equal(await Store.get("note"), "one");
  idb.silentClose("kenobi");
  await Store.set("note", "two");
  assert.equal(idb.read("kenobi", "note"), "two", "reopened even when the page was not told");
  idb.versionChange("kenobi");
  assert.equal(await Store.get("note"), "two");
  assert.equal(Store.available(), true);
});

test("a blocked open does not switch the store to memory for good", async () => {
  const { idb, Store } = freshStore({ blockOpenOnce: true });
  await Store.set("note", "kept");
  assert.equal(Store.available(), true);
  assert.equal(idb.read("kenobi", "note"), "kept");
});

test("when the database cannot be opened, writes fail loudly and reads find nothing", async () => {
  const { Store } = freshStore({ openError: "InvalidStateError" });
  assert.equal(await Store.get("note"), undefined);
  assert.equal(Store.available(), false);
  assert.equal(await Store.persistent(), false);
  assert.equal(await Store.ready(), false);
  await assert.rejects(Store.set("note", "lost"), (error) => error.name === "StorageError" && error.status === 507
    && /navigation privée/.test(error.message));
  await assert.rejects(Store.replace("note", () => true, "lost"), (error) => error.name === "StorageError");
  assert.deepEqual(await Store.keys(), []);
  await Store.remove("note");
});

test("data that only a newer Kenobi can open are not taken for no data", async () => {
  const { Store } = freshStore({ openError: "VersionError" });
  await assert.rejects(Store.get("state"), (error) => error.name === "StorageError" && /recharge la page/.test(error.message));
  await assert.rejects(Store.set("state", {}), (error) => /recharge la page/.test(error.message));
});

test("before any operation the store does not claim to know, and says so once it tried", async () => {
  const { Store } = freshStore();
  assert.equal(await Store.ready(), true);
  assert.equal(await Store.persistent(), true);
  assert.equal(Store.available(), true);
});

test("a full browser storage is a 507 with a French message, not an internal error", async () => {
  const { idb, Store } = freshStore();
  await Store.set("note", "fits");
  idb.fail((operation) => operation.type === "put", new DOMException("The quota has been exceeded.", "QuotaExceededError"));
  await assert.rejects(Store.set("note", "too big"), (error) => error.name === "StorageError" && error.status === 507
    && /plus de place/.test(error.message));
  assert.equal(idb.read("kenobi", "note"), "fits");
  await Store.set("note", "fits again");
});

test("replace writes only when the stored value is still the one that was read", async () => {
  const { Store } = freshStore();
  assert.equal(await Store.replace("slot", (stored) => stored === undefined, "first"), true);
  assert.equal(await Store.replace("slot", (stored) => stored === undefined, "second"), false);
  assert.equal(await Store.get("slot"), "first");
  assert.equal(await Store.replace("slot", (stored) => stored === "first", "third"), true);
  assert.equal(await Store.get("slot"), "third");
});

// Another tab of the same browser: its own copy of store.js on the same database.
function otherTab() {
  delete require.cache[require.resolve("../browser/store.js")];
  return require("../browser/store.js");
}

test("a transaction reads, then writes, before any other tab: no change is lost", async () => {
  const { Store: a } = freshStore();
  const b = otherTab();
  const add = (store, name) => store.atomic(function* (kv) {
    const names = (yield kv.get("names")) || [];
    yield kv.put([...names, name], "names");
    return names.length;
  });
  const ranks = await Promise.all([add(a, "one"), add(b, "two"), add(a, "three"), add(b, "four")]);
  assert.deepEqual((await a.get("names")).sort(), ["four", "one", "three", "two"]);
  assert.deepEqual(ranks.sort(), [0, 1, 2, 3], "each one saw what the one before had written");
});

test("what a transaction throws undoes everything it wrote, and comes out as it is", async () => {
  const { idb, Store } = freshStore();
  await Store.set("note", "before");
  class Refusal extends Error {}
  await assert.rejects(Store.atomic(function* (kv) {
    yield kv.put("after", "note");
    yield kv.put("new", "other");
    throw new Refusal("no");
  }), Refusal);
  await assert.rejects(Store.atomic(function* (kv) {
    kv.put("after", "note");
    throw new Refusal("with a request still to come");
  }), Refusal);
  assert.equal(await Store.get("note"), "before");
  assert.equal(idb.has("kenobi", "other"), false);
  idb.fail((operation) => operation.type === "put" && operation.key === "other", new DOMException("The quota has been exceeded.", "QuotaExceededError"));
  await assert.rejects(Store.atomic(function* (kv) {
    yield kv.put("after", "note");
    yield kv.put("new", "other");
  }), (error) => error.name === "StorageError" && error.status === 507);
  assert.equal(await Store.get("note"), "before", "a write refused by the browser takes the ones before it back");
});

test("a transaction starts again on a connection the browser had closed", async () => {
  const { idb, Store } = freshStore();
  await Store.set("count", 1);
  idb.silentClose("kenobi");
  await Store.atomic(function* (kv) { yield kv.put((yield kv.get("count")) + 1, "count"); });
  assert.equal(await Store.get("count"), 2);
});

test("without a database a transaction that writes fails, one that only reads finds nothing", async () => {
  const { Store } = freshStore({ openError: "InvalidStateError" });
  await assert.rejects(Store.atomic(function* (kv) { yield kv.put(1, "note"); }), (error) => error.name === "StorageError" && error.status === 507);
  assert.equal(await Store.atomic(function* (kv) { return yield kv.get("note"); }, "readonly"), undefined);
});

test("an open that gets no answer is said after a while, and goes on when the other tab lets go", async (context) => {
  const { idb, Store } = freshStore({ holdOpens: true });
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };
  const outcomes = [];
  const watch = (name, promise) => promise.then(() => outcomes.push(`${name} ok`), (error) => outcomes.push(`${name} ${error.name} ${error.status}`));
  watch("read", Store.get("note"));
  watch("write", Store.set("note", "lost"));
  context.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(outcomes, [], "a short wait is not a failure");
  context.mock.timers.tick(10000);
  await settle();
  assert.deepEqual(outcomes.sort(), ["read StorageError 503", "write StorageError 503"], "neither waits for ever, nor finds nothing");
  assert.equal(Store.available(), false);
  await assert.rejects(Store.get("note"), (error) => /ferme les autres onglets/.test(error.message));
  assert.equal(idb.opens, 1, "the open under way is not asked for again");
  assert.equal(await Store.ready(), false);
  assert.equal(await Store.persistent(), false);

  idb.releaseOpens();
  context.mock.timers.reset();
  await Store.set("note", "kept");
  assert.equal(Store.available(), true);
  assert.equal(idb.read("kenobi", "note"), "kept");
});
