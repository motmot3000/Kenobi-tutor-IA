"""Validation de l'état Kenobi, plan du parcours livré avec l'application et génération des mémoires de cours."""

import copy
import json
import re
import unicodedata


COURSE_ID_RE = re.compile(r"[a-z0-9-]{1,100}")  # it names a folder
# Any other id of the state: what the application writes (« m0-boucles », « session-1793… », « message-<uuid> »), with
# some room for a hand-written state. Nothing that closes an HTML attribute, breaks a line or climbs a folder.
ITEM_ID_RE = re.compile(r"(?!\.)[^\x00-\x1f\x7f<>\"'&`/\\]{1,200}")
LESSON_STATUSES = {"done", "current", "todo", "review"}  # « review » is only read: the page writes the three others
SESSION_STATUSES = ("active", "completed")
MESSAGE_ROLES = ("user", "tutor", "assistant", "kenobi")  # the last three are Kenobi (tutor.py, core.js)
# Niveaux d'une notion suivie dans la mémoire, du plus fragile au plus solide : le rang est la position.
SKILL_LEVELS = ("difficulte", "fragile", "acquis", "solide")
SKILL_TITLES = {"difficulte": "En difficulté", "fragile": "Fragiles", "acquis": "Acquises", "solide": "Solides"}
# Ce que la mémoire gardait avant le profil : listes « acquis » et « à revoir », révisions espacées J+N.
LEGACY_MEMORY_KEYS = ("acquired", "toReview", "reviews")
# Une révision à la demande (memory.recalls) : à faire, ou faite (elle reste alors pour le numéro des suivantes).
RECALL_STATUSES = ("todo", "done")

# Anciens identifiants des leçons du parcours Python livré avec l'application (leçons renommées le 2026-11-14 et le
# 2026-12-30) : une leçon renommée garde sa progression et ses séances. Une leçon refaite, elle, a un identifiant neuf.
FORMER_LESSON_IDS = {
    "mimo-basics": "m0-premiers-pas",
    "mimo-types": "m0-types",
    "mimo-conditions": "m0-conditions",
    "mimo-loops": "m0-boucles",
    "mimo-lists": "m0-listes",
    "mimo-list-ops": "m0-listes-operations",
    "mimo-strings": "m0-chaines",
    "mimo-functions": "m0-fonctions",
    "mimo-collections": "m0-collections",
    "mimo-comprehensions": "m0-comprehensions",
    "mimo-classes": "m0-classes",
    "mimo-oop": "m0-heritage",
    "mimo-modules": "m0-modules",
    "mimo-errors": "m0-exceptions",
    "mimo-diagnostic": "m0-projet-nombre",
    "m5-venv": "m3-venv",
    # Another project since 2027-01-02: whoever finished the former module 1 is not sent back to the new one.
    "m1-projet-duel": "m1-projet-frais",
}
PLAN_COURSE_FIELDS = ("title", "shortTitle", "description", "level", "goals")
PLAN_MODULE_FIELDS = ("id", "title", "description", "brief", "source")
PLAN_LESSON_FIELDS = ("id", "title", "duration", "objectives", "kind")
# Le seul cours livré avec l'application avant que l'état ne garde la liste des cours livrés qu'il a reçus
# (`builtinCourses`, 2026-12-05) : absent d'un état plus ancien, il a été retiré par l'apprenant et ne revient pas.
FIRST_BUILTIN_COURSES = ("python",)


class StateValidationError(ValueError):
    """État JSON non conforme au contrat Kenobi. `str(error)` est une phrase pour la personne qui importe ou enregistre
    la sauvegarde ; `detail` garde le chemin technique (« state.courses doit être un tableau. »), pour les journaux."""

    def __init__(self, message, detail=""):
        super().__init__(message)
        self.detail = detail or message


