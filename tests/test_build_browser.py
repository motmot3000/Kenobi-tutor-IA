import importlib.util
import unittest
from pathlib import Path

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_build_browser
    from tests import hermetic  # noqa: F401

import providers

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "build_browser.py"


def load_script():
    spec = importlib.util.spec_from_file_location("build_browser", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BuildBrowserTests(unittest.TestCase):
    def test_every_listed_constant_reaches_the_browser(self):
        shared = load_script().shared()
        for name in ("CONNECT_TIMEOUT", "READ_TIMEOUT", "MAX_LINE", "MAX_EVENT", "MAX_STREAM", "MAX_REPLY", "ANTHROPIC_VERSION"):
            self.assertEqual(shared["providers"][name], getattr(providers, name))

    def test_a_listed_constant_that_no_longer_exists_stops_the_build(self):
        script = load_script()
        saved = providers.MAX_REPLY
        del providers.MAX_REPLY  # as if it had been renamed
        try:
            with self.assertRaises(AttributeError):
                script.shared()
        finally:
            providers.MAX_REPLY = saved


if __name__ == "__main__":
    unittest.main()
