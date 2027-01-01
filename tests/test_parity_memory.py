"""Parity of browser/memory.js with memory.py, the reference: same validation messages, same plan synchronisation
(result, changes and errors on hand-written states), same MEMORY.md byte for byte."""
import copy
import json
import random
import unittest
from pathlib import Path

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_parity_memory
    from tests import hermetic  # noqa: F401

import memory

try:
    from parity_helper import NODE, JsError, cpython_message, js_many
    from test_memory import former_python_state, sample_state, state_before_the_rework, written_by_the_application
except ImportError:  # run as tests.test_parity_memory
    from tests.parity_helper import NODE, JsError, cpython_message, js_many
    from tests.test_memory import former_python_state, sample_state, state_before_the_rework, written_by_the_application

ROOT = Path(__file__).resolve().parent.parent
DEFAULT = json.loads((ROOT / "data" / "default-state.json").read_text(encoding="utf-8"))
DEMO = json.loads((ROOT / "tests" / "fixtures" / "demo-state.json").read_text(encoding="utf-8"))
DELETE = object()
# Values put in place of every node of a state; "\x1c" and "\x85" are spaces for Python, "\ufeff" is not.
REPLACEMENTS = (None, True, False, 0, 1, 2.5, -3, 1e300, "", " ", "\x1c", "\x85", "\u00a0", "\ufeff", "x", "done", "Python",
                "../x", '<b title="', [], ["x"], [1], [None], {}, {"a": 1})


def rich_state():
    """sample_state with every optional field, and a second course."""
    state = sample_state()
    course = state["courses"][0]
    course["shortTitle"] = "Py"
    course["goals"] = ["créer un dépôt", ""]
    course["tools"] = {"terminal": True, "language": "shell", "file": "exercice.sh"}
    module = course["modules"][0]
    module["brief"] = "Dépôt, index, commit."
    module["source"] = "Module 1"
    module["lessons"][0]["objectives"] = ["initialiser un dépôt", "lire l'état"]
    module["lessons"][1]["kind"] = "recap"
    course["memory"]["facts"] = ["veut versionner ses cours"]
    course["memory"]["profile"] = ["La syntaxe lui coûte plus que la logique.", "Se décourage devant un long message d'erreur."]
    course["memory"]["skills"] = [{"name": "Indentation", "level": "difficulte", "note": "fausse trois fois", "updatedAt": "2026-11-09"},
                                  {"name": "Boucle while", "level": "fragile", "lessonId": "conditions"},
                                  {"name": "Lire une condition", "level": "acquis", "updatedAt": "2026-11-02"},
                                  {"name": "Affecter une variable", "level": "solide", "note": "du premier coup"}]
    course["memory"]["journal"] = [{"id": "variables", "title": "Variables", "date": "2026-11-01", "note": "Réussi seul."},
                                   {"id": "conditions", "title": "Conditions", "date": "2026-11-09"}]
    course["memory"]["reviews"] = [{"item": "Boucle while", "step": 7, "due": "2026-11-15"},
                                   {"item": "Indentation", "due": "2026-11-09"}]
    course["memory"]["recalls"] = [{"id": "recall-1-1", "number": 1, "madeAt": "2026-11-09", "triedAt": "2026-11-10",
                                    "items": ["Indentation", "Boucle while"], "attempts": 1, "status": "todo"},
                                   {"id": "recall-2-1", "number": 2.0, "items": [], "status": "done", "doneAt": "2026-11-12"}]
    course["sessions"].append({**copy.deepcopy(course["sessions"][0]), "id": "session-recall", "lessonId": "",
                               "recallId": "recall-1-1", "title": "Révision 1"})
    second = copy.deepcopy(course)
    second.update({"id": "git", "title": "Git"})
    second["memory"]["lastSessionId"] = None
    state["courses"].append(second)
    return state


def paths(value, prefix=()):
    yield prefix
    if isinstance(value, dict):
        for key, item in value.items():
            yield from paths(item, prefix + (key,))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from paths(item, prefix + (index,))


def mutated(state, path, replacement):
    if not path:
        return copy.deepcopy(replacement)
    clone = copy.deepcopy(state)
    target = clone
    for key in path[:-1]:
        target = target[key]
    if replacement is DELETE:
        del target[path[-1]]
    else:
        target[path[-1]] = copy.deepcopy(replacement)
    return clone


def with_course(change, state=None):
    state = copy.deepcopy(state or sample_state())
    change(state, state["courses"][0])
    return state