# Ce que dit une phrase de validation, sans nom de champ : le nom courant de chaque clé de l'état. Les clés qui existent à
# plusieurs niveaux (id, title…) portent aussi celui de leur conteneur. Même texte dans browser/memory.js.
_KEY_NAMES = {
    "activeCourseId": "le cours ouvert", "courses": "la liste des cours", "id": "l’identifiant", "title": "le titre",
    "description": "la description", "updatedAt": "la date de mise à jour", "goals": "les objectifs du cours",
    "tools": "les outils du cours", "language": "le langage des outils", "file": "le fichier des outils",
    "modules": "la liste des modules", "brief": "la présentation du module", "source": "le titre d’origine du module",
    "lessons": "la liste des leçons", "objectives": "les objectifs de la leçon", "duration": "la durée",
    "status": "l’état", "sessions": "la liste des séances", "startedAt": "la date de début",
    "lessonId": "la leçon", "summary": "le résumé", "messages": "la liste des messages",
    "role": "l’auteur d’un message", "createdAt": "la date d’un message", "content": "le texte d’un message",
    "memory": "la mémoire du cours", "lastSessionId": "la dernière séance de la mémoire", "acquired": "les points acquis",
    "toReview": "les points à revoir", "nextFocus": "la prochaine étape", "notes": "les notes",
    "facts": "ce que Kenobi a retenu", "reviews": "les révisions prévues", "item": "la notion d’une révision",
    "due": "la date d’une révision", "kind": "le type de la leçon", "profile": "le profil de l’apprenant",
    "skills": "les notions suivies", "name": "le nom d’une notion", "level": "le niveau d’une notion",
    "journal": "les leçons faites", "date": "la date d’une leçon faite", "note": "la note",
    "recallId": "la révision à la demande d’une séance", "recalls": "les révisions à la demande",
    "items": "les notions d’une révision à la demande", "number": "le numéro d’une révision à la demande",
    "attempts": "le nombre d’essais d’une révision à la demande", "madeAt": "la date d’une révision à la demande",
    "triedAt": "la date du dernier essai d’une révision à la demande",
    "doneAt": "la date de fin d’une révision à la demande",
}
_CONTAINER_NAMES = {
    "state": "de la sauvegarde", "courses": "d’un cours", "modules": "d’un module", "lessons": "d’une leçon",
    "sessions": "d’une séance", "messages": "d’un message", "reviews": "d’une révision", "skills": "d’une notion",
    "journal": "d’une leçon faite", "recalls": "d’une révision à la demande",
}
_AT_SEVERAL_LEVELS = {"id", "title", "description", "updatedAt", "status", "duration", "summary", "note", "lessonId"}
_PATH_PART = re.compile(r"([A-Za-z]+)(?:\[[0-9]+\])?")


def _what(path):
    """Le nom courant de ce que désigne un chemin de l'état (« le titre d'une leçon »)."""
    parts = path.split(".")
    last = _PATH_PART.fullmatch(parts[-1])
    key = last.group(1) if last else parts[-1]
    name = _KEY_NAMES.get(key, "une valeur")
    if key in _AT_SEVERAL_LEVELS and len(parts) > 1:
        container = _PATH_PART.fullmatch(parts[-2])
        name += " " + _CONTAINER_NAMES.get(container.group(1) if container else parts[-2], "")
    return name.rstrip()


def _invalid(rule, path, detail):
    """L'erreur de validation : une phrase sans nom de champ, et le détail technique à part."""
    what = _what(path)
    many = what.startswith("les ")  # le sujet est au pluriel : « les points acquis contiennent… »
    if path == "state":
        message = "Ce fichier n’est pas une sauvegarde de Kenobi."
    elif rule == "version":
        message = "Cette sauvegarde vient d’une autre version de Kenobi : elle ne peut pas être lue ici."
    elif rule == "unique":
        message = "Cette sauvegarde est incohérente : deux cours ont le même identifiant."
    elif rule == "active":
        message = "Cette sauvegarde est incohérente : le cours ouvert n’existe pas dans la liste des cours."
    elif rule == "missing":
        message = f"Cette sauvegarde est incomplète : {what} {'manquent' if many else 'manque'}."
    elif rule == "characters":
        message = f"Cette sauvegarde est abîmée : {what} {'contiennent' if many else 'contient'} des caractères interdits."
    elif rule == "value":
        message = f"Cette sauvegarde est abîmée : {what} {'ont' if many else 'a'} une valeur inconnue."
    elif path.endswith("]"):
        message = f"Cette sauvegarde est incomplète : {what} {'contiennent' if many else 'contient'} une valeur illisible."
    else:
        message = f"Cette sauvegarde est incomplète : {what} {'sont illisibles' if many else 'est illisible'}."
    return StateValidationError(message, detail)


def _mapping(value, path):
    if not isinstance(value, dict):
        raise _invalid("type", path, f"{path} doit être un objet.")
    return value


def _string(value, path, *, nonempty=False):
    if not isinstance(value, str) or (nonempty and not value.strip()):
        suffix = " non vide" if nonempty else ""
        raise _invalid("type", path, f"{path} doit être une chaîne{suffix}.")
    return value


