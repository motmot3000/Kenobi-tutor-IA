# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

HTML, CSS and JavaScript without framework or build step. Two backends with the same API: in the page
(`browser/`, for the web version on static hosting) or a small Python server (standard library only, `server.py`).
Only the local voice adds packages, in a separate Python environment.

## Users

People learning computer science or programming with an AI tutor, on their own computer, in short work sessions.
They may start from zero. They bring their own AI (an API key, or a local model).

## Product purpose

Kenobi is an AI tutor specialised in computer science and code. It brings together a course, its plan, its sessions,
the conversation with the tutor, a terminal and a voice call. It works with the AI model the learner plugs in. Coming
back to a course shows the progress and lets the tutor pick up what was done, understood or left fragile.

## Positioning

The conversation belongs to a lasting course, not to an isolated chat. The tutor is not a code generator: it makes
the learner practise, answers each submission and gives the solution only when asked. The progress and memory of each
course stay readable between sessions and exportable as Markdown.

## Operating context

- Online site (https://kenobi.lecagibi.ch): the self-hosted server with accounts on top, a layer that is not in this
  repository. Progress follows the learner from one computer to another; keys are encrypted on the server. A server cannot
  reach the learner's computer, so neither local models nor the local voice.
- Web version: a public static site without an account; data in the browser (IndexedDB), keys encrypted in the browser,
  AI and voice providers called directly from the page. Local helpers (terminal bridge, voice bridge) run on the
  learner's computer on request.
- Self-hosted version: `server.py` on the learner's computer or home server; keys in a private file; usable from the
  local network.

## Capabilities and constraints

- The app opens on a home page: a greeting, where the learning stands, the lesson to take up in one click, every
  course with its progress drawn module by module, and the way to the reviews. At the opening of a course, the plan and
  the way back in are shown before the conversation.
- Several courses, each with its plan, sessions and memory. A course is added from a Markdown document: the plugged
  model extracts modules, lessons, goals and tools; without a model, the headings are enough.
- The domain is computer science and code: Python, JavaScript, command line, other languages, or theory without
  terminal. Full Python, Linux, Git, JavaScript and C++ courses ship with the application.
- Model plugged with an API key (Mistral, OpenAI, Anthropic, Google, OpenRouter, DeepSeek, Groq, Ollama, any
  OpenAI-compatible service). Only the online site has accounts. Keys are never shown back.
- The plugged model stays visible in the top bar; without a model, the interface says so and leads to the settings,
  without simulating answers.
- One active conversation at a time, organised in sessions within the course.
- Kenobi is direct: the answer first, few words, the important information and the instruction in bold.
- Each submitted attempt gets feedback, with a sound: « Bravo, c'est réussi ! » (green), « La sortie
  est juste, mais ce n'est pas encore la consigne » (orange: the output is right, the instruction is not quite
  followed; the right sound), or « Pas encore réussi » (red: what is wrong and a lead to fix it). A QCM answer sounds
  right or wrong too. No corrected line, no solution or big hint without an explicit request.
- An instruction the learner does not understand is replaced by a clearer one, never defended. A learner who asks to skip
  a lesson may: the bilan « À consolider » lets them validate it, and what was not practised is noted as fragile.
- One-click answers (multiple-choice questions, buttons) whenever possible.
- « Théorie » reopens the lesson's opening course in a sheet over the interface: read it, close it, answer from memory.
- Real voice call, apart from the conversation: it opens wherever the learner is, Kenobi greets according to the
  place (main menu, a course, a lesson), answers questions and explains, knows the course memory, and never runs the
  lesson (no instruction, no correction). Animated head of Kenobi, listening, thinking, speaking, interruption by
  voice, a filler when the answer takes time. Local voice (Whisper + Piper) or Voxtral (Mistral) or ElevenLabs by API
  key.
- Memory of each course in Markdown: the learner's profile (where it costs them, what helps, how they react when it
  is hard), every notion with its level (solid, acquired, fragile, in difficulty) and what showed it, the lessons done,
  facts kept by the tutor, thread of sessions. When a lesson is validated, Kenobi reads it again with what the
  interface counted (attempts, verdicts, QCM answers, help asked) and updates the memory; a difficulty seen during an
  exercise is noted at once.
- A recap (« Récapitulatif ») at the end of each module, just before its project: a condensed sheet of the module, then quick
  questions on every lesson (QCM, short questions, small programs), starting with what the memory notes as fragile.
  An imported module of fewer than three lessons has none. No review ever interrupts a lesson.
- On-demand reviews (« Révisions »), never compulsory: once three notions of a course are fragile or in difficulty,
  they make a review of 5 to 10 minutes, listed with its modules and notions. Quick questions only (QCM, short
  questions, tiny programs); about 80 % right closes it and the notions come back as acquired, otherwise it stays as it
  is for another day.
- Integrated terminal: local trials in an editor with output, or a full-width shell for command-line courses.
  Only « Montrer à Kenobi » sends terminal work. Kenobi reads, it never types.
- Guided tour on the first visit: courses, conversation, call, terminal, connecting an AI.
- Clear, calm interface, usable on desktop and mobile (no terminal on phones).
- Mascot: a small, kind robot tutor, good at programming, in the logo, the chat and the call.

## Brand commitments

Displayed name: Kenobi. Palette: midnight blue `#171c2e`, cream `#fff7f0`, orange `#ffa959`, blue `#376ab7`;
typefaces Sora and Inter, JetBrains Mono for code.

## Product principles

- Progress stays visible without leaving the conversation.
- Coming back starts with the useful context, not with a history to read again.
- Code is first-class learning content: readable, copyable and tied to the lesson.
- The learner does, the tutor guides: feedback on submitted attempts, help only on request.
- The interface always says what is really plugged: model, voice, terminal.
- Keys and data stay with the learner; what goes to a provider is said before it is sent.
- The memory stays portable and readable outside the application.

## Accessibility and inclusion

Keyboard navigation, readable contrasts, explicit labels, comfortable touch targets (44 px under a finger), no text
under 12 px, and reduced motion respected.
