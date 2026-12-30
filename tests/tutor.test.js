// Behaviour of browser/tutor.js that has no Python counterpart: loading as a classic script, the lazy providers,
// AbortSignal and the `today` option. Parity with tutor.py is proved in tests/test_parity_tutor.py.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Tutor = require("../browser/tutor.js");

const SOURCE = path.join(__dirname, "..", "browser", "tutor.js");
const AI = { provider: "custom", label: "Service de test", kind: "openai", baseUrl: "http://127.0.0.1:9/v1", model: "stub",
  apiKey: "cle", keySource: "saved", reasoning: "none", configured: true, keyless: true };

function state() {
  return {
    version: 1,
    activeCourseId: "git",
    courses: [{
      id: "git", title: "Git", description: "", tools: { terminal: true, language: "shell", file: "exercice.sh" },
      modules: [{ id: "module-1", title: "Commits", description: "", lessons: [{ id: "l1", title: "Commit", status: "current", duration: 20 }] }],
      sessions: [{ id: "session-1", title: "Commit", startedAt: "", updatedAt: "", duration: 0, status: "active", lessonId: "l1",
        summary: "", messages: [{ id: "m1", role: "user", createdAt: "", content: "Bonjour" }] }],
      memory: { lastSessionId: null, acquired: [], toReview: [], nextFocus: "", notes: "" },
    }],
  };
}

class ProviderError extends Error {
  constructor(status, message, code = "") {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.code = code;
  }
}

async function drain(events) {
  const items = [];
  for await (const item of events) items.push(item);
  return items;
}

test("loading the tutor does not load the providers", () => {
  assert.equal(Object.keys(require.cache).some((file) => file.endsWith(`${path.sep}providers.js`)), false);
  assert.equal(globalThis.KenobiTutor, Tutor);
  assert.match(Tutor.buildSystem(state(), "session-1", { today: "2026-11-24" }), /Tu es Kenobi/);
});

test("as a classic script, the tutor uses the KenobiShared and KenobiProviders globals", async () => {
  const seen = [];
  const sandbox = {
    KenobiShared: require("../browser/shared.js"),
    KenobiProviders: {
      ProviderError,
      async *streamChat(config, system, messages, options) {
        seen.push(options);
        yield ["delta", "Salut"];
        yield ["done", { model: config.model }];
      },
    },
  };
  vm.runInNewContext(fs.readFileSync(SOURCE, "utf8"), sandbox, { filename: SOURCE });
  const events = await drain(sandbox.KenobiTutor.streamReply(state(), { sessionId: "session-1", message: "Bonjour" }, { ai: AI }));
  assert.deepEqual(JSON.parse(JSON.stringify(events)), [["delta", { text: "Salut" }], ["done", { mode: "api", model: "stub", truncated: false }]]);
  assert.equal(seen[0].maxTokens, 4000);
});

test("the abort signal reaches the provider and a cancelled reply is not an error to remember", async () => {
  const controller = new AbortController();
  const providers = {
    ProviderError,
    async *streamChat(config, system, messages, options) {
      assert.equal(options.signal, controller.signal);
      yield ["delta", "Je "];
      controller.abort();
      if (options.signal.aborted) throw new ProviderError(499, "Réponse interrompue.", "cancelled");
    },
  };
  const before = Tutor.status(AI);
  const events = Tutor.streamReply(state(), { sessionId: "session-1", message: "Bonjour" }, { ai: AI, signal: controller.signal, providers });
  await assert.rejects(drain(events), (error) => error.name === "ChatError" && error.status === 499 && error.message === "Réponse interrompue.");
  assert.deepEqual(Tutor.status(AI), before);
});

test("a raw AbortError is a cancelled reply too", async () => {
  const providers = {
    async *streamChat() {
      yield ["delta", "Je "];
      throw Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    },
  };
  const events = Tutor.streamReply(state(), { sessionId: "session-1", message: "Bonjour" }, { ai: AI, providers });
  await assert.rejects(drain(events), (error) => error.name === "ChatError" && error.status === 499);
  assert.equal(Tutor.status(AI).problem, "");
});

test("leaving the stream early closes the provider stream", async () => {
  let closed = false;
  const providers = {
    async *streamChat() {
      try {
        yield ["delta", "Un"];
        yield ["delta", "Deux"];
      } finally {
        closed = true;
      }
    },
  };
  for await (const [kind] of Tutor.streamReply(state(), { sessionId: "session-1", message: "Bonjour" }, { ai: AI, providers })) {
    assert.equal(kind, "delta");
    break;
  }
  assert.equal(closed, true);
});

test("a turn changes neither the state nor the saved messages", async () => {
  const value = state();
  const copy = JSON.parse(JSON.stringify(value));
  const providers = { async *streamChat() { yield ["done", {}]; } };
  await drain(Tutor.streamReply(value, { sessionId: "session-1", message: "Encore" }, { ai: AI, providers, phone: true, learner: { name: "Léa" } }));
  assert.deepEqual(value, copy);
});

test("a turn reads each old reply once, however long the session is", async () => {
  const value = state();
  const session = value.courses[0].sessions[0];
  let reads = 0;
  session.contract = { objective: "Lire", criteria: [] };
  session.messages = Array.from({ length: 300 }, (_, index) => (index % 2
    ? { id: `u${index}`, role: "user", content: `Une question ${index}` }
    : { id: `t${index}`, role: "tutor", get content() { if (index < 200) reads += 1; return `Fais-le.\n\n\`\`\`kenobi-exercice\nattendu: ${index}\n\`\`\``; } }));
  const sent = [];
  const providers = { async *streamChat(config, system, messages) { sent.push([system, messages]); yield ["done", {}]; } };
  await drain(Tutor.streamReply(value, { sessionId: "session-1", message: "Je bloque" }, { ai: AI, providers }));
  assert.equal(reads, 100); // the replies before the history window: only the search of the instruction in progress reads them
  assert.match(sent[0][0], /- Attendu : 298/);
  assert.match(sent[0][1].at(-1).content, /une consigne est en cours/);
});