def _is_number(value):
    """A number both versions read the same: finite (JSON writes neither NaN nor the infinities), 2**53 at most."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and -2 ** 53 <= value <= 2 ** 53


def _duration(value, path):
    if not isinstance(value, str) and not _is_number(value):
        raise _invalid("type", path, f"{path} doit être une chaîne ou un nombre.")
    return value


def _number(value, path):
    if not _is_number(value):
        raise _invalid("type", path, f"{path} doit être un nombre.")
    return value


def _string_list(value, path):
    if not isinstance(value, list):
        raise _invalid("type", path, f"{path} doit être un tableau.")
    for index, item in enumerate(value):
        _string(item, f"{path}[{index}]")
    return value


def _required_string(mapping, key, path, *, nonempty=False):
    if key not in mapping:
        raise _invalid("missing", f"{path}.{key}", f"{path}.{key} est requis.")
    return _string(mapping[key], f"{path}.{key}", nonempty=nonempty)


def _required_id(mapping, path):
    value = _required_string(mapping, "id", path, nonempty=True)
    if not ITEM_ID_RE.fullmatch(value):
        raise _invalid("characters", f"{path}.id",
                       f"{path}.id contient un caractère interdit ou dépasse 200 caractères.")
    return value


def validate_state(state):
    """Valide l'état complet et le renvoie sans le modifier."""
    _mapping(state, "state")
    # 1.0 est accepté : JavaScript lit « 1.0 » comme 1 et ne peut pas le distinguer (voir browser/memory.js).
    version = state.get("version")
    if isinstance(version, bool) or not isinstance(version, (int, float)) or version != 1:
        raise _invalid("version", "state.version", "state.version doit être égal à 1.")
    active_course_id = _required_string(state, "activeCourseId", "state")
    courses = state.get("courses")
    if not isinstance(courses, list):
        raise _invalid("type", "state.courses", "state.courses doit être un tableau.")
    if "updatedAt" in state:
        _string(state["updatedAt"], "state.updatedAt")

    course_ids = []
    for course_index, course in enumerate(courses):
        path = f"state.courses[{course_index}]"
        _mapping(course, path)
        course_id = _required_string(course, "id", path, nonempty=True)
        if not COURSE_ID_RE.fullmatch(course_id):
            raise _invalid("characters", f"{path}.id",
                           f"{path}.id ne peut contenir que les caractères a-z, 0-9 et - (100 au plus).")
        course_ids.append(course_id)
        for key in ("title", "description"):
            _required_string(course, key, path)
        if "updatedAt" in course:
            _string(course["updatedAt"], f"{path}.updatedAt")
        if "goals" in course:
            _string_list(course["goals"], f"{path}.goals")
        if "tools" in course:
            tools = _mapping(course["tools"], f"{path}.tools")
            for key in ("language", "file"):
                if key in tools:
                    _string(tools[key], f"{path}.tools.{key}")

        modules = course.get("modules")
        if not isinstance(modules, list):
            raise _invalid("type", f"{path}.modules", f"{path}.modules doit être un tableau.")
        for module_index, module in enumerate(modules):
            module_path = f"{path}.modules[{module_index}]"
            _mapping(module, module_path)
            _required_id(module, module_path)
            for key in ("title", "description"):
                _required_string(module, key, module_path)
            for key in ("brief", "source"):
                if key in module:
                    _string(module[key], f"{module_path}.{key}")
            lessons = module.get("lessons")
            if not isinstance(lessons, list):
                raise _invalid("type", f"{module_path}.lessons", f"{module_path}.lessons doit être un tableau.")
            for lesson_index, lesson in enumerate(lessons):
                lesson_path = f"{module_path}.lessons[{lesson_index}]"
                _mapping(lesson, lesson_path)
                _required_id(lesson, lesson_path)
                _required_string(lesson, "title", lesson_path)
                if "objectives" in lesson:
                    _string_list(lesson["objectives"], f"{lesson_path}.objectives")
                if "kind" in lesson:
                    _string(lesson["kind"], f"{lesson_path}.kind")
                if "duration" not in lesson:
                    raise _invalid("missing", f"{lesson_path}.duration", f"{lesson_path}.duration est requis.")
                _duration(lesson["duration"], f"{lesson_path}.duration")
                status = _required_string(lesson, "status", lesson_path)
                if status not in LESSON_STATUSES:
                    allowed = ", ".join(sorted(LESSON_STATUSES))
                    raise _invalid("value", f"{lesson_path}.status", f"{lesson_path}.status doit valoir : {allowed}.")

        sessions = course.get("sessions")
        if not isinstance(sessions, list):
            raise _invalid("type", f"{path}.sessions", f"{path}.sessions doit être un tableau.")
        for session_index, session in enumerate(sessions):
            session_path = f"{path}.sessions[{session_index}]"
            _mapping(session, session_path)
            _required_id(session, session_path)
            for key in (
                "title",
                "startedAt",
                "updatedAt",
                "status",
                "lessonId",
                "summary",
            ):
                _required_string(session, key, session_path)
            if "duration" not in session:
                raise _invalid("missing", f"{session_path}.duration", f"{session_path}.duration est requis.")
            _duration(session["duration"], f"{session_path}.duration")
            if "recallId" in session:
                _string(session["recallId"], f"{session_path}.recallId")
            messages = session.get("messages")
            if not isinstance(messages, list):
                raise _invalid("type", f"{session_path}.messages", f"{session_path}.messages doit être un tableau.")
            for message_index, message in enumerate(messages):
                message_path = f"{session_path}.messages[{message_index}]"
                _mapping(message, message_path)
                _required_id(message, message_path)
                for key in ("role", "createdAt", "content"):
                    _required_string(message, key, message_path)

        memory = _mapping(course.get("memory"), f"{path}.memory")
        if "lastSessionId" not in memory:
            raise _invalid("missing", f"{path}.memory.lastSessionId", f"{path}.memory.lastSessionId est requis.")
        last_session_id = memory["lastSessionId"]
        if last_session_id is not None:
            _string(last_session_id, f"{path}.memory.lastSessionId")
        # Les listes d'avant le profil sont encore lues : une sauvegarde ancienne reste valide, migrate_memory les range.
        for key in ("acquired", "toReview"):
            if key in memory:
                _string_list(memory[key], f"{path}.memory.{key}")
        for key in ("nextFocus", "notes"):
            _required_string(memory, key, f"{path}.memory")
        for key in ("facts", "profile"):
            if key in memory:
                _string_list(memory[key], f"{path}.memory.{key}")
        if "reviews" in memory:
            reviews = memory["reviews"]
            if not isinstance(reviews, list):
                raise _invalid("type", f"{path}.memory.reviews", f"{path}.memory.reviews doit être un tableau.")
            for review_index, review in enumerate(reviews):
                review_path = f"{path}.memory.reviews[{review_index}]"
                _mapping(review, review_path)
                _required_string(review, "item", review_path, nonempty=True)
                _required_string(review, "due", review_path, nonempty=True)
        if "skills" in memory:
            skills = memory["skills"]
            if not isinstance(skills, list):
                raise _invalid("type", f"{path}.memory.skills", f"{path}.memory.skills doit être un tableau.")
            for skill_index, skill in enumerate(skills):
                skill_path = f"{path}.memory.skills[{skill_index}]"
                _mapping(skill, skill_path)
                _required_string(skill, "name", skill_path, nonempty=True)
                level = _required_string(skill, "level", skill_path)
                if level not in SKILL_LEVELS:
                    allowed = ", ".join(SKILL_LEVELS)
                    raise _invalid("value", f"{skill_path}.level", f"{skill_path}.level doit valoir : {allowed}.")
                for key in ("note", "updatedAt", "lessonId"):
                    if key in skill:
                        _string(skill[key], f"{skill_path}.{key}")
        if "journal" in memory:
            journal = memory["journal"]
            if not isinstance(journal, list):
                raise _invalid("type", f"{path}.memory.journal", f"{path}.memory.journal doit être un tableau.")
            for entry_index, entry in enumerate(journal):
                entry_path = f"{path}.memory.journal[{entry_index}]"
                _mapping(entry, entry_path)
                _required_id(entry, entry_path)
                _required_string(entry, "title", entry_path)
                _required_string(entry, "date", entry_path, nonempty=True)
                if "note" in entry:
                    _string(entry["note"], f"{entry_path}.note")
        if "recalls" in memory:
            recalls = memory["recalls"]
            if not isinstance(recalls, list):
                raise _invalid("type", f"{path}.memory.recalls", f"{path}.memory.recalls doit être un tableau.")
            for recall_index, recall in enumerate(recalls):
                recall_path = f"{path}.memory.recalls[{recall_index}]"
                _mapping(recall, recall_path)
                _required_id(recall, recall_path)
                if "items" not in recall:
                    raise _invalid("missing", f"{recall_path}.items", f"{recall_path}.items est requis.")
                _string_list(recall["items"], f"{recall_path}.items")
                if "status" in recall and _string(recall["status"], f"{recall_path}.status") not in RECALL_STATUSES:
                    allowed = ", ".join(RECALL_STATUSES)
                    raise _invalid("value", f"{recall_path}.status", f"{recall_path}.status doit valoir : {allowed}.")
                for key in ("number", "attempts"):
                    if key in recall:
                        _number(recall[key], f"{recall_path}.{key}")
                for key in ("madeAt", "triedAt", "doneAt"):
                    if key in recall:
                        _string(recall[key], f"{recall_path}.{key}")

    if len(course_ids) != len(set(course_ids)):
        raise _invalid("unique", "state.courses", "Les identifiants de cours doivent être uniques.")
    if active_course_id not in course_ids and (courses or active_course_id):
        raise _invalid("active", "state.activeCourseId", "state.activeCourseId doit désigner un cours existant.")
    return state


