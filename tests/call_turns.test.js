const test = require("node:test");
const assert = require("node:assert/strict");
const { ERROR_TEXT } = require("../core.js");
const { voice: LIMITS } = require("../browser/shared.js");
const {
  flushAll, sse, createEnv, startCall, element, feed, speak, advance, lastTurn, recording, plain, notice, status, callWithTurn
} = require("./call_harness.js");

const transcript = (turn, text) => turn.stream.push(sse("transcript", { text, heard: text }));

// ── Long sentences ──────────────────────────────────────────────────────────

// Speech without a pause whose frames are numbered: each one holds a level of its own.
const LEVELS = 100;
const numbered = (from) => (index) => new Float32Array(1920).fill(0.1 + 0.002 * ((from + index) % LEVELS));

// The numbers of the frames of a sentence, read in the middle of each one.
function frameNumbers(turn) {
  const { samples, rate } = recording(turn);
  const size = rate * 0.04;
  return Array.from({ length: Math.floor(samples.length / size) }, (_, index) =>
    Math.round((samples[Math.floor((index + 0.5) * size)] / 0x7fff - 0.1) / 0.002) + 0);
}

async function talk(env, ms, from = 0) {
  let answered = 0;
  for (let done = 0; done < ms; done += 1000) {
    await feed(env, 0.2, Math.min(1000, ms - done), numbered(from + done / 40));
    for (; answered < env.world.turns.length; answered += 1) transcript(env.world.turns[answered], `Partie ${answered + 1}`);
    await flushAll();
  }
}

test("someone who talks without a pause is sent in several sentences: no sound is lost, none is sent twice", async () => {
  const env = createEnv();
  await startCall(env);
  await talk(env, 100000);
  await feed(env, 0.001, 800, () => new Float32Array(1920).fill(0.1 + 0.002 * 50)); // silence for the detector only
  await flushAll();
  const { turns } = env.world;
  assert.equal(turns.length, 3);
  for (const turn of turns) assert.ok(recording(turn).seconds < LIMITS.MAX_SECONDS, `${recording(turn).seconds} s`);
  const heard = turns.flatMap(frameNumbers).slice(0, 2500);
  assert.equal(heard.length, 2500, "a hundred seconds");
  heard.forEach((number, index) => assert.equal(number, index % LEVELS, `frame ${index}`));
  assert.deepEqual(turns.map((turn) => turn.body.carry), ["", "Partie 1", "Partie 2"], "the words left without an answer open the next sentence");
});

test("the end of a last word leaves with the long sentence it ends", async () => {
  const env = createEnv();
  await startCall(env);
  await talk(env, 43320); // the sentence has just been cut: what is left is shorter than a noise
  await feed(env, 0.001, 800);
  await flushAll();
  assert.equal(env.world.turns.length, 1);
  const { seconds } = recording(lastTurn(env));
  assert.ok(seconds > 43.9 && seconds < LIMITS.MAX_SECONDS, `${seconds} s`);
});

test("muting the microphone right after the cut sends nothing more", async () => {
  const env = createEnv();
  await startCall(env);
  await talk(env, 43320);
  element(env, "call-mute").click();
  await feed(env, 0.001, 800);
  await flushAll();
  assert.equal(env.world.turns.length, 0);
});

// ── The segments of a reply ─────────────────────────────────────────────────

// A segment whose sound is told apart by its size: index + 1 bytes.
const segment = (index) => sse("segment", { index, text: `Phrase ${index}.`, audio: Buffer.alloc(index + 1).toString("base64") });
const saidSegments = (env) => env.world.decoded.map((size) => size - 1);

test("a segment that never arrives is skipped after a moment, and the rest is said", async () => {
  const { env, turn } = await callWithTurn();
  for (const index of [0, 2, 3, 5]) turn.stream.push(segment(index));
  await flushAll();
  assert.deepEqual(saidSegments(env), [0]);
  advance(env.world, 1000);
  await flushAll();
  assert.deepEqual(saidSegments(env), [0], "it may still come");
  advance(env.world, 1000);
  await flushAll();
  assert.deepEqual(saidSegments(env), [0, 2, 3]);
  turn.stream.push(segment(1));
  await flushAll();
  assert.deepEqual(saidSegments(env), [0, 2, 3], "too late to be said");
  advance(env.world, 2000);
  await flushAll();
  assert.deepEqual(saidSegments(env), [0, 2, 3, 5]);
});

test("segments out of order are said in order, once each", async () => {
  const { env, turn } = await callWithTurn();
  for (const index of [1, 0, 0, 1, 3, 2]) turn.stream.push(segment(index));
  await flushAll();
  assert.deepEqual(saidSegments(env), [0, 1, 2, 3]);
});

test("the end of a reply does not wait for the segments it is missing", async () => {
  const { env, turn } = await callWithTurn();
  for (const index of [1, 3]) turn.stream.push(segment(index));
  turn.stream.push(sse("done", { reply: "Quatre phrases.", segments: 4, voiceError: "" }));
  await flushAll();
  assert.deepEqual(saidSegments(env), [1, 3]);
});

