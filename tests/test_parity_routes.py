"""server.py and browser/backend.js answer the same routes the same way: what exists, what is refused and in which words.

A route added on one side only, or a check that one side forgets, fails here. The routes that only one version has are
listed below, with the reason.
"""
import http.client
import json
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_parity_routes
    from tests import hermetic  # noqa: F401

import courses
import server
import settings as settings_module

try:
    from parity_helper import NODE, js, js_many
except ImportError:
    from tests.parity_helper import NODE, js, js_many

ROOT = Path(server.__file__).resolve().parent
HARNESS = "test:routes_harness"

ONLY_SERVER = {
    ("GET", "/health"): "the probe of an outside call application",
    ("GET", "/config.js"): "says who answers; it is a plain file in the web version",
    ("POST", "/v1/chat/completions"): "the voice gateway, for an application of the same computer",
}
ONLY_WEB = {
    ("GET", "/api/backup"): "the browser is the only place where the progress lives",
    ("POST", "/api/backup"): "the same",
    ("POST", "/api/settings/vault"): "how the browser keeps the keys",
    ("GET", "/api/voice/pont"): "the local voice is a program to download; the server runs its own",
}
JSON = {"Content-Type": "application/json"}


def server_tables():
    handler = object.__new__(server.KenobiRequestHandler)
    return {("GET", path) for path in handler._get_routes()} | {("POST", path) for path in handler._post_routes()}


