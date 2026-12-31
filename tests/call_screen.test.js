const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  flushAll, sse, createEnv, startCall, element, feed, speak, advance, lastTurn, plain, notice, status, callWithTurn,
  SEGMENT_A, SEGMENT_B
} = require("./call_harness.js");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// ── Notices ─────────────────────────────────────────────────────────────────

test("the voice stopping in the middle of a reply is announced", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  turn.stream.push(sse("done", { reply: "Une. Elle s’arrête.", segments: 1, voiceError: "La voix a échoué." }));
  await flushAll();
  assert.match(notice(env), /La voix s’est arrêtée/);
  assert.match(notice(env), /dans le fil/);
});

test("a voice that fails from the start keeps its own message", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Une.", segments: 0, voiceError: "Voix indisponible." }));
  await flushAll();
  assert.equal(notice(env), "Voix indisponible. La réponse est dans le fil de l’appel.");
});

test("the « I can't hear you » notice goes away as soon as speech is heard", async () => {
  const env = createEnv();
  await startCall(env);
  advance(env.world, 9500);
  assert.match(notice(env), /Je ne t’entends pas/);
  await feed(env, 0.2, 300);
  assert.equal(notice(env), "");
});

test("a microphone muted at the start of the call is watched again once it opens", async () => {
  const env = createEnv();
  await startCall(env);
  advance(env.world, 5000);
  element(env, "call-mute").click();
  advance(env.world, 20000);
  assert.doesNotMatch(notice(env), /Je ne t’entends pas/, "muted: of course it hears nothing");
  element(env, "call-mute").click();
  advance(env.world, 8000);
  assert.doesNotMatch(notice(env), /Je ne t’entends pas/, "the silence counts from there");
  advance(env.world, 2000);
  assert.match(notice(env), /Je ne t’entends pas/);
});

test("a lost microphone keeps the notice that says how to get it back", async () => {
  const env = createEnv();
  await startCall(env);
  env.world.streams[0].track.onended();
  advance(env.world, 20000);
  assert.match(notice(env), /Reprendre le micro/);
  element(env, "call-mute").click();
  await flushAll();
  advance(env.world, 9500);
  assert.match(notice(env), /Je ne t’entends pas/);
});

test("between two sentences the status waits a moment, then says that Kenobi is thinking", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  await flushAll();
  advance(env.world, 1000);
  assert.equal(status(env), "Parle");
  advance(env.world, 2000);
  assert.equal(status(env), "Réfléchit");
});

test("the lost-network notice goes away when the network is back", async () => {
  const env = createEnv();
  await startCall(env);
  env.fire("offline");
  assert.match(notice(env), /Réseau perdu/);
  env.fire("online");
  assert.equal(notice(env), "");
});

test("coming back online leaves another notice alone", async () => {
  const env = createEnv();
  await startCall(env);
  env.fire("offline");
  element(env, "call-mute").click();
  env.fire("online");
  assert.match(notice(env), /Micro coupé/);
});

// ── Thread scrolling ────────────────────────────────────────────────────────

test("the thread keeps its position when the learner scrolled up, and follows when at the bottom", async () => {
  const { env, turn } = await callWithTurn();
  const box = element(env, "call-thread");
  box.scrollHeight = 1000;
  box.clientHeight = 300;
  box.scrollTop = 120;
  turn.stream.push(sse("delta", { text: "Un morceau. " }));
  await flushAll();
  advance(env.world, 40);
  assert.equal(box.scrollTop, 120);
  box.scrollTop = 700; // the bottom: 1000 - 700 - 300 = 0
  turn.stream.push(sse("delta", { text: "Un autre. " }));
  await flushAll();
  advance(env.world, 40);
  assert.equal(box.scrollTop, 1000);
});

test("a new sentence from the learner brings the thread back to the bottom", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Oui.", segments: 0, voiceError: "" }));
  await flushAll();
  const box = element(env, "call-thread");
  box.scrollHeight = 1000;
  box.clientHeight = 300;
  box.scrollTop = 120;
  await speak(env);
  lastTurn(env).stream.push(sse("transcript", { text: "Et ensuite ?", heard: "Et ensuite ?" }));
  await flushAll();
  assert.equal(box.scrollTop, 1000);
  assert.match(plain(box.innerHTML), /Et ensuite/);
});

