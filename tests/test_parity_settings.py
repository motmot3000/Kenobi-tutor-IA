"""browser/backend.js validates settings like settings.py: same addresses, keys, names, same answers to a patch.

Both versions refuse or accept the same inputs, with the same message. One rule differs on purpose: the server calls
the model itself and accepts plain HTTP towards its owner's network, the page only towards this computer. The two are
compared with the rule of the page (`local_network=False`). No network, no browser.
"""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_parity_settings
    from tests import hermetic  # noqa: F401

import settings as settings_module
from settings import Settings, SettingsError

try:
    from parity_helper import NODE, JsError, js, js_many
except ImportError:  # run as tests.test_parity_settings
    from tests.parity_helper import NODE, JsError, js, js_many

HARNESS = "test:settings_harness"

ADDRESSES = [
    "", "   ", "/", "///", "http://127.0.0.1:11434/v1", "http://127.0.0.1:11434/v1/", "HTTP://LocalHost:8080/v1",
    "http://localhost", "http://localhost.", "http://127.0.0.2/v1", "http://[::1]:11434/v1", "http://0.0.0.0:1/v1",
    "http://192.168.1.20:11434/v1", "http://api.exemple.test/v1", "http://169.254.169.254/latest/meta-data",
    "http://127.0.0.1.evil.test/v1", "http://127.0.0.1@evil.test/v1", "http://localhost:80@evil.test/v1",
    "https://api.mistral.ai/v1", "https://api.exemple.test:8443/v1/", "HTTPS://Api.Exemple.Test/V1",
    "https://[2001:db8::1]:8443/v1", "https://passerelle_1/v1", "https://a-b.c.d/v1", "https://xn--exmple-cua.test/v1",
    "https://exämple.test/v1", "https://x.test/vé", "https://x.test/v1 beta", "https://x.test\\v1", "https://x.test/%20",
    "http://[::1/v1", "http://127.0.0.1:abc/v1", "http://127.0.0.1:99999/v1", "http://127.0.0.1:65535/v1",
    "http://127.0.0.1:65536/v1", "http://127.0.0.1:0/v1", "http://127.0.0.1:/v1", "http://127.0.0.1:00080/v1",
    "http://exa mple.com/v1", "http://exa\tmple.com/v1", "http:///v1", "https:v1", "https:/v1", "ftp://x/v1", "file:///etc/passwd",
    "javascript:alert(1)", "x.test/v1", "//x.test/v1", "http://user:pass@x/v1", "http://user@x/v1", "https://@x.test/v1",
    "https://x.test/v1?a=b", "https://x.test?a=b", "https://x.test/v1#a", "https://x.test#", "https://x.test/v1?",
    "https://x.test/" + "a" * 200, "https://x.test/" + "a" * 184, "https://x.test/v1?é",
    "\ufeffhttps://x.test/v1", "https://x.test/v1\u0085", "\u00a0https://x.test/v1\u00a0", "\u3000https://x.test/v1",
    "http://api.exemple.test/v1?a=b", "http://api.exemple.test:99999/v1?a=b", "http://192.168.1.20:11434/v1#a",
    "https://x.test/v1\n", "https://\u212a.test/v1", "https://\u017f.test/v1", "ſ://x.test", "https://x.test/v1\u200b",
]

KEYS = [
    "", "  ", "sk-123", " sk-123 ", "\ufeffsk-123", "sk-123\ufeff", "sk-\ufeff123", "\u00a0sk-123\u0085", "\u0085sk-123",
    "sk 123", "sk\n123", "sk\t123", "sk\u0085123", "sk\x7f123", "sk\u200b123", "\u200bsk-123", "clé", "ключ", "😀",
    "x" * 512, "x" * 513, "\x1fsk-123\x1f", "a.b-c_d~e=", "sk-123\u2028", "\u1680sk-123", "\u3000sk-123\u3000",
]

TEXTS = [
    ("Alex", 40), ("  Alex\x00\n ", 40), ("a" * 39 + "😀", 40), ("a" * 39 + "😀😀", 40), ("😀" * 25, 40), ("😀" * 41, 40),
    ("é" * 41, 40), ("x" * 700, 600), ("😀" * 700, 600), ("a\u200d👨‍👩‍👧b" * 20, 40), ("\x01\x0b\x7ftexte\x1f", 40),
]

PATCHES = [
    {"ai": {"provider": "custom", "baseUrl": "https://passerelle.exemple.test/v1", "apiKey": " \ufeffsk-1\u0085", "model": "m"}},
    {"ai": {"provider": "ollama", "model": "petit"}},
    {"ai": {"provider": "custom", "baseUrl": "http://localhost:1234/v1/", "model": "m2"}},
    {"ai": {"model": "m3"}},
    {"ai": {"baseUrl": "https://ailleurs.test/v1"}},
    {"ai": {"baseUrl": ""}},
    {"ai": {"provider": "mistral", "model": "m4", "apiKey": "sk-m"}},
    {"ai": {"provider": "custom", "baseUrl": "http://192.168.1.20:11434/v1"}},
    {"ai": {"provider": "custom", "baseUrl": "http://[::1"}},
    {"ai": {"provider": "custom", "baseUrl": "https://x.test:abc/v1"}},
    {"ai": {"apiKey": "sk-\ufeffabc"}},
    {"ai": {"provider": "mistral", "apiKey": "clé"}},
    {"learner": {"name": "a" * 39 + "😀😀", "about": "😀" * 700}},
    {"learner": {"name": "  Alex\x00\n "}},
    "pas un objet",
]


