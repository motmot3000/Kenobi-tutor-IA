import copy
import json
import unittest
from pathlib import Path

from memory import (FORMER_LESSON_IDS, StateValidationError, offer_builtin_courses, render_course_memory, sync_builtin_plan,
                    validate_state)

DATA = Path(__file__).resolve().parent.parent / "data"


def sample_state():
    return {
        "version": 1,
        "activeCourseId": "python",
        "updatedAt": "2026-11-03T10:00:00Z",
        "courses": [
            {
                "id": "python",
                "title": "Python",
                "description": "Premier parcours",
                "updatedAt": "2026-11-03T09:30:00Z",
                "modules": [
                    {
                        "id": "bases",
                        "title": "Les bases",
                        "description": "Fondamentaux",
                        "lessons": [
                            {
                                "id": "variables",
                                "title": "Variables",
                                "status": "done",
                                "duration": "20 min",
                            },
                            {
                                "id": "conditions",
                                "title": "Conditions",
                                "status": "current",
                                "duration": "25 min",
                            },
                        ],
                    },
                    {
                        "id": "structures",
                        "title": "Structures",
                        "description": "Aller plus loin",
                        "lessons": [
                            {
                                "id": "boucles",
                                "title": "Boucles",
                                "status": "todo",
                                "duration": "30 min",
                            },
                            {
                                "id": "fonctions",
                                "title": "Fonctions",
                                "status": "review",
                                "duration": "35 min",
                            },
                        ],
                    },
                ],
                "sessions": [
                    {
                        "id": "session-old",
                        "title": "Session précédente",
                        "startedAt": "2026-11-01T09:00:00Z",
                        "updatedAt": "2026-11-01T09:30:00Z",
                        "duration": "30 min",
                        "status": "done",
                        "lessonId": "variables",
                        "summary": "Résumé ancien.",
                        "messages": [],
                    },
                    {
                        "id": "session-new",
                        "title": "Session récente",
                        "startedAt": "2026-11-02T09:00:00Z",
                        "updatedAt": "2026-11-02T09:45:00Z",
                        "duration": "45 min",
                        "status": "done",
                        "lessonId": "conditions",
                        "summary": "Résumé récent.",
                        "messages": [
                            {
                                "id": "message-1",
                                "role": "user",
                                "createdAt": "2026-11-02T09:01:00Z",
                                "content": "MESSAGE_COMPLET_A_NE_PAS_EXPORTER",
                            }
                        ],
                    },
                ],
                "memory": {
                    "lastSessionId": "session-new",
                    "acquired": ["Affecter une variable", "Lire une condition"],
                    "toReview": ["Indentation"],
                    "nextFocus": "Écrire trois conditions.",
                    "notes": "Reprendre avec un exemple court.",
                },
            }
        ],
    }


