# Architecture

Kenobi is one interface with two interchangeable backends. This page explains how a message travels, where the
pedagogy lives, and how the two versions stay identical.

## One interface, two backends

The interface (`index.html`, `styles.css`, `app.js`, `core.js`, `settings.js`, `call.js`, `terminal.js`,
`editor.js`, `tour.js`) only talks to an HTTP API under `api/…` (relative paths, so Kenobi can live in a sub-folder).
`config.js` decides who answers:

| | Web version | Self-hosted version |
|---|---|---|
| Served by | any static hosting (GitHub Pages, `python3 -m http.server`…) | `python3 server.py` |
| `config.js` | the file itself: `window.KENOBI_BACKEND = "browser"` | answered by the server: `"server"` |
| API answered by | `browser/backend.js`, inside the page (it wraps `fetch`) | `server.py` |
| Progress | IndexedDB (`browser/store.js`) | `data/runtime/state.json`, one `MEMORY.md` per course |
| Keys | encrypted in the browser (`browser/vault.js`) | `~/.config/kenobi/settings.json` (0600) |
| AI and voice calls | from the browser to the provider (CORS) | from the server to the provider |
| Local voice | `kenobi-voice.py` bridge (Whisper + Piper) | `voice_worker.py`, installed by `scripts/installer_voix.py` |
| Terminal | `kenobi-terminal.py` bridge, paired by code | same bridge, as a service on the server's computer |

The online site, <https://kenobi.lecagibi.ch>, runs the self-hosted backend with accounts on top. That layer is not in this
repository; the « Mon compte » panel is, in `account/`, and only wakes up when `config.js` answers `"cloud"`.

Every route exists on both sides with the same contract: `api/state` (with a version tag, `ETag` / `If-Match`),
`api/chat/stream` (server-sent events), `api/settings…`, `api/courses/import`, `api/voice/…`, `api/call/turn`,
`api/terminal…`, `api/memory`. The web version adds `api/backup` (export and import of everything it keeps) and
`api/settings/vault` (how keys are kept). The full list: [server-api.md](server-api.md).

## The trip of a message

1. The learner writes, clicks an answer or shares work. `app.js` adds the message to the session and **saves the
   whole state** (`POST api/state`).
2. `app.js` calls `POST api/chat/stream` with the session id, the message and the terminal state.
3. The backend rebuilds the context from the **saved state** (`tutor.py` / `browser/tutor.js`):
   - a **system prompt**, stable during a session (good for prompt caching): Kenobi's persona and method
     (`PERSONA`), the session context (date, learner, course, module, lesson and its goals, lesson contract, terminal,
     memory of the course — profile, notions by level, lessons done —, last sessions, the module's section of the
     course document), and the protocol of the interface blocks (`PROTOCOL_*`). A module's recap (`"kind": "recap"`,
     « Récapitulatif » on screen) adds its rules (`RECAP_RULES`) and the lessons of the module to take up. The section
     goes whole up to `PLAN_EXCERPT_LIMIT` characters, as every built-in module does; a longer one loses its middle and
     says so. Texts that are only data (the section, the lesson read, the statement of the open instruction) sit between
     two lines of quotes longer than any run of quotes they hold, so they cannot close their frame; the other texts of
     the course and the memory (titles, goals, notes) each hold on one line. A list cut at its limit shows the notions
     of the lesson, then of its module, first, and says how many entries are left. The date is the learner's (`today`,
     sent by the page), not the server's;
   - while an instruction is open, its statement, file and expected result are in this context too, outside the history
     window like the contract (the reminder forbids repeating its block);
   - the **history** of the session, bounded (60 messages, 90 000 characters; the new message counts for at most half
     of the budget, so a very big attached file never empties the history);
   - the **message**, followed by a reminder for this turn only (`turn_note`): open the lesson with a course (a short
     one when the lesson is already validated, or when the learner says they know it: the first exercise then checks
     it; a condensed sheet of the module for a recap, then one quick question at a time), judge an attempt without
     correcting it — with or without a lesson contract —, ask a multiple-choice question after two replies without
     one, etc.
4. The provider client (`providers.py` / `browser/providers.js`) streams the answer (OpenAI-compatible
   `/chat/completions` or Anthropic `/messages`), and learns which optional parameters a model refuses
   (`reasoning_effort`, `temperature`, `max_tokens`) to stop sending them, and which `max_tokens` ceiling it announces
   to stay under it.
5. `app.js` shows the answer as it arrives, then reads the **blocks** at its end.
6. When the learner validates a lesson, `app.js` sends one more turn, `purpose: "memory"`, whose message is what the
   interface counted during the session (`lessonDigest`: instructions and attempts, verdicts, QCM answers, help asked).
   The backend answers it with its own prompt (`MEMORY_UPDATE`, `build_memory_system`: the memory, the lesson and the
   session history); the reply is never written into the session. The page files its `kenobi-memoire` block
   (`applyMemoryUpdate`). Without a model, or if it fails, the memory keeps what the bilan gave.

