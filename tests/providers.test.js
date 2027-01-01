// browser/providers.js against a mocked fetch: no network, no real key.
const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const P = require("../browser/providers.js");

const encoder = new TextEncoder();
const KEY = "test-key-not-real";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function config(kind = "openai", extra = {}) {
  return { provider: "custom", label: "Stub", kind, baseUrl: "https://stub.test/v1/", model: "stub-fast", apiKey: KEY,
    reasoning: "none", configured: true, ...extra };
}

function abortError() {
  const error = new Error("This operation was aborted");
  error.name = "AbortError";
  return error;
}

// A body that streams `parts` like a real fetch does: aborting the request errors it.
function stream(parts, signal, log, { gapMs = 0, stall = false } = {}) {
  let index = 0;
  return new ReadableStream({
    start(controller) {
      if (signal) {
        signal.addEventListener("abort", () => {
          log.aborted = true;
          try { controller.error(abortError()); } catch (_error) { /* already closed */ }
        }, { once: true });
      }
    },
    async pull(controller) {
      if (index < parts.length) {
        if (gapMs) await sleep(gapMs);
        const part = parts[index++];
        try { controller.enqueue(typeof part === "string" ? encoder.encode(part) : part); } catch (_error) { /* errored */ }
      } else if (stall) {
        await new Promise((resolve) => signal && signal.addEventListener("abort", resolve, { once: true }));
      } else {
        try { controller.close(); } catch (_error) { /* errored */ }
      }
    },
    cancel() {
      log.cancelled = true;
    },
  });
}

// fetchImpl answering with the given replies in order (the last one repeats), and keeping what it received.
function server(...replies) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const call = { url, init, headers: init.headers, body: init.body ? JSON.parse(init.body) : null, log: {} };
    calls.push(call);
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    return reply(call);
  };
  return { fetchImpl, calls };
}

const raw = (parts, options = {}) => (call) =>
  new Response(stream(parts, call.init.signal, call.log, options), { status: 200, headers: { "Content-Type": "text/event-stream" } });

const fail = (status, message = "refused") => () =>
  new Response(JSON.stringify({ error: { message } }), { status, headers: { "Content-Type": "application/json" } });

function openai(chunks, { stop = "stop", ...options } = {}) {
  const parts = chunks.map((text) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`);
  parts.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: stop }] })}\n\ndata: [DONE]\n\n`);
  return raw(parts, options);
}