class MemoryTests(unittest.TestCase):
    def test_markdown_progress_sections_and_session_order(self):
        state = sample_state()
        markdown = render_course_memory(state, state["courses"][0])

        self.assertIn("type: apprentissage", markdown)
        self.assertIn('cours: "Python"', markdown)
        self.assertIn('mis_a_jour: "2026-11-03T09:30:00Z"', markdown)
        self.assertIn("1 / 4 leçons terminées (25 %).", markdown)
        self.assertIn("## Prochaine leçon\n\nConditions", markdown)
        self.assertIn("- Affecter une variable", markdown)
        self.assertIn("- Indentation", markdown)
        self.assertIn("Écrire trois conditions.", markdown)
        self.assertIn("Reprendre avec un exemple court.", markdown)
        self.assertLess(markdown.index("Résumé récent."), markdown.index("Résumé ancien."))
        self.assertNotIn("MESSAGE_COMPLET_A_NE_PAS_EXPORTER", markdown)

    def test_the_memory_calls_a_session_a_seance(self):
        state = sample_state()
        course = state["courses"][0]
        markdown = render_course_memory(state, course)
        self.assertIn("## Séances récentes\n", markdown)
        self.assertNotIn("## Sessions récentes", markdown)
        course["sessions"] = []
        self.assertIn("Aucune séance enregistrée.", render_course_memory(state, course))

    def test_the_session_time_is_said_in_utc(self):
        state = sample_state()
        course = state["courses"][0]
        course["sessions"][0]["updatedAt"] = "2026-12-04T23:30:13.123Z"
        course["sessions"][1]["updatedAt"] = "hier"
        markdown = render_course_memory(state, course)
        self.assertIn("Mis à jour : 2026-12-04 23:30 UTC", markdown)  # 00 h 30 le 5 décembre à Genève
        self.assertIn("Mis à jour : hier", markdown)
        self.assertNotIn("23:30:13", markdown)
        self.assertIn('mis_a_jour: "2026-11-03T09:30:00Z"', markdown, "l'en-tête garde l'horodatage tel quel")

    def test_the_percentage_rounds_halves_up_like_the_interface(self):
        for done, total, expected in ((1, 8, 13), (5, 8, 63), (23, 40, 58), (0, 8, 0), (8, 8, 100), (1, 3, 33), (2, 3, 67)):
            with self.subTest(done=done, total=total):
                state = sample_state()
                course = state["courses"][0]
                course["modules"] = [{"id": "m", "title": "M", "description": "", "lessons": [
                    {"id": f"l{index}", "title": f"L{index}", "duration": "5 min", "status": "done" if index < done else "todo"}
                    for index in range(total)]}]
                self.assertIn(f"{done} / {total} leçons terminées ({expected} %).", render_course_memory(state, course))

    def test_a_course_of_one_lesson_says_it_in_the_singular(self):
        for done, expected in ((0, 0), (1, 100)):
            with self.subTest(done=done):
                state = sample_state()
                course = state["courses"][0]
                course["modules"] = [{"id": "m", "title": "M", "description": "", "lessons": [
                    {"id": "l0", "title": "L0", "duration": "5 min", "status": "done" if done else "todo"}]}]
                markdown = render_course_memory(state, course)
                self.assertIn(f"{done} / 1 leçon terminée ({expected} %).", markdown)
                self.assertNotIn("leçons terminées", markdown)

    def test_first_todo_is_used_without_current_lesson(self):
        state = sample_state()
        course = state["courses"][0]
        course["modules"][0]["lessons"][1]["status"] = "review"
        del course["updatedAt"]

        markdown = render_course_memory(state, course)

        self.assertIn("## Prochaine leçon\n\nBoucles", markdown)
        self.assertIn('mis_a_jour: "2026-11-03T10:00:00Z"', markdown)

    def test_course_id_validation(self):
        for invalid_id in ("", "../python", "Python", "python_1", "python 1"):
            with self.subTest(invalid_id=invalid_id):
                state = sample_state()
                state["activeCourseId"] = invalid_id
                state["courses"][0]["id"] = invalid_id
                with self.assertRaises(StateValidationError):
                    validate_state(state)

        state = sample_state()
        state["activeCourseId"] = "python-3"
        state["courses"][0]["id"] = "python-3"
        self.assertIs(validate_state(state), state)

    def test_the_version_one_written_as_a_float_is_accepted_like_in_the_browser(self):
        for version in (1, 1.0):
            with self.subTest(version=version):
                state = sample_state()
                state["version"] = version
                self.assertIs(validate_state(state), state)
        for version in (True, 0, 2, 1.5, "1", None):
            with self.subTest(version=version):
                state = sample_state()
                state["version"] = version
                with self.assertRaisesRegex(StateValidationError, "autre version de Kenobi"):
                    validate_state(state)

    def test_numeric_durations_are_accepted(self):
        state = sample_state()
        state["courses"][0]["modules"][0]["lessons"][0]["duration"] = 20
        state["courses"][0]["sessions"][0]["duration"] = 30
        self.assertIs(validate_state(state), state)

    def test_invalid_lesson_status_is_rejected(self):
        state = sample_state()
        state["courses"][0]["modules"][0]["lessons"][0]["status"] = "finished"
        self.assertInvalid(state, "status")

    def test_memory_arrays_must_contain_strings(self):
        state = sample_state()
        state["courses"][0]["memory"]["acquired"] = ["Variables", 3]
        self.assertInvalid(state, "acquired")

    def test_reviews_are_validated_and_capped_for_the_next_lesson(self):
        state = sample_state()
        memory = state["courses"][0]["memory"]
        memory["reviews"] = [
            {"item": "Boucle while", "step": 1, "due": "2026-11-15"},
            {"item": "Indentation", "step": 1, "due": "2026-11-09"},
            {"item": "Troisième en trop", "step": 7, "due": "2026-11-20"},
        ]
        self.assertIs(validate_state(state), state)
        markdown = render_course_memory(state, state["courses"][0])
        self.assertIn("## Révisions pour la prochaine leçon", markdown)
        self.assertIn("- Boucle while\n- Indentation\n", markdown)
        self.assertNotIn("Troisième en trop", markdown)
        self.assertNotIn("(J+", markdown)

        memory["reviews"] = [{"item": "", "due": "2026-11-09"}]
        self.assertInvalid(state, "reviews")
        memory["reviews"] = "pas une liste"
        self.assertInvalid(state, "reviews")

    def test_imported_course_fields_are_checked_and_written_to_the_memory(self):
        state = sample_state()
        course = state["courses"][0]
        course["goals"] = ["créer un dépôt"]
        course["tools"] = {"terminal": True, "language": "shell", "file": "exercice.sh"}
        course["modules"][0]["brief"] = "Dépôt, index, commit."
        course["modules"][0]["lessons"][0]["objectives"] = ["initialiser un dépôt"]
        course["memory"]["facts"] = ["veut versionner ses cours"]
        self.assertIs(validate_state(state), state)
        markdown = render_course_memory(state, course)
        self.assertIn("## Objectifs du cours\n\n- créer un dépôt", markdown)
        self.assertIn("## Ce que Kenobi a retenu\n\n- veut versionner ses cours", markdown)
        for path, value, word in ((("goals",), "un texte", "goals"), (("memory", "facts"), [1], "facts"),
                                  (("tools",), "python", "tools"), (("modules", 0, "lessons", 0, "objectives"), [None], "objectives")):
            with self.subTest(word=word):
                broken = copy.deepcopy(state)
                target = broken["courses"][0]
                for key in path[:-1]:
                    target = target[key]
                target[path[-1]] = value
                self.assertInvalid(broken, word)

    def assertInvalid(self, state, word):
        """L'état est refusé par une phrase sans nom de champ ; le chemin technique reste dans `detail`."""
        with self.assertRaises(StateValidationError) as caught:
            validate_state(state)
        self.assertRegex(caught.exception.detail, word)
        self.assertNotRegex(str(caught.exception), r"state\.|\.[a-z]|[a-z][A-Z]|doit être|est requis")
        self.assertRegex(str(caught.exception), r"^(Cette sauvegarde|Ce fichier)")

    def test_a_refused_backup_is_told_in_plain_words(self):
        cases = []
        for label, change, sentence in (
            ("version", lambda s: s.update(version=2),
             "Cette sauvegarde vient d’une autre version de Kenobi : elle ne peut pas être lue ici."),
            ("courses", lambda s: s.update(courses={}), "Cette sauvegarde est incomplète : la liste des cours est illisible."),
            ("active course", lambda s: s.update(activeCourseId="autre"),
             "Cette sauvegarde est incohérente : le cours ouvert n’existe pas dans la liste des cours."),
            ("course id", lambda s: s["courses"][0].update(id="Python 3"),
             "Cette sauvegarde est abîmée : l’identifiant d’un cours contient des caractères interdits."),
            ("lesson title", lambda s: s["courses"][0]["modules"][0]["lessons"][0].update(title=3),
             "Cette sauvegarde est incomplète : le titre d’une leçon est illisible."),
            ("lesson status", lambda s: s["courses"][0]["modules"][0]["lessons"][0].update(status="fini"),
             "Cette sauvegarde est abîmée : l’état d’une leçon a une valeur inconnue."),
            ("session duration", lambda s: s["courses"][0]["sessions"][0].pop("duration"),
             "Cette sauvegarde est incomplète : la durée d’une séance manque."),
            ("memory", lambda s: s["courses"][0].update(memory=[]), "Cette sauvegarde est incomplète : la mémoire du cours est illisible."),
            ("acquired", lambda s: s["courses"][0]["memory"].update(acquired=["a", 3]),
             "Cette sauvegarde est incomplète : les points acquis contiennent une valeur illisible."),
            ("review", lambda s: s["courses"][0]["memory"].update(reviews=[{"item": "", "due": "x"}]),
             "Cette sauvegarde est incomplète : la notion d’une révision est illisible."),
            ("state", lambda s: None, "Ce fichier n’est pas une sauvegarde de Kenobi."),
        ):
            state = sample_state()
            change(state)
            with self.subTest(label):
                with self.assertRaises(StateValidationError) as caught:
                    validate_state([] if label == "state" else state)
                self.assertEqual(str(caught.exception), sentence)
                self.assertNotEqual(caught.exception.detail, sentence)
        duplicate = sample_state()
        duplicate["courses"].append(copy.deepcopy(duplicate["courses"][0]))
        with self.assertRaisesRegex(StateValidationError, "deux cours ont le même identifiant"):
            validate_state(duplicate)

    def test_validation_does_not_mutate_state(self):
        state = sample_state()
        original = copy.deepcopy(state)
        validate_state(state)
        self.assertEqual(state, original)


