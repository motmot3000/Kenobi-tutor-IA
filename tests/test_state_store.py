import errno
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import state_store
from state_store import DefaultPlan, StateStore

try:
    from test_server import sample_state
except ImportError:  # run as tests.test_state_store
    from tests.test_server import sample_state


class Store(StateStore):
    def __init__(self, root):
        (root / "default-state.json").write_text(json.dumps(sample_state()), encoding="utf-8")
        self.init_store(root / "runtime", DefaultPlan(root / "default-state.json"))


class StateStoreTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.store = Store(self.root)
        self.runtime = self.root / "runtime"
        self.state = sample_state()
        extra = json.loads(json.dumps(self.state["courses"][0]))
        extra["id"], extra["title"] = "git", "Git"
        self.state["courses"].append(extra)
        self.store.save_state(self.state)
        (self.runtime / "git" / "COURSE.md").write_text("# Git\n", encoding="utf-8")
        self.state["courses"] = self.state["courses"][:1]

    def tearDown(self):
        self.directory.cleanup()

    def test_a_removed_course_goes_to_the_trash_after_the_state_is_written(self):
        seen = []
        real = StateStore._trash_courses

        def trash(store, removed, courses=None):
            written = json.loads((self.runtime / "state.json").read_text(encoding="utf-8"))
            seen.append([course["id"] for course in written["courses"]])
            return real(store, removed, courses)

        with mock.patch.object(StateStore, "_trash_courses", trash):
            self.store.save_state(self.state)
        self.assertEqual(seen, [["python"]])
        (trashed,) = (self.runtime / "corbeille").iterdir()
        self.assertEqual(sorted(entry.name for entry in trashed.iterdir()), ["COURSE.md", "MEMORY.md", "course.json"])
        self.assertFalse((self.runtime / "git").exists())

    def test_a_failed_save_leaves_the_removed_course_where_it_was(self):
        before = (self.runtime / "state.json").read_bytes()
        real = state_store.atomic_write

        def full_disk(path, data, mode=None):
            if Path(path).name == "state.json":
                raise OSError(errno.ENOSPC, "No space left on device")
            return real(path, data, mode)

        with mock.patch("state_store.atomic_write", full_disk):
            with self.assertRaises(OSError):
                self.store.save_state(self.state)
        self.assertEqual((self.runtime / "state.json").read_bytes(), before)
        self.assertTrue((self.runtime / "git" / "COURSE.md").is_file())
        self.assertTrue((self.runtime / "git" / "MEMORY.md").is_file())
        self.assertFalse((self.runtime / "corbeille").exists())
        # Une fois la place revenue, le retrait réussit et la corbeille reçoit tout.
        self.store.save_state(self.state)
        (trashed,) = (self.runtime / "corbeille").iterdir()
        self.assertEqual(sorted(entry.name for entry in trashed.iterdir()), ["COURSE.md", "MEMORY.md", "course.json"])

    def test_a_trash_that_fails_does_not_undo_a_saved_state(self):
        with mock.patch("state_store.shutil.move", side_effect=OSError(errno.EIO, "I/O error")):
            self.store.save_state(self.state)
        written = json.loads((self.runtime / "state.json").read_text(encoding="utf-8"))
        self.assertEqual([course["id"] for course in written["courses"]], ["python"])
        self.assertTrue((self.runtime / "git" / "MEMORY.md").is_file())

    def test_the_folder_is_synced_once_the_file_is_in_place(self):
        target = self.root / "ecrit" / "fichier.json"
        seen = []
        with mock.patch("state_store.fsync_directory", lambda directory: seen.append((directory, target.read_bytes()))):
            state_store.atomic_write(target, b"{}", 0o600)
        self.assertEqual(seen, [(target.parent, b"{}")])

    def test_syncing_a_folder_that_cannot_be_opened_is_not_an_error(self):
        state_store.fsync_directory(self.root / "absent")
        with mock.patch("state_store.os.fsync", side_effect=OSError(errno.EINVAL, "no")):
            state_store.fsync_directory(self.root)


if __name__ == "__main__":
    unittest.main()
