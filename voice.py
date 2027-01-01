"""La voix de Kenobi : entendre (transcription) et parler (synthèse) pendant un appel.

Trois moteurs au choix dans les réglages :
- « local » : Piper et faster-whisper sur cet ordinateur, dans un processus à part (voice_worker.py) installé par
  scripts/installer_voix.py. Aucun son ne quitte la machine.
- « mistral » : Voxtral par l'API de Mistral (transcription et voix françaises).
- « elevenlabs » : Scribe et les voix d'ElevenLabs par leur API.

Le tour d'appel : la phrase est transcrite, le modèle répond en flux, chaque phrase terminée est
dite pendant que la suite s'écrit, dans l'ordre, et tout s'arrête dès que la personne reprend la parole.
"""
import base64
import collections
import contextlib
import http.client
import io
import json
import os
import queue
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import wave
from concurrent.futures import FIRST_EXCEPTION, ThreadPoolExecutor, wait
from pathlib import Path
from urllib.parse import quote

import providers
import settings as settings_module
import speech_text

PROJECT_ROOT = Path(__file__).resolve().parent
MAX_AUDIO = 8 * 1024 * 1024
MAX_SECONDS = 60
MIN_SECONDS = 0.25
MAX_SPOKEN = 4000
IDLE_SECONDS = 15 * 60
# The local worker, as in voice_bridge.py: the longest wait for it to load its models, then to answer one request.
START_SECONDS = 120
REQUEST_SECONDS = 90
LATE_SECONDS = 15  # a reply given up is waited for this long by the next request: about what a new start would take
INSTALL_SILENCE = 70 * 60  # scripts/installer_voix.py gives up a step after an hour: silent for longer, it is stuck
FILLER_DELAY_MS = 1100
MISTRAL_API = "https://api.mistral.ai/v1"
MISTRAL_STT_MODEL = "voxtral-mini-transcribe-3-0"
MISTRAL_TTS_MODEL = "voxtral-mini-tts-3-0"
ELEVEN_API = "https://api.elevenlabs.io"
ELEVEN_STT_MODEL = "scribe_v2"
# Ce que les reconnaissances vocales écrivent sur du bruit ou du silence : jamais envoyé au tuteur.
# Only whole typical phrases count: a real question that starts with one of these words goes to the tutor.
NOISE_TRANSCRIPTS = re.compile(
    r"^\W*(sous-titr\w*(\W+réalis\w*)?(\W+par\W[^?\n]{1,60}|\W+st\W*\d+|\W+société\W[^?\n]{1,40})?"
    r"|merci d'avoir regardé(\W+cette\W+vidéo)?|abonnez-vous(\W+à\W+(la|ma|notre)\W+chaîne)?|amara\.org"
    r"|\.{2,}|…|\[.*\]|\(.*\))[^\w?]*$", re.I)
NOTHING_TO_SAY = "Rien à dire dans ce texte."
INSTALL_STOPPED = "L’installation de la voix locale s’est arrêtée avant la fin."
RETRY_SECONDS = 0.5
SOUND_PREFIX = "kenobi-voix-"  # temporary folders, the same name as in voice_bridge.py
_BASE64 = re.compile(r"(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?")
_PCM_SUBFORMAT = b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x008\x9bq"
_SPEECH = re.compile(r"[^\W_]")
# What ElevenLabs says of a 401 that is not about the key itself (`detail.code`, or the older `detail.status`).
_NO_CREDIT = {"quota_exceeded", "insufficient_credits"}
_NO_RIGHT = {"missing_permissions", "insufficient_permissions"}
# Dites dans la voix de Kenobi si la réponse tarde ; courtes, sans promesse.
FILLERS = ("Mmh, une seconde.", "Voyons voir.", "Attends, je regarde.", "Un instant.", "Ok, je réfléchis.",
           "Alors, attends voir.")
GREETINGS_NAMED = ("Oui, {name} ?", "Salut {name}, je t'écoute.", "Je t'écoute, {name}.")
GREETINGS = ("Oui ?", "Salut, je t'écoute.", "Je t'écoute.")
TEST_SENTENCE = "Salut, c'est Kenobi. Si tu m'entends bien, on peut commencer."
_OPENER = urllib.request.build_opener(providers._NoRedirect)  # a redirection would take the key to another host


class VoiceError(Exception):
    """`message` says what went wrong to the learner, `code` ("auth", "credit"…) to the program."""

    def __init__(self, message, status=502, code=""):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code


class NothingToSay(VoiceError):
    """The text holds no sound (a lone "…"): the piece is skipped, the rest of the reply is still said."""

    def __init__(self):
        super().__init__(NOTHING_TO_SAY, 400)


