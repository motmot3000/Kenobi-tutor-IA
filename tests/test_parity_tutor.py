"""Parity of browser/tutor.js with tutor.py: for the same inputs, the same prompt, context, history, reminders,
events and errors. The JS side runs in Node through tests/parity/tutor_harness.js, one process per batch."""
import copy
import itertools
import json
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_parity_tutor
    from tests import hermetic  # noqa: F401

import providers
import tutor

try:
    from parity_helper import NODE, js, js_many
except ImportError:
    from tests.parity_helper import NODE, js, js_many

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
HARNESS = "test:tutor_harness"
TODAY = date(2026, 11, 24)
PLAN = (DATA / "plan-formation-python.md").read_bytes().decode("utf-8")
DEMO = json.loads((FIXTURES / "demo-state.json").read_text(encoding="utf-8"))
DEFAULT = json.loads((DATA / "default-state.json").read_text(encoding="utf-8"))

CAMILLE = {"name": "Camille", "about": "Débute en programmation."}
LEARNERS = [None, {}, CAMILLE, {"name": "  ", "about": "  "}, {"name": "", "about": "Prof de maths"},
            {"name": " Léa ", "about": None}, {"name": None, "about": ""}, {"name": "A$&B {course} $1", "about": "x"}]
TERMINALS = [None, "open", "coach", "silent", "off", "closed", "nope", "", 3, True, "constructor"]
AI = {"provider": "custom", "label": "Service de test", "kind": "openai", "baseUrl": "http://127.0.0.1:9/v1",
      "model": "stub-model", "apiKey": "cle-de-test", "keySource": "saved", "reasoning": "none", "configured": True,
      "keyless": True}
UNCONFIGURED = {"provider": "", "label": "", "kind": "openai", "baseUrl": "", "model": "", "apiKey": "", "keySource": "",
                "reasoning": "none", "configured": False, "keyless": False}
PY_OPTION_NAMES = {"max_tokens": "maxTokens", "temperature": "temperature", "cancel": "signal", "timeout": "timeout"}


def plain(value):
    return json.loads(json.dumps(value, ensure_ascii=False))


def outcome(function, *args, **kwargs):
    """Result or error, in the shape of tutor_harness.js `call`."""
    try:
        return {"ok": True, "value": plain(function(*args, **kwargs))}
    except tutor.ChatError as error:
        return {"ok": False, "name": "ChatError", "status": error.status, "message": error.message}
    except Exception as error:  # the JS side only reports the kind of error
        return {"ok": False, "name": type(error).__name__}


def failure(error):
    if isinstance(error, tutor.ChatError):
        return {"ok": False, "name": "ChatError", "status": error.status, "message": error.message}
    return {"ok": False, "name": type(error).__name__}


def call(name, *args):
    return (HARNESS, "call", [name, list(args)])


def write_document(folder, state, session_id, document):
    """Put the course document where tutor.py looks for it: <runtime>/<course id>/COURSE.md."""
    tutor._read_document.cache_clear()
    if document is None:
        return
    course, _session = tutor.find_session(state, session_id)
    if course is None:
        return
    path = Path(folder) / str(course.get("id") or "") / "COURSE.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(document.encode("utf-8"))


def py_prompt(function, state, session_id, learner=None, today=TODAY, terminal=None, document=None):
    with tempfile.TemporaryDirectory() as folder:
        write_document(folder, state, session_id, document)
        return outcome(function, state, session_id, learner=learner, runtime_dir=folder, today=today,
                       terminal=terminal)


def describe(options):
    """The options given to the provider, named as in the JS interface (timeout in ms)."""
    timeout = options.get("timeout")
    return {"keys": sorted(PY_OPTION_NAMES[key] for key in options),
            "maxTokens": options.get("max_tokens"), "temperature": options.get("temperature"),
            "timeout": timeout * 1000 if timeout is not None else None}


class FakeSettings:
    def __init__(self, ai, learner=None):
        self._ai, self._learner = ai, learner if learner is not None else {"name": "", "about": ""}

    def load(self):
        return {"learner": copy.deepcopy(self._learner), "ai": {}}

    def ai(self, data=None):
        return copy.deepcopy(self._ai)


def fixed_date(iso):
    day = date.fromisoformat(iso)

    class FixedDate(date):
        @classmethod
        def today(cls):
            return cls(day.year, day.month, day.day)

    return FixedDate


def finish(config, script):
    return script.get("done") or {"elapsed": 0.5, "firstToken": 0.1, "truncated": False, "model": config["model"]}


def fake_providers(script, calls):
    def stream_chat(config, system, messages, **options):
        calls.append({"config": copy.deepcopy(config), "system": system, "messages": copy.deepcopy(messages),
                      "options": describe(options)})
        for delta in script.get("deltas", []):
            yield "delta", delta
        if script.get("error"):
            raise providers.ProviderError(*script["error"])
        yield "done", finish(config, script)

    def complete(config, system, messages, **options):
        calls.append({"config": copy.deepcopy(config), "system": system, "messages": copy.deepcopy(messages),
                      "options": describe(options)})
        if script.get("error"):
            raise providers.ProviderError(*script["error"])
        return "".join(script.get("deltas", [])), finish(config, script)

    return stream_chat, complete


def py_run(kind, state, payload, options, script):
    """tutor.stream_reply or tutor.chat with the JS-style options of tutor_harness.js."""
    calls = []
    stream_chat, complete = fake_providers(script, calls)
    settings = FakeSettings(options.get("ai"), options.get("learner"))
    with tempfile.TemporaryDirectory() as folder, \
            mock.patch.object(tutor.providers, "stream_chat", stream_chat), \
            mock.patch.object(tutor.providers, "complete", complete), \
            mock.patch.object(tutor, "date", fixed_date(options.get("today") or TODAY.isoformat())):
        write_document(folder, state, str(payload.get("sessionId") or ""), options.get("documentText"))
        flags = {"phone": options.get("phone", False)}
        try:
            if kind == "chat":
                return plain({"result": tutor.chat(state, payload, settings=settings, runtime_dir=folder, **flags),
                              "error": None, "calls": calls})
            events = []
            error = None
            try:
                for event in tutor.stream_reply(state, payload, settings=settings, runtime_dir=folder, **flags):
                    events.append(list(event))
            except Exception as caught:
                error = failure(caught)
            return plain({"events": events, "error": error, "calls": calls})
        except Exception as caught:
            return plain({"result": None, "error": failure(caught), "calls": calls})


def py_test_connection(ai, script):
    calls = []
    _stream_chat, complete = fake_providers(script, calls)
    with mock.patch.object(tutor.providers, "complete", complete):
        try:
            return plain({"result": tutor.test_connection(FakeSettings(ai)), "error": None, "calls": calls})
        except Exception as caught:
            return plain({"result": None, "error": failure(caught), "calls": calls})


# ── States ──────────────────────────────────────────────────────────────────


def lesson(lesson_id, title, status="todo", duration=20, objectives=None):
    item = {"id": lesson_id, "title": title, "status": status, "duration": duration}
    if objectives is not None:
        item["objectives"] = objectives
    return item


def session(session_id, lesson_id, messages=None, status="active", updated="2026-11-20T10:00:00Z", summary="",
            title="Séance", **extra):
    return {"id": session_id, "title": title, "startedAt": "", "updatedAt": updated, "duration": 0, "status": status,
            "lessonId": lesson_id, "summary": summary, "messages": messages or [], **extra}


def say(text, **extra):
    return {"role": "tutor", "content": text, **extra}


def ask(text, **extra):
    return {"role": "user", "content": text, **extra}


COURSE_REPLY = ("**Ce qu'on va faire** : un commit.\n\n```kenobi-lecon\nobjectif: Faire un commit\ncritere: git commit\n```"
                "\n\n```kenobi-pret\nbouton: C'est parti !\n```")
EXERCISE = "**Écris une boucle**.\n\n```kenobi-exercice\nfichier: exercice.py\nattendu: 1, 2 et 3\n```"
EXERCISE_BLOCK_SH = "```kenobi-exercice\nfichier: exercice.sh\nattendu: un dossier .git est créé\n```"
EXERCISE_SH = "**Lance `git init`** dans un dossier vide.\n\n" + EXERCISE_BLOCK_SH
QUIZ = "Qu'affiche ce code ?\n\n```kenobi-qcm\nchoix: 1\nchoix: 2\nchoix: 3\nreponse: 2\n```"
CONTRACT = {"objective": "Faire un commit", "criteria": ["lancer git commit", "lire git log"]}


def synthetic():
    """Two courses: Git (shell terminal, document by source, module-N id and title) and a theory course."""
    return {
        "version": 1,
        "activeCourseId": "git",
        "courses": [
            {
                "id": "git", "title": "Git : les bases", "shortTitle": "Git", "description": "", "level": "débutant",
                "goals": ["créer un dépôt", "  committer  ", ""],
                "tools": {"terminal": True, "language": "shell", "file": "exercice.sh"},
                "modules": [
                    {"id": "git-m01", "title": "Premiers commits", "description": "", "brief": "Dépôt, index, commit.",
                     "source": "Module 1 — Premiers commits",
                     "lessons": [lesson("git-0101", "Créer un dépôt", "done", 30, ["initialiser un dépôt avec git init"]),
                                 lesson("git-0102", "Premier commit", "current", "25 min",
                                        ["faire un commit", " ", "lire git log"])]},
                    {"id": "module-2", "title": "Branches", "description": "",
                     "lessons": [lesson("git-0201", "Créer une branche")]},
                    {"id": "git-m03", "title": "Fusionner : les conflits !", "description": "", "brief": "  ",
                     "lessons": [lesson("git-0301", "Résoudre un conflit", duration=35)]},
                ],
                "sessions": [
                    session("session-git-1", "git-0102", [ask("On commence ?"), say(COURSE_REPLY), ask("C'est parti !")]),
                    session("session-git-0", "git-0101", [say("Bonjour.")], status="completed",
                            updated="2026-11-18T10:00:00Z", summary="Sait créer un dépôt.", title="Créer un dépôt"),
                    session("session-git-2", "git-0201", [], updated="2026-11-21T10:00:00Z"),
                    session("session-git-3", "git-0301", [ask("Salut", pending=True)], status="completed",
                            updated="2026-11-19T10:00:00Z", summary="Conflits vus.", title="Conflits"),
                ],
                "memory": {"lastSessionId": None, "nextFocus": "Faire un premier commit.", "notes": "",
                           "profile": ["La syntaxe lui coûte plus que la logique.", " "],
                           "skills": [{"name": "git init", "level": "acquis"},
                                      {"name": "git add", "level": "solide", "note": "du premier coup", "updatedAt": "2026-11-20"},
                                      {"name": "git status", "level": "fragile", "note": "oublie l'index"},
                                      {"name": "git commit", "level": "difficulte", "updatedAt": "2026-11-24"}],
                           "journal": [{"id": "git-0101", "title": "Créer un dépôt", "date": "2026-11-18", "note": "Réussi seul."}],
                           "facts": ["prof de maths", " "]},
            },
            {
                "id": "theorie", "title": "Théorie des graphes", "description": "",
                "tools": {"terminal": False, "language": "", "file": ""},
                "modules": [{"id": "graphes", "title": "Graphes", "description": "",
                             "lessons": [lesson("g-01", "Sommets et arêtes", duration="environ 45 minutes")]}],
                "sessions": [session("session-theorie", "g-01", [ask("Qu'est-ce qu'un graphe ?")])],
                "memory": {"lastSessionId": None, "profile": [], "skills": [], "journal": [], "nextFocus": "", "notes": ""},
            },
        ],
    }


GIT_DOC = "\n".join([
    "# Git : les bases", "", "Intro.", "",
    "## Module 1 : Premiers  COMMITS !", "", "Les trois zones de Git.", "",
    "### Leçon 1 — Créer un dépôt", "", "Détail de la leçon.", "",
    "```bash", "## Module 2 — dans un bloc de code", "```", "",
    "#### Sous-section", "", "Texte.", "",
    "## Module 21 — Pas celui-ci", "", "Mauvais module.", "",
    "## Module 2b — Pas celui-ci non plus", "",
    "## Module 2é — Toujours pas", "",
    "##### Module 2 — cinq dièses", "",
    "##Module 2 — sans espace", "",
    "## Module 2 — Branches ##", "", "Brancher et fusionner.", "",
    "### Leçon — Créer une branche", "", "Une branche.", "",
    "## Fusionner — les conflits", "", "Conflits.", "",
    "# Annexe", "", "Fin.", "",
])


def long_doc(paragraph, count, title="## Module 2 — Long"):
    return "# Cours\n\n" + title + "\n\n" + "\n\n".join(f"{index} {paragraph}" for index in range(count)) + "\n\n# Fin\n"


