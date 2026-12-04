// The browser store (browser/store.js) against a fake IndexedDB: reconnection, honest failures, quota.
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
