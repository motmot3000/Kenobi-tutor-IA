const test = require("node:test");
const assert = require("node:assert/strict");
const VoiceActivity = require("../vad.js");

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