# Settings stored by an older version, or edited by hand.
STORED = [
    {}, {"version": 0, "learner": {"name": "Alex"}}, {"version": True, "learner": {"name": "Alex"}},
    {"version": "2", "ai": {"provider": "ollama", "model": "petit"}},
    {"version": 1, "learner": None, "ai": "ollama", "voice": []}, {"learner": [], "ai": None, "voice": {"mistral": "x"}},
    {"learner": {"name": 5, "about": True, "age": 12}, "profiles": [1]},
    {"ai": {"provider": "custom", "baseUrl": 5, "model": ["m"], "reasoning": True}},
    {"ai": {"provider": "custom", "baseUrl": "https://passerelle.exemple.test/v1", "model": "m", "reasoning": "low"}},
    {"voice": {"engine": 3, "swissNumbers": 1, "fillers": 0}}, {"voice": {"engine": "gramophone", "swissNumbers": "oui", "fillers": None}},
    {"voice": {"engine": "mistral", "swissNumbers": True, "fillers": False}},
]


def python_outcome(call, *args):
    try:
        return {"value": call(*args)}
    except SettingsError as error:
        return {"error": str(error)}


def page_rule(address):
    return settings_module.normalize_base_url(address, local_network=False)


def js_outcome(answer):
    if isinstance(answer, JsError):
        return {"error": answer.message} if answer.name == "SettingsError" else {"crash": answer.message}
    return {"value": answer}


@unittest.skipUnless(NODE, "node is required for the parity tests")
class SettingsParityTests(unittest.TestCase):
    def check_same(self, python_results, js_results, inputs):
        for item, python_result, js_result in zip(inputs, python_results, js_results):
            with self.subTest(input=item):
                self.assertEqual(python_result, js_result)

    def test_api_addresses_are_judged_the_same(self):
        answers = js_many([("backend", "_internals.normalizeBaseUrl", [address]) for address in ADDRESSES])
        self.check_same([python_outcome(page_rule, address) for address in ADDRESSES],
                        [js_outcome(answer) for answer in answers], ADDRESSES)

    def test_the_http_rule_is_enforced_by_both(self):
        for address in ("http://api.exemple.test/v1", "http://192.168.1.20:11434/v1", "http://[::1]:11434/v1"):
            with self.subTest(address=address):
                with self.assertRaisesRegex(SettingsError, "HTTP simple"):
                    page_rule(address)
                with self.assertRaisesRegex(JsError, "HTTP simple"):
                    js("backend", "_internals.normalizeBaseUrl", address)

    def test_only_the_server_reaches_its_owners_network_and_neither_the_internet(self):
        local, internet = "http://192.168.1.20:11434/v1", "http://api.exemple.test/v1"
        self.assertEqual(settings_module.normalize_base_url(local), local)
        with self.assertRaisesRegex(JsError, "HTTP simple"):
            js("backend", "_internals.normalizeBaseUrl", local)
        with self.assertRaisesRegex(SettingsError, "HTTP simple"):
            settings_module.normalize_base_url(internet)
        with self.assertRaisesRegex(JsError, "HTTP simple"):
            js("backend", "_internals.normalizeBaseUrl", internet)

    def test_keys_are_judged_the_same(self):
        answers = js_many([("backend", "_internals.cleanKey", [key]) for key in KEYS])
        self.check_same([python_outcome(settings_module._clean_key, key) for key in KEYS],
                        [js_outcome(answer) for answer in answers], KEYS)

    def test_names_and_texts_are_cut_by_code_points_in_both(self):
        answers = js_many([("backend", "_internals.cleanText", [text, limit]) for text, limit in TEXTS])
        for (text, limit), answer in zip(TEXTS, answers):
            with self.subTest(text=text[:12], limit=limit):
                self.assertEqual(settings_module._clean_text(text, limit), answer)

    def test_a_patch_gives_the_same_settings(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ):
            for name in ("MISTRAL_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY"):
                os.environ.pop(name, None)
            settings = Settings(Path(directory) / "config")
            settings.local_network = False  # the rule of the page
            expected = []
            for patch in PATCHES:
                try:
                    settings.update(patch)
                    ai = settings.public()["ai"]
                    expected.append({"ai": {name: ai[name] for name in
                                            ("provider", "baseUrl", "model", "reasoning", "hasKey", "configured")},
                                     "learner": settings.public()["learner"]})
                except SettingsError as error:
                    expected.append({"error": str(error)})
        self.check_same(expected, js(HARNESS, "sequence", PATCHES), PATCHES)
        self.assertEqual(expected[1]["ai"]["baseUrl"], "http://127.0.0.1:11434/v1")

    def test_stored_settings_are_read_the_same(self):
        expected = []
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ):
            for name in ("MISTRAL_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY"):
                os.environ.pop(name, None)
            settings = Settings(directory)
            for record in STORED:
                settings.path.write_text(json.dumps(record), encoding="utf-8")
                os.chmod(settings.path, 0o600)
                view = settings.public()
                self.assertEqual(view["keyLost"], [])
                expected.append({"ai": {name: view["ai"][name] for name in ("provider", "baseUrl", "model", "reasoning", "configured")},
                                 "learner": view["learner"],
                                 "voice": {name: view["voice"][name] for name in ("engine", "swissNumbers", "fillers")}})
        self.check_same(expected, js(HARNESS, "stored", STORED), STORED)
        self.assertEqual((expected[1]["learner"]["name"], expected[3]["ai"]["configured"]), ("Alex", True))


if __name__ == "__main__":
    unittest.main()