def targeted_states():
    states = []
    for course_id in ("", " ", "\x1c", "\x85", "\ufeff", "../python", "Python", "python_1", "python 1", "a\n", "é",
                      "python-3", "0", "-", 3, None):
        def change(state, course, course_id=course_id):
            course["id"] = course_id
            state["activeCourseId"] = course_id if isinstance(course_id, str) else "python"
        states.append(with_course(change))
    for item_id in ("m0-boucles", "s1", "leçon 1", "x" * 200, "x" * 201, "\U0001F600" * 200, "\U0001F600" * 201, "a\nb", "a\n", "a\x7f",
                    "a\u2028b", ".", "..", "a..b", "a/b", "a\\b", "a'b", "a`b", "a&b", "a<b", "a>b", 'a"b', "a.b:c_d-e", "\x85a"):
        for path in (("modules", 0), ("modules", 0, "lessons", 1), ("sessions", 1), ("sessions", 1, "messages", 0), ("memory", "journal", 0)):
            states.append(mutated(sample_state(), ("courses", 0, *path, "id"), item_id))
    for version in (1, 2, "1", True, 2.5, None, 0, DELETE, 1.0, 1e0, False, 1.5):
        states.append(mutated(sample_state(), ("version",), version))
    duplicate = sample_state()
    duplicate["courses"].append(copy.deepcopy(duplicate["courses"][0]))
    states.append(duplicate)
    for active in ("", "git", "absent", None, 1):
        states.append(mutated(sample_state(), ("activeCourseId",), active))
        states.append({"version": 1, "activeCourseId": active, "courses": []})
    for status in ("done", "current", "todo", "review", "finished", "Done", " done", "", None):
        states.append(mutated(sample_state(), ("courses", 0, "modules", 1, "lessons", 1, "status"), status))
    for value in (20, 2.5, -1, 2 ** 53, 2 ** 53 + 2, -2 ** 60, 1e300, "20 min", "", True, False, None, [], {}, DELETE):
        states.append(mutated(sample_state(), ("courses", 0, "modules", 0, "lessons", 1, "duration"), value))
        states.append(mutated(sample_state(), ("courses", 0, "sessions", 1, "duration"), value))
    for value in (DELETE, None, "session-new", "", 1, [], True):
        states.append(mutated(sample_state(), ("courses", 0, "memory", "lastSessionId"), value))
    for reviews in ("texte", [], [{}], [{"item": " ", "due": "x"}], [{"item": "a", "due": ""}], [{"item": "a"}],
                    ["x"], [{"item": "a", "due": "2026-11-09", "step": "x"}], [{"item": "\x85", "due": "d"}],
                    [{"item": "a", "due": "\ufeff"}], [None], {"item": "a", "due": "d"}):
        states.append(mutated(sample_state(), ("courses", 0, "memory", "reviews"), reviews))
    skills = [{"name": "a", "level": "acquis"}, {"name": "b", "level": "solide", "note": "n", "updatedAt": "2026-11-09"}]
    for value in ("texte", [], [{}], ["x"], [None], skills, [{"name": " ", "level": "acquis"}], [{"name": "a"}],
                  [{"name": "a", "level": "Acquis"}], [{"name": "a", "level": "excellent"}], [{"name": "a", "level": 1}],
                  [{"name": "a", "level": "fragile", "note": 1}], [{"name": "a", "level": "fragile", "note": ""}],
                  [{"name": "a", "level": "fragile", "updatedAt": None}], [{"name": "a", "level": "difficulte", "extra": 1}],
                  [{"name": "a", "level": "fragile", "lessonId": "variables"}], [{"name": "a", "level": "fragile", "lessonId": ""}],
                  [{"name": "a", "level": "fragile", "lessonId": 3}], [{"name": "a", "level": "fragile", "lessonId": None}],
                  [{"name": "\x85", "level": "acquis"}], [{"name": "\ufeff", "level": "acquis"}], {"name": "a", "level": "acquis"}):
        states.append(mutated(sample_state(), ("courses", 0, "memory", "skills"), value))
    entry = {"id": "a", "title": "A", "date": "2026-11-01"}
    for value in ("texte", [], [{}], ["x"], [None], [entry], [{**entry, "note": "n"}], [{**entry, "note": 1}], [{**entry, "id": ""}],
                  [{**entry, "id": " "}], [{**entry, "title": ""}], [{**entry, "date": ""}], [{**entry, "date": "\x1c"}],
                  [{"id": "a", "date": "2026-11-01"}], [{"id": "a", "title": "A"}], [{"title": "A", "date": "2026-11-01"}], {"id": "a"}):
        states.append(mutated(sample_state(), ("courses", 0, "memory", "journal"), value))
    recap = mutated(sample_state(), ("courses", 0, "modules", 0, "lessons", 0, "kind"), "recap")
    for value in (DELETE, "recap", "revision", "", None, 1, [], "Récapitulatif"):
        states.append(mutated(recap, ("courses", 0, "modules", 0, "lessons", 0, "kind"), value))
    for key in ("acquired", "toReview", "facts", "profile", "goals", "objectives"):
        for value in ([], ["a", "b"], ["a", 1], "a", None, [""], [["a"]]):
            if key in ("facts", "profile"):
                states.append(mutated(sample_state(), ("courses", 0, "memory", key), value))
            elif key == "goals":
                states.append(mutated(sample_state(), ("courses", 0, "goals"), value))
            elif key == "objectives":
                states.append(mutated(sample_state(), ("courses", 0, "modules", 0, "lessons", 0, "objectives"), value))
            else:
                states.append(mutated(sample_state(), ("courses", 0, "memory", key), value))
    for tools in ({}, {"language": "python"}, {"language": 1}, {"file": None}, {"terminal": "oui"}, "python", None, []):
        states.append(mutated(sample_state(), ("courses", 0, "tools"), tools))
    for updated in ("2026-11-03", "", 5, None):
        states.append(mutated(sample_state(), ("updatedAt",), updated))
        states.append(mutated(sample_state(), ("courses", 0, "updatedAt"), updated))
    messages = sample_state()
    messages["courses"][0]["sessions"][1]["messages"].append({"id": "m2", "role": "tutor", "createdAt": "", "content": ""})
    states.append(messages)
    states.append(copy.deepcopy(DEFAULT))
    states.append(copy.deepcopy(DEMO))
    states.append(former_python_state())
    return states