test("a segment still waiting for another is not said once the learner has cut in", async () => {
  const { env, turn } = await callWithTurn();
  for (const index of [0, 2]) turn.stream.push(segment(index));
  await flushAll();
  await feed(env, 0.2, 600);
  advance(env.world, 3000);
  await flushAll();
  assert.deepEqual(saidSegments(env), [0]);
});

// ── A sentence that replaces another ────────────────────────────────────────

test("a sentence replaced before it was understood still opens the next one", async () => {
  const env = createEnv();
  await startCall(env);
  await speak(env);
  const [first] = env.world.turns;
  await speak(env); // the learner goes on while the first sentence is still being transcribed
  assert.equal(env.world.turns.length, 1, "the second one waits for the words of the first");
  assert.equal(first.signal.aborted, false);
  assert.equal(status(env), "Réfléchit");
  transcript(first, "Explique-moi les listes");
  await flushAll();
  assert.equal(first.signal.aborted, true, "its answer is not wanted any more");
  assert.equal(env.world.turns.length, 2);
  assert.equal(lastTurn(env).body.carry, "Explique-moi les listes");
  assert.deepEqual(lastTurn(env).body.history, []);
});

test("three sentences in a row, none understood yet: all of them reach Kenobi, in order", async () => {
  const env = createEnv();
  await startCall(env);
  for (let count = 0; count < 3; count += 1) await speak(env);
  transcript(env.world.turns[0], "Un");
  await flushAll();
  transcript(env.world.turns[1], "Un deux"); // as the server says it: the carried words, then the new ones
  await flushAll();
  assert.deepEqual(env.world.turns.map((turn) => turn.body.carry), ["", "Un", "Un deux"]);
  assert.deepEqual(env.world.turns.map((turn) => turn.signal.aborted), [true, true, false]);
});

test("a replaced sentence that comes to nothing does not hold the next one back", async () => {
  for (const [end, told] of [
    [(stream) => stream.push(sse("empty", {})), /^$/],
    [(stream) => stream.push(sse("error", { message: "La voix a échoué." })), /La voix a échoué\. L’appel continue\./],
    [(stream) => stream.end(), /La réponse a été coupée/]
  ]) {
    const env = createEnv();
    await startCall(env);
    await speak(env);
    await speak(env);
    end(env.world.turns[0].stream);
    await flushAll();
    assert.equal(env.world.turns.length, 2);
    assert.equal(lastTurn(env).body.carry, "");
    assert.match(notice(env), told);
  }
});

test("a replaced sentence that never answers is given up like any other", async () => {
  const env = createEnv();
  await startCall(env);
  await speak(env);
  await speak(env);
  advance(env.world, 61000);
  await flushAll();
  assert.equal(env.world.turns[0].signal.aborted, true);
  assert.equal(env.world.turns.length, 2);
});

test("hanging up stops every sentence still on its way", async () => {
  const env = createEnv();
  await startCall(env);
  for (let count = 0; count < 3; count += 1) await speak(env);
  env.api.hangup();
  await flushAll();
  assert.equal(env.world.turns[0].signal.aborted, true);
  transcript(env.world.turns[0], "Un");
  await flushAll();
  assert.equal(env.world.turns.length, 1);
});

// ── A sentence with nothing in it ───────────────────────────────────────────

test("a noise while Kenobi is thinking does not lose the question", async () => {
  const { env } = await callWithTurn();
  await speak(env, 600); // a cough, long enough to replace the turn
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  assert.equal(env.world.turns.length, 3, "the question is asked again");
  const { text, audio, history } = lastTurn(env).body;
  assert.deepEqual({ text, audio, history }, { text: "Parle-moi des listes", audio: undefined, history: [] });
  assert.equal(status(env), "Réfléchit");
  assert.equal(notice(env), "");
  transcript(lastTurn(env), "Parle-moi des listes");
  lastTurn(env).stream.push(sse("done", { reply: "Une liste garde l’ordre.", segments: 0, voiceError: "" }));
  await flushAll();
  assert.equal(plain(element(env, "call-thread").innerHTML), "Toi Parle-moi des listes Kenobi Une liste garde l’ordre.");
  await speak(env);
  assert.equal(lastTurn(env).body.carry, "");
});

test("nor does a noise just before the first word of the reply", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: "Une liste " }));
  await flushAll();
  await speak(env, 600);
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  const { text, history } = lastTurn(env).body;
  assert.deepEqual({ text, history }, { text: "Parle-moi des listes", history: [] });
  transcript(lastTurn(env), "Parle-moi des listes");
  await flushAll();
  assert.equal(plain(element(env, "call-thread").innerHTML), "Toi Parle-moi des listes Kenobi", "the question shows once");
});

