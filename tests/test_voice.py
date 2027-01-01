import base64
import contextlib
import errno
import hashlib
import http.server
import importlib.util
import io
import json
import os
import shutil
import socket
import struct
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.error
import wave
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_voice
    from tests import hermetic  # noqa: F401

import speech_text
import voice
from settings import Settings

ROOT = Path(__file__).resolve().parent.parent


def wav_bytes(seconds=1.0, rate=16000):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(b"\x01\x00" * int(seconds * rate))
    return buffer.getvalue()


class FakeEngine:
    name = "fake"
    label = "Voix d'essai"

    def __init__(self, heard="c'est quoi une boucle", fail_on=None, delay=0.0, behave=None):
        self.heard, self.fail_on, self.delay, self.behave = heard, fail_on, delay, behave
        self.spoken, self.asked = [], []
        self.terms = None

    def problem(self):
        return None

    def transcribe(self, audio, terms=()):
        self.terms = list(terms)
        return self.heard

    def speak(self, text, voice_name=None):
        self.asked.append(text)
        if self.behave:
            self.behave(text, self.asked.count(text))
        if self.fail_on and self.fail_on in text:
            raise voice.VoiceError("Voix en panne.")
        time.sleep(self.delay)
        self.spoken.append(text)
        return b"RIFF" + text.encode("utf-8"), "audio/wav"


class SpeechTextTests(unittest.TestCase):
    def test_what_is_said_has_no_markup_code_or_interface_block(self):
        text = ("**Presque** : la boucle est bonne. Regarde la `ligne 3`.\n\n```python\nfor i in range(3):\n    print(i)\n```\n\n"
                "Qu'affiche ce code ?\n\n```kenobi-exercice\nfichier: exercice.py\nattendu: 0 à 2\n```")
        self.assertEqual(speech_text.normalize(text), "Presque: la boucle est bonne. Regarde la ligne 3. Qu'affiche ce code?")

    def test_stream_releases_sentences_as_they_end_and_never_a_block(self):
        text = "Voyons. Une boucle répète des instructions.\n\n```kenobi-lecon\nobjectif: Lire\n```"
        segmenter = speech_text.StreamSegmenter()
        released = []
        for index in range(0, len(text), 5):
            released += segmenter.feed(text[index:index + 5])
            if index == 10:
                self.assertEqual(released, ["Voyons."])  # la première phrase part sans attendre la suite
        released += segmenter.finish()
        self.assertEqual(released, ["Voyons.", "Une boucle répète des instructions."])

    def test_swiss_numbers_are_optional_wording(self):
        self.assertEqual(speech_text.spoken_fr("75 lignes et 91 fichiers à 14h30"),
                         "septante-cinq lignes et nonante et un fichiers à quatorze heures trente")


def extensible_wav(guid, seconds=0.1):
    """16-bit mono PCM with a WAVE_FORMAT_EXTENSIBLE header (what some sound cards and tools write)."""
    fmt = struct.pack("<HHIIHH", 0xFFFE, 1, 16000, 32000, 2, 16) + struct.pack("<HHI", 22, 16, 4) + guid
    data = b"\x01\x00" * int(seconds * 16000)
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"data" + struct.pack("<I", len(data)) + data
    return b"RIFF" + struct.pack("<I", len(body)) + body


class WavTests(unittest.TestCase):
    def test_an_extensible_pcm_recording_is_read_on_every_python(self):
        pcm = b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x008\x9bq"
        self.assertAlmostEqual(voice.check_wav(extensible_wav(pcm)), 0.1, places=3)
        with self.assertRaises(voice.VoiceError) as caught:  # not PCM: refused, as everywhere
            voice.check_wav(extensible_wav(b"\x03" + pcm[1:]))
        self.assertEqual((caught.exception.status, caught.exception.message), (400, "Enregistrement audio illisible."))

    def test_recordings_are_checked(self):
        self.assertAlmostEqual(voice.check_wav(wav_bytes(1.5)), 1.5, places=2)
        for bad in (b"", b"pas un wav", wav_bytes(voice.MAX_SECONDS + 1)):
            with self.subTest(size=len(bad)):
                with self.assertRaises(voice.VoiceError):
                    voice.check_wav(bad)

    def test_a_damaged_recording_is_unreadable_not_too_long(self):
        sound = wav_bytes(1)
        for damaged in (sound[:24] + bytes(4) + sound[28:],  # a rate of zero: « too long », it used to say
                        sound[:4] + struct.pack("<I", 4) + sound[8:],  # a RIFF chunk shorter than what it holds
                        sound[:30]):
            with self.assertRaises(voice.VoiceError) as caught:
                voice.check_wav(damaged)
            self.assertEqual((caught.exception.status, caught.exception.message), (400, "Enregistrement audio illisible."))
        with mock.patch.object(voice, "MAX_SECONDS", 2), self.assertRaises(voice.VoiceError) as caught:
            voice.check_wav(wav_bytes(3))
        self.assertEqual((caught.exception.status, caught.exception.message), (413, "Phrase trop longue (2 secondes au plus)."))

    def test_noise_transcripts_are_recognised(self):
        for text in ("Sous-titres réalisés par la communauté d'Amara.org", "...", "Merci d'avoir regardé cette vidéo !", "[Musique]",
                     "  SOUS-TITRAGE ST' 501  ", "Sous-titrage Société Radio-Canada", "Abonnez-vous à la chaîne !", "Amara.org", "…"):
            self.assertTrue(voice.NOISE_TRANSCRIPTS.match(text), text)
        self.assertIsNone(voice.NOISE_TRANSCRIPTS.match("Merci, j'ai compris la boucle."))

    def test_a_real_question_that_starts_like_a_noise_phrase_is_not_noise(self):
        for text in ("Sous-titres : c'est quoi une variable ?", "Abonnez-vous, comment on écrit une boucle for ?",
                     "Merci d'avoir regardé mon code, il plante ici.", "Sous-titres par exemple comment on fait ?",
                     "Amara.org est un site de quoi ?"):
            self.assertIsNone(voice.NOISE_TRANSCRIPTS.match(text), text)

    def test_a_question_that_starts_like_a_noise_phrase_goes_to_the_tutor(self):
        manager = voice.VoiceManager(mock.Mock(voice=lambda: {"engine": "fake", "local": {"voice": "pierre"}, "swissNumbers": False,
                                                              "fillers": True}), tempfile.gettempdir())
        engine = FakeEngine(heard="Sous-titres : c'est quoi une variable ?")
        manager.engine = lambda config=None: (engine, "voix")
        seen = []

        def reply(text, cancel):
            seen.append(text)
            yield "delta", {"text": "Une variable garde une valeur. "}
            yield "done", {}

        events = list(manager.turn(reply, audio=wav_bytes()))
        self.assertEqual([kind for kind, _ in events][:2], ["stage", "transcript"])
        self.assertEqual(seen, ["Sous-titres : c'est quoi une variable ?"])

    def test_a_recording_too_short_to_hold_a_word_is_ignored(self):
        manager = voice.VoiceManager(mock.Mock(voice=lambda: {"engine": "fake", "local": {"voice": "pierre"}, "swissNumbers": False,
                                                              "fillers": True}), tempfile.gettempdir())
        engine = FakeEngine()
        manager.engine = lambda config=None: (engine, "voix")

        def reply(text, cancel):
            yield "done", {}

        for audio in (wav_bytes(voice.MIN_SECONDS - 0.05), wav_bytes(0)):
            events = list(manager.turn(reply, audio=audio))
            self.assertEqual(events, [("empty", {})])
        self.assertIsNone(engine.terms)  # the engine was never asked
        enough = list(manager.turn(reply, audio=wav_bytes(voice.MIN_SECONDS)))
        self.assertEqual(enough[0][0], "stage")


class TurnTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.manager = voice.VoiceManager(Settings(Path(self.directory.name) / "config"), Path(self.directory.name) / "voix")

    def tearDown(self):
        self.manager.close()
        self.directory.cleanup()

    def run_turn(self, engine, reply, **options):
        self.manager.engine = lambda config=None: (engine, "voix")
        seen = {}

        def start_reply(text, cancel):
            seen["text"] = text
            for chunk in reply:
                yield "delta", {"text": chunk}
            yield "done", {"elapsed": 0.1, "firstToken": 0.05}

        return list(self.manager.turn(start_reply, **options)), seen

    def test_a_spoken_turn_is_transcribed_answered_and_said_in_order(self):
        engine = FakeEngine()
        events, seen = self.run_turn(engine, ["Une boucle répète. ", "Par exemple avec for. ", "Tu vois ?"],
                                     audio=wav_bytes(), carry="Kenobi,", terms=["Python"])
        kinds = [kind for kind, _ in events]
        self.assertEqual(kinds[:3], ["stage", "transcript", "stage"])
        self.assertEqual(kinds[-1], "done")
        transcript = next(data for kind, data in events if kind == "transcript")
        # Les mots restés sans réponse au tour précédent ouvrent celui-ci.
        self.assertEqual(transcript["text"], "Kenobi, c'est quoi une boucle")
        self.assertEqual(seen["text"], "Kenobi, c'est quoi une boucle")
        self.assertEqual(engine.terms, ["Python"])
        segments = [data for kind, data in events if kind == "segment"]
        self.assertEqual([segment["index"] for segment in segments], list(range(len(segments))))
        self.assertEqual(" ".join(segment["text"] for segment in segments), "Une boucle répète. Par exemple avec for. Tu vois?")
        self.assertEqual(base64.b64decode(segments[0]["audio"]), b"RIFF" + segments[0]["text"].encode("utf-8"))
        done = events[-1][1]
        self.assertEqual(done["reply"], "Une boucle répète. Par exemple avec for. Tu vois ?")
        self.assertEqual(done["segments"], len(segments))

    def test_the_end_of_a_turn_keeps_its_own_fields(self):
        def start_reply(text, cancel):
            yield "delta", {"text": "Oui."}
            yield "done", {"reply": "autre", "total": "x", "kind": "y", "elapsed": 0.1}

        self.manager.engine = lambda config=None: (FakeEngine(), "voix")
        kind, done = list(self.manager.turn(start_reply, text="Salut"))[-1]
        self.assertEqual((kind, done["reply"], done["elapsed"], done["kind"]), ("done", "Oui.", 0.1, "y"))
        self.assertIsInstance(done["total"], float)

    def test_noise_or_silence_asks_nothing_of_the_tutor(self):
        events, seen = self.run_turn(FakeEngine(heard="Sous-titres réalisés par la communauté d'Amara.org"), ["x"], audio=wav_bytes())
        self.assertEqual([kind for kind, _ in events], ["stage", "empty"])
        self.assertEqual(seen, {})

    def test_a_written_turn_during_the_call_is_spoken_too(self):
        engine = FakeEngine()
        events, seen = self.run_turn(engine, ["Presque. ", "Regarde la ligne 2."], text="[Exécution — tentative n° 1 …]")
        self.assertEqual(seen["text"], "[Exécution — tentative n° 1 …]")
        self.assertEqual(engine.spoken, ["Presque.", "Regarde la ligne 2."])

    def test_when_the_voice_breaks_the_text_still_arrives(self):
        engine = FakeEngine(fail_on="ligne")
        events, _ = self.run_turn(engine, ["Presque. ", "Regarde la ligne 2. ", "Courage."], audio=wav_bytes())
        done = events[-1][1]
        self.assertEqual(events[-1][0], "done")
        self.assertEqual(done["reply"], "Presque. Regarde la ligne 2. Courage.")
        self.assertEqual(done["voiceError"], "Voix en panne.")
        # Après la panne, plus rien n'est dit : ni trou, ni phrase dans le désordre.
        self.assertEqual(engine.spoken, ["Presque."])

    def test_a_service_that_is_busy_or_restarting_is_asked_once_more(self):
        def flaky(text, attempt):
            if "ligne" in text and attempt == 1:
                raise voice.VoiceError("Occupé.", 503)

        def down(text, attempt):
            if "ligne" in text:
                raise voice.VoiceError("Le pont vocal est arrêté.", 504)

        def wrong(text, attempt):
            if "ligne" in text:
                raise voice.VoiceError("Refusé.", 502)

        reply = ["Presque. ", "Regarde la ligne 2. ", "Courage."]
        with mock.patch.object(voice, "RETRY_SECONDS", 0.01):
            engine = FakeEngine(behave=flaky)
            events, _ = self.run_turn(engine, reply, audio=wav_bytes())
            self.assertEqual((events[-1][1]["voiceError"], events[-1][1]["segments"]), ("", 3))
            self.assertEqual(engine.spoken, ["Presque.", "Regarde la ligne 2.", "Courage."])
            engine = FakeEngine(behave=down)
            events, _ = self.run_turn(engine, reply, audio=wav_bytes())
            done = events[-1][1]
            self.assertEqual((done["voiceError"], done["segments"]), ("Le pont vocal est arrêté.", 1))
            self.assertEqual((len([text for text in engine.asked if "ligne" in text]), engine.spoken), (2, ["Presque."]))
            engine = FakeEngine(behave=wrong)
            self.run_turn(engine, reply, audio=wav_bytes())
            self.assertEqual(len([text for text in engine.asked if "ligne" in text]), 1)  # another error: no new try

    def test_a_piece_without_sound_is_skipped_and_the_rest_is_still_said(self):
        def quiet(text, attempt):
            if "Chut" in text:
                raise voice.NothingToSay()

        engine = FakeEngine(behave=quiet)
        events, _ = self.run_turn(engine, ["Voici un exemple clair. ", "Chut. ", "… ", "Et la suite arrive ensuite."],
                                  audio=wav_bytes())
        done = events[-1][1]
        self.assertEqual((done["voiceError"], done["segments"]), ("", 2))
        self.assertEqual(engine.spoken, ["Voici un exemple clair.", "Et la suite arrive ensuite."])
        self.assertNotIn("…", engine.asked)  # no letter, no digit: never asked

    def test_closing_the_turn_stops_the_model_and_the_voice(self):
        engine = FakeEngine(delay=0.05)
        self.manager.engine = lambda config=None: (engine, "voix")
        state = {}

        def start_reply(text, cancel):
            state["cancel"] = cancel
            for index in range(200):
                if cancel.is_set():
                    state["stopped_at"] = index
                    return
                yield "delta", {"text": f"Phrase numéro {index}. "}
                time.sleep(0.01)
            yield "done", {}

        turn = self.manager.turn(start_reply, audio=wav_bytes())
        for kind, _ in turn:
            if kind == "segment":
                break
        turn.close()
        deadline = time.time() + 3
        while "stopped_at" not in state and time.time() < deadline:
            time.sleep(0.02)
        self.assertTrue(state["cancel"].is_set())
        self.assertLess(state.get("stopped_at", 999), 200)
        spoken = len(engine.spoken)
        time.sleep(0.3)
        self.assertLessEqual(len(engine.spoken), spoken + 1)

    def test_a_turn_that_fails_does_not_wait_for_the_sentence_being_said(self):
        asked, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)

        def stuck(text, attempt):
            asked.set()
            release.wait(20)

        def start_reply(text, cancel):
            yield "delta", {"text": "Une première phrase. "}
            asked.wait(20)
            raise voice.VoiceError("Le modèle ne répond plus.", 504)

        self.manager.engine = lambda config=None: (FakeEngine(behave=stuck), "voix")
        begin = time.monotonic()
        events = list(self.manager.turn(start_reply, text="Salut"))
        self.assertLess(time.monotonic() - begin, 10)
        self.assertEqual(events[-1], ("error", {"message": "Le modèle ne répond plus.", "status": 504}))

    def test_phrases_are_said_once_in_the_chosen_voice_and_kept(self):
        engine = FakeEngine()
        self.manager.engine = lambda config=None: (engine, "voix")
        first = self.manager.phrases("Camille")
        self.assertEqual([item["text"] for item in first["greetings"]][0], "Oui, Camille ?")
        self.assertEqual(len(first["fillers"]), len(voice.FILLERS))
        count = len(engine.spoken)
        self.manager.phrases("Camille")
        self.assertEqual(len(engine.spoken), count)
        self.assertEqual(self.manager.phrases("")["greetings"][0]["text"], "Oui ?")
        # Another ElevenLabs model of the same voice does not say them the same way.
        count = len(engine.spoken)
        engine.model = "eleven_multilingual_v2"
        self.manager.phrases("")
        self.assertEqual(len(engine.spoken), count + len(voice.GREETINGS) + len(voice.FILLERS))

    def test_a_failed_greeting_stops_the_other_syntheses(self):
        lock, started = threading.Lock(), []

        class Failing(FakeEngine):
            def speak(self, text, voice_name=None):
                with lock:
                    started.append(text)
                    first = len(started) == 1
                if first:
                    raise voice.VoiceError("Voix en panne.")
                time.sleep(0.3)
                return b"RIFF" + text.encode("utf-8"), "audio/wav"

        self.manager.engine = lambda config=None: (Failing(), "voix")
        begin = time.monotonic()
        self.assertEqual(self.manager.phrases("Camille"), {"greetings": [], "fillers": []})
        self.assertLess(time.monotonic() - begin, 0.25)  # nothing is waited for
        count = len(started)
        self.assertLessEqual(count, 4)
        time.sleep(0.6)
        self.assertEqual(len(started), count)  # and no other synthesis starts

    def test_local_voice_says_when_it_is_not_installed(self):
        status = self.manager.status()
        self.assertEqual((status["engine"], status["ready"], status["local"]["installed"]), ("local", False, False))
        self.assertIn("n’est pas installée", status["problem"])
        with self.assertRaises(voice.VoiceError):
            self.manager.test()


