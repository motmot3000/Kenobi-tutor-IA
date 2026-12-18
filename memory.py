"""Validation de l'état Kenobi, plan du parcours livré avec l'application et génération des mémoires de cours."""

import copy
import json
import re


COURSE_ID_RE = re.compile(r"[a-z0-9-]+")
LESSON_STATUSES = {"done", "current", "todo", "review"}
MAX_REVIEWS = 2

# Anciens identifiants des leçons du parcours Python livré avec l'application (leçons renommées le 2026-11-14) :
# une leçon renommée garde sa progression et ses séances.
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
    "m8-api-rest": "m10-api-web",
}
PLAN_COURSE_FIELDS = ("title", "shortTitle", "description", "level", "goals")
PLAN_MODULE_FIELDS = ("id", "title", "description", "brief", "source")
PLAN_LESSON_FIELDS = ("id", "title", "duration", "objectives")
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
    "lessonId": "la leçon d’une séance", "summary": "le résumé", "messages": "la liste des messages",
    "role": "l’auteur d’un message", "createdAt": "la date d’un message", "content": "le texte d’un message",
    "memory": "la mémoire du cours", "lastSessionId": "la dernière séance de la mémoire", "acquired": "les points acquis",
    "toReview": "les points à revoir", "nextFocus": "la prochaine étape", "notes": "les notes",
    "facts": "ce que Kenobi a retenu", "reviews": "les révisions prévues", "item": "la notion d’une révision",
    "due": "la date d’une révision",
}
_CONTAINER_NAMES = {
    "state": "de la sauvegarde", "courses": "d’un cours", "modules": "d’un module", "lessons": "d’une leçon",
    "sessions": "d’une séance", "messages": "d’un message", "reviews": "d’une révision",
}
_AT_SEVERAL_LEVELS = {"id", "title", "description", "updatedAt", "status", "duration", "summary"}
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


def _duration(value, path):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise _invalid("type", path, f"{path} doit être une chaîne ou un nombre.")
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
            raise _invalid("characters", f"{path}.id", f"{path}.id ne peut contenir que les caractères a-z, 0-9 et -.")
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
            _required_string(module, "id", module_path, nonempty=True)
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
                _required_string(lesson, "id", lesson_path, nonempty=True)
                _required_string(lesson, "title", lesson_path)
                if "objectives" in lesson:
                    _string_list(lesson["objectives"], f"{lesson_path}.objectives")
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
            _required_string(session, "id", session_path, nonempty=True)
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
            messages = session.get("messages")
            if not isinstance(messages, list):
                raise _invalid("type", f"{session_path}.messages", f"{session_path}.messages doit être un tableau.")
            for message_index, message in enumerate(messages):
                message_path = f"{session_path}.messages[{message_index}]"
                _mapping(message, message_path)
                _required_string(message, "id", message_path, nonempty=True)
                for key in ("role", "createdAt", "content"):
                    _required_string(message, key, message_path)

        memory = _mapping(course.get("memory"), f"{path}.memory")
        if "lastSessionId" not in memory:
            raise _invalid("missing", f"{path}.memory.lastSessionId", f"{path}.memory.lastSessionId est requis.")
        last_session_id = memory["lastSessionId"]
        if last_session_id is not None:
            _string(last_session_id, f"{path}.memory.lastSessionId")
        for key in ("acquired", "toReview"):
            if key not in memory:
                raise _invalid("missing", f"{path}.memory.{key}", f"{path}.memory.{key} est requis.")
            _string_list(memory[key], f"{path}.memory.{key}")
        for key in ("nextFocus", "notes"):
            _required_string(memory, key, f"{path}.memory")
        if "facts" in memory:
            _string_list(memory["facts"], f"{path}.memory.facts")
        if "reviews" in memory:
            reviews = memory["reviews"]
            if not isinstance(reviews, list):
                raise _invalid("type", f"{path}.memory.reviews", f"{path}.memory.reviews doit être un tableau.")
            for review_index, review in enumerate(reviews):
                review_path = f"{path}.memory.reviews[{review_index}]"
                _mapping(review, review_path)
                _required_string(review, "item", review_path, nonempty=True)
                _required_string(review, "due", review_path, nonempty=True)

    if len(course_ids) != len(set(course_ids)):
        raise _invalid("unique", "state.courses", "Les identifiants de cours doivent être uniques.")
    if active_course_id not in course_ids and (courses or active_course_id):
        raise _invalid("active", "state.activeCourseId", "state.activeCourseId doit désigner un cours existant.")
    return state