def validation_states():
    states = targeted_states()
    for base, replacements in ((rich_state(), REPLACEMENTS + (DELETE,)), (DEMO, (None, "", " ", 1, [], {}, DELETE))):
        for path in paths(base):
            for replacement in replacements:
                if path or replacement is not DELETE:
                    states.append(mutated(base, path, replacement))
    return states


def py_validate(state):
    try:
        memory.validate_state(copy.deepcopy(state))
        return ("ok", None)
    except memory.StateValidationError as error:
        return ("StateValidationError", str(error))


def js_validate(value, state):
    if isinstance(value, JsError):
        return (value.name, value.message)
    return ("ok", None) if value == state else ("changed", value)


def py_sync(state, default):
    state = copy.deepcopy(state)
    try:
        return {"changed": memory.sync_builtin_plan(state, copy.deepcopy(default)), "state": state}
    except Exception as error:  # the JS port throws the same Python error names
        return {"error": [type(error).__name__, cpython_message(str(error))], "state": state}


def py_pipeline(state, default):
    state = copy.deepcopy(state)
    try:
        memory.validate_state(state)
        changed = memory.sync_builtin_plan(state, copy.deepcopy(default))
        memory.offer_builtin_courses(state, copy.deepcopy(default))
        memory.migrate_memory(state)
        memory.validate_state(state)
        return {"changed": changed, "state": state,
                "memories": [memory.render_course_memory(state, course) for course in state["courses"]]}
    except Exception as error:
        return {"error": [type(error).__name__, cpython_message(str(error))]}


def known_course(**extra):
    """A course that sync_builtin_plan recognises (it has a lesson of the shipped plan)."""
    course = {"id": "python", "modules": [{"lessons": [{"id": "m0-types", "status": "done"}]}], "sessions": []}
    course.update(extra)
    return course


