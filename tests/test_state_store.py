import errno
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_state_store
    from tests import hermetic  # noqa: F401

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

    def test_a_number_json_cannot_write_does_not_lock_the_learner_out(self):
        # A state.json edited by hand: the page could not read NaN, and every save would then fail.
        course = self.state["courses"][0]
        course["memory"]["recalls"] = [{"id": "r", "items": [], "number": 7, "attempts": 8}]
        course["sessions"][0]["duration"] = 9
        course["sessions"][0]["messages"][0]["elapsed"] = 6
        written = json.dumps(self.state)
        for value, odd in ((7, "NaN"), (8, "1e999"), (9, "-Infinity"), (6, "Infinity")):
            self.assertEqual(written.count(f": {value}"), 1)
            written = written.replace(f": {value}", f": {odd}")
        self.store.state_path.write_text(written, encoding="utf-8")
        state = self.store.load_state()
        json.dumps(state, allow_nan=False)  # what the page receives is JSON
        self.assertEqual(state["courses"][0]["memory"]["recalls"], [{"id": "r", "items": []}])
        self.assertEqual(state["courses"][0]["sessions"][0]["duration"], 0)
        self.assertIsNone(state["courses"][0]["sessions"][0]["messages"][0]["elapsed"])
        self.store.save_state(state)
        self.assertNotIn("NaN", self.store.state_path.read_text(encoding="utf-8"))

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


class ShippedCourseTests(unittest.TestCase):
    """A course shipped after the learner started (here Git) joins the saved state once, also through a page opened
    before the update, which sends neither the new course nor the list of received courses."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        default = sample_state()
        git = json.loads(json.dumps(default["courses"][0]))
        git["id"], git["title"] = "git", "Git"
        default["courses"].append(git)
        default["builtinCourses"] = ["python", "git"]
        (root / "default-state.json").write_text(json.dumps(default), encoding="utf-8")
        self.store = StateStore()
        self.store.init_store(root / "runtime", DefaultPlan(root / "default-state.json"))
        self.store.runtime_dir.mkdir(parents=True)
        self.old_page = sample_state()  # what the learner had before Git was shipped
        self.store.state_path.write_text(json.dumps(self.old_page), encoding="utf-8")

    def tearDown(self):
        self.directory.cleanup()

    def written(self):
        return json.loads(self.store.state_path.read_text(encoding="utf-8"))

    def test_the_new_course_is_served_then_saved_with_the_list(self):
        self.assertEqual([course["id"] for course in self.store.load_state()["courses"]], ["python", "git"])
        self.store.save_state(json.loads(json.dumps(self.old_page)))
        self.assertEqual([course["id"] for course in self.written()["courses"]], ["python", "git"])
        self.assertEqual(self.written()["builtinCourses"], ["python", "git"])

    def test_a_page_opened_before_the_update_can_remove_the_new_course(self):
        self.store.save_state(json.loads(json.dumps(self.old_page)))  # Git joins the saved state
        self.store.save_state(json.loads(json.dumps(self.old_page)))  # the old page removes it, and sends no list
        self.assertEqual([course["id"] for course in self.written()["courses"]], ["python"])
        self.assertEqual(self.written()["builtinCourses"], ["python", "git"])
        self.assertEqual([course["id"] for course in self.store.load_state()["courses"]], ["python"])


if __name__ == "__main__":
    unittest.main()