def sync_builtin_plan(state, default_state):
    """Le plan d'un cours livré avec l'application suit data/default-state.json ; la progression reste celle de
    l'état. Un cours de l'état est concerné s'il a le même identifiant et au moins une leçon connue (ou un ancien
    identifiant) : titres, durées, objectifs et ordre viennent de l'application, statuts et séances de l'apprenant.
    Une page restée ouverte sur un ancien plan ne peut donc pas le réenregistrer. Une séance en cours dont la leçon a
    quitté le plan se termine : « Reprendre » mène à la leçon suivante. Renvoie True si l'état a changé."""
    changed = False
    references = {course.get("id"): course for course in (default_state or {}).get("courses") or [] if isinstance(course, dict)}
    for course in state.get("courses") or []:
        reference = copy.deepcopy(references.get(course.get("id")))
        if not reference:
            continue
        plan_ids = {lesson["id"] for _, lesson in _lessons(reference)}
        moved = {old: new for old, new in FORMER_LESSON_IDS.items() if new in plan_ids}
        current = [lesson for _, lesson in _lessons(course)]
        if not any(lesson.get("id") in plan_ids or lesson.get("id") in moved for lesson in current):
            continue  # un cours importé qui porte le même identifiant
        done = {moved.get(lesson.get("id"), lesson.get("id")) for lesson in current if lesson.get("status") == "done"}
        current_ids = [lesson.get("id") for lesson in current]
        modules = []
        for module in reference.get("modules") or []:
            lessons = [{**{key: lesson[key] for key in PLAN_LESSON_FIELDS if key in lesson},
                        "status": "done" if lesson["id"] in done else "todo"} for lesson in module.get("lessons") or []]
            # Une leçon arrivée après coup dans un module dont le projet (sa dernière leçon) est déjà validé : elle est
            # passée. Une leçon renommée n'arrive pas : l'apprenant l'avait déjà, elle garde son état.
            if lessons and lessons[-1]["status"] == "done":
                for lesson in lessons:
                    names = [lesson["id"], *(old for old, new in moved.items() if new == lesson["id"])]
                    if not any(name in current_ids for name in names):
                        lesson["status"] = "done"
            modules.append({**{key: module[key] for key in PLAN_MODULE_FIELDS if key in module}, "lessons": lessons})
        first = next((lesson for module in modules for lesson in module["lessons"] if lesson["status"] != "done"), None)
        if first:
            first["status"] = "current"
        titles = {lesson["id"]: lesson["title"] for module in modules for lesson in module["lessons"]}
        for session in course.get("sessions") or []:
            new_id = moved.get(session.get("lessonId"))
            if new_id:
                session["lessonId"] = new_id
                session["title"] = titles[new_id]
                changed = True
            elif session.get("status") == "active" and not session.get("recallId") \
                    and session.get("lessonId") not in plan_ids:
                session["status"] = "completed"
                changed = True
        if course.get("modules") != modules:
            course["modules"] = modules
            changed = True
        for key in PLAN_COURSE_FIELDS:
            if key in reference and course.get(key) != reference[key]:
                course[key] = reference[key]
                changed = True
    return changed