def malformed_sync_cases():
    tiny_default = {"courses": [{"id": "python", "title": "Plan", "modules": [
        {"id": "m", "title": "M", "lessons": [{"id": "a", "title": "A"}, {"id": "b", "title": "B"}]}]}]}
    lesson_a = {"id": "python", "modules": [{"lessons": [{"id": "a", "status": "done"}]}]}
    cases = [
        ({"courses": "ab"}, DEFAULT),
        ({"courses": 5}, DEFAULT),
        ({"courses": {"python": 1}}, DEFAULT),
        ({"courses": [None]}, DEFAULT),
        ({"courses": [3]}, DEFAULT),
        ({"courses": [{"id": ["python"]}]}, DEFAULT),
        ({"courses": [{"id": {"a": 1}}]}, DEFAULT),
        ({"courses": [{"id": "python"}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": None}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": [{"lessons": [{"id": "m0-types"}]}, 5]}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": ["abc"]}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": [[1]]}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": [{"lessons": ["m0-types"]}]}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": [{"lessons": [{"id": ["x"]}]}]}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": [{"lessons": [{"id": "m0-types", "status": "done"}, 5]}]}]}, DEFAULT),
        ({"courses": [{"id": "python", "modules": [{"lessons": [{"id": "mimo-basics", "status": "done"},
                                                                {"id": ["x"], "status": "done"}]}]}]}, DEFAULT),
        ({"courses": [known_course(sessions=5)]}, DEFAULT),
        ({"courses": [known_course(sessions=[None])]}, DEFAULT),
        ({"courses": [known_course(sessions=[{"lessonId": ["x"]}])]}, DEFAULT),
        ({"courses": [known_course(sessions=[{"lessonId": "mimo-basics", "title": "x"}, None])]}, DEFAULT),
        ({"courses": [known_course(sessions="ab")]}, DEFAULT),
        ({"courses": [known_course(sessions={"lessonId": "mimo-loops"})]}, DEFAULT),
        ({"courses": [former_python_state()["courses"][0], None]}, DEFAULT),
        ({"courses": [known_course()]}, None),
        ({"courses": [known_course()]}, {}),
        ({"courses": [known_course()]}, []),
        ({"courses": [known_course()]}, ["x"]),
        ({"courses": [known_course()]}, {"courses": None}),
        ({"courses": [known_course()]}, {"courses": "abc"}),
        ({"courses": [known_course()]}, {"courses": [1, "x", None, {"title": "sans id"}]}),
        ({"courses": [known_course()]}, {"courses": [{"id": ["l"]}]}),
        ({"courses": [{"id": "python", "modules": []}]}, {"courses": [{"id": "python"}]}),
        ({"courses": [lesson_a]}, {"courses": [{"id": "python", "modules": [{"lessons": [{"id": "a"}]}]}]}),
        ({"courses": [lesson_a]}, {"courses": [{"id": "python", "modules": [{"lessons": [{"title": "A"}]}]}]}),
        ({"courses": [lesson_a]}, tiny_default),
        ({"courses": [dict(lesson_a, id=True)]}, {"courses": [dict(tiny_default["courses"][0], id=1)]}),
        ({"courses": [dict(lesson_a, id=1.5)]}, {"courses": [dict(tiny_default["courses"][0], id=1.5)]}),
        ({"courses": [dict(lesson_a, title=None)]},
         {"courses": [dict(tiny_default["courses"][0], title=None, goals=[1, True], level="x")]}),
        ({"courses": [{"id": "python", "title": "Plan", "modules": [
            {"id": "m", "title": "M", "lessons": [{"id": "a", "title": "A", "status": "done"},
                                                  {"id": "b", "title": "B", "status": "current"}]}]}]}, tiny_default),
        ({"courses": [{"id": "python", "title": "Plan", "modules": [
            {"id": "m", "title": "M", "lessons": [{"id": "a", "title": "A", "status": True},
                                                  {"id": "b", "title": "B", "status": "current"}]}]}]}, tiny_default),
        ({"courses": [lesson_a, {"id": "python", "modules": [{"lessons": [{"id": "b", "status": "todo"}]}]}]},
         tiny_default),
        # Python keys: "None" is not None, "n:1" is not 1; an empty reference is skipped.
        ({"courses": [dict(lesson_a, id="None")]}, {"courses": [{k: v for k, v in tiny_default["courses"][0].items()
                                                                 if k != "id"}]}),
        ({"courses": [dict(lesson_a, id="n:1")]}, {"courses": [dict(tiny_default["courses"][0], id=1)]}),
        ({"courses": [{"modules": []}]}, {"courses": [{}]}),
        # Python's == : True == 1, so an up-to-date course is left as it is.
        ({"courses": [{"id": "python", "title": "Plan", "goals": [True, 1], "modules": [
            {"id": "m", "title": "M", "lessons": [{"id": "a", "title": "A", "duration": True, "status": "done"},
                                                  {"id": "b", "title": "B", "duration": 2, "status": "current"}]}]}]},
         {"courses": [{"id": "python", "title": "Plan", "goals": [1, True], "modules": [
             {"id": "m", "title": "M", "lessons": [{"id": "a", "title": "A", "duration": 1},
                                                   {"id": "b", "title": "B", "duration": 2.0}]}]}]}),
        ({"courses": []}, DEFAULT),
        ({"courses": None}, DEFAULT),
        ({}, DEFAULT),
    ]
    return cases


def fuzz_state(rng):
    """The shipped course as a learner may have it: progress, former lesson ids, sessions, stale fields."""
    state = copy.deepcopy(DEFAULT)
    course = state["courses"][0]
    former = {new: old for old, new in memory.FORMER_LESSON_IDS.items()}
    lesson_ids = []
    for module in course["modules"]:
        for lesson in module["lessons"]:
            lesson["status"] = rng.choice(["done", "done", "todo", "current", "review"])
            if lesson["id"] in former and rng.random() < 0.5:
                lesson["id"] = former[lesson["id"]]
            if rng.random() < 0.1:
                lesson["title"] = "Ancien titre"
            if rng.random() < 0.1:
                lesson["duration"] = rng.choice([45, "40 min", 20.5])
            lesson_ids.append(lesson["id"])
    if rng.random() < 0.3:
        course["modules"].pop(rng.randrange(len(course["modules"])))
    if rng.random() < 0.2:
        rng.shuffle(course["modules"])
    candidates = lesson_ids + list(memory.FORMER_LESSON_IDS) + ["inconnue", ""]
    course["sessions"] = []
    for index in range(rng.randint(0, 6)):
        course["sessions"].append({
            "id": f"s{index}", "title": f"Séance {index}", "startedAt": f"2026-11-{10 + index}T10:00:00Z",
            "updatedAt": rng.choice([f"2026-11-{10 + index}T10:30:00Z", "2026-11-12T10:30:00Z"]), "duration": index * 5,
            "status": rng.choice(["active", "completed"]), "lessonId": rng.choice(candidates),
            "summary": rng.choice(["", "Bilan.", "Bilan avec espace final \u3000"]),
            "messages": [{"id": f"s{index}-m", "role": "tutor", "createdAt": "", "content": "Cours."}]})
    if rng.random() < 0.3:
        course["title"] = "Ancien titre"
    if rng.random() < 0.2:
        del course["goals"]
    if rng.random() < 0.2:
        course["level"] = "Autre"
    if rng.random() < 0.1:
        course["id"] = "autre"
        state["activeCourseId"] = "autre"
    if rng.random() < 0.2:
        course["memory"]["reviews"] = [{"item": "range", "step": rng.choice([1, 3, 7]), "due": rng.choice(["2026-11-13", "2026-11-09"])},
                                       {"item": "listes", "due": "2026-11-09"}]
    if rng.random() < 0.2:
        imported = copy.deepcopy(DEMO["courses"][0])
        imported["id"] = "python-2"
        state["courses"].append(imported)
    return state