## The blocks

Kenobi ends some answers with fenced blocks that the interface turns into cards and buttons (`core.js`):

| Block | Becomes |
|---|---|
| `kenobi-lecon` | the lesson contract: goal and success criteria |
| `kenobi-pret` | « C'est parti ! » / « J'ai une question » after the opening course |
| `kenobi-qcm` | a three-choice question, judged on click, with the explanation. One per reply, with two different choices at least: the question and the lines of any other stay in the text, to be answered in words |
| `kenobi-boutons` | one-click answers |
| `kenobi-exercice` | an open instruction: file and expected result |
| `kenobi-verdict` | `reussi`, `sortie-juste` (right output, instruction not quite followed) or `pas-encore`, written first in the answer to an attempt: a card « Bravo, c'est réussi ! », « La sortie est juste, mais… » or « Pas encore réussi », and a sound |
| `kenobi-bilan` | the recap: proof, skills acquired (`acquis`), fragile ones (`a_revoir`), next step; its status is `a-consolider` when the learner asked to skip the lesson |
| `kenobi-memoire` | a fact to remember (`retenir`, `oublier`) and what gave trouble during an exercise (`difficulte: notion \| what happened`); after a validated lesson, Kenobi's reading of it: notions with their level (`competence: notion \| level \| what showed it`), the profile (`profil`, the whole list again), a line for the journal (`journal`), the next step |
| `kenobi-revision` | spaced reviews of the sessions from before the module recaps: still read and hidden, filed nowhere |
| `kenobi-rappel` | the end of an on-demand review (see below): `resultat` (`reussie` or `a-refaire`), one `revu: notion \| ok` or `\| a-revoir` line per notion, `resume` |

An instruction stays open until a « réussi » verdict given in answer to an attempt. `tutor.has_open_task` and
`core.js` (`sessionTasks`) read a session the same way: the same block names and fields (`BLOCK_KINDS`,
`FIELD_ALIASES`: `kenobi-exercise`, `file:`, `result:`…), the same words for a success (« réussi », « juste »,
« correct », « valide »…), and **only closed blocks** (a block never closed is « pending »: it hides what follows it and
counts for nothing; a closed block of an unknown name hides nothing). The tables are written once in `tutor.py`, copied
to `browser/shared.js`, and kept in `core.js`; `tests/test_parity_tutor.py` compares what the interface and the tutor
read. A reply cut before its end (`truncated`) is flagged under the message.

## The voice call

The call is apart from the conversation: it opens wherever the learner is and writes nothing into a session. On
pickup, `api/call/greeting` gives a sentence for the place (main menu, a course screen, a lesson) already spoken in
the chosen voice. `call.js` reads the microphone with an AudioWorklet (`vad-worklet.js`), detects speech on the sound
level (`vad.js`), and sends each sentence as a 16 kHz WAV (base64, in JSON) to `api/call/turn`, with where the learner
is (`place`: view, course, lesson) and the exchanges of the call so far (`history`, kept by the page for the call). The
backend checks the place against the saved state (`tutor.call_place`), transcribes the sentence, and streams the answer
of the tutor on the phone (`tutor.stream_call_reply`: `CALL_PERSONA` and a context made of the place, the courses, the
lesson on screen with its goals, contract and opening course (those of the session open on screen), and the course
memory — never the written conversation;
no blocks, no instruction, no correction). It cuts the answer into sentences
(`speech_text.py` / `browser/speech.js`) and synthesizes them in order while the answer is still being written.
Speaking over Kenobi lowers then cuts its voice; a short filler (« Voyons voir. ») is played when the answer takes
more than 1.1 s. A reply cut that way is remembered only as far as it was said, so the next turn does not rely on
sentences the learner never heard. A turn that sends nothing for a minute is given up with a notice, and its request
is cancelled; the wait for the pending save before a turn is capped at 8 s. The page creates its audio context in the
click that starts the call, before any request, because some browsers only allow audio during that gesture. Engines:
local (Piper + Whisper), Mistral Voxtral, ElevenLabs. See [voice.md](voice.md).

A sentence longer than 35 s is cut at the first short pause (43 s at most) and goes on as a new one. A sentence said while
the one before is still being transcribed waits for its words, and opens with them. A noise that cuts a question off has
it asked again, as text. The filler comes back every eight seconds until the reply. A screen reader is told only what had
no sound, once nobody speaks (`#call-unsaid`); the thread is a silent log to read back. One call at a time per browser
(Web Locks, `kenobi.call`).

## The terminal

