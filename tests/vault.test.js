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

test("a tab kept « for this visit » follows the choice made in another one, and can still change it", async () => {
  for (const chosen of ["device", "passphrase"]) {
    const { idb, tab } = profile();
    const [a, b] = [tab(), tab()];
    await a.Vault.setMode("session");
    await a.Vault.set("ai", "key-of-the-visit");
    await b.Vault.setMode(chosen, PASSPHRASE);
    await b.Vault.set("voice:mistral", "key-saved");
    const status = await a.Vault.status();
    assert.deepEqual([status.mode, status.locked], [chosen, chosen === "passphrase"], "the page shows what is chosen now");
    assert.equal(await a.Vault.get("ai"), "key-of-the-visit", "the key of the visit still serves in its tab");
    if (chosen === "passphrase") assert.equal(await a.Vault.unlock(PASSPHRASE), true);
    assert.equal(await a.Vault.get("voice:mistral"), "key-saved");
    await a.Vault.set("voice:elevenlabs", "typed-now");
    await a.Vault.set("voice:elevenlabs", "");
    assert.deepEqual(idb.read("kenobi", "vault").names, ["voice:mistral"], "a key kept for the visit is not written by a choice made elsewhere");
    assert.equal((await a.Vault.setMode("device")).mode, "device", "no endless « try again »");
    assert.equal((await a.Vault.setMode("session")).mode, "session");
    assert.equal((await b.Vault.status()).mode, "session");
  }
});

test("the keys of the visit follow the choice made in their own tab, even after one made elsewhere", async () => {
  const { tab } = profile();
  const [a, b, c] = [tab(), tab(), tab()];
  await a.Vault.setMode("session");
  await a.Vault.set("ai", "key-of-the-visit");
  await a.Vault.set("voice:mistral", "older");
  await b.Vault.setMode("device");
  await b.Vault.set("voice:mistral", "newer");
  await a.Vault.setMode("device");
  assert.deepEqual([await c.Vault.get("ai"), await c.Vault.get("voice:mistral")], ["key-of-the-visit", "newer"], "what is stored wins");
});

test("« for this visit only » chosen in one tab: nothing stays stored, and each open tab goes on with the keys it had read", async () => {
  const { idb, tab } = profile();
  const [a, b] = [tab(), tab()];
  await a.Vault.set("ai", "key-ai");
  assert.equal(await b.Vault.get("ai"), "key-ai");
  await a.Vault.setMode("session");
  assert.equal(idb.has("kenobi", "vault"), false);
  assert.equal((await b.Vault.status()).mode, "session");
  assert.equal(await b.Vault.get("ai"), "key-ai", "the conversation of this tab goes on");
  const c = tab();
  assert.equal((await c.Vault.status()).mode, "session");
  assert.equal(await c.Vault.get("ai"), "", "a new tab has none");
});

test("forgetting the keys in one tab empties the others, whatever the mode", async () => {
  for (const mode of ["session", "device", "passphrase"]) {
    const { tab } = profile();
    const [a, b, c] = [tab(), tab(), tab()];
    await a.Vault.set("ai", "key-ai");
    for (const other of [b, c]) await other.Vault.get("ai");
    await a.Vault.setMode(mode, PASSPHRASE);
    // In « this visit only », the second tab has followed the change and has a key of its own; the third one has not yet.
    if (mode === "session") await b.Vault.set("voice:mistral", "typed-in-b");
    await a.Vault.clearAll();
    assert.equal(await b.Vault.has("voice:mistral"), false, mode);
    for (const [name, one] of Object.entries({ a, b, c })) {
      if (mode === "passphrase" && one !== a) assert.equal(await one.Vault.unlock(PASSPHRASE), true);
      assert.equal(await one.Vault.get("ai"), "", `${mode}, tab ${name}`);
      assert.deepEqual(await one.Vault.lost(), [], `${mode}, tab ${name}`);
      assert.equal((await one.Vault.status()).mode, mode, `${mode}, tab ${name}: the chosen mode stays`);
    }
    await b.Vault.set("ai", "key-again");
    assert.equal(await b.Vault.get("ai"), "key-again", "the next key is kept");
  }
});