def render_states():
    """(state, course index) pairs covering every branch of render_course_memory."""
    cases = [(copy.deepcopy(DEMO), 0), (copy.deepcopy(DEFAULT), 0), (sample_state(), 0), (rich_state(), 0),
             (rich_state(), 1), (former_python_state(), 0)]

    def lessons(done, total, current=True):
        statuses = ["done"] * done + ["todo"] * (total - done)
        if current and done < total:
            statuses[done] = "current"
        return [{"id": f"l{index}", "title": f"Leçon {index}", "status": status, "duration": 20}
                for index, status in enumerate(statuses)]

    def state(course_changes=None, state_changes=None, done=1, total=4, current=True):
        value = sample_state()
        course = value["courses"][0]
        course["modules"] = [{"id": "m", "title": "M", "description": "", "lessons": lessons(done, total, current)}]
        course.update(course_changes or {})
        value.update(state_changes or {})
        return value

    for done, total in ((0, 0), (1, 8), (3, 8), (5, 8), (7, 8), (1, 3), (2, 3), (1, 200), (3, 200), (199, 200),
                        (1, 40), (3, 40), (1, 6), (5, 6), (8, 8), (0, 5), (0, 1), (1, 1)):
        cases.append((state(done=done, total=total), 0))
    cases.append((state(done=1, total=4, current=False), 0))
    cases.append((state(done=4, total=4), 0))
    skill = lambda name, level, **extra: dict({"name": name, "level": level}, **extra)  # noqa: E731
    entry = lambda lesson, date, title="T", **extra: dict({"id": lesson, "title": title, "date": date}, **extra)  # noqa: E731
    memories = [
        {"profile": ["La syntaxe lui coûte plus que la logique.", "Se décourage\nvite.", "\x85", " "],
         "skills": [skill("a", "difficulte", note="fausse trois fois", updatedAt="2026-11-09"), skill("b", "fragile"),
                    skill("c", "acquis", note=""), skill("d", "solide", updatedAt=""),
                    skill("e", "fragile", note="n", updatedAt="2026-11-02"), skill("é\u3000", "acquis"),
                    skill("\U0001F600", "solide", note="\x85 note \ufeff"), skill("f", "difficulte"), skill("g", "acquis")],
         "journal": [entry("a", "2026-11-15"), entry("b", "2026-11-09", note="Bloqué sur self."), entry("c", "2026-11-09"),
                     entry("d", "\uff01"), entry("e", "\U0001F600"), entry("f", "2026-11-20", title="", note="\u3000"),
                     entry("g", "2026-12-04T23:30:13.123Z", note="x\ny")]},
        {"profile": [], "skills": [], "journal": []},
        {"skills": [skill("seul niveau", "solide")]},
        {"journal": [entry("a", "2026-11-09", note="Une note.")]},
        {"facts": ["aime les jeux", "préfère l'écrit"], "nextFocus": "", "notes": ""},
        {"facts": [], "acquired": [], "toReview": [], "reviews": []},
        {"nextFocus": "Faire\nune boucle", "notes": "Note finale avec espaces \x85\x1c\u3000 "},
        {"notes": "Note finale avec BOM \ufeff"},
    ]
    for changes in memories:
        value = sample_state()
        value["courses"][0]["memory"].update(changes)
        cases.append((value, 0))
    title = 'Cours "spécial" \\ \n\t\x01\x1f\x7f\u2028 é 😀 \u200b'
    cases.append((state({"title": title, "goals": ["", "Objectif 1", "Objectif 2"]}), 0))
    cases.append((state({"goals": []}), 0))
    without = state()
    del without["courses"][0]["updatedAt"]
    cases.append((without, 0))
    neither = state()
    del neither["courses"][0]["updatedAt"]
    del neither["updatedAt"]
    cases.append((neither, 0))
    empty_updated = state({"updatedAt": ""}, {"updatedAt": "2026-11-04T08:00:00Z"})
    cases.append((empty_updated, 0))
    sessions = state()
    base_session = sessions["courses"][0]["sessions"][0]
    sessions["courses"][0]["sessions"] = [
        dict(base_session, id=f"s{index}", title=f"Séance {index}", updatedAt=updated, summary=summary)
        for index, (updated, summary) in enumerate([
            ("2026-11-02T09:00:00Z", "A"), ("2026-11-03T09:00:00Z", ""), ("2026-11-02T09:00:00Z", "C"),
            ("\U0001F600", "D"), ("\uff01", "E"), ("2026-11-03T09:00:00Z", "F\u3000"), ("", "G"),
            ("2026-12-04T23:30:13.123Z", "H"), ("2026-12-04T23:30Z", "I"), ("2026-11-02T09:00:00+01:00", "J"),
            ("2026-11-02T09:00:00Z\n", "K"), ("2026-11-02 09:00:00Z", "L"), ("2026-11-02T09:00:00.Z", "M"),
            ("٢٠٢٦-11-02T09:00:00Z", "N"), ("2026-11-02T09:00:00z", "O")])]
    cases.append((sessions, 0))
    for count in (memory.RECENT_SESSIONS, memory.RECENT_SESSIONS + 1, 3 * memory.RECENT_SESSIONS):
        many = state()
        many["courses"][0]["sessions"] = [dict(base_session, id=f"s{index}", title=f"Séance {index}", updatedAt=f"2026-11-02T09:{index:02d}:00Z")
                                          for index in range(count)]
        cases.append((many, 0))
    for broken in ("a\nb", "a\r\nb", "\na\r\r b \n", "a \t\n\t b", "\n", "\r\n \n", "a\n\x85\nb", "a\u2028b", "a\n\ufeff\nb"):
        value = state({"title": broken, "goals": [broken], "updatedAt": broken})
        course = value["courses"][0]
        course["modules"][0]["lessons"][1]["title"] = broken
        course["memory"].update(profile=[broken], facts=[broken], nextFocus=broken, notes=broken, skills=[skill(broken, "acquis", note=broken)],
                                journal=[entry("a", broken, title=broken, note=broken)])
        course["sessions"][0].update(title=broken, updatedAt=broken, summary=broken)
        cases.append((value, 0))
    no_sessions = state()
    no_sessions["courses"][0]["sessions"] = []
    cases.append((no_sessions, 0))
    # The text ends with the last summary: Python's rstrip removes "\x85" and "\x1c", not "\ufeff".
    for ending in ("\x85", "\x1c\x1d", "\ufeff", " \ufeff ", "\u3000\u2028"):
        last = state()
        last["courses"][0]["sessions"] = [dict(base_session, summary=f"Dernier résumé{ending}")]
        cases.append((last, 0))
    return cases


