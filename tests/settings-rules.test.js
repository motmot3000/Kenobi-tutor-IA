// The web version validates settings like settings.py (see also tests/test_parity_settings.py).
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Backend, post } = require("./web-fixture.js");

test("addresses and keys follow the rules of settings.py", async () => {
  const plain = await post("settings", { ai: { provider: "custom", baseUrl: "http://192.168.1.20:11434/v1" } });
  assert.equal(plain.status, 400);
  assert.match((await plain.json()).error, /HTTP simple/);
  for (const baseUrl of ["http://[::1", "http://127.0.0.1:99999/v1", "http://exa mple.com/v1", "http:///v1", "https:v1"]) {
    assert.equal((await post("settings", { ai: { provider: "custom", baseUrl } })).status, 400, baseUrl);
  }
  const local = await (await post("settings", { ai: { provider: "custom", baseUrl: "http://localhost:1234/v1/" } })).json();
  assert.equal(local.ai.baseUrl, "http://localhost:1234/v1");
  const key = await post("settings", { ai: { apiKey: "sk-\ufeffabc" } });
  assert.equal(key.status, 400);
  assert.equal((await post("settings", { ai: { apiKey: "\ufeffsk-abc" } })).status, 200);
});

test("another provider without an address takes its own, not the previous one's", async () => {
  await post("settings", { ai: { provider: "custom", baseUrl: "https://passerelle.exemple.test/v1", model: "m" } });
  let info = await (await post("settings", { ai: { provider: "ollama", model: "petit" } })).json();
  assert.equal(info.ai.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(info.ai.hasKey, false);
  await post("settings", { ai: { provider: "custom", baseUrl: "https://passerelle.exemple.test/v1" } });
  info = await (await post("settings", { ai: { model: "autre" } })).json();
  assert.equal(info.ai.baseUrl, "https://passerelle.exemple.test/v1");
});

test("a name and an « about » are cut by code points, never inside an emoji", async () => {
  const info = await (await post("settings", { learner: { name: `${"a".repeat(39)}😀😀`, about: "😀".repeat(700) } })).json();
  assert.equal(Array.from(info.learner.name).length, 40);
  assert.equal(info.learner.name.endsWith("😀"), true);
  assert.equal(Array.from(info.learner.about).length, 600);
  assert.doesNotMatch(info.learner.about + info.learner.name, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  const kept = Backend._internals.cleanText("😀".repeat(25), 25);
  assert.equal(Array.from(kept).length, 25);
});