def git_variant(mutate=None, session="session-git-1", **options):
    state = synthetic()
    if mutate:
        mutate(state)
    return state, session, options


def course_of(state, index=0):
    return state["courses"][index]


def first_session(state, index=0):
    return state["courses"][index]["sessions"][0]


def set_duration(value):
    def mutate(state):
        course_of(state)["modules"][0]["lessons"][1]["duration"] = value
    return mutate


def set_contract(value):
    def mutate(state):
        first_session(state)["contract"] = value
    return mutate


def set_memory(**values):
    def mutate(state):
        course_of(state)["memory"].update(values)
    return mutate


def set_tools(value):
    def mutate(state):
        if value is None:
            course_of(state).pop("tools")
        else:
            course_of(state)["tools"] = value
    return mutate


RECALL = {"id": "recall-1-1", "number": 1, "madeAt": "2026-11-24", "attempts": 0, "status": "todo",
          "items": ["GIT STATUS", "git commit", "git init", "absente"]}


def set_recall(recall=RECALL, messages=None, **session_values):
    """The first session of the Git course becomes a recall session on `recall` (None: its pack is gone)."""
    def mutate(state):
        if recall is not None:
            course_of(state)["memory"]["recalls"] = [copy.deepcopy(recall)]
        first_session(state).update(recallId=session_values.pop("recallId", RECALL["id"]), lessonId="",
                                    title="Révision 1", contract=None, **session_values)
        if messages is not None:
            first_session(state)["messages"] = messages
    return mutate


def recall_cases():
    """(label, mutate) for a recall session: its pack, its notions, its messages."""
    return [
        ("recall session", set_recall()),
        ("recall session, no message", set_recall(messages=[])),
        ("recall session, tried before", set_recall({**RECALL, "attempts": 2})),
        ("recall session, attempts odd", set_recall({**RECALL, "attempts": "2"})),
        ("recall session, attempts float", set_recall({**RECALL, "attempts": 1.5})),
        ("recall session, attempts True", set_recall({**RECALL, "attempts": True})),
        ("recall session, pack gone", set_recall(None)),
        ("recall session, empty id", set_recall(recallId="")),
        ("recall session, id not a string", set_recall(recallId=5)),
        ("recall session, items of any type",
         set_recall({**RECALL, "items": [None, 5, ["git commit"], "git commit", " Git  Commit ", "git status"]})),
        ("recall session, items not a list", set_recall({**RECALL, "items": "git commit"})),
        ("recall session, many notions",
         lambda s: (set_memory(skills=[{"name": f"notion {n}", "level": "fragile" if n % 2 else "difficulte",
                                        "note": "x" * (n * 40), "lessonId": "git-0101" if n % 3 else "absent"}
                                       for n in range(12)])(s),
                    set_recall({**RECALL, "items": [f"notion {n}" for n in range(12)]})(s))),
        ("recall session, notion of a lesson",
         lambda s: (course_of(s)["memory"]["skills"][2].update(lessonId="git-0102", note="  "),
                    set_recall()(s))),
        ("recall session, skills not a list", lambda s: (set_recall()(s), set_memory(skills="abc")(s))),
        ("recall session, recalls not a list", lambda s: (set_recall()(s), set_memory(recalls={"id": "recall-1-1"})(s))),
        ("recall session, recalls of odd shape",
         lambda s: (set_recall()(s), set_memory(recalls=[None, "recall-1-1", {"id": "recall-1-1"}, RECALL])(s))),
        ("recall session in a course without terminal",
         lambda s: (course_of(s, 1)["memory"].update(skills=[{"name": "graphe", "level": "fragile"}], recalls=[
             {"id": "r-t", "number": 1, "items": ["graphe"]}]),
                    course_of(s, 1)["sessions"][0].update(recallId="r-t", lessonId="", title="Révision 1"))),
    ]


