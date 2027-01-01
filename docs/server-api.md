# The API

The interface talks to this API with relative paths (`api/…`). `server.py` answers it in the self-hosted version;
`browser/backend.js` answers it inside the page in the web version. Both follow this contract; differences are
marked **server** or **web**.

Errors are JSON `{"error": "message in French"}` with the HTTP status; streamed routes send an `error` event
`{message, status}` instead once the stream has started. Both versions answer the same way to a request they cannot
serve:

- a body that is not a JSON object: **400** `Un objet JSON est attendu.` (invalid JSON or UTF-8: **400**
  `Corps JSON invalide.`); a body past 16 MiB (64 MiB for `POST api/state`), counted in bytes: **413**;
- a known path asked with another method: **405** with an `Allow` header; an unknown path: **404**. `HEAD` answers like
  `GET`, without the body;
- an unexpected failure: **500** `Erreur interne de Kenobi.` (also the `message` of a stream's `error` event);
- **server** only: a `Host` that does not name the server's computer: **403** (see
  [self-hosting.md](self-hosting.md#use-it-from-other-devices)); a request body that stops coming for 30 s: **408**; a
  write that finds the disk full: **507**.

`tests/test_parity_routes.py` compares the routes of the two versions and these refusals.

## Health and state

- `GET api/health` → `{status, version, mode: "server"|"browser", agent}`. `agent`: `{connected, configured, name,
  model, provider, providerId, problem, detail}` — is a model plugged (`connected` and `configured` say the same), and
  the last error of that model: a limit or an outage for 10 minutes, a refused key or an unknown model until a reply
  works. `name` is the tutor's. No network call.
- `GET api/state` → the whole state (courses, modules, lessons, sessions, messages, memories), header `ETag` with the
  version tag. On first read the built-in course (`data/default-state.json`) is copied.
- `GET api/state/tag` → `{tag}`: cheap check used by open pages every few seconds.
- `POST api/state` (JSON, ≤ 64 MiB): saves the whole state. With `If-Match: "<tag>"`, refused with **409**
  `{error, conflict: true, tag}` if the state changed since that version; the page then reads the saved state, merges
  both sides' changes against the version they share, and saves again. The page always sends the header; without it the
  state is replaced as it is, whatever was saved meanwhile. Answer: `{ok: true, tag}`; the tag depends on the saved
  content only. Validation errors: 400, with a sentence for the learner (« Cette sauvegarde est incomplète : la liste
  des cours est illisible. »), never a field name. A secondary field of the wrong type is repaired or left out, and a
  field the server does not know is kept as it is. Past 64 MiB: 413, and the message tells the learner how to make
  room. A course removed from the state goes to the trash with its sessions, memory and document. The page gives up a
  request that gets no answer after 20 seconds, plus one second for every 32 KiB that it sends or that the answer
  announces, shows the save as failed and tries again; a refused save (400, 413) waits for a change, or for the learner
  to come back to the page.
- `GET api/memory?courseId=<id>[&download=1]` → the course memory, Markdown.

## Conversation

- `POST api/chat/stream` `{sessionId, message, terminal, today?, purpose?}` → server-sent events: `delta {text}`…
  then `done {mode, elapsed, firstToken, truncated, model}` or `error`. The backend reads the **saved** state to build
  the context: the page saves before calling. `terminal` is `open` or `closed`. `today` is the
  learner's local date (`YYYY-MM-DD`): the context uses it, and the clock of the server only when it is missing or
  unreadable. `purpose: "memory"` is the turn sent after a validated lesson: its message is what the page counted
  during the session, the tutor answers with one `kenobi-memoire` block, and nothing is written into the session. `truncated` is always present: `true` when the reply stops before its end, either because the
  model reached its length limit or because the stream ended without a mark of its own end (`[DONE]`, a
  `finish_reason`, `message_stop`); the page then says so under the reply. Message ≤ 128 000 characters (attached
  files included). No model: `error` with status 409.
- `POST api/chat` → the same without streaming: `{reply, …}`.

## Settings

- `GET api/settings` → public settings: `learner`, `ai` (`provider, label, baseUrl, model, reasoning, hasKey,
  keySource, configured`), `voice`, `providers` (`id, label, baseUrl, keyUrl, keyless, keyOptional, editableUrl,
  envKey`), `mistralVoices`, `localVoices`, `editable`, `mode`. **Never a key.** `envKey` says that the server's
  environment holds a key for that provider (always false in the web version).
  **web**: also `vault {mode, locked, available, persistent}`, `voice.locked` and `voice.local {url, paired}`
  (`paired` only for a bridge paired by code, not for a speech server typed by hand), and `ai.unconfirmed` and
  `voice.local.unconfirmed` (an address that waits for the learner, see [Backup](#backup-web)). A key that is saved but
  locked by the passphrase counts as saved (`hasKey: true`), never as missing. `keyLost`: a sorted list of the saved
  keys that can no longer be read, as dotted paths among `"ai.apiKey"`, `"voice.mistral.apiKey"` and
  `"voice.elevenlabs.apiKey"`; always present, `[]` when all is well. **server**: all three when `settings.json`
  exists but is ignored (open permissions, link, broken JSON, later version), even if it holds none: it is the sign
  that the settings are ignored. **web**: the browser lost its device key. A vault that is only locked is not a lost
  key: it says so in `vault.locked`.
- `POST api/settings` `{ai?, voice?, learner?}` (partial). `ai.apiKey` sets the key, `ai.clearKey` forgets it; a key
  is forgotten when the provider or the address changes, and a provider changed without `baseUrl` takes its own
  address. An address is `http(s)://host[:port]/path`; plain `http` only for `localhost` and `127.0.0.1` (**server**:
  also the owner's network, that is private and tailnet addresses and local names, never the Internet); a key is
  visible ASCII, 512 characters at most; anything else is a 400 with a message. **server**: only from the server's
  computer (loopback client and `Host`, `Sec-Fetch-Site` same-origin or none), else 403; a `settings.json` that
  exists but is ignored is never overwritten (400, the message tells how to fix it). **web**: `voice.local.code` pairs the voice bridge
  (`<port>-<token>`), `voice.local.url` (+ `token`) sets any OpenAI-compatible speech server, `voice.local.clear`
  unpairs. A key is saved with the address it opens and serves nowhere else: the tabs share the settings, but in the
  `session` mode each has its own keys, and a provider chosen in one never receives the key typed in another.
- `POST api/settings/models` `{ai: {provider, baseUrl?, apiKey?}}` → `{models: [{id, label}]}` from the provider
  (non-chat models filtered out). **server**: like every route of the settings page (`api/settings/test`,
  `api/voice/test`, `api/voice/voices` and `api/voice/install` too), only from the server's computer.
- `POST api/settings/test` → a tiny question to the saved model: `{ok, model, provider, sample, firstToken, elapsed}`.
- **web** `POST api/settings/vault` `{action}`: `unlock {passphrase}`, `lock`, `mode {mode: device|passphrase|session,
  passphrase?}`, `forget` → public settings.
  A refused change (passphrase under 8 characters, storage failure) changes nothing. `forget` empties every open tab and
  keeps the chosen mode (a locked passphrase vault goes back to `device`). Keys that other tabs keep changing at the same
  moment: **409**, to try again. A route that needs a saved key while the vault is locked
  (`api/settings/models`, `api/settings/test`, `api/chat…`, `api/courses/import` and `write`, `api/voice/test` and
  `voices`, `api/call/turn`) answers **423** `{error: "Clés verrouillées…"}` and sends nothing to the provider;
  `api/voice/status` and `api/call/phrases` answer `ready: false` with that problem.

## Courses

- `POST api/courses/import` `{filename, markdown, useAi?}` (≤ 300 000 characters) → events `progress {stage,
  received?}`, then `done {course, notice}` or `error`. The document is kept at once, under an id that no course of
  the state or of the trash has, nor another document kept this way; the course enters the state when the page saves
  it.
- `POST api/courses/write` `{wish}` (10 to 4 000 characters: what the learner wants to learn) → events `delta {text}`
  (the course document as the plugged model writes it), then `done {markdown, model, elapsed, truncated}` or `error`.
  `truncated` is true when the model was cut before the end of the document; a stream that ends with neither `done`
  nor `error` is a cut connection. In both cases the page keeps the text and marks it as incomplete. No model plugged: 409. The prompt is `courses.AUTHOR_SYSTEM`, also offered in the interface to copy into any AI.
- `GET api/courses/source?courseId=<id>[&download=1]` → the course document (Markdown). Without `download`, it is
  sent as `text/plain` so that a new tab shows it (a Markdown type is saved by some browsers); with `download=1`,
  as `text/markdown` with a `Content-Disposition`.
- `GET api/courses/template` → the template document.

## Voice and call

- `GET api/voice/status` → `{engine, label, ready, problem, local, fillers, fillerDelayMs}`.
- `POST api/voice/test` → `{audio (base64), mime, text}`: a test sentence in the chosen voice.
- `POST api/voice/voices` `{apiKey?}` → `{voices}` of the ElevenLabs account, French first.
- **server** `POST api/voice/install` → starts `scripts/installer_voix.py` in the background (202); follow it with
  `api/voice/status`. **web**: 501, the local voice is the voice bridge.
- **web** `GET api/voice/pont` → `kenobi-voice.py`, with this page's address written in it.
- `POST api/call/phrases` → greetings and fillers already spoken in the chosen voice, `{greetings, fillers, delayMs,
  ready, problem, engine}`.
- `POST api/call/greeting` `{place}` → `{text, audio?, mime?, problem?}`: what Kenobi says when he picks up, for
  the place the learner is at (`place`: `{view: home | course | sessions | memory | lesson, courseId, lessonId,
  sessionId}`, checked against the state; unknown course → main menu, unknown lesson → course plan; `sessionId` is the
  session open on screen, kept only if it belongs to that lesson: the course the call knows is the one of that session).
- `POST api/call/turn`: one turn of the call, apart from the conversation (nothing is written in a session). JSON
  `{audio (WAV in base64, ≤ 60 s), carry?, place, history, today?}` or `{text, place, history, today?}`; `history` is the
  exchanges of the call so far (`[{role: user | assistant, content}]`, the last 12 kept, 1 500 characters each);
  `today` is the learner's local date, as for the conversation.
  A recording that cannot be read (400) or is too long (413) is refused before the stream opens.
  Events: `stage`, `transcript {text, heard, sttMs}`, `delta {text}`, `segment {index, text, audio, mime}` (one
  sentence, in order), then `done`, `empty` (nothing intelligible) or `error`. Closing the request stops the model and
  the voice.

## Terminal

- `GET api/terminal` → how this page plugs its terminal. **server**, page opened on the server's computer:
  `{available, url, token}` of the bridge service. Elsewhere (and **web**): `{available: false, reason: "remote",
  pairing: true, download}`, never a token.
- `GET api/terminal/pont` → `kenobi-terminal.py`, with this page's address written in it.

## Backup (web)

- `GET api/backup` → a JSON file with the state, the documents of its courses, the trash (`trash`: the removed courses,
  each `{removedAt, course, document}`) and the settings (never the keys), read in one go. Named with the local date. The
  trash is left out of a file that `POST api/backup` would refuse for its size.
- `POST api/backup` (that file, ≤ 128 MiB) → replaces what this browser keeps, in one step: `{ok, tag, courses}`. A file
  that is refused changes nothing. Its state passes the checks and the repairs of `POST api/state`. The courses it
  replaces go to the trash with their document, and the trash of the file comes after the one of this browser. The
  settings follow the rules of `POST api/settings`: a saved key or token is forgotten when the provider or the address
  of the file differs from the saved one, a part that does not pass is left out, and a vault that is locked when a key
  has to be forgotten answers **423** before anything is written. Documents longer than 300 000 characters, or of no
  course, are left out.
- A backup may come from someone else: the address it brings for the model or the speech server receives nothing until
  the learner saves it (`ai.baseUrl` or `voice.local.url` in `POST api/settings`), unless it was already in use or is on
  this computer. Until then the routes that would use it answer **409**, `api/health` says so in `agent.problem`, and
  `api/voice/status` and `api/call/phrases` answer `ready: false` with the reason.

Storage failures of the browser (web), with the reason in French: **507** when the browser has no room left or refuses
to store anything (private browsing), a page that cannot store anything still reads, and every write fails; **503** when
the browser has not opened the data after 10 seconds, because another tab holds them.

## Voice gateway (server, optional)

- `GET /health` → `{status, app: "kenobi", version, gateway}`.
- `POST /v1/chat/completions` — OpenAI-compatible, for an outside voice-call application on the same computer. See
  [self-hosting.md](self-hosting.md#voice-gateway).

## Static files (server)

`server.py` serves only `index.html`, `config.js` (answered with `server`), `styles.css`, the interface scripts,
`browser/*.js` and `assets/`. Everything is sent with `Cache-Control: no-cache`.
