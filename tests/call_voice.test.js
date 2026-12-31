const test = require("node:test");
const assert = require("node:assert/strict");
const {
  flushAll, sse, createEnv, startCall, element, feed, speak, advance, lastTurn, plain, status, lastGain, callWithTurn,
  SEGMENT_A, SEGMENT_B
} = require("./call_harness.js");

// Sounds whose decoding ends when the test says so: `decoding[n].resolve({ duration })` or `.reject(error)`.
function slowDecoder(env) {
  const decoding = [];
  env.world.decode = () => new Promise((resolve, reject) => { decoding.push({ resolve, reject }); });
  return decoding;
}

// ── Held segments and Kenobi's voice level ──────────────────────────────────

test("a segment held back by a noise is said once the noise is over, even if the reply already ended", async () => {
  const { env, turn } = await callWithTurn();
  await feed(env, 0.2, 200); // a noise: the voice detector opens an utterance
  turn.stream.push(sse("segment", { index: 0, text: "Oui.", ...SEGMENT_A }));
  turn.stream.push(sse("done", { reply: "Oui.", segments: 1, voiceError: "" }));
  await flushAll();
  assert.deepEqual(env.world.decoded, [], "held while the noise lasts");
  await feed(env, 0.001, 800);
  await flushAll();
  advance(env.world, 50);
  assert.deepEqual(env.world.decoded, [3]);
  assert.equal(env.world.started.length, 1);
});

test("muting the microphone during a pending speech says the held segments, in order, and restores the voice", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  await flushAll();
  await feed(env, 0.2, 400); // over Kenobi's voice, but not long enough to be confirmed
  assert.equal(lastGain(env), 0.2);
  turn.stream.push(sse("segment", { index: 1, text: "Deux.", ...SEGMENT_B }));
  await flushAll();
  assert.deepEqual(env.world.decoded, [3], "the second segment waits for the end of the speech");
  element(env, "call-mute").click();
  await flushAll();
  assert.deepEqual(env.world.decoded, [3, 6]);
  assert.equal(lastGain(env), 1);
});

test("a microphone that stops during a pending speech restores the voice and says the held segments", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  await flushAll();
  await feed(env, 0.2, 400);
  turn.stream.push(sse("segment", { index: 1, text: "Deux.", ...SEGMENT_B }));
  await flushAll();
  const track = env.world.streams[0].track;
  track.readyState = "ended";
  track.onended();
  await flushAll();
  assert.equal(status(env), "Micro suspendu");
  assert.equal(lastGain(env), 1);
  assert.deepEqual(env.world.decoded, [3, 6]);
});

test("a short noise over Kenobi's voice still restores the voice level", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  await flushAll();
  await feed(env, 0.2, 320);
  await feed(env, 0.001, 900);
  assert.deepEqual(env.world.gainTargets.map((step) => step.value), [0.2, 1]);
});

// ── Waiting phrases ─────────────────────────────────────────────────────────

const PHRASES = { fillers: [{ audio: "AAAA" }, { audio: "AAAA" }, { audio: "AAAA" }], delayMs: 1100 };

async function callWithPhrases() {
  const env = createEnv();
  env.world.phrases = PHRASES;
  await startCall(env);
  return env;
}

async function ask(env, text) {
  await speak(env);
  lastTurn(env).stream.push(sse("transcript", { text, heard: text }));
  await flushAll();
}

async function wait(env, ms) {
  for (let done = 0; done < ms; done += 100) {
    advance(env.world, 100);
    await flushAll(2);
  }
}

test("a late reply is waited for with a phrase, then another every eight seconds until it comes", async () => {
  const env = await callWithPhrases();
  await ask(env, "Une question difficile");
  const said = () => env.world.started.length;
  await wait(env, 1000);
  assert.equal(said(), 0);
  await wait(env, 1000);
  assert.equal(said(), 1);
  await wait(env, 7000);
  assert.equal(said(), 1);
  await wait(env, 1000);
  assert.equal(said(), 2);
  await wait(env, 8000);
  assert.equal(said(), 3);
  lastTurn(env).stream.push(sse("segment", { index: 0, text: "Voici.", ...SEGMENT_B }));
  await flushAll();
  await wait(env, 20000);
  assert.deepEqual(env.world.decoded, [3, 3, 3, 6], "nothing more once the reply is there");
});

