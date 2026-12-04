import base64
import io
import json
import struct
import sys
import tempfile
import threading
import time
import unittest
import wave
from pathlib import Path
from unittest import mock

import speech_text
import voice
from settings import Settings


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
        self.assertIn("n'est pas installée", status["problem"])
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
            return voice.MistralVoice("clé-pas-réelle", "voice_589").speak("Salut")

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

    def test_a_text_without_sound_is_nothing_to_say_not_a_failure(self):
        self.worker(QUIET_WORKER)
        with self.assertRaises(voice.NothingToSay) as caught:
            self.manager.local.speak("...")
        self.assertEqual((caught.exception.status, caught.exception.message), (400, "Rien à dire dans ce texte."))
        self.assertEqual(self.manager.local.speak("Bonjour.")[1], "audio/wav")  # the worker is still there


if __name__ == "__main__":
    unittest.main()