function anthropic(chunks, { stop = "end_turn", ...options } = {}) {
  const parts = chunks.map((text) =>
    `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text } })}\n\n`);
  parts.push(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: stop } })}\n\n`);
  parts.push('event: message_stop\ndata: {"type": "message_stop"}\n\n');
  return raw(parts, options);
}

async function collect(iterable) {
  const events = [];
  for await (const event of iterable) events.push(event);
  return events;
}

async function failure(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a ProviderError");
}

const user = (content) => [{ role: "user", content }];
const deltas = (events) => events.filter(([kind]) => kind === "delta").map(([, text]) => text);
const reset = () => P._quirks.clear();

test("an OpenAI-compatible stream gives deltas then done, with the same request as Python", async () => {
  reset();
  const { fetchImpl, calls } = server(openai(["Bon", "jour", " !"]));
  const events = await collect(P.streamChat(config(), "Système.", user("Salut"), { fetchImpl }));
  assert.deepEqual(deltas(events), ["Bon", "jour", " !"]);
  const [kind, done] = events[events.length - 1];
  assert.equal(kind, "done");
  assert.deepEqual(Object.keys(done), ["elapsed", "firstToken", "truncated", "model"]);
  assert.equal(done.truncated, false);
  assert.equal(done.model, "stub-fast");
  const [request] = calls;
  assert.equal(request.url, "https://stub.test/v1/chat/completions");
  assert.equal(request.init.method, "POST");
  assert.deepEqual(request.headers, { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: "Bearer " + KEY });
  assert.deepEqual(request.body, {
    model: "stub-fast", stream: true, messages: [{ role: "system", content: "Système." }, { role: "user", content: "Salut" }],
    max_tokens: 4000, temperature: 0.4, reasoning_effort: "none",
  });
  // "auto" sends no reasoning setting, and no system prompt means no system message.
  const second = server(openai(["ok"]));
  await collect(P.streamChat(config("openai", { reasoning: "auto" }), "", user("a"), { fetchImpl: second.fetchImpl, maxTokens: 50, temperature: null }));
  assert.deepEqual(second.calls[0].body, { model: "stub-fast", stream: true, messages: [{ role: "user", content: "a" }], max_tokens: 50 });
});

test("SSE cut at awkward places, CRLF, comments, named events and multi-line data are read like Python", async () => {
  reset();
  const accent = encoder.encode('data: {"choices":[{"delta":{"content":"é"}}]}\n\n');
  const cut = accent.indexOf(0xc3) + 1;  // inside the two bytes of "é"
  const parts = [
    ": keep-alive comment\r\n", "da", "ta: {\"choices\":[{\"delta\":{\"con", "tent\":\"Un\"}}]}\r", "\n\r\n",
    accent.subarray(0, cut), accent.subarray(cut),
    "event: message\ndata: {\"choices\":\ndata: [{\"delta\":{\"content\":\" deux\"}}]}\n\n",
    "data: pas du JSON\n\n", "   \n", "data:{\"choices\":[{\"delta\":{\"content\":\"!\"},\"finish_reason\":\"length\"}]}",
  ];
  const { fetchImpl } = server(raw(parts));
  const events = await collect(P.streamChat(config(), "", user("a"), { fetchImpl }));
  assert.deepEqual(deltas(events), ["Un", "é", " deux", "!"]);
  assert.equal(events[events.length - 1][1].truncated, true);
});

test("reasoning parts are never taken for the reply", async () => {
  reset();
  const chunk = (delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
  const { fetchImpl } = server(raw([
    chunk({ reasoning_content: "je réfléchis" }),
    chunk({ content: [{ type: "reasoning", text: "plan" }, { type: "thinking", text: "hmm" }, { type: "text", text: "A" }] }),
    chunk({ content: [{ type: "output_text", text: "B" }, { type: "text", text: 3 }, "C"] }),
    "data: [DONE]\n\n",
  ]));
  const events = await collect(P.streamChat(config(), "", user("a"), { fetchImpl }));
  assert.deepEqual(deltas(events), ["A", "B"]);
  const only = server(raw([chunk({ reasoning_content: "rien d'autre" }), "data: [DONE]\n\n"]));
  const error = await failure(collect(P.streamChat(config(), "", user("a"), { fetchImpl: only.fetchImpl })));
  assert.deepEqual([error.status, error.code, error.message], [502, "empty_reply", "Le modèle a renvoyé une réponse vide."]);
});

test("the Anthropic protocol uses its own headers, body and events", async () => {
  reset();
  const extra = [
    'event: message_start\ndata: {"type": "message_start", "message": {}}\n\n',
    'event: ping\ndata: {"type": "ping"}\n\n',
    'event: content_block_delta\ndata: {"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": "hmm"}}\n\n',
  ];
  const { fetchImpl, calls } = server(anthropic(["Oui", "."], { stop: "max_tokens" }));
  const [text, done] = await P.complete(config("anthropic"), "Système.", user("Salut"), { fetchImpl, maxTokens: 70000 });
  assert.equal(text, "Oui.");
  assert.equal(done.truncated, true);
  const [request] = calls;
  assert.equal(request.url, "https://stub.test/v1/messages");
  assert.deepEqual(request.headers, {
    "Content-Type": "application/json", Accept: "text/event-stream", "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true", "x-api-key": KEY,
  });
  assert.deepEqual(request.body, {
    model: "stub-fast", stream: true, messages: [{ role: "user", content: "Salut" }], max_tokens: 64000,
    system: [{ type: "text", text: "Système.", cache_control: { type: "ephemeral" } }], temperature: 0.4,
  });
  // Thinking deltas are skipped, and message_stop ends the reading even if something follows.
  const more = server(raw([...extra,
    'event: content_block_delta\ndata: {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Fin"}}\n\n',
    'event: message_stop\ndata: {"type": "message_stop"}\n\n',
    'event: content_block_delta\ndata: {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "trop"}}\n\n']));
  assert.equal((await P.complete(config("anthropic"), "", user("a"), { fetchImpl: more.fetchImpl }))[0], "Fin");
});

test("HTTP errors are named for the person and never show the key", async () => {
  const cases = [
    [401, "auth", "Clé refusée par Stub : vérifie-la dans les réglages."],
    [403, "forbidden", "Accès refusé par Stub : boom"],
    [404, "not_found", "Modèle « stub-fast » ou adresse introuvable chez Stub."],
    [429, "rate", "Limite ou crédit atteint chez Stub : réessaie dans un instant."],
    [500, "upstream", "Stub a répondu par une erreur 500 : boom"],
  ];
  for (const [status, code, message] of cases) {
    reset();
    const { fetchImpl } = server(fail(status, "boom"));
    const error = await failure(P.complete(config(), "", user("a"), { fetchImpl }));
    assert.equal(error.name, "ProviderError");
    assert.deepEqual([error.code, error.message], [code, message]);
    assert.equal(error.status, status === 429 ? 503 : 502);
    assert.ok(!error.message.includes(KEY));
  }
  reset();
  const empty = server(() => new Response(null, { status: 503 }));
  const error = await failure(P.complete(config("openai", { label: "" }), "", user("a"), { fetchImpl: empty.fetchImpl }));
  assert.equal(error.message, "Le fournisseur a répondu par une erreur 503.");
});

test("a wrong key answered with 400 is a key problem: one request, nothing learnt", async () => {
  reset();
  const { fetchImpl, calls } = server(fail(400, "API key not valid. Please pass a valid API key."));
  const error = await failure(P.complete(config(), "", user("a"), { fetchImpl }));
  assert.equal(error.code, "auth");
  assert.equal(calls.length, 1);
  assert.equal(P._quirks.size, 0);
});

test("max_tokens switches to the name the model wants, and the name is kept", async () => {
  reset();
  const { fetchImpl, calls } = server(fail(400, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead."), openai(["ok"]));
  await P.complete(config(), "", user("a"), { fetchImpl, maxTokens: 50 });
  assert.equal(calls[0].body.max_tokens, 50);
  assert.equal(calls[1].body.max_completion_tokens, 50);
  assert.ok(!("max_tokens" in calls[1].body));
  await P.complete(config(), "", user("b"), { fetchImpl, maxTokens: 50 });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].body.max_completion_tokens, 50);
});

test("a refused reasoning or temperature setting is dropped and remembered", async () => {
  reset();
  const reasoning = server(fail(400, "Unsupported parameter: 'reasoning_effort'"), openai(["un"]), openai(["deux"]));
  assert.equal((await P.complete(config(), "", user("a"), { fetchImpl: reasoning.fetchImpl }))[0], "un");
  assert.equal((await P.complete(config(), "", user("b"), { fetchImpl: reasoning.fetchImpl }))[0], "deux");
  assert.deepEqual(reasoning.calls.map((call) => "reasoning_effort" in call.body), [true, false, false]);
  reset();
  const temperature = server(fail(422, "temperature does not support 0.4 with this model"), openai(["ok"]));
  await P.complete(config(), "", user("a"), { fetchImpl: temperature.fetchImpl });
  assert.deepEqual(temperature.calls.map((call) => "temperature" in call.body), [true, false]);
  assert.deepEqual([...P._quirks.values()], [{ no_temperature: true }]);
});

test("a refusal that no setting explains teaches nothing", async () => {
  reset();
  const tooLong = "This model's maximum context length is 8192 tokens.";
  const { fetchImpl, calls } = server(fail(400, tooLong), fail(400, tooLong), openai(["ok"]));
  const error = await failure(P.complete(config(), "", user("a"), { fetchImpl }));
  assert.deepEqual([error.code, error.message], ["bad_request", `Stub a refusé la demande : ${tooLong}`]);
  assert.equal(calls.length, 2);
  assert.deepEqual(Object.keys(calls[1].body), ["model", "stream", "messages"]);
  assert.equal(P._quirks.size, 0);
  await P.complete(config(), "", user("b"), { fetchImpl });
  const body = calls[calls.length - 1].body;
  assert.deepEqual([body.reasoning_effort, "temperature" in body, "max_tokens" in body], ["none", true, true]);
});

test("after four refused attempts the request is given up and nothing stays learnt", async () => {
  reset();
  const { fetchImpl, calls } = server(fail(400, "use max_completion_tokens"), fail(400, "reasoning is not supported"),
    fail(400, "temperature is not supported"), fail(400, "max_completion_tokens is not supported"));
  const error = await failure(P.complete(config(), "", user("a"), { fetchImpl }));
  assert.deepEqual([error.status, error.code, error.message], [502, "bad_request", "Stub refuse les réglages de la demande."]);
  assert.equal(calls.length, 4);
  assert.deepEqual(Object.keys(calls[3].body), ["model", "stream", "messages", "max_completion_tokens"]);
  assert.equal(P._quirks.size, 0);
});

test("a call that fails neither misleads nor erases what another one learns", async () => {
  reset();
  let retried, learnt;
  const waiting = new Promise((resolve) => { retried = resolve; });
  const over = new Promise((resolve) => { learnt = resolve; });
  const sent = [];
  const fetchImpl = async (_url, init) => {
    const { model, stream: _stream, messages, ...settings } = JSON.parse(init.body);
    if (messages[0].content === "Trop long") {
      if (!("temperature" in settings)) {  // tried again without its optional settings: the other call runs meanwhile
        retried();
        await over;
      }
      return fail(400, "This model's maximum context length is 8192 tokens.")();
    }
    sent.push(settings);
    return "max_tokens" in settings ? fail(400, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.")()
      : openai([model])({ init, log: {} });
  };
  const other = failure(P.complete(config(), "", user("Trop long"), { fetchImpl }));
  await waiting;
  await P.complete(config(), "", user("a"), { fetchImpl, maxTokens: 50 });
  learnt();
  assert.equal((await other).code, "bad_request");
  assert.deepEqual(sent, [{ max_tokens: 50, temperature: 0.4, reasoning_effort: "none" },
    { max_completion_tokens: 50, temperature: 0.4, reasoning_effort: "none" }]);
  assert.deepEqual([...P._quirks.values()], [{ max_key: "max_completion_tokens" }]);
});

test("what is learnt of the models is bounded, and the oldest goes first", async () => {
  reset();
  let requests = 0;
  const fetchImpl = async (_url, init) => {
    requests += 1;
    return "temperature" in JSON.parse(init.body) ? fail(400, "temperature is not supported")() : openai(["ok"])({ init, log: {} });
  };
  const refusals = async (model) => {
    const before = requests;
    await P.complete(config("openai", { model }), "", user("a"), { fetchImpl });
    return requests - before - 1;
  };
  for (let index = 0; index < 100; index += 1) assert.equal(await refusals(`m${index}`), 1);
  assert.deepEqual([await refusals("m0"), await refusals("m99")], [0, 0], "learnt");
  assert.equal(await refusals("another"), 1);
  assert.equal(P._quirks.size, 100);
  assert.deepEqual([await refusals("m1"), await refusals("another"), await refusals("m0")], [0, 0, 1]);
});

test("Anthropic learns a lower max_tokens cap", async () => {
  reset();
  const { fetchImpl, calls } = server(fail(400, "max_tokens: 20000 > 8192, which is the maximum allowed"), anthropic(["ok"]));
  await P.complete(config("anthropic"), "", user("a"), { fetchImpl, maxTokens: 20000 });
  assert.deepEqual(calls.map((call) => call.body.max_tokens), [20000, 8192]);
});

test("unconfigured, empty, unreachable and relative addresses are told apart", async () => {
  reset();
  let error = await failure(P.complete({ ...config(), configured: false }, "", user("a")));
  assert.deepEqual([error.status, error.code], [409, "unconfigured"]);
  error = await failure(P.complete(config(), "", [{ role: "assistant", content: "Bonjour" }, { role: "user", content: "  " }]));
  assert.deepEqual([error.status, error.code, error.message], [400, "empty", "Message vide."]);
  const offline = server(() => { throw new TypeError("Failed to fetch"); });
  error = await failure(P.complete(config(), "", user("a"), { fetchImpl: offline.fetchImpl }));
  assert.deepEqual([error.status, error.code, error.message], [503, "unreachable", "Stub est injoignable (erreur réseau)."]);
  const nowhere = server(openai(["ok"]));
  error = await failure(P.complete(config("openai", { baseUrl: "" }), "", user("a"), { fetchImpl: nowhere.fetchImpl }));
  assert.equal(error.message, "Stub est injoignable (adresse invalide).");
  assert.equal(nowhere.calls.length, 0);
});

test("the native fetch is used, not the page's /api shim", async () => {
  reset();
  const { fetchImpl, calls } = server(openai(["natif"]));
  const shim = globalThis.fetch;
  globalThis.__kenobiNativeFetch = fetchImpl;
  globalThis.fetch = () => assert.fail("the shim must not be called");
  try {
    assert.equal((await P.complete(config(), "", user("a")))[0], "natif");
  } finally {
    globalThis.fetch = shim;
    delete globalThis.__kenobiNativeFetch;
  }
  assert.equal(calls.length, 1);
});

test("aborting the signal stops a reply in progress and the request", async () => {
  reset();
  const { fetchImpl, calls } = server(openai(["un", "deux", "trois"]));
  const controller = new AbortController();
  const seen = [];
  const error = await failure((async () => {
    for await (const [, value] of P.streamChat(config(), "", user("a"), { fetchImpl, signal: controller.signal })) {
      seen.push(value);
      controller.abort();
    }
  })());
  assert.deepEqual([error.status, error.code, error.message], [499, "cancelled", "Réponse interrompue."]);
  assert.deepEqual(seen, ["un"]);
  assert.equal(calls[0].init.signal.aborted, true);
  const early = server(openai(["x"]));
  const already = new AbortController();
  already.abort();
  const late = await failure(P.complete(config(), "", user("a"), { fetchImpl: early.fetchImpl, signal: already.signal }));
  assert.equal(late.code, "cancelled");
  assert.equal(early.calls.length, 0);
});

test("closing the generator early aborts the request", async () => {
  reset();
  const { fetchImpl, calls } = server(openai(["un", "deux", "trois"], { stall: true }));
  for await (const [kind] of P.streamChat(config(), "", user("a"), { fetchImpl })) {
    if (kind === "delta") break;
  }
  assert.equal(calls[0].init.signal.aborted, true);
  assert.equal(calls[0].log.cancelled || calls[0].log.aborted, true);
});

test("an abort while waiting for the headers ends at once, even if fetch ignores it", async () => {
  reset();
  const { fetchImpl } = server(() => new Promise(() => {}));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const started = Date.now();
  const error = await failure(P.complete(config(), "", user("a"), { fetchImpl, signal: controller.signal }));
  assert.equal(error.code, "cancelled");
  assert.ok(Date.now() - started < 1000);
});

test("timeouts: headers, silence between chunks, and the whole reply", async () => {
  reset();
  const hanging = server(() => new Promise(() => {}));
  let error = await failure(P.complete(config(), "", user("a"), { fetchImpl: hanging.fetchImpl, connectTimeout: 30 }));
  assert.deepEqual([error.status, error.code, error.message], [503, "unreachable", "Stub est injoignable (délai dépassé)."]);
  const silent = server(raw(['data: {"choices":[{"delta":{"content":"un"}}]}\n\n'], { stall: true }));
  const seen = [];
  error = await failure((async () => {
    for await (const [kind, value] of P.streamChat(config(), "", user("a"), { fetchImpl: silent.fetchImpl, readTimeout: 40 })) {
      if (kind === "delta") seen.push(value);
    }
  })());
  assert.deepEqual([error.status, error.code, error.message, seen], [504, "timeout", "Le modèle ne répond plus.", ["un"]]);
  assert.equal(silent.calls[0].init.signal.aborted, true);
  const slow = server(openai(Array.from({ length: 100 }, (_, index) => `${index} `), { gapMs: 15 }));
  error = await failure(P.complete(config(), "", user("a"), { fetchImpl: slow.fetchImpl, timeout: 80 }));
  assert.deepEqual([error.status, error.code, error.message], [504, "timeout", "Le modèle n’a pas terminé à temps."]);
});

test("a reply longer than MAX_REPLY is refused", async () => {
  reset();
  const piece = "a".repeat(50000);
  const { fetchImpl } = server(openai([piece, piece, piece, piece, piece]));
  const seen = [];
  const error = await failure((async () => {
    for await (const [kind, value] of P.streamChat(config(), "", user("a"), { fetchImpl })) if (kind === "delta") seen.push(value);
  })());
  assert.deepEqual([error.code, error.message, seen.length], ["too_long", "Réponse du modèle trop longue.", 4]);
});

test("an error inside the stream is reported", async () => {
  reset();
  const openaiError = server(raw(['data: {"choices":[{"delta":{"content":"début"}}]}\n\n', 'data: {"error": {"message": "overloaded"}}\n\n']));
  let error = await failure(P.complete(config(), "", user("a"), { fetchImpl: openaiError.fetchImpl }));
  assert.deepEqual([error.status, error.code, error.message], [502, "upstream", "Le modèle a signalé une erreur : overloaded"]);
  const plain = server(raw(['data: {"error": "quota"}\n\n']));
  error = await failure(P.complete(config(), "", user("a"), { fetchImpl: plain.fetchImpl }));
  assert.equal(error.message, "Le modèle a signalé une erreur : quota");
  const anthropicError = server(raw(['event: error\ndata: {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}\n\n']));
  error = await failure(P.complete(config("anthropic"), "", user("a"), { fetchImpl: anthropicError.fetchImpl }));
  assert.equal(error.message, "Le modèle a signalé une erreur : Overloaded");
});

test("messages alternate and start with the user", () => {
  assert.deepEqual(P.normalizeMessages([
    { role: "assistant", content: "Avant tout." },
    { role: "user", content: "Un" },
    { role: "user", content: "Deux" },
    { role: "assistant", content: "" },
    { role: "assistant", content: "Trois" },
    { role: "system", content: "  Quatre\n" },
  ]), [{ role: "user", content: "Un\n\nDeux" }, { role: "assistant", content: "Trois" }, { role: "user", content: "Quatre" }]);
});

test("validation errors in a list read like Python's", () => {
  const body = JSON.stringify({ detail: [{ loc: ["body", "x"], msg: "field required" }, { loc: ["y"], type: "int" }, "trois", "quatre"] });
  assert.equal(P._errorDetail(body), "field required; {'loc': ['y'], 'type': 'int'}; trois");
  assert.equal(P._httpError(config(), 422, encoder.encode(body)).message,
    "Stub a refusé la demande : field required; {'loc': ['y'], 'type': 'int'}; trois");
  assert.equal(P._errorDetail('{"error": {"message": "  a\\n\\tb  "}}'), "a b");
  assert.equal(P._errorDetail("pas du JSON"), "");
});

test("models are listed without the ones that do not chat, sorted, with their labels", async () => {
  const items = [
    { id: "stub-large", name: "Stub Large" }, { id: "stub-fast" }, { id: "text-embedding-3" }, "Plain-Model",
    { name: "models/gemini-pro", display_name: "Gemini Pro" }, { id: "voxtral-mini" },
    { id: "mistral-ocr", capabilities: { completion_chat: true } }, { id: "codestral", capabilities: { completion_chat: false } },
    { id: "stub-fast" }, { id: "x".repeat(121) }, { id: "  spaced  ", display_name: "spaced" }, 42, null,
  ];
  const { fetchImpl, calls } = server(() => new Response(JSON.stringify({ data: items })));
  const models = await P.listModels(config(), { fetchImpl });
  assert.deepEqual(models, [
    { id: "gemini-pro", label: "Gemini Pro" }, { id: "mistral-ocr", label: "" }, { id: "Plain-Model", label: "" },
    { id: "spaced", label: "" }, { id: "stub-fast", label: "" }, { id: "stub-large", label: "Stub Large" },
  ]);
  assert.equal(calls[0].url, "https://stub.test/v1/models");
  assert.equal(calls[0].init.method, "GET");
  assert.deepEqual(calls[0].headers, { "Content-Type": "application/json", Authorization: "Bearer " + KEY });

  const claude = server(() => new Response(JSON.stringify({ models: [{ id: "claude-x", display_name: "Claude X" }] })));
  assert.deepEqual(await P.listModels(config("anthropic"), { fetchImpl: claude.fetchImpl }), [{ id: "claude-x", label: "Claude X" }]);
  assert.equal(claude.calls[0].url, "https://stub.test/v1/models?limit=200");
  assert.equal(claude.calls[0].headers["x-api-key"], KEY);

  const refused = server(fail(404, "nope"));
  let error = await failure(P.listModels(config(), { fetchImpl: refused.fetchImpl }));
  assert.equal(error.message, "Adresse de l’API introuvable chez Stub.");
  const broken = server(() => new Response("<html>"));
  error = await failure(P.listModels(config(), { fetchImpl: broken.fetchImpl }));
  assert.deepEqual([error.status, error.code, error.message], [502, "upstream", "Liste des modèles illisible."]);
  error = await failure(P.listModels({ ...config(), baseUrl: "" }));
  assert.deepEqual([error.status, error.message], [400, "Adresse de l’API manquante."]);
  const many = server(() => new Response(JSON.stringify(Array.from({ length: 600 }, (_, index) => `m-${String(index).padStart(3, "0")}`))));
  assert.equal((await P.listModels(config(), { fetchImpl: many.fetchImpl })).length, 500);
});


// ── The end of a stream, errors in disguise, redirects, keys and timing ───────

const finish = (...parts) => raw(parts);
const delta = (text, extra = {}) => `data: ${JSON.stringify({ choices: [{ delta: { content: text }, ...extra }] })}\n\n`;
const claudeDelta = (text) => `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text } })}\n\n`;

async function done(fetchImpl, kind = "openai") {
  const events = await collect(P.streamChat(config(kind), "", user("a"), { fetchImpl }));
  return events[events.length - 1][1];
}

test("a stream that ends without any end marker is flagged truncated, one that ends properly is not", async () => {
  reset();
  assert.equal((await done(server(finish(delta("Bonjour, je"))).fetchImpl)).truncated, true);
  assert.equal((await done(server(finish(claudeDelta("Bonjour, je"))).fetchImpl, "anthropic")).truncated, true);
  assert.equal((await done(server(openai(["ok"])).fetchImpl)).truncated, false);
  assert.equal((await done(server(finish(delta("a"), "data: [DONE]\n\n")).fetchImpl)).truncated, false);
  assert.equal((await done(server(finish(delta("a", { finish_reason: "stop" }))).fetchImpl)).truncated, false);
  assert.equal((await done(server(anthropic(["ok"])).fetchImpl, "anthropic")).truncated, false);
  assert.equal((await done(server(finish(claudeDelta("a"), 'event: message_stop\ndata: {"type": "message_stop"}\n\n')).fetchImpl, "anthropic")).truncated, false);
  assert.equal((await done(server(openai(["ok"], { stop: "length" })).fetchImpl)).truncated, true);
});

test("a JSON error answered with status 200 gives the provider's sentence, not an empty reply", async () => {
  reset();
  const body = (value, pretty) => () => new Response(JSON.stringify(value, null, pretty), { status: 200 });
  let error = await failure(P.complete(config(), "", user("a"),
    { fetchImpl: server(body({ error: { message: "Rate limit reached for this model." } })).fetchImpl }));
  assert.deepEqual([error.status, error.code, error.message],
    [502, "upstream", "Le modèle a signalé une erreur : Rate limit reached for this model."]);
  error = await failure(P.complete(config("anthropic"), "", user("a"),
    { fetchImpl: server(body({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 2)).fetchImpl }));
  assert.equal(error.message, "Le modèle a signalé une erreur : Overloaded");
  error = await failure(P.complete(config(), "", user("a"), { fetchImpl: server(body({})).fetchImpl }));
  assert.equal(error.code, "empty_reply");
});

test("a 403 that is not about the key tells its reason; the key problems stay key problems", async () => {
  const cases = [
    ["Requests from referer <https://kenobi.example.org/> are blocked.", "forbidden", "Accès refusé par Stub : Requests from referer <https://kenobi.example.org/> are blocked."],
    ["The API key is invalid.", "auth", "Clé refusée par Stub : vérifie-la dans les réglages."],
    ["", "forbidden", "Accès refusé par Stub (erreur 403) : vérifie ta clé, ses droits et le modèle choisi."],
  ];
  for (const [detail, code, message] of cases) {
    reset();
    const error = await failure(P.complete(config(), "", user("a"), { fetchImpl: server(fail(403, detail)).fetchImpl }));
    assert.deepEqual([error.status, error.code, error.message], [502, code, message]);
  }
});

test("a request the browser blocks says so and gives the remedy; other failures stay plain", async () => {
  const offline = (url) => server(() => { throw new TypeError("Failed to fetch"); });
  const ask = (baseUrl) => failure(P.complete(config("openai", { baseUrl }), "", user("a"), { fetchImpl: offline().fetchImpl }));
  let error = await ask("http://127.0.0.1:11434/v1");
  assert.deepEqual([error.status, error.code], [503, "unreachable"]);
  assert.equal(error.message, "Stub est injoignable : il est arrêté, ou le navigateur refuse que cette page l’appelle. "
    + "Pour Ollama, règle OLLAMA_ORIGINS sur l’adresse de cette page.");
  globalThis.location = { origin: "https://kenobi.example.org" };
  try {
    error = await ask("http://localhost:11434/v1");
    assert.match(error.message, /Pour Ollama, lance-le avec OLLAMA_ORIGINS=https:\/\/kenobi\.example\.org ollama serve\.$/u);
    error = await ask("https://[::1]:8443/v1");
    assert.match(error.message, /OLLAMA_ORIGINS/u);
  } finally {
    delete globalThis.location;
  }
  error = await ask("http://serveur.example/v1");
  assert.equal(error.message, "Stub est injoignable : le navigateur bloque une adresse http:// hors de cet ordinateur. "
    + "Utilise une adresse https:// dans les réglages.");
  error = await ask("https://api.example/v1");
  assert.equal(error.message, "Stub est injoignable (erreur réseau).");
});

test("network causes are told in French, without the raw technical text", async () => {
  const cases = [
    ["ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:9", "connexion refusée"],
    ["ENOTFOUND", "getaddrinfo ENOTFOUND api.example", "adresse introuvable"],
    ["ECONNRESET", "read ECONNRESET", "connexion coupée"],
    ["UND_ERR_CONNECT_TIMEOUT", "Connect Timeout Error", "délai dépassé"],
    ["CERT_HAS_EXPIRED", "certificate has expired", "connexion sécurisée refusée"],
  ];
  for (const [code, text, reason] of cases) {
    const cause = Object.assign(new Error(text), { code });
    const offline = server(() => { throw Object.assign(new TypeError("fetch failed"), { cause }); });
    const error = await failure(P.complete(config(), "", user("a"), { fetchImpl: offline.fetchImpl }));
    assert.equal(error.message, `Stub est injoignable (${reason}).`);
  }
});

test("a list of models cut on its way is never taken for a whole one, and the message says so", async () => {
  // The real fetch on a real socket: the network stack compares what came with what was announced, the page cannot
  // (the size announced for a compressed body is not the one it reads).
  const answers = [["Content-Length: 1000", '{"data": [', "end"], ["Content-Length: 1000", '{"data": []}', "end"],
    ["Transfer-Encoding: chunked", '100\r\n{"data": [', "end"], ["Content-Length: 1000", '{"data": [', "destroy"]];
  for (const [header, body, leave] of answers) {
    const provider = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => socket.write(`HTTP/1.1 200 OK\r\n${header}\r\n\r\n${body}`, () => setTimeout(() => socket[leave](), 20)));
    });
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    try {
      const error = await failure(P.listModels(config("openai", { baseUrl: `http://127.0.0.1:${provider.address().port}/v1` })));
      assert.deepEqual([error.status, error.code, error.message],
        [502, "upstream", "La liste des modèles est arrivée incomplète : réessaie dans un instant."]);
    } finally {
      provider.close();
    }
  }
});