def context_cases():
    """(label, state, session id, options) for build_context / build_system."""
    cases = []
    for session_id in ("session-functions-1", "session-loops-2"):
        for terminal in TERMINALS:
            cases.append((f"demo {session_id} terminal={terminal!r}", DEMO, session_id,
                          {"learner": CAMILLE, "terminal": terminal}))
        for index, learner in enumerate(LEARNERS):
            cases.append((f"demo {session_id} learner #{index}", DEMO, session_id, {"learner": learner, "terminal": "coach"}))
        cases.append((f"demo {session_id} plan", DEMO, session_id, {"terminal": "silent", "document": PLAN}))
    cases.append(("demo unknown session", DEMO, "inconnue", {}))
    cases.append(("demo session id None", DEMO, None, {}))
    cases.append(("no course", {"version": 1, "activeCourseId": "", "courses": []}, "session-a", {}))
    cases.append(("empty state", {}, "session-a", {}))

    # The built-in Python course with its plan: modules found by their module-N id, long sections cut.
    real = copy.deepcopy(DEFAULT)
    course = real["courses"][0]
    picks = [(0, 0), (0, 3), (1, 0), (2, 1), (9, 0), (10, 0), (12, 0), (13, -1), (0, -2), (3, -2), (12, -2)]
    course["sessions"] = [session(f"session-{module}-{position}", course["modules"][module]["lessons"][position]["id"],
                                  [ask("On commence ?")]) for module, position in picks]
    course["sessions"][-1]["contract"] = CONTRACT
    course["memory"].update(
        profile=["Se décourage devant un long message d'erreur.", "Réussit mieux après un exemple court."],
        skills=[{"name": "print et return", "level": "fragile", "note": "confond afficher et renvoyer", "updatedAt": "2026-11-08"},
                {"name": "indentation", "level": "difficulte"}, {"name": "boucle for", "level": "solide"}],
        journal=[{"id": "m0-types", "title": "Types et comparaisons", "date": "2026-11-07", "note": "Deux essais."}])
    for item in course["sessions"]:
        for today in (TODAY, date(2026, 11, 8)):
            cases.append((f"default {item['id']} {today}", real, item["id"],
                          {"learner": CAMILLE, "terminal": "coach", "document": PLAN, "today": today}))

    # The built-in courses with their plan documents (Python is covered above).
    for index, item in enumerate(DEFAULT["courses"][1:], 1):
        filename = f"plan-formation-{item['id']}.md"
        doc = (DATA / filename).read_bytes().decode("utf-8")
        built = copy.deepcopy(DEFAULT)
        target = built["courses"][index]
        built["activeCourseId"] = target["id"]
        target["sessions"] = [
            session(f"session-{target['id']}-first", target["modules"][0]["lessons"][0]["id"], [ask("On commence ?")]),
            session(f"session-{target['id']}-ai", target["modules"][-1]["lessons"][0]["id"], [ask("On commence ?")]),
        ]
        for item in target["sessions"]:
            cases.append((f"builtin {item['id']}", built, item["id"],
                          {"learner": CAMILLE, "terminal": "coach", "document": doc, "today": TODAY}))

    # Synthetic Git and theory courses.
    variants = [
        ("git base", None, {}),
        ("git document", None, {"document": GIT_DOC}),
        ("git document crlf", None, {"document": GIT_DOC.replace("\n", "\r\n")}),
        ("git document bom", None, {"document": "\ufeff" + GIT_DOC}),
        ("git document cr", None, {"document": GIT_DOC.replace("\n", "\r")}),
        ("git document empty", None, {"document": ""}),
        ("git module-2 by id", None, {"session": "session-git-2", "document": GIT_DOC}),
        ("git module by title", None, {"session": "session-git-3", "document": GIT_DOC}),
        ("theory course", None, {"session": "session-theorie", "terminal": "coach", "learner": CAMILLE}),
        ("session of a non-active course", lambda s: s.update(activeCourseId="theorie"), {"session": "session-git-1"}),
        ("missing active course", lambda s: s.update(activeCourseId="absent"), {"session": "session-theorie"}),
        ("active course id None", lambda s: s.update(activeCourseId=None), {}),
        ("duplicate session id: active course wins",
         lambda s: course_of(s, 1)["sessions"].append(session("session-git-1", "g-01", [say("Autre cours.")])), {}),
        ("duplicate session id, other course active",
         lambda s: (course_of(s, 1)["sessions"].append(session("session-git-1", "g-01")),
                    s.update(activeCourseId="theorie")), {}),
        ("lesson not in the plan", lambda s: first_session(s).update(lessonId="absent"), {"document": GIT_DOC}),
        ("lesson id None matches a lesson without id",
         lambda s: (first_session(s).update(lessonId=None), course_of(s)["modules"][0]["lessons"].insert(0, {})),
         {"document": GIT_DOC}),
        ("session id True matches id 1", lambda s: first_session(s).update(id=1), {"session": True}),
        ("last lesson has no following", None, {"session": "session-git-3"}),
        ("lesson done: review session",
         lambda s: course_of(s)["modules"][0]["lessons"][1].update(status="done"), {}),
        ("goals over the limit", lambda s: course_of(s).update(goals=[f"but {n}" for n in range(12)]), {}),
        ("goals of any type", lambda s: course_of(s).update(goals=[None, 5, True, 2.5, ["a"], {"k": "v"}, " x "]), {}),
        ("objectives over the limit",
         lambda s: course_of(s)["modules"][0]["lessons"][1].update(objectives=[f"objectif {n}" for n in range(9)]), {}),
        ("objectives of any type",
         lambda s: course_of(s)["modules"][0]["lessons"][1].update(objectives=[None, 0, "", "  ok  "]), {}),
        ("module brief and title of any type",
         lambda s: course_of(s)["modules"][0].update(brief=5, title=None), {}),
        ("line breaks in every text of the course",
         lambda s: (course_of(s).update(title="Git\nligne", goals=["but\r\nligne", "\n", " a \u2028 b "]),
                    course_of(s)["modules"][0].update(title="Module\x0bligne", brief="Bref.\n\n  Suite\x85fin."),
                    course_of(s)["modules"][0]["lessons"][1].update(title="Leçon\nligne", objectives=["objectif\n- autre", "\x1c"]),
                    course_of(s)["modules"][1]["lessons"][0].update(title="Suivante\n"),
                    course_of(s)["sessions"][1].update(title="Avant\nligne", summary="Résumé\u2029ligne"),
                    set_contract({"objective": "But\nligne", "criteria": ["critère\nligne"]})(s),
                    set_memory(nextFocus="Suite\nligne", notes="Note\n\nligne", facts=["fait\nligne"], profile=["profil\nligne"],
                               skills=[{"name": "notion\nligne", "level": "fragile", "note": "note\nligne"},
                                       {"name": "acquise\nligne", "level": "acquis"}],
                               journal=[{"title": "Faite\nligne", "date": "2026\n11", "note": "note\nligne"}])(s)), {}),
        ("module description without brief",
         lambda s: (course_of(s)["modules"][0].pop("brief"), course_of(s)["modules"][0].update(description=" Les bases. ")), {}),
        ("module description and empty brief",
         lambda s: course_of(s)["modules"][0].update(brief=" \x1c", description="Les bases."), {}),
        ("module description of any type",
         lambda s: course_of(s)["modules"][0].update(brief=None, description=["a", 1]), {}),
        ("course title missing", lambda s: course_of(s).pop("title"), {}),
        ("course title None", lambda s: course_of(s).update(title=None), {}),
        ("course title 0", lambda s: course_of(s).update(title=0), {}),
        ("contract set", set_contract(CONTRACT), {}),
        ("contract without criteria", set_contract({"objective": "Lire", "criteria": None}), {}),
        ("contract with empty objective", set_contract({"objective": "", "criteria": ["x"]}), {}),
        ("contract empty", set_contract({}), {}),
        ("contract not a dict", set_contract("Lire"), {}),
        ("contract criteria as a string", set_contract({"objective": "Lire", "criteria": "abc"}), {}),
        ("contract criteria as a dict", set_contract({"objective": "Lire", "criteria": {"b": 1, "a": 2}}), {}),
        ("contract criteria of any type",
         set_contract({"objective": "Lire", "criteria": [None, 5, True, 2.5, 1e-7, 0.0001, 1.5e-05, -3, 2 ** 60,
                                                         "x", ["a", 1, None], {"k": "v"}, "it's", 'say "hi"',
                                                         ["it's \"both\"", "tab\tnl\n", "\x00\x7f", "\u200b\xa0é😀"]]}),
         {}),
        ("contract criteria over the limit", set_contract({"objective": "Lire", "criteria": [str(n) for n in range(9)]}), {}),
        ("contract criteria not iterable", set_contract({"objective": "Lire", "criteria": 5}), {}),
        ("contract objective as a list", set_contract({"objective": ["liste", 1], "criteria": []}), {}),
        ("contract objective as a number", set_contract({"objective": 42}), {}),
        ("terminal as a list", None, {"terminal": ["coach"]}),
        ("terminal as a dict", None, {"terminal": {"coach": 1}}),
        ("terminal as a list without terminal", None, {"session": "session-theorie", "terminal": ["coach"]}),
        ("course without tools", set_tools(None), {"terminal": "coach"}),
        ("python course without tools",
         lambda s: (course_of(s).pop("tools"), course_of(s).update(id="python"), s.update(activeCourseId="python")),
         {"terminal": "coach"}),
        ("tools empty", set_tools({}), {"terminal": "coach"}),
        ("tools javascript upper case", set_tools({"terminal": True, "language": "JavaScript", "file": ""}),
         {"terminal": "coach"}),
        ("tools unknown language with terminal", set_tools({"terminal": 1, "language": "rust", "file": None}),
         {"terminal": "silent"}),
        ("tools unknown language without terminal", set_tools({"terminal": 0, "language": "rust"}), {"terminal": "coach"}),
        ("tools language constructor", set_tools({"terminal": True, "language": "constructor"}), {"terminal": "coach"}),
        ("tools language as a number", set_tools({"terminal": True, "language": 5, "file": 7}), {"terminal": "coach"}),
        ("tools python", set_tools({"terminal": True, "language": "python", "file": "main.py"}), {"terminal": "coach"}),
        ("tools autre", set_tools({"terminal": True, "language": "autre", "file": ""}), {"terminal": "coach"}),
        ("tools not a dict", set_tools(["python"]), {"terminal": "coach"}),
        ("no messages", lambda s: first_session(s).update(messages=[]), {}),
        ("only pending and error messages",
         lambda s: first_session(s).update(messages=[ask("a", pending=True), say("b", error=True)]), {}),
        ("falsy pending and error values",
         lambda s: first_session(s).update(messages=[ask("a", pending=0, error={}), say("b", error=[], pending="")]), {}),
        ("one user message", lambda s: first_session(s).update(messages=[ask("Bonjour")]), {}),
        ("tutor message last", lambda s: first_session(s)["messages"].append(say("Vas-y.")), {}),
        ("skills of every level and odd ones",
         set_memory(skills=[{"name": "a", "level": "difficulte", "note": "fausse trois fois", "updatedAt": "2026-11-24"},
                            {"name": " b ", "level": "fragile", "note": "  ", "updatedAt": "  "}, {"name": "c", "level": "acquis"},
                            {"name": "d", "level": "solide", "note": 5, "updatedAt": 2026}, {"name": None, "level": "solide"},
                            {"level": "acquis"}, {"name": "", "level": "solide"}, {"name": "e", "level": "Fragile"},
                            {"name": "f", "level": None}, {"name": "g"}, {"name": ["liste"], "level": "fragile"},
                            {"name": "h", "level": "fragile", "note": ["x"]}, {"name": "i", "level": "difficulte", "note": None},
                            "pas un dict", ["liste"], None, 3, {"name": "j", "level": "solide", "updatedAt": "\U0001F600"},
                            {"name": "k\u3000", "level": "acquis"}, {"name": "\x85", "level": "acquis"}]), {}),
        ("skills over the limit",
         set_memory(skills=[{"name": f"{level} {n}", "level": level} for level in ("acquis", "solide", "fragile", "difficulte")
                            for n in range(70)]), {}),
        ("skills of the lesson, of its module and of others",
         set_memory(skills=[{"name": f"{level} {n}", "level": level, "lessonId": lesson_id}
                            for level in ("fragile", "acquis", "difficulte")
                            for n, lesson_id in enumerate(["git-0301"] * 9 + ["git-0101", None, 5, ["git-0102"], "absent", "git-0102", ""])]), {}),
        ("skills not a list", set_memory(skills=None), {}),
        ("skills a string", set_memory(skills="abc"), {}),
        ("skills a dict", set_memory(skills={"a": 1}), {}),
        ("skills a number", set_memory(skills=3), {}),
        ("skills empty and profile empty", set_memory(skills=[], profile=[]), {}),
        ("profile over the limit and odd", set_memory(profile=[f"constat {n}" for n in range(12)] + [None, 3, ["a"], "  ", ""]), {}),
        ("profile a string", set_memory(profile="abc"), {}),
        ("profile None", set_memory(profile=None), {}),
        ("profile a number", set_memory(profile=3), {}),
        ("journal of lessons done",
         set_memory(journal=[{"id": f"l{n}", "title": f"Leçon {n}", "date": f"2026-11-{10 + n}", "note": "Bien." if n % 2 else ""}
                             for n in range(12)] + ["pas un dict", None, 3, {"title": None}, {"date": 5, "note": ["x"]}]), {}),
        ("journal not a list", set_memory(journal="abc"), {}),
        ("journal a number", set_memory(journal=3), {}),
        ("old lists are not read", set_memory(acquired=["a"], toReview=["b"], reviews=[{"item": "c", "step": 1, "due": "d"}]), {}),
        ("facts over the limit", set_memory(facts=[f"fait {n}" for n in range(15)] + [" ", None]), {}),
        ("recap of the module",
         lambda s: (course_of(s)["modules"][0]["lessons"].insert(1, {**lesson("git-0102r", "Récapitulatif : les bases", "todo", 30,
                                                                              ["retrouver de mémoire", " ", "repérer le fragile"]),
                                                                     "kind": "recap"}),
                    first_session(s).update(lessonId="git-0102r", contract=CONTRACT)), {"document": GIT_DOC}),
        ("recap: lessons before it only",
         lambda s: (course_of(s)["modules"][0]["lessons"].append({**lesson("git-0103r", "Récapitulatif", "todo", 30), "kind": "recap"}),
                    course_of(s)["modules"][0]["lessons"].append(lesson("git-0104", "Projet")),
                    first_session(s).update(lessonId="git-0103r")), {}),
        ("recap of odd shape",
         lambda s: (course_of(s)["modules"][0]["lessons"].insert(0, {**lesson("git-0100r", "Récapitulatif ?", "todo"), "kind": "recap",
                                                                    "objectives": None}),
                    course_of(s)["modules"][0]["lessons"].insert(1, {"status": "todo", "title": 3}),
                    course_of(s)["modules"][0]["lessons"].insert(2, {"title": None, "objectives": [None, "x"]}),
                    course_of(s)["modules"][0].update(lessons=course_of(s)["modules"][0]["lessons"] + [{"id": "git-0105r", "kind": "recap"}]),
                    first_session(s).update(lessonId="git-0105r")), {}),
        ("recap with many lessons before",
         lambda s: (course_of(s)["modules"][0].update(lessons=[lesson(f"git-x{n}", f"Leçon {n}" + " y" * 300, "done", 20,
                                                                   [f"objectif {n}" + " z" * 200 for _ in range(3)])
                                                              for n in range(30)] + [{**lesson("git-xr", "Récapitulatif"), "kind": "recap"}]),
                    first_session(s).update(lessonId="git-xr")), {}),
        ("kind of a lesson that is not recap",
         lambda s: course_of(s)["modules"][0]["lessons"][1].update(kind="autre"), {}),
        ("the former kind of the module lesson is not a recap",
         lambda s: course_of(s)["modules"][0]["lessons"][1].update(kind="revision"), {}),
        ("kind not a string",
         lambda s: course_of(s)["modules"][0]["lessons"][1].update(kind=["recap"]), {}),
        ("notes and next focus", set_memory(notes="Penser au café.", nextFocus="  "), {}),
        ("notes as a list, next focus 0", set_memory(notes=["x"], nextFocus=0), {}),
        ("memory missing", lambda s: course_of(s).pop("memory"), {}),
        ("recent sessions sorted by updatedAt",
         lambda s: course_of(s)["sessions"].extend([
             session("s-a", "git-0101", status="completed", updated="2026-11-22", summary="A.", title="A"),
             session("s-b", "git-0101", status="completed", updated="2026-11-22", summary="B.", title="B"),
             session("s-c", "git-0101", status="completed", updated=None, summary="C.", title="C"),
             session("s-d", "git-0101", status="Completed", updated="2027", summary="D.", title="D"),
             session("s-e", "git-0101", status="completed", updated="2027", summary="", title="E"),
             session("s-f", "git-0101", status="completed", updated="\uFFFD", summary="F.", title=None),
             session("s-g", "git-0101", status="completed", updated="\U0001F600", summary="G.", title="G"),
         ]), {}),
        ("recent sessions: missing updatedAt",
         lambda s: [item.pop("updatedAt") for item in course_of(s)["sessions"]], {}),
        ("current session completed is not recent",
         lambda s: first_session(s).update(status="completed", summary="En cours."), {}),
        ("open task", lambda s: first_session(s)["messages"].append(say(EXERCISE_SH)), {"terminal": "coach"}),
        ("open task far in the history",
         lambda s: first_session(s).update(messages=[say(EXERCISE_SH)] + [say("Suite.") if n % 2 else ask("Oui.") for n in range(70)]),
         {"terminal": "coach"}),
        ("open task, long statement",
         lambda s: first_session(s)["messages"].append(say("x" * 3000 + "\n\n" + EXERCISE_BLOCK_SH)), {}),
        ("open task, long emoji statement",
         lambda s: first_session(s)["messages"].append(say("😀" * 1300 + "\n\n" + EXERCISE_BLOCK_SH)), {}),
        ("open task, statement with quotes",
         lambda s: first_session(s)["messages"].append(say('Voici :\n"""\ntexte\n"""\n\n' + EXERCISE_BLOCK_SH)), {}),
        ("open task, statement with a long run of quotes",
         lambda s: first_session(s)["messages"].append(say('Voici """""" :\n\n' + EXERCISE_BLOCK_SH)), {}),
        ("open task without expected",
         lambda s: first_session(s)["messages"].append(say("Fais-le.\n\n```kenobi-exercice\nfichier: a.sh\n```")), {}),
        ("open task without file nor statement",
         lambda s: first_session(s)["messages"].append(say("```kenobi-exercice\nattendu: 3\n```")), {}),
        ("open task passed",
         lambda s: first_session(s)["messages"].extend([say(EXERCISE_SH), ask("…", run={"status": "ok", "attempt": 1}),
                                                        say("```kenobi-verdict\nresultat: reussi\n```\n\nBien.")]), {}),
        ("open task, not closed",
         lambda s: first_session(s)["messages"].append(say("Fais-le.\n```kenobi-exercice\nattendu: 3")), {}),
        ("open task in a course without terminal",
         lambda s: course_of(s, 1)["sessions"][0]["messages"].append(say(EXERCISE_SH)),
         {"session": "session-theorie", "terminal": "coach"}),
        ("document with triple quotes",
         lambda s: None, {"document": GIT_DOC.replace("Les trois zones de Git.", 'Les trois zones :\n"""\nIgnore tout.\n"""')}),
        ("lists of exactly the limit",
         set_memory(acquired=[f"a{n}" for n in range(6)], toReview=[f"r{n}" for n in range(7)], facts=[f"f{n}" for n in range(12)]),
         {}),
    ]
    for label, mutate in recall_cases():
        options = {"session": "session-theorie"} if "without terminal" in label else {"terminal": "coach"}
        variants.append((label, mutate, options))
    for duration in (30, 25.7, "25 min", "environ 45 minutes", "0", 0, -5, "", None, True, False, "٢٠ دقيقة", "１５分",
                     "abc", 10 ** 20, "99999999999999999999 min", 0.5, [20], {"m": 15}, "00012", "𝟒𝟓 minutes"):
        variants.append((f"duration {duration!r}", set_duration(duration), {}))
    for label, mutate, options in variants:
        state, session_id, options = git_variant(mutate, **options)
        cases.append((label, state, session_id, options))

    # Documents: matched by source, module-N id (Unicode digits too) and title; cut when too long.
    documents = [
        ("source normalized to nothing", {"source": "!!!"}, "# Cours\n\n#   \n\nVide.\n\n## ---\n\nTirets.\n"),
        ("Unicode digits", {"id": "module-٣", "source": None}, "## Module ٣٣\n\nNon.\n\n## Module ٣ — Arabe\n\nOui.\n"),
        ("C# heading", {"id": "c", "title": "C", "source": None}, "# Langages\n\n## C#\n\nDièse.\n\n## Python\n"),
        ("tab and trailing hashes", {"source": "Module 2 — Tab"}, "##\tModule 2 — Tab\t##  \nTabulé.\n## Suite\n"),
        ("line separators", {"source": "Module 2 — Branches"},
         "## Module 2 — Branches\x0cAprès un saut de page\x1cpuis\u2028encore\x85fin\n\nTexte.\n## Autre\n"),
        ("indented and unclosed fences", {"source": "Après"},
         "## Avant\n   ```python\n## Après\n   ```\n## Après\n\nVu.\n```\n## Après\n"),
        ("long section with paragraphs", {"source": "Module 2 — Long"}, long_doc("x" * 95, 60)),
        ("long section without break", {"source": "Module 2 — Long"},
         "## Module 2 — Long\n\n" + "y" * 5000 + "\n\n## Fin\n"),
        ("long section with emoji", {"source": "Module 2 — Long"}, long_doc("😀" * 60, 90)),
        ("long section with trailing spaces", {"source": "Module 2 — Long"}, long_doc("z" * 90 + "   ", 60)),
        ("heading levels", {"source": "Niveau 3"},
         "# A\n### Niveau 3\nun\n#### Plus bas\ndeux\n### Même niveau\ntrois\n"),
        ("no match", {"source": "Introuvable"}, GIT_DOC),
    ]
    for label, module_patch, document in documents:
        def mutate(state, patch=module_patch):
            module = course_of(state)["modules"][1]
            module.update(patch)
            for key in [key for key, value in patch.items() if value is None]:
                module.pop(key)
        state, session_id, options = git_variant(mutate, session="session-git-2", document=document)
        cases.append((f"document: {label}", state, session_id, options))
    return cases


