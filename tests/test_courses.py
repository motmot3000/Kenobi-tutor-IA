import json
import unittest

import courses

try:
    from stub_llm import StubLLM
except ImportError:
    from tests.stub_llm import StubLLM

DOCUMENT = """# Git : les bases

Un cours court pour versionner son code.

## Objectifs du cours

- créer un dépôt et enregistrer des versions ;
- lire un historique.

## Module 1 — Premiers commits

Créer un dépôt et enregistrer.

### Leçon 1 — Créer un dépôt

- Objectif : initialiser avec `git init`.

### Leçon 2 — Lire l'état

## Module 2 — Les branches

- Créer une branche
- Fusionner une branche

## Évaluation

Un petit projet neuf.
"""

ANALYSIS = {
    "title": "Git : les bases", "shortTitle": "Git", "description": "Versionner son code.", "level": "débutant",
    "goals": ["créer un dépôt", "lire un historique"], "informatique": True,
    "tools": {"terminal": True, "language": "bash", "file": "../../etc/passwd"},
    "notes": "Évaluation sur un projet neuf.",
    "modules": [
        {"title": "Premiers commits", "description": "Créer et enregistrer.", "brief": "Dépôt, index, commit.",
         "source": "Module 1 — Premiers commits",
         "lessons": [{"title": "Créer un dépôt", "duration": 25, "objectives": ["initialiser un dépôt"]},
                     {"title": "Lire l'état", "duration": 900, "objectives": "interpréter git status"}]},
        {"title": "Les branches", "description": "", "source": "Un titre absent du document",
         "lessons": ["Créer une branche", {"title": ""}, {"title": "Fusionner une branche"}]},
        {"title": "Module vide", "lessons": []},
    ],
}


# Documents of the regressions below: tests/test_parity_courses.py replays them in the browser version.
REGRESSION_DOCUMENTS = {
    "goal-words-in-titles": (
        "# Cours\n\nUn cours.\n\n## Objectifs du cours\n\n- savoir a\n\n"
        "## Module 2 — Compétences numériques\n\nLe module.\n\n### Leçon 1 — Clavier\n\n- Objectif : taper\n\n"
        "### Leçon 2 — Objectifs de la boucle\n\n- Objectif : répéter\n\n"
        "## Module 3 — Compétence 2 : écrire des fonctions\n\n- def\n- return\n\n"
        "## Module 4 — Les objectifs de la boucle\n\n### Boucles\n\n"
        "## Références et copies\n\n### Copier\n\n## Évaluation\n\nUn projet.\n"),
    "closing-hash": (
        "# Découvrir C#\n\n## Module 1 — Premiers pas en C#\n\n### Leçon 1 — Écrire Hello World en C#\n\n"
        "## Partie 5 #\n\n### F# ##\n\n## Syntaxe de F#  #\n\n### Rien ###\n"),
}


