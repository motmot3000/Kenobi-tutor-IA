"""The tests never use a real key nor reach a real service, whatever the environment they are started from."""
import os
import re
import socket
import subprocess
import sys
import unittest
from pathlib import Path

try:
    import hermetic
except ImportError:  # run as tests.test_hermetic
    from tests import hermetic

import settings

TESTS = Path(__file__).resolve().parent
ELSEWHERE = ("192.0.2.1", 443)  # TEST-NET-1: never routed, even if the guard failed


class HermeticTests(unittest.TestCase):
    def test_an_inherited_key_or_setting_is_forgotten(self):
        names = [item["env"] for item in settings.PROVIDERS if item.get("env")] + ["ELEVENLABS_API_KEY"]
        inherited = dict({name: "clef-fictive" for name in names}, KENOBI_REMOTE_SETTINGS="1",
                         KENOBI_HOST="0.0.0.0", HTTPS_PROXY="http://127.0.0.1:9", https_proxy="http://127.0.0.1:9")
        script = ("import json, os, hermetic; "
                  "print(json.dumps(sorted(name for name in os.environ if hermetic._inherited(name))))")
        done = subprocess.run([sys.executable, "-B", "-c", script], cwd=TESTS, env=dict(os.environ, **inherited),
                              capture_output=True, text=True, timeout=60)
        self.assertEqual((done.returncode, done.stdout.strip()), (0, "[]"), done.stderr)

    def test_a_connection_that_leaves_the_computer_fails_loudly(self):
        for method in ("connect", "connect_ex"):
            with self.subTest(method=method), socket.socket() as sock:
                sock.settimeout(1)
                with self.assertRaisesRegex(hermetic.RealNetworkError, r"192\.0\.2\.1:443"):
                    getattr(sock, method)(ELSEWHERE)

    def test_a_connection_to_this_computer_still_works(self):
        with socket.create_server(("127.0.0.1", 0)) as listener:
            socket.create_connection(listener.getsockname(), timeout=5).close()

    def test_every_test_file_is_guarded_before_it_loads_kenobi(self):
        modules = "|".join(sorted(path.stem for path in TESTS.parent.glob("*.py")))
        for path in sorted(TESTS.glob("test_*.py")):
            with self.subTest(path=path.name):
                text = path.read_text(encoding="utf-8")
                guard = re.search(r"^    import hermetic\b", text, re.MULTILINE)
                self.assertIsNotNone(guard, "the file must import hermetic")
                first = re.search(rf"^\s*(?:import|from) (?:{modules}|stub_llm|parity_helper|test_\w+)\b", text, re.MULTILINE)
                if first:
                    self.assertLess(guard.start(), first.start(), "hermetic comes before Kenobi's own modules")


if __name__ == "__main__":
    unittest.main()