@unittest.skipUnless(NODE, "node is required for the parity tests")
class RouteParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        root = Path(cls.directory.name)
        data = root / "data"
        data.mkdir()
        for source in [ROOT / "data" / "default-state.json", *(ROOT / "data").glob("plan-formation-*.md")]:
            shutil.copy(source, data / source.name)
        cls.server = server.create_server(port=0, data_dir=data, static_dir=ROOT, config_dir=root / "config", voice_dir=root / "voix")
        cls.thread = threading.Thread(target=lambda: cls.server.serve_forever(poll_interval=0.01), daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)
        cls.directory.cleanup()

    def ask_server(self, method, path, headers=None, body=None):
        connection = http.client.HTTPConnection(server.HOST, self.server.server_address[1], timeout=5)
        try:
            connection.request(method, path, body=body.encode("utf-8") if body else None, headers=headers or {})
            response = connection.getresponse()
            picked = {name: response.getheader(name) for name in ("Allow", "Content-Type", "Content-Disposition")}
            return {"status": response.status, "headers": picked, "text": response.read().decode("utf-8")}
        finally:
            connection.close()

    def check_same(self, requests):
        """Both versions give the same status, headers and text; an error is compared as JSON (the spacing differs)."""
        answers = js(HARNESS, "ask", [{"method": method, "path": path, "headers": headers, "body": body}
                                      for method, path, headers, body in requests])
        for (method, path, headers, body), web in zip(requests, answers):
            with self.subTest(method=method, path=path, headers=headers, body=body):
                hosted = self.ask_server(method, path, headers, body)
                for answer in (hosted, web):
                    if (answer["headers"]["Content-Type"] or "").startswith("application/json") and answer["text"]:
                        answer["text"] = json.loads(answer["text"])
                self.assertEqual(hosted, web)

    def test_every_route_exists_in_both_versions_but_those_listed(self):
        hosted = server_tables()
        tables = js(HARNESS, "tables")
        web = {(method, path) for method, paths in tables.items() for path in paths}
        self.assertEqual(hosted - web, set(ONLY_SERVER))
        self.assertEqual(web - hosted, set(ONLY_WEB))

    def test_a_request_that_no_route_takes_is_refused_the_same_way(self):
        shared = sorted({path for _, path in server_tables() if path.startswith("/api/")})
        requests = []
        for path in [*shared, "/api/", "/api/inconnue", "/api/settings/"]:
            for method in ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"):
                table = "GET" if method == "HEAD" else method
                if (table, path) not in server_tables():
                    requests.append((method, path, None, None))
        self.assertGreater(len(requests), 100)
        self.check_same(requests)

    def test_a_body_that_cannot_be_read_is_refused_in_the_same_words(self):
        paths = sorted(path for method, path in server_tables() if method == "POST" and path.startswith("/api/"))
        requests = [("POST", path, headers, body) for path in paths for headers, body in (
            (JSON, "[]"), (JSON, "null"), (JSON, '{"a": '), (JSON, '{"a": NaN}'), (JSON, "\ufeff{}"), ({"Content-Type": "text/plain"}, "{}"))]
        self.check_same(requests)

    def test_the_documents_and_the_memory_are_served_alike(self):
        self.check_same([("GET", path, None, None) for path in (
            "/api/courses/template", "/api/courses/source?courseId=linux", "/api/courses/source?courseId=linux&download=1",
            "/api/courses/source", "/api/courses/source?courseId=../x", "/api/courses/source?courseId=" + "a" * 101,
            "/api/courses/source?courseId=inconnu", "/api/memory?courseId=python", "/api/memory?courseId=python&download=1",
            "/api/memory?courseId=inconnu", "/api/memory")])

    def test_the_settings_page_has_the_same_lists(self):
        web = json.loads(js(HARNESS, "ask", [{"method": "GET", "path": "/api/settings"}])[0]["text"])
        hosted = json.loads(self.ask_server("GET", "/api/settings")["text"])
        for name in ("providers", "mistralVoices", "localVoices"):
            self.assertEqual(hosted[name], web[name], name)
        self.assertEqual(set(hosted) - set(web), set())

    def test_the_same_sizes_are_refused_in_the_same_words(self):
        for path, limit in (("/api/state", server.MAX_STATE_BYTES), ("/api/chat", server.MAX_BODY_BYTES), ("/api/courses/import", server.MAX_BODY_BYTES)):
            with self.subTest(path=path):
                # Announced, not sent: the server answers at once.
                hosted = self.ask_server("POST", path, {**JSON, "Content-Length": str(limit + 1)})
                passed, refused = js(HARNESS, "weigh", [[path, limit], [path, limit + 1]])
                self.assertIsNone(passed)
                self.assertEqual([hosted["status"], json.loads(hosted["text"])["error"]], refused)

    def test_escaped_halves_of_a_pair_are_repaired_the_same(self):
        texts = ['{"a": "\\ud83d"}', '"\\ud83d\\ude00"', '"\\ude00\\ud83d"', '"\\ud83d\\ud83d\\ude00"', '"\\\\ud83d"', '"\\\\\\ud83d"',
                 '"\\uD83D"', '"é\\u00e9\\ud7ff\\ue000"', '"\\ud83d\\u0041"', '"\\ud83d\\\\ude00"', '"\\n\\ud83d\\n"', '"\\\\\\\\\\ud83d\\ude00"',
                 '"\\ud83d\\ude00\\ude00"', '"\\udbff\\udfff\\udbff"', "", '"\\', '"\\ud83"']
        answers = js_many([("backend", "_internals.repairSurrogates", [text]) for text in texts])
        self.assertEqual([server._repair_surrogates(text) for text in texts], answers)

    def test_texts_and_names_are_cleaned_the_same(self):
        texts = ["Alex", " \ufeffAlex", "\u0085Alex\u0085", "\x1cAlex\x1f", "\u00a0Alex\u2003", "\u200bAlex", "Alex\x00\x0bB\tC\nD", "\u3000", "",
                 0, False, "a" * 39 + "\u0085b", "😀" * 41]
        answers = js_many([("backend", "_internals.cleanText", [text, 40]) for text in texts])
        self.assertEqual([settings_module._clean_text(text, 40) for text in texts], answers)

        state = json.loads((ROOT / "data" / "default-state.json").read_text(encoding="utf-8"))
        names = ["", "Alex", "Alex Martin", "Alex\u0085Martin", "Alex\ufeffMartin", " Alex Martin ", "Jean-Luc\tMartin"]
        hosted = []
        for name in names:
            handler = object.__new__(server.KenobiRequestHandler)
            handler.server = mock.Mock()
            handler.server.settings.learner_name.return_value = name
            hosted.append([handler._voice_terms(state, {"courseId": course}) for course in ("linux", "", "inconnu")])
        web = js_many([("backend", "_internals.voiceTerms", [state, course, name]) for name in names for course in ("linux", "", "inconnu")])
        self.assertEqual([terms for group in hosted for terms in group], web)
        self.assertEqual(state["activeCourseId"], "python")
        self.assertIn("Python", hosted[0][1], "from the home page, the words of the course being taken")

    def test_a_course_gets_the_same_free_id(self):
        taken = [[], ["rust"], ["rust", "rust-2"], ["a" * 24], ["a" * 24, "a" * 22 + "-2"], ["cours-de-python-avance-x"]]
        taken.append(["b"] + [f"b-{number}" for number in range(2, 120)])
        cases = [(ids[0] if ids else "rust", ids) for ids in taken] + [("abcdefghijklmnopqrstu-wx", ["abcdefghijklmnopqrstu-wx"])]
        # A Set does not travel in JSON: the harness builds it.
        self.assertEqual([courses._unique(wanted, set(ids), 24) for wanted, ids in cases], js(HARNESS, "freeIds", cases))


if __name__ == "__main__":
    unittest.main()
