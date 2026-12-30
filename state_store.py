"""L'état enregistré d'un apprenant : lecture, écriture atomique, étiquette de version, mémoires des cours, corbeille.

Partagé par le serveur auto-hébergé (server.py, un seul apprenant) et la version en ligne avec comptes (cloud/, un
état par compte) : une seule façon de lire et d'écrire un parcours.
"""

import hashlib
import json
import math
import os
import shutil
import tempfile
import threading
from datetime import datetime
from pathlib import Path

from memory import (COURSE_ID_RE, migrate_memory, offer_builtin_courses, render_course_memory, sync_builtin_plan,
                    validate_state)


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
        self._course_ids = None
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
        if self._course_ids is None and isinstance(state, dict):
            self._course_ids = {course.get("id") for course in state.get("courses") or [] if isinstance(course, dict)}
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

    def cached_tag(self):
        """L'étiquette, recalculée seulement si le fichier a changé : la page la demande toutes les 5 secondes."""
        try:
            info = self.state_path.stat()
        except OSError:
            return None
        key = (info.st_mtime_ns, info.st_size)
        if self._tag_cache[0] != key:
            self._tag_cache = (key, self.current_tag())
        return self._tag_cache[1]

    def serialize_state(self, state):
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
        validate_state(state)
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
                current = self.current_tag()
                if current and current != expected_tag:
                    raise StateConflict(current)
            self._write_locked(state, data)
        return state_tag(data)

    def update_state(self, change):
        """Modifie l'état enregistré sous verrou : `change(state)` le modifie en place, ou renvoie False pour rien."""
        with self.state_lock:
            state = self.load_state()
            if change(state) is False:
                return None
            data = self.serialize_state(state)
            self._write_locked(state, data)
        return state_tag(data)

    def replace_state(self, state):
        """Remplace tout l'état (import d'une sauvegarde), sans étiquette attendue."""
        data = self.serialize_state(state)
        with self.state_lock:
            self._write_locked(state, data)
        return state_tag(data)

    def _write_locked(self, state, data):
        kept = {course["id"] for course in state["courses"]}
        if self._course_ids is None and self.state_path.exists():
            self.load_state()
        removed = (self._course_ids or set()) - kept
        # La copie des cours retirés se lit avant l'écriture : après, l'ancien état n'existe plus.
        previous = self._removed_courses(removed) if removed else []
        self.before_write(state, data)
        atomic_write(self.state_path, data, self.file_mode)
        self._course_ids = kept
        if previous:
            self._trash_courses(removed, previous)
        for course in state["courses"]:
            markdown = render_course_memory(state, course).encode("utf-8")
            atomic_write(self.runtime_dir / course["id"] / "MEMORY.md", markdown, self.file_mode)
        self.after_write(state, data)

    def before_write(self, state, data):
        """Juste avant d'écrire un nouvel état (la version en ligne y garde une copie de l'ancien)."""

    def after_write(self, state, data):
        """Juste après l'écriture d'un nouvel état."""

    def trash_dir(self):
        return self.runtime_dir / "corbeille"

    def _removed_courses(self, removed):
        """Les cours qui vont quitter l'état, tels que le fichier enregistré les contient encore."""
        try:
            previous = _read_json(self.state_path.read_bytes())
        except (OSError, ValueError):
            return []
        courses = previous.get("courses") if isinstance(previous, dict) else None
        return [course for course in courses or []
                if isinstance(course, dict) and course.get("id") in removed
                and COURSE_ID_RE.fullmatch(str(course.get("id")))]

    def _trash_courses(self, removed, courses=None):
        """Un cours retiré de l'état part à la corbeille avec ses séances, sa mémoire et son document.

        Appelé après l'écriture de l'état : si la corbeille échoue, les fichiers restent dans le dossier du cours, rien
        n'est perdu et l'enregistrement, lui, a réussi.
        """
        if courses is None:
            courses = self._removed_courses(removed)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        for course in courses:
            course_id = course["id"]
            try:
                target = self.trash_dir() / f"{course_id}-{stamp}"
                target.mkdir(parents=True, exist_ok=True)
                atomic_write(target / "course.json",
                             (json.dumps(course, ensure_ascii=False, indent=2) + "\n").encode("utf-8"), self.file_mode)
                folder = self.runtime_dir / course_id
                if folder.is_dir():
                    for entry in folder.iterdir():
                        if entry.is_file():
                            shutil.move(str(entry), str(target / entry.name))
                    try:
                        folder.rmdir()
                    except OSError:
                        pass
            except OSError:
                continue