class BridgeTextTests(unittest.TestCase):
    def test_the_text_of_an_empty_piece_is_the_one_the_bridge_sends(self):
        # voice.js recognises the bridge's 400 by this text: the two must not drift apart.
        source = (Path(__file__).resolve().parent.parent / "voice_bridge.py").read_text(encoding="utf-8")
        self.assertIn(f'bad_request("{voice.NOTHING_TO_SAY}")', source)
        self.assertEqual(voice.NothingToSay().message, voice.NOTHING_TO_SAY)


class MistralAnswerTests(unittest.TestCase):
    def speak_with(self, answer):
        class Body(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        opener = mock.Mock(open=lambda request, timeout=None: Body(json.dumps(answer).encode("utf-8")))
        with mock.patch.object(voice, "_OPENER", opener):
            return voice.MistralVoice("clef-pas-reelle", "voice_589").speak("Salut")

    def test_a_base64_with_too_much_padding_is_refused_the_same_on_every_python(self):
        # Python 3.8 and 3.9 decode "QUJD=" to three bytes; 3.13 and browser/voice.js refuse it.
        for audio_data in ("QUJD=", "QQ==QQ==", "=QQ=", "é", " " + base64.b64encode(b"RIFF" + bytes(60)).decode(), None, 5):
            with self.subTest(audio_data=audio_data):
                with self.assertRaises(voice.VoiceError) as caught:
                    self.speak_with({"audio_data": audio_data})
                self.assertEqual(caught.exception.message, "Réponse de synthèse Voxtral illisible.")
        sound = b"RIFF" + bytes(60)
        self.assertEqual(self.speak_with({"audio_data": base64.b64encode(sound).decode()}), (sound, "audio/wav"))
        with self.assertRaises(voice.VoiceError) as caught:
            self.speak_with({"audio_data": "QUJD"})  # well formed, but not a WAV
        self.assertEqual(caught.exception.message, "Audio Voxtral invalide.")


class ServiceTests(unittest.TestCase):
    """The API services: where the key goes, and what is said of their errors."""

    def serve(self, answer):
        """A service of this computer; returns its address and the headers of the requests it gets."""
        seen = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                seen.append({name.lower(): value for name, value in self.headers.items()})
                answer(self)

            do_POST = do_GET

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_address[1]}", seen

    def error(self, work):
        with self.assertRaises(voice.VoiceError) as caught:
            work()
        return caught.exception

    def test_a_key_never_follows_a_redirection(self):
        def welcome(request):
            request.send_response(200)
            request.end_headers()
            request.wfile.write(b'{"voices": [], "text": "x"}')

        elsewhere, received = self.serve(welcome)
        for status in (301, 302, 303, 307, 308):
            def leave(request, status=status):
                request.send_response(status)
                request.send_header("Location", elsewhere + "/collecte")
                request.end_headers()

            service, seen = self.serve(leave)
            with mock.patch.multiple(voice, MISTRAL_API=service, ELEVEN_API=service), self.subTest(status=status):
                for work in (lambda: voice.ElevenLabsVoice("clef-fictive", "v", "m").voices(),
                             lambda: voice.MistralVoice("clef-fictive", "v").transcribe(wav_bytes(0.1))):
                    error = self.error(work)
                    self.assertEqual(error.code, "redirect")
                    self.assertIn("ne suit pas pour protéger ta clé", error.message)
                self.assertIn("clef-fictive", (seen[0].get("xi-api-key"), seen[-1]["authorization"].split()[-1]))
        self.assertEqual(received, [])  # nobody else was asked anything

    def refused(self, status, body=b""):
        opener = mock.Mock(open=mock.Mock(side_effect=lambda request, timeout: (_ for _ in ()).throw(
            urllib.error.HTTPError(request.full_url, status, "x", None, io.BytesIO(body)))))
        with mock.patch.object(voice, "_OPENER", opener):
            error = self.error(voice.ElevenLabsVoice("clef-fictive", "v", "m").voices)
        self.assertNotIn("SECRET", error.message)
        return error, opener.open.call_count

    def test_a_refusal_says_its_real_cause(self):
        def body(**detail):
            return json.dumps({"detail": {"message": "SECRET", **detail}}).encode()

        for status, content, code, words, tries in (
                (401, b'{"detail": "Invalid API Key"}', "auth", "Clé refusée par ElevenLabs", 1),
                (401, body(status="invalid_api_key"), "auth", "Clé refusée par ElevenLabs", 1),
                (401, body(status="quota_exceeded"), "credit", "Crédit épuisé chez ElevenLabs", 1),
                (401, body(code="unauthorized", status="missing_permissions"), "forbidden", "Accès refusé par ElevenLabs", 1),
                (401, b"[1]", "auth", "Clé refusée par ElevenLabs", 1),
                (402, body(code="insufficient_credits"), "credit", "Crédit épuisé chez ElevenLabs", 1),
                (403, body(code="subscription_required"), "forbidden", "Accès refusé par ElevenLabs", 1),
                (429, b"", "rate", "Limite ou crédit atteint chez ElevenLabs", 2),
                (500, b"", "upstream", "ElevenLabs a répondu par une erreur 500", 2)):  # the older address is tried too
            with self.subTest(status=status, content=content):
                error, asked = self.refused(status, content)
                self.assertEqual((error.code, asked), (code, tries))
                self.assertIn(words, error.message)

    def test_a_service_out_of_reach_says_why(self):
        with socket.socket() as closed:
            closed.bind(("127.0.0.1", 0))
            address = f"http://127.0.0.1:{closed.getsockname()[1]}"
            with mock.patch.object(voice, "MISTRAL_API", address):
                error = self.error(lambda: voice.MistralVoice("clef-fictive", "v").speak("Salut"))
        self.assertEqual((error.status, error.code, error.message), (503, "unreachable", "Mistral est injoignable (connexion refusée)."))
        release = threading.Event()
        self.addCleanup(release.set)
        address, _seen = self.serve(lambda request: release.wait(20))
        with self.assertRaises(voice.VoiceError) as caught:
            voice._send(voice.urllib.request.Request(address), 0.2, 100, "Mistral")
        self.assertEqual(caught.exception.message, "Mistral est injoignable (délai dépassé).")
        error = self.error(lambda: voice.MistralVoice("clef “fictive”", "v").speak("Salut"))
        self.assertEqual((error.code, error.message.split(" ")[0]), ("auth", "Clé illisible pour Mistral"))