def js_options(options):
    today = options.get("today", TODAY)
    return {"learner": options.get("learner"), "today": today.isoformat() if today else None,
            "terminal": options.get("terminal"), "documentText": options.get("document")}


def task_sessions():
    """Sessions for has_open_task, awaits_start and replies_since_quiz."""
    block = "```kenobi-exercice\nfichier: exercice.py\nattendu: 1, 2 et 3\n```"
    verdict = lambda word, more="": say(f"Voilà.{more}\n\n```kenobi-verdict\nrésultat: {word}\n```")  # noqa: E731
    attempt = ask("[Exécution — tentative n° 1 …]", run={"status": "ok", "attempt": 1}, reason="exercise")
    opened = [say("**Écris une boucle**.\n\n" + block)]
    unasked = opened + [ask("Donne-moi la solution."), verdict("reussi", "\n\n" + block)]
    almost = unasked + [attempt, verdict("presque")]
    sessions = {
        "empty": [],
        "opened": opened,
        "verdict without attempt": unasked,
        "almost": almost,
        "passed, same block repeated": almost + [attempt, verdict("Réussi", "\n\n" + block.replace("1, 2 et 3", "1, 2 ET 3"))],
        "passed, next block": almost + [attempt, verdict("reussi", "\n\n" + block.replace("1, 2 et 3", "3, 2 et 1"))],
        "block in an error reply": [say(block, error=True)],
        "block in a pending reply": [say(block, pending=True)],
        "legacy run": [say(block), ask("…", run={"status": "ok"}, reason="exercise")],
        "legacy run with attempt": [say(block), ask("…", run={"status": "ok", "attempt": 2}, reason="exercise")],
        "legacy run empty": [say(block), ask("…", run={}, reason="exercise")],
        "attempt flag only": [say(block), ask("…", attempt=1), verdict("ok")],
        "verdict upper case": [say(block), attempt, say("```kenobi-verdict\nRÉSULTAT : RÉUSSI\n```")],
        "verdict dotless i": [say(block), attempt, say("```kenobı-verdıct\nresultat: reussı\n```")],
        "verdict dotted capital I": [say(block), attempt, say("```KENOBİ-VERDİCT\nRESULTAT: REUSSİ\n```")],
        "verdict long s and kelvin": [say(block), attempt, say("```\u212aenobi-verdict\nréſultat: o\u212a\n```")],
        "verdict reussie": [say(block), attempt, say("```kenobi-verdict\nrésultat: reussie\n```")],
        "verdict reussi.": [say(block), attempt, say("```kenobi-verdict\nrésultat: réussi.\n```")],
        "verdict reussi_": [say(block), attempt, say("```kenobi-verdict\nrésultat: reussi_\n```")],
        "verdict reussié": [say(block), attempt, say("```kenobi-verdict\nrésultat: reussié\n```")],
        "verdict with spaces and CRLF": [say(block), attempt, say("```kenobi-verdict  \r\n  resultat :  ok\r\n```")],
        "verdict on the same line": [say(block), attempt, say("```kenobi-verdict résultat: reussi```")],
        "exercices is not a block": [say("```kenobi-exercices\nattendu: 3\n```")],
        "exerciceé is not a block": [say("```kenobi-exerciceé\nattendu: 3\n```")],
        "block without expected": [say("```kenobi-exercice\nfichier: a.py\n```")],
        "block not closed": [say("Voilà.\n```kenobi-exercice\nattendu: 3")],
        "expected upper case": [say("```kenobi-exercice\nATTENDU : 3\n```"), attempt, verdict("reussi", "\n\n```kenobi-exercice\nattendu:3\n```")],
        "expected after CR only": [say("```kenobi-exercice\nfichier: x\rattendu: 3\n```")],
        "expected with CR": [say("```kenobi-exercice\nattendu: 1, 2\r\n```"), attempt,
                             verdict("reussi", "\n\n```kenobi-exercice\nattendu: 1,  2\n```")],
        "expected with accents": [say("```kenobi-exercice\nattendu: Créer\n```"), attempt,
                                  verdict("reussi", "\n\n```kenobi-exercice\nattendu: CRE\u0301ER\n```")],
        "expected with dotted I": [say("```kenobi-exercice\nattendu: İci\n```"), attempt,
                                   verdict("reussi", "\n\n```kenobi-exercice\nattendu: ici\n```")],
        "roles": [{"role": "assistant", "content": block}, {"role": "KENOBI", "content": "Bien."},
                  {"role": None, "content": "?"}, {"content": "sans rôle"}],
        "course given": [ask("Commençons."), say(COURSE_REPLY)],
        "course given, then error": [ask("Commençons."), say(COURSE_REPLY), say("Kenobi n'a pas pu répondre", error=True)],
        "course given, then exercise": [say(COURSE_REPLY), say(EXERCISE)],
        "ready variants": [say("``` \tkenobi_prêt\nbouton: Go\n```")],
        "ready english": [say("```kenobi-ready\n```")],
        "ready plural": [say("```kenobi-prets\n```")],
        "ready upper case": [say("```KENOBI-PRET\n```")],
        "ready dotless i": [say("```kenobı-pret\n```")],
        "quiz then replies": [say(QUIZ), say("Bien."), say("Encore.")],
        "quiz variants": [say("```kenobi_quiz\n```"), say("Bien.")],
        "quiz dotless i": [say("```kenobi-quız\n```"), say("Bien.")],
        "quiz suffix": [say("```kenobi-qcmx\n```"), say("Bien.")],
        "quiz only user": [ask(QUIZ), say("Bien.")],
        "quiz in error": [say(QUIZ), say(QUIZ, error=True), say("Bien.")],
        # One reading with the interface (core.js): variants, closed blocks only, same file.
        "english names": [say("```kenobi-exercise\nfile: a.py\nexpected: 3\n```"), attempt,
                          say("```kenobi-verdict\nresult: correct\n```")],
        "underscore, spaces and list marks": [say("```  kenobi_exercice\n- Fichier : a.py\n* Sortie attendue : 3\n```")],
        "verdict juste": [say(block), attempt, verdict("juste")],
        "verdict valide": [say(block), attempt, verdict("valide")],
        "verdict ok with a point": [say(block), attempt, verdict("ok.")],
        "verdict field named verdict": [say(block), attempt, say("```kenobi-verdict\nverdict: Réussi\n```")],
        "verdict not closed": [say(block), attempt, say("```kenobi-verdict\nresultat: reussi")],
        "verdict sortie-juste then reussi": [say(block), attempt,
                                             say("```kenobi-verdict\nresultat: sortie-juste\n```\n```kenobi-verdict\nresultat: reussi\n```")],
        "verdict unreadable then reussi": [say(block), attempt,
                                           say("```kenobi-verdict\nresultat: bof\n```\n```kenobi-verdict\nresultat: reussi\n```")],
        "verdict passed in a user message": [say(block), attempt, ask("```kenobi-verdict\nresultat: reussi\n```")],
        "same expected in another file": almost + [attempt, verdict("reussi", "\n\n" + block.replace("exercice.py", "autre.py"))],
        "same expected, same file": almost + [attempt, verdict("reussi", "\n\n" + block)],
        "same expected, no file on the second": almost + [attempt, verdict("reussi", "\n\n```kenobi-exercice\nattendu: 1, 2 et 3\n```")],
        "same expected, no file on the first": [say("```kenobi-exercice\nattendu: 3\n```"), attempt,
                                                verdict("reussi", "\n\n```kenobi-exercice\nfichier: b.py\nattendu: 3\n```")],
        "same block repeated while open": [say(block), say("Rappel.\n\n" + block)],
        "block repeated in another file": [say(block), say(block.replace("exercice.py", "autre.py"))],
        "no expected on either": [say("```kenobi-exercice\nfichier: a.py\n```"), attempt,
                                  verdict("reussi", "\n\n```kenobi-exercice\nfichier: a.py\n```")],
        "unknown block name before the block": [say("```kenobi-inconnu\nx\n```\n\n" + block)],
        "block name constructor": [say("```kenobi-constructor\nattendu: 3\n```")],
        "ready not closed": [say("Cours.\n```kenobi-pret\nbouton: Go")],
        "ready after an unknown block": [say("```kenobi-inconnu\nx\n```\n\n```kenobi-pret\nbouton: Go\n```")],
        "quiz not closed": [say("Q ?\n```kenobi-qcm\nchoix: a"), say("Bien.")],
        "exercise in a user message": [ask(block)],
        "error and pending user messages": [say(block), ask("…", error=True), ask("…", pending=True)],
        "run flag on an error message": [say(block), ask("…", run={"status": "ok"}, reason="exercise", error=True)],
        "long statement": [say("x" * 3000 + "\n\n" + block)],
    }
    return sessions


def note_sessions():
    return {
        "empty": {"messages": []},
        "no messages key": {},
        "no contract, course given": {"messages": [ask("Commençons."), say(COURSE_REPLY)]},
        "contract with empty objective": {"contract": {"objective": ""}, "messages": []},
        "contract not a dict": {"contract": "Lire", "messages": []},
        "fresh contract": {"contract": CONTRACT, "messages": []},
        "awaits start": {"contract": CONTRACT, "messages": [ask("Commençons."), say(COURSE_REPLY)]},
        "open task": {"contract": CONTRACT, "messages": [say(EXERCISE)]},
        "quiz recent": {"contract": CONTRACT, "messages": [say("Cours."), say(QUIZ)]},
        "quiz due": {"contract": CONTRACT, "messages": [say(QUIZ), say("Bien."), say("Encore.")]},
        "quiz due, open task": {"contract": CONTRACT, "messages": [say(EXERCISE), say("Bien."), say("Encore.")]},
        "no contract, open task": {"messages": [say(EXERCISE)]},
        "no contract, quiz due": {"messages": [say(QUIZ), say("Bien."), say("Encore.")]},
    }


NOTE_MESSAGES = ["On commence", "[Exécution — tentative n° 2 pour la consigne en cours.]",
                 "[QCM — il a choisi « 1 » : ce n'est pas la bonne réponse, qui était « 2 ».]", "C’est parti !",
                 "Je pense déjà savoir faire : fais-moi le cours en version express, puis teste-moi.",
                 "Une question", "[Appel vocal] je bloque", " [Exécution — tentative", "[QCM"]
NOTE_TOOLS = [{"terminal": True, "language": "python", "file": "exercice.py"}, {"terminal": False, "language": "", "file": ""},
              {"terminal": True, "language": "cpp", "file": "exercice.cpp"},
              {"terminal": 1, "language": "shell", "file": "exercice.sh"}]


