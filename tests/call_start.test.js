const test = require("node:test");
const assert = require("node:assert/strict");
const {
  flushAll, sse, createEnv, startCall, initCall, element, speak, advance, hanging, notice, status, callWithTurn
} = require("./call_harness.js");

// ── Time limits ─────────────────────────────────────────────────────────────

test("a turn that never answers is given up with a notice, and its request is cancelled", async () => {
  const { env, turn } = await callWithTurn();
  assert.equal(status(env), "Réfléchit");
  advance(env.world, 58000);
  await flushAll();
  assert.equal(turn.signal.aborted, false);
  advance(env.world, 3000);
  await flushAll();
  assert.equal(turn.signal.aborted, true);
  assert.match(notice(env), /Kenobi ne répond pas/);
  assert.equal(status(env), "Écoute");
});

test("a turn that keeps sending events is not given up", async () => {
  const { env, turn } = await callWithTurn();
  for (let index = 0; index < 4; index += 1) {
    advance(env.world, 30000);
    turn.stream.push(sse("delta", { text: "Un instant. " }));
    await flushAll();
  }
  assert.equal(turn.signal.aborted, false);
  assert.equal(notice(env).includes("ne répond pas"), false);
});

test("the availability check shows « Vérification… », then gives up and says so", async () => {
  const env = createEnv();
  env.world.routes["api/health"] = hanging;
  initCall(env);
  env.api.open();
  await flushAll();
  assert.equal(status(env), "Vérification…");
  advance(env.world, 9000);
  await flushAll();
  assert.equal(status(env), "Indisponible");
  assert.equal(element(env, "call-start").disabled, true);
  assert.match(notice(env), /ne répond pas/);
  assert.equal(env.api.active(), false);
});

test("a server error on the availability check is a server problem, not a missing model", async () => {
  const env = createEnv();
  env.world.routes["api/health"] = () => ({ ok: false, status: 500, json: async () => ({ error: "Erreur interne de Kenobi." }) });
  initCall(env);
  env.api.open();
  await flushAll();
  assert.equal(status(env), "Indisponible");
  assert.match(notice(env), /ne répond pas/);
  assert.doesNotMatch(notice(env), /Branche d’abord un modèle/);
});

test("the web version, which has no server, does not blame one", async () => {
  const env = createEnv();
  env.sandbox.KENOBI_BACKEND = "browser";
  env.world.routes["api/health"] = hanging;
  initCall(env);
  env.api.open();
  await flushAll();
  advance(env.world, 9000);
  await flushAll();
  assert.match(notice(env), /Kenobi ne répond pas dans ce navigateur : recharge la page\./);
  assert.doesNotMatch(notice(env), /serveur/i);
});

test("a browser without the audio features is called too old, without naming them", async () => {
  const env = createEnv();
  env.sandbox.AudioWorkletNode = undefined;
  initCall(env);
  env.api.open();
  await flushAll();
  assert.equal(status(env), "Indisponible");
  assert.match(notice(env), /^Ce navigateur est trop ancien pour l’appel : mets-le à jour ou essaie-en un autre\.$/);
});

test("a page that is not secure says where to open Kenobi", async () => {
  const env = createEnv();
  env.sandbox.isSecureContext = false;
  assert.equal(await startCall(env), false);
  assert.equal(notice(env), "Le micro demande une page sûre\u00a0: ouvre Kenobi sur l’ordinateur qui l’héberge (http://127.0.0.1) ou en HTTPS.");
});

test("a save queue that never ends does not hold the turn back for ever", async () => {
  const env = createEnv();
  await startCall(env, { beforeTurn: () => new Promise(() => {}) });
  await speak(env);
  assert.equal(env.world.turns.length, 0);
  advance(env.world, 8000);
  await flushAll();
  assert.equal(env.world.turns.length, 1);
});

// ── Microphone and audio errors ─────────────────────────────────────────────

test("a missing microphone is reported in French as a missing microphone", async () => {
  const env = createEnv();
  env.world.mic.error = new DOMException("Requested device not found", "NotFoundError");
  assert.equal(await startCall(env), false);
  assert.match(notice(env), /Aucun micro détecté/);
  assert.equal(notice(env).includes("Requested"), false);
});

test("a refused microphone keeps its message, a busy one has its own", async () => {
  const denied = createEnv();
  denied.world.mic.error = new DOMException("Permission denied", "NotAllowedError");
  await startCall(denied);
  assert.equal(notice(denied), "Micro refusé : autorise-le pour cette page dans le navigateur, puis rappelle.");
  const busy = createEnv();
  busy.world.mic.error = new DOMException("Could not start audio source", "NotReadableError");
  await startCall(busy);
  assert.match(notice(busy), /autre application/);
});

