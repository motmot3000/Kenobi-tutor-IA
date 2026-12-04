// The vault of the web version (browser/vault.js): several tabs on one browser profile, failed changes, forgetting.
// Each "tab" has its own copy of store.js and vault.js, all on the same fake IndexedDB.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeIDB, sleep } = require("./idb_fake.js");

const PASSPHRASE = "une phrase assez longue";

function profile(options) {
  const idb = createFakeIDB(options);
  globalThis.indexedDB = idb;
  const tab = () => {
    for (const file of ["store.js", "vault.js"]) delete require.cache[require.resolve(`../browser/${file}`)];
    const Store = require("../browser/store.js");
    const Vault = require("../browser/vault.js");
    return { Store, Vault };
  };
  return { idb, tab };
}

test("a tab that loaded the vault earlier does not erase what another tab saved", async () => {
  const { tab } = profile();
  const [a, b, c] = [tab(), tab(), tab()];
  await a.Vault.status();
  await b.Vault.status();
  await a.Vault.set("ai", "key-of-a");
  await b.Vault.set("voice:mistral", "key-of-b");
  assert.equal(await c.Vault.get("ai"), "key-of-a");
  assert.equal(await c.Vault.get("voice:mistral"), "key-of-b");
  assert.equal(await a.Vault.get("voice:mistral"), "key-of-b", "the first tab sees the key of the second");
});

test("writes started together, in one tab or in two, all stay", async () => {
  const { tab } = profile();
  const [a, b, c] = [tab(), tab(), tab()];
  await Promise.all([a.Vault.set("ai", "1"), a.Vault.set("voice:mistral", "2"), a.Vault.set("voice:elevenlabs", "3")]);
  await Promise.all([a.Vault.set("voice:local", "4"), b.Vault.set("extra", "5")]);
  for (const [name, value] of [["ai", "1"], ["voice:mistral", "2"], ["voice:elevenlabs", "3"], ["voice:local", "4"], ["extra", "5"]]) {
    assert.equal(await c.Vault.get(name), value, name);
  }
});

test("a read that starts while the vault is loading waits for it, and a write then keeps the other keys", async () => {
  const current = profile();
  const { tab } = current;
  const first = tab();
  await first.Vault.set("ai", "key-ai");
  await first.Vault.set("voice:mistral", "key-mistral");
  const { idb } = current;
  const second = tab();
  idb.slow((operation) => operation.type === "get" && operation.key === "vault-device-key", 40);
  const reading = second.Vault.get("ai");
  await sleep(15); // the load is half way: the record is read, the keys are not decrypted yet
  const [read] = await Promise.all([reading, second.Vault.set("voice:elevenlabs", "key-eleven")]);
  assert.equal(read, "key-ai", "no empty answer during the load");
  const third = tab();
  assert.deepEqual([await third.Vault.get("ai"), await third.Vault.get("voice:mistral"), await third.Vault.get("voice:elevenlabs")],
    ["key-ai", "key-mistral", "key-eleven"]);
});

test("a tab still on « device » cannot undo a passphrase chosen in another tab", async () => {
  const { idb, tab } = profile();
  const [a, b, c] = [tab(), tab(), tab()];
  await a.Vault.set("ai", "key-ai");
  assert.equal((await b.Vault.status()).mode, "device");
  await a.Vault.setMode("passphrase", PASSPHRASE);
  await assert.rejects(b.Vault.set("voice:mistral", "late"), (error) => error.name === "VaultLocked");
  assert.equal(idb.read("kenobi", "vault").mode, "passphrase");
  const status = await c.Vault.status();
  assert.equal(status.mode, "passphrase");
  assert.equal(status.locked, true);
  assert.equal(await c.Vault.unlock(PASSPHRASE), true);
  assert.equal(await c.Vault.get("ai"), "key-ai");
});

test("a failed change of mode changes nothing: the mode, the keys and the choice stay", async () => {
  const { idb, tab } = profile();
  const visit = tab();
  await visit.Vault.setMode("session");
  await visit.Vault.set("ai", "key-of-the-visit");
  await assert.rejects(visit.Vault.setMode("passphrase", "court"), /trop courte/);
  assert.equal((await visit.Vault.status()).mode, "session");
  assert.equal(await visit.Vault.get("ai"), "key-of-the-visit");
  assert.equal(idb.read("kenobi", "vault-mode"), "session");
  await visit.Vault.set("voice:mistral", "typed-after-the-error");
  assert.equal(idb.has("kenobi", "vault"), false, "nothing is written in the visit-only mode");

  const device = profile();
  const other = device.tab();
  await other.Vault.set("ai", "key-of-the-device");
  await assert.rejects(other.Vault.setMode("passphrase", "court"), /trop courte/);
  await assert.rejects(other.Vault.setMode("inconnu"), /Mode inconnu/);
  assert.equal((await other.Vault.status()).mode, "device");
  assert.equal(await other.Vault.get("ai"), "key-of-the-device");
});

test("a mode change that cannot be stored leaves the keys where they were", async () => {
  const { idb, tab } = profile();
  const a = tab();
  await a.Vault.set("ai", "key-ai");
  idb.fail((operation) => operation.type === "put" && operation.key === "vault", new DOMException("The quota has been exceeded.", "QuotaExceededError"));
  await assert.rejects(a.Vault.setMode("passphrase", PASSPHRASE), (error) => error.name === "StorageError");
  assert.equal((await a.Vault.status()).mode, "device");
  assert.equal(await a.Vault.get("ai"), "key-ai");
  assert.equal(idb.read("kenobi", "vault").mode, "device");
});