@unittest.skipUnless(NODE, "node absent")
class ValidationParityTests(unittest.TestCase):
    def test_same_verdict_and_message_on_valid_and_broken_states(self):
        states = validation_states()
        answers = js_many([("memory", "validateState", [state]) for state in states], timeout=300)
        failures = 0
        for state, answer in zip(states, answers):
            expected, actual = py_validate(state), js_validate(answer, state)
            if expected != actual:
                failures += 1
                if failures <= 5:
                    with self.subTest(state=json.dumps(state, ensure_ascii=False)[:300]):
                        self.assertEqual(actual, expected)
        self.assertEqual(failures, 0, f"{failures} différences sur {len(states)} états")
        verdicts = [py_validate(state)[0] for state in states]
        self.assertGreater(verdicts.count("ok"), 50)
        self.assertGreater(verdicts.count("StateValidationError"), 1000)

    def test_the_error_is_a_state_validation_error(self):
        [answer] = js_many([("memory", "validateState", [{"version": 2}])])
        self.assertIsInstance(answer, JsError)
        self.assertEqual((answer.name, answer.message), ("StateValidationError", str(self.version_error())))
        self.assertNotIn("state.", answer.message)

    @staticmethod
    def version_error():
        try:
            memory.validate_state({"version": 2})
        except memory.StateValidationError as error:
            return error


@unittest.skipUnless(NODE, "node absent")
class SyncParityTests(unittest.TestCase):
    def check(self, cases):
        answers = js_many([("test:memory_harness", "syncPlan", [state, default]) for state, default in cases],
                          timeout=300)
        for (state, default), answer in zip(cases, answers):
            with self.subTest(state=json.dumps(state, ensure_ascii=False)[:200], default=str(default)[:80]):
                self.assertNotIsInstance(answer, JsError)
                self.assertEqual(answer, py_sync(state, default))

    def test_fixtures_and_renamed_lessons(self):
        cases = [(former_python_state(), DEFAULT), (copy.deepcopy(DEFAULT), DEFAULT), (sample_state(), DEFAULT),
                 *((state_before_the_rework(DEFAULT, last), DEFAULT) for last in ("m1-probleme", "m1-projet-duel", "m3-projet-quiz")),
                 (copy.deepcopy(DEMO), DEFAULT), ({"version": 1, "activeCourseId": "", "courses": []}, DEFAULT)]
        self.check(cases)
        self.assertTrue(py_sync(former_python_state(), DEFAULT)["changed"])
        self.assertFalse(py_sync(copy.deepcopy(DEFAULT), DEFAULT)["changed"])

    def test_hand_written_states_fail_at_the_same_point(self):
        cases = malformed_sync_cases()
        self.check(cases)
        errors = [py_sync(state, default).get("error", [None])[0] for state, default in cases]
        self.assertTrue({"KeyError", "TypeError", "AttributeError"} <= set(errors))

    def test_random_progress_on_the_shipped_course(self):
        rng = random.Random(20261124)
        self.check([(fuzz_state(rng), DEFAULT) for _ in range(150)])

    def test_the_server_pipeline_is_the_same_and_keeps_a_valid_state_valid(self):
        rng = random.Random(14)
        states = [fuzz_state(rng) for _ in range(60)] + [former_python_state(), copy.deepcopy(DEMO), rich_state(), written_by_the_application()]
        answers = js_many([("test:memory_harness", "pipeline", [state, DEFAULT]) for state in states], timeout=300)
        for state, answer in zip(states, answers):
            with self.subTest(state=json.dumps(state, ensure_ascii=False)[:200]):
                self.assertEqual(answer, py_pipeline(state, DEFAULT))
        for state in states:
            memory.validate_state(copy.deepcopy(state))
            self.assertIn("memories", py_pipeline(state, DEFAULT))  # still valid once aligned and repaired


