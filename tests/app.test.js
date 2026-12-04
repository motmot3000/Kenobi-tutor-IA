// The page shell (app.js) run under Node against a fake server: see tests/support/.
const test = require("node:test");
const assert = require("node:assert/strict");
const { bootApp, createServer, addCourse, terminalStub, sleep, clone } = require("./support/app_harness.js");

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

test("a second click on « Envoyer » neither stops nor repeats the reply", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Explique-moi les boucles')");
  const waiting = app.run("renderChat(activeSession())");
  assert.doesNotMatch(waiting, /data-action="stop"/, "no « Arrêter » while nothing has come yet");
  assert.match(waiting, /send-button[^>]*disabled/, "« Envoyer » stays, disabled");

  app.run("handleAction({ dataset: { action: 'stop' } })");
  await settle();
  assert.equal(app.control.chatStreams.length, 1, "the message is not sent twice");

  app.control.chatStreams[0].event("delta", { text: "Une boucle répète du code." });
  await settle();
  assert.match(app.run("renderChat(activeSession())"), /data-action="stop"/, "« Arrêter » once the reply has started");
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  const reply = await sending;
  assert.equal(reply.stopped, undefined);
  assert.equal(reply.content, "Une boucle répète du code.");
});

test("a reply that takes long can still be stopped", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Explique-moi les boucles')");
  await sleep(250);
  assert.match(app.run("renderChat(activeSession())"), /data-action="stop"/);
  app.run("handleAction({ dataset: { action: 'stop' } })");
  const reply = await sending;
  assert.equal(reply.stopped, true);
  assert.equal(reply.content, "_Réponse interrompue._");
});

test("another session keeps « Envoyer » while a reply is written, and a refusal says why", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Première question')");
  await settle();
  app.run("newSession()");
  const other = app.run("renderChat(activeSession())");
  assert.doesNotMatch(other, /data-action="stop"/);
  assert.doesNotMatch(other, /send-button[^>]*disabled/);

  app.run("document.getElementById('message-input').value = 'Deuxième question'");
  assert.equal(await app.run("sendMessage()"), null);
  assert.equal(app.control.chatStreams.length, 1);
  assert.equal(app.run("document.getElementById('message-input').value"), "Deuxième question", "the text stays");
  assert.match(app.toastText(), /répond encore.*autre séance/);

  app.run("handleAction({ dataset: { action: 'stop' } })");
  app.control.chatStreams[0].event("delta", { text: "Réponse." });
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  assert.equal((await sending).stopped, undefined, "the other session cannot stop this reply");

  await app.run("deleteCourse('python')").catch(() => {});
  assert.equal(app.json("state.courses.length"), 1);
});

test("deleting a course while Kenobi answers is refused with a message", async () => {
  const app = await bootApp();
  const sending = app.run("sendMessage('Une question')");
  await settle();
  await app.run("deleteCourse('python')");
  assert.match(app.toastText(), /répond encore/);
  assert.equal(app.json("state.courses.length"), 1);
  app.control.chatStreams[0].event("delta", { text: "Voilà." });
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  await sending;
});

test("the message does not go to the model when it could not be saved", async () => {
  const app = await bootApp();
  app.control.failPosts = true;
  const reply = await app.run("sendMessage('Bonjour')");
  assert.equal(app.control.chatStreams.length, 0, "the model is not called");
  assert.equal(reply.error, true);
  assert.match(reply.content, /pas parti vers Kenobi/);
  assert.match(app.node("save-status").textContent, /Échec/);

  app.control.failPosts = false;
  app.run(`retryMessage(${JSON.stringify(reply.id)})`);
  await answer(app, "Bonjour à toi.");
  assert.equal(app.control.chatStreams.length, 1, "retrying sends it");
});

test("blocks of a reply go to the course that owns the session, not the one on screen", async () => {
  const server = createServer();
  addCourse(server, "cours-b", { tools: { terminal: false } });
  const app = await bootApp({ server });
  const sending = app.run("sendMessage('Salut')");
  await settle();
  app.control.chatStreams[0].event("delta", { text: "Bien noté.\n\n```kenobi-memoire\nretenir: Fait propre au cours A\n```" });
  app.run("switchCourse('cours-b')");
  app.control.chatStreams[0].event("done", { elapsed: 0.1, firstToken: 0.1, mode: "test" });
  app.control.chatStreams[0].end();
  await sending;
  assert.deepEqual(app.json("state.courses.map((item) => [item.id, item.memory.facts || []])"), [
    ["python", ["Fait propre au cours A"]],
    ["cours-b", []]
  ]);
});