def voice_dir():
    override = os.environ.get("KENOBI_VOICE_DIR")
    if override:
        return Path(os.path.expanduser(override))
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "kenobi" / "voice"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "kenobi" / "voice"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "kenobi" / "voice"


def _plain_pcm(audio):
    """Python before 3.12 refuses WAVE_FORMAT_EXTENSIBLE: a PCM one is given to `wave`, here and in the local worker, as
    a plain PCM header, which is how later versions (and browser/voice.js) read it. Anything else is left as it is."""
    position = 12
    while audio[:4] == b"RIFF" and audio[8:12] == b"WAVE" and position + 8 <= len(audio):
        size = int.from_bytes(audio[position + 4:position + 8], "little")
        if audio[position:position + 4] == b"fmt ":
            body = audio[position + 8:position + 8 + size]
            if size >= 40 and body[:2] == b"\xfe\xff" and body[24:40] == _PCM_SUBFORMAT:
                return audio[:position + 8] + b"\x01\x00" + audio[position + 10:]
            return audio
        position += 8 + size + size % 2
    return audio


def check_wav(audio):
    """Durée d'un enregistrement WAV mono 16 bits envoyé par la page, ou VoiceError."""
    if not audio or len(audio) > MAX_AUDIO:
        raise VoiceError("Enregistrement vide ou trop volumineux.", 413)
    try:
        with wave.open(io.BytesIO(_plain_pcm(audio)), "rb") as source:
            if source.getsampwidth() != 2 or source.getnchannels() not in (1, 2):
                raise VoiceError("Format audio inattendu.", 400)
            seconds = source.getnframes() / source.getframerate()
    except (wave.Error, EOFError, RuntimeError, ZeroDivisionError):  # a damaged file raises any of them
        raise VoiceError("Enregistrement audio illisible.", 400) from None
    if seconds > MAX_SECONDS:
        raise VoiceError(f"Phrase trop longue ({MAX_SECONDS} secondes au plus).", 413)
    return seconds


def _multipart(fields, file_field, filename, content, mime):
    boundary = secrets.token_hex(24)
    body = b""
    for name, value in fields:
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").encode("utf-8")
    body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{file_field}\"; filename=\"{filename}\"\r\n"
             f"Content-Type: {mime}\r\n\r\n").encode("utf-8") + content + f"\r\n--{boundary}--\r\n".encode("utf-8")
    return body, f"multipart/form-data; boundary={boundary}"


def _key(key, service):
    if re.search(r"[^\x21-\x7e]", key):  # no header can carry it: the request would fail as if the network was down
        raise VoiceError(f"Clé illisible pour {service} : elle contient un caractère non permis. Retape-la dans les "
                         "réglages de la voix.", 502, "auth")
    return key


def _refusal(error, service):
    """Why the service refused, by its status and codes; never by its sentences, which may repeat the request."""
    status, codes = error.code, set()
    if status == 401:
        try:
            detail = json.loads(error.read(4096))["detail"]
            codes = {detail.get("code"), detail.get("status")}
        except Exception:
            pass  # another service, or a body that says nothing usable: the key it is
    if status == 402 or codes & _NO_CREDIT:
        return VoiceError(f"Crédit épuisé chez {service} : vérifie ton compte, ou change de voix dans les réglages.", 502,
                          "credit")
    if status == 403 or codes & _NO_RIGHT:
        return VoiceError(f"Accès refusé par {service} : vérifie les droits de ta clé et ton abonnement.", 502, "forbidden")
    if status == 401:
        return VoiceError(f"Clé refusée par {service} : vérifie-la dans les réglages de la voix.", 502, "auth")
    if status == 429:
        return VoiceError(f"Limite ou crédit atteint chez {service}.", 503, "rate")
    if 300 <= status < 400:
        return VoiceError(f"{service} répond par une redirection, que Kenobi ne suit pas pour protéger ta clé.", 502,
                          "redirect")
    return VoiceError(f"{service} a répondu par une erreur {status}.", 502, "upstream")


def _send(request, timeout, limit, service):
    try:
        with _OPENER.open(request, timeout=timeout) as response:
            raw = response.read(limit + 1)
    except urllib.error.HTTPError as error:
        refusal = _refusal(error, service)
        error.close()
        raise refusal from None
    except (OSError, http.client.HTTPException) as error:
        raise VoiceError(f"{service} est injoignable ({providers._reason(error)}).", 503, "unreachable") from None
    if len(raw) > limit:
        raise VoiceError(f"Réponse de {service} trop volumineuse.")
    return raw