test("the panel opens again on what was said last", async () => {
  const { env } = await callWithTurn();
  const box = element(env, "call-thread");
  Object.assign(box, { scrollHeight: 1000, clientHeight: 300, scrollTop: 700 });
  env.api.minimize();
  Object.assign(box, { scrollHeight: 1400 }); // the call went on without the panel
  env.api.open();
  assert.equal(box.scrollTop, 1400);
});

test("while a reply is being written, the lines above it are left alone", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Oui.", segments: 0, voiceError: "" }));
  await flushAll();
  await speak(env);
  lastTurn(env).stream.push(sse("transcript", { text: "Et ensuite ?", heard: "Et ensuite ?" }));
  await flushAll();
  const box = element(env, "call-thread");
  const lines = [...box.children];
  assert.equal(lines.length, 4);
  const writes = () => lines.map((line) => line.writes + line.children.reduce((sum, child) => sum + child.writes, 0));
  const before = writes();
  for (let index = 0; index < 5; index += 1) {
    lastTurn(env).stream.push(sse("delta", { text: `Mot ${index}. ` }));
    await flushAll();
    advance(env.world, 20);
  }
  assert.deepEqual(box.children, lines, "the same lines, in the same places");
  assert.deepEqual(writes().slice(0, 3), before.slice(0, 3));
  assert.match(plain(box.innerHTML), /^Toi Parle-moi des listes Kenobi Oui\. Toi Et ensuite \? Kenobi Mot 0\. Mot 1\. Mot 2\. Mot 3\. Mot 4\.$/);
});

test("a long call keeps its last forty lines", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("done", { reply: "Réponse 0.", segments: 0, voiceError: "" }));
  await flushAll();
  for (let index = 1; index <= 25; index += 1) {
    await speak(env);
    lastTurn(env).stream.push(sse("transcript", { text: `Question ${index}`, heard: `Question ${index}` }));
    lastTurn(env).stream.push(sse("done", { reply: `Réponse ${index}.`, segments: 0, voiceError: "" }));
    await flushAll();
  }
  const { children } = element(env, "call-thread");
  assert.equal(children.length, 40);
  assert.match(plain(children[0].innerHTML), /^Toi Question 6$/);
  assert.match(plain(children[39].innerHTML), /^Kenobi Réponse 25\.$/);
});

// ── Screen readers ──────────────────────────────────────────────────────────

const announced = (env) => element(env, "call-unsaid").texts.filter(Boolean);
const PIECES = ["Une liste garde ses éléments dans l’ordre.", "Elle s’écrit entre crochets, avec des virgules."];
const REPLY = PIECES.join(" ");

// Streams a reply of two pieces; `voiced` are the segments the voice makes of it.
async function reply(env, turn, voiced, voiceError = "") {
  for (const text of REPLY.match(/.{1,9}/g)) turn.stream.push(sse("delta", { text }));
  for (const index of voiced) turn.stream.push(sse("segment", { index, text: PIECES[index], ...SEGMENT_A }));
  turn.stream.push(sse("done", { reply: REPLY, segments: voiced.length, voiceError }));
  await flushAll();
}

async function wait(env, ms) {
  for (let done = 0; done < ms; done += 100) {
    advance(env.world, 100);
    await flushAll(2);
  }
}

test("what the voice says is shown, and left to the voice", async () => {
  const env = createEnv();
  env.world.greeting = { text: "Salut ! Des questions ?", audio: "AAAA" };
  await startCall(env);
  await wait(env, 1000);
  await speak(env);
  lastTurn(env).stream.push(sse("transcript", { text: "Parle-moi des listes", heard: "Parle-moi des listes" }));
  await reply(env, lastTurn(env), [0, 1]);
  await wait(env, 3000);
  assert.deepEqual(element(env, "voice-caption").texts.filter(Boolean), ["Salut ! Des questions ?", "« Parle-moi des listes »", ...PIECES]);
  assert.deepEqual(announced(env), []);
});

