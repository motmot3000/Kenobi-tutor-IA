"""The recall sessions (« révisions à la demande ») on the server side: the tutor's context, prompt and reminders, the
reply sent to the model, and the voice line that keeps to lesson sessions."""
import copy
import json
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_recalls
    from tests import hermetic  # noqa: F401

import gateway
import tutor

try:
    from stub_llm import StubLLM
except ImportError:
    from tests.stub_llm import StubLLM

ROOT = Path(__file__).resolve().parent.parent
DEMO = json.loads((ROOT / "tests" / "fixtures" / "demo-state.json").read_text(encoding="utf-8"))
TODAY = date(2026, 12, 18)
PACK = {"id": "recall-1-1", "number": 1, "madeAt": "2026-12-17", "attempts": 0, "status": "todo",
        "items": ["Écrire une boucle for", "comparer avec ==", "Lire une trace d'erreur", "Afficher avec print"]}


def recall_state(pack=PACK, messages=None, status="active"):
    state = copy.deepcopy(DEMO)
    course = state["courses"][0]
    course["memory"]["skills"] = [
        {"name": "Écrire une boucle for", "level": "difficulte", "note": "oublie les deux-points", "lessonId": "loops"},
        {"name": "Comparer avec ==", "level": "fragile", "lessonId": "conditions"},
        {"name": "Lire une trace d'erreur", "level": "fragile"},
        {"name": "Afficher avec print", "level": "acquis"},
    ]
    if pack is not None:
        course["memory"]["recalls"] = [copy.deepcopy(pack)]
    course["sessions"].append({"id": "session-recall", "title": "Révision 1", "lessonId": "", "recallId": PACK["id"],
                               "status": status, "startedAt": "2026-12-18T10:00:00.000Z",
                               "updatedAt": "2026-12-18T10:00:00.000Z", "duration": 0, "summary": "",
                               "messages": messages or []})
    return state


def tutor_says(text):
    return {"id": f"m-{abs(hash(text))}", "role": "tutor", "createdAt": "2026-12-18T10:01:00.000Z", "content": text}


def learner_says(text):
    return {"id": f"u-{abs(hash(text))}", "role": "user", "createdAt": "2026-12-18T10:01:00.000Z", "content": text}


class FakeSettings:
    def __init__(self, ai):
        self._ai = ai

    def load(self):
        return {"learner": {"name": "Thomas", "about": ""}, "ai": {}}

    def ai(self, data=None):
        return dict(self._ai)