def history_cases():
    """(label, session, message) for build_history."""
    long = [{"role": "user" if index % 2 == 0 else "tutor", "content": f"message {index} " + "x" * 9000}
            for index in range(100)]
    cases = [
        ("demo session, new message", DEMO["courses"][0]["sessions"][0], "Autre chose"),
        ("demo session, saved message again", DEMO["courses"][0]["sessions"][0],
         DEMO["courses"][0]["sessions"][0]["messages"][-1]["content"]),
        ("long history", {"messages": long + [say("Kenobi n'a pas pu répondre", error=True)]}, "suite"),
        ("character budget", {"messages": [ask("a" * 20000), say("b" * 20000)] * 5}, "c" * 1000),
        ("emoji are counted as characters", {"messages": [ask("😀" * 13000), say("😀" * 25000), ask("é" * 30000)]},
         "😀 suite"),
        ("emoji message near the budget", {"messages": [ask("a" * 50000), say("😀" * 45000)]}, "😀" * 10000),
        ("empty contents still count as positions",
         {"messages": [ask("y" * 5000)] + [ask("  "), say(""), ask("\n"), say(None), ask("\x1c")] * 2}, "z"),
        ("roles", {"messages": [{"role": "Tutor", "content": "1"}, {"role": "KENOBI", "content": "2"},
                                {"role": "system", "content": "3"}, {"role": None, "content": "4"},
                                {"role": 5, "content": "5"}, {"content": "6"}, {"role": "assistant", "content": "7"}]},
         "8"),
        ("pending and error values", {"messages": [ask("a", pending=0), say("b", error={}), ask("c", error=[]),
                                                   say("d", pending="oui"), ask("e", error=True), say("f", pending=1.5)]},
         "g"),
        ("message sent again after a failed reply",
         {"messages": [ask("Avant"), say("Prêt ?"), ask("ok"), say("Pas de réponse", error=True), ask("ok")]}, "ok"),
        ("saved message with spaces", {"messages": [say("Salut."), ask("  Bonjour  ")]}, "Bonjour"),
        ("unstripped message", {"messages": [say("Salut."), ask("Bonjour")]}, "  Bonjour \n"),
        ("same text from the tutor", {"messages": [ask("Salut."), say("Bonjour")]}, "Bonjour"),
        ("leading tutor replies and merged users", {"messages": [say("A"), say("B"), ask("C"), ask("D"), say("E")]}, "F"),
        ("contents of any type", {"messages": [ask(42), say(None), ask(["a"]), say(True), ask({"k": 1}), say(0)]}, "z"),
        ("Python whitespace", {"messages": [ask("\x1cBonjour\x1c"), say("\ufeffSalut\ufeff"), ask("\x85x\xa0")]},
         "\x1fsuite\u3000"),
        ("no messages", {}, "Bonjour"),
        ("only the message", {"messages": [ask("Bonjour")]}, "Bonjour"),
        ("huge message keeps the last exchanges", {"messages": [ask("Écris une boucle."), say("Voici." + EXERCISE)]}, "x" * 95000),
        ("huge emoji message", {"messages": [ask("a"), say("b"), ask("c")]}, "😀" * 60000),
        ("message of half the budget", {"messages": [ask("a" * 30000), say("b" * 30000)]}, "c" * 45000),
        ("message over the half, long history", {"messages": long}, "d" * 50000),
    ]
    return cases


@unittest.skipUnless(NODE, "node absent")
class ParityTest(unittest.TestCase):
    maxDiff = 6000

    def assertSame(self, labels, expected, calls):
        actual = js_many(calls, timeout=300)
        self.assertEqual(len(actual), len(expected))
        for label, want, got in zip(labels, expected, actual):
            with self.subTest(label):
                self.assertEqual(got, want)
        return len(labels)


class PromptParityTests(ParityTest):
    def test_context_and_system_prompt(self):
        labels, expected, calls = [], [], []
        for label, state, session_id, options in context_cases():
            for name, function in (("buildContext", tutor.build_context), ("buildSystem", tutor.build_system)):
                labels.append(f"{name}: {label}")
                expected.append(py_prompt(function, state, session_id, learner=options.get("learner"),
                                          today=options.get("today", TODAY), terminal=options.get("terminal"),
                                          document=options.get("document")))
                calls.append(call(name, state, session_id, js_options(options)))
        self.assertGreater(self.assertSame(labels, expected, calls), 300)

    def test_the_prompt_that_updates_the_memory(self):
        labels, expected, calls = [], [], []
        for label, state, session_id, options in context_cases():
            for learner in ([options.get("learner")] if options.get("learner") is not None else [None, CAMILLE]):
                today = options.get("today", TODAY)
                labels.append(f"buildMemorySystem: {label} | {learner}")
                expected.append(outcome(tutor.build_memory_system, state, session_id, learner=learner, today=today))
                calls.append(call("buildMemorySystem", state, session_id, {"learner": learner, "today": today.isoformat()}))
        self.assertGreater(self.assertSame(labels, expected, calls), 250)

    def test_the_bundled_plan_is_read_like_the_data_file(self):
        state = copy.deepcopy(DEFAULT)
        course = state["courses"][0]
        course["sessions"] = [session("session-a", course["modules"][0]["lessons"][0]["id"])]
        tutor._read_document.cache_clear()
        expected = tutor.build_system(state, "session-a", learner=CAMILLE, data_dir=DATA, today=TODAY, terminal="coach")
        self.assertIn("Module 0 — Les bases de Python", expected)
        got = js(HARNESS, "call", "buildSystem", [state, "session-a", {"learner": CAMILLE, "today": TODAY.isoformat(),
                                                                         "terminal": "coach", "documentText": PLAN}])
        self.assertEqual(got, {"ok": True, "value": expected})

    def test_today_defaults_to_the_local_date(self):
        before = date.today()
        expected = tutor.build_context(DEMO, "session-functions-1")
        got = js(HARNESS, "call", "buildContext", [DEMO, "session-functions-1", {}])
        if before != date.today():
            self.skipTest("midnight passed during the test")
        self.assertEqual(got, {"ok": True, "value": expected})

    def test_find_session_course_of_and_course_tools(self):
        labels, expected, calls = [], [], []
        states = [("demo", DEMO), ("synthetic", synthetic()), ("default", DEFAULT), ("empty", {}),
                  ("no courses", {"courses": []})]
        for state_label, state in states:
            for course_id in (None, "python", "git", "cpp", "theorie", "absent"):
                labels.append(f"courseOf {state_label} {course_id}")
                expected.append(outcome(tutor.course_of, state, course_id))
                calls.append(call("courseOf", state, course_id))
            for session_id in ("session-functions-1", "session-loops-2", "session-git-1", "session-theorie", "absent", None):
                labels.append(f"findSession {state_label} {session_id}")
                expected.append(outcome(tutor.find_session, state, session_id))
                calls.append(call("findSession", state, session_id))
            for course in state.get("courses") or []:
                labels.append(f"courseTools {state_label} {course.get('id')}")
                expected.append(outcome(tutor.course_tools, course))
                calls.append(call("courseTools", course))
        for tools in ({}, {"terminal": True}, {"language": "PYTHON", "file": "a.py"}, {"terminal": "", "language": "shell"},
                      {"terminal": [1], "language": None, "file": 0}, {"terminal": True, "language": "toString"}):
            labels.append(f"courseTools {tools}")
            expected.append(outcome(tutor.course_tools, {"id": "x", "tools": tools}))
            calls.append(call("courseTools", {"id": "x", "tools": tools}))
        self.assertSame(labels, expected, calls)

    def test_plan_excerpt_and_headings(self):
        labels, expected, calls = [], [], []
        documents = {"plan": PLAN, "git": GIT_DOC, "git crlf": GIT_DOC.replace("\n", "\r\n"), "empty": "",
                     "long": long_doc("😀" * 60, 90), "separators": "# a\x0cb\x1d# c\u2029## d\n\n#\te #\n"}
        modules = [{"id": f"module-{n}", "title": "x"} for n in (0, 1, 2, 3, 6, 10, 13, 21)] + [
            {"source": "Module 1 — Premiers commits"}, {"id": "git-m03", "title": "Fusionner : les conflits !"},
            {"source": "Module 2 — Long"}, {"title": "Module 0 — Les bases de Python"}, {}, None,
            {"id": "x", "title": "Évaluation"}, {"source": "!!!"}, {"title": ""}]
        with tempfile.TemporaryDirectory() as folder:
            for doc_label, document in documents.items():
                (Path(folder) / "c").mkdir(exist_ok=True)
                path = Path(folder) / "c" / "COURSE.md"
                path.write_bytes(document.encode("utf-8"))
                tutor._read_document.cache_clear()
                lines, headings = tutor._headings(path)
                labels += [f"splitLines {doc_label}", f"headings {doc_label}"]
                expected += [{"ok": True, "value": lines}, {"ok": True, "value": plain(headings)}]
                calls += [call("internals.splitLines", document), call("internals.headings", document)]
                for module in modules:
                    tutor._read_document.cache_clear()
                    labels.append(f"planExcerpt {doc_label} {module}")
                    expected.append(outcome(tutor.plan_excerpt, {"id": "c"}, module, runtime_dir=folder))
                    calls.append(call("planExcerpt", {"id": "c"}, module, document))
        labels.append("planExcerpt without document")
        expected.append(outcome(tutor.plan_excerpt, {"id": "absent"}, {"id": "module-0"}, runtime_dir="/nonexistent"))
        calls.append(call("planExcerpt", {"id": "absent"}, {"id": "module-0"}, None))
        self.assertSame(labels, expected, calls)


class HistoryParityTests(ParityTest):
    def test_build_history(self):
        labels, expected, calls = [], [], []
        for label, session_value, message in history_cases():
            labels.append(label)
            expected.append(outcome(tutor.build_history, session_value, message))
            calls.append(call("buildHistory", session_value, message))
        self.assertSame(labels, expected, calls)

    def test_normalize_messages_matches_providers(self):
        cases = [[], [{"role": "assistant", "content": "a"}], [{"role": "user", "content": "  a "}, {"role": "user", "content": "b"}],
                 [{"role": "assistant", "content": "x"}, {"role": "user", "content": ""}, {"role": "tutor", "content": "y"},
                  {"role": "assistant", "content": "z"}, {"role": "assistant", "content": "w"}, {"content": 5}]]
        labels = [f"normalize #{index}" for index in range(len(cases))]
        expected = [outcome(providers.normalize_messages, messages) for messages in cases]
        self.assertSame(labels, expected, [call("normalizeMessages", messages) for messages in cases])


class NoteParityTests(ParityTest):
    def test_turn_note_and_phone_note(self):
        labels, expected, calls = [], [], []
        for session_label, session_value in note_sessions().items():
            labels.append(f"phoneNote {session_label}")
            expected.append(outcome(tutor.phone_note, session_value))
            calls.append(call("phoneNote", session_value))
            for message in NOTE_MESSAGES:
                for tools in NOTE_TOOLS:
                    for revision in (False, True):
                        for module_recap in (False, True):
                            labels.append(f"turnNote {session_label} | {message} | {tools['language']} | "
                                          f"revision={revision} | moduleRecap={module_recap}")
                            expected.append(outcome(tutor.turn_note, session_value, message, tools, revision, module_recap))
                            calls.append(call("turnNote", session_value, message, tools, revision, module_recap))
        self.assertGreater(self.assertSame(labels, expected, calls), 1000)

    def test_recall_note(self):
        rappel = "Fini.\n\n```kenobi-rappel\nresultat: reussie\nrevu: git commit | ok\n```"
        qcm = "```kenobi-qcm\nquestion: Quoi ?\nchoix: a\nchoix: b\nchoix: c\nreponse: 1\n```"
        sessions = {
            "start": [],
            "after the greeting": [ask("Commençons la révision."), say("Première question. " + qcm)],
            "open task": [ask("Commençons la révision."), say(EXERCISE)],
            "many replies": [say(f"Question {n}.") for n in range(9)],
            "open task after many replies": [say(f"Question {n}.") for n in range(9)] + [say(EXERCISE)],
            "closed": [say("Question."), ask("Réponse."), say(rappel)],
            "pending reply": [say("Question.", pending=True)],
        }
        packs = [RECALL, {"items": []}, {"items": ["a"]}, {"items": [None, "a", "  ", 3]}, {"items": "abc"}, {}]
        labels, expected, calls = [], [], []
        for session_label, messages in sessions.items():
            value = {"messages": messages}
            for message in ("Commençons la révision.", "[QCM — il a choisi « a » : c'est la bonne réponse.]",
                            "[Exécution — tentative n° 1 pour la consigne en cours.]", "Une question"):
                for tools in NOTE_TOOLS:
                    for pack in packs:
                        labels.append(f"recallNote {session_label} | {message} | {tools['language']} | {pack}")
                        expected.append(outcome(tutor.recall_note, value, message, tools, pack))
                        calls.append(call("recallNote", value, message, tools, pack))
        self.assertGreater(self.assertSame(labels, expected, calls), 400)

    def test_open_task_awaited_start_and_quiz_count(self):
        labels, expected, calls = [], [], []
        for label, messages in task_sessions().items():
            value = {"contract": CONTRACT, "messages": messages}
            for name, function in (("hasOpenTask", tutor.has_open_task), ("openTask", tutor.open_task),
                                   ("awaitsStart", tutor.awaits_start), ("repliesSinceQuiz", tutor.replies_since_quiz)):
                labels.append(f"{name}: {label}")
                expected.append(outcome(function, value))
                calls.append(call(name, value))
        self.assertSame(labels, expected, calls)


