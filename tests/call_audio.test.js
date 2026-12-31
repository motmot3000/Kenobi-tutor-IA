const test = require("node:test");
const assert = require("node:assert/strict");
const VoiceActivity = require("../vad.js");
const {
  flushAll, createEnv, createMeter, startCall, element, feed, advance, lastTurn, recording
} = require("./call_harness.js");

// ── Speech detection ────────────────────────────────────────────────────────

// Runs a detector over `level(ms)`, one 40 ms window at a time: the events it gives, with their time.
function listen(seconds, level) {
  const vad = new VoiceActivity();
  const events = [];
  for (let now = 0; now <= seconds * 1000; now += 40) {
    const event = vad.tick(level(now), now);
    if (event) events.push([event, now]);
  }
  return events;
}

test("a sentence is cut at the first short pause once it is long, not before", () => {
  const words = (now) => (now % 4000 < 3800 ? 0.2 : 0.001); // 200 ms of silence every four seconds
  const events = listen(60, words);
  assert.deepEqual(events.map(([event]) => event), ["start", "cut"]);
  const [, cut] = events[1];
  assert.ok(cut >= 35000 && cut < 43000, `${cut} ms`);
  assert.equal(words(cut), 0.001, "in a pause");
});

test("without a pause, a sentence is cut before the longest one the server takes", () => {
  const events = listen(100, () => 0.2);
  assert.deepEqual(events.map(([event]) => event), ["start", "cut", "cut"]);
  assert.ok(events[1][1] <= 43040 && events[2][1] - events[1][1] === 43000, JSON.stringify(events));
});

test("a noise too weak to start a sentence does not keep one open past the cut", () => {
  const events = listen(120, (now) => (now < 5000 ? 0.2 : 0.07));
  assert.deepEqual(events.map(([event]) => event), ["start", "cut", "end"]);
});

test("a pause does not cut an ordinary sentence, a silence ends it", () => {
  const events = listen(30, (now) => (now < 20000 && now % 4000 < 3400 ? 0.2 : 0.001));
  assert.deepEqual(events.map(([event]) => event), ["start", "end"]);
});

// ── What is recorded ────────────────────────────────────────────────────────

test("the audio thread hands its frames over, it does not copy them", () => {
  const { messages, hear } = createMeter();
  hear(new Float32Array(48000).fill(0.25));
  assert.ok(messages.length >= 23 && messages.length <= 26, `${messages.length} messages in a second`);
  assert.ok(messages.reduce((total, { data }) => total + data.pcm.length, 0) >= 46000, "nothing is left out");
  for (const { data, transfer } of messages) {
    assert.ok(Math.abs(data.rms - 0.25) < 1e-6 && data.pcm.every((value) => value === 0.25));
    assert.ok(transfer.length === 1 && transfer[0] === data.pcm.buffer, "the samples of the message itself");
  }
});

// How long a sentence holds the level of what was heard before the microphone closed.
const OLD = 0.009; // under the detector's gate: kept as the start of a sentence, never one by itself
const oldSound = (turn) => {
  const { samples, rate } = recording(turn);
  return samples.filter((value) => Math.abs(value / 0x7fff - OLD) < 0.0005).length / rate;
};

test("what was heard before the microphone was muted never leaves with the next sentence", async () => {
  const env = createEnv();
  await startCall(env);
  await feed(env, OLD, 600);
  element(env, "call-mute").click();
  advance(env.world, 30000);
  element(env, "call-mute").click();
  await feed(env, 0.2, 600);
  await feed(env, 0.001, 800);
  await flushAll();
  assert.equal(oldSound(lastTurn(env)), 0);
});

test("nor does what was heard before the microphone was lost", async () => {
  const env = createEnv();
  await startCall(env);
  await feed(env, OLD, 600);
  env.world.streams[0].track.onended();
  element(env, "call-mute").click();
  await flushAll();
  await feed(env, 0.2, 600);
  await feed(env, 0.001, 800);
  await flushAll();
  assert.equal(oldSound(lastTurn(env)), 0);
});
