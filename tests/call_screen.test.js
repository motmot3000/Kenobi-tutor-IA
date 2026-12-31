const test = require("node:test");
const assert = require("node:assert/strict");
const {
  flushAll, sse, createEnv, startCall, element, feed, speak, advance, lastTurn, plain, notice, callWithTurn, SEGMENT_A
} = require("./call_harness.js");

// ── Notices ─────────────────────────────────────────────────────────────────

test("the voice stopping in the middle of a reply is announced", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  turn.stream.push(sse("done", { reply: "Une. Elle s’arrête.", segments: 1, voiceError: "La voix a échoué." }));
  await flushAll();
  assert.match(notice(env), /La voix s’est arrêtée/);
  assert.match(notice(env), /dans le fil/);
});

test("a voice that fails from the start keeps its own message", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Une.", segments: 0, voiceError: "Voix indisponible." }));
  await flushAll();
  assert.equal(notice(env), "Voix indisponible. La réponse est dans le fil de l’appel.");
});

test("the « I can't hear you » notice goes away as soon as speech is heard", async () => {
  const env = createEnv();
  await startCall(env);
  advance(env.world, 9500);
  assert.match(notice(env), /Je ne t’entends pas/);
  await feed(env, 0.2, 300);
  assert.equal(notice(env), "");
});

test("the lost-network notice goes away when the network is back", async () => {
  const env = createEnv();
  await startCall(env);
  env.fire("offline");
  assert.match(notice(env), /Réseau perdu/);
  env.fire("online");
  assert.equal(notice(env), "");
});

test("coming back online leaves another notice alone", async () => {
  const env = createEnv();
  await startCall(env);
  env.fire("offline");
  element(env, "call-mute").click();
  env.fire("online");
  assert.match(notice(env), /Micro coupé/);
});

// ── Thread scrolling ────────────────────────────────────────────────────────

test("the thread keeps its position when the learner scrolled up, and follows when at the bottom", async () => {
  const { env, turn } = await callWithTurn();
  const box = element(env, "call-thread");
  box.scrollHeight = 1000;
  box.clientHeight = 300;
  box.scrollTop = 120;
  turn.stream.push(sse("delta", { text: "Un morceau. " }));
  await flushAll();
  advance(env.world, 40);
  assert.equal(box.scrollTop, 120);
  box.scrollTop = 700; // the bottom: 1000 - 700 - 300 = 0
  turn.stream.push(sse("delta", { text: "Un autre. " }));
  await flushAll();
  advance(env.world, 40);
  assert.equal(box.scrollTop, 1000);
});

test("a new sentence from the learner brings the thread back to the bottom", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Oui.", segments: 0, voiceError: "" }));
  await flushAll();
  const box = element(env, "call-thread");
  box.scrollHeight = 1000;
  box.clientHeight = 300;
  box.scrollTop = 120;
  await speak(env);
  lastTurn(env).stream.push(sse("transcript", { text: "Et ensuite ?", heard: "Et ensuite ?" }));
  await flushAll();
  assert.equal(box.scrollTop, 1000);
  assert.match(plain(box.innerHTML), /Et ensuite/);
});

test("while a reply is being written, the lines above it are left alone", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Oui.", segments: 0, voiceError: "" }));
  await flushAll();
  await speak(env);
  lastTurn(env).stream.push(sse("transcript", { text: "Et ensuite ?", heard: "Et ensuite ?" }));
  await flushAll();
  const box = element(env, "call-thread");
  const lines = [...box.children];
  assert.equal(lines.length, 4);
  const writes = () => lines.map((line) => line.writes + line.children.reduce((sum, child) => sum + child.writes, 0));
  const before = writes();
  for (let index = 0; index < 5; index += 1) {
    lastTurn(env).stream.push(sse("delta", { text: `Mot ${index}. ` }));
    await flushAll();
    advance(env.world, 20);
  }
  assert.deepEqual(box.children, lines, "the same lines, in the same places");
  assert.deepEqual(writes().slice(0, 3), before.slice(0, 3));
  assert.match(plain(box.innerHTML), /^Toi Parle-moi des listes Kenobi Oui\. Toi Et ensuite \? Kenobi Mot 0\. Mot 1\. Mot 2\. Mot 3\. Mot 4\.$/);
});

test("a long call keeps its last forty lines", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Réponse 0.", segments: 0, voiceError: "" }));
  await flushAll();
  for (let index = 1; index <= 25; index += 1) {
    await speak(env);
    lastTurn(env).stream.push(sse("transcript", { text: `Question ${index}`, heard: `Question ${index}` }));
    lastTurn(env).stream.push(sse("done", { reply: `Réponse ${index}.`, segments: 0, voiceError: "" }));
    await flushAll();
  }
  const { children } = element(env, "call-thread");
  assert.equal(children.length, 40);
  assert.match(plain(children[0].innerHTML), /^Toi Question 6$/);
  assert.match(plain(children[39].innerHTML), /^Kenobi Réponse 25\.$/);
});

// ── Reduced motion ──────────────────────────────────────────────────────────

test("the orb follows the voice level, and holds still when the system asks for less motion", async () => {
  const moving = createEnv();
  moving.world.analyserLevel = 60;
  await startCall(moving);
  advance(moving.world, 400);
  assert.ok(Number(element(moving, "voice-orb").style["--voice"]) > 0.3);

  const still = createEnv();
  still.world.analyserLevel = 60;
  still.world.reducedMotion = true;
  await startCall(still);
  advance(still.world, 400);
  assert.equal(Number(element(still, "voice-orb").style["--voice"]), 0);
});

test("a spoken turn sends the audio, the place, the history, the carried words and the learner's date", async () => {
  const env = createEnv();
  await startCall(env);
  await speak(env);
  const body = lastTurn(env).body;
  assert.deepEqual(Object.keys(body).sort(), ["audio", "carry", "history", "place", "today"]);
  assert.equal(body.today, "2026-12-04");
});