test("forgetting the keys keeps the passphrase mode, and the next key is protected by the same phrase", async () => {
  const { idb, tab } = profile();
  const [a, b] = [tab(), tab()];
  await a.Vault.setMode("passphrase", PASSPHRASE);
  await a.Vault.set("ai", "key-ai");
  const salt = idb.read("kenobi", "vault").salt;
  await a.Vault.clearAll();
  const status = await a.Vault.status();
  assert.equal(status.mode, "passphrase");
  assert.equal(status.locked, false);
  assert.equal(await a.Vault.get("ai"), "");
  assert.equal(idb.read("kenobi", "vault").salt, salt, "same salt");
  await a.Vault.set("voice:mistral", "key-voice");
  assert.equal((await b.Vault.status()).mode, "passphrase");
  assert.equal((await b.Vault.status()).locked, true, "the key typed after forgetting is not readable without the phrase");
  assert.equal(await b.Vault.unlock(PASSPHRASE), true);
  assert.equal(await b.Vault.get("voice:mistral"), "key-voice");
});

test("forgetting a locked vault clears it, and the mode goes back to the default one", async () => {
  const { idb, tab } = profile();
  const [a, b] = [tab(), tab()];
  await a.Vault.setMode("passphrase", PASSPHRASE);
  await a.Vault.set("ai", "key-ai");
  assert.equal((await b.Vault.status()).locked, true);
  await b.Vault.clearAll();
  assert.equal((await b.Vault.status()).mode, "device");
  assert.equal(idb.has("kenobi", "vault"), false);
  assert.equal(await b.Vault.get("ai"), "");
});

test("forgetting the keys of a visit keeps the visit-only mode", async () => {
  const { tab } = profile();
  const visit = tab();
  await visit.Vault.setMode("session");
  await visit.Vault.set("ai", "key-ai");
  await visit.Vault.clearAll();
  assert.equal((await visit.Vault.status()).mode, "session");
  assert.equal(await visit.Vault.get("ai"), "");
});

test("a failed read of the device key is an error, not an empty vault that the next write overwrites", async () => {
  const { idb, tab } = profile();
  const a = tab();
  await a.Vault.set("ai", "key-ai");
  const b = tab();
  const transient = () => idb.fail((operation) => operation.type === "get" && operation.key === "vault-device-key",
    new DOMException("Transient failure.", "UnknownError"));
  transient();
  await assert.rejects(b.Vault.get("ai"), (error) => error.name === "StorageError");
  transient();
  await assert.rejects(b.Vault.set("voice:mistral", "key-voice"), (error) => error.name === "StorageError");
  assert.equal(await b.Vault.get("ai"), "key-ai", "the next read works and finds the key");
  await b.Vault.set("voice:mistral", "key-voice");
  const c = tab();
  assert.equal(await c.Vault.get("ai"), "key-ai");
  assert.equal(await c.Vault.get("voice:mistral"), "key-voice");
});

test("a lost device key is reported, the names stay known, and typing the key again repairs the vault", async () => {
  const { tab } = profile();
  const a = tab();
  await a.Vault.set("ai", "key-ai");
  await a.Vault.set("voice:mistral", "key-voice");
  await a.Store.remove("vault-device-key");
  const b = tab();
  assert.equal(await b.Vault.get("ai"), "");
  assert.equal(await b.Vault.has("ai"), false);
  assert.deepEqual((await b.Vault.lost()).sort(), ["ai", "voice:mistral"]);
  assert.equal((await b.Vault.status()).locked, false, "lost is not locked");
  await b.Vault.set("ai", "key-again");
  assert.deepEqual(await b.Vault.lost(), ["voice:mistral"]);
  const c = tab();
  assert.equal(await c.Vault.get("ai"), "key-again");
});

test("two tabs generating the device key together keep one key, and both can read the vault", async () => {
  const { tab } = profile();
  const [a, b, c] = [tab(), tab(), tab()];
  await Promise.all([a.Vault.set("ai", "key-ai"), b.Vault.set("voice:mistral", "key-voice")]);
  assert.equal(await c.Vault.get("ai"), "key-ai");
  assert.equal(await c.Vault.get("voice:mistral"), "key-voice");
  assert.equal(await c.Vault.status().then((status) => status.locked), false);
  assert.deepEqual(await c.Vault.lost(), []);
});

test("without any storage the vault says so, and the visit-only mode still works", async () => {
  const { tab } = profile({ openError: "InvalidStateError" });
  const a = tab();
  const status = await a.Vault.status();
  assert.equal(status.persistent, false);
  await assert.rejects(a.Vault.set("ai", "key-ai"), (error) => error.name === "StorageError");
  await a.Vault.setMode("session");
  await a.Vault.set("ai", "key-ai");
  assert.equal(await a.Vault.get("ai"), "key-ai");
});

test("locking and unlocking a passphrase vault", async () => {
  const { tab } = profile();
  const a = tab();
  await a.Vault.setMode("passphrase", PASSPHRASE);
  await a.Vault.set("ai", "key-ai");
  await a.Vault.lock();
  await assert.rejects(a.Vault.get("ai"), (error) => error.name === "VaultLocked");
  assert.equal(await a.Vault.has("ai"), true, "the name of a locked key is still known");
  assert.equal(await a.Vault.unlock("mauvaise phrase"), false);
  assert.equal(await a.Vault.unlock(PASSPHRASE), true);
  assert.equal(await a.Vault.get("ai"), "key-ai");
});