class OutlineTests(unittest.TestCase):
    def test_modules_named_after_goals_or_references_stay_modules(self):
        raw = courses.outline(REGRESSION_DOCUMENTS["goal-words-in-titles"], "c.md")
        self.assertEqual([module["title"] for module in raw["modules"]], [
            "Module 2 — Compétences numériques", "Module 3 — Compétence 2 : écrire des fonctions",
            "Module 4 — Les objectifs de la boucle", "Références et copies"])
        self.assertEqual([lesson["title"] for lesson in raw["modules"][0]["lessons"]],
                         ["Leçon 1 — Clavier", "Leçon 2 — Objectifs de la boucle"])
        self.assertEqual(raw["goals"], ["savoir a"])  # only the section named like that feeds the goals

    def test_goal_and_non_module_sections_are_recognised_by_their_whole_title(self):
        for title in ("Objectifs", "Objectifs du cours", "À la fin du cours", "Compétences visées", "1. Objectifs"):
            self.assertTrue(courses._GOALS.fullmatch(courses._plain(title)), title)
        for title in ("Module 2 — Compétences avancées", "Compétences numériques", "Les objectifs de la boucle"):
            self.assertFalse(courses._GOALS.fullmatch(courses._plain(title)), title)
        for title in ("Évaluation", "Annexe A", "Introduction générale", "Sources et références", "Ressources utiles"):
            self.assertTrue(courses._NOT_MODULE.fullmatch(courses._plain(title)), title)
        for title in ("Introduction à Python", "Références et copies", "Évaluation continue des erreurs"):
            self.assertFalse(courses._NOT_MODULE.fullmatch(courses._plain(title)), title)

    def test_a_hash_stuck_to_a_word_belongs_to_the_title(self):
        raw = courses.outline(REGRESSION_DOCUMENTS["closing-hash"], "c.md")
        self.assertEqual(raw["title"], "Découvrir C#")
        self.assertEqual([module["title"] for module in raw["modules"]],
                         ["Module 1 — Premiers pas en C#", "Partie 5", "Syntaxe de F#"])
        self.assertEqual([lesson["title"] for lesson in raw["modules"][0]["lessons"]],
                         ["Leçon 1 — Écrire Hello World en C#"])
        self.assertEqual([lesson["title"] for lesson in raw["modules"][1]["lessons"]], ["F#"])
        self.assertEqual([lesson["title"] for lesson in raw["modules"][2]["lessons"]], ["Rien"])
        self.assertEqual(courses.document_headings("## Introduction à C#\n\n## Partie 5 #\n"),
                         ["Introduction à C#", "Partie 5"])

    def test_headings_become_modules_and_lessons(self):
        raw = courses.outline(DOCUMENT, "git.md")
        self.assertEqual(raw["title"], "Git : les bases")
        self.assertEqual(raw["goals"], ["créer un dépôt et enregistrer des versions ;", "lire un historique."])
        self.assertEqual([module["title"] for module in raw["modules"]], ["Module 1 — Premiers commits", "Module 2 — Les branches"])
        self.assertEqual([lesson["title"] for lesson in raw["modules"][0]["lessons"]], ["Leçon 1 — Créer un dépôt", "Leçon 2 — Lire l'état"])
        # Sans sous-titres, les éléments de liste deviennent les leçons.
        self.assertEqual([lesson["title"] for lesson in raw["modules"][1]["lessons"]], ["Créer une branche", "Fusionner une branche"])

    def test_a_real_first_chapter_called_introduction_is_kept(self):
        raw = courses.outline("# Cours\n\n## Introduction à Python\n\n### Installer\n\n## Introduction\n\nBla.\n", "c.md")
        self.assertEqual([module["title"] for module in raw["modules"]], ["Introduction à Python"])

    def test_documents_are_checked_before_anything(self):
        for bad in (None, "court", "a\x00b" * 30, "x" * (courses.MAX_DOCUMENT + 1)):
            with self.subTest(bad=str(bad)[:12]):
                with self.assertRaises(courses.CourseError):
                    courses.check_document(bad)


class TextTests(unittest.TestCase):
    def test_emphasis_goes_but_the_content_of_code_stays(self):
        for value, expected in (
                ("Arguments `*args` et `**kwargs`", "Arguments *args et **kwargs"),
                ("Utiliser `**` pour la puissance", "Utiliser ** pour la puissance"),
                ("Écrire `a * b`", "Écrire a * b"),
                ("**Gras** et *italique* et `code`", "Gras et italique et code"),
                ("**`git init`** d'abord", "git init d'abord"),
                ("**Utiliser `**` ici**", "Utiliser ** ici"),
                ("2 * 3 * 4", "2 * 3 * 4"),
                ("`non fermé", "non fermé")):
            with self.subTest(value=value):
                self.assertEqual(courses._text(value, 160), expected)

    def test_lesson_titles_and_goals_keep_the_signs_of_their_code(self):
        raw = courses.outline("# Python\n\n## Module 1 — Fonctions\n\n### Leçon 1 — Arguments `*args` et `**kwargs`\n\n"
                              "- Utiliser `**` pour la puissance.\n- Écrire `a * b`.\n", "python.md")
        lesson = courses.build_course(raw)["modules"][0]["lessons"][0]
        self.assertEqual(lesson["title"], "Leçon 1 — Arguments *args et **kwargs")
        self.assertEqual(lesson["objectives"], ["Utiliser ** pour la puissance.", "Écrire a * b."])

    def test_ligatures_are_spelled_out_in_identifiers(self):
        self.assertEqual(courses.slugify("Cœur de métier"), "coeur-de-metier")
        self.assertEqual(courses.slugify("Œuvres et sœurs"), "oeuvres-et-soeurs")
        self.assertEqual(courses.slugify("Æther"), "aether")
        course = courses.build_course({"title": "Cœur de métier", "modules": [
            {"title": "Œuvres", "lessons": ["Sœurs et frères"]}]})
        self.assertEqual(course["id"], "coeur-de-metier")
        self.assertEqual(course["modules"][0]["lessons"][0]["id"], "coeur-de-metier-0101-soeurs-et-freres")


