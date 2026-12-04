// The page shell (app.js) run under Node against a fake server: see tests/support/.
const test = require("node:test");
const assert = require("node:assert/strict");
const { bootApp, createServer, terminalStub, sleep, clone } = require("./support/app_harness.js");

// Lets pending promises and zero-delay timers run.
const settle = () => sleep(15);

// Streams a whole reply for the message just sent and waits for the page to be done with it.
async function answer(app, text, { index = 0 } = {}) {
  await settle();
  const stream = app.control.chatStreams[index];
  stream.event("delta", { text });
  stream.event("done", { elapsed: 0.2, firstToken: 0.1, mode: "test" });
  stream.end();
  await settle();
}

test("a failed health check is not shown as « no model plugged »", async () => {
  const app = await bootApp();
  app.run("newSession()");
  app.control.healthFails = true;
  const changed = await app.run("refreshHealth()");
  assert.equal(changed, true, "the indicator changed, the page must redraw");
  assert.equal(app.run("health.agent.configured"), true, "the last known answer is kept");
  assert.notEqual(app.node("model-button-label").textContent, "Brancher un modèle");
  assert.match(app.node("agent-status-text").textContent, /injoignable/i);

  const sending = app.run("sendMessage('Peux-tu vérifier ma boucle ?')");
  await settle();
  assert.equal(app.control.chatStreams.length, 1, "the message is sent to the model");
  app.control.chatStreams[0].event("delta", { text: "Oui." });
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  await sending;

  app.control.healthFails = false;
  assert.equal(await app.run("refreshHealth()"), true);
  assert.match(app.node("agent-status-text").textContent, /modele-test/);
});

test("a health answer without model still asks for one, and keeps the message", async () => {
  const app = await bootApp();
  app.run("newSession()");
  app.control.healthAnswer = { mode: "server", agent: { configured: false, detail: "Aucun modèle." } };
  await app.run("refreshHealth()");
  assert.equal(app.node("model-button-label").textContent, "Brancher un modèle");
  assert.equal(app.node("agent-status-text").textContent, "Aucun modèle branché");
  await app.run("sendMessage('Bonjour')");
  assert.equal(app.control.chatStreams.length, 0);
  assert.match(app.toastText(), /Branche un modèle/);
});