test("a reply without a voice is announced whole, code included", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: "Voici. " }));
  await flushAll();
  turn.stream.push(sse("done", { reply: "Voici. **Une liste** garde l’ordre.\n\n```python\nprint(1)\n```", segments: 0, voiceError: "Voix indisponible." }));
  await flushAll();
  assert.deepEqual(announced(env), ["Voici. Une liste garde l’ordre.print(1)"]);
  assert.deepEqual(element(env, "voice-caption").texts.filter(Boolean), ["« Parle-moi des listes »"], "the caption only shows what is said");
});

test("a greeting without a voice is announced", async () => {
  const env = createEnv();
  env.world.greeting = { text: "Salut ! Des questions ?" };
  await startCall(env);
  assert.deepEqual(announced(env), ["Salut ! Des questions ?"]);
});

test("the end of a reply whose voice stopped is announced, once Kenobi has said the rest", async () => {
  const { env, turn } = await callWithTurn();
  await reply(env, turn, [0], "La voix a échoué.");
  assert.equal(status(env), "Parle");
  assert.deepEqual(announced(env), [], "never over his voice");
  await wait(env, 1000);
  assert.deepEqual(announced(env), [PIECES[1]]);
  await wait(env, 5000);
  assert.equal(announced(env).length, 1);
});

test("so is the end of a reply whose connection was lost", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: `${PIECES[0]} ` }));
  turn.stream.push(sse("segment", { index: 0, text: PIECES[0], ...SEGMENT_A }));
  turn.stream.push(sse("delta", { text: "Elle s’écrit entre" }));
  await flushAll();
  turn.stream.end();
  await flushAll();
  assert.match(notice(env), /La réponse a été coupée/);
  await wait(env, 1000);
  assert.deepEqual(announced(env), ["Elle s’écrit entre"]);
});

test("a sentence that lost its sound is announced after the others", async () => {
  const skipped = await callWithTurn();
  await reply(skipped.env, skipped.turn, [1]);
  await wait(skipped.env, 1000);
  assert.deepEqual(announced(skipped.env), [PIECES[0]], "its segment never came");

  const unread = await callWithTurn();
  let sounds = 0;
  unread.env.world.decode = async () => { if ((sounds += 1) === 1) throw new DOMException("Unable to decode audio data", "EncodingError"); return { duration: 0.5 }; };
  await reply(unread.env, unread.turn, [0, 1]);
  await wait(unread.env, 1000);
  assert.deepEqual(announced(unread.env), [PIECES[0]], "its sound could not be read");
});

test("after « Interrompre », what was not said is announced if the learner says nothing", async () => {
  const { env, turn } = await callWithTurn();
  env.world.segmentSeconds = 5;
  await reply(env, turn, [0, 1]);
  await wait(env, 1000);
  element(env, "call-skip").click();
  assert.equal(notice(env), "À toi.");
  await wait(env, 1000);
  assert.deepEqual(announced(env), [], "it is the learner's turn first");
  await wait(env, 2000);
  assert.deepEqual(announced(env), [REPLY], "the sentence that was cut, and the next one");
});

test("once the learner goes on, the rest of the reply that was cut is left to the thread", async () => {
  for (const cut of [(env) => element(env, "call-skip").click(), () => {}]) {
    const { env, turn } = await callWithTurn();
    env.world.segmentSeconds = 5;
    await reply(env, turn, [0, 1]);
    await wait(env, 1000);
    cut(env);
    await speak(env);
    await wait(env, 1000);
    lastTurn(env).stream.push(sse("transcript", { text: "Et les tuples ?", heard: "Et les tuples ?" }));
    lastTurn(env).stream.push(sse("done", { reply: "", segments: 0, voiceError: "" }));
    await flushAll();
    await wait(env, 4000);
    assert.deepEqual(announced(env), []);
    assert.match(plain(element(env, "call-thread").innerHTML), new RegExp(`Kenobi · interrompu ${REPLY}`), "readable there, whole");
  }
});