def offer_builtin_courses(state, default_state):
    """Un cours livré avec l'application après le début d'un parcours (Linux et Git, le 2026-12-04) rejoint l'état une
    fois, tel que data/default-state.json le donne. `state.builtinCourses` liste les cours livrés déjà reçus : un cours
    retiré par l'apprenant ne revient pas, un cours importé qui porte le même identifiant reste le sien. Sans liste, seul
    FIRST_BUILTIN_COURSES a été reçu. Ne lève jamais d'erreur. Renvoie True si l'état a changé."""
    courses = state.get("courses") if isinstance(state, dict) else None
    references = default_state.get("courses") if isinstance(default_state, dict) else None
    if not isinstance(courses, list) or not isinstance(references, list):
        return False
    known = state.get("builtinCourses")
    offered = [item for item in known if isinstance(item, str)] if isinstance(known, list) else list(FIRST_BUILTIN_COURSES)
    before = list(offered)
    present = {course.get("id") for course in courses if isinstance(course, dict) and isinstance(course.get("id"), str)}
    added = []
    for reference in references:
        course_id = reference.get("id") if isinstance(reference, dict) else None
        if not isinstance(course_id, str) or not course_id or course_id in offered:
            continue
        offered.append(course_id)
        if course_id not in present:
            courses.append(copy.deepcopy(reference))
            present.add(course_id)
            added.append(course_id)
    if offered == before and (known is None or known == offered):
        return False
    state["builtinCourses"] = offered
    if added and state.get("activeCourseId") == "":
        state["activeCourseId"] = added[0]  # un état sans cours n'en ouvrait aucun
    return True


