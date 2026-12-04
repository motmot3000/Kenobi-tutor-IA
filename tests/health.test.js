// The web version's health badge only counts the errors of the model, as tutor.py does.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { api, post } = require("./web-fixture.js");

test("health only reports the errors of the model, not typing errors", async () => {
  await post("settings", { ai: { provider: "ollama", model: "" } });
  const empty = await post("chat/stream", { sessionId: "session-1", message: "" });
  await empty.text();
  const incomplete = await post("settings/test", {});
  assert.equal(incomplete.status, 409);
  assert.equal((await (await api("health")).json()).agent.problem, "", "no model plugged: nothing wrong with the model");

  await post("settings", { ai: { provider: "custom", baseUrl: "https://refused.test/v1", model: "m", apiKey: "sk-k" } });
  assert.notEqual((await post("settings/test", {})).status, 200);
  assert.match((await (await api("health")).json()).agent.problem, /refus/i);

  await post("settings", { ai: { baseUrl: "https://llm.test/v1", apiKey: "sk-k" } });
  assert.equal((await post("settings/test", {})).status, 200);
  assert.equal((await (await api("health")).json()).agent.problem, "");
  const emptyAgain = await post("chat/stream", { sessionId: "session-1", message: "  " });
  await emptyAgain.text();
  assert.equal((await (await api("health")).json()).agent.problem, "", "a blank message is not a model error");
});