test("so it is when their sentence could not be understood", async () => {
  const { env, turn } = await callWithTurn();
  env.world.segmentSeconds = 5;
  await reply(env, turn, [0, 1]);
  await wait(env, 1000);
  await speak(env);
  lastTurn(env).stream.push(sse("error", { message: "Panne." }));
  await flushAll();
  await wait(env, 4000);
  assert.equal(notice(env), "Panne. L’appel continue.");
  assert.deepEqual(announced(env), [], "they are about to say it again");
});

test("a reply cut by a noise is announced from the sentence that was cut", async () => {
  const { env, turn } = await callWithTurn();
  env.world.segmentSeconds = 5;
  await reply(env, turn, [0, 1]);
  await wait(env, 6000); // the first sentence was heard to its end
  await speak(env, 600);
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  assert.deepEqual(announced(env), [PIECES[1]]);
});

test("a question asked again after a noise announces nothing of the reply it had", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: "Une liste garde ses éléments. " }));
  await flushAll();
  await speak(env, 600);
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  assert.equal(lastTurn(env).body.text, "Parle-moi des listes");
  assert.deepEqual(announced(env), []);
});

test("an announcement stands apart from the panel, and goes with the reply it completes", async () => {
  const html = read("index.html");
  const tag = (id) => html.match(new RegExp(`<[^>]* id="${id}"[^>]*>`))[0];
  assert.equal(tag("call-unsaid"), '<p class="sr-only" id="call-unsaid" aria-live="polite">');
  const panel = html.match(/<dialog class="call-panel"[\s\S]*?<\/dialog>/)[0];
  assert.ok(!panel.includes('id="call-unsaid"'), "the call goes on when the panel is put away");
  assert.doesNotMatch(tag("voice-caption"), /aria-live/);
  assert.match(tag("call-thread"), / role="log" aria-live="off"/);

  const { env, turn } = await callWithTurn();
  await reply(env, turn, [], "Voix indisponible.");
  assert.equal(element(env, "call-unsaid").textContent, REPLY);
  await speak(env);
  assert.equal(element(env, "call-unsaid").textContent, "");
});

test("a click on the head is a shortcut of « Interrompre », and does nothing when there is nothing to cut", async () => {
  const html = read("index.html");
  assert.match(html, /<div class="voice-orb" id="voice-orb" data-state="off" aria-hidden="true">/, "no stop for the keyboard, nothing for a screen reader");
  const { env, turn } = await callWithTurn();
  element(env, "voice-orb").click();
  assert.equal(notice(env), "");
  turn.stream.push(sse("segment", { index: 0, text: "Une.", ...SEGMENT_A }));
  await flushAll();
  assert.equal(element(env, "call-skip").hidden, false);
  element(env, "voice-orb").click();
  assert.equal(notice(env), "À toi.");
  assert.equal(status(env), "Réfléchit");
  const css = read("styles.css");
  assert.match(css, /\.voice-orb\[data-state="speak"\] \{ cursor: pointer; \}/);
  assert.equal([...css.matchAll(/[^}]*\.voice-orb[^{]*\{[^}]*cursor:[^}]*\}/g)].length, 1, "the pointer shows only then");
});

// ── Reduced motion ──────────────────────────────────────────────────────────

test("the orb follows the voice level, and holds still when the system asks for less motion", async () => {
  const moving = createEnv();
  moving.world.analyserLevel = 60;
  await startCall(moving);
  advance(moving.world, 400);
  assert.ok(Number(element(moving, "voice-orb").style["--voice"]) > 0.3);

  const still = createEnv();
  still.world.analyserLevel = 60;
  still.world.reducedMotion = true;
  await startCall(still);
  advance(still.world, 400);
  assert.equal(Number(element(still, "voice-orb").style["--voice"]), 0);
});

test("a spoken turn sends the audio, the place, the history, the carried words and the learner's date", async () => {
  const env = createEnv();
  await startCall(env);
  await speak(env);
  const body = lastTurn(env).body;
  assert.deepEqual(Object.keys(body).sort(), ["audio", "carry", "history", "place", "today"]);
  assert.equal(body.today, "2026-12-04");
});