_LEGACY_DELAY = re.compile(r"(?: ?\(J\+[0-9]+\))+$")


def _skill_key(text):
    """Un nom de notion tel qu'on le compare : sans casse, sans accents, espaces ramenés à un."""
    plain = "".join(char for char in unicodedata.normalize("NFD", text.lower()) if unicodedata.category(char) != "Mn")
    return re.sub(r"[ \t\r\n]+", " ", plain).strip()


def _level_rank(level):
    return SKILL_LEVELS.index(level) if level in SKILL_LEVELS else len(SKILL_LEVELS)


def _take_legacy_skill(skills, name, level):
    """Range une notion de l'ancienne mémoire dans la liste : si elle y est déjà, la lecture la plus fragile l'emporte."""
    if not isinstance(name, str):
        return
    name = _LEGACY_DELAY.sub("", name.strip()).strip()
    if not name:
        return
    key = _skill_key(name)
    for skill in skills:
        if isinstance(skill, dict) and isinstance(skill.get("name"), str) and _skill_key(skill["name"]) == key:
            if _level_rank(level) < _level_rank(skill.get("level")):
                skill["level"] = level
            return
    skills.append({"name": name, "level": level})


def migrate_memory(state):
    """Les mémoires d'avant le profil (listes « acquis » et « à revoir », révisions espacées J+N) deviennent des notions
    avec un niveau : une révision encore au premier pas est fragile, une révision déjà réussie (J+7, J+21) est acquise, et
    la lecture la plus fragile l'emporte. Les anciennes clés disparaissent, on peut donc l'appeler à chaque lecture et à
    chaque écriture ; `_clean_state` passe en même temps. Ne lève jamais d'erreur. Renvoie True si l'état a changé."""
    courses = state.get("courses") if isinstance(state, dict) else None
    if not isinstance(courses, list):
        return False
    changed = False
    for course in courses:
        memory = course.get("memory") if isinstance(course, dict) else None
        if not isinstance(memory, dict) or not any(key in memory for key in LEGACY_MEMORY_KEYS):
            continue
        skills = memory["skills"] if isinstance(memory.get("skills"), list) else []
        acquired, reviews, to_review = (memory.get(key) if isinstance(memory.get(key), list) else []
                                        for key in ("acquired", "reviews", "toReview"))
        for name in acquired:
            _take_legacy_skill(skills, name, "acquis")
        for review in reviews:
            if isinstance(review, dict):
                step = review.get("step")
                fresh = not isinstance(step, (int, float)) or isinstance(step, bool) or step <= 1
                _take_legacy_skill(skills, review.get("item"), "fragile" if fresh else "acquis")
        for name in to_review:
            _take_legacy_skill(skills, name, "fragile")
        memory["skills"] = skills
        for key in LEGACY_MEMORY_KEYS:
            memory.pop(key, None)
        changed = True
    return _clean_state(state) or changed


def _is_mapping(value):
    return isinstance(value, dict)


def _is_list(value):
    return isinstance(value, list)


def _is_text(value):
    return isinstance(value, str)


def _is_number_or_none(value):
    return value is None or _is_number(value)


def _is_recall_result(value):
    """How a recall ended, drawn notion by notion. Without it, the page reads the reply that closed the recall."""
    return (_is_mapping(value) and _is_text(value.get("messageId")) and isinstance(value.get("passed"), bool)
            and _is_list(value.get("items"))
            and all(_is_mapping(item) and _is_text(item.get("name"))
                    and (item.get("ok") is None or isinstance(item["ok"], bool)) for item in value["items"]))