test("nor does a noise that keeps a whole reply from being said", async () => {
  const { env, turn } = await callWithTurn();
  await feed(env, 0.2, 400);
  turn.stream.push(sse("delta", { text: "Une liste." }));
  turn.stream.push(sse("segment", { index: 0, text: "Une liste.", audio: "AAAA" }));
  turn.stream.push(sse("done", { reply: "Une liste.", segments: 1, voiceError: "" }));
  await flushAll();
  await speak(env, 200);
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  assert.equal(lastTurn(env).body.text, "Parle-moi des listes");
  assert.equal(element(env, "call-thread").children.length, 0, "asked again, it shows once it is understood");
});

test("a question asked again without success opens the next sentence", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("delta", { text: "Une liste " }));
  await flushAll();
  await speak(env, 600);
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  lastTurn(env).stream.push(sse("error", { message: "Le modèle ne répond pas." }));
  await flushAll();
  assert.equal(notice(env), "Le modèle ne répond pas. L’appel continue.");
  await speak(env);
  assert.equal(lastTurn(env).body.carry, "Parle-moi des listes");
});

test("two noises in a row do not lose the question either", async () => {
  const { env } = await callWithTurn();
  await speak(env, 600);
  await speak(env, 600);
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  assert.equal(lastTurn(env).body.text, "Parle-moi des listes");
});

test("a question whose answer was heard, or stands in the thread, is not asked again after a noise", async () => {
  for (const events of [
    [sse("delta", { text: "Une. " }), sse("segment", { index: 0, text: "Une.", audio: "AAAA" })],
    [sse("delta", { text: "Une liste." }), sse("done", { reply: "Une liste.", segments: 0, voiceError: "Voix indisponible." })]
  ]) {
    const { env, turn } = await callWithTurn();
    events.forEach((event) => turn.stream.push(event));
    await flushAll();
    advance(env.world, 1000);
    await speak(env, 600);
    lastTurn(env).stream.push(sse("empty", {}));
    await flushAll();
    assert.equal(env.world.turns.length, 2);
    assert.equal(notice(env), "Je n’ai rien entendu de clair.");
  }
});

test("a sentence with nothing clear in it is told, and sends nothing else", async () => {
  const env = createEnv();
  await startCall(env);
  await speak(env);
  lastTurn(env).stream.push(sse("empty", {}));
  await flushAll();
  assert.equal(notice(env), "Je n’ai rien entendu de clair.");
  assert.equal(status(env), "Écoute");
  assert.equal(env.world.turns.length, 1);
});

test("a turn found empty after its words leaves no reply waiting on screen", async () => {
  const { env, turn } = await callWithTurn();
  turn.stream.push(sse("empty", {}));
  await flushAll();
  assert.equal(plain(element(env, "call-thread").innerHTML), "Toi Parle-moi des listes");
  assert.doesNotMatch(element(env, "call-thread").innerHTML, /call-dots/);
  assert.equal(status(env), "Écoute");
});

// ── What the server answers ─────────────────────────────────────────────────

test("the events of a turn are read whatever their line ends, and wherever the pieces are cut", async () => {
  const body = [
    sse("transcript", { text: "Et les tuples ?", heard: "Et les tuples ?" }), sse("delta", { text: "Un tuple ne change pas." }),
    sse("segment", { index: 0, text: "Un tuple ne change pas.", audio: "AAAA" }),
    sse("done", { reply: "Un tuple ne change pas.", segments: 1, voiceError: "" })
  ].join("").replaceAll("\n", "\r\n");
  for (let cut = body.indexOf("\r"); cut !== -1; cut = body.indexOf("\r", cut + 1)) {
    const env = createEnv();
    await startCall(env);
    await speak(env);
    const { stream } = lastTurn(env);
    stream.push(body.slice(0, cut + 1)); // between \r and \n
    await flushAll();
    stream.push(body.slice(cut + 1));
    await flushAll();
    assert.deepEqual(env.world.decoded, [3], `cut at ${cut}`);
    assert.equal(plain(element(env, "call-thread").innerHTML), "Toi Et les tuples ? Kenobi Un tuple ne change pas.", `cut at ${cut}`);
  }
});

test("a recording the server refuses is told, and the call goes on", async () => {
  const refusal = (status, value) => () => ({ ok: false, status, body: {}, json: async () => value() });
  for (const [route, told] of [
    [refusal(400, () => ({ error: "Enregistrement audio illisible." })), "Enregistrement audio illisible. L’appel continue."],
    [refusal(413, () => ({ error: "Phrase trop longue (60 secondes au plus)." })), "Phrase trop longue (60 secondes au plus). L’appel continue."],
    [refusal(502, () => { throw new SyntaxError("Unexpected token <"); }), `${ERROR_TEXT.http} L’appel continue.`]
  ]) {
    const env = createEnv();
    await startCall(env);
    const answer = env.world.routes["api/call/turn"];
    env.world.routes["api/call/turn"] = route;
    await speak(env);
    assert.equal(notice(env), told);
    assert.equal(status(env), "Écoute");
    env.world.routes["api/call/turn"] = answer;
    await speak(env);
    assert.equal(env.world.turns.length, 1, "the next sentence is sent");
    transcript(lastTurn(env), "Encore une question");
    await flushAll();
    assert.equal(status(env), "Réfléchit");
  }
});