def sync_builtin_plan(state, default_state):
    """Le plan d'un cours livré avec l'application suit data/default-state.json ; la progression reste celle de
    l'état. Un cours de l'état est concerné s'il a le même identifiant et au moins une leçon connue (ou un ancien
    identifiant) : titres, durées, objectifs et ordre viennent de l'application, statuts et séances de l'apprenant.
    Une page restée ouverte sur un ancien plan ne peut donc pas le réenregistrer. Renvoie True si l'état a changé."""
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
        modules = []
        for module in reference.get("modules") or []:
            lessons = [{**{key: lesson[key] for key in PLAN_LESSON_FIELDS if key in lesson},
                        "status": "done" if lesson["id"] in done else "todo"} for lesson in module.get("lessons") or []]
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


def _lessons(course):
    for module in course["modules"]:
        for lesson in module["lessons"]:
            yield module, lesson


def _yaml_string(value):
    # Les chaînes JSON entre guillemets doubles sont aussi des scalaires YAML.
    return json.dumps(value, ensure_ascii=False)


def _list_section(lines, values, empty_label):
    if values:
        lines.extend(f"- {value}" for value in values)
    else:
        lines.append(f"- {empty_label}")


_UTC_STAMP = re.compile(r"([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2})(?::[0-9]{2}(?:\.[0-9]+)?)?Z")


def _utc_label(stamp):
    """« 2026-12-04T18:42:13.123Z » devient « 2026-12-04 18:42 UTC » ; un autre texte reste tel quel. Le serveur ne connaît
    pas le fuseau de l'apprenant : l'heure est dite en UTC, et le dit (la version navigateur écrit la même chose)."""
    match = _UTC_STAMP.fullmatch(stamp)
    return f"{match.group(1)} {match.group(2)} UTC" if match else stamp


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
        f"# Mémoire — {course['title']}",
        "",
    ]
    goals = [goal for goal in course.get("goals") or [] if goal]
    if goals:
        lines.extend(["## Objectifs du cours", ""])
        lines.extend(f"- {goal}" for goal in goals)
        lines.append("")
    suffix = "s" if len(lessons) > 1 else ""
    lines += [
        "## Progression",
        "",
        f"{done_count} / {len(lessons)} leçon{suffix} terminée{suffix} ({percent} %).",
        "",
        "## Prochaine leçon",
        "",
        next_lesson["title"] if next_lesson else "Aucune leçon à venir.",
        "",
        "## Points acquis",
        "",
    ]
    _list_section(lines, memory["acquired"], "Aucun point acquis enregistré.")
    lines.extend(["", "## Points à revoir", ""])
    _list_section(lines, memory["toReview"], "Aucun point à revoir enregistré.")
    reviews = []
    for review in memory.get("reviews") or []:
        if not isinstance(review, dict):
            continue
        value = str(review.get("item") or "").strip()
        if value:
            reviews.append(value)
            if len(reviews) >= MAX_REVIEWS:
                break
    lines.extend(["", "## Révisions pour la prochaine leçon", ""])
    _list_section(lines, reviews, "Aucune révision prévue.")
    lines.extend(["", "## Ce que Kenobi a retenu", ""])
    _list_section(lines, memory.get("facts") or [], "Rien de noté pour l’instant.")
    lines.extend(
        [
            "",
            "## Prochaine étape",
            "",
            memory["nextFocus"] or "Aucune prochaine étape enregistrée.",
            "",
            "## Notes",
            "",
            memory["notes"] or "Aucune note enregistrée.",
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
    for session in sessions:
        lines.extend(
            [
                f"### {session['title']}",
                "",
                f"Mis à jour : {_utc_label(str(session['updatedAt']))}",
                "",
                session["summary"] or "Aucun résumé enregistré.",
                "",
            ]
        )
    return "\n".join(lines).rstrip() + "\n"