class RecallContextTests(unittest.TestCase):
    def test_the_context_lists_the_weak_notions_of_the_pack_with_their_lesson(self):
        context = tutor.build_context(recall_state(), "session-recall", today=TODAY, terminal="open")
        self.assertIn("Révision à la demande : « Révision 1 »", context)
        self.assertIn("Écrire une boucle for (en difficulté) — oublie les deux-points ; vue dans « Boucles for et while »",
                      context)
        self.assertIn("Comparer avec == (fragile) ; vue dans « Conditions et comparaisons »", context)
        self.assertIn("Lire une trace d'erreur (fragile)", context)
        self.assertNotIn("- Afficher avec print (", context, "a notion acquired since leaves the recall")
        self.assertNotIn("Leçon en cours", context)
        self.assertNotIn("Contrat de la leçon", context, "a recall has neither course nor contract")
        self.assertNotIn("déjà été tentée", context)

    def test_the_notions_of_the_pack_are_found_in_one_pass_over_the_memory(self):
        course = {"memory": {"skills": [{"name": f"Notion {index}", "level": "fragile", "note": "la première"} for index in range(200)]
                             + [{"name": "notion 7", "level": "difficulte"}]}}
        pack = {"items": [f"NOTION  {index}" for index in range(0, 200, 5)] + ["notion 7", "absente", "Notion 7"]}
        with mock.patch.object(tutor, "_task_key", wraps=tutor._task_key) as keys:
            found = tutor._recall_items(course, pack)
        self.assertEqual([skill["name"] for skill in found], [f"Notion {index}" for index in range(0, 200, 5)] + ["Notion 7"])
        self.assertLessEqual(keys.call_count, 201 + 43)

    def test_a_recall_tried_before_says_so(self):
        context = tutor.build_context(recall_state({**PACK, "attempts": 2}), "session-recall", today=TODAY)
        self.assertIn("Cette révision a déjà été tentée (2 fois) sans être réussie : mêmes notions, d'autres questions.",
                      context)

    def test_a_session_whose_pack_left_the_memory_stays_a_recall_without_notion(self):
        state = recall_state(None)
        context = tutor.build_context(state, "session-recall", today=TODAY)
        self.assertIn("Notions à revoir, une ou deux questions chacune :\n  aucune", context)
        self.assertIsNotNone(tutor.session_recall(state["courses"][0], state["courses"][0]["sessions"][-1]))

    def test_the_prompt_of_a_recall_has_its_rules_and_its_block(self):
        system = tutor.build_system(recall_state(), "session-recall", learner={"name": "Thomas"}, today=TODAY)
        self.assertIn("LA RÉVISION À LA DEMANDE", system)
        self.assertIn("Thomas a choisi de revoir", system)
        self.assertIn("```kenobi-rappel", system)
        self.assertNotIn("LA LEÇON DE RÉVISION DU MODULE", system)
        lesson = tutor.build_system(recall_state(), "session-functions-1", learner={"name": "Thomas"}, today=TODAY)
        self.assertNotIn("LA RÉVISION À LA DEMANDE", lesson)
        self.assertNotIn("kenobi-rappel", lesson, "a lesson never hears of the recall block")

    def test_the_recall_block_is_read_like_the_others(self):
        text, blocks, _open = tutor.read_blocks("Fini.\n\n```kenobi-rappel\nresultat: reussie\nrevu: a | ok\nrevu: b | a-revoir\n"
                                                "resume: Bien.\n```")
        self.assertEqual(text, "Fini.")
        self.assertEqual(blocks, [{"type": "rappel", "fields": {"resultat": "reussie", "revu": ["a | ok", "b | a-revoir"],
                                                                "resume": "Bien."}}])


