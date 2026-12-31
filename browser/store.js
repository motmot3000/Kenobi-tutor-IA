// Key-value storage of the web version: IndexedDB, one database per site.
// Holds the state (courses, sessions, memory), the documents of imported courses, the settings and the
// encrypted secrets (vault.js). Nothing leaves the browser from here.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KenobiStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const DB_NAME = "kenobi";
  const DB_VERSION = 1; // a new schema is a new step in onupgradeneeded, never an edit of a published one
  const STORE = "kv";
  const OPEN_WAIT_MS = 10000; // under the time the page gives to a request (app.js), so that the reason reaches it

  const MESSAGES = {
    quota: "Le navigateur n’a plus de place pour Kenobi : exporte une sauvegarde, puis libère de l’espace (données d’autres sites, anciens cours).",
    unavailable: "Ce navigateur ne laisse pas Kenobi enregistrer ses données (navigation privée ou stockage bloqué) : rien n’est gardé d’une visite à l’autre.",
    version: "Kenobi a été mis à jour dans un autre onglet : recharge la page.",
    held: "Le navigateur n’arrive pas à ouvrir les données de Kenobi : ferme les autres onglets de Kenobi, puis recharge la page.",
    failed: "Le navigateur n’a pas pu écrire dans son stockage : réessaie, ou recharge la page."
  };

  // A failure of the browser's storage, with a message the learner can act on (never an "internal error").
  class StorageError extends Error {
    constructor(message, status = 500) {
      super(message);
      this.name = "StorageError";
      this.status = status;
    }
  }

  let db = null;       // the open connection
  let opening = null;  // the open in progress
  let failure = null;  // why the database could not be opened, until an open works again

  function connect() {
    return new Promise((resolve, reject) => {
      let late = false;
      const settle = (connection, error = null) => {
        clearTimeout(wait);
        if (late) opening = null;
        db = connection;
        failure = connection ? null : (error || new Error("IndexedDB"));
        resolve(connection);
      };
      // `blocked` is not a failure: the open goes on when the other connections let go. But a tab that never does would
      // leave everything waiting: past this delay every operation is told why, until the browser answers at last.
      const wait = setTimeout(() => {
        late = true;
        failure = new StorageError(MESSAGES.held, 503);
        reject(failure);
      }, OPEN_WAIT_MS);
      let request;
      try {
        request = root.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        settle(null, error);
        return;
      }
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        const connection = request.result;
        const forget = () => { if (db === connection) db = null; };
        // A closed connection is dropped, so the next operation opens a new one.
        connection.onversionchange = () => { connection.close(); forget(); };
        connection.onclose = forget;
        settle(connection);
      };
      request.onerror = () => settle(null, request.error);
    });
  }

  function open() {
    if (db) return Promise.resolve(db);
    if (!opening) {
      opening = connect();
      opening.then(() => { opening = null; }, () => {}); // given up: kept, no second open is asked for meanwhile
    }
    return opening;
  }

  function unavailable() {
    return new StorageError(failure?.name === "VersionError" ? MESSAGES.version : MESSAGES.unavailable, 507);
  }

  function translate(error) {
    if (error instanceof StorageError) return error;
    const name = error?.name;
    if (name === "QuotaExceededError") return new StorageError(MESSAGES.quota, 507);
    if (["UnknownError", "AbortError", "InvalidStateError", "TransactionInactiveError"].includes(name)) return new StorageError(MESSAGES.failed);
    return error;
  }

  function transact(connection, mode, action) {
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction(STORE, mode);
      const store = transaction.objectStore(STORE);
      let result;
      const request = action(store);
      if (request) request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = (event) => reject(event?.target?.error || transaction.error || new Error("IndexedDB"));
      transaction.onabort = () => reject(transaction.error || new Error("IndexedDB"));
    });
  }

  // Without a database, reads find nothing and writes fail: nothing is ever "saved" in a place that is lost on reload.
  // A database that only a newer Kenobi can open is not empty: reading it fails too.
  async function run(mode, action) {
    for (let attempt = 0; ; attempt += 1) {
      const connection = await open();
      if (!connection) {
        if (mode === "readwrite" || failure?.name === "VersionError") throw unavailable();
        return undefined;
      }
      try {
        return await transact(connection, mode, action);
      } catch (error) {
        // The connection was closed under us (site data cleared, version change): open it again, once.
        if (error?.name === "InvalidStateError" && attempt === 0) {
          if (db === connection) db = null;
          continue;
        }
        throw translate(error);
      }
    }
  }

  const get = (key) => run("readonly", (store) => store.get(key));

  async function set(key, value) {
    await run("readwrite", (store) => store.put(value, key));
  }

  async function remove(key) {
    if (!(await open())) return;
    await run("readwrite", (store) => store.delete(key));
  }

  // Several reads and writes as one step that no other tab can cut in two: the way tabs avoid overwriting each other.
  // `steps` is a generator that yields the requests it makes on the store it is given, and gets their results back.
  // What it throws undoes all it wrote. Its answer is the one of `atomic`.
  async function atomic(steps, mode = "readwrite") {
    let answer;
    let refusal = null;
    try {
      await run(mode, (store) => {
        const iterator = steps(store);
        const next = (result) => {
          try {
            const step = iterator.next(result);
            if (step.done) answer = step.value;
            else step.value.onsuccess = () => next(step.value.result);
          } catch (error) {
            refusal = error;
            store.transaction.abort();
          }
        };
        next();
        return null;
      });
    } catch (error) {
      throw refusal || error;
    }
    return answer;
  }

  // Writes `value` only if `expected(stored value)` is true. Answers whether it wrote.
  const replace = (key, expected, value) => atomic(function* (store) {
    if (!expected(yield store.get(key))) return false;
    yield store.put(value, key);
    return true;
  });

  async function keys(prefix = "") {
    const all = await run("readonly", (store) => store.getAllKeys());
    return (all || []).map(String).filter((key) => key.startsWith(prefix));
  }

  const ready = () => open().then(Boolean, () => false);

  async function persistent() {
    // Ask the browser to keep this site's data under storage pressure (granted silently or not at all).
    if (!(await ready())) return false;
    try {
      if (root.navigator?.storage?.persist && !(await root.navigator.storage.persisted())) await root.navigator.storage.persist();
    } catch { /* optional */ }
    return true;
  }

  // Exact once an operation (or `ready()`) has tried to open the database.
  return { get, set, remove, replace, atomic, keys, ready, persistent, available: () => !failure, StorageError };
});
