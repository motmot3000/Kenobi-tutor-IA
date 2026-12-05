const test = require("node:test");
const assert = require("node:assert/strict");
const { createSoundsEnv } = require("./call_harness.js");

// ── Verdict sounds ──────────────────────────────────────────────────────────

test("sounds.js creates no audio context while the sounds are off", () => {
  const off = createSoundsEnv("off");
  off.fire("pointerdown");
  off.fire("keydown");
  assert.equal(off.world.contexts.length, 0);
  const on = createSoundsEnv(null);
  on.fire("pointerdown");
  assert.equal(on.world.contexts.length, 1, "the first gesture still unlocks the audio when the sounds are on");
});

test("sounds turned on later still get their context when they play", () => {
  const env = createSoundsEnv("off");
  env.fire("pointerdown");
  env.sounds.setEnabled(true);
  env.sounds.play("success");
  assert.equal(env.world.contexts.length, 1);
});
