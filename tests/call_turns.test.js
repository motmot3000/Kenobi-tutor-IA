const test = require("node:test");
const assert = require("node:assert/strict");
const { voice: LIMITS } = require("../browser/shared.js");
const {
  flushAll, sse, createEnv, startCall, element, feed, speak, advance, lastTurn, recording, notice, status
} = require("./call_harness.js");

const transcript = (turn, text) => turn.stream.push(sse("transcript", { text, heard: text }));

// ── Long sentences ──────────────────────────────────────────────────────────

// Speech without a pause whose frames are numbered: each one holds a level of its own.
const LEVELS = 100;
const numbered = (from) => (index) => new Float32Array(1920).fill(0.1 + 0.002 * ((from + index) % LEVELS));

// The numbers of the frames of a sentence, read in the middle of each one.
function frameNumbers(turn) {
  const { samples, rate } = recording(turn);
  const size = rate * 0.04;
  return Array.from({ length: Math.floor(samples.length / size) }, (_, index) =>
    Math.round((samples[Math.floor((index + 0.5) * size)] / 0x7fff - 0.1) / 0.002) + 0);
}

async function talk(env, ms, from = 0) {
  let answered = 0;
  for (let done = 0; done < ms; done += 1000) {
    await feed(env, 0.2, Math.min(1000, ms - done), numbered(from + done / 40));
    for (; answered < env.world.turns.length; answered += 1) transcript(env.world.turns[answered], `Partie ${answered + 1}`);
    await flushAll();
  }
}

test("someone who talks without a pause is sent in several sentences: no sound is lost, none is sent twice", async () => {
  const env = createEnv();
  await startCall(env);
  await talk(env, 100000);
  await feed(env, 0.001, 800, () => new Float32Array(1920).fill(0.1 + 0.002 * 50)); // silence for the detector only
  await flushAll();
  const { turns } = env.world;
  assert.equal(turns.length, 3);
  for (const turn of turns) assert.ok(recording(turn).seconds < LIMITS.MAX_SECONDS, `${recording(turn).seconds} s`);
  const heard = turns.flatMap(frameNumbers).slice(0, 2500);
  assert.equal(heard.length, 2500, "a hundred seconds");
  heard.forEach((number, index) => assert.equal(number, index % LEVELS, `frame ${index}`));
  assert.deepEqual(turns.map((turn) => turn.body.carry), ["", "Partie 1", "Partie 2"], "the words left without an answer open the next sentence");
});

test("the end of a last word leaves with the long sentence it ends", async () => {
  const env = createEnv();
  await startCall(env);
  await talk(env, 43320); // the sentence has just been cut: what is left is shorter than a noise
  await feed(env, 0.001, 800);
  await flushAll();
  assert.equal(env.world.turns.length, 1);
  const { seconds } = recording(lastTurn(env));
  assert.ok(seconds > 43.9 && seconds < LIMITS.MAX_SECONDS, `${seconds} s`);
});

test("muting the microphone right after the cut sends nothing more", async () => {
  const env = createEnv();
  await startCall(env);
  await talk(env, 43320);
  element(env, "call-mute").click();
  await feed(env, 0.001, 800);
  await flushAll();
  assert.equal(env.world.turns.length, 0);
});

// ── A sentence that replaces another ────────────────────────────────────────

test("a sentence replaced before it was understood still opens the next one", async () => {
  const env = createEnv();
  await startCall(env);
  await speak(env);
  const [first] = env.world.turns;
  await speak(env); // the learner goes on while the first sentence is still being transcribed
  assert.equal(env.world.turns.length, 1, "the second one waits for the words of the first");
  assert.equal(first.signal.aborted, false);
  assert.equal(status(env), "Réfléchit");
  transcript(first, "Explique-moi les listes");
  await flushAll();
  assert.equal(first.signal.aborted, true, "its answer is not wanted any more");
  assert.equal(env.world.turns.length, 2);
  assert.equal(lastTurn(env).body.carry, "Explique-moi les listes");
  assert.deepEqual(lastTurn(env).body.history, []);
});

test("three sentences in a row, none understood yet: all of them reach Kenobi, in order", async () => {
  const env = createEnv();
  await startCall(env);
  for (let count = 0; count < 3; count += 1) await speak(env);
  transcript(env.world.turns[0], "Un");
  await flushAll();
  transcript(env.world.turns[1], "Un deux"); // as the server says it: the carried words, then the new ones
  await flushAll();
  assert.deepEqual(env.world.turns.map((turn) => turn.body.carry), ["", "Un", "Un deux"]);
  assert.deepEqual(env.world.turns.map((turn) => turn.signal.aborted), [true, true, false]);
});

test("a replaced sentence that comes to nothing does not hold the next one back", async () => {
  for (const [end, told] of [
    [(stream) => stream.push(sse("empty", {})), /^$/],
    [(stream) => stream.push(sse("error", { message: "La voix a échoué." })), /La voix a échoué\. L’appel continue\./],
    [(stream) => stream.end(), /La réponse a été coupée/]
  ]) {
    const env = createEnv();
    await startCall(env);
    await speak(env);
    await speak(env);
    end(env.world.turns[0].stream);
    await flushAll();
    assert.equal(env.world.turns.length, 2);
    assert.equal(lastTurn(env).body.carry, "");
    assert.match(notice(env), told);
  }
});

test("a replaced sentence that never answers is given up like any other", async () => {
  const env = createEnv();
  await startCall(env);
  await speak(env);
  await speak(env);
  advance(env.world, 61000);
  await flushAll();
  assert.equal(env.world.turns[0].signal.aborted, true);
  assert.equal(env.world.turns.length, 2);
});

test("hanging up stops every sentence still on its way", async () => {
  const env = createEnv();
  await startCall(env);
  for (let count = 0; count < 3; count += 1) await speak(env);
  env.api.hangup();
  await flushAll();
  assert.equal(env.world.turns[0].signal.aborted, true);
  transcript(env.world.turns[0], "Un");
  await flushAll();
  assert.equal(env.world.turns.length, 1);
});
