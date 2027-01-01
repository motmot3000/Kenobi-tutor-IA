# The voice call

« Appeler le tuteur » (top right) opens a voice line wherever you are: the course plan, a lesson, or the main menu.
Kenobi picks up with a sentence about where you are (« Tu es en train de travailler « Les listes » dans Python… »),
then answers your questions and explains the notions; the lesson and its exercises stay in the conversation, which
the call does not touch. Its head listens, thinks and speaks (its mouth follows its voice). You can interrupt it by
speaking; if an answer takes time, it says so (« Voyons voir. »). What is said shows in the panel's thread, code
included: it is shown, not read aloud.

Kenobi needs **ears** (speech recognition) and **a voice** (speech synthesis). Réglages › **Voix** offers two ways.
The online site (<https://kenobi.lecagibi.ch>) only has the second: its server cannot reach your computer.

| | Whisper on your computer | A voice API key |
|---|---|---|
| Cost | free | paid by the provider (cents per call) |
| Privacy | your voice never leaves your computer | your voice is sent to the provider |
| Setup | one program to download and run, ~1.1 GB the first time | paste a key |
| Engines | Whisper (faster-whisper) to hear, Piper to speak (French voices Pierre and Jessica) | Mistral Voxtral, or ElevenLabs |

## Option 1 — Whisper on your computer (the voice bridge)

A web page cannot run Whisper by itself, so a small program does it on your computer: the **voice bridge**,
`kenobi-voice.py`. It installs Whisper and Piper once, then answers the page on `127.0.0.1` only.

**You need** Python 3.10 to 3.14 for the first installation (`python3 --version`; on Windows install it from
<https://www.python.org>, then use `py`), about 1.1 GB of disk, and a few minutes. With an older or a newer Python the
bridge says so and installs nothing: Whisper and Piper are not published for it. Several versions can live side by side:
start the right one with `python3.14`, or `py -3.14` on Windows. Once the voice is installed, any Python from 3.8 on
starts the bridge again. No graphics card needed.

1. In Kenobi: Réglages › Voix › **« Whisper sur ton ordinateur »** › download **`kenobi-voice.py`**. The file
   carries the address of your Kenobi page, so the bridge knows which page to trust.
2. Open a terminal in your downloads folder and run it:

   ```bash
   cd ~/Downloads            # or Téléchargements, the folder where the file is
   python3 kenobi-voice.py   # Windows: py kenobi-voice.py
   ```

3. **The first time**, it tells you what it will install and where, and asks for confirmation (answer `o`):
   a separate Python environment with `faster-whisper` and `piper-tts`, the French Piper voice `fr_FR-upmc-medium`
   and the Whisper model `small`. Nothing else on your computer is changed. Every file it downloads (packages, voice
   and model) is checked against a fixed fingerprint before it is used; a file that does not match is refused.

   | System | Installed in |
   |---|---|
   | Linux | `~/.local/share/kenobi/voice` |
   | macOS | `~/Library/Application Support/kenobi/voice` |
   | Windows | `%LOCALAPPDATA%\kenobi\voice` |

4. Then the bridge starts and prints, last, a **one-time code** under « Code à coller dans Kenobi »
   (`8196-K7QF-2MXD`). The first time it also **opens Kenobi already paired**. Otherwise paste the code in Réglages ›
   Voix, then « Enregistrer », with the bridge running. The code serves once: pasted in another browser, it is refused
   and the window shows the next one.
5. « Écouter la voix » to check, then « Appeler le tuteur ».

Keep the bridge's window open while you call Kenobi; close it (Ctrl+C) when you are done. Next time, just run
`python3 kenobi-voice.py` again: it starts in a few seconds (the first sentence loads the models).

### Options

```text
python3 kenobi-voice.py [--whisper base|small|medium|large-v3-turbo] [--dossier DIR] [--port N]
                        [--kenobi ADDRESS] [--installer] [--oui] [--sans-navigateur] [--brancher]
                        [--nouveau-jeton]
```

- `--whisper medium` (or `large-v3-turbo`): better transcription of code words, slower, 1 GB more; `base`: lighter.
- `--installer`: install, complete or repair the voice; `--oui`: without asking.
- `--nouveau-jeton`: unplug every browser paired so far; each one needs a new code.
- `--brancher`: open Kenobi to pair the default browser; `--sans-navigateur`: never open it.
- `--kenobi ADDRESS`: trust another Kenobi page, e.g. `https://example.org/Kenobi-tutor-IA/`.
- Port 8196 by default, or the next free one up to 8199.

Environment variables, if you need another folder or start the bridge from a script:

| Variable | Default | Meaning |
|---|---|---|
| `KENOBI_VOICE_DIR` | the folder of the table above | folder of the voice, like `--dossier`; `server.py` and its installer read it too |
| `KENOBI_VOICE_HOME` | `~/.config/kenobi-voice` (Linux), `~/Library/Application Support/kenobi-voice` (macOS), `%APPDATA%\kenobi-voice` (Windows) | folder of the bridge's settings: its token |
| `KENOBI_VOICE_ORIGINS` | unset | other Kenobi pages that may use the bridge, separated by commas (`https://example.org`) |

### How the page and the bridge know each other

The bridge keeps a secret token in a private file, and only transcribes or speaks for a request that carries it
(`/health`, which says that a bridge is there and which voice it has, needs none). It never shows this token: the code
in its window and the one in the link that opens Kenobi serve once, the latter within two minutes, and Kenobi exchanges
them for the token on `127.0.0.1`. After five wrong codes, those in force are dropped.

A bridge downloaded before version 1.1 puts its token in the link and in its window. Kenobi still accepts both, so it
keeps working; download `kenobi-voice.py` again to get one-time codes. The other way round, a page that finds the code
unreadable is older than the bridge: reload it.

### Uninstall

Delete the installation folder (table above) and the bridge's settings folder (`~/.config/kenobi-voice`,
`~/Library/Application Support/kenobi-voice` or `%APPDATA%\kenobi-voice`).

### Another local speech server

Any server that speaks the OpenAI audio API (`/v1/audio/transcriptions` and `/v1/audio/speech`), such as
[Speaches](https://github.com/speaches-ai/speaches) or [LocalAI](https://localai.io), works too: Réglages › Voix ›
« Un autre serveur vocal compatible OpenAI », its address and, if needed, its key. Kenobi asks that server for the
models `whisper` (transcription) and `piper` (synthesis) and the voice `pierre`, the names of the bridge: fill in the
model and voice names your server knows (for Speaches, a model such as `Systran/faster-whisper-small` for hearing).
It must allow your Kenobi page's origin (CORS).

## Option 2 — A voice API key

- **Mistral (Voxtral)**: create a key at <https://console.mistral.ai/api-keys>, paste it in Réglages › Voix ›
  « Voxtral · Mistral », choose a French voice (Léa, Camille, Manon, Marie). If your AI model is already Mistral,
  its key is used for the voice too. Transcription `voxtral-mini-transcribe-3-0`, voice `voxtral-mini-tts-3-0`.
- **ElevenLabs**: create a key at <https://elevenlabs.io/app/settings/api-keys> (it needs the text-to-speech,
  speech-to-text and voices permissions), paste it, « Charger les voix » (French voices are listed first), choose
  one. Transcription Scribe, voice model `eleven_flash_v2_5`.

## Tips

- Options in the voice tab: numbers said the Swiss way (septante, huitante, nonante); a short filler when the answer
  takes time.
- The microphone opens only during a call, and only on a secure page: a site in HTTPS, `localhost`, or
  `127.0.0.1`. A self-hosted Kenobi opened over plain HTTP from another computer cannot use the microphone.
- Chrome asks once for permission to reach apps on your device (the voice bridge): accept it.
- One call at a time: a second tab says that a call is already going on.
- « Je ne t'entends pas »: check which microphone your system uses. A code word misunderstood: say it again, write
  it, or use a bigger Whisper model.

## Self-hosted version

With `server.py`, the local voice runs inside the server: `python3 scripts/installer_voix.py` (or the button in
Réglages › Voix) installs the same Whisper and Piper, in the same folder (here too, Python 3.10 to 3.14). The voice
bridge is not needed.