test("a key with a character a header cannot carry is a key problem, before any request", async () => {
  for (const apiKey of ["cle\u200bfactice", "cle\u2018factice", "clé", "cle factice", "cle\nfactice"]) {
    for (const kind of ["openai", "anthropic"]) {
      reset();
      const { fetchImpl, calls } = server(openai(["ok"]));
      const error = await failure(P.complete(config(kind, { apiKey }), "", user("a"), { fetchImpl }));
      assert.deepEqual([error.status, error.code], [502, "auth"]);
      assert.ok(error.message.startsWith("Clé illisible pour Stub"), error.message);
      assert.ok(!error.message.includes(apiKey));
      assert.equal(calls.length, 0);
    }
  }
  const { fetchImpl, calls } = server(() => new Response("[]"));
  const error = await failure(P.listModels(config("openai", { apiKey: "cle\u200bfactice" }), { fetchImpl }));
  assert.equal(error.code, "auth");
  assert.equal(calls.length, 0);
});

test("a redirection is never followed: the request asks not to, and a redirect answer is an error", async () => {
  reset();
  const moved = server((call) => new Response(null, { status: 307, headers: { Location: "http://elsewhere.test/" } }));
  let error = await failure(P.complete(config("anthropic"), "", user("a"), { fetchImpl: moved.fetchImpl }));
  assert.equal(moved.calls[0].init.redirect, "manual");
  assert.deepEqual([error.status, error.code], [502, "redirect"]);
  assert.match(error.message, /redirection/u);
  for (const status of [301, 302, 303, 308]) {
    error = await failure(P.complete(config(), "", user("a"), { fetchImpl: server(() => new Response(null, { status })).fetchImpl }));
    assert.equal(error.code, "redirect");
  }
  // What a browser gives back for "manual": an opaque redirect, with status 0 and no body.
  const opaque = server(() => ({ ok: false, status: 0, type: "opaqueredirect", body: null }));
  error = await failure(P.complete(config(), "", user("a"), { fetchImpl: opaque.fetchImpl }));
  assert.equal(error.code, "redirect");
  error = await failure(P.listModels(config(), { fetchImpl: opaque.fetchImpl }));
  assert.equal(error.code, "redirect");
});

