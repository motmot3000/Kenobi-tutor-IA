"""L'état enregistré d'un apprenant : lecture, écriture atomique, étiquette de version, mémoires des cours, corbeille.

Partagé par le serveur auto-hébergé (server.py, un seul apprenant) et la version en ligne avec comptes (cloud/, un
état par compte) : une seule façon de lire et d'écrire un parcours.
"""

import hashlib
import json
import math
import os
import re
import shutil
import sys
import tempfile
import threading
from datetime import datetime, timedelta
from pathlib import Path

from memory import (COURSE_ID_RE, migrate_memory, offer_builtin_courses, render_course_memory, sync_builtin_plan,
                    validate_state)

_MEMORY_DATE = re.compile(rb"^mis_a_jour: .*$", re.MULTILINE)


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


class StateConflict(Exception):
    """L'état a changé depuis que la page l'a lu (un appel par la passerelle vocale, un autre onglet) : elle doit le relire."""

    def __init__(self, tag):
        super().__init__("conflict")
        self.tag = tag


def _finite(text):
    value = float(text)
    return value if math.isfinite(value) else None


def _read_json(data):
    """The JSON of a state file. A number JSON cannot write back (NaN, 1e999: a file edited by hand) is read as nothing:
    the page could not read it, and no save would pass any more."""
    return json.loads(data.decode("utf-8"), parse_constant=_finite, parse_float=_finite)


def _courses(state):
    """The courses of a state, also of one written by hand: the entries that are an object with an id."""
    courses = state.get("courses") if isinstance(state, dict) else None
    return [course for course in (courses if isinstance(courses, list) else [])
            if isinstance(course, dict) and isinstance(course.get("id"), str)]


def state_tag(data):
    """Étiquette d'une version de l'état : l'empreinte des octets enregistrés."""
    return "k-" + hashlib.sha256(data).hexdigest()[:20]


def fsync_directory(directory):
    """Rend durable un renommage fait dans `directory` ; sans effet là où le système ne sait pas (Windows)."""
    if os.name == "nt":
        return
    try:
        descriptor = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    except OSError:
        pass  # certains systèmes de fichiers refusent : le fichier est déjà en place, seule la durabilité manque
    finally:
        os.close(descriptor)