test("the notions of a recall are found in one pass over the memory", () => {
  const value = state();
  let reads = 0;
  value.courses[0].memory.skills = Array.from({ length: 200 }, (_, index) => ({
    level: "fragile", get name() { reads += 1; return `Notion ${index}`; } }));
  value.courses[0].memory.recalls = [{ id: "recall-1", items: Array.from({ length: 40 }, (_, index) => `notion ${index * 5}`) }];
  Object.assign(value.courses[0].sessions[0], { recallId: "recall-1", lessonId: "" });
  const context = Tutor.buildContext(value, "session-1", { today: "2026-12-31" });
  assert.match(context, /  - Notion 0 \(fragile\)\n  - Notion 5 \(fragile\)/);
  assert.ok(reads < 200 * 6, `${reads} reads of 200 names`);
});

test("the badge shows the last error of the model plugged now, and a passing one fades", async () => {
  const failing = (code) => ({ ProviderError, async complete() { throw new ProviderError(502, `Erreur ${code}.`, code); } });
  const refuse = (ai, code) => assert.rejects(Tutor.testConnection(ai, { providers: failing(code) }));
  const other = { ...AI, model: "autre" };
  await refuse(AI, "auth");
  assert.equal(Tutor.status(AI).problem, "Erreur auth.");
  assert.equal(Tutor.status(other).problem, "");
  assert.equal(Tutor.status({ ...AI, apiKey: "autre" }).problem, "");
  await Tutor.testConnection(other, { providers: { ProviderError, async complete() { return ["ok", {}]; } } });
  assert.equal(Tutor.status(AI).problem, "Erreur auth.", "the success of another model says nothing of this one");
  await refuse(other, "rate");
  const now = Date.now;
  try {
    Date.now = () => now() + 3600 * 1000;
    assert.equal(Tutor.status(other).problem, "", "a limit reached an hour ago");
    assert.equal(Tutor.status(AI).problem, "Erreur auth.", "a refused key stays refused");
  } finally {
    Date.now = now;
  }
  await Tutor.testConnection(AI, { providers: { ProviderError, async complete() { return ["ok", {}]; } } });
  assert.equal(Tutor.status(AI).problem, "");
});

test("today is an ISO date, a Date, or the local date", () => {
  const context = (today) => Tutor.buildContext(state(), "session-1", { today });
  assert.match(context("2026-11-24"), /Date : mardi 24 novembre 2026\./);
  assert.match(context(new Date(2026, 10, 8, 23, 30)), /Date : dimanche 8 novembre 2026\./);
  const now = new Date();
  assert.match(context(null), new RegExp(`Date : ${Tutor.internals.frenchDate(now)}\\.`));
  assert.throws(() => context("2026-02-30"), RangeError);
  assert.throws(() => context("24/11/2026"), RangeError);
});

test("the providers are required only when a reply is asked", async () => {
  const events = Tutor.streamReply(state(), { sessionId: "session-1", message: "  " }, { ai: AI });
  await assert.rejects(drain(events), (error) => error.name === "ChatError" && error.status === 400);
  await assert.rejects(Tutor.testConnection({ ...AI, configured: false }), (error) => error.status === 409);
});

test("the date of the page is used when it is a real date, the local date otherwise", async () => {
  const system = async (today) => {
    const sent = [];
    const providers = { async *streamChat(config, prompt) { sent.push(prompt); yield ["done", {}]; } };
    await drain(Tutor.streamReply(state(), { sessionId: "session-1", message: "Bonjour", today }, { ai: AI, providers }));
    return sent[0];
  };
  assert.match(await system("2026-11-20"), /Date : vendredi 20 novembre 2026\./);
  assert.match(await system("2024-02-29"), /Date : jeudi 29 février 2024\./);
  const local = new RegExp(`Date : ${Tutor.internals.frenchDate(new Date())}\\.`);
  for (const unreadable of ["2026-02-30", "demain", 5, null, "0000-01-01", "2026-11-2", "2026-11-20\n", undefined]) {
    assert.match(await system(unreadable), local, String(unreadable));
  }
});

test("the end of a reply says whether it was cut", async () => {
  const done = async (value) => {
    const providers = { async *streamChat() { yield ["delta", "Début"]; yield ["done", value]; } };
    const events = await drain(Tutor.streamReply(state(), { sessionId: "session-1", message: "Bonjour" }, { ai: AI, providers }));
    return events[events.length - 1][1];
  };
  assert.equal((await done({ model: "stub", truncated: true })).truncated, true);
  assert.equal((await done({ model: "stub", truncated: false })).truncated, false);
  assert.equal((await done({ model: "stub" })).truncated, false);
});

test("a very long line of spaces is not a heading that costs more than its length", () => {
  for (const line of ["## " + " ".repeat(200000) + "x", "##" + " ".repeat(200000), "## " + "#".repeat(200000) + " ".repeat(200000) + "#"]) {
    const start = Date.now();
    Tutor.internals.headingLine(line, 4);
    assert.ok(Date.now() - start < 1000);
  }
  assert.deepEqual(Tutor.internals.headingLine("## Module 2 — Branches ##  ", 4), [2, "Module 2 — Branches"]);
  assert.deepEqual(Tutor.internals.headingLine("##Module", 4), null);
  assert.deepEqual(Tutor.internals.headingLine("##### x", 4), null);
});