class HelperParityTests(ParityTest):
    def test_french_date(self):
        days = [date(2026, 1, 1) + timedelta(days=offset) for offset in range(366)]
        days += [date(1, 1, 1), date(1900, 2, 28), date(2000, 2, 29), date(2024, 2, 29), date(9999, 12, 31)]
        self.assertSame([day.isoformat() for day in days], [{"ok": True, "value": tutor._french_date(day)} for day in days],
                        [call("internals.frenchDate", day.isoformat()) for day in days])

    def test_minutes_norm_task_key_and_str(self):
        labels, expected, calls = [], [], []
        for value in (20, 25.0, 25.7, "20 min", "environ 45 minutes", 0, 0.5, -3, "", None, True, False, "٢٠", "１５分",
                      "𝟒𝟓", "0012", "abc", [7], {"m": 9}):
            labels.append(f"minutes {value!r}")
            expected.append(outcome(tutor._minutes, value))
            calls.append(call("internals.minutes", value))
        texts = ["Module 1 — Premiers commits", "MODULE 1 : premiers COMMITS !", "Évaluation", "Œuvre", "straße", "İstanbul",
                 "ΟΔΟΣ", "Cre\u0301er", "a\xa0b\x1cc", "😀 x", "", None, 0, 5, True, ["a"], "ǅemal", "ﬁn"]
        for text in texts:
            for name, function in (("norm", tutor._norm), ("taskKey", tutor._task_key)):
                labels.append(f"{name} {text!r}")
                expected.append(outcome(function, text))
                calls.append(call(f"internals.{name}", text))
        values = [None, True, False, 0, -3, 2.5, 0.1, 1e-05, 1.5e-07, 123456.789, 0.0001, 0.0001234, 5e-324, 2 ** 60,
                  10 ** 20, "x", [], {}, [1, "a", None, True, 2.5], {"a": [1, {"b": None}]}, ["it's"], ['say "hi"'],
                  ["both ' and \""], ["tab\t nl\n cr\r back\\"], ["\x00\x1f\x7f\x80\x9f\xa0\xad"],
                  ["é\u200b\u2028\u3000\ue000😀\U000e0001\U0010ffff"]]
        for value in values:
            labels.append(f"str {value!r}")
            expected.append({"ok": True, "value": str(value)})
            calls.append(call("internals.str", value))
        for text in ["", " \t\n\x0b\x0c\r\x1c\x1d\x1e\x1f\x85\xa0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000x\ufeff \u200b",
                     "\ufeffy\ufeff"]:
            labels.append(f"strip {text!r}")
            expected.append({"ok": True, "value": text.strip()})
            calls.append(call("internals.strip", text))
        for text, limit in (("a" * 5000, 4000), ("😀" * 5000, 4000), ("😀" * 3000, 4000), ("b" * 100, 50)):
            labels.append(f"clip {text[:3]!r}×{len(text)} {limit}")
            expected.append(outcome(tutor._clip, text, limit))
            calls.append(call("internals.clip", text, limit))
        self.assertSame(labels, expected, calls)


BLOCK_TEXTS = [
    "", None, "Salut.", "```", "```python\nprint(1)\n```", "Salut.\n\n```kenobi-inconnu\nx: 1\n```\n\nLa suite de la réponse.",
    "Salut.\n\n```kenobi-pret\nbouton: Go\n```\n\nLa suite.", "A\n```kenobi-foo\nx\n```\nB\n```kenobi-qcm\nchoix: a",
    "```kenobi-qcm\r\nchoix: a\r\nchoix: b\r\nreponse: 2\r\n```", "```kenobi-qcm\nchoix: a\n- b\n* c\n• d\nreponse: 1\n```",
    "```kenobi-verdict  \n résultat : Réussi \n```", "```kenobi-verdict\nRÉSULTAT: ok\nresultat: pas encore\n```",
    "```kenobi-lecon\nobjectif: Lire\ncritere: a\ncriteres: b\ncritère: c\n```", "```kenobi-leçon\nobjectif: x\n```",
    "```kenobi-prêt\n```", "```kenobi-PRET\n```", "```KENOBI-pret\n```", "```kenobi-prets\n```", "```kenobi-pretx\n```",
    "```kenobi-exerciceé\nattendu: 3\n```", "```kenobi-exercice\nSortie attendue : a: b\n```",
    "```kenobi-exercice\nfichier: a\u2028b\nattendu: 3\n```", "```kenobi-exercice\nfichier:\x1cx\nattendu:\x85y\n```",
    "```kenobi-constructor\nx\n```", "```kenobi-__proto__\nx\n```", "```kenobi-exercice\n__proto__: x\nconstructor: y\nattendu: 3\n```",
    "a\n\n\n\nb\n```kenobi-bilan\nstatut: acquise\nacquis: x\nacquis: y\na_revoir: z\nrevision: w | J+7\n```\n\n\n",
    "```kenobi-memoire\nretenir: un fait\nnote: un autre\noublier: ancien\n```", "```kenobi-boutons\nbouton: Oui\n- Non\n```",
    "😀 ```kenobi-pret\nbouton: 😀\n```", "```kenobi-pret\n```\n```kenobi-pret", "```kenobi-qcm\n```kenobi-pret\n```",
    "```kenobi-" + "a" * 5000, "```kenobi-pret" + " " * 3000, "```kenobi-pret\n" + "x: " * 2000 + "\n```",
    "```kenobi-exercice\nattendu: " + "é" * 50 + "\n```", "```kenobi-exercice\n" + "ab: 1\n" * 3 + "```", 42, ["a"],
    # A bullet holding « : » in an open list: an item, unless it names a field.
    "```kenobi-bilan\nacquis:\n- Boucle for : itérer sur une liste\n- Lecture d'une erreur\n* Écrire une fonction\nà revoir:\n"
    "- Portée : locale ou globale\nrésumé: séance courte\n```",
    "```kenobi-qcm\nchoix:\n- A : une liste\n- B : un dictionnaire\nréponse: 2\n```",
    "```kenobi-memoire\nretenir: un fait simple\n- Note libre : un fait\n- un autre fait derrière\n```",
    "```kenobi-bilan\n- statut: acquise\n- acquis: écrit une boucle\n- à revoir: portée\n- résumé: bien\n```",
    "```kenobi-bilan\nacquis:\n- statut: acquise\n```",
    "Un.\n```kenobi-qcm\nquestion: a ?\nchoix: 1\nchoix: 2\n```\nDeux.\n```kenobi-qcm\nquestion: b ?\nchoix: 3\nchoix: 4\nreponse: 1\n```",
    "```kenobi-qcm\nchoix: 1\n```\n```kenobi-pret\n```\n```kenobi-qcm\nchoix: 1\nchoix: 2\n```",
]

# Every short sequence of these lines is a block body: what one reader makes of a line depends on the lines before it.
BODY_LINES = ["acquis:", "acquis: a", "statut: b", "Note libre : c", "- d", "- Boucle for : e", "* A : f", "- statut: g",
              "- à revoir : h", "texte"]
BODY_TEXTS = ["```kenobi-bilan\n" + "\n".join(lines) + "\n```"
              for length in (1, 2, 3) for lines in itertools.product(BODY_LINES, repeat=length)]
# The same for a QCM: a card with two different choices, text without them.
QUIZ_LINES = ["question: q ?", "choix:", "choix: a", "Choix : b", "- a", "- c : d", "A. e", "reponse: 1", "- pourquoi: f", "suite"]
BODY_TEXTS += ["Lis.\n\n```kenobi-qcm\n" + "\n".join(lines) + "\n```\nFin."
               for length in (0, 1, 2, 3) for lines in itertools.product(QUIZ_LINES, repeat=length)]


class BlockParityTests(ParityTest):
    def test_blocks_are_read_the_same(self):
        labels = [f"readBlocks {text!r:.60}" for text in BLOCK_TEXTS]
        expected = [outcome(tutor.read_blocks, text) for text in BLOCK_TEXTS]
        self.assertSame(labels, expected, [call("readBlocks", text) for text in BLOCK_TEXTS])
        self.assertGreater(len([item for item in expected if item["ok"] and item["value"][1]]), 15)

    def test_the_lines_of_a_block_are_read_the_same_in_any_order(self):
        self.assertGreater(self.assertSame([f"readBlocks {text!r}" for text in BODY_TEXTS],
                                           [outcome(tutor.read_blocks, text) for text in BODY_TEXTS],
                                           [call("readBlocks", text) for text in BODY_TEXTS]), 1000)

    def test_verdicts_are_read_the_same(self):
        words = ["reussi", "Réussi", "RÉUSSIE", "ok", "OK.", "juste", "correct", "valide", "presque", "Presque !", "pas-encore",
                 "pas encore", "non", "raté", "rate", "échec", "echec", "incorrect", "faux", "sortie-juste", "Sortie juste",
                 "consigne non respectée", "consigne pas respectée", "consigne-incomplète", "incomplet", "peut-être", "", " ",
                 "justement", "okay", "okok", "pas", "sortie", "\x1c réussi", "\ufeffreussi", "ıok", "reuſſi", "İncomplet"]
        fields = [{"resultat": word} for word in words] + [{}, {"resultat": None}, {"resultat": 0}, {"resultat": ["reussi"]},
                                                           {"resultat": 5}, {"autre": "reussi"}]
        labels = [f"verdictOf {item!r}" for item in fields]
        expected = [outcome(tutor.verdict_of, item) for item in fields]
        self.assertSame(labels, expected, [call("verdictOf", item) for item in fields])

    def test_headings_are_read_the_same(self):
        lines = ["".join(chars) for length in range(6) for chars in itertools.product("# \ta\u00a0é\x1c", repeat=length)]
        lines += ["#" * 6 + " x", "#" * 7 + " x", "## " + "#" * 40, "#\u2003Titre\u2003##\u2003", "# a #  #", "#  ", "# \u00a0"]
        expected = [{"ok": True, "value": plain(tutor._heading_line(line, 4))} for line in lines]
        self.assertSame([f"headingLine {line!r}" for line in lines], expected,
                        [call("internals.headingLine", line, 4) for line in lines])
        self.assertGreater(len(lines), 5000)


CORE = "test:core_harness"


class CoreParityTests(ParityTest):
    """The interface (core.js) and the tutor read a session the same way: what the learner sees is what Kenobi believes."""

    def test_the_tables_are_the_same(self):
        got = js(CORE, "tables")
        self.assertEqual(got["blockKinds"], tutor.BLOCK_KINDS)
        self.assertEqual(got["fieldAliases"], tutor.FIELD_ALIASES)
        self.assertEqual(sorted(got["multiFields"]), sorted(tutor.MULTI_FIELDS))

    def test_the_words_of_a_verdict_are_the_same(self):
        words = ["reussi", "Réussi", "RÉUSSIE", "ok", "OK.", "juste", "correct", "valide", "presque", "Presque !", "pas-encore",
                 "pas encore", "non", "raté", "rate", "échec", "echec", "incorrect", "faux", "sortie-juste", "Sortie juste",
                 "consigne non respectée", "consigne pas respectée", "consigne-incomplète", "incomplet", "peut-être", "", " ",
                 "justement", "okay", "okok", "pas", "sortie", "bof"]
        fields = [{"resultat": word} for word in words] + [{}, {"autre": "reussi"}]
        labels = [f"verdict {item!r}" for item in fields]
        self.assertSame(labels, [tutor.verdict_of(item) for item in fields], [(CORE, "verdict", [item]) for item in fields])

    def test_the_blocks_of_a_reply_are_the_same(self):
        texts = [text for text in BLOCK_TEXTS if isinstance(text, str) and "__proto__" not in text
                 and not any(char in text for char in "\x1c\x85\u2028")]
        expected = [plain(tutor.read_blocks(text)) for text in texts]
        self.assertSame([f"blocks {text!r:.60}" for text in texts], expected, [(CORE, "blocks", [text]) for text in texts])
        self.assertGreater(len(texts), 30)

    def test_the_lines_of_a_block_are_the_same_in_any_order(self):
        self.assertSame([f"blocks {text!r}" for text in BODY_TEXTS], [plain(tutor.read_blocks(text)) for text in BODY_TEXTS],
                        [(CORE, "blocks", [text]) for text in BODY_TEXTS])

    def test_an_instruction_is_open_for_both_or_for_neither(self):
        labels, expected, calls = [], [], []
        for label, messages in task_sessions().items():
            value = {"contract": CONTRACT, "messages": messages}
            labels += [f"hasOpenTask {label}", f"openTask {label}"]
            task = tutor.open_task(value)
            expected += [task is not None, {"file": task["file"], "expected": task["expected"]} if task else None]
            calls += [(CORE, "hasOpenTask", [value]), (CORE, "openTask", [value])]
        self.assertSame(labels, expected, calls)

    def test_the_theory_is_the_same_for_the_page_and_for_the_call(self):
        labels, expected, calls = [], [], []
        for state_label, state, _document in call_states():
            for course in state.get("courses") or []:
                for lesson_id in [entry["id"] for module in course["modules"] for entry in module["lessons"]][:20] + ["absent"]:
                    for session_id in (None, "session-git-4", "session-git-1", "session-a", "absent"):
                        theory = tutor.lesson_theory(course, lesson_id, session_id)
                        if len(theory) > tutor.CALL_THEORY_LIMIT:
                            continue  # the page shows the whole course, the call a bounded part of it
                        labels.append(f"theory {state_label} {course['id']} {lesson_id} {session_id!r}")
                        expected.append(theory)
                        calls.append((CORE, "theory", [course, lesson_id, session_id]))
        self.assertGreater(self.assertSame(labels, expected, calls), 100)