def atomic_write(path, data, mode=None):
    """Écrit dans un fichier temporaire du même dossier, puis le met à sa place : jamais de fichier à moitié écrit."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_name = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=path.parent, prefix=f".{path.name}.", delete=False
        ) as temporary:
            temporary_name = temporary.name
            if mode is not None and os.name != "nt":
                os.fchmod(temporary.fileno(), mode)
            temporary.write(data)
            temporary.flush()
            os.fsync(temporary.fileno())
        os.replace(temporary_name, path)
        fsync_directory(path.parent)
    finally:
        if temporary_name and os.path.exists(temporary_name):
            os.unlink(temporary_name)


class DefaultPlan:
    """Le plan livré avec l'application (data/default-state.json), relu seulement s'il a changé."""

    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._cache = (None, None)

    def get(self):
        try:
            mtime = self.path.stat().st_mtime
            with self._lock:
                if self._cache[0] != mtime:
                    self._cache = (mtime, json.loads(self.path.read_text(encoding="utf-8")))
                return self._cache[1]
        except (OSError, ValueError):
            return None


class StateStore:
    """Un état de parcours sur disque : `state.json`, et à côté les mémoires `<cours>/MEMORY.md` et la corbeille."""

    def init_store(self, runtime_dir, default_plan, state_path=None, file_mode=None):
        self.runtime_dir = Path(runtime_dir)
        self.state_path = Path(state_path) if state_path else self.runtime_dir / "state.json"
        self.default_plan = default_plan
        self.default_state_path = default_plan.path
        self.file_mode = file_mode
        self.state_lock = threading.Lock()
        # What is known of the state file, each with the version of the file it was read from (`_version`).
        self._course_ids = (None, frozenset())
        self._tag_cache = (None, None)

    def default_state(self):
        return self.default_plan.get()

    def load_state(self):
        return self.load_state_with_tag()[0]

    def load_state_with_tag(self):
        """L'état enregistré et son étiquette de version (empreinte du fichier)."""
        if not self.state_path.exists():
            try:
                default_data = self.default_state_path.read_bytes()
            except FileNotFoundError as error:
                raise ApiError(500, "Le fichier default-state.json est introuvable.") from error
            atomic_write(self.state_path, default_data, self.file_mode)
        raw = self.state_path.read_bytes()
        try:
            state = _read_json(raw)
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ApiError(500, "Le fichier d’état ne contient pas un JSON valide.") from error
        if isinstance(state, dict):
            try:
                sync_builtin_plan(state, self.default_state())
            except (KeyError, TypeError, AttributeError):
                pass  # état écrit à la main et incomplet : il est servi tel quel, la validation le dira
            offer_builtin_courses(state, self.default_state())
            migrate_memory(state)
        return state, state_tag(raw)

    def current_tag(self):
        try:
            return state_tag(self.state_path.read_bytes())
        except OSError:
            return None

    def _version(self):
        """What tells two versions of the state file apart without reading them, or None without a file. The inode counts:
        each save makes a new file, and a coarse clock may give two of them the same date."""
        try:
            info = self.state_path.stat()
        except OSError:
            return None
        return info.st_mtime_ns, info.st_size, info.st_ino

    def cached_tag(self):
        """L'étiquette, recalculée seulement si le fichier a changé : la page la demande toutes les 5 secondes."""
        version = self._version()
        if version is None:
            return None
        known, tag = self._tag_cache
        if known != version:
            tag = self.current_tag()
            self._tag_cache = (version, tag)
        return tag

    def serialize_state(self, state):
        # Once: what comes next aligns a valid state on the shipped plan and repairs it, it cannot make it invalid.
        validate_state(state)
        if "builtinCourses" not in state:
            # Une page ouverte avant que l'état ne garde cette liste ne la renvoie pas : celle du fichier vaut, sinon un
            # cours livré qu'elle vient de retirer reviendrait.
            stored = self._stored_builtin_courses()
            if stored is not None:
                state["builtinCourses"] = stored
        sync_builtin_plan(state, self.default_state())
        offer_builtin_courses(state, self.default_state())
        migrate_memory(state)
        return (json.dumps(state, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")

    def _stored_builtin_courses(self):
        try:
            stored = _read_json(self.state_path.read_bytes())
        except (OSError, ValueError):
            return None
        offered = stored.get("builtinCourses") if isinstance(stored, dict) else None
        return offered if isinstance(offered, list) else None

    def save_state(self, state, expected_tag=None):
        """Enregistre l'état de la page. Avec `expected_tag`, refuse (StateConflict) si l'état a changé entre-temps."""
        data = self.serialize_state(state)
        with self.state_lock:
            if expected_tag:
                current = self.cached_tag()
                if current and current != expected_tag:
                    raise StateConflict(current)
            return self._write_locked(state, data)

    def update_state(self, change):
        """Modifie l'état enregistré sous verrou : `change(state)` le modifie en place, ou renvoie False pour rien."""
        with self.state_lock:
            state = self.load_state()
            if change(state) is False:
                return None
            return self._write_locked(state, self.serialize_state(state))

    def replace_state(self, state):
        """Remplace tout l'état (import d'une sauvegarde), sans étiquette attendue."""
        data = self.serialize_state(state)
        with self.state_lock:
            return self._write_locked(state, data)

    def _write_locked(self, state, data):
        """Writes the state and returns its tag. A removed course goes to the trash with its sessions, its memory and its
        document: the copy of its sessions comes first, they are nowhere else once the state is written."""
        kept = {course["id"] for course in state["courses"]}
        copies = {}
        try:
            self._copy_to_trash(self._saved_course_ids() - kept, copies)
            self.before_write(state, data)
            atomic_write(self.state_path, data, self.file_mode)
        except BaseException:
            for folder in copies.values():
                shutil.rmtree(folder, ignore_errors=True)
            raise
        version, tag = self._version(), state_tag(data)
        self._course_ids, self._tag_cache = (version, kept), (version, tag)
        # The state is saved: what fails from here on is traced, and the page is not told that nothing was.
        for course_id, folder in copies.items():
            self._attempt("fichiers d’un cours retiré", self._move_files, course_id, folder)
        for course in state["courses"]:
            self._attempt("mémoire d’un cours", self._write_memory, state, course)
        self._attempt("suite de l’enregistrement", self.after_write, state, data)
        return tag

    @staticmethod
    def _attempt(what, action, *args):
        try:
            action(*args)
        except Exception as error:
            print(f"Kenobi : {what} : {type(error).__name__}", file=sys.stderr, flush=True)

    def _write_memory(self, state, course):
        """MEMORY.md of a course, written again only when it says something else than another date: a page saves at every
        message, and changes one course at most."""
        path = self.runtime_dir / course["id"] / "MEMORY.md"
        markdown = render_course_memory(state, course).encode("utf-8")
        stored = path.read_bytes() if path.is_file() else b""
        if _MEMORY_DATE.sub(b"", stored, count=1) != _MEMORY_DATE.sub(b"", markdown, count=1):
            atomic_write(path, markdown, self.file_mode)

    def before_write(self, state, data):
        """Juste avant d'écrire un nouvel état (la version en ligne y garde une copie de l'ancien)."""

    def after_write(self, state, data):
        """Juste après l'écriture d'un nouvel état."""

    def trash_dir(self):
        return self.runtime_dir / "corbeille"

    def _saved_course_ids(self):
        """The courses of the saved file, read again when it is not the one this server wrote last. Under `state_lock`."""
        version = self._version()
        if version is None:
            return frozenset()
        if self._course_ids[0] != version:
            state = self.load_state()
            self._course_ids = (version, {course["id"] for course in _courses(state)})
        return self._course_ids[1]

    def _copy_to_trash(self, removed, copies):
        """Copies the courses `removed` to the trash, as the saved file still has them; `copies` receives their folders."""
        if not removed:
            return
        for course in _courses(_read_json(self.state_path.read_bytes())):
            course_id = course["id"]
            if course_id in removed and COURSE_ID_RE.fullmatch(course_id):
                copies[course_id] = self._new_trash_folder(course_id)
                atomic_write(copies[course_id] / "course.json",
                             (json.dumps(course, ensure_ascii=False, indent=2) + "\n").encode("utf-8"), self.file_mode)

    def _new_trash_folder(self, course_id):
        """« <course>-<date>-<time> », never a folder that exists: a course removed twice in a second has two copies."""
        moment = datetime.now()
        while True:
            folder = self.trash_dir() / f"{course_id}-{moment:%Y%m%d-%H%M%S}"
            try:
                folder.mkdir(parents=True)
                return folder
            except FileExistsError:
                moment += timedelta(seconds=1)

    def _move_files(self, course_id, target):
        folder = self.runtime_dir / course_id
        if folder.is_dir():
            for entry in folder.iterdir():
                if entry.is_file():
                    shutil.move(str(entry), str(target / entry.name))
            try:
                folder.rmdir()
            except OSError:
                pass
