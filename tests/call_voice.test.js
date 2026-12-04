const test = require("node:test");
const assert = require("node:assert/strict");
const {
  flushAll, sse, element, feed, advance, status, lastGain, callWithTurn, SEGMENT_A, SEGMENT_B
} = require("./call_harness.js");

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