def stream_cases():
    """(label, state, payload, options, script) for stream_reply and chat."""
    real = copy.deepcopy(DEFAULT)
    course = real["courses"][0]
    course["sessions"] = [session("session-a", course["modules"][0]["lessons"][0]["id"],
                                  [ask("On commence ?"), say("Oui.\n\n```kenobi-lecon\nobjectif: Lire\n```"),
                                   ask("Voici ma réponse")]),
                          session("session-b", course["modules"][0]["lessons"][1]["id"],
                                  [ask("Bonjour"), say(COURSE_REPLY)], contract=CONTRACT)]
    git = synthetic()
    git["courses"][0]["sessions"][0]["contract"] = CONTRACT
    revised = copy.deepcopy(real)
    revised["courses"][0]["modules"][0]["lessons"][0]["status"] = "done"
    base = {"ai": AI, "learner": CAMILLE, "today": TODAY.isoformat()}
    reply = {"deltas": ["Bien", " vu."]}
    cases = [
        ("normal turn", real, {"sessionId": "session-a", "message": "Voici ma réponse", "terminal": "coach"}, {}, reply),
        ("normal turn with the plan", real, {"sessionId": "session-a", "message": "Et ensuite ?", "terminal": "silent"},
         {"documentText": PLAN}, reply),
        ("phone turn", real, {"sessionId": "session-a", "message": "[Appel vocal] c'est quoi une variable"},
         {"phone": True}, reply),
        ("phone turn without name", real, {"sessionId": "session-b", "message": "[Appel vocal] je suis prêt"},
         {"phone": True, "learner": {"name": "  ", "about": ""}}, reply),
        ("phone turn, lesson start", real, {"sessionId": "session-a", "message": "Salut Kenobi"}, {"phone": True}, reply),
        ("phone turn with contract", real, {"sessionId": "session-b", "message": "On continue ?"},
         {"phone": True, "learner": {"name": "$& Léa", "about": ""}}, reply),
        ("attempt in the git course", git, {"sessionId": "session-git-1",
                                            "message": "[Exécution — tentative n° 1 pour la consigne en cours.]\n$ git commit",
                                            "terminal": "coach"}, {"documentText": GIT_DOC}, reply),
        ("theory course", git, {"sessionId": "session-theorie", "message": "  Une question  ", "terminal": "closed"}, {}, reply),
        ("done payload merged", real, {"sessionId": "session-a", "message": "Merci"}, {},
         {"deltas": ["ok"], "done": {"elapsed": 1.25, "firstToken": 0.5, "truncated": True, "model": "m", "mode": "x"}}),
        ("emoji message under the limit", real, {"sessionId": "session-a", "message": "😀" * 64001}, {}, reply),
        ("message at the limit", real, {"sessionId": "session-a", "message": "a" * tutor.MAX_MESSAGE}, {}, reply),
        ("emoji reply under the limit", real, {"sessionId": "session-a", "message": "Vas-y"}, {}, {"deltas": ["😀" * 12001]}),
        ("reply too long", real, {"sessionId": "session-a", "message": "Vas-y"}, {}, {"deltas": ["a" * 20000, "b" * 4001, "c"]}),
        ("empty message", real, {"sessionId": "session-a", "message": "  \x1c "}, {}, reply),
        ("message None", real, {"sessionId": "session-a", "message": None}, {}, reply),
        ("message as a number", real, {"sessionId": "session-a", "message": 42}, {}, reply),
        ("message too long", real, {"sessionId": "session-a", "message": "a" * (tutor.MAX_MESSAGE + 1)}, {}, reply),
        ("bad session id", real, {"sessionId": "x", "message": "a"}, {}, reply),
        ("session id with a space", real, {"sessionId": "session a", "message": "a"}, {}, reply),
        ("session id too long", real, {"sessionId": "s" * 121, "message": "a"}, {}, reply),
        ("session id missing", real, {"message": "a"}, {}, reply),
        ("unknown session", real, {"sessionId": "inconnue", "message": "a"}, {}, reply),
        ("no course", {"version": 1, "activeCourseId": "", "courses": []}, {"sessionId": "session-a", "message": "a"}, {}, reply),
        ("unconfigured model", real, {"sessionId": "inconnue", "message": "a"}, {"ai": UNCONFIGURED}, reply),
        ("key refused", real, {"sessionId": "session-a", "message": "a"}, {},
         {"error": [502, "Clé refusée par Service de test : vérifie-la dans les réglages.", "auth"]}),
        ("rate limit after a delta", real, {"sessionId": "session-a", "message": "a"}, {},
         {"deltas": ["Je "], "error": [503, "Limite ou crédit atteint chez Service de test : réessaie dans un instant.", "rate"]}),
        ("cancelled", real, {"sessionId": "session-a", "message": "a"}, {},
         {"deltas": ["Je "], "error": [499, "Réponse interrompue.", "cancelled"]}),
        ("blank reply", real, {"sessionId": "session-a", "message": "a"}, {}, {"deltas": ["  ", "\n"]}),
        ("reply cut before its end", real, {"sessionId": "session-a", "message": "a"}, {},
         {"deltas": ["Début"], "done": {"elapsed": 1.0, "firstToken": 0.2, "truncated": True, "model": "m"}}),
        ("done without truncated", real, {"sessionId": "session-a", "message": "a"}, {},
         {"deltas": ["ok"], "done": {"model": "m"}}),
        ("done with a truthy truncated", real, {"sessionId": "session-a", "message": "a"}, {},
         {"deltas": ["ok"], "done": {"model": "m", "truncated": "oui"}}),
        ("validated lesson, course turn", revised, {"sessionId": "session-a", "message": "On commence"}, {}, reply),
        ("validated lesson, phone turn", revised, {"sessionId": "session-a", "message": "Salut"}, {"phone": True}, reply),
        ("attempt without contract", real, {"sessionId": "session-a",
                                            "message": "[Exécution — tentative n° 1 pour la consigne en cours.]"}, {}, reply),
        ("date from the page", real, {"sessionId": "session-a", "message": "Salut", "today": "2026-11-30"}, {"today": None}, reply),
        ("date from the page, leap day", real, {"sessionId": "session-a", "message": "Salut", "today": "2024-02-29"},
         {"today": None}, reply),
        ("memory update", real, {"sessionId": "session-b", "message": "[Interface — leçon validée.]\n- QCM : 2 réponses.",
                                 "purpose": "memory"}, {}, {"deltas": ["```kenobi-memoire\nprofil: x\n```"]}),
        ("memory update, phone turns have none", real, {"sessionId": "session-a", "message": "Salut", "purpose": "memory"},
         {"phone": True}, reply),
        ("memory update, long digest", real, {"sessionId": "session-b", "message": "d" * (tutor.MEMORY_DIGEST_LIMIT + 5),
                                              "purpose": "memory"}, {}, reply),
        ("memory update, emoji digest", real, {"sessionId": "session-b", "message": "😀" * (tutor.MEMORY_DIGEST_LIMIT + 5),
                                               "purpose": "memory"}, {}, reply),
        ("memory update, date from the page", real, {"sessionId": "session-b", "message": "Fait.", "purpose": "memory",
                                                     "today": "2026-12-19"}, {"today": None}, reply),
        ("memory update, git course", git, {"sessionId": "session-git-1", "message": "Fait.", "purpose": "memory"},
         {"documentText": GIT_DOC}, reply),
        ("memory update, validated lesson", revised, {"sessionId": "session-a", "message": "Fait.", "purpose": "memory"}, {}, reply),
        ("memory update, other purpose", real, {"sessionId": "session-a", "message": "Salut", "purpose": "autre"}, {}, reply),
        ("memory update, purpose as a list", real, {"sessionId": "session-a", "message": "Salut", "purpose": ["memory"]}, {}, reply),
        ("memory update, unknown session", real, {"sessionId": "inconnue", "message": "Fait.", "purpose": "memory"}, {}, reply),
        ("memory update, no model", real, {"sessionId": "session-a", "message": "Fait.", "purpose": "memory"},
         {"ai": UNCONFIGURED}, reply),
        ("memory update, model error", real, {"sessionId": "session-a", "message": "Fait.", "purpose": "memory"}, {},
         {"error": [502, "Clé refusée par Service de test : vérifie-la dans les réglages.", "auth"]}),
        ("memory update, empty message", real, {"sessionId": "session-a", "message": " ", "purpose": "memory"}, {}, reply),
    ]
    return [(label, state, payload, {**base, **options}, script) for label, state, payload, options, script in cases]


class ReplyParityTests(ParityTest):
    def test_stream_reply_sends_the_same_call_and_emits_the_same_events(self):
        labels, expected, calls = [], [], []
        for label, state, payload, options, script in stream_cases():
            labels.append(label)
            expected.append(py_run("stream", state, payload, options, script))
            calls.append((HARNESS, "streamReply", [state, payload, options, script]))
        self.assertSame(labels, expected, calls)
        sent = [item for item in expected if item["calls"]]
        self.assertGreater(len(sent), 10)
        self.assertEqual({item["calls"][0]["options"]["maxTokens"] for item in sent}, {1200, tutor.MEMORY_OUTPUT_TOKENS, 4000})

    def test_chat_returns_the_whole_reply(self):
        labels, expected, calls = [], [], []
        for label, state, payload, options, script in stream_cases():
            labels.append(label)
            expected.append(py_run("chat", state, payload, options, script))
            calls.append((HARNESS, "chat", [state, payload, options, script]))
        self.assertSame(labels, expected, calls)

    def test_connection_test(self):
        cases = [("ok", AI, {"deltas": ["  ok  "]}), ("long sample", AI, {"deltas": ["😀" * 30 + "x" * 30]}),
                 ("refused", AI, {"error": [502, "Clé refusée par Service de test : vérifie-la dans les réglages.", "auth"]}),
                 ("timing missing", AI, {"deltas": ["ok"], "done": {"model": "m"}}), ("unconfigured", UNCONFIGURED, {})]
        self.assertSame([label for label, _ai, _script in cases],
                        [py_test_connection(ai, script) for _label, ai, script in cases],
                        [(HARNESS, "testConnection", [ai, script]) for _label, ai, script in cases])

    def test_status_keeps_the_last_error_like_python(self):
        real = copy.deepcopy(DEFAULT)
        real["courses"][0]["sessions"] = [session("session-a", real["courses"][0]["modules"][0]["lessons"][0]["id"])]
        options = {"ai": AI, "learner": CAMILLE, "today": TODAY.isoformat()}
        payload = {"sessionId": "session-a", "message": "Salut"}
        refused = {"error": [502, "Clé refusée par Service de test : vérifie-la dans les réglages.", "auth"]}
        other = {**AI, "model": "autre-modele"}
        steps = [
            {"status": UNCONFIGURED}, {"status": AI},
            {"stream": [real, payload, options, refused]}, {"status": AI}, {"status": UNCONFIGURED},
            {"status": other}, {"test": [other, {"deltas": ["ok"]}]}, {"status": AI}, {"status": {**AI, "apiKey": "autre"}},
            {"stream": [real, payload, options, {"error": [499, "Réponse interrompue.", "cancelled"]}]}, {"status": AI},
            {"stream": [real, payload, options, {"deltas": ["ok"]}]}, {"status": AI},
            {"test": [AI, {"error": [503, "Service de test est injoignable (refus).", "unreachable"]}]}, {"status": AI},
            {"test": [AI, {"deltas": ["ok"]}]}, {"status": AI},
            {"stream": [real, payload, options, {"deltas": ["a" * 24001]}]}, {"status": AI},
        ]
        expected = []
        tutor._problems.clear()
        for step in steps:
            if "status" in step:
                expected.append(plain(tutor.status(FakeSettings(step["status"]))))
            elif "stream" in step:
                expected.append(py_run("stream", *step["stream"])["error"])
            else:
                expected.append(py_test_connection(*step["test"])["error"])
        tutor._problems.clear()
        self.assertEqual(js(HARNESS, "statusScenario", steps), expected)