class RecallNoteTests(unittest.TestCase):
    tools = {"terminal": True, "language": "python", "file": "exercice.py"}

    def note(self, messages, message="Commençons la révision.", pack=PACK, tools=None):
        return tutor.recall_note({"messages": messages}, message, tools or self.tools, pack)

    def test_the_first_turn_asks_at_once(self):
        note = self.note([])
        self.assertIn(tutor.RECALL_NOTES["start"], note)
        self.assertNotIn("kenobi-rappel", note)

    def test_an_answer_to_a_quiz_and_an_attempt(self):
        self.assertIn(tutor.RECALL_NOTES["quiz"], self.note([tutor_says("Q.")], "[QCM — il a choisi « a » : juste.]"))
        attempt = self.note([tutor_says("Q.")], "[Exécution — tentative n° 1 pour la consigne en cours.]")
        self.assertIn(tutor.RECALL_NOTES["attempt"], attempt)

    def test_a_course_with_a_terminal_may_ask_for_a_small_exercise(self):
        self.assertIn(tutor.RECALL_NOTES["practice"], self.note([tutor_says("Q.")], "Je ne sais pas."))
        theory = self.note([tutor_says("Q.")], "Je ne sais pas.", tools={"terminal": False, "language": "", "file": ""})
        self.assertNotIn(tutor.RECALL_NOTES["practice"], theory)

    def test_the_recall_stays_short(self):
        # Four notions: Kenobi is asked to conclude after nine replies at most (2 × 4 + 1, capped at RECALL_QUESTIONS).
        self.assertIn(tutor.RECALL_NOTES["end"], self.note([tutor_says("Q.")] * 7))
        self.assertIn(tutor.RECALL_NOTES["finish"], self.note([tutor_says("Q.")] * 8))
        small = {**PACK, "items": ["a"]}
        self.assertIn(tutor.RECALL_NOTES["finish"], self.note([tutor_says("Q.")] * 3, pack=small))
        self.assertNotIn(tutor.RECALL_NOTES["finish"], self.note([tutor_says("Q.")] * 2, pack=small))

    def test_kenobi_is_never_asked_to_go_on_and_to_conclude_at_once(self):
        quiz, attempt = "[QCM — il a choisi « a » : juste.]", "[Exécution — tentative n° 1 pour la consigne en cours.]"
        for count in range(1, 12):
            enough = count >= tutor.RECALL_QUESTIONS
            for message in ("Je ne sais pas.", quiz, attempt):
                with self.subTest(replies=count, message=message):
                    note = self.note([tutor_says("Q.")] * count, message)
                    self.assertEqual("sans nouvelle question" in note, enough)
                    self.assertEqual("la question suivante" in note or tutor.RECALL_NOTES["next"] in note, not enough)
                    self.assertEqual(tutor.RECALL_NOTES["end"] in note, not enough)
        # The last answer is judged all the same.
        self.assertIn(tutor.RECALL_NOTES["attempt"], self.note([tutor_says("Q.")] * 9, attempt))
        self.assertIn(tutor.RECALL_NOTES["quiz"], self.note([tutor_says("Q.")] * 9, quiz))

    def test_an_exercise_in_progress_is_finished_before_the_conclusion(self):
        exercise = tutor_says("Écris-la.\n\n```kenobi-exercice\nattendu: 1, 2 et 3\n```")
        for count in (1, 9):
            with self.subTest(replies=count):
                note = self.note([tutor_says("Q.")] * count + [exercise], "Un indice ?")
                self.assertIn(tutor.RECALL_NOTES["task"], note)
                self.assertIn(tutor.RECALL_NOTES["end"], note)
                self.assertNotIn(tutor.RECALL_NOTES["finish"], note, "he asked for help: the recall does not close on him")
        self.assertIn(tutor.RECALL_NOTES["finish"],
                      self.note([tutor_says("Q.")] * 9 + [exercise], "[Exécution — tentative n° 1 pour la consigne en cours.]"))

    def test_a_closed_recall_asks_nothing_more(self):
        closed = self.note([tutor_says("Fini.\n\n```kenobi-rappel\nresultat: reussie\n```")], "Merci !")
        self.assertIn(tutor.RECALL_NOTES["closed"], closed)
        self.assertNotIn(tutor.RECALL_NOTES["next"], closed)


class RecallReplyTests(unittest.TestCase):
    def setUp(self):
        self.llm = StubLLM()
        self.addCleanup(self.llm.close)
        self.settings = FakeSettings(self.llm.config())

    def test_a_recall_turn_sends_the_recall_prompt_and_its_reminder(self):
        self.llm.say("Première question.")
        reply = tutor.chat(recall_state(), {"sessionId": "session-recall", "message": "Commençons la révision."},
                           settings=self.settings, today=TODAY)
        self.assertEqual(reply["reply"], "Première question.")
        body = self.llm.chat_requests()[-1]["body"]
        self.assertIn("LA RÉVISION À LA DEMANDE", body["messages"][0]["content"])
        self.assertIn(tutor.RECALL_NOTES["start"], body["messages"][-1]["content"])
        self.assertNotIn("début de leçon", body["messages"][-1]["content"])

    def test_a_lesson_turn_keeps_the_lesson_reminder(self):
        self.llm.say("Suite.")
        tutor.chat(recall_state(), {"sessionId": "session-functions-1", "message": "Une question"},
                   settings=self.settings, today=TODAY)
        body = self.llm.chat_requests()[-1]["body"]
        self.assertNotIn("révision à la demande", body["messages"][-1]["content"])


class RecallVoiceLineTests(unittest.TestCase):
    def test_the_voice_line_answers_in_the_lesson_session_not_in_a_recall(self):
        state = recall_state()
        state["courses"][0]["sessions"][-1]["updatedAt"] = "2027-01-01T00:00:00.000Z"
        _course, session = gateway.current_session(state)
        self.assertEqual(session["id"], "session-functions-1")


if __name__ == "__main__":
    unittest.main()