def former_python_state():
    """L'état d'un apprenant d'avant le 2026-11-14 : le bloc calqué sur Mimo, cinq leçons validées."""
    lesson = lambda id, title, status, duration=40: {"id": id, "title": title, "duration": duration, "status": status}
    session = lambda id, lesson_id, title: {"id": id, "title": title, "startedAt": "2026-11-12T10:00:00Z",
                                            "updatedAt": "2026-11-12T10:20:00Z", "duration": 0, "status": "completed",
                                            "lessonId": lesson_id, "summary": "Bilan.",
                                            "messages": [{"id": f"{id}-m", "role": "tutor", "createdAt": "", "content": "Cours."}]}
    return {
        "version": 1, "activeCourseId": "python",
        "courses": [{
            "id": "python", "title": "Parcours Python", "description": "Ancien plan.",
            "modules": [
                {"id": "bloc-0-mimo", "title": "Bloc 0 — Mimo : immersion dans la syntaxe", "description": "Mimo.",
                 "lessons": [lesson("mimo-basics", "Python Basics", "done", 45), lesson("mimo-types", "Types et comparaisons", "done"),
                             lesson("mimo-conditions", "Instructions conditionnelles", "done"), lesson("mimo-loops", "Boucles", "done", 45),
                             lesson("mimo-lists", "Listes", "done"), lesson("mimo-list-ops", "Opérations sur les listes", "current"),
                             lesson("mimo-strings", "Opérations sur les chaînes", "todo")]},
                {"id": "module-8-api-bdd", "title": "Module 8", "description": "",
                 "lessons": [lesson("m8-api-rest", "Construire une petite API", "todo", 55)]},
            ],
            "sessions": [session("s1", "mimo-basics", "Python Basics"), session("s2", "mimo-loops", "Boucles"),
                         {**session("s3", "mimo-list-ops", "Opérations sur les listes"), "status": "active"}],
            "memory": {"lastSessionId": "s3", "acquired": ["écrire une boucle for"], "toReview": [],
                       "nextFocus": "leçon « Opérations sur les listes »", "notes": "",
                       "reviews": [{"item": "range", "step": 1, "due": "2026-11-13"}]},
        }],
    }


