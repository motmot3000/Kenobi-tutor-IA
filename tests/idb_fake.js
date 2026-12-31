// A small fake IndexedDB for the Node tests of the web version (store.js, vault.js, backend.js).
// Requests and transactions are asynchronous, transactions run one after the other and are undone when they abort, the
// values are copied in and out, and the faults of a real browser can be provoked: a refused open, an open that never
// answers, a connection closed behind the page's back, a version change, a quota error.
"use strict";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createFakeIDB({ latency = 2, openError = null, blockOpenOnce = false, holdOpens = false } = {}) {
  const databases = new Map();
  const faults = [];
  const slowdowns = [];
  const held = [];
  let delay = latency;
  let holding = holdOpens;
  let blockedAlready = false;
  let opens = 0;
  let transactions = 0;

  // The next operations matching `match({type, key})` fail with `error` (once, or `times` times).
  function fail(match, error, times = 1) {
    faults.push({ match, error, times });
  }

  // The next operation matching `match({type, key})` takes `ms` more milliseconds.
  function slow(match, ms) {
    slowdowns.push({ match, ms });
  }

  function extraDelay(operation) {
    const index = slowdowns.findIndex((item) => item.match(operation));
    return index < 0 ? 0 : slowdowns.splice(index, 1)[0].ms;
  }

  function takeFault(operation) {
    const index = faults.findIndex((fault) => fault.match(operation));
    if (index < 0) return null;
    const fault = faults[index];
    fault.times -= 1;
    if (fault.times <= 0) faults.splice(index, 1);
    return fault.error;
  }

  function transaction(entry, name, mode) {
    const queue = [];
    let over = false;
    let aborted = false;
    const enqueue = (type, key, action) => {
      if (over) throw new DOMException("The transaction has finished.", "TransactionInactiveError");
      if (mode !== "readwrite" && (type === "put" || type === "delete")) throw new DOMException("The transaction is read-only.", "ReadOnlyError");
      const request = { result: undefined, error: null, onsuccess: null, onerror: null };
      queue.push({ request, type, key, action });
      return request;
    };
    const tx = {
      oncomplete: null, onerror: null, onabort: null, error: null, objectStore: () => store,
      abort() {
        if (over) throw new DOMException("The transaction has finished.", "InvalidStateError");
        over = true;
        aborted = true;
      }
    };
    const store = {
      transaction: tx,
      get: (key) => enqueue("get", key, (data) => structuredClone(data.get(key))),
      put: (value, key) => {
        const copy = structuredClone(value);
        return enqueue("put", key, (data) => { data.set(key, copy); return key; });
      },
      delete: (key) => enqueue("delete", key, (data) => { data.delete(key); }),
      getAllKeys: () => enqueue("getAllKeys", "", (data) => [...data.keys()].sort())
    };
    setTimeout(() => {
      entry.chain = entry.chain.then(async () => {
        const before = new Map(entry.stores.get(name));
        const undo = (error) => {
          over = true;
          entry.stores.set(name, before);
          tx.error = error;
          if (tx.onabort) tx.onabort({ target: tx });
        };
        for (const item of queue) {
          if (aborted) {
            // What was still to come fails first, as in a browser: the page hears of the abort after that.
            if (tx.onerror) tx.onerror({ target: { error: new DOMException("The transaction was aborted.", "AbortError") } });
            break;
          }
          await sleep(delay + extraDelay({ type: item.type, key: item.key }));
          const error = takeFault({ type: item.type, key: item.key });
          if (error) {
            item.request.error = error;
            if (item.request.onerror) item.request.onerror({ target: item.request });
            if (tx.onerror) tx.onerror({ target: item.request });
            undo(error);
            return;
          }
          item.request.result = item.action(entry.stores.get(name));
          if (item.request.onsuccess) item.request.onsuccess({ target: item.request });
        }
        if (aborted) {
          undo(null);
          return;
        }
        over = true;
        if (tx.oncomplete) tx.oncomplete({ target: tx });
      });
    }, 0);
    return tx;
  }

  function connection(entry) {
    const db = {
      closed: false,
      onversionchange: null,
      onclose: null,
      objectStoreNames: { contains: (name) => entry.stores.has(name) },
      createObjectStore(name) { entry.stores.set(name, new Map()); return {}; },
      close() { db.closed = true; entry.connections.delete(db); },
      transaction(name, mode = "readonly") {
        if (db.closed) throw new DOMException("The connection is closed.", "InvalidStateError");
        if (!entry.stores.has(name)) throw new DOMException("No such store.", "NotFoundError");
        transactions += 1;
        return transaction(entry, name, mode);
      }
    };
    return db;
  }

  return {
    fail,
    slow,
    get opens() { return opens; },
    get transactions() { return transactions; },
    // How long each operation takes from now on, in milliseconds.
    set latency(ms) { delay = ms; },
    open(name, version) {
      opens += 1;
      const request = { result: undefined, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      setTimeout(() => {
        if (openError) {
          request.error = new DOMException("Open refused (fake IndexedDB)", openError);
          if (request.onerror) request.onerror({ target: request });
          return;
        }
        if (!databases.has(name)) databases.set(name, { version: 0, stores: new Map(), connections: new Set(), chain: Promise.resolve() });
        const entry = databases.get(name);
        const connect = () => {
          const db = connection(entry);
          entry.connections.add(db);
          request.result = db;
          if (entry.version < version) {
            const oldVersion = entry.version;
            entry.version = version;
            if (request.onupgradeneeded) request.onupgradeneeded({ target: request, oldVersion });
          }
          if (request.onsuccess) request.onsuccess({ target: request });
        };
        if (holding) {
          held.push(connect);
          if (request.onblocked) request.onblocked({ target: request });
        } else if (blockOpenOnce && !blockedAlready) {
          blockedAlready = true;
          if (request.onblocked) request.onblocked({ target: request });
          setTimeout(connect, 30);
        } else {
          connect();
        }
      }, latency);
      return request;
    },
    // The opens held by `holdOpens` go on, as when the tab that kept the old version closes.
    releaseOpens() {
      holding = false;
      for (const connect of held.splice(0)) connect();
    },
    // Another connection asks for an upgrade: every open connection hears "versionchange".
    versionChange(name) {
      for (const db of [...databases.get(name).connections]) if (db.onversionchange) db.onversionchange({});
    },
    // The browser closes the connection without the page asking (site data cleared).
    abnormalClose(name) {
      const entry = databases.get(name);
      for (const db of [...entry.connections]) {
        db.closed = true;
        entry.connections.delete(db);
        if (db.onclose) db.onclose({});
      }
    },
    // Closes the connection with no event at all (the worst case: the page is not told).
    silentClose(name) {
      const entry = databases.get(name);
      for (const db of [...entry.connections]) { db.closed = true; entry.connections.delete(db); }
    },
    has(name, key) {
      const entry = databases.get(name);
      return Boolean(entry && entry.stores.has("kv") && entry.stores.get("kv").has(key));
    },
    read(name, key) {
      const entry = databases.get(name);
      return entry && entry.stores.has("kv") ? entry.stores.get("kv").get(key) : undefined;
    },
    keys(name) {
      const entry = databases.get(name);
      return entry && entry.stores.has("kv") ? [...entry.stores.get("kv").keys()] : [];
    }
  };
}

module.exports = { createFakeIDB, sleep };