QUIET_WORKER = """
import json, sys
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    if request["op"] == "tts" and request["text"] == "...":
        print(json.dumps({"ok": False, "error": "empty_synthesis"}), flush=True)
    elif request["op"] == "tts":
        open(request["path"], "wb").write(b"RIFF" + bytes(60))
        print(json.dumps({"ok": True}), flush=True)
    else:
        print(json.dumps({"ok": True}), flush=True)
"""


# Says which request it answers; « lent » waits for the file `go`, `start` keeps it from being ready.
SLOW_WORKER = """
import json, os, sys, time
folder = os.path.dirname(os.path.abspath(__file__))
def wait(name):
    while os.path.exists(os.path.join(folder, name)): time.sleep(0.01)
wait("start")
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    if request["text"] == "lent": wait("busy")
    try:
        open(request["path"], "wb").write(b"RIFF" + request["text"].encode("utf-8"))
        print(json.dumps({"ok": True}), flush=True)
    except OSError:
        print(json.dumps({"ok": False, "error": "failed"}), flush=True)
"""


def is_running(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


class LocalWorkerTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        (self.root / "voix.onnx").write_bytes(b"x")
        (self.root / "whisper").mkdir()
        manifest = {"python": sys.executable, "piper": {"file": "voix.onnx", "voice": "fr"},
                    "whisper": {"root": "whisper", "model": "small"}}
        (self.root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        self.manager = voice.VoiceManager(Settings(self.root / "config"), self.root)

    def tearDown(self):
        self.manager.close()
        self.directory.cleanup()

    def worker(self, source):
        path = self.root / "worker.py"
        path.write_text(source, encoding="utf-8")
        self.manager.local.worker = path

    def test_a_worker_that_does_not_start_says_why_and_is_not_ready(self):
        self.worker("import sys\nsys.stderr.write(\"Traceback...\\nModuleNotFoundError: No module named 'numpy'\\n\")\nsys.exit(1)\n")
        self.assertTrue(self.manager.status()["ready"])  # the files are there: nothing says otherwise yet
        with self.assertRaises(voice.VoiceError) as caught:
            self.manager.local.speak("Bonjour.")
        self.assertEqual(caught.exception.status, 503)
        self.assertIn("ModuleNotFoundError: No module named 'numpy'", caught.exception.message)
        self.assertIn("relance son installation", caught.exception.message)
        status = self.manager.status()
        self.assertFalse(status["ready"])
        self.assertEqual(status["problem"], caught.exception.message)
        # The next try starts the worker again; once it answers, the voice is ready again.
        self.worker(QUIET_WORKER)
        self.assertEqual(self.manager.local.speak("Bonjour.")[1], "audio/wav")
        self.assertEqual((self.manager.status()["ready"], self.manager.local.start_error), (True, ""))

    def test_a_worker_that_is_not_ready_or_not_launchable_is_a_failed_start(self):
        self.worker("import json\nprint(json.dumps({\"ready\": False}), flush=True)\nimport time\ntime.sleep(5)\n")
        with self.assertRaises(voice.VoiceError) as caught:
            self.manager.local.speak("Bonjour.")
        self.assertIn("n’a pas démarré (réponse inattendue)", caught.exception.message)
        self.assertFalse(self.manager.status()["ready"])
        (self.root / "manifest.json").write_text(json.dumps({"python": str(self.root / "absent-python"),
                                                             "piper": {"file": "voix.onnx"}, "whisper": {"root": "whisper"}}))
        (self.root / "absent-python").write_bytes(b"")  # a file that cannot be run
        with self.assertRaises(voice.VoiceError) as caught:
            self.manager.local.speak("Bonjour.")
        self.assertIn("n’a pas démarré", caught.exception.message)

    def test_what_a_library_prints_is_not_a_reply(self):
        noisy = QUIET_WORKER.replace("import json, sys", "import json, sys\nprint('chargement…\\n12', flush=True)")
        self.worker(noisy.replace("    request =", "    print('[warning]', flush=True)\n    request ="))
        self.assertEqual(self.manager.local.speak("Bonjour.")[1], "audio/wav")
        with self.assertRaises(voice.NothingToSay):
            self.manager.local.speak("...")

    def give_up(self, text, **seconds):
        """The error of speak(text) when the worker is given only so many seconds."""
        with mock.patch.multiple(voice, **seconds), self.assertRaises(voice.VoiceError) as caught:
            self.manager.local.speak(text)
        self.assertEqual(caught.exception.status, 504)
        return caught.exception.message

    @unittest.skipUnless(os.name == "posix", "signals")
    def test_a_slow_reply_leaves_the_worker_there_and_is_not_taken_for_the_next_one(self):
        self.worker(SLOW_WORKER)
        local, busy = self.manager.local, self.root / "busy"
        self.assertEqual(local.speak("un")[0], b"RIFFun")
        pid = local.process.pid
        busy.touch()
        self.assertEqual(self.give_up("lent", REQUEST_SECONDS=0.2), "La voix locale ne répond pas.")
        self.assertTrue(is_running(pid))  # its models stay loaded
        busy.unlink()
        self.assertEqual(local.speak("deux")[0], b"RIFFdeux")  # not the reply to « lent », which comes first
        self.assertEqual(local.process.pid, pid)
        # One that says nothing more is replaced, by the request that finds out.
        busy.touch()
        self.give_up("lent", REQUEST_SECONDS=0.2)
        with mock.patch.object(voice, "LATE_SECONDS", 0.2):
            self.assertEqual(local.speak("trois")[0], b"RIFFtrois")
        self.assertNotEqual(local.process.pid, pid)
        self.assertFalse(is_running(pid))

    @unittest.skipUnless(os.name == "posix", "signals")
    def test_a_worker_too_slow_to_start_is_stopped_and_the_next_request_starts_another(self):
        self.worker(SLOW_WORKER)
        local, loading, started = self.manager.local, self.root / "start", []
        loading.touch()
        popen = voice.subprocess.Popen
        with mock.patch.object(voice.subprocess, "Popen",
                               lambda *args, **options: started.append(popen(*args, **options)) or started[-1]):
            self.assertIn("trop de temps à démarrer", self.give_up("un", START_SECONDS=0.2))
        self.assertIsNone(local.process)
        self.assertFalse(is_running(started[0].pid))
        self.assertTrue(self.manager.status()["ready"])  # slow, not broken: nothing asks to install it again
        loading.unlink()
        self.assertEqual(local.speak("deux")[0], b"RIFFdeux")

    @unittest.skipUnless(os.name == "posix", "signals")
    def test_closing_the_server_ends_what_waits_and_starts_no_worker(self):
        self.worker(SLOW_WORKER)
        local, busy, errors, started = self.manager.local, self.root / "busy", [], []
        self.assertEqual(local.speak("un")[0], b"RIFFun")
        busy.touch()

        def ask(text):
            try:
                local.speak(text)
            except voice.VoiceError as error:
                errors.append(error.status)

        threads = [threading.Thread(target=ask, args=(text,)) for text in ("lent", "deux")]
        for waiting, thread in enumerate(threads, 1):  # the second one finds the worker busy with the first
            thread.start()
            deadline = time.monotonic() + 10
            while not (len(local.folders) == waiting and local.lock.locked()) and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(len(local.folders), waiting)
        with mock.patch.object(voice.subprocess, "Popen", lambda *args, **options: started.append(args)):
            local.close()
            self.assertEqual(local.folders & set(map(str, Path(tempfile.gettempdir()).glob("kenobi-voix-*"))), set())
            for thread in threads:
                thread.join(5)
            ask("trois")
        self.assertEqual((errors, started, local.folders), ([503] * 3, [], set()))

    def test_only_sounds_left_behind_are_removed(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(tempfile, "tempdir", folder):
            for name, age in (("kenobi-voix-old", 7200), ("kenobi-voix-new", 5), ("something-else", 7200)):
                path = Path(folder) / name
                path.mkdir()
                (path / "phrase.wav").write_bytes(b"RIFF")
                os.utime(path, (time.time() - age,) * 2)
            voice.remove_old_sounds()
            self.assertEqual(sorted(os.listdir(folder)), ["kenobi-voix-new", "something-else"])

    def test_the_worker_gets_a_header_that_every_python_reads(self):
        # Its Python may be older than 3.12, which refuses the extensible header that check_wav() accepts.
        self.worker("""
import json, sys
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    header = open(json.loads(line)["path"], "rb").read()[:22]
    print(json.dumps({"ok": True, "text": header[20:].hex()}), flush=True)
""")
        pcm = b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x008\x9bq"
        for recording in (extensible_wav(pcm), wav_bytes(0.1)):
            voice.check_wav(recording)
            self.assertEqual(self.manager.local.transcribe(recording), "0100")  # WAVE_FORMAT_PCM

    def test_a_text_without_sound_is_nothing_to_say_not_a_failure(self):
        self.worker(QUIET_WORKER)
        with self.assertRaises(voice.NothingToSay) as caught:
            self.manager.local.speak("...")
        self.assertEqual((caught.exception.status, caught.exception.message), (400, "Rien à dire dans ce texte."))
        self.assertEqual(self.manager.local.speak("Bonjour.")[1], "audio/wav")  # the worker is still there


# Stands for scripts/installer_voix.py: says a step, then what `end` asks for. « stuck » leaves a child behind it (pip).
FAKE_INSTALLER = """
import json, os, subprocess, sys, time
folder = os.path.dirname(os.path.abspath(__file__))
def say(step, label, percent): print(json.dumps({"step": step, "label": label, "percent": percent}), flush=True)
end = open(os.path.join(folder, "end")).read()
print("pas du JSON", flush=True)
say("pip", "Installation de Piper et de Whisper", 10)
if end == "error":
    say("error", "Le disque est plein.", None)
if end == "stuck":
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    with open(os.path.join(folder, "pids.part"), "w") as out: out.write(f"{os.getpid()} {child.pid}")
    os.replace(os.path.join(folder, "pids.part"), os.path.join(folder, "pids"))
    count = 0
    while not os.path.exists(os.path.join(folder, "quiet")):
        count += 1
        say("pip", f"Installation de Piper et de Whisper ({count})", 10)
        time.sleep(0.02)
    time.sleep(60)
sys.exit(0 if end == "done" else 1)
"""


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "installer.py").write_text(FAKE_INSTALLER, encoding="utf-8")
        self.local = voice.LocalVoice(self.root / "voix", self.root / "installer.py")
        self.addCleanup(self.local.close)

    def wait_for(self, condition):
        deadline = time.monotonic() + 20
        while not condition():
            self.assertLess(time.monotonic(), deadline, self.local.status())
            time.sleep(0.01)

    def install(self, end):
        """The status once the installation is over."""
        (self.root / "end").write_text(end)
        self.local.install()
        self.wait_for(lambda: not self.local.status()["installing"])
        return self.local.status()

    def start_stuck_installation(self):
        """The process of an installer that will not end, and the one it started."""
        (self.root / "end").write_text("stuck")
        self.local.install()
        self.wait_for((self.root / "pids").exists)
        return [int(pid) for pid in (self.root / "pids").read_text().split()]

    def test_an_installation_says_its_steps_and_how_it_ended(self):
        status = self.install("done")
        self.assertEqual((status["error"], status["step"], status["percent"]), ("", "done", 100))
        self.assertEqual(self.install("error")["error"], "Le disque est plein.")
        status = self.install("nothing")
        self.assertEqual((status["error"], status["stepLabel"]),
                         ("L’installation de la voix locale s’est arrêtée avant la fin.", "Installation de Piper et de Whisper"))

    def test_an_unexpected_failure_does_not_leave_the_installation_running(self):
        failures = []
        with mock.patch.object(voice.subprocess, "Popen", side_effect=RuntimeError("bug")), \
                mock.patch.object(threading, "excepthook", failures.append):
            status = self.install("done")
        self.assertEqual([failure.exc_type for failure in failures], [RuntimeError])  # told, not hidden
        self.assertIn("arrêtée avant la fin", status["error"])
        self.assertEqual(self.install("done")["error"], "")  # and it can be tried again

    @unittest.skipUnless(os.name == "posix", "process groups")
    def test_a_stuck_installation_is_given_up_with_what_it_started(self):
        pids = self.start_stuck_installation()
        with mock.patch.object(voice, "INSTALL_SILENCE", 0.2):
            label = self.local.status()["stepLabel"]
            self.wait_for(lambda: self.local.status()["stepLabel"] != label)  # the next wait has the short limit
            (self.root / "quiet").touch()
            self.wait_for(lambda: not self.local.status()["installing"])
        self.assertIn("n’avance plus", self.local.status()["error"])
        self.wait_for(lambda: not any(map(is_running, pids)))

    @unittest.skipUnless(os.name == "posix", "process groups")
    def test_closing_the_server_ends_the_installation(self):
        pids = self.start_stuck_installation()
        with self.assertRaises(voice.VoiceError) as caught:
            self.local.speak("Bonjour.")  # no worker starts in the middle of it
        self.assertEqual(caught.exception.message, "La voix locale s’installe : encore un instant.")
        self.local.close()
        self.wait_for(lambda: not any(map(is_running, pids)))
        self.wait_for(lambda: not self.local.status()["installing"])


# ── scripts/installer_voix.py ───────────────────────────────────────────────

def load_installer():
    spec = importlib.util.spec_from_file_location("installer_voix", ROOT / "scripts" / "installer_voix.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def sha256_of(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def git_of(data):
    return "git:" + hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


class FakeResponse:
    """What urlopen returns: Content-Length, then pieces, then `error` (or the end)."""

    def __init__(self, pieces, error=None):
        self.pieces, self.error = list(pieces), error
        self.headers = {}

    def __enter__(self):
        return self

    def __exit__(self, *exception):
        return False

    def read(self, size):
        if self.pieces:
            return self.pieces.pop(0)
        if self.error:
            raise self.error
        return b""


class InstallerCase(unittest.TestCase):
    def setUp(self):
        self.installer = load_installer()
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name) / "voice"
        self.report = types.SimpleNamespace(step=lambda *arguments, **options: None)

    def main(self, *arguments):
        """The installer's command line: (exit code, the JSON lines it wrote)."""
        written = io.StringIO()
        with contextlib.redirect_stdout(written):
            code = self.installer.main(["--json", "--dir", str(self.root), *arguments])
        return code, [json.loads(line) for line in written.getvalue().splitlines()]


class InstallerVerifyTests(InstallerCase):
    def test_verifying_without_an_installation_says_it_is_not_installed(self):
        code, lines = self.main("--verifier")
        self.assertEqual(code, 1)
        self.assertEqual(lines, [{"step": "error", "label": "La voix locale n’est pas installée : lance l’installation.",
                                  "percent": None}])

    def test_verifying_with_an_unreadable_manifest_says_so(self):
        self.root.mkdir(parents=True)
        for content in ("{pas du json", "{}", '{"python": "x"}', "[]"):
            with self.subTest(content=content):
                (self.root / "manifest.json").write_text(content, encoding="utf-8")
                code, lines = self.main("--verifier")
                self.assertEqual(code, 1)
                self.assertIn("manifest.json de la voix est illisible", lines[-1]["label"])

    def test_a_voice_that_never_answers_is_stopped_with_a_message(self):
        pids = Path(self.folder.name) / "pid"
        worker_root = Path(self.folder.name) / "project"
        worker_root.mkdir()
        (worker_root / "voice_worker.py").write_text(
            "import os, time\nopen(os.environ['FAKE_WORKER_PID'], 'w').write(str(os.getpid()))\ntime.sleep(60)\n",
            encoding="utf-8")
        self.root.mkdir(parents=True)
        with mock.patch.object(self.installer, "PROJECT_ROOT", worker_root), \
                mock.patch.object(self.installer, "SMOKE_SECONDS", 1), \
                mock.patch.dict(os.environ, {"FAKE_WORKER_PID": str(pids)}):
            begin = time.monotonic()
            with self.assertRaises(self.installer.Failure) as caught:
                self.installer.smoke_test(Path(sys.executable), self.root, "small")
        self.assertLess(time.monotonic() - begin, 8)
        self.assertIn("ne répond pas", str(caught.exception))
        if os.name == "posix":
            with self.assertRaises(ProcessLookupError):
                os.kill(int(pids.read_text()), 0)  # the process is gone, not left sleeping


class InstallerFetchTests(InstallerCase):
    DATA = b"voix " * 400

    def setUp(self):
        super().setUp()
        self.target = Path(self.folder.name) / "voix.onnx"
        self.part = self.target.with_name("voix.onnx.part")

    def download(self, response, size=None, digest=None):
        with mock.patch.object(self.installer.urllib.request, "urlopen", return_value=response):
            self.installer.download("https://example.test/voix.onnx", self.target,
                                    len(self.DATA) if size is None else size, digest or sha256_of(self.DATA),
                                    self.report, "Voix", 48, 60)

    def test_the_file_appears_once_complete_and_checked(self):
        self.download(FakeResponse([self.DATA[:700], self.DATA[700:]]))
        self.assertEqual(self.target.read_bytes(), self.DATA)
        self.assertFalse(self.part.exists())

    def test_a_disk_error_stays_a_disk_error_and_leaves_no_half_file(self):
        with mock.patch.object(self.installer.os, "replace", side_effect=OSError(errno.ENOSPC, "No space left")), \
                self.assertRaises(OSError) as caught:
            self.download(FakeResponse([self.DATA]))
        self.assertEqual(caught.exception.errno, errno.ENOSPC)
        self.assertFalse(self.part.exists())

    @unittest.skipUnless(os.path.exists("/dev/full"), "no /dev/full")
    def test_a_disk_filling_up_while_writing_says_the_disk_is_full(self):
        os.symlink("/dev/full", self.part)
        with self.assertRaises(OSError) as caught:
            self.download(FakeResponse([self.DATA]))
        self.assertEqual(caught.exception.errno, errno.ENOSPC)
        self.assertFalse(os.path.lexists(self.part))
        with mock.patch.object(self.installer, "download", side_effect=OSError(errno.ENOSPC, "No space left")), \
                mock.patch.object(self.installer, "create_venv", lambda root, report: root / "venv" / "bin" / "python"), \
                mock.patch.object(self.installer, "install_packages", lambda *arguments: None):
            if sys.version_info < (3, 10):
                self.skipTest("installing the local voice requires Python 3.10+")
            code, lines = self.main()
        self.assertEqual(code, 1)
        self.assertEqual(lines[-1], {"step": "error", "percent": None,
                                     "label": "Le disque est plein : libère de la place, puis relance l’installation."})

    def test_a_network_error_is_a_failure_and_ctrl_c_leaves_no_half_file(self):
        with mock.patch.object(self.installer.urllib.request, "urlopen", side_effect=OSError("unreachable")), \
                self.assertRaises(self.installer.Failure) as caught:
            self.installer.download("https://example.test/voix.onnx", self.target, 10, sha256_of(b""), self.report,
                                    "V", 0, 1)
        self.assertIn("Téléchargement impossible : https://example.test/voix.onnx", str(caught.exception))
        with self.assertRaises(KeyboardInterrupt):
            self.download(FakeResponse([self.DATA[:100]], error=KeyboardInterrupt()))
        with self.assertRaises(self.installer.Failure):
            self.download(FakeResponse([self.DATA[:100]], error=ConnectionResetError()))
        self.assertFalse(self.part.exists())
        self.assertFalse(self.target.exists())

    def test_a_file_that_is_not_the_pinned_one_is_refused_and_not_kept(self):
        wrong = b"autre " * 200 + b"x" * (len(self.DATA) - 1200)
        for pieces, words in (([wrong], "empreinte"), ([self.DATA, b"plus"], "empreinte"),
                              ([self.DATA[:-1]], "incomplet")):
            with self.subTest(words=words, size=sum(map(len, pieces))), \
                    self.assertRaises(self.installer.Failure) as caught:
                self.download(FakeResponse(pieces))
            self.assertIn(words, str(caught.exception))
            self.assertFalse(self.part.exists())
            self.assertFalse(self.target.exists())

    def test_a_checked_file_is_kept_and_any_other_is_downloaded_again(self):
        self.target.write_bytes(self.DATA)
        with mock.patch.object(self.installer.urllib.request, "urlopen", side_effect=AssertionError("again")):
            self.download(FakeResponse([]))
        self.target.write_bytes(b"x" * len(self.DATA))
        self.download(FakeResponse([self.DATA]))
        self.assertEqual(self.target.read_bytes(), self.DATA)


class InstallerEnvironmentTests(InstallerCase):
    def setUp(self):
        super().setUp()
        self.root.mkdir(parents=True)
        self.venv = self.root / "venv"
        self.python = self.installer.venv_python(self.root)
        self.calls = []

    def leave_venv(self):
        self.python.parent.mkdir(parents=True, exist_ok=True)
        self.python.write_text("")
        (self.venv / "pyvenv.cfg").write_text("home = /usr/bin\n", encoding="utf-8")

    def runner(self, *outcomes):
        outcomes = list(outcomes)

        def run(arguments, failure, timeout=3600):
            self.calls.append([str(item) for item in arguments])
            self.leave_venv()
            if not outcomes.pop(0):
                raise self.installer.Failure(failure)

        return run

    def create(self, run, uv=None, pip=False):
        with mock.patch.object(self.installer, "run", run), \
                mock.patch.object(self.installer.shutil, "which", return_value=uv), \
                mock.patch.object(self.installer, "_has_pip", return_value=pip):
            return self.installer.create_venv(self.root, self.report)

    def test_a_failed_creation_leaves_no_partial_venv_and_the_next_run_starts_again(self):
        with self.assertRaises(self.installer.Failure) as caught:
            self.create(self.runner(False))
        self.assertIn("python3-venv", str(caught.exception))
        self.assertFalse(self.venv.exists())
        with self.assertRaises(self.installer.Failure):
            self.create(self.runner(False, False), uv="/usr/bin/uv")
        self.assertFalse(self.venv.exists())
        self.assertEqual(self.create(self.runner(True)), self.python)

    def test_a_venv_left_without_pip_is_made_again_unless_uv_can_fill_it(self):
        self.leave_venv()
        (self.venv / "leftover.txt").write_text("x")
        self.calls.clear()
        self.assertEqual(self.create(self.runner(), uv="/usr/bin/uv"), self.python)  # uv installs without pip
        self.assertEqual(self.create(self.runner(), pip=True), self.python)
        self.assertEqual(self.calls, [])
        self.assertEqual(self.create(self.runner(True)), self.python)  # neither: not ready
        self.assertEqual(len(self.calls), 1)
        self.assertFalse((self.venv / "leftover.txt").exists())

    def test_a_folder_named_venv_that_is_not_ours_is_never_deleted(self):
        for uv, outcomes in ((None, (False,)), ("/usr/bin/uv", (False, False))):
            with self.subTest(uv=uv):
                shutil.rmtree(self.venv, ignore_errors=True)
                self.venv.mkdir()
                (self.venv / "notes.txt").write_text("à moi")
                with self.assertRaises(self.installer.Failure):
                    self.create(self.runner(*outcomes), uv=uv)
                self.assertEqual((self.venv / "notes.txt").read_text(), "à moi")

    def test_the_named_packages_go_through_hashes_then_their_dependencies_are_resolved(self):
        calls, requirements = [], []

        def run(arguments, failure, timeout=3600):
            calls.append([str(item) for item in arguments])
            if "-r" in arguments:
                requirements.append(Path(arguments[arguments.index("-r") + 1]).read_text(encoding="utf-8"))

        for uv, pip, start in ((None, True, ["/p", "-m", "pip", "install", "--disable-pip-version-check"]),
                               ("/usr/bin/uv", False, ["/usr/bin/uv", "pip", "install", "--python", "/p"])):
            with self.subTest(uv=uv):
                del calls[:], requirements[:]
                with mock.patch.object(self.installer, "run", run), \
                        mock.patch.object(self.installer.shutil, "which", return_value=uv), \
                        mock.patch.object(self.installer, "_has_pip", return_value=pip):
                    self.installer.install_packages(Path("/p"), self.report)
                self.assertEqual([call[:len(start)] for call in calls], [start, start])
                self.assertIn("--require-hashes", calls[0])
                self.assertIn("--no-deps", calls[0])
                self.assertEqual(calls[1][len(start):], list(self.installer.PACKAGES))
                self.assertEqual(requirements, [self.installer._requirements()])
        self.assertEqual(set(self.installer.PACKAGE_HASHES), set(self.installer.PACKAGES))
        for line, package in zip(requirements[0].splitlines(), self.installer.PACKAGES):
            self.assertTrue(line.startswith(package + " --hash=sha256:"))

    def test_neither_pip_nor_uv_is_said(self):
        with mock.patch.object(self.installer.shutil, "which", return_value=None), \
                mock.patch.object(self.installer, "_has_pip", return_value=False), \
                self.assertRaises(self.installer.Failure) as caught:
            self.installer.install_packages(Path("/p"), self.report)
        self.assertIn("Ni pip ni uv", str(caught.exception))


class InstallerWhisperTests(InstallerCase):
    FILES = {"config.json": b'{"a": 1}', "model.bin": b"M" * 5000, "vocabulary.txt": b"mot\n" * 50}
    REVISION = "b" * 40

    def setUp(self):
        super().setUp()
        self.model = self.root / "models" / "whisper" / "models--Systran--faster-whisper-small"
        self.snapshot = self.model / "snapshots" / self.REVISION
        self.snapshot.mkdir(parents=True)
        files = (("config.json", git_of), ("model.bin", sha256_of), ("vocabulary.txt", git_of))
        patch = {"small": tuple((name, len(self.FILES[name]), fingerprint(self.FILES[name])) for name, fingerprint
                                in files)}
        for patcher in (mock.patch.dict(self.installer.WHISPER_FILES, patch),
                        mock.patch.dict(self.installer.WHISPER_REVISIONS, {"small": self.REVISION})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def write(self, **changes):
        for name, content in dict(self.FILES, **changes).items():
            (self.snapshot / name).write_bytes(content)

    def test_checked_files_make_that_revision_the_one_the_voice_loads(self):
        self.write()
        self.installer.verify_whisper(self.root, "small")
        self.assertEqual((self.model / "refs" / "main").read_text(), self.REVISION)

    def test_a_file_that_differs_or_is_missing_removes_the_whole_model(self):
        self.write(**{"model.bin": b"X" * 5000})
        with self.assertRaises(self.installer.Failure) as caught:
            self.installer.verify_whisper(self.root, "small")
        self.assertIn("empreintes", str(caught.exception))
        self.assertFalse(self.model.exists())
        with self.assertRaises(self.installer.Failure) as caught:
            self.installer.verify_whisper(self.root, "small")
        self.assertIn("introuvable", str(caught.exception))

    def test_the_model_is_downloaded_at_its_fixed_revision_then_checked(self):
        calls = []
        with mock.patch.object(self.installer, "run", lambda arguments, failure, timeout=3600: calls.append(arguments)), \
                mock.patch.object(self.installer, "verify_whisper") as verified:
            self.installer.download_whisper(Path("/voix/python"), self.root, "small", self.report)
        self.assertEqual(calls[0][3:], ["small", str(self.root / "models" / "whisper"), self.REVISION])
        self.assertIn("revision=sys.argv[3]", calls[0][2])
        verified.assert_called_once_with(self.root, "small")


if __name__ == "__main__":
    unittest.main()
