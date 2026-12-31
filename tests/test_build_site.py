"""scripts/build_site.py: what it publishes, and the folders it refuses to erase.

The destructive cases run on a throw-away copy of the repository (the script works on the folder it sits in), never
on the real one.
"""
import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_build_site
    from tests import hermetic  # noqa: F401

ROOT = Path(__file__).resolve().parent.parent
NOT_COPIED = (".git", "tests", "runtime", "cloud", "private", "_site", "__pycache__", ".impeccable", "node_modules")


def make_repository(base):
    """A copy of the working folder without its private parts, then the private things a working folder holds."""
    repository = Path(base) / "repository"
    shutil.copytree(ROOT, repository, ignore=shutil.ignore_patterns(*NOT_COPIED))
    (repository / ".git").mkdir()
    (repository / ".git" / "HEAD").write_text("ref: refs/heads/dev\n", encoding="utf-8")
    (repository / "data" / "runtime").mkdir()
    (repository / "data" / "runtime" / "state.json").write_text('{"progress": "personal"}', encoding="utf-8")
    return repository


def run(repository, *args, env=None):
    environment = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    environment.pop("KENOBI_DATA_DIR", None)
    environment.update(env or {})
    return subprocess.run([sys.executable, str(repository / "scripts" / "build_site.py"), *args], cwd=repository,
                          capture_output=True, text=True, encoding="utf-8", env=environment)


def load_module():
    spec = importlib.util.spec_from_file_location("build_site", ROOT / "scripts" / "build_site.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BuildSiteTests(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp(prefix="kenobi-site-")
        self.addCleanup(shutil.rmtree, self.base, True)
        self.repository = make_repository(self.base)

    def snapshot(self):
        return sorted(str(path.relative_to(self.repository)) for path in self.repository.rglob("*"))

    def test_the_site_holds_no_progress_and_no_repository_data(self):
        out = Path(self.base) / "site"
        result = run(self.repository, "--out", str(out))
        self.assertEqual(result.returncode, 0, result.stderr)
        names = [str(path.relative_to(out)) for path in out.rglob("*")]
        self.assertIn("index.html", names)
        self.assertIn(str(Path("data") / "default-state.json"), names)
        self.assertIn(str(Path("data") / "plan-formation-cpp.md"), names)
        self.assertFalse([name for name in names if "runtime" in name or name.startswith((".git", "tests", "private"))])
        self.assertFalse((out / "data" / "runtime").exists())

    def test_a_site_built_before_is_replaced(self):
        out = Path(self.base) / "site"
        self.assertEqual(run(self.repository, "--out", str(out)).returncode, 0)
        (out / "stale.txt").write_text("from the previous build", encoding="utf-8")
        result = run(self.repository, "--out", str(out))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((out / "stale.txt").exists())
        self.assertTrue((out / "index.html").is_file())

    def test_the_default_folder_is_built_and_replaced_inside_the_repository(self):
        for _ in range(2):
            result = run(self.repository)
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.repository / "_site" / "index.html").is_file())

    def test_an_empty_folder_is_filled(self):
        out = Path(self.base) / "empty"
        out.mkdir()
        self.assertEqual(run(self.repository, "--out", str(out)).returncode, 0)
        self.assertTrue((out / "index.html").is_file())

    def test_a_folder_that_was_not_built_by_the_script_is_left_alone(self):
        out = Path(self.base) / "mine"
        out.mkdir()
        (out / "witness.txt").write_text("keep me", encoding="utf-8")
        result = run(self.repository, "--out", str(out))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--force", result.stderr)
        self.assertEqual((out / "witness.txt").read_text(encoding="utf-8"), "keep me")
        self.assertFalse((out / "index.html").exists())

    def test_force_replaces_a_folder_that_was_not_built_by_the_script(self):
        out = Path(self.base) / "mine"
        out.mkdir()
        (out / "witness.txt").write_text("replace me", encoding="utf-8")
        result = run(self.repository, "--out", str(out), "--force")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((out / "witness.txt").exists())
        self.assertTrue((out / "index.html").is_file())

    def test_a_file_is_not_a_target(self):
        out = Path(self.base) / "file"
        out.write_text("not a folder", encoding="utf-8")
        result = run(self.repository, "--out", str(out), "--force")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(out.read_text(encoding="utf-8"), "not a folder")

    def test_the_repository_and_its_parents_are_never_erased_even_with_force(self):
        before = self.snapshot()
        for target in (self.repository, self.repository.parent):
            for extra in ((), ("--force",)):
                result = run(self.repository, "--out", str(target), *extra)
                self.assertNotEqual(result.returncode, 0, f"{target} {extra}")
                self.assertIn("never erases", result.stderr)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual((self.repository / ".git" / "HEAD").read_text(encoding="utf-8"), "ref: refs/heads/dev\n")

    def test_the_current_folder_is_the_repository(self):
        before = self.snapshot()
        result = run(self.repository, "--out", ".", "--force")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.snapshot(), before)

    def test_only_the_site_folder_may_be_built_inside_the_repository(self):
        before = self.snapshot()
        for name in ("data", "data/runtime", "browser", ".git", "scripts", "anywhere"):
            result = run(self.repository, "--out", str(self.repository / name), "--force")
            self.assertNotEqual(result.returncode, 0, name)
            self.assertRegex(result.stderr, "only _site/|never erases")
        self.assertEqual(self.snapshot(), before)

    def test_the_data_folder_is_never_erased(self):
        data = Path(self.base) / "elsewhere" / "kenobi-data"
        (data / "runtime").mkdir(parents=True)
        (data / "runtime" / "state.json").write_text("{}", encoding="utf-8")
        (data / "empty").mkdir()
        for target in (data, data.parent, data / "runtime", data / "empty", data / "new"):
            for extra in ((), ("--force",)):
                result = run(self.repository, "--out", str(target), *extra, env={"KENOBI_DATA_DIR": str(data)})
                self.assertNotEqual(result.returncode, 0, f"{target} {extra}")
                self.assertIn("never erases", result.stderr)
        self.assertEqual(sorted(path.name for path in data.rglob("*")), ["empty", "runtime", "state.json"])

    def test_a_data_folder_that_holds_the_repository_leaves_it_its_site(self):
        around = {"KENOBI_DATA_DIR": str(self.repository.parent)}
        for _ in range(2):
            result = run(self.repository, env=around)
            self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.repository / "_site" / "index.html").is_file())
        beside = self.repository.parent / "runtime"
        self.assertNotEqual(run(self.repository, "--out", str(beside), "--force", env=around).returncode, 0)
        self.assertFalse(beside.exists())

    def test_the_guard_runs_before_any_deletion(self):
        module = load_module()
        module_root = Path(self.base).resolve() / "repository"
        module.ROOT = module_root
        with self.assertRaises(SystemExit):
            module.check_target(module_root)
        with self.assertRaises(SystemExit):
            module.check_target(module_root.parent)
        module.check_target(module_root / "_site")
        module.check_target(Path(self.base).resolve() / "new-folder")


if __name__ == "__main__":
    unittest.main()