class BuildTests(unittest.TestCase):
    def test_course_is_safe_bounded_and_ready(self):
        course = courses.build_course(ANALYSIS, existing_ids={"git"}, filename="git.md", chars=900,
                                      headings=courses.document_headings(DOCUMENT))
        self.assertEqual(course["id"], "git-2")  # « git » est déjà pris
        self.assertEqual(course["tools"], {"terminal": True, "language": "shell", "file": "exercice.sh"})
        self.assertEqual(len(course["modules"]), 2)  # le module sans leçon est écarté
        first = course["modules"][0]
        self.assertEqual(first["source"], "Module 1 — Premiers commits")
        self.assertNotIn("source", course["modules"][1])  # titre absent du document
        lessons = [lesson for module in course["modules"] for lesson in module["lessons"]]
        self.assertEqual([lesson["status"] for lesson in lessons], ["current", "todo", "todo", "todo"])
        self.assertEqual(lessons[1]["duration"], 120)
        self.assertEqual(lessons[1]["objectives"], ["interpréter git status"])
        for lesson in lessons:
            self.assertRegex(lesson["id"], r"^[a-z0-9][a-z0-9-]{0,63}$")
            self.assertTrue(lesson["id"].startswith("git-2-"))
        self.assertEqual(len({lesson["id"] for lesson in lessons}), 4)
        self.assertEqual(course["memory"]["notes"], "Évaluation sur un projet neuf.")
        self.assertEqual(course["memory"]["facts"], [])
        self.assertEqual(course["source"]["analysis"], "ia")

    def test_the_state_validator_accepts_an_imported_course(self):
        import memory
        course = courses.build_course(ANALYSIS, filename="git.md")
        state = {"version": 1, "activeCourseId": course["id"], "courses": [course]}
        memory.validate_state(state)
        self.assertIn("## Objectifs du cours", memory.render_course_memory(state, course))

    def test_nothing_usable_is_refused(self):
        for raw in ({}, {"modules": []}, {"modules": [{"title": "", "lessons": [{"title": "x"}]}]}, "texte"):
            with self.subTest(raw=str(raw)[:30]):
                with self.assertRaises(courses.CourseError):
                    courses.build_course(raw)

    def test_analysis_is_read_even_wrapped_in_text(self):
        wrapped = "Voici le cours :\n```json\n" + json.dumps(ANALYSIS) + "\n```\nBonne séance."
        self.assertEqual(courses.parse_analysis(wrapped)["title"], "Git : les bases")
        self.assertEqual(courses.parse_analysis("{\"title\": \"x\"}")["title"], "x")
        with self.assertRaises(courses.CourseError):
            courses.parse_analysis("désolé, je ne peux pas")


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.stub = StubLLM()

    def tearDown(self):
        self.stub.close()

    def test_the_plugged_model_reads_the_document(self):
        text = json.dumps(ANALYSIS)
        self.stub.say(text[:200], text[200:])
        seen = []
        course, notice = courses.import_course(DOCUMENT, "git.md", ai=self.stub.config(), on_progress=seen.append)
        self.assertEqual((course["source"]["analysis"], notice), ("ia", ""))
        self.assertEqual(course["shortTitle"], "Git")
        self.assertTrue(seen and seen[-1] == len(text))
        request = self.stub.chat_requests()[0]["body"]
        self.assertIn("Kenobi", request["messages"][0]["content"])
        self.assertIn("## Module 1 — Premiers commits", request["messages"][1]["content"])

    def test_without_model_or_with_a_bad_answer_the_headings_are_used(self):
        course, notice = courses.import_course(DOCUMENT, "git.md", ai=None)
        self.assertEqual(course["source"]["analysis"], "titres")
        self.assertIn("Aucun modèle", notice)
        self.stub.say("Je ne sais pas lire ce document.")
        course, notice = courses.import_course(DOCUMENT, "git.md", ai=self.stub.config())
        self.assertEqual(course["source"]["analysis"], "titres")
        self.assertIn("titres du document", notice)
        self.stub.fail(401)
        course, notice = courses.import_course(DOCUMENT, "git.md", ai=self.stub.config())
        self.assertEqual(course["source"]["analysis"], "titres")
        self.assertIn("Clé refusée", notice)

    def test_a_course_outside_computing_is_imported_with_a_warning(self):
        self.stub.say(json.dumps({**ANALYSIS, "informatique": False}))
        course, notice = courses.import_course(DOCUMENT, "git.md", ai=self.stub.config())
        self.assertEqual(course["source"]["analysis"], "ia")
        self.assertIn("informatique", notice)


if __name__ == "__main__":
    unittest.main()
