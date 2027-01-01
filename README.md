<p align="center">
  <img src="assets/kenobi-mascotte.svg" alt="Kenobi, a small robot with a cape and a laptop" width="120">
</p>

<h1 align="center">Kenobi</h1>

<p align="center">
  An AI tutor that teaches you to code, in your browser, with the model you choose.<br>
  <strong><a href="https://lecagibi.ch/Kenobi-tutor-IA/">Try it</a></strong> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="LICENSE">MIT license</a>
</p>

<p align="center">
  <img src="docs/images/lesson.webp" alt="A Python lesson: the learner's function has run in the terminal, Kenobi confirms that it works and asks what happens with an empty list">
</p>

Ask a chatbot for help with an exercise and it usually writes the answer for you. Kenobi works more like a private
tutor. It explains one idea, gives you something small to write, then reads your code and its output and tells you what
works and what to look at again. The solution comes only when you ask for it.

Five courses are included: Python, Linux, Git, JavaScript and C++, 441 lessons in all. You can import your own from a
Markdown document, or describe what you want to learn and let your model write the course.

<p align="center">
  <img src="docs/images/home.webp" width="70%" alt="The home page: the lesson to resume, a short review that is ready, and the progress of each course">
  <img src="docs/images/call.webp" width="24%" alt="A voice call: the learner asks how return differs from print, and Kenobi answers aloud">
</p>

Kenobi keeps a memory of each course: what you master, what still resists, how you like to learn. It reads it before
every reply, and offers a review of five to ten minutes when a few notions need another look. You can also call it and
ask your questions out loud.

## Try it

Open **[the online version](https://lecagibi.ch/Kenobi-tutor-IA/)** and connect a model: an API key from Mistral,
OpenAI, Anthropic, Google, OpenRouter, DeepSeek or Groq, or a model on your own computer with Ollama or LM Studio. There
is no account, and no Kenobi server: your key and your progress stay in your browser.

The interface and the courses are in French.

## How it works

Kenobi is plain HTML, CSS and JavaScript, with no framework and no build step. The same interface runs on two backends:
one lives inside the page, for the online version, and the other is a Python server for those who host it themselves.

```mermaid
flowchart LR
  ui["<b>Interface</b><br>HTML, CSS, JavaScript"]
  web["<b>browser/</b><br>the API, inside the page"]
  server["<b>server.py</b><br>the same API, self-hosted"]
  model["<b>AI model</b><br>your key, or a local one"]
  terminal["<b>terminal_bridge.py</b><br>your own shell"]
  ui --> web --> model
  ui --> server --> model
  ui <--> terminal
```

- Both backends must behave the same. The tutor's instructions are written once, in Python, and copied to the browser
  version. The rest is ported by hand, and parity tests give both versions the same inputs and compare the results.
- The tutor ends its replies with small text blocks (a goal, a quiz, an exercise, a verdict) that the interface turns
  into cards and buttons. Any model that follows instructions can do it, without function calling.
- The terminal in the page is your real shell. A small Python program opens it on your computer, and the page and the
  program prove to each other that they know the pairing code without ever sending it. Kenobi sees your work only when
  you click « Montrer à Kenobi » (show Kenobi).
- During a call, Kenobi starts speaking while the model is still writing, and stops when you talk over it. Speech
  recognition and synthesis can run on your computer with Whisper and Piper, or go through Mistral or ElevenLabs.
- API keys are encrypted in the browser with Web Crypto and go only to the provider they belong to. The page loads no
  third-party script and no analytics.

[Architecture](docs/architecture.md) and [Security](SECURITY.md) go into the details.

## Run it

```bash
git clone https://github.com/motmot3000/Kenobi-tutor-IA.git
cd Kenobi-tutor-IA

python3 -m http.server 8000   # the online version, on http://localhost:8000
python3 server.py             # or the self-hosted one, on http://127.0.0.1:8192
```

Python 3.8 is enough and there is nothing else to install. The local voice is optional and needs Python 3.10 to 3.14.
The guides cover [self-hosting](docs/self-hosting.md), [the terminal](docs/terminal.md), [the voice](docs/voice.md) and
[writing a course](docs/courses.md).

## Tests

```bash
python3 -m unittest discover -s tests -p 'test_*.py'
node --test tests/*.test.js
```

About 1,600 tests cover both versions. They run on every push, on Python 3.8, 3.9 and 3.12, with a fake provider in
place of the AI, so no test calls a real service. [Development notes](docs/development.md) explain how the two versions
are kept in step.

## Where things are

| Path | What it holds |
|---|---|
| `app.js`, `core.js`, `settings.js` | the interface: screens, logic without the page, settings |
| `call.js`, `vad.js` | the voice call and its speech detection |
| `terminal.js`, `editor.js` | the terminal and the code editor |
| `browser/` | the backend of the online version |
| `server.py`, `tutor.py`, `memory.py`, `providers.py` | the self-hosted backend: routes, teaching method, course memory, AI providers |
| `terminal_bridge.py`, `voice_bridge.py` | the two programs that run on the learner's computer |
| `data/`, `courses/` | the five courses, and one more to import |
| `tests/` | the Python and Node tests |

## License

[MIT](LICENSE): use it, change it, share it, even sell it, as long as the license notice stays with it. Kenobi bundles
[xterm.js](https://xtermjs.org) and [TourGuide JS](https://github.com/sjmc11/tourguide-js) (MIT), and the Inter, Sora and
JetBrains Mono fonts (SIL Open Font License).

Designed by [Thomas Wünsche](https://www.thomaswunsche.com), a teacher and educational technologist in Geneva, built with
the help of AI tools and hosted by [Le Cagibi](https://lecagibi.ch).
