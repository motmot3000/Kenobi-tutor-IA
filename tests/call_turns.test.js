const test = require("node:test");
const assert = require("node:assert/strict");
const {
  flushAll, sse, createEnv, startCall, speak, advance, lastTurn, notice, status
} = require("./call_harness.js");

const transcript = (turn, text) => turn.stream.push(sse("transcript", { text, heard: text }));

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