def py_offer(state, default):
    state = copy.deepcopy(state)
    return {"changed": memory.offer_builtin_courses(state, copy.deepcopy(default)), "state": state}


def offer_cases():
    begun = copy.deepcopy(DEFAULT)
    del begun["builtinCourses"]
    begun["courses"] = begun["courses"][:1]
    imported = dict(copy.deepcopy(begun["courses"][0]), id="git", title="Mon Git")
    junk = {"courses": [None, 1, {"id": ""}, {"id": 2}, {"id": ["x"]}, {"id": "linux"}, {"id": "linux", "title": "x"}]}
    cases = [(begun, DEFAULT), (copy.deepcopy(DEFAULT), DEFAULT), ({"version": 1, "activeCourseId": "", "courses": []}, DEFAULT),
             (dict(begun, builtinCourses=["python", 3, None, "linux"]), DEFAULT), (dict(begun, builtinCourses="python"), DEFAULT),
             (dict(begun, builtinCourses=None), DEFAULT), (dict(begun, builtinCourses=[]), DEFAULT),
             (dict(begun, builtinCourses=["python", "linux", "git", "javascript"]), DEFAULT),
             (dict(begun, builtinCourses=["python", "linux", "git"]), DEFAULT), (dict(begun, courses=[*begun["courses"], imported]), DEFAULT),
             (dict(begun, activeCourseId=""), DEFAULT), ({"courses": "abc"}, DEFAULT),
             ({"courses": [None, 3, {"id": ["x"]}, {"id": 5}, {"id": "git"}]}, DEFAULT), ({}, DEFAULT), (None, DEFAULT), ([], DEFAULT),
             (begun, None), (begun, {}), (begun, {"courses": None}), (begun, {"courses": "abc"}), (begun, junk),
             (sample_state(), DEFAULT), (copy.deepcopy(DEMO), DEFAULT), (former_python_state(), DEFAULT), (rich_state(), DEFAULT)]
    rng = random.Random(20261205)
    for _ in range(60):
        state = fuzz_state(rng)
        if rng.random() < 0.7:
            del state["builtinCourses"]
        state["courses"] = [course for course in state["courses"] if rng.random() < 0.6]
        cases.append((state, DEFAULT))
    return cases


@unittest.skipUnless(NODE, "node absent")
class OfferParityTests(unittest.TestCase):
    def test_shipped_courses_are_offered_alike(self):
        cases = offer_cases()
        answers = js_many([("test:memory_harness", "offerCourses", [state, default]) for state, default in cases], timeout=300)
        for (state, default), answer in zip(cases, answers):
            with self.subTest(state=json.dumps(state, ensure_ascii=False)[:200], default=str(default)[:80]):
                self.assertNotIsInstance(answer, JsError)
                self.assertEqual(answer, py_offer(state, default))
        self.assertGreater(sum(py_offer(state, default)["changed"] for state, default in cases), 30)


def py_migrate(state):
    state = copy.deepcopy(state)
    return {"changed": memory.migrate_memory(state), "state": state}