class BuiltinPlanTests(unittest.TestCase):
    def setUp(self):
        self.default = json.loads((DATA / "default-state.json").read_text(encoding="utf-8"))

    def test_the_former_plan_takes_the_new_one_and_keeps_the_progress(self):
        state = former_python_state()
        before = copy.deepcopy(state["courses"][0])
        self.assertTrue(sync_builtin_plan(state, self.default))
        validate_state(state)
        course = state["courses"][0]
        reference = self.default["courses"][0]
        self.assertEqual([module["id"] for module in course["modules"]], [module["id"] for module in reference["modules"]])
        lessons = [lesson for module in course["modules"] for lesson in module["lessons"]]
        self.assertEqual([lesson["id"] for lesson in lessons][:7], ["m0-premiers-pas", "m0-types", "m0-conditions", "m0-boucles",
                                                                    "m0-listes", "m0-listes-operations", "m0-saisie"])
        self.assertEqual([lesson["status"] for lesson in lessons][:7], ["done"] * 5 + ["current", "todo"])
        self.assertEqual(sum(lesson["status"] == "current" for lesson in lessons), 1)
        self.assertEqual((lessons[0]["duration"], lessons[0]["objectives"][0]), (20, "afficher du texte et des valeurs avec print()"))
        self.assertEqual(course["title"], reference["title"])
        self.assertEqual(course["goals"], reference["goals"])
        self.assertEqual([(item["lessonId"], item["title"]) for item in course["sessions"]], [
            ("m0-premiers-pas", "Premiers pas : afficher, variables, lancer un script"),
            ("m0-boucles", "Boucles for et range"),
            ("m0-listes-operations", "Opérations sur les listes")])
        self.assertEqual([item["messages"] for item in course["sessions"]], [item["messages"] for item in before["sessions"]])
        self.assertEqual(course["memory"], before["memory"])
        self.assertNotIn("mimo", json.dumps(course["modules"]).lower())
        self.assertFalse(sync_builtin_plan(state, self.default))

    def test_an_imported_course_with_the_same_id_is_left_alone(self):
        state = sample_state()
        original = copy.deepcopy(state)
        self.assertFalse(sync_builtin_plan(state, self.default))
        self.assertEqual(state, original)
        removed = {"version": 1, "activeCourseId": "", "courses": []}
        self.assertFalse(sync_builtin_plan(removed, self.default))
        self.assertEqual(removed["courses"], [])

    def test_the_course_shipped_with_the_application_is_complete(self):
        validate_state(self.default)
        self.assertEqual([course["id"] for course in self.default["courses"]], ["python", "linux", "git"])
        self.assertEqual([course["shortTitle"] for course in self.default["courses"]], ["Python", "Linux", "Git"])
        # A new learner has received every shipped course: none is offered to them a second time.
        self.assertEqual(self.default["builtinCourses"], ["python", "linux", "git"])
        self.assertFalse(offer_builtin_courses(copy.deepcopy(self.default), self.default))
        text = (DATA / "default-state.json").read_text(encoding="utf-8") + (DATA / "plan-formation-python.md").read_text(encoding="utf-8")
        self.assertNotIn("mimo", text.lower())
        for course in self.default["courses"]:
            course_id = course["id"]
            self.assertTrue((DATA / f"plan-formation-{course_id}.md").is_file(), f"missing plan document for {course_id}")
            if course_id in ("linux", "git"):
                self.assertEqual(course.get("tools"), {"terminal": True, "language": "shell", "file": "exercice.sh"})
            lessons = [(module["id"], lesson) for module in course["modules"] for lesson in module["lessons"]]
            self.assertEqual(len({lesson["id"] for _, lesson in lessons}), len(lessons))
            self.assertEqual(sum(lesson["status"] == "current" for _, lesson in lessons), 1)
            self.assertEqual(lessons[0][1]["status"], "current")
            for module_id, lesson in lessons:
                with self.subTest(course=course_id, lesson=lesson["id"]):
                    self.assertTrue(2 <= len(lesson["objectives"]) <= 3)
                    project = "projet" in lesson["id"] or module_id == "module-13-portfolio"
                    self.assertTrue(15 <= lesson["duration"] <= (90 if project else 35))
                    if module_id == "module-0-bases" and not project:
                        self.assertLessEqual(lesson["duration"], 25)
        python_ids = {lesson["id"] for module in self.default["courses"][0]["modules"] for lesson in module["lessons"]}
        self.assertEqual(python_ids & set(FORMER_LESSON_IDS), set())
        self.assertLessEqual(set(FORMER_LESSON_IDS.values()), python_ids)

    def test_sync_builtin_plan_keeps_progress_on_linux_and_git(self):
        state = copy.deepcopy(self.default)
        for course_id, first_lesson_id in (("linux", "l0-reperer"), ("git", "g0-modele-mental")):
            course = next(item for item in state["courses"] if item["id"] == course_id)
            course["title"] = "Ancien titre"
            course["modules"][0]["lessons"][0]["status"] = "done"
            course["modules"][0]["lessons"][0]["duration"] = 99
        self.assertTrue(sync_builtin_plan(state, self.default))
        validate_state(state)
        for course_id, ref_title, second_lesson_id in (
            ("linux", self.default["courses"][1]["title"], "l0-deplacer"),
            ("git", self.default["courses"][2]["title"], "g0-premier-commit"),
        ):
            course = next(item for item in state["courses"] if item["id"] == course_id)
            lessons = [lesson for module in course["modules"] for lesson in module["lessons"]]
            self.assertEqual(course["title"], ref_title)
            self.assertEqual((lessons[0]["status"], lessons[0]["duration"]), ("done", 20))
            self.assertEqual(lessons[1]["status"], "current")
            self.assertEqual(lessons[1]["id"], second_lesson_id)
        self.assertFalse(sync_builtin_plan(state, self.default))

    def begun_with_python_only(self):
        """A state begun when Python was the only shipped course: some progress, no list of received courses."""
        state = copy.deepcopy(self.default)
        del state["builtinCourses"]
        state["courses"] = state["courses"][:1]
        state["courses"][0]["modules"][0]["lessons"][0]["status"] = "done"
        return state

    def test_a_state_begun_before_receives_linux_and_git_once(self):
        state = self.begun_with_python_only()
        python = copy.deepcopy(state["courses"][0])
        self.assertTrue(offer_builtin_courses(state, self.default))
        validate_state(state)
        self.assertEqual([course["id"] for course in state["courses"]], ["python", "linux", "git"])
        self.assertEqual(state["courses"][0], python)
        self.assertEqual(state["courses"][1:], self.default["courses"][1:])
        self.assertIsNot(state["courses"][1], self.default["courses"][1])
        self.assertEqual(state["builtinCourses"], ["python", "linux", "git"])
        self.assertEqual(state["activeCourseId"], "python")
        self.assertFalse(offer_builtin_courses(state, self.default))

    def test_a_course_the_learner_removed_does_not_come_back(self):
        state = self.begun_with_python_only()
        offer_builtin_courses(state, self.default)
        state["courses"] = [course for course in state["courses"] if course["id"] != "linux"]
        self.assertFalse(offer_builtin_courses(state, self.default))
        self.assertEqual([course["id"] for course in state["courses"]], ["python", "git"])
        # Python, removed before the list was kept, does not come back either; the new courses open the state.
        empty = {"version": 1, "activeCourseId": "", "courses": []}
        self.assertTrue(offer_builtin_courses(empty, self.default))
        validate_state(empty)
        self.assertEqual([course["id"] for course in empty["courses"]], ["linux", "git"])
        self.assertEqual(empty["activeCourseId"], "linux")

    def test_an_imported_course_with_the_same_id_stays_the_learners(self):
        state = self.begun_with_python_only()
        imported = copy.deepcopy(state["courses"][0])
        imported.update(id="linux", title="Mon Linux")
        state["courses"].append(imported)
        self.assertTrue(offer_builtin_courses(state, self.default))
        self.assertEqual([course["title"] for course in state["courses"]][1], "Mon Linux")
        self.assertEqual([course["id"] for course in state["courses"]], ["python", "linux", "git"])
        self.assertEqual(state["builtinCourses"], ["python", "linux", "git"])

    def test_hand_written_states_are_offered_safely(self):
        for value, default in (({"courses": "abc"}, self.default), ({}, self.default), (None, self.default),
                               (self.begun_with_python_only(), None), (self.begun_with_python_only(), {"courses": 3})):
            with self.subTest(value=str(value)[:40], default=str(default)[:40]):
                before = copy.deepcopy(value)
                self.assertFalse(offer_builtin_courses(value, default))
                self.assertEqual(value, before)
        state = self.begun_with_python_only()
        state["builtinCourses"] = ["python", 3, "linux"]  # a value that is not a course id is dropped
        self.assertTrue(offer_builtin_courses(state, self.default))
        self.assertEqual(state["builtinCourses"], ["python", "linux", "git"])
        self.assertEqual([course["id"] for course in state["courses"]], ["python", "git"])
        unread = self.begun_with_python_only()
        unread["builtinCourses"] = "python"  # unreadable: as if there were no list
        self.assertTrue(offer_builtin_courses(unread, self.default))
        self.assertEqual([course["id"] for course in unread["courses"]], ["python", "linux", "git"])


if __name__ == "__main__":
    unittest.main()