# ── Moteur local ────────────────────────────────────────────────────────────


def remove_old_sounds():
    """What a server that was killed in the middle of a request could not remove (Windows closes a window that way)."""
    for folder in Path(tempfile.gettempdir()).glob(SOUND_PREFIX + "*"):
        with contextlib.suppress(OSError):
            if time.time() - folder.stat().st_mtime > 3600:  # not those of another Kenobi, which last a few seconds
                shutil.rmtree(folder, ignore_errors=True)


class LocalVoice:
    """Piper et faster-whisper dans un processus résident, lancé à la demande et arrêté après un quart d'heure."""

    name = "local"
    label = "Voix locale"

    def __init__(self, root=None, installer=None):
        self.root = Path(root) if root else voice_dir()
        self.installer = Path(installer) if installer else PROJECT_ROOT / "scripts" / "installer_voix.py"
        self.worker = PROJECT_ROOT / "voice_worker.py"
        self.lock = threading.Lock()
        self.process = None
        self.folders = set()  # one per request in progress: its sound
        self.closed = False
        self.replies = None
        self.late = False  # the worker still owes the reply to a request that was given up
        self.last_used = 0.0
        self.install_lock = threading.Lock()
        self.installation = None  # the installer's process
        self.install_state = {"running": False, "step": "", "label": "", "percent": None, "error": ""}
        self.start_error = ""  # why the worker did not start, until it starts or the voice is installed again

    # Installation

    def manifest(self):
        try:
            data = json.loads((self.root / "manifest.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict):
            return None
        try:
            python = Path(data["python"])
            voice = self.root / data["piper"]["file"]
            whisper_root = self.root / data["whisper"]["root"]
        except (KeyError, TypeError):
            return None
        if not python.is_file() or not voice.is_file() or not whisper_root.is_dir():
            return None
        return {**data, "_python": python, "_voice": voice, "_whisper_root": whisper_root}

    def problem(self):
        if self.install_state["running"]:
            return "La voix locale s’installe : encore un instant."
        if not self.manifest():
            return "La voix locale n’est pas installée : lance l’installation dans les réglages de la voix."
        return None

    def status(self):
        manifest = self.manifest()
        with self.install_lock:
            install = dict(self.install_state)
        return {
            "installed": bool(manifest),
            "running": bool(self.process and self.process.poll() is None),
            "installing": install["running"],
            "step": install["step"], "stepLabel": install["label"], "percent": install["percent"],
            "error": install["error"],
            "voice": manifest["piper"].get("voice") if manifest else "",
            "stt": manifest["whisper"].get("model") if manifest else "",
            "folder": str(self.root),
            "command": f"python3 {self.installer}",
        }

    def install(self):
        """Lance l'installateur dans un processus à part ; l'avancement se lit dans status()."""
        with self.install_lock:
            if self.install_state["running"]:
                return
            self.install_state.update(running=True, step="start", label="Préparation…", percent=1, error="")
        threading.Thread(target=self._install, daemon=True).start()

    def _install(self):
        error = INSTALL_STOPPED
        try:
            self._halt()
            error = self._run_installer()
        finally:
            # Also after a failure nobody expected: still "running", the voice could be neither used nor installed again.
            self.installation, self.start_error = None, ""
            with self.install_lock:
                self.install_state.update(running=False, error=error)
                if not error:
                    self.install_state.update(step="done", label="Voix locale prête", percent=100)

    def _run_installer(self):
        """Runs the installer to its end: what went wrong, or ""."""
        try:
            process = subprocess.Popen(
                [sys.executable, str(self.installer), "--json", "--dir", str(self.root)], stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace", start_new_session=True)
        except OSError:
            return "Impossible de lancer l’installateur de la voix."
        self.installation, events, error = process, queue.Queue(), ""
        with process:
            threading.Thread(target=self._read, args=(process, events), daemon=True).start()
            while True:
                try:
                    event = events.get(timeout=INSTALL_SILENCE)
                except queue.Empty:
                    self._stop_installer()
                    return "L’installation de la voix locale n’avance plus : elle est arrêtée, relance-la."
                if event is None:
                    break
                if event.get("step") == "error":
                    error = str(event.get("label") or "Installation interrompue.")[:300]
                    continue
                with self.install_lock:
                    self.install_state.update(step=str(event.get("step") or ""), label=str(event.get("label") or "")[:200],
                                              percent=event.get("percent"))
        return error or (INSTALL_STOPPED if process.returncode else "")

    def _stop_installer(self):
        """Ends the installation in progress, with what it started (pip, a download)."""
        process = self.installation
        if process is None or process.poll() is not None:
            return
        ends = [process.kill]
        if os.name != "nt":  # as Ctrl+C first: the installer removes the files it was writing
            ends = [lambda: os.killpg(process.pid, signal.SIGINT), lambda: os.killpg(process.pid, signal.SIGKILL)]
        for end in ends:
            try:
                end()
                process.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                pass

    # Processus résident

    @staticmethod
    def _read(process, replies):
        """Queues the JSON objects a process writes, one per line, then None when it ends."""
        try:
            for line in process.stdout:
                if len(line) > 65536:
                    break
                try:
                    reply = json.loads(line)
                except ValueError:
                    continue  # a library that writes on the standard output
                if isinstance(reply, dict):
                    replies.put(reply)
        except (ValueError, OSError):
            pass
        finally:
            replies.put(None)

    @staticmethod
    def _read_errors(process, errors, loading):
        """Drains the worker's error output; only what it says while loading is kept (the last lines, no content)."""
        try:
            for line in process.stderr:
                if loading.is_set() and line.strip():
                    errors.append(line.strip()[:300])
        except (ValueError, OSError):
            pass

    def _failed_start(self, detail=""):
        detail = f" ({detail[:200]})" if detail else ""
        self.start_error = f"La voix locale n’a pas démarré{detail} : relance son installation dans les réglages de la voix."
        return VoiceError(self.start_error, 503)

    def _start(self):
        """The running worker, started if need be."""
        if self.process and self.process.poll() is None:
            return self.process
        self._stop()
        if self.closed:
            raise VoiceError("Kenobi s’arrête.", 503)
        problem, manifest = self.problem(), self.manifest()
        if problem or not manifest:
            raise VoiceError(problem or "Voix locale indisponible.", 503)
        arguments = [str(manifest["_python"]), str(self.worker), "--voice", str(manifest["_voice"]),
                     "--whisper", str(manifest["whisper"].get("model") or "small"),
                     "--whisper-root", str(manifest["_whisper_root"])]
        self.replies = queue.Queue()
        try:
            self.process = subprocess.Popen(arguments, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
        except OSError:
            raise self._failed_start("le programme de la voix ne se lance pas") from None
        process, errors, loading = self.process, collections.deque(maxlen=4), threading.Event()
        loading.set()
        threading.Thread(target=self._read, args=(process, self.replies), daemon=True).start()
        reader = threading.Thread(target=self._read_errors, args=(process, errors, loading), daemon=True)
        reader.start()
        try:
            ready = self._receive(START_SECONDS)
        except VoiceError as error:
            if error.status == 504:
                self._stop()  # still loading: not told as a broken installation
                raise VoiceError("La voix locale met trop de temps à démarrer (plus de "
                                 f"{START_SECONDS // 60} minutes).", 504) from None
            # The worker ended before saying "ready" (a missing library, a broken model): say why.
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            reader.join(2)
            self._stop()
            raise self._failed_start(errors[-1] if errors else "") from None
        loading.clear()
        errors.clear()
        if not ready.get("ready"):
            self._stop()
            raise self._failed_start("réponse inattendue")
        self.start_error = ""
        threading.Thread(target=self._watch_idle, args=(process,), daemon=True).start()
        return process

    def _receive(self, timeout):
        try:
            reply = self.replies.get(timeout=timeout)
        except queue.Empty:
            raise VoiceError("La voix locale ne répond pas.", 504) from None
        if reply is None:
            raise VoiceError("La voix locale s’est arrêtée.", 503)
        return reply

    def _watch_idle(self, process):
        while process.poll() is None:
            time.sleep(30)
            with self.lock:
                if self.process is process and time.monotonic() - self.last_used > IDLE_SECONDS:
                    self._stop()
                    return

    def _stop(self):
        process, self.process, self.late = self.process, None, False
        if not process:
            return
        for end in (process.terminate, process.kill):
            if process.poll() is None:
                end()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
        for stream in (process.stdin, process.stdout, process.stderr):
            try:
                if stream:
                    stream.close()
            except OSError:
                pass

    def _halt(self):
        """Stops the worker, even if a request is still waiting for its reply: that request fails."""
        held = self.lock.acquire(timeout=1)
        try:
            self._stop()
        finally:
            if held:
                self.lock.release()

    def close(self):
        """Nothing outlives the server: neither the worker, nor an installation in progress, nor a recording. The sounds
        are removed here: the thread of a request ends with the program, perhaps before it has done so."""
        self.closed = True  # first: no worker starts from now on
        self._stop_installer()
        self._halt()
        for folder in list(self.folders):
            shutil.rmtree(folder, ignore_errors=True)

    @contextlib.contextmanager
    def _sound(self):
        """File of the sound of one request, removed with it."""
        folder = tempfile.mkdtemp(prefix=SOUND_PREFIX)
        self.folders.add(folder)
        try:
            if self.closed:  # close() may have removed the others already: nothing more is written
                raise VoiceError("Kenobi s’arrête.", 503)
            yield Path(folder) / "phrase.wav"
        finally:
            shutil.rmtree(folder, ignore_errors=True)
            self.folders.discard(folder)

    def _drop_late_reply(self):
        """The worker answers in order: what it owes to the request given up comes before the reply to the next one."""
        if self.late:
            self.late = False
            try:
                self._receive(LATE_SECONDS)
            except VoiceError:
                self._stop()  # still nothing, or it ended: the next request starts another one

    def _request(self, payload):
        with self.lock:
            self._drop_late_reply()
            process = self._start()
            try:
                self.last_used = time.monotonic()
                process.stdin.write(json.dumps(payload) + "\n")
                process.stdin.flush()
                reply = self._receive(REQUEST_SECONDS)
            except VoiceError as error:
                if error.status == 504:
                    self.late = True  # slow is not broken: the worker and its models are kept
                else:
                    self._stop()
                raise
            except (OSError, ValueError):
                self._stop()
                raise VoiceError("La voix locale s’est arrêtée : elle redémarre au prochain essai.", 503) from None
            self.last_used = time.monotonic()
        return reply

    def transcribe(self, audio, terms=()):
        with self._sound() as path:
            path.write_bytes(_plain_pcm(audio))
            # Whisper suit mieux un bout de phrase qu'une liste sèche : les mots du cours y sont donnés en contexte.
            prompt = ("Séance de tutorat en informatique. Vocabulaire : " + ", ".join(terms) + ".")[:380] if terms else ""
            reply = self._request({"op": "stt", "path": str(path), "language": "fr", "prompt": prompt})
        if not reply.get("ok"):
            raise VoiceError("Transcription locale impossible.")
        return str(reply.get("text") or "").strip()

    def speak(self, text, voice=None):
        # An unknown name gives the default voice, as in the settings; the worker would take the first one of its model.
        speaker = voice if voice in settings_module.LOCAL_VOICES else settings_module.LOCAL_VOICES[0]
        with self._sound() as path:
            reply = self._request({"op": "tts", "text": text[:MAX_SPOKEN], "path": str(path), "speaker": speaker})
            if not reply.get("ok"):
                if reply.get("error") in ("invalid_text", "empty_synthesis"):
                    raise NothingToSay()
                raise VoiceError("Synthèse locale impossible.")
            return path.read_bytes(), "audio/wav"


# ── Voxtral (Mistral) ───────────────────────────────────────────────────────


def _decode_base64(text):
    """b64decode(validate=True) as Python 3.13 reads it, on every version (3.8 and 3.9 accept excess padding)."""
    if not isinstance(text, str) or not _BASE64.fullmatch(text):
        raise ValueError("invalid base64")
    return base64.b64decode(text)


class MistralVoice:
    name = "mistral"
    label = "Voxtral (Mistral)"

    def __init__(self, key, voice):
        self.key = key
        self.voice = voice

    def problem(self):
        return None if self.key else "Voix Voxtral : il manque la clé d’API Mistral dans les réglages de la voix."

    def _headers(self, headers):
        return {**headers, "Authorization": "Bearer " + _key(self.key, "Mistral")}

    def transcribe(self, audio, terms=()):
        fields = [("model", MISTRAL_STT_MODEL), ("language", "fr")]
        fields += [("context_bias", term) for term in list(terms)[:24] if re.fullmatch(r"[\w'’.-]{2,40}", term)]
        body, content_type = _multipart(fields, "file", "voix.wav", audio, "audio/wav")
        request = urllib.request.Request(MISTRAL_API + "/audio/transcriptions", body,
                                         self._headers({"Content-Type": content_type}))
        raw = _send(request, 60, 65536, "Mistral")
        try:
            text = json.loads(raw).get("text")
        except (ValueError, AttributeError):
            raise VoiceError("Réponse de transcription Voxtral illisible.") from None
        return text.strip() if isinstance(text, str) else ""

    def speak(self, text, voice=None):
        payload = {"model": MISTRAL_TTS_MODEL, "input": text[:MAX_SPOKEN], "voice_id": voice or self.voice,
                   "response_format": "wav"}
        request = urllib.request.Request(MISTRAL_API + "/audio/speech", json.dumps(payload).encode("utf-8"),
                                         self._headers({"Content-Type": "application/json"}))
        raw = _send(request, 60, 64 * 1024 * 1024, "Mistral")
        try:
            audio = _decode_base64(json.loads(raw).get("audio_data", ""))
        except (ValueError, TypeError, AttributeError):
            raise VoiceError("Réponse de synthèse Voxtral illisible.") from None
        if len(audio) < 44 or not audio.startswith(b"RIFF"):
            raise VoiceError("Audio Voxtral invalide.")
        return audio, "audio/wav"


# ── ElevenLabs ──────────────────────────────────────────────────────────────


class ElevenLabsVoice:
    name = "elevenlabs"
    label = "ElevenLabs"

    def __init__(self, key, voice, model):
        self.key = key
        self.voice = voice
        self.model = model

    def problem(self):
        if not self.key:
            return "Voix ElevenLabs : il manque la clé d’API dans les réglages de la voix."
        if not self.voice:
            return "Voix ElevenLabs : choisis une voix dans les réglages."
        return None

    def _headers(self, headers):
        return {**headers, "xi-api-key": _key(self.key, "ElevenLabs")}

    def transcribe(self, audio, terms=()):
        fields = [("model_id", ELEVEN_STT_MODEL), ("language_code", "fr"), ("tag_audio_events", "false"),
                  ("diarize", "false")]
        body, content_type = _multipart(fields, "file", "voix.wav", audio, "audio/wav")
        request = urllib.request.Request(ELEVEN_API + "/v1/speech-to-text", body,
                                         self._headers({"Content-Type": content_type}))
        raw = _send(request, 60, 1024 * 1024, "ElevenLabs")
        try:
            text = json.loads(raw).get("text")
        except (ValueError, AttributeError):
            raise VoiceError("Réponse de transcription ElevenLabs illisible.") from None
        return text.strip() if isinstance(text, str) else ""

    def speak(self, text, voice=None):
        payload = {"text": text[:MAX_SPOKEN], "model_id": self.model}
        if re.search(r"flash|turbo", self.model):
            payload["language_code"] = "fr"
        url = f"{ELEVEN_API}/v1/text-to-speech/{quote(voice or self.voice, safe='')}?output_format=mp3_44100_128"
        request = urllib.request.Request(url, json.dumps(payload).encode("utf-8"),
                                         self._headers({"Content-Type": "application/json", "Accept": "audio/mpeg"}))
        audio = _send(request, 60, 32 * 1024 * 1024, "ElevenLabs")
        if len(audio) < 200:
            raise VoiceError("Audio ElevenLabs invalide.")
        return audio, "audio/mpeg"

    def voices(self):
        """Voix du compte : [{id, name, language, gender, category}], les françaises d'abord."""
        raw = None
        for path in ("/v2/voices?page_size=100", "/v1/voices"):
            request = urllib.request.Request(ELEVEN_API + path, headers=self._headers({}))
            try:
                raw = _send(request, 30, 8 * 1024 * 1024, "ElevenLabs")
                break
            except VoiceError as error:
                if error.code in ("auth", "credit", "forbidden") or path == "/v1/voices":
                    raise
        try:
            items = json.loads(raw).get("voices") or []
        except (ValueError, AttributeError):
            raise VoiceError("Liste des voix ElevenLabs illisible.") from None
        voices = []
        for item in items:
            if not isinstance(item, dict) or not item.get("voice_id"):
                continue
            labels = item.get("labels") if isinstance(item.get("labels"), dict) else {}
            languages = [str(entry.get("language") or "") for entry in item.get("verified_languages") or []
                         if isinstance(entry, dict)]
            language = str(labels.get("language") or (languages[0] if languages else ""))
            voices.append({"id": str(item["voice_id"]), "name": str(item.get("name") or item["voice_id"])[:60],
                           "language": language[:12], "french": language.startswith("fr") or "fr" in languages,
                           "gender": str(labels.get("gender") or "")[:12], "category": str(item.get("category") or "")[:20]})
        voices.sort(key=lambda voice: (not voice["french"], voice["name"].lower()))
        return voices[:200]


# ── Tour d'appel ────────────────────────────────────────────────────────────


class _Speaker:
    """Synthétise les morceaux en file, dans l'ordre, sur un seul fil, et publie chacun dès qu'il est prêt.

    Après un échec de synthèse ou un arrêt, plus rien n'est dit : ni trou, ni morceau dans le désordre.
    Two things are no failure: a piece without any letter or digit, or that the engine finds empty, is skipped; a
    service that is busy or restarting (503, 504) is asked once more before the voice is given up.
    """

    def __init__(self, synth, publish, cancel):
        self.synth, self.publish, self.cancel = synth, publish, cancel
        self.queue = queue.Queue()
        self.count, self.failed, self.error = 0, False, ""
        self.first_ready = None
        self.started = time.monotonic()
        self.over = threading.Event()
        cancel.on_set(self.over.set)
        threading.Thread(target=self._run, daemon=True).start()

    def put(self, text):
        self.queue.put(text)

    def _synthesize(self, text):
        try:
            return self.synth(text)
        except VoiceError as error:
            if error.status not in (503, 504) or self.cancel.is_set():
                raise
        time.sleep(RETRY_SECONDS)
        if self.cancel.is_set():
            raise VoiceError("Réponse interrompue.", 499)
        return self.synth(text)

    def _run(self):
        try:
            for text in iter(self.queue.get, None):
                self._say(text)
        finally:
            self.over.set()

    def _say(self, text):
        if self.failed or self.cancel.is_set() or not _SPEECH.search(text):
            return
        try:
            audio, mime = self._synthesize(text)
            sound = base64.b64encode(audio).decode("ascii")
        except NothingToSay:
            return
        except Exception as error:
            self.failed = True
            self.error = getattr(error, "message", "") or "Voix indisponible."
            return
        if self.cancel.is_set():
            return
        if self.count == 0:
            self.first_ready = round(time.monotonic() - self.started, 2)
        self.publish("segment", index=self.count, text=text, mime=mime, audio=sound)
        self.count += 1

    def close(self):
        """Attend que tout ce qui est en file soit dit (ou abandonné).

        A turn that is stopped waits for nothing: the synthesis in progress may last a minute and a half, and what it
        gives is dropped.
        """
        self.queue.put(None)
        self.over.wait()


class VoiceManager:
    """Le moteur choisi dans les réglages, les phrases d'accueil et d'attente, et le tour d'appel."""

    def __init__(self, settings, root=None, installer=None):
        self.settings = settings
        self.local = LocalVoice(root, installer)
        self._phrases = {}
        self._phrases_lock = threading.Lock()

    def engine(self, config=None):
        config = config or self.settings.voice()
        if config["engine"] == "mistral":
            return MistralVoice(config["mistral"]["apiKey"], config["mistral"]["voice"]), config["mistral"]["voice"]
        if config["engine"] == "elevenlabs":
            eleven = config["elevenlabs"]
            return ElevenLabsVoice(eleven["apiKey"], eleven["voice"], eleven["model"]), eleven["voice"]
        return self.local, config["local"]["voice"]

    def status(self):
        config = self.settings.voice()
        engine, _voice = self.engine(config)
        # A worker that did not start is not ready, though its files are there; the next attempt tries again.
        problem = engine.problem() or getattr(engine, "start_error", "") or None
        return {"engine": config["engine"], "label": engine.label, "ready": problem is None, "problem": problem or "",
                "local": self.local.status(), "fillers": config["fillers"], "fillerDelayMs": FILLER_DELAY_MS}

    def _spoken(self, text, config):
        return speech_text.spoken_fr(text) if config["swissNumbers"] else text

    def speak(self, text, config=None):
        config = config or self.settings.voice()
        engine, voice = self.engine(config)
        problem = engine.problem()
        if problem:
            raise VoiceError(problem, 503)
        return engine.speak(self._spoken(text, config), voice)

    def test(self):
        audio, mime = self.speak(TEST_SENTENCE)
        return {"audio": base64.b64encode(audio).decode("ascii"), "mime": mime, "text": TEST_SENTENCE}

    def voices(self, key=None):
        config = self.settings.voice()["elevenlabs"]
        key = key or config["apiKey"]
        if not key:
            raise VoiceError("Clé ElevenLabs manquante.", 400)
        return ElevenLabsVoice(key, config["voice"], config["model"]).voices()

    def phrases(self, name=""):
        """Accueils et phrases d'attente déjà dits dans la voix choisie ; gardés en mémoire, jamais sur disque."""
        config = self.settings.voice()
        engine, voice = self.engine(config)
        if engine.problem():
            return {"greetings": [], "fillers": []}
        name = re.sub(r"[^\w' -]", "", name or "").strip()[:30]
        key = (config["engine"], voice, getattr(engine, "model", ""), name, config["swissNumbers"], config["fillers"])
        with self._phrases_lock:
            cached = self._phrases.get(key)
        if cached and (cached["greetings"] or time.monotonic() - cached["at"] < 60):
            return {"greetings": cached["greetings"], "fillers": cached["fillers"]}
        greetings = [text.format(name=name) for text in GREETINGS_NAMED] if name else list(GREETINGS)
        texts = [("greetings", text) for text in greetings]
        texts += [("fillers", text) for text in FILLERS] if config["fillers"] else []

        stop = threading.Event()

        def one(item):
            if stop.is_set():
                return None  # a sentence already failed: no other synthesis starts
            kind, text = item
            try:
                audio, mime = engine.speak(self._spoken(text, config), voice)
            except Exception:
                stop.set()
                raise
            return kind, {"text": text, "mime": mime, "audio": base64.b64encode(audio).decode("ascii")}

        built = {"greetings": [], "fillers": [], "at": time.monotonic()}
        # Le moteur local traite une phrase à la fois ; les API en acceptent plusieurs de front.
        pool = ThreadPoolExecutor(max_workers=1 if engine is self.local else 4)
        futures = [pool.submit(one, item) for item in texts]
        done, _pending = wait(futures, return_when=FIRST_EXCEPTION)
        failed = any(future.exception() for future in done)
        pool.shutdown(wait=False)  # after a failure, the syntheses already started end by themselves
        if failed:
            built = {"greetings": [], "fillers": [], "at": time.monotonic()}  # jamais une banque à moitié dite
        else:
            for future in futures:
                kind, entry = future.result()
                built[kind].append(entry)
        with self._phrases_lock:
            self._phrases = {key: built}
        return {"greetings": built["greetings"], "fillers": built["fillers"]}

    def turn(self, start_reply, *, audio=None, text=None, carry="", terms=()):
        """Un tour d'appel, en évènements : stage, transcript, delta, segment, puis done, empty ou error.

        `start_reply(texte, cancel)` génère la réponse du tuteur. Fermer ce générateur (la page a coupé, ou la
        personne a repris la parole) arrête le modèle et la voix.
        """
        config = self.settings.voice()
        engine, voice = self.engine(config)
        out = queue.Queue()
        cancel = providers.Cancel()

        def publish(kind, /, **data):
            out.put((kind, data))

        def work():
            speaker = None
            started = time.monotonic()
            try:
                problem = engine.problem()
                heard, stt_ms = text, None
                if audio is not None:
                    if problem:
                        raise VoiceError(problem, 503)
                    if check_wav(audio) < MIN_SECONDS:
                        publish("empty")  # too short to hold a word: nothing is sent to the engine
                        return
                    publish("stage", name="transcription")
                    begin = time.monotonic()
                    heard = engine.transcribe(audio, terms)
                    stt_ms = round((time.monotonic() - begin) * 1000)
                    if not heard or NOISE_TRANSCRIPTS.match(heard):
                        publish("empty")
                        return
                heard = (heard or "").strip()
                if not heard:
                    publish("empty")
                    return
                if cancel.is_set():
                    return
                full = f"{carry.strip()} {heard}".strip() if carry else heard
                publish("transcript", text=full, heard=heard, sttMs=stt_ms)
                publish("stage", name="answer")
                if problem:
                    # Tour écrit (un Run pendant l'appel) sans voix disponible : la réponse reste à l'écran.
                    speaker = None
                else:
                    speaker = _Speaker(lambda piece: engine.speak(self._spoken(piece, config), voice), publish, cancel)
                segmenter = speech_text.StreamSegmenter()
                reply, result = [], {}
                for kind, data in start_reply(full, cancel):
                    if kind == "delta":
                        reply.append(data["text"])
                        publish("delta", text=data["text"])
                        if speaker:
                            for piece in segmenter.feed(data["text"]):
                                speaker.put(piece)
                    elif kind == "done":
                        result = data
                if speaker:
                    for piece in segmenter.finish():
                        speaker.put(piece)
                    speaker.close()
                if cancel.is_set():
                    return
                # The turn's own fields go over whatever the model's reply says under the same name.
                publish("done", **{**result, "reply": "".join(reply), "segments": speaker.count if speaker else 0,
                                   "voiceError": speaker.error if speaker and speaker.failed else problem or "",
                                   "firstAudio": speaker.first_ready if speaker else None, "sttMs": stt_ms,
                                   "total": round(time.monotonic() - started, 2)})
            except Exception as error:
                if not cancel.is_set():
                    publish("error", message=getattr(error, "message", None) or "Erreur pendant l’appel.",
                            status=getattr(error, "status", 500))
            finally:
                cancel.set()
                if speaker:
                    speaker.close()
                out.put((None, None))

        threading.Thread(target=work, daemon=True).start()
        try:
            while True:
                kind, data = out.get()
                if kind is None:
                    return
                yield kind, data
        finally:
            cancel.set()

    def close(self):
        self.local.close()