_FILE_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}")  # a file name the terminal bridge opens
_DURATION_TEXT = re.compile(r"[^\x00-\x1f\x7f<>\"&]{0,40}")  # « 20 min », in a hand-written state
# Optional fields, by the type the application writes: numbers the page shows, objects and lists it walks through.
_SESSION_FIELDS = {"contract": _is_mapping, "recallResult": _is_recall_result}
_MESSAGE_FIELDS = {"attempt": _is_number, "elapsed": _is_number_or_none, "firstToken": _is_number_or_none,
                   "run": _is_mapping, "qcm": _is_mapping, "files": _is_list, "failure": _is_text}
_RUN_FIELDS = {"attempt": _is_number, "exit": _is_number_or_none, "errorLine": _is_number_or_none,
               "durationMs": _is_number_or_none}
_RECALL_FIELDS = {"number": _is_number, "attempts": _is_number}


def _mappings(value):
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _keep_typed(mapping, fields):
    """Removes the fields of `mapping` that do not hold what the application writes there. True if one went."""
    stray = [key for key, accepts in fields.items() if key in mapping and not accepts(mapping[key])]
    for key in stray:
        del mapping[key]
    return bool(stray)


def _clean_duration(item):
    value = item.get("duration", 0)
    if _is_number(value) or isinstance(value, str) and _DURATION_TEXT.fullmatch(value):
        return False
    item["duration"] = 0
    return True


def _clean_message(message):
    changed = _keep_typed(message, _MESSAGE_FIELDS)
    if isinstance(message.get("role"), str) and message["role"].lower() not in MESSAGE_ROLES:
        message["role"] = "user"  # as the interface and the tutor read it
        changed = True
    if "run" in message:
        changed |= _keep_typed(message["run"], _RUN_FIELDS)
    if "files" in message and len(_mappings(message["files"])) < len(message["files"]):
        message["files"] = _mappings(message["files"])
        changed = True
    return changed


def _clean_session(session):
    changed = _clean_duration(session) | _keep_typed(session, _SESSION_FIELDS)
    changed |= _keep_typed(session.get("contract", {}), {"criteria": _is_list})
    if isinstance(session.get("status"), str) and session["status"] not in SESSION_STATUSES:
        session["status"] = "completed"  # as the interface reads anything but « active »
        changed = True
    for message in _mappings(session.get("messages")):
        changed |= _clean_message(message)
    return changed


def _clean_state(state):
    """Puts back in order the secondary fields that the page shows, or the tutor reads, as they are: durations, status
    of a session, its contract and the result of its recall, author, counters, failure and run of a message, numbers of
    a recall, file of the tools. The application writes nothing else there: an odd value comes from a file edited by
    hand or from a forged backup, and must not cost the learner the rest. A field it does not know is left alone. Never
    raises. Returns True if the state changed."""
    changed = False
    for course in _mappings(state.get("courses") if isinstance(state, dict) else None):
        tools = course.get("tools")
        file = tools.get("file") if isinstance(tools, dict) else None
        if isinstance(file, str) and file and not _FILE_RE.fullmatch(file):
            tools["file"] = ""  # the default file of the language takes its place
            changed = True
        for module in _mappings(course.get("modules")):
            for lesson in _mappings(module.get("lessons")):
                changed |= _clean_duration(lesson)
        for session in _mappings(course.get("sessions")):
            changed |= _clean_session(session)
        memory = course.get("memory")
        for recall in _mappings(memory.get("recalls") if isinstance(memory, dict) else None):
            changed |= _keep_typed(recall, _RECALL_FIELDS)
    return changed


def _lessons(course):
    for module in course["modules"]:
        for lesson in module["lessons"]:
            yield module, lesson


def _yaml_string(value):
    # Les chaînes JSON entre guillemets doubles sont aussi des scalaires YAML.
    return json.dumps(value, ensure_ascii=False)


def _line(value):
    """A value on one line: a line break in a title or a note must not add a heading or an item to the document."""
    text = str(value)
    if "\n" not in text and "\r" not in text:
        return text
    return " ".join(part for part in map(str.strip, re.split(r"[\r\n]+", text)) if part)


def _list_section(lines, values, empty_label):
    if values:
        lines.extend(f"- {_line(value)}" for value in values)
    else:
        lines.append(f"- {empty_label}")


_UTC_STAMP = re.compile(r"([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2})(?::[0-9]{2}(?:\.[0-9]+)?)?Z")


def _utc_label(stamp):
    """« 2026-12-04T18:42:13.123Z » devient « 2026-12-04 18:42 UTC » ; un autre texte reste tel quel. Le serveur ne connaît
    pas le fuseau de l'apprenant : l'heure est dite en UTC, et le dit (la version navigateur écrit la même chose)."""
    match = _UTC_STAMP.fullmatch(stamp)
    return f"{match.group(1)} {match.group(2)} UTC" if match else stamp