test("a local model is bounded by the total deadline only while its headers are awaited, a remote one by the short wait", async () => {
  reset();
  const hanging = server(() => new Promise(() => {}));
  let error = await failure(P.complete(config("openai", { baseUrl: "http://127.0.0.1:11434/v1" }), "", user("a"),
    { fetchImpl: hanging.fetchImpl, connectTimeout: 20, timeout: 120 }));
  assert.deepEqual([error.status, error.code, error.message], [504, "timeout", "Le modèle n’a pas terminé à temps."]);
  const slow = server(() => new Promise((resolve) => setTimeout(() => resolve(openai(["tardif"])({ init: {}, log: {} })), 80)));
  const [text] = await P.complete(config("openai", { baseUrl: "http://localhost:11434/v1" }), "", user("a"),
    { fetchImpl: slow.fetchImpl, connectTimeout: 20 });
  assert.equal(text, "tardif");
  error = await failure(P.complete(config("openai", { baseUrl: "https://api.example/v1" }), "", user("a"),
    { fetchImpl: hanging.fetchImpl, connectTimeout: 20, timeout: 2000 }));
  assert.deepEqual([error.status, error.code], [503, "unreachable"]);
});

test("a too large max_tokens is lowered to the announced limit and kept, an unsupported one is dropped", async () => {
  reset();
  const sent = (calls) => calls.map((call) => call.body.max_tokens);
  const big = server(fail(400, "max_tokens is too large: 5000. This model supports at most 2048 completion tokens, whereas you provided 5000."),
    openai(["ok"]), openai(["encore"]));
  await P.complete(config(), "", user("a"), { fetchImpl: big.fetchImpl, maxTokens: 5000 });
  await P.complete(config(), "", user("a"), { fetchImpl: big.fetchImpl, maxTokens: 5000 });
  assert.deepEqual(sent(big.calls), [5000, 2048, 2048]);
  reset();
  const blind = server(fail(400, "max_tokens is too large for this model"), openai(["ok"]));
  await P.complete(config(), "", user("a"), { fetchImpl: blind.fetchImpl, maxTokens: 4000 });
  assert.deepEqual(sent(blind.calls), [4000, 2000]);
  reset();
  const unsupported = server(fail(400, "Unsupported parameter: 'max_tokens' is not supported with this model."), openai(["ok"]), openai(["encore"]));
  await P.complete(config(), "", user("a"), { fetchImpl: unsupported.fetchImpl, maxTokens: 500 });
  await P.complete(config(), "", user("a"), { fetchImpl: unsupported.fetchImpl, maxTokens: 500 });
  assert.deepEqual(sent(unsupported.calls), [500, undefined, undefined]);
});

