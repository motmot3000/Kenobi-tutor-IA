"""browser/shared.js holds the texts and the constants of the Python modules: as they have them, and all those that the
scripts of the browser read."""
import importlib.util
import json
import re
import unittest
from pathlib import Path

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_build_browser
    from tests import hermetic  # noqa: F401

import courses
import memory
import providers
import server
import settings
import speech_text
import tutor
import voice

ROOT = Path(__file__).resolve().parent.parent
MODULES = {"courses": courses, "memory": memory, "providers": providers, "settings": settings, "speech": speech_text,
           "tutor": tutor, "voice": voice}


def load_script():
    spec = importlib.util.spec_from_file_location("build_browser", ROOT / "scripts" / "build_browser.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def written():
    """What browser/shared.js holds today: a JSON object in a small wrapper."""
    text = (ROOT / "browser" / "shared.js").read_text(encoding="utf-8")
    start = "return Object.freeze("
    return json.loads(text[text.index(start) + len(start):text.rindex(");\n});")])


def read_by_the_browser():
    """{(group, constant): script} for `Shared.group.NAME`, `const X = Shared.group` then `X.NAME`, and
    `const { NAME } = Shared.group` (or `= X`)."""
    found = {}
    for path in sorted((ROOT / "browser").glob("*.js")):
        code = path.read_text(encoding="utf-8")
        sources = {f"Shared.{group}": group for group in MODULES}
        sources.update({alias: group for alias, group in re.findall(r"\bconst (\w+) = Shared\.(\w+);", code)})
        for source, group in sources.items():
            names = re.findall(rf"(?<![\w.]){re.escape(source)}\.([A-Z_][A-Z0-9_]*)\b", code)
            for block in re.findall(rf"\bconst \{{([^}}]*)\}} = {re.escape(source)};", code):
                names += re.findall(r"(\w+)(?:\s*:\s*\w+)?\s*(?:,|$)", block)
            found.update({(group, name): path.name for name in names})
    return found


class BuildBrowserTests(unittest.TestCase):
    def test_every_shared_constant_is_the_one_of_its_module(self):
        plain = load_script()._plain
        shared = written()
        self.assertEqual(set(shared), {*MODULES, "voiceTerms"})
        for group, module in MODULES.items():
            for name, value in shared[group].items():
                with self.subTest(constant=f"{group}.{name}"):
                    self.assertEqual(value, plain(getattr(module, name)))
        self.assertEqual(shared["voiceTerms"], plain(server.VOICE_TERMS))

    def test_the_browser_finds_every_constant_it_reads(self):
        shared, found = written(), read_by_the_browser()
        self.assertEqual({group for group, _name in found}, set(MODULES), "each group is read, and seen by this test")
        for (group, name), script in sorted(found.items()):
            with self.subTest(constant=f"{group}.{name}", script=script):
                self.assertIn(name, shared[group], "add it to the list of scripts/build_browser.py")

    def test_the_shared_file_is_what_the_script_writes(self):
        self.assertEqual((ROOT / "browser" / "shared.js").read_text(encoding="utf-8"), load_script().render(),
                         "run python3 scripts/build_browser.py")

    def test_values_that_json_does_not_have_get_one_form(self):
        self.assertEqual(load_script()._plain({True: ("b", 1), "set": {"b", "a"}, "nested": [{False: None}]}),
                         {"true": ["b", 1], "set": ["a", "b"], "nested": [{"false": None}]})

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
