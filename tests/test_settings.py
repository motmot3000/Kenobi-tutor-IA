import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_settings
    from tests import hermetic  # noqa: F401

import settings as settings_module
from settings import Settings, SettingsError


class SettingsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.settings = Settings(Path(self.directory.name) / "config")
        self.environment = mock.patch.dict(os.environ, {}, clear=False)
        self.environment.start()
        for name in ("MISTRAL_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY"):
            os.environ.pop(name, None)

    def tearDown(self):
        self.environment.stop()
        self.directory.cleanup()

    def test_nothing_is_plugged_at_first(self):
        ai = self.settings.ai()
        self.assertFalse(ai["configured"])
        self.assertEqual(self.settings.public()["ai"]["hasKey"], False)
        self.assertFalse(self.settings.path.exists())

    def test_the_file_is_private_and_the_key_never_leaves_through_the_public_view(self):
        self.settings.update({"ai": {"provider": "mistral", "apiKey": "clef-secrete-de-test", "model": "modele-rapide"}})
        mode = stat.S_IMODE(os.stat(self.settings.path).st_mode)
        self.assertEqual(mode, 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(self.settings.path.parent).st_mode), 0o700)
        public = self.settings.public()
        self.assertNotIn("clef-secrete-de-test", json.dumps(public))
        self.assertEqual((public["ai"]["hasKey"], public["ai"]["keySource"], public["ai"]["configured"]), (True, "saved", True))
        ai = self.settings.ai()
        self.assertEqual((ai["baseUrl"], ai["apiKey"], ai["kind"]), ("https://api.mistral.ai/v1", "clef-secrete-de-test", "openai"))

    def test_the_folder_is_private_when_it_is_new_and_left_alone_otherwise(self):
        shared = Path(self.directory.name) / "shared"
        shared.mkdir()
        os.chmod(shared, 0o755)
        for folder, expected in ((Path(self.directory.name) / "new", 0o700), (shared, 0o755)):
            settings = Settings(folder)
            settings.update({"ai": {"provider": "mistral", "apiKey": "clef", "model": "m"}})
            self.assertEqual([stat.S_IMODE(os.stat(item).st_mode) for item in (folder, settings.path)], [expected, 0o600])

    def test_a_key_stays_bound_to_the_address_it_was_given_for(self):
        self.settings.update({"ai": {"provider": "custom", "baseUrl": "http://127.0.0.1:1234/v1/", "apiKey": "clef-a", "model": "m"}})
        self.assertEqual(self.settings.ai()["baseUrl"], "http://127.0.0.1:1234/v1")
        # Même adresse, autre modèle : la clé reste.
        self.settings.update({"ai": {"model": "m2"}})
        self.assertEqual(self.settings.ai()["apiKey"], "clef-a")
        # Autre adresse sans redonner la clé : elle est effacée, jamais envoyée ailleurs.
        self.settings.update({"ai": {"baseUrl": "https://ailleurs.test/v1"}})
        self.assertEqual(self.settings.ai()["apiKey"], "")
        # Autre fournisseur : idem, et le modèle de l'ancien ne suit pas.
        self.settings.update({"ai": {"provider": "custom", "baseUrl": "http://127.0.0.1:1234/v1", "apiKey": "clef-b", "model": "m"}})
        self.settings.update({"ai": {"provider": "openai"}})
        ai = self.settings.ai()
        self.assertEqual((ai["apiKey"], ai["model"], ai["configured"]), ("", "", False))

    def test_environment_key_is_used_when_none_is_saved(self):
        os.environ["MISTRAL_API_KEY"] = "clef-env"
        self.settings.update({"ai": {"provider": "mistral", "model": "m"}})
        ai = self.settings.ai()
        self.assertEqual((ai["apiKey"], ai["keySource"], ai["configured"]), ("clef-env", "env", True))
        self.assertNotIn("clef-env", self.settings.path.read_text(encoding="utf-8"))

    def test_local_services_need_no_key(self):
        self.settings.update({"ai": {"provider": "ollama", "model": "petit-modele"}})
        ai = self.settings.ai()
        self.assertEqual((ai["baseUrl"], ai["configured"]), ("http://127.0.0.1:11434/v1", True))

    def test_extra_high_reasoning_is_accepted(self):
        self.settings.update({"ai": {"provider": "custom", "baseUrl": "http://127.0.0.1:4000/v1", "model": "claude-haiku-5-5",
                                     "reasoning": "xhigh"}})
        self.assertEqual(self.settings.ai()["reasoning"], "xhigh")
        self.assertIn("xhigh", settings_module.REASONING)

    def test_bad_values_are_refused(self):
        for patch in (
            {"ai": {"provider": "inconnu"}},
            {"ai": {"provider": "custom", "baseUrl": "ftp://x"}},
            {"ai": {"provider": "custom", "baseUrl": "http://user:pass@x/v1"}},
            {"ai": {"provider": "mistral", "apiKey": "avec espace"}},
            {"ai": {"provider": "mistral", "model": "nom avec espace"}},
            {"ai": {"reasoning": "énorme"}},
            {"voice": {"engine": "gramophone"}},
            {"voice": {"elevenlabs": {"voice": "../x"}}},
            "pas un objet",
        ):
            with self.subTest(patch=patch):
                with self.assertRaises(SettingsError):
                    self.settings.update(patch)

    def test_voice_can_borrow_the_mistral_key_of_the_model(self):
        self.settings.update({"ai": {"provider": "mistral", "apiKey": "clef-mistral", "model": "m"}, "voice": {"engine": "mistral"}})
        voice = self.settings.voice()
        self.assertEqual((voice["engine"], voice["mistral"]["apiKey"], voice["mistral"]["voice"]),
                         ("mistral", "clef-mistral", settings_module.MISTRAL_VOICES[0][0]))
        public = self.settings.public()["voice"]["mistral"]
        self.assertEqual((public["hasKey"], public["ownKey"]), (True, False))

    def test_learner_profile_is_bounded_and_clean(self):
        self.settings.update({"learner": {"name": "  Alex\x00\n ", "about": "x" * 2000}})
        learner = self.settings.load()["learner"]
        self.assertEqual(learner["name"], "Alex")
        self.assertEqual(len(learner["about"]), 600)

    def test_a_file_readable_by_others_is_ignored(self):
        self.settings.update({"ai": {"provider": "mistral", "apiKey": "clef", "model": "m"}})
        os.chmod(self.settings.path, 0o644)
        self.assertEqual(self.settings.ai()["apiKey"], "")

    def plug_and_break(self, how):
        self.settings.update({"learner": {"name": "Camille"},
                              "ai": {"provider": "mistral", "apiKey": "clef-a-garder", "model": "m"}})
        original = self.settings.path.read_bytes()
        if how == "open":
            os.chmod(self.settings.path, 0o644)
        elif how == "broken":
            self.settings.path.write_bytes(original[:-20])
            original = self.settings.path.read_bytes()
        elif how == "newer":
            stored = dict(json.loads(original), version=settings_module.VERSION + 1, profiles=[{"name": "au travail"}])
            self.settings.path.write_text(json.dumps(stored), encoding="utf-8")
            original = self.settings.path.read_bytes()
        elif how == "link":
            target = self.settings.path.with_name("ailleurs.json")
            self.settings.path.rename(target)
            self.settings.path.symlink_to(target)
            original = target.read_bytes()
        return original

    def test_an_ignored_file_is_never_overwritten(self):
        for how in ("open", "broken", "link", "newer"):
            with self.subTest(how=how):
                self.directory.cleanup()
                self.directory = tempfile.TemporaryDirectory()
                self.settings = Settings(Path(self.directory.name) / "config")
                original = self.plug_and_break(how)
                self.assertEqual(self.settings.load()["learner"]["name"], "")
                with self.assertRaises(settings_module.SettingsFileError) as caught:
                    self.settings.update({"learner": {"name": "Alex"}})
                self.assertEqual(caught.exception.problem, how)
                self.assertIn(str(self.settings.path), str(caught.exception))
                self.assertEqual(self.settings.path.is_symlink(), how == "link")
                target = self.settings.path.resolve()
                self.assertEqual(target.read_bytes(), original)
                self.assertIn(b"clef-a-garder", original)

    def test_an_ignored_file_is_reported_as_lost_keys_and_a_fixed_one_is_read_again(self):
        self.assertEqual(self.settings.public()["keyLost"], [])
        self.plug_and_break("open")
        public = self.settings.public()
        self.assertEqual(public["keyLost"], list(settings_module.KEY_SLOTS))
        self.assertFalse(public["ai"]["hasKey"])
        self.assertNotIn("clef-a-garder", json.dumps(public))
        os.chmod(self.settings.path, 0o600)
        self.assertEqual(self.settings.public()["keyLost"], [])
        self.settings.update({"learner": {"name": "Alex"}})
        self.assertEqual((self.settings.ai()["apiKey"], self.settings.load()["learner"]["name"]), ("clef-a-garder", "Alex"))

    def test_an_ignored_file_without_any_key_is_reported_too(self):
        # Ollama needs no key, but the learner has no model any more and nothing else on the page says why.
        self.settings.update({"ai": {"provider": "ollama", "model": "petit"}})
        os.chmod(self.settings.path, 0o644)
        public = self.settings.public()
        self.assertEqual((public["ai"]["configured"], public["keyLost"]), (False, list(settings_module.KEY_SLOTS)))

    def test_an_older_file_is_read_and_saved_in_the_present_format(self):
        self.plug_and_break("nothing")
        stored = json.loads(self.settings.path.read_text(encoding="utf-8"))
        for version in ({}, {"version": 0}, {"version": True}, {"version": "2"}, {"version": None}):
            with self.subTest(version=version):
                old = {name: value for name, value in stored.items() if name != "version"}
                self.settings.path.write_text(json.dumps({**old, **version}), encoding="utf-8")
                self.assertEqual(self.settings.public()["keyLost"], [])
                self.assertEqual(self.settings.ai()["apiKey"], "clef-a-garder")
                self.settings.update({"learner": {"name": "Alex"}})
                saved = json.loads(self.settings.path.read_text(encoding="utf-8"))
                self.assertEqual((repr(saved["version"]), saved["ai"]["apiKey"], saved["learner"]["name"]),
                                 (repr(settings_module.VERSION), "clef-a-garder", "Alex"))

    def test_a_value_of_another_type_is_not_read(self):
        merged = settings_module._merge({"count": 1, "on": False, "name": ""}, {"count": True, "on": 1, "name": 5})
        self.assertEqual(json.dumps(merged), '{"count": 1, "on": false, "name": ""}')  # in Python, True == 1

    def test_the_api_error_of_an_ignored_file_is_a_settings_error(self):
        self.assertTrue(issubclass(settings_module.SettingsFileError, SettingsError))

    def test_the_file_and_its_folder_are_synced_after_the_rename(self):
        with mock.patch("state_store.os.fsync") as fsync:
            self.settings.update({"learner": {"name": "Alex"}})
        # Le fichier temporaire, puis le dossier qui contient le renommage.
        self.assertEqual(fsync.call_count, 2)

    def test_a_provider_without_an_address_takes_its_own_not_the_previous_one(self):
        self.settings.update({"ai": {"provider": "custom", "baseUrl": "https://passerelle.exemple.test/v1",
                                     "apiKey": "clef", "model": "m"}})
        self.settings.update({"ai": {"provider": "ollama", "model": "petit"}})
        ai = self.settings.ai()
        self.assertEqual((ai["baseUrl"], ai["apiKey"]), ("http://127.0.0.1:11434/v1", ""))
        self.settings.update({"ai": {"provider": "custom", "baseUrl": "https://passerelle.exemple.test/v1"}})
        self.settings.update({"ai": {"model": "autre"}})
        self.assertEqual(self.settings.ai()["baseUrl"], "https://passerelle.exemple.test/v1")

    def test_plain_http_stays_on_this_computer_and_its_owners_network(self):
        # The server calls the model itself: Ollama on another machine, a gateway of the local network or of the tailnet.
        for address in ("http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "HTTP://LocalHost/v1/",
                        "http://localhost./v1", "http://127.0.0.2/v1", "http://[::1]:11434/v1",
                        "http://192.168.1.20:11434/v1", "http://10.0.0.7/v1", "http://172.31.255.254:8080/v1",
                        "http://100.101.102.103:4000/v1", "http://[fd7a:115c:a1e0::1]:4000/v1", "http://ollama:11434/v1",
                        "http://Ollama.LAN:11434/v1", "http://kenobi-pi.local:4000/v1", "http://nas.home.arpa/v1",
                        "http://poste.tail1234.ts.net:4000/v1",
                        "https://api.exemple.test/v1", "https://[2001:db8::1]:8443/v1", "https://passerelle_1/v1"):
            with self.subTest(address=address):
                self.assertEqual(settings_module.normalize_base_url(address), address.rstrip("/"))
        # The Internet, link-local addresses, and every spelling the system could read as another address.
        for address in ("http://api.exemple.test/v1", "http://8.8.8.8/v1", "http://localhost.exemple.test/v1",
                        "http://192.168.1.20.exemple.test/v1", "http://x.ts.net.exemple.test/v1",
                        "http://169.254.169.254/latest", "http://0.0.0.0:1/v1", "http://172.32.0.1/v1",
                        "http://100.63.255.255/v1", "http://100.128.0.1/v1", "http://192.169.1.1/v1",
                        "http://[2001:db8::1]/v1", "http://[fe80::1]/v1", "http://[::ffff:192.168.1.20]/v1",
                        "http://[127.0.0.1]/v1", "http://2130706433/v1", "http://0x7f000001/v1", "http://127.1/v1",
                        "http://010.0.0.1/v1", "http://192.168.001.020/v1", "http://192.168.1.20./v1"):
            with self.subTest(address=address):
                with self.assertRaisesRegex(SettingsError, "HTTP simple.*réseau local"):
                    settings_module.normalize_base_url(address)

    def test_the_rule_of_the_web_page_keeps_plain_http_on_this_computer(self):
        for address in ("http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "HTTP://LocalHost/v1/",
                        "https://api.exemple.test/v1", "https://[2001:db8::1]:8443/v1", "https://passerelle_1/v1"):
            with self.subTest(address=address):
                self.assertEqual(settings_module.normalize_base_url(address, local_network=False), address.rstrip("/"))
        for address in ("http://api.exemple.test/v1", "http://192.168.1.20:11434/v1", "http://127.0.0.2/v1",
                        "http://localhost.exemple.test/v1", "http://[::1]:11434/v1", "http://169.254.169.254/latest",
                        "http://ollama:11434/v1", "http://localhost./v1"):
            with self.subTest(address=address):
                with self.assertRaisesRegex(SettingsError, r"HTTP simple.*localhost ou 127\.0\.0\.1"):
                    settings_module.normalize_base_url(address, local_network=False)

    def test_a_gateway_of_the_local_network_is_saved_with_its_key(self):
        gateway = "http://100.101.102.103:4000/v1"
        self.settings.update({"ai": {"provider": "custom", "baseUrl": gateway, "apiKey": "clef", "model": "m"}})
        ai = self.settings.ai()
        self.assertEqual((ai["baseUrl"], ai["apiKey"], ai["configured"]), (gateway, "clef", True))
        with self.assertRaisesRegex(SettingsError, "HTTP simple"):
            self.settings.update({"ai": {"baseUrl": "http://api.exemple.test/v1"}})
        ai = self.settings.ai()
        self.assertEqual((ai["baseUrl"], ai["apiKey"]), (gateway, "clef"))
        self.settings.local_network = False
        with self.assertRaisesRegex(SettingsError, "HTTP simple"):
            self.settings.update({"ai": {"provider": "custom", "baseUrl": gateway, "model": "m"}})

    def test_malformed_addresses_are_settings_errors(self):
        for address in ("http://[::1/v1", "http://127.0.0.1:abc/v1", "http://127.0.0.1:99999/v1",
                        "http://127.0.0.1:0/v1", "http://127.0.0.1:/v1", "http://exa mple.com/v1", "http:///v1",
                        "https:v1", "ftp://x/v1", "http://user:pass@x/v1", "http://127.0.0.1@evil.test/v1",
                        "https://exämple.test/v1", "https://x.test/v\u00e9", "https://x.test\\v1", "x.test/v1",
                        # Several faults: the shape is told first, then the parameters, then plain HTTP.
                        "http://api.exemple.test:99999/v1?a=b"):
            with self.subTest(address=address):
                with self.assertRaisesRegex(SettingsError, "attendu http"):
                    settings_module.normalize_base_url(address)
        for address in ("https://x.test/v1?a=b", "https://x.test?a=b", "https://x.test/v1#a", "https://x.test/" + "a" * 200,
                        "http://api.exemple.test/v1?a=b"):
            with self.subTest(address=address):
                with self.assertRaisesRegex(SettingsError, "sans paramètres"):
                    settings_module.normalize_base_url(address)
        with self.assertRaises(SettingsError):
            self.settings.update({"ai": {"provider": "custom", "baseUrl": "http://[::1"}})

    def test_keys_are_visible_ascii_with_pasted_edges_removed(self):
        for pasted in ("\ufeffsk-123", " sk-123\n", "\u00a0sk-123\u0085"):
            with self.subTest(pasted=pasted):
                self.assertEqual(settings_module._clean_key(pasted), "sk-123")
        for key in ("sk 123", "sk\u0085123", "sk\ufeff123", "clé", "sk\x7f123", "x" * 513):
            with self.subTest(key=key):
                with self.assertRaises(SettingsError):
                    settings_module._clean_key(key)

    def test_the_environment_key_serves_only_where_allowed(self):
        os.environ["MISTRAL_API_KEY"] = "clef-env"
        os.environ["ELEVENLABS_API_KEY"] = "clef-env-eleven"
        self.settings.update({"ai": {"provider": "mistral", "model": "m"}})
        self.assertEqual(self.settings.ai()["apiKey"], "clef-env")
        ai = self.settings.ai(allow_env=False)
        self.assertEqual((ai["apiKey"], ai["keySource"], ai["configured"]), ("", "", False))
        voice = self.settings.voice(allow_env=False)
        self.assertEqual((voice["mistral"]["apiKey"], voice["elevenlabs"]["apiKey"]), ("", ""))
        voice = self.settings.voice()
        self.assertEqual((voice["mistral"]["apiKey"], voice["elevenlabs"]["apiKey"]), ("clef-env", "clef-env-eleven"))
        # Une clé enregistrée reste utilisable, drapeau ou non.
        self.settings.update({"ai": {"apiKey": "clef-enregistree"}})
        self.assertEqual(self.settings.ai(allow_env=False)["apiKey"], "clef-enregistree")
        self.assertEqual(self.settings.voice(allow_env=False)["mistral"]["apiKey"], "clef-enregistree")


if __name__ == "__main__":
    unittest.main()