test("a worklet that does not load is not blamed on the microphone", async () => {
  const env = createEnv();
  env.world.worklet.error = new DOMException("Unable to load a worklet's module.", "AbortError");
  assert.equal(await startCall(env), false);
  assert.equal(notice(env).startsWith("Micro"), false);
  assert.equal(notice(env).includes("worklet"), false);
  assert.match(notice(env), /Recharge la page/);
  assert.equal(env.world.streams[0].track.stopped, true, "the microphone is released");
});

test("resuming the microphone says why it failed", async () => {
  const env = createEnv();
  await startCall(env);
  const track = env.world.streams[0].track;
  track.readyState = "ended";
  track.onended();
  assert.equal(status(env), "Micro suspendu");
  env.world.mic.error = new DOMException("Requested device not found", "NotFoundError");
  element(env, "call-mute").click();
  await flushAll();
  assert.match(notice(env), /Aucun micro détecté/);
  assert.match(notice(env), /Reprendre le micro/);
  assert.equal(status(env), "Micro suspendu");
  env.world.mic.error = new DOMException("Permission denied", "NotAllowedError");
  element(env, "call-mute").click();
  await flushAll();
  assert.match(notice(env), /Micro refusé/);
});

test("a resume that fails for another reason does not claim the call was resumed", async () => {
  const env = createEnv();
  await startCall(env);
  env.world.contexts[0].resume = () => Promise.reject(new Error("boom"));
  const track = env.world.streams[0].track;
  track.onended();
  element(env, "call-mute").click();
  await flushAll();
  assert.match(notice(env), /n’a pas repris/);
  assert.equal(status(env), "Micro suspendu");
});

// ── Screen kept on ──────────────────────────────────────────────────────────

test("the screen stays on for the length of the call, no longer", async () => {
  const env = createEnv();
  await startCall(env);
  assert.deepEqual(env.world.wakeLocks.map((lock) => lock.released), [false]);
  env.api.hangup();
  await flushAll();
  assert.deepEqual(env.world.wakeLocks.map((lock) => lock.released), [true]);
});

test("a call hung up before the browser keeps the screen on does not leave it on", async () => {
  const env = createEnv();
  let granted;
  env.world.wakeLockDelay = new Promise((resolve) => { granted = resolve; });
  await startCall(env);
  env.api.hangup();
  granted();
  await flushAll();
  assert.deepEqual(env.world.wakeLocks.map((lock) => lock.released), [true]);
});

// ── Audio context and gesture ───────────────────────────────────────────────

test("the audio context is created in the click, before any request", async () => {
  const env = createEnv();
  initCall(env);
  env.api.open();
  assert.equal(env.world.contexts.length, 1, "created synchronously");
  assert.deepEqual(env.world.requestsAtContext, [0]);
  await flushAll(30);
  assert.equal(env.api.active(), true);
  assert.equal(env.world.contexts.length, 1);
});

test("the « Appeler » button also creates the context in the click", async () => {
  const env = createEnv();
  initCall(env);
  await env.api.refresh();
  assert.equal(env.world.contexts.length, 0);
  const before = env.world.requests.length;
  element(env, "call-start").click();
  assert.equal(env.world.contexts.length, 1, "created synchronously");
  assert.deepEqual(env.world.requestsAtContext, [before]);
  await flushAll(30);
  assert.equal(env.api.active(), true);
});

test("two quick clicks open one context and one microphone", async () => {
  const env = createEnv();
  initCall(env);
  env.api.open();
  env.api.open();
  await flushAll(40);
  assert.equal(env.api.active(), true);
  assert.equal(env.world.contexts.filter((context) => context.state !== "closed").length, 1);
  assert.equal(env.world.streams.length, 1);
});

test("the context created in the click is closed when the check fails", async () => {
  const env = createEnv();
  env.world.voice = { ready: false, label: "", problem: "La voix n’est pas prête." };
  initCall(env);
  env.api.open();
  await flushAll(30);
  assert.equal(env.api.active(), false);
  assert.equal(env.world.contexts.length, 1);
  assert.equal(env.world.contexts[0].state, "closed");
  assert.equal(notice(env), "La voix n’est pas prête.");
  assert.equal(status(env), "Indisponible");
  assert.equal(env.world.streams.length, 0, "the microphone was never asked for");
});

test("hanging up while the check is running opens nothing", async () => {
  const env = createEnv();
  env.world.routes["api/health"] = hanging;
  initCall(env);
  env.api.open();
  await flushAll();
  element(env, "call-hangup").click();
  advance(env.world, 9000);
  await flushAll(30);
  assert.equal(env.api.active(), false);
  assert.equal(env.world.streams.length, 0);
  assert.equal(env.world.contexts.every((context) => context.state === "closed"), true);
});