test("a noise at the wrong moment delays the waiting phrase, it does not cancel it", async () => {
  const env = await callWithPhrases();
  await ask(env, "Une question difficile");
  await wait(env, 800);
  await feed(env, 0.2, 320); // a noise, still going on when the phrase was due
  assert.equal(env.world.started.length, 0);
  await feed(env, 0.001, 800);
  await wait(env, 1000);
  assert.equal(env.world.started.length, 1);
});

test("a phrase said in the turn before delays the next one", async () => {
  const env = await callWithPhrases();
  await ask(env, "Un");
  await wait(env, 1200);
  assert.equal(env.world.started.length, 1);
  lastTurn(env).stream.push(sse("done", { reply: "Oui.", segments: 0, voiceError: "" }));
  await flushAll();
  await ask(env, "Deux");
  await wait(env, 2000);
  assert.equal(env.world.started.length, 1, "less than eight seconds later");
  await wait(env, 5000);
  assert.equal(env.world.started.length, 2);
});

// ── Sounds on their way out ─────────────────────────────────────────────────

test("a sound that cannot start does not count twice: Kenobi still speaks while the next one gets ready", async () => {
  const { env, turn } = await callWithTurn();
  const decoding = slowDecoder(env);
  const [context] = env.world.contexts;
  const { createBufferSource } = context;
  context.createBufferSource = () => { context.createBufferSource = createBufferSource; throw new Error("no more sources"); };
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  turn.stream.push(sse("segment", { index: 1, text: "Deux.", ...SEGMENT_B }));
  await flushAll();
  decoding[0].resolve({ duration: 1 });
  await flushAll();
  assert.equal(status(env), "Parle");
  decoding[1].resolve({ duration: 1 });
  turn.stream.push(sse("done", { reply: "Une. Deux.", segments: 2, voiceError: "" }));
  await flushAll();
  assert.equal(env.world.started.length, 1);
  assert.equal(status(env), "Parle");
  advance(env.world, 1100);
  assert.equal(status(env), "Écoute");
});

test("a sound decoded after « Interrompre » does not count against the next reply", async () => {
  const { env, turn } = await callWithTurn();
  const decoding = slowDecoder(env);
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  await flushAll();
  element(env, "call-skip").click();
  await speak(env);
  lastTurn(env).stream.push(sse("transcript", { text: "Et alors ?", heard: "Et alors ?" }));
  lastTurn(env).stream.push(sse("segment", { index: 0, text: "Voici.", ...SEGMENT_B }));
  await flushAll();
  assert.equal(status(env), "Parle");
  decoding[0].resolve({ duration: 1 });
  await flushAll();
  assert.equal(env.world.started.length, 0, "the interrupted sound is not heard");
  assert.equal(status(env), "Parle", "the new reply is still getting ready");
});

test("a sound that cannot be read is left out, the ones around it are said", async () => {
  const { env, turn } = await callWithTurn();
  const decoding = slowDecoder(env);
  for (const index of [0, 1, 2]) turn.stream.push(sse("segment", { index, text: `Phrase ${index}.`, ...SEGMENT_A }));
  await flushAll();
  decoding[1].reject(new DOMException("Unable to decode audio data", "EncodingError"));
  await flushAll();
  decoding[0].resolve({ duration: 1 });
  decoding[2].resolve({ duration: 1 });
  await flushAll();
  advance(env.world, 1500);
  assert.deepEqual(element(env, "voice-caption").texts.slice(-2), ["Phrase 0.", "Phrase 2."]);
});

test("hanging up leaves nothing to run later", async () => {
  const { env, turn } = await callWithTurn();
  env.world.segmentSeconds = 5;
  for (const index of [0, 1, 2]) turn.stream.push(sse("segment", { index, text: `Phrase ${index}.`, ...SEGMENT_A }));
  await flushAll();
  turn.stream.push(sse("delta", { text: "Encore un mot." })); // on its way when the learner hangs up
  env.api.hangup();
  await flushAll();
  assert.deepEqual(env.world.timers.map((timer) => `${timer.fn}`), []);
});