def _skill_line(skill):
    """« notion — ce qui l'a montré (2026-12-18) » : la note et la date, quand il y en a."""
    line = f"- {_line(skill['name'])}"
    if skill.get("note"):
        line += f" — {_line(skill['note'])}"
    if skill.get("updatedAt"):
        line += f" ({_line(skill['updatedAt'])})"
    return line


def _journal_line(entry):
    line = f"{_line(entry['date'])} — {_line(entry['title'])}"
    return f"{line} : {_line(entry['note'])}" if entry.get("note") else line


RECENT_SESSIONS = 20  # sessions written in MEMORY.md; the application keeps them all


def render_course_memory(state, course):
    """Produit un MEMORY.md français à partir des seules données du cours."""
    lessons = list(_lessons(course))
    done_count = sum(lesson["status"] == "done" for _, lesson in lessons)
    # Les moitiés montent, comme dans l'interface (core.js, getProgress) : 1 leçon sur 8 fait 13 %, pas 12 %.
    percent = (done_count * 200 + len(lessons)) // (len(lessons) * 2) if lessons else 0
    next_lesson = next(
        (lesson for _, lesson in lessons if lesson["status"] == "current"),
        None,
    )
    if next_lesson is None:
        next_lesson = next(
            (lesson for _, lesson in lessons if lesson["status"] == "todo"),
            None,
        )

    updated_at = course.get("updatedAt") or state.get("updatedAt") or ""
    memory = course["memory"]
    lines = [
        "---",
        "type: apprentissage",
        f"cours: {_yaml_string(course['title'])}",
        f"mis_a_jour: {_yaml_string(updated_at)}",
        "---",
        "",
        f"# Mémoire — {_line(course['title'])}",
        "",
    ]
    goals = [goal for goal in course.get("goals") or [] if goal]
    if goals:
        lines.extend(["## Objectifs du cours", ""])
        lines.extend(f"- {_line(goal)}" for goal in goals)
        lines.append("")
    suffix = "s" if len(lessons) > 1 else ""
    lines += [
        "## Progression",
        "",
        f"{done_count} / {len(lessons)} leçon{suffix} terminée{suffix} ({percent} %).",
        "",
        "## Prochaine leçon",
        "",
        _line(next_lesson["title"]) if next_lesson else "Aucune leçon à venir.",
        "",
        "## Profil de l’apprenant",
        "",
    ]
    _list_section(lines, memory.get("profile") or [], "Pas encore d’analyse : Kenobi la fait à chaque leçon validée.")
    lines.extend(["", "## Notions"])
    skills = memory.get("skills") or []
    if not skills:
        lines.extend(["", "- Aucune notion enregistrée pour l’instant."])
    for level in SKILL_LEVELS:
        group = [skill for skill in skills if skill["level"] == level]
        if group:
            lines.extend(["", f"### {SKILL_TITLES[level]}", ""])
            lines.extend(_skill_line(skill) for skill in group)
    journal = sorted(memory.get("journal") or [], key=lambda entry: entry["date"], reverse=True)
    lines.extend(["", "## Leçons faites", ""])
    _list_section(lines, [_journal_line(entry) for entry in journal], "Aucune leçon validée pour l’instant.")
    lines.extend(["", "## Ce que Kenobi a retenu", ""])
    _list_section(lines, memory.get("facts") or [], "Rien de noté pour l’instant.")
    lines.extend(
        [
            "",
            "## Prochaine étape",
            "",
            _line(memory["nextFocus"]) or "Aucune prochaine étape enregistrée.",
            "",
            "## Notes",
            "",
            _line(memory["notes"]) or "Aucune note enregistrée.",
            "",
            "## Séances récentes",
            "",
        ]
    )

    sessions = sorted(
        course["sessions"], key=lambda session: session["updatedAt"], reverse=True
    )
    if not sessions:
        lines.append("Aucune séance enregistrée.")
    for session in sessions[:RECENT_SESSIONS]:
        lines.extend(
            [
                f"### {_line(session['title'])}",
                "",
                f"Mis à jour : {_utc_label(_line(session['updatedAt']))}",
                "",
                _line(session["summary"]) or "Aucun résumé enregistré.",
                "",
            ]
        )
    older = len(sessions) - RECENT_SESSIONS
    if older > 0:
        lines.append(f"Et {older} séances plus anciennes, gardées dans Kenobi." if older > 1
                     else "Et 1 séance plus ancienne, gardée dans Kenobi.")
    return "\n".join(lines).rstrip() + "\n"
