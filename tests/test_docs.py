"""The documentation states facts that the code owns: token size, model ids, labels, variables. A change on one side
without the other fails here."""
import re
import unittest
from pathlib import Path

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_docs
    from tests import hermetic  # noqa: F401

import terminal_bridge
import voice
import voice_bridge

ROOT = Path(__file__).resolve().parent.parent
DOCS = [ROOT / name for name in ("README.md", "CONTRIBUTING.md", "SECURITY.md", "DESIGN.md", "PRODUCT.md")]
DOCS += sorted((ROOT / "docs").glob("*.md"))


def read(path):
    return Path(path).read_text(encoding="utf-8")


def code_files():
    for pattern in ("*.py", "*.js", "browser/*.js", "scripts/*.py", "deploy/*"):
        yield from ROOT.glob(pattern)


class DocumentationMatchesCodeTests(unittest.TestCase):
    def test_the_pairing_token_is_documented_with_its_real_size(self):
        patterns = {terminal_bridge.TOKEN_RE.pattern, voice_bridge.TOKEN_RE.pattern}
        self.assertEqual(patterns, {"[0-9a-f]{48}"})
        hex_length = int(re.search(r"\{(\d+)\}", patterns.pop()).group(1))
        text = " ".join(read(ROOT / "SECURITY.md").split())  # the sentence wraps over lines
        self.assertTrue(f"{hex_length // 2} random bytes" in text and f"{hex_length} hexadecimal characters" in text)

    def test_the_voxtral_models_are_the_ones_sent(self):
        text = read(ROOT / "docs" / "voice.md")
        self.assertIn(f"`{voice.MISTRAL_STT_MODEL}`", text)
        self.assertIn(f"`{voice.MISTRAL_TTS_MODEL}`", text)

    def test_the_settings_button_is_called_by_its_name_on_screen(self):
        page = read(ROOT / "index.html")
        self.assertIn("<span>Réglages</span>", page)
        self.assertNotIn("Settings", page)
        for path in DOCS:
            self.assertNotRegex(read(path), r"Settings\s*›", path.name)

    def test_the_drop_zone_sentence_is_quoted_whole(self):
        sentence = re.search(r'\.composer\.is-drop::after \{ content: "([^"]+)"', read(ROOT / "styles.css")).group(1)
        self.assertIn(f"« {sentence} »", read(ROOT / "DESIGN.md"))

    def test_the_local_voice_install_is_documented_with_its_python_version(self):
        self.assertIn("(3, 10)", read(ROOT / "voice_bridge.py"))
        self.assertIn("(3, 10)", read(ROOT / "scripts" / "installer_voix.py"))
        for name in ("README.md", "docs/voice.md", "docs/self-hosting.md"):
            self.assertRegex(read(ROOT / name), r"Python 3\.10", name)

    def test_the_environment_variables_of_the_hosting_guide_exist(self):
        source = "\n".join(path.read_text(encoding="utf-8", errors="ignore") for path in code_files() if path.is_file())
        documented = set(re.findall(r"`(KENOBI_[A-Z_]+)`", read(ROOT / "docs" / "self-hosting.md")))
        self.assertIn("KENOBI_DATA_DIR", documented)
        for name in sorted(documented):
            self.assertIn(name, source, f"{name} is documented but not read by the code")

    def test_the_second_instance_recipe_creates_its_data_folder(self):
        text = read(ROOT / "docs" / "self-hosting.md")
        self.assertLess(text.index("mkdir -p /tmp/kenobi/data"), text.index("cp data/default-state.json"))


if __name__ == "__main__":
    unittest.main()