test("« for this visit only » that cannot be stored changes nothing, now and after a reload", async () => {
  const { idb, tab } = profile();
  const a = tab();
  await a.Vault.set("ai", "key-ai");
  idb.fail((operation) => operation.type === "delete" && operation.key === "vault", new DOMException("Transient failure.", "UnknownError"));
  await assert.rejects(a.Vault.setMode("session"), (error) => error.name === "StorageError");
  assert.equal((await a.Vault.status()).mode, "device");
  assert.equal(idb.has("kenobi", "vault-mode"), false, "the choice went back with the rest");
  await a.Vault.clearAll();
  assert.equal((await tab().Vault.status()).mode, "device");
});

test("a choice left behind by an earlier failure goes with the keys", async () => {
  const { idb, tab } = profile();
  const a = tab();
  await a.Vault.set("ai", "key-ai");
  await a.Store.set("vault-mode", "session"); // an earlier version could leave it beside a vault it had not removed
  assert.equal((await a.Vault.status()).mode, "device", "the saved keys win");
  await a.Vault.clearAll();
  assert.equal(idb.has("kenobi", "vault-mode"), false);
  assert.equal((await a.Vault.status()).mode, "device");
  assert.equal((await tab().Vault.status()).mode, "device");
});

// A tab whose machine is busy: each of its calls to the store starts late, and other tabs write in between.
function slowDown(tab, ms) {
  for (const name of ["get", "set", "remove", "replace", "atomic"]) {
    const original = tab.Store[name];
    if (original) tab.Store[name] = async (...args) => { await sleep(ms); return original(...args); };
  }
}

test("a tab that reads the vault while another one forgets it never says that keys are lost", async () => {
  for (const delay of [5, 20, 35]) {
    const { tab } = profile({ latency: 0 });
    const [a, b] = [tab(), tab()];
    await a.Vault.set("ai", "key-ai");
    slowDown(b, 15);
    const reading = b.Vault.lost();
    await sleep(delay);
    await a.Vault.clearAll();
    assert.deepEqual(await reading, [], `forgotten after ${delay} ms`);
  }
});

test("a vault written while another tab forgets everything comes with the key that opens it", async () => {
  for (const delay of [5, 20, 35, 50]) {
    const { tab } = profile({ latency: 0 });
    const [a, b, c] = [tab(), tab(), tab()];
    await a.Vault.set("ai", "key-ai");
    await a.Vault.setMode("session");
    await b.Vault.set("voice:mistral", "key-voice");
    slowDown(b, 15);
    const saving = b.Vault.setMode("device");
    await sleep(delay);
    await a.Vault.clearAll();
    await saving;
    assert.deepEqual(await c.Vault.lost(), [], `forgotten after ${delay} ms`);
  }
});

test("a write that other tabs keep overtaking is refused with what to do", async () => {
  const { tab } = profile();
  const [a, b] = [tab(), tab()];
  await a.Vault.set("ai", "key-ai");
  const { atomic } = a.Store;
  let turns = 0;
  a.Store.atomic = async (steps, mode) => {
    if (mode !== "readonly") await b.Vault.set("noise", String(turns += 1));
    return atomic(steps, mode);
  };
  await assert.rejects(a.Vault.set("ai", "key-late"), (error) => error.name === "VaultError" && error.status === 409 && /réessaie/.test(error.message));
  assert.equal(turns, 3);
  a.Store.atomic = atomic;
  await a.Vault.set("ai", "key-late");
  assert.deepEqual([await b.Vault.get("ai"), await b.Vault.get("noise")], ["key-late", "3"]);
});

test("without Web Crypto a key is refused with what to do, and there is nothing to encrypt when there is no key", async (context) => {
  const { idb, tab } = profile();
  const { crypto } = globalThis;
  context.after(() => Object.defineProperty(globalThis, "crypto", { value: crypto, configurable: true, writable: true }));
  Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: (array) => crypto.getRandomValues(array) }, configurable: true, writable: true });
  const a = tab();
  await assert.rejects(a.Vault.set("ai", "key-ai"), (error) => error.name === "VaultError" && error.status === 400 && /pour cette visite seulement/.test(error.message));
  await a.Vault.set("ai", "");
  assert.equal(idb.has("kenobi", "vault"), false);
  await assert.rejects(a.Vault.setMode("passphrase", PASSPHRASE), /pour cette visite seulement/);
  await a.Vault.setMode("session");
  await a.Vault.set("ai", "key-ai");
  await a.Vault.clearAll();
  assert.equal(await a.Vault.get("ai"), "");
});