// ── What the call remembers ─────────────────────────────────────────────────

test("the call remembers only what was said when the learner cut in before the end of the reply", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: "Une liste est une suite. " }));
  turn.stream.push(sse("segment", { index: 0, text: "Une liste est une suite.", ...SEGMENT_A }));
  await flushAll();
  turn.stream.push(sse("delta", { text: "Elle est ordonnée." }));
  await flushAll();
  await feed(env, 0.2, 500); // over the voice, long enough to be confirmed
  turn.stream.push(sse("segment", { index: 1, text: "Elle est ordonnée.", ...SEGMENT_B }));
  turn.stream.push(sse("done", { reply: "Une liste est une suite. Elle est ordonnée.", segments: 2, voiceError: "" }));
  await flushAll();
  await feed(env, 0.001, 800);
  await flushAll();
  assert.deepEqual(env.world.decoded, [3], "the second segment is never decoded");
  assert.deepEqual(lastTurn(env).body.history, [
    { role: "user", content: "Parle-moi des listes" },
    { role: "assistant", content: "Une liste est une suite." }
  ]);
});

test("the call remembers only what was said when the learner cut in after the reply ended", async () => {
  const { env, turn } = await callWithTurn();
  env.world.segmentSeconds = 5;
  turn.stream.push(sse("delta", { text: "Une liste est une suite. Elle est ordonnée." }));
  turn.stream.push(sse("segment", { index: 0, text: "Une liste est une suite.", ...SEGMENT_A }));
  turn.stream.push(sse("segment", { index: 1, text: "Elle est ordonnée.", ...SEGMENT_B }));
  turn.stream.push(sse("done", { reply: "Une liste est une suite. Elle est ordonnée.", segments: 2, voiceError: "" }));
  await flushAll();
  advance(env.world, 100);
  await feed(env, 0.2, 600);
  await feed(env, 0.001, 800);
  await flushAll();
  assert.deepEqual(lastTurn(env).body.history, [
    { role: "user", content: "Parle-moi des listes" },
    { role: "assistant", content: "Une liste est une suite." }
  ]);
});

test("a reply heard to the end is remembered whole", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: "Une liste est une suite. Elle est ordonnée." }));
  turn.stream.push(sse("segment", { index: 0, text: "Une liste est une suite.", ...SEGMENT_A }));
  turn.stream.push(sse("segment", { index: 1, text: "Elle est ordonnée.", ...SEGMENT_B }));
  turn.stream.push(sse("done", { reply: "Une liste est une suite. Elle est ordonnée.", segments: 2, voiceError: "" }));
  await flushAll();
  advance(env.world, 3000);
  await speak(env);
  assert.deepEqual(lastTurn(env).body.history.at(-1), { role: "assistant", content: "Une liste est une suite. Elle est ordonnée." });
});

test("a whole reply held back while the learner was talking is not remembered as said", async () => {
  const { env, turn } = await callWithTurn();
  await feed(env, 0.2, 400); // the learner goes on before anything was said
  turn.stream.push(sse("segment", { index: 0, text: "Une liste garde l’ordre.", ...SEGMENT_A }));
  turn.stream.push(sse("done", { reply: "Une liste garde l’ordre.", segments: 1, voiceError: "" }));
  await flushAll();
  await feed(env, 0.2, 400);
  await feed(env, 0.001, 800);
  await flushAll();
  assert.deepEqual(env.world.decoded, []);
  assert.deepEqual(lastTurn(env).body.history, [{ role: "user", content: "Parle-moi des listes" }]);
  assert.match(plain(element(env, "call-thread").innerHTML), /Kenobi · interrompu Une liste garde l’ordre\.$/);
});

test("a reply the learner never heard is kept in the thread but not in the memory", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: "Voici la réponse." }));
  await flushAll();
  await speak(env); // the learner talks again before any sound came: the turn is replaced
  assert.deepEqual(lastTurn(env).body.history, [{ role: "user", content: "Parle-moi des listes" }]);
});
