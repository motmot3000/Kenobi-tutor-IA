// Calls of browser/backend.js for tests/test_parity_routes.py: its tables of routes, and its answers to requests sent one
// after the other by a page that has just opened, on a fake IndexedDB, with the files of the repository.
"use strict";

const { PAGE, freshProfile } = require("../web-fixture.js");

function tables() {
  return freshProfile().tab.Backend._internals.routes();
}

async function ask(requests) {
  const { Backend } = freshProfile().tab;
  const answers = [];
  for (const { method, path, headers, body } of requests) {
    const response = await Backend.handle(new URL(path.replace(/^\//, ""), PAGE).href, { method, headers: headers || {}, body: body ?? undefined });
    const picked = Object.fromEntries(["Allow", "Content-Type", "Content-Disposition"].map((name) => [name, response.headers.get(name)]));
    answers.push({ status: response.status, headers: picked, text: await response.text() });
  }
  return answers;
}

// Whether each size passes on its route: null, or the words of the refusal.
function weigh(sizes) {
  const { checkSize } = freshProfile().tab.Backend._internals;
  return sizes.map(([path, size]) => {
    try {
      checkSize(path, size);
      return null;
    } catch (error) {
      return [error.status, error.message];
    }
  });
}

function freeIds(cases) {
  const { freeId } = freshProfile().tab.Backend._internals;
  return cases.map(([id, taken]) => freeId(id, new Set(taken)));
}

module.exports = { tables, ask, weigh, freeIds };