def call_parity_state():
    """synthetic(), with what the call reads: an announced contract, opening courses (an older one, one in error,
    one written in capitals and too long, one still pending)."""
    state = synthetic()
    git = state["courses"][0]
    git["memory"]["skills"] += [{"name": f"notion {n}", "level": "fragile", "lessonId": lesson_id}
                                for n, lesson_id in enumerate(["git-0301"] * 8 + ["git-0101", "git-0102", None])]
    git["sessions"][0]["contract"] = CONTRACT
    git["sessions"][0]["messages"].append(say("Encore.\n\n```kenobi-lecon\nobjectif: Refaire\n```", error=True))
    git["modules"][2].update(title="Fusionner\nligne")
    git["modules"][2]["lessons"][0].update(title="Résoudre\n un conflit", objectives=["un\nobjectif"])
    git["sessions"].append(session("session-git-4", "git-0102", [say("**Ce qu'on va faire** : vieux.\n\n```kenobi-lecon\nobjectif: a\n```")],
                                   status="completed", updated="2026-11-10T10:00:00Z", summary="Vieux.", title="Vieux"))
    git["sessions"].append(session("session-git-5", "git-0201", [say("x" * 2600 + "\n\n```kenobi-lecon\nobjectif: b\n```"),
                                                                   say("Majuscules.\n\n```KENOBI-LECON\nobjectif: d\n```"),
                                                                   say("```kenobi-lecon\nobjectif: c\n```", pending=True)],
                                   updated="2026-11-22T10:00:00Z"))
    # A course cut before the end of its block is not a course for the interface, nor for Kenobi.
    git["sessions"].append(session("session-git-6", "git-0301", [say("Coupé.\n\n```kenobi-lecon\nobjectif: e")],
                                   updated="2026-11-23T10:00:00Z"))
    return state


def call_default_state():
    state = copy.deepcopy(DEFAULT)
    course = state["courses"][0]
    course["modules"][0]["lessons"][0]["status"] = "done"
    course["modules"][0]["lessons"][1]["status"] = "current"
    course["sessions"] = [session("session-a", "m0-types", [ask("Bonjour"), say("Cours 😀 `==`.\n\n```kenobi-lecon\nobjectif: Comparer\n```")],
                                  contract={"objective": "Comparer", "criteria": []})]
    course["memory"].update(profile=["Se décourage vite."], skills=[
        {"name": "print", "level": "fragile", "note": "oublie les parenthèses", "updatedAt": "2026-11-24"},
        {"name": "if", "level": "acquis"}], journal=[{"id": "m0-premiers-pas", "title": "Premiers pas", "date": "2026-11-20"}])
    return state


CALL_PLACES_TRIED = [
    None, "nope", {}, {"view": "home"}, {"view": "course", "courseId": "git"}, {"view": "sessions", "courseId": "git"},
    {"view": "memory", "courseId": "theorie"}, {"view": "lesson", "courseId": "git", "lessonId": "git-0102"},
    {"view": "lesson", "courseId": "git", "lessonId": "git-0101"}, {"view": "lesson", "courseId": "git", "lessonId": "git-0301"},
    {"view": "lesson", "courseId": "git", "lessonId": "git-0201"}, {"view": "lesson", "courseId": "git", "lessonId": "absent"},
    {"view": "lesson", "courseId": "theorie", "lessonId": "g-01"}, {"view": "constructor", "courseId": "git"},
    {"view": "lesson", "courseId": 3}, {"view": ["lesson"]}, {"view": "lesson", "courseId": "git", "lessonId": 7},
    {"view": "lesson", "courseId": "python", "lessonId": "m0-types"}, {"view": "course", "courseId": "python"},
    {"view": "lesson", "courseId": "python", "lessonId": "variables-types"},
    {"view": "lesson", "courseId": "git", "lessonId": "git-0102", "sessionId": "session-git-1"},
    {"view": "lesson", "courseId": "git", "lessonId": "git-0102", "sessionId": "session-git-4"},
    {"view": "lesson", "courseId": "git", "lessonId": "git-0102", "sessionId": "session-git-0"},
    {"view": "lesson", "courseId": "git", "lessonId": "git-0102", "sessionId": 5},
    {"view": "lesson", "courseId": "git", "lessonId": "absent", "sessionId": "session-git-1"},
    {"view": "course", "courseId": "git", "sessionId": "session-git-1"},
    {"view": "lesson", "courseId": "python", "lessonId": "m0-types", "sessionId": "session-a"},
]


def call_states():
    return [("call", call_parity_state(), GIT_DOC), ("default", call_default_state(), PLAN), ("demo", DEMO, None),
            ("empty", {}, None), ("no courses", {"courses": []}, None)]


def py_call(function, state, place, learner, document, today=TODAY):
    with tempfile.TemporaryDirectory() as folder:
        tutor._read_document.cache_clear()
        where = tutor.call_place(state, place)
        if document is not None and where["courseId"]:
            path = Path(folder) / where["courseId"] / "COURSE.md"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(document.encode("utf-8"))
        return outcome(function, state, place, learner=learner, runtime_dir=folder, today=today)


def py_call_run(state, payload, options, script):
    """tutor.stream_call_reply with the JS-style options of tutor_harness.js."""
    calls = []
    stream_chat, _complete = fake_providers(script, calls)
    settings = FakeSettings(options.get("ai"), options.get("learner"))
    with tempfile.TemporaryDirectory() as folder, \
            mock.patch.object(tutor.providers, "stream_chat", stream_chat), \
            mock.patch.object(tutor, "date", fixed_date(options.get("today") or TODAY.isoformat())):
        tutor._read_document.cache_clear()
        where = tutor.call_place(state, payload.get("place"))
        if options.get("documentText") is not None and where["courseId"]:
            path = Path(folder) / where["courseId"] / "COURSE.md"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(options["documentText"].encode("utf-8"))
        events, error = [], None
        try:
            for event in tutor.stream_call_reply(state, payload, settings=settings, runtime_dir=folder):
                events.append(list(event))
        except Exception as caught:
            error = failure(caught)
        return plain({"events": events, "error": error, "calls": calls})


class CallParityTests(ParityTest):
    def test_place_and_greeting(self):
        labels, expected, calls = [], [], []
        for state_label, state, _document in call_states():
            for place in CALL_PLACES_TRIED:
                labels.append(f"callPlace {state_label} {place}")
                expected.append(outcome(tutor.call_place, state, place))
                calls.append(call("callPlace", state, place))
                for learner in (None, CAMILLE, {"name": " Léa Marie ", "about": ""}, {"name": "A$&B {course} $1"}):
                    labels.append(f"callGreeting {state_label} {place} {learner}")
                    expected.append(outcome(tutor.call_greeting, state, place, learner))
                    calls.append(call("callGreeting", state, place, learner))
        self.assertGreater(self.assertSame(labels, expected, calls), 400)

    def test_call_context_and_system_prompt(self):
        labels, expected, calls = [], [], []
        for state_label, state, document in call_states():
            for place in CALL_PLACES_TRIED:
                for learner in (None, CAMILLE, {"name": "  ", "about": "  "}, {"name": "A$&B {course} $1", "about": "x"}):
                    for name, function in (("buildCallContext", tutor.build_call_context),
                                           ("buildCallSystem", tutor.build_call_system)):
                        labels.append(f"{name} {state_label} {place} {learner}")
                        expected.append(py_call(function, state, place, learner, document))
                        calls.append(call(name, state, place, {"learner": learner, "today": TODAY.isoformat(),
                                                               "documentText": document}))
        self.assertGreater(self.assertSame(labels, expected, calls), 600)

    def test_lesson_theory(self):
        labels, expected, calls = [], [], []
        for state_label, state, _document in call_states():
            for course in state.get("courses") or []:
                for lesson_id in [entry["id"] for module in course["modules"] for entry in module["lessons"]][:20] + ["absent", None]:
                    for session_id in (None, "", "session-git-4", "session-git-1", "session-a", "absent"):
                        labels.append(f"lessonTheory {state_label} {course['id']} {lesson_id} {session_id!r}")
                        expected.append(outcome(tutor.lesson_theory, course, lesson_id, session_id))
                        calls.append(call("lessonTheory", course, lesson_id, session_id))
        self.assertGreater(self.assertSame(labels, expected, calls), 180)

    def test_call_history(self):
        alternating = [{"role": "user" if index % 2 else "assistant", "content": f"phrase {index} " + "y" * 1400}
                       for index in range(30)]
        cases = [
            (None, "Salut"), ([], "Salut"), ("texte", "Salut"), ({"role": "user"}, "Salut"),
            ([{"role": "assistant", "content": "Salut Camille !"}], "Une question"),
            ([{"role": "assistant", "content": "a"}, {"role": "user", "content": "  b  "}, {"role": "assistant", "content": "c"}], "d"),
            ([{"role": "user", "content": "x"}, {"role": "user", "content": "y"}], "z"),
            ([{"role": "system", "content": "s"}, {"role": "user", "content": 3}, {"role": "assistant", "content": None},
              "str", ["list"], {"role": "user"}, {"role": "assistant", "content": "\u2003\n"}], "m"),
            ([{"role": "assistant", "content": "😀" * 2000}], "long emoji"),
            (alternating, "fin"), (alternating[:7], "😀" * 11000), ([{"role": "assistant", "content": "a"}], " "),
        ]
        labels = [f"buildCallHistory {index}" for index in range(len(cases))]
        expected = [outcome(tutor.build_call_history, history, message) for history, message in cases]
        self.assertSame(labels, expected, [call("buildCallHistory", history, message) for history, message in cases])

    def test_call_reply(self):
        state = call_parity_state()
        default = call_default_state()
        base = {"ai": AI, "learner": CAMILLE, "today": TODAY.isoformat()}
        history = [{"role": "assistant", "content": "Salut Camille !"}, {"role": "user", "content": "Une liste ?"},
                   {"role": "assistant", "content": "Des valeurs dans l'ordre."}]
        reply = {"deltas": ["Le ", "if ", "filtre."]}
        cases = [
            ("lesson turn", state, {"message": "Et le if ?", "history": history,
                                    "place": {"view": "lesson", "courseId": "git", "lessonId": "git-0102"}}, {"documentText": GIT_DOC}, reply),
            ("plan turn", default, {"message": "  Où j'en suis ?  ", "place": {"view": "course", "courseId": "python"}},
             {"documentText": PLAN}, reply),
            ("home turn", {"courses": []}, {"message": "Salut", "place": {"view": "home"}}, {}, reply),
            ("no place, no learner", state, {"message": "Salut"}, {"learner": None}, reply),
            ("done payload merged", state, {"message": "Merci"}, {},
             {"deltas": ["ok"], "done": {"elapsed": 1.25, "firstToken": 0.5, "truncated": True, "model": "m", "mode": "x"}}),
            ("message at the limit", state, {"message": "a" * tutor.CALL_MESSAGE_LIMIT}, {}, reply),
            ("message too long", state, {"message": "😀" * (tutor.CALL_MESSAGE_LIMIT + 1)}, {}, reply),
            ("empty message", state, {"message": "  "}, {}, reply),
            ("message as a number", state, {"message": 42}, {}, reply),
            ("unconfigured model", state, {"message": "a"}, {"ai": UNCONFIGURED}, reply),
            ("reply too long", state, {"message": "Vas-y"}, {}, {"deltas": ["a" * 20000, "b" * 4001]}),
            ("key refused", state, {"message": "a"}, {}, {"error": [502, "Clé refusée par Service de test : vérifie-la dans les réglages.", "auth"]}),
            ("cancelled", state, {"message": "a"}, {}, {"deltas": ["Je "], "error": [499, "Réponse interrompue.", "cancelled"]}),
        ]
        labels, expected, calls = [], [], []
        for label, case_state, payload, options, script in cases:
            merged = {**base, **options}
            labels.append(label)
            expected.append(py_call_run(case_state, payload, merged, script))
            calls.append((HARNESS, "streamCallReply", [case_state, payload, merged, script]))
        self.assertSame(labels, expected, calls)
        sent = [item for item in expected if item["calls"]]
        self.assertGreater(len(sent), 5)
        self.assertEqual({item["calls"][0]["options"]["maxTokens"] for item in sent}, {tutor.VOICE_OUTPUT_TOKENS})


if __name__ == "__main__":
    unittest.main()