def migrate_cases():
    """Memories from before the profile, well formed and not: the old lists are filed the same way on both sides."""
    legacy = lambda **fields: {"courses": [{"id": "x", "memory": fields}]}  # noqa: E731
    review = lambda item, step=None, **extra: dict({"item": item, "due": "2026-11-09"}, **({} if step is None else {"step": step}), **extra)  # noqa: E731
    cases = [
        legacy(acquired=["Boucle for", "boucle  FOR ", "Affectation", "écrire une fonction", "ECRIRE UNE FONCTION"],
               toReview=["TypeError et ValueError", "indentation (J+1)", "  Indentation  "],
               reviews=[review("affectation et réaffectation (J+1) (J+1)", 1), review("distinguer TypeError et ValueError (J+7)", 7),
                        review("range avec un pas négatif", 21), review("affectation", 7), review("sans pas")]),
        legacy(reviews=[review("a", 0), review("b", -3), review("c", 1.0), review("d", 1.5), review("e", 2 ** 53), review("f", "7"),
                        review("g", True), review("h", False), review("i", [1]), review("j", {"a": 1}), review("k", 1e22),
                        {"item": "l", "due": "d", "step": None}, {"item": "m", "due": "d", "step": 7, "extra": 1}]),
        legacy(acquired=["x"], skills=[{"name": "X ", "level": "solide", "note": "nickel"}]),
        legacy(toReview=["x"], skills=[{"name": "x", "level": "acquis"}, {"name": "y", "level": "fragile"}]),
        legacy(reviews=[review("x", 1)], skills=[{"name": "x", "level": "excellent"}, {"level": "acquis"}, "z", None]),
        legacy(acquired=["x"], skills="abc"), legacy(acquired=["x"], skills=None), legacy(acquired=["x"], skills={"name": "x"}),
        legacy(acquired="abc", toReview={"a": 1}, reviews=5), legacy(acquired=None, toReview=None, reviews=None),
        legacy(acquired=[], toReview=[], reviews=[]), legacy(acquired=[None, 3, [], {}, True, "", "  ", "(J+1)", " (J+7)"]),
        legacy(reviews=[None, 3, "x", [], {"item": 4}, {"item": ""}, {"item": " (J+1)"}, {"due": "d"}, {}, {"item": "ok", "step": 1}]),
        legacy(acquired=["é", "É", "e\u0301", "\u3000a\u3000", "a\x85", "a\ufeff"], toReview=["E", "a"]),
        legacy(acquired=["x" * 300, "y (J+" + "9" * 30 + ")", "z (J+1)(J+2)", "w(J+1) (J+2)", "v (J+٣)", "u (J+1) t"]),
        legacy(reviews=[review("İstanbul"), review("istanbul"), review("ΟΔΟΣ"), review("οδος"), review("ß"), review("SS")]),
        legacy(facts=["a"], nextFocus="b", notes="c", lastSessionId=None), legacy(skills=[{"name": "x", "level": "acquis"}]),
        legacy(profile=["p"], journal=[{"id": "a", "title": "A", "date": "d"}]), legacy(),
        {"courses": [{"id": "x", "memory": None}, {"id": "y", "memory": []}, {"id": "z", "memory": "m"}, None, 3, "c",
                     {"id": "w", "memory": {"acquired": ["w"]}}]},
        {"courses": [{"memory": {"acquired": ["a"]}}, {"memory": {"toReview": ["b"]}}, {"memory": {"reviews": [review("c", 7)]}}]},
        {"courses": "abc"}, {"courses": {"a": 1}}, {"courses": None}, {"courses": []}, {}, None, [], "abc", 3,
    ]
    rng = random.Random(20261219)
    for _ in range(60):
        state = fuzz_state(rng)
        course = state["courses"][0]
        course["memory"].update(acquired=[f"acquis {rng.randint(0, 4)}" for _ in range(rng.randint(0, 4))],
                                toReview=[f"Acquis {rng.randint(0, 4)} " for _ in range(rng.randint(0, 3))])
        cases.append(state)
    # Every value of a session, its messages, the tools, a lesson and a recall, replaced by each odd one.
    base = written_by_the_application()
    course = base["courses"][0]
    course["memory"] = {"recalls": [{"id": "r", "items": [], "number": 1, "attempts": 0}]}
    course["modules"] = course["modules"][:1]
    odd = REPLACEMENTS + (DELETE, "active", "completed", "Tutor", "USER", "x.py\ny", "20 min", "x" * 40, "x" * 41, "\U0001F600" * 41, "a" * 65)
    cases += [mutated(base, path, value) for path in paths(base) for value in odd if len(path) > 2 and "later" not in path]
    return cases


@unittest.skipUnless(NODE, "node absent")
class MigrateParityTests(unittest.TestCase):
    def test_the_old_memories_are_filed_alike(self):
        cases = migrate_cases()
        answers = js_many([("test:memory_harness", "migrate", [state]) for state in cases], timeout=300)
        for state, answer in zip(cases, answers):
            with self.subTest(state=json.dumps(state, ensure_ascii=False)[:200]):
                self.assertNotIsInstance(answer, JsError)
                self.assertEqual(answer, py_migrate(state))
        self.assertGreater(sum(py_migrate(state)["changed"] for state in cases), 60)


@unittest.skipUnless(NODE, "node absent")
class RenderParityTests(unittest.TestCase):
    def test_memory_markdown_is_identical(self):
        cases = render_states()
        answers = js_many([("memory", "renderCourseMemory", [state, state["courses"][index]]) for state, index in cases])
        for (state, index), answer in zip(cases, answers):
            with self.subTest(course=state["courses"][index]["title"][:40]):
                self.assertNotIsInstance(answer, JsError)
                self.assertEqual(answer, memory.render_course_memory(state, state["courses"][index]))


if __name__ == "__main__":
    unittest.main()