test("an event and a stream have a size limit", async () => {
  reset();
  const line = `data: ${"x".repeat(1000000)}\n`;
  let error = await failure(P.complete(config(), "", user("a"), { fetchImpl: server(finish(line, line, line, line, line, "\n")).fetchImpl }));
  assert.deepEqual([error.code, error.message], ["too_long", "Réponse du modèle trop longue."]);
  const keepalive = `: ${"k".repeat(1000000)}\n`;
  error = await failure(P.complete(config(), "", user("a"), { fetchImpl: server(finish(...Array(35).fill(keepalive))).fetchImpl }));
  assert.equal(error.code, "too_long");
});

test("a byte order mark before the stream hides nothing", async () => {
  reset();
  const read = async (kind, ...parts) => (await P.complete(config(kind), "", user("a"), { fetchImpl: server(finish(...parts)).fetchImpl }))[0];
  assert.equal(await read("openai", "\ufeff" + delta("un"), delta(" deux")), "un deux");
  const mark = encoder.encode("\ufeff");
  assert.equal(await read("openai", mark.subarray(0, 1), mark.subarray(1), delta("en morceaux")), "en morceaux");
  assert.equal(await read("anthropic", "\ufeff" + claudeDelta("un"), claudeDelta(" deux")), "un deux");
  const error = await failure(read("openai", "\ufeff" + JSON.stringify({ error: { message: "Overloaded" } })));
  assert.equal(error.message, "Le modèle a signalé une erreur : Overloaded");
});

