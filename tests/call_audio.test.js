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

// Two seconds of a pure tone, said to a call whose microphone runs at `rate`: the sentence it sends.
async function record(rate, hz) {
  const env = createEnv();
  env.world.sampleRate = rate;
  await startCall(env);
  const size = rate * 0.04;
  await feed(env, 0.2, 2000, (index) => Float32Array.from({ length: size }, (_, at) => 0.5 * Math.sin(2 * Math.PI * hz * (index * size + at) / rate)));
  await feed(env, 0.001, 800);
  await flushAll();
  return recording(lastTurn(env));
}

// How a second in the middle of the sentence compares with the tone, in decibels: `kept` at that frequency, `rest` anywhere else.
function compare({ samples, rate }, hz) {
  const middle = samples.slice(rate / 2, rate * 1.5);
  let [cos, sin, power] = [0, 0, 0];
  middle.forEach((value, index) => {
    const angle = 2 * Math.PI * hz * index / rate;
    cos += value * Math.cos(angle);
    sin += value * Math.sin(angle);
    power += value * value / middle.length;
  });
  const kept = 2 * (cos * cos + sin * sin) / middle.length ** 2;
  const decibels = (value) => 10 * Math.log10(Math.max(value, 1e-3) / (0.5 * 0x7fff) ** 2 * 2);
  return { kept: decibels(kept), rest: decibels(power - kept) };
}

test("the voice is recorded as it is, without what the microphone hears above it", async () => {
  for (const rate of [24000, 44100, 48000, 96000]) { // 24 kHz: a Bluetooth headset
    for (const hz of [200, 1000, 4000]) {
      const sentence = await record(rate, hz);
      assert.equal(sentence.rate, 16000);
      const { kept, rest } = compare(sentence, hz);
      assert.ok(Math.abs(kept) < 0.1, `${hz} Hz at ${rate}: ${kept.toFixed(2)} dB`);
      assert.ok(rest < -50, `${hz} Hz at ${rate}: ${rest.toFixed(1)} dB of something else`);
    }
    for (const hz of [9000, 10000, 12000, 15000].filter((tone) => tone < rate / 2)) {
      const { kept, rest } = compare(await record(rate, hz), 16000 - hz);
      assert.ok(Math.max(kept, rest) < -45, `${hz} Hz at ${rate} folds back: ${kept.toFixed(1)} dB`);
    }
  }
});

test("a sentence keeps its length, whatever the rate of the microphone", async () => {
  for (const rate of [44100, 48000, 96000]) {
    const { seconds } = await record(rate, 440);
    // The two seconds, the silence that ends them (700 ms and a frame).
    assert.ok(Math.abs(seconds - 2.76) < 0.002, `${rate} Hz: ${seconds} s`);
  }
});

test("a slow microphone is recorded at its own rate", async () => {
  for (const rate of [8000, 16000]) {
    const sentence = await record(rate, 1000);
    assert.equal(sentence.rate, rate);
    const { kept, rest } = compare(sentence, 1000);
    assert.ok(Math.abs(kept) < 0.01 && rest < -60, `${rate} Hz: ${kept} dB, ${rest} dB`);
  }
});

test("a page that freezes while someone starts to speak loses nothing of the sentence", async () => {
  const env = createEnv();
  await startCall(env);
  await feed(env, 0.001, 400);
  const from = env.world.now;
  const meter = env.world.meters.at(-1);
  const frame = (rms) => new Float32Array(1920).fill(rms);
  advance(env.world, 1200); // the frames wait for the page, then come all at once
  for (let index = 1; index <= 30; index += 1) meter.port.onmessage({ data: { rms: 0.2, ms: from + 40 * index, pcm: frame(0.2) } });
  await feed(env, 0.2, 400);
  await feed(env, 0.001, 800);
  await flushAll();
  const { samples, rate } = recording(lastTurn(env));
  const spoken = samples.filter((value) => value > 0.1 * 0x7fff).length / rate;
  assert.ok(Math.abs(spoken - 1.6) < 0.01, `${spoken} s of the 1.6 s said`);
});

test("each call listens to the room afresh: its audio clock starts again", async () => {
  const env = createEnv();
  await startCall(env);
  await feed(env, 0.001, 6000);
  env.api.hangup();
  await flushAll();
  env.world.now = 0;
  element(env, "call-start").click();
  await flushAll(30);
  await feed(env, 0.02, 2000); // a fan, louder than anything in the first call
  await feed(env, 0.001, 800);
  await flushAll();
  assert.equal(env.world.turns.length, 0, "a steady noise is not a sentence");
});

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
