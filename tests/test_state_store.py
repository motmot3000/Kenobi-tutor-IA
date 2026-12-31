import copy
import errno
import io
import json
import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_state_store
    from tests import hermetic  # noqa: F401

import state_store
from state_store import DefaultPlan, StateStore

try:
    from test_memory import written_by_the_application
    from test_server import sample_state
except ImportError:  # run as tests.test_state_store
    from tests.test_memory import written_by_the_application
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
        self.both = self.with_git("Git")
        self.store.save_state(copy.deepcopy(self.both))
        (self.runtime / "git" / "COURSE.md").write_text("# Git\n", encoding="utf-8")

    def tearDown(self):
        self.directory.cleanup()

    def with_git(self, title):
        state = copy.deepcopy(self.state)
        state["courses"].append({**copy.deepcopy(state["courses"][0]), "id": "git", "title": title})
        return state

    def trashed(self):
        folder = self.runtime / "corbeille"
        return sorted(folder.iterdir()) if folder.is_dir() else []

    def failing_write(self, name, error):
        """atomic_write as it is, except for the files called `name`."""
        real = state_store.atomic_write

        def write(path, data, mode=None):
            if Path(path).name == name:
                raise error
            return real(path, data, mode)
        return mock.patch("state_store.atomic_write", write)

    def test_a_removed_course_goes_to_the_trash_with_its_files(self):
        self.store.save_state(self.state)
        (trashed,) = self.trashed()
        self.assertEqual(sorted(entry.name for entry in trashed.iterdir()), ["COURSE.md", "MEMORY.md", "course.json"])
        self.assertEqual(json.loads((trashed / "course.json").read_text(encoding="utf-8")), self.both["courses"][1])
        self.assertFalse((self.runtime / "git").exists())

    def test_a_removed_course_leaves_only_once_its_sessions_are_in_the_trash(self):
        before = (self.runtime / "state.json").read_bytes()
        with self.failing_write("course.json", OSError(errno.ENOSPC, "No space left on device")):
            with self.assertRaises(OSError):  # the page says that nothing was saved, and keeps the course
                self.store.save_state(copy.deepcopy(self.state))
        self.assertEqual((self.runtime / "state.json").read_bytes(), before)
        self.assertEqual(self.trashed(), [])
        self.assertTrue((self.runtime / "git" / "COURSE.md").is_file())

    def test_a_course_removed_twice_in_the_same_second_keeps_its_two_copies(self):
        with mock.patch("state_store.datetime", mock.Mock(now=lambda: datetime(2026, 12, 30, 23, 59, 59))):
            for title in ("Git, premier essai", "Git, second essai"):
                self.store.save_state(self.with_git(title))
                self.store.save_state(copy.deepcopy(self.state))
        self.assertEqual([folder.name for folder in self.trashed()], ["git-20261230-235959", "git-20261231-000000"])
        self.assertEqual([json.loads((folder / "course.json").read_text(encoding="utf-8"))["title"] for folder in self.trashed()],
                         ["Git, premier essai", "Git, second essai"])

    def test_the_trash_follows_the_saved_file_not_what_the_server_remembers(self):
        # A copy put back by hand, or a course added while the server was starting: what the file holds is what counts.
        self.store.save_state(copy.deepcopy(self.state))
        self.store.state_path.write_text(json.dumps(self.with_git("Git, remis en place")), encoding="utf-8")
        self.store.save_state(copy.deepcopy(self.state))
        self.assertEqual(sorted(json.loads((folder / "course.json").read_text(encoding="utf-8"))["title"] for folder in self.trashed()),
                         ["Git", "Git, remis en place"])

    def test_what_the_application_writes_comes_back_as_it_was(self):
        written = written_by_the_application()
        self.store.save_state(copy.deepcopy(written))
        stored = self.store.load_state()
        self.assertEqual(stored["later"], written["later"])
        for key in ("sessions", "memory", "tools", "later"):
            with self.subTest(key=key):
                self.assertEqual(stored["courses"][0][key], written["courses"][0][key])

    def test_an_unreadable_state_file_is_not_overwritten(self):
        self.store.state_path.write_text('{"version": 1, "courses": [', encoding="utf-8")
        with self.assertRaisesRegex(state_store.ApiError, "JSON valide"):
            self.store.save_state(copy.deepcopy(self.state))
        self.assertEqual(self.store.state_path.read_text(encoding="utf-8"), '{"version": 1, "courses": [')

    def test_a_save_checks_the_state_once_and_writes_only_the_memories_that_changed(self):
        written, checks = [], []
        real_write, real_check = state_store.atomic_write, state_store.validate_state

        def save(state):
            written.clear()
            checks.clear()
            with mock.patch("state_store.atomic_write", lambda path, *rest: (written.append(path), real_write(path, *rest))), \
                    mock.patch("state_store.validate_state", lambda value: (checks.append(1), real_check(value))):
                self.store.save_state(copy.deepcopy(state))
            self.assertEqual(len(checks), 1)
            return [str(path.relative_to(self.runtime)) for path in written]

        self.both["updatedAt"] = self.both["courses"][0]["updatedAt"] = "2026-11-04T10:00:00Z"  # as each save of the page does
        self.assertEqual(save(self.both), ["state.json"])
        self.both["courses"][1]["memory"]["notes"] = "À revoir."
        self.assertEqual(save(self.both), ["state.json", "git/MEMORY.md"])
        self.assertIn("À revoir.", (self.runtime / "git" / "MEMORY.md").read_text(encoding="utf-8"))
        (self.runtime / "python" / "MEMORY.md").unlink()
        (self.runtime / "git" / "MEMORY.md").write_text("Modifié à la main.", encoding="utf-8")
        self.assertEqual(save(self.both), ["state.json", "python/MEMORY.md", "git/MEMORY.md"])

    def test_what_fails_after_the_state_is_written_does_not_undo_the_save(self):
        self.both["courses"][0]["memory"]["notes"] = self.both["courses"][1]["memory"]["notes"] = "Note de fin."
        real = state_store.render_course_memory

        def render(state, course):
            if course["id"] == "python":
                raise OSError(errno.EIO, "SECRET-DISQUE")
            return real(state, course)

        with mock.patch("state_store.render_course_memory", render), \
                mock.patch.object(Store, "after_write", side_effect=OSError(errno.ENOSPC, "SECRET-RÉSUMÉ")), \
                mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
            tag = self.store.save_state(copy.deepcopy(self.both))
        self.assertEqual(self.store.current_tag(), tag)
        self.assertIn("Note de fin.", self.store.state_path.read_text(encoding="utf-8"))
        self.assertIn("Note de fin.", (self.runtime / "git" / "MEMORY.md").read_text(encoding="utf-8"))  # the others are written
        self.assertEqual(len(stderr.getvalue().strip().splitlines()), 2)
        self.assertEqual(stderr.getvalue().count("OSError"), 2)
        self.assertNotIn("SECRET", stderr.getvalue())
        self.store.save_state(copy.deepcopy(self.both))  # the next save catches up
        self.assertIn("Note de fin.", (self.runtime / "python" / "MEMORY.md").read_text(encoding="utf-8"))

    def test_the_cheap_tag_tells_two_saves_apart_whatever_the_clock_says(self):
        # Same size, same date: a file system with a coarse clock gives two saves in a row the same one.
        self.store.save_state(copy.deepcopy(self.both))
        before = self.store.state_path.stat()
        self.both["courses"][0]["memory"]["notes"] = "note Initiale."
        self.store.cached_tag()
        tag = self.store.save_state(copy.deepcopy(self.both))
        os.utime(self.store.state_path, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.assertEqual(self.store.state_path.stat().st_size, before.st_size)
        self.assertEqual(self.store.cached_tag(), tag)
        self.assertEqual(self.store.current_tag(), tag)

    def test_a_failed_save_leaves_the_removed_course_where_it_was(self):
        before = (self.runtime / "state.json").read_bytes()
        with self.failing_write("state.json", OSError(errno.ENOSPC, "No space left on device")):
            with self.assertRaises(OSError):
                self.store.save_state(self.state)
        self.assertEqual((self.runtime / "state.json").read_bytes(), before)
        self.assertTrue((self.runtime / "git" / "COURSE.md").is_file())
        self.assertTrue((self.runtime / "git" / "MEMORY.md").is_file())
        self.assertEqual(self.trashed(), [])
        # Une fois la place revenue, le retrait réussit et la corbeille reçoit tout.
        self.store.save_state(self.state)
        (trashed,) = self.trashed()
        self.assertEqual(sorted(entry.name for entry in trashed.iterdir()), ["COURSE.md", "MEMORY.md", "course.json"])

    def test_a_trash_that_fails_does_not_undo_a_saved_state(self):
        with mock.patch("state_store.shutil.move", side_effect=OSError(errno.EIO, "I/O error")), \
                mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
            self.store.save_state(self.state)
        self.assertIn("OSError", stderr.getvalue())
        written = json.loads((self.runtime / "state.json").read_text(encoding="utf-8"))
        self.assertEqual([course["id"] for course in written["courses"]], ["python"])
        self.assertTrue((self.runtime / "git" / "MEMORY.md").is_file())
        self.assertTrue((self.trashed()[0] / "course.json").is_file())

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