test("a line is read whole up to the size of an event, and refused with a message past it", async () => {
  reset();
  const long = (size) => delta("dans la longue ligne", { note: "x".repeat(size) });
  const events = await collect(P.streamChat(config(), "", user("a"), { fetchImpl: server(finish(long(1100000), delta(" et après"), "data: [DONE]\n\n")).fetchImpl }));
  assert.deepEqual(deltas(events), ["dans la longue ligne", " et après"]);
  assert.equal(events[events.length - 1][1].truncated, false);
  for (const line of [long(4200000), `: ${"k".repeat(4200000)}\n`, "z".repeat(4200000)]) {
    const error = await failure(P.complete(config(), "", user("a"), { fetchImpl: server(finish(delta("a"), line, delta("b"))).fetchImpl }));
    assert.deepEqual([error.status, error.code, error.message], [502, "too_long", "Réponse du modèle trop longue."]);
  }
});

test("a long line costs its size, however small the pieces it comes in", async () => {
  reset();
  const bytes = encoder.encode(delta("ok", { note: "x".repeat(1000000) }) + "data: [DONE]\n\n");
  const pieces = [];
  for (let at = 0; at < bytes.length; at += 1000) pieces.push(bytes.slice(at, at + 1000));
  // The bytes searched and copied are counted, not timed: a busy computer must not fail this test.
  const { indexOf, set } = Uint8Array.prototype;
  let work = 0;
  Uint8Array.prototype.indexOf = function (value, from = 0) { work += this.length - from; return indexOf.call(this, value, from); };
  Uint8Array.prototype.set = function (source, offset) { work += source.length; return set.call(this, source, offset); };
  try {
    assert.equal((await P.complete(config(), "", user("a"), { fetchImpl: server(finish(...pieces)).fetchImpl }))[0], "ok");
  } finally {
    delete Uint8Array.prototype.indexOf;  // both are inherited: the copies above hid them
    delete Uint8Array.prototype.set;
  }
  assert.ok(work < 4 * bytes.length, `${work} bytes for a line of ${bytes.length}`);
});

test("trimming is linear: a long run of spaces does not freeze the page", async () => {
  const started = Date.now();
  const run = " ".repeat(400000);
  assert.equal(P._py.strip(`a${run}b`).length, 400002);
  assert.equal(P._py.strip(`${run}a${run}`), "a");
  assert.equal(P._py.lstrip(`${run}a${run}`).length, 400001);
  assert.equal(P._errorDetail(JSON.stringify({ error: { message: `a${run}b` } })), "a b");
  // A line of carriage returns, too, before its newline.
  const { fetchImpl } = server(finish(`data: {"choices":[{"delta":{"content":"ok"}}]}${"\r".repeat(400000)}\n\n`));
  assert.equal((await P.complete(config(), "", user("a"), { fetchImpl }))[0], "ok");
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});