`terminal_bridge.py` starts the computer's default shell in a pseudo-terminal and serves it over a WebSocket on
`127.0.0.1`. Its shell integration marks each command (OSC 633), so the bridge knows the command, its output and its
exit code. Run saves the editor's file and types the real command locally. Only « Montrer à Kenobi » submits
terminal work to the conversation. See [terminal.md](terminal.md).

## Memory and progress

The state holds the courses, their modules and lessons (with status), the sessions (messages, contract, summary) and
each course's memory: the learner's profile (`profile`, eight lines at most), the notions (`skills`: name, level —
`difficulte` < `fragile` < `acquis` < `solide` —, what showed it, the day and the lesson), the journal of validated
lessons (`journal`), facts, next focus. A bilan moves a notion one way only (« acquis » never lowers it, « à revoir »
never raises it); Kenobi's reading of a validated lesson sets the level it sees. Memories saved before the profile (lists of acquired skills and
points to review, spaced reviews J+N) are filed into notions when the state is read (`migrate_memory`).
`memory.py` / `browser/memory.js` validate it, align the built-in courses (Python, Linux, Git, JavaScript, C++) with
`data/default-state.json` (titles, durations, goals; renamed lessons keep their progress) and render the course memory
as Markdown (the session times are written in UTC, « 2026-12-04 18:42 UTC »: the server does not know the learner's time
zone; the percentage rounds halves up like the course list). A refused state is told in a sentence without field names
(`StateValidationError`, whose `detail` keeps the technical path).

Several pages can share a state (two tabs, or a call through the voice gateway): each save carries the version it
started from. A page that saves on an old version gets a conflict: it reads the saved state, merges both sides' changes
against the version they share (`mergeStates` in `core.js`: what only one side changed is kept, a lesson keeps its
furthest status, a notion the level seen last), and saves again. A page left open looks for a newer state every five
seconds and when it comes back to the front, and takes it in the same way.

A save that fails is tried again after 5, 10, 20, then every 30 seconds, and at once when the page comes back online or
to the front; until it goes through, the browser asks before closing the page. The turn that updates the memory after a
validated lesson gives way to a message sent meanwhile, then starts again.

## The home page and the on-demand reviews

The page opens on the home page (`home` view, also behind the brand and the rail's « Accueil »): a greeting, where the
learning stands, the lesson to take up (`resumePoint`: the session in progress touched last, whatever its course,
otherwise the next lesson of the course on screen) and every course with its progress drawn module by module
(`courseOutline`). « Reprendre » opens that course and its session or next lesson.

The on-demand reviews (« Révisions », `recalls` view) are short optional sessions on what the memory marks as weak
(`skills` of level `difficulte` or `fragile`). In each course's memory, `recalls` keeps packs
`{id, number, items, attempts, status: todo | done, madeAt, triedAt, doneAt}`: `syncRecalls` (`core.js`) packs the weak
notions in no pack yet once three of them wait (four at most, the ones in difficulty first, three packs waiting at
most), takes a notion that got better off its pack, drops a pack left empty, and runs when the page opens, after each
reply and after the memory update of a validated lesson. A review is a session with `recallId` and no lesson
(`lessonId: ""`); it never becomes the course to resume, and the voice gateway answers in lesson sessions only. The tutor
gets `RECALL_RULES` and `RECALL_PROTOCOL` instead of the lesson's course and contract, the notions of the pack with what
the memory says of them (`session_recall`, `_recall_lines`), and `recall_note` instead of `turn_note`: one quick question
at a time, then the `kenobi-rappel` block, asked for after `min(8, 2 × notions + 1)` replies. `applyRecall` closes the
session once. Kenobi's `resultat` decides; when it cannot be read, about 80 % of the whole pack back does (three notions
out of four, a notion without a `revu` line not being back). A review passed marks the pack done and raises the notions
that came back to `acquis` (`upsertSkill`, never lowering one); otherwise the pack stays as it is, to be tried again
another day.

## Keeping the two versions identical

- Texts and constants come from Python: `python3 scripts/build_browser.py` writes `browser/shared.js`.
- Logic is ported by hand, module by module, and **parity tests** (`tests/test_parity_*.py`) run the same inputs
  through both: same system prompt, same history, same blocks reading, same memory Markdown, same course import,
  same spoken segments.

## The voice gateway (self-hosted, optional)

`gateway.py` lets an outside voice-call application on the same computer (a phone line, for example) talk to Kenobi
through an OpenAI-compatible endpoint, `POST /v1/chat/completions` (model `kenobi`, streaming, bearer token from a
0600 file). Kenobi answers in the latest session of the active course, with phone rules (no screen: no blocks, no
code read aloud), and the turns join the session's discussion, one at a time and in order. A session full of calls goes
on in a new one of the same lesson (`continues` names the full one). See [self-hosting.md](self-hosting.md#voice-gateway).
