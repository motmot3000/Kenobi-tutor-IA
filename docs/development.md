# Development notes

Kenobi has no build step and nothing to install with pip or npm. Python 3.8 or later runs it; Node.js 20 or later is
only needed for the tests.

To try it without spending anything, plug in a local model (Ollama, LM Studio…) in Réglages › Modèle d’IA, provider
« Autre service compatible OpenAI ».

## Two versions, one behaviour

The interface talks to an API (`api/…`) with two implementations: `server.py` and its Python modules for the self-hosted
version, `browser/*.js` for the one that lives inside the page. They must behave the same.

1. **Texts and constants have one source**, the Python modules. After changing a prompt in `tutor.py`, a provider in
   `settings.py`, a voice in `voice.py` or a limit in `courses.py`, run `python3 scripts/build_browser.py`: it writes
   `browser/shared.js`, which is never edited by hand.
2. **Logic changes on both sides**: `tutor.py` and `browser/tutor.js`, `memory.py` and `browser/memory.js`, `courses.py`
   and `browser/courses.js`, `providers.py` and `browser/providers.js`, `speech_text.py` and `browser/speech.js`,
   `voice.py` and `browser/voice.js`, the routes of `server.py` and `browser/backend.js`.
3. **Parity tests check it**: `tests/test_parity_*.py` give both versions the same inputs (Node runs the JavaScript
   through `tests/parity/run.js`) and compare what comes out.

## Run the tests

```bash
python3 scripts/build_browser.py --check      # browser/shared.js is up to date
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
node --test tests/*.test.js
for f in *.js browser/*.js account/*.js; do node --check "$f"; done
python3 scripts/build_site.py --out /tmp/site # the static site builds
```

No test calls a real service. `tests/stub_llm.py` is a fake AI provider (OpenAI and Anthropic protocols) and the voice is
faked too. `tests/hermetic.py` enforces it: it forgets the provider keys and the `KENOBI_*` settings of your environment,
and refuses any connection that would leave the computer. Every `test_*.py` imports it before Kenobi's own modules.

The terminal bridge tests start a real zsh and bash, and PowerShell 7 if it is in your `PATH`. `tests/app.test.js` runs
the real `app.js` under Node against a fake server and a minimal fake DOM (`tests/support/`). Without Node.js, zsh,
PowerShell or numpy, the tests that need them are skipped; the continuous integration has them all and runs the whole
Python suite on Python 3.8, 3.9 and 3.12.

The wording of CPython's own error messages changes with the version. The parity tests bring them to one text
(`cpython_message` in `tests/parity_helper.py`), so such a message is never compared exactly.

## Conventions

- Vanilla HTML, CSS and JavaScript (ES2020, classic scripts with the module pattern of `core.js`). The server and the
  bridges use the Python standard library only; the local voice installs its packages in a separate environment.
- `terminal_bridge.py` and `voice_bridge.py` are single files that must run on Python 3.8, on Linux, macOS and Windows.
- What the learner reads is in French. Code, recent comments and commit messages are in English.
- Keyboard navigation, visible focus, labels, contrast and `prefers-reduced-motion` are part of every screen.
- Message contents and keys are never logged, and a key goes nowhere but to its provider. See
  [SECURITY.md](../SECURITY.md).
