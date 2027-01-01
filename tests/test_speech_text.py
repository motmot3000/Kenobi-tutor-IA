"""What is said by the voice: pieces released from the stream, numbers, hours (speech_text.py).

The same cases as tests/speech.test.js for browser/speech.js; tests/test_parity_speech.py proves both agree.
"""
import time
import unittest

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_speech_text
    from tests import hermetic  # noqa: F401

import speech_text


def cpu_seconds(work):
    """Processor time of work(), which a busy computer does not change much."""
    begin = time.process_time()
    work()
    return time.process_time() - begin


class SpeechFlowTests(unittest.TestCase):
    def released(self, chunks):
        segmenter = speech_text.StreamSegmenter()
        pieces = [piece for chunk in chunks for piece in segmenter.feed(chunk)]
        return pieces + segmenter.finish()

    def test_a_sentence_end_inside_a_code_block_is_not_a_cut(self):
        chunks = ["Voici :\n", "```python\n", 'print("Bonjour, je suis Kenobi.")\n', "```", "\nFin de l'exemple."]
        self.assertEqual(self.released(chunks), ["Voici: Fin de l'exemple."])
        segmenter = speech_text.StreamSegmenter()
        # What comes before an open block is already said: only the block waits for its end.
        self.assertEqual(segmenter.feed("Regarde ce code.\n```python\nx = 1. \n"), ["Regarde ce code."])
        self.assertEqual(segmenter.feed("```\nVoilà. "), ["Voilà."])

    def test_a_bold_or_italic_is_not_cut_in_two(self):
        for opening, closing in (("**", "**"), ("__", "__"), ("*", "*"), ("~~", "~~")):
            with self.subTest(marker=opening):
                chunks = [f"{opening}Attention. Il faut", f"{closing} lire la suite. Voilà la fin. "]
                pieces = self.released(chunks)
                self.assertEqual(pieces, ["Attention. Il faut lire la suite.", "Voilà la fin."])
        segmenter = speech_text.StreamSegmenter()
        self.assertEqual(segmenter.feed("Bonjour. **Attention. Il faut"), ["Bonjour."])  # the sentence before is free
        self.assertEqual(segmenter.feed("** lire. Fin. "), ["Attention. Il faut lire. Fin."])
        # A bullet, a product and a snake_case name open nothing.
        for text in ("Un point. * Puce. Suite. ", "Prix 2*3. Puis 4 * 5. ", "snake_case_name. Fin. "):
            with self.subTest(text=text):
                self.assertTrue(speech_text.StreamSegmenter().feed(text))  # said at once, nothing held back

    def test_a_delta_may_end_anywhere(self):
        # In the middle of a ```, between a full stop and the spaces after it, inside a bold: the same words are said.
        text = ('Un exemple. \n```python\nprint("Salut. ")\n```\nIl dit « oui. » Puis **Attention. Lis** bien.\r\n'
                'Un *mot. Deux* mots (fin.)  \n``` x. ``` Le _reste. Et_ voilà.')
        said = "Un exemple. Il dit « oui. » Puis Attention. Lis bien. Un mot. Deux mots (fin. Le reste. Et voilà."
        for chunks in [text] + [[text[:cut], text[cut:]] for cut in range(len(text) + 1)]:  # one by one, then in two
            # A ")" after the full stop stays only at the end of a piece.
            self.assertEqual(" ".join(self.released(chunks)).replace(")", ""), said, repr(chunks[0]))

    def test_a_block_or_a_bold_never_closed_is_not_read_again_at_each_delta(self):
        # Reading them from their start at each delta took from seconds to minutes: the voice, and the page, stood still.
        for opening, sentence, length in (("```python\n", "# a. b. c. \n", 25600), ("**Attention. ", "Il faut lire. ", 6400)):
            text = opening + sentence * (length // len(sentence))
            feed = speech_text.StreamSegmenter().feed
            with self.subTest(opening=opening):
                self.assertLess(cpu_seconds(lambda: [self.assertEqual(feed(text[index:index + 8]), [])
                                                     for index in range(0, len(text), 8)]), 1)

    def test_a_line_full_of_asterisks_or_spaces_is_cleaned_in_a_time_that_follows_its_length(self):
        for text, said in (("*a " * 8000, ("*a " * 8000).strip()), ("Un" + " " * 24000 + "mot", "Un mot"),
                           (" " * 24000 + "x", "x"), ("*a " * 8000 + "b*", ("a " + "*a " * 7999 + "b"))):
            with self.subTest(text=text[:6]):
                result = []
                self.assertLess(cpu_seconds(lambda: result.append(speech_text.normalize(text))), 1)
                self.assertEqual(result, [said])
        self.assertEqual(speech_text.normalize("Ça  coûte 5 \u00a0 €  ,\tsoit  50 \u202f %  !  A  ->  B 😀 . . "),
                         "Ça coûte 5 euros, soit 50 pour cent! A, B.")

    def test_a_number_with_separators_is_read_as_one(self):
        for text, spoken in (("2 500 euros", "deux mille cinq cents euros"), ("1 000 lignes", "mille lignes"),
                             ("999 999 grains", "neuf cent nonante-neuf mille neuf cent nonante-neuf grains"),
                             ("1'000", "mille"), ("1’000", "mille"), ("1\u00a0000", "mille"), ("12\u202f345", "douze mille trois cent quarante-cinq"),
                             ("1 000 000", "1 000 000"), ("1000000", "1000000"),
                             ("12 3456", "douze trois mille quatre cent cinquante-six")):
            with self.subTest(text=text):
                self.assertEqual(speech_text.spoken_fr(text), spoken)

    def test_decimals_say_virgule_and_chains_say_each_part(self):
        for text, spoken in (("0,5 seconde", "zéro virgule cinq seconde"), ("0,05", "zéro virgule zéro cinq"),
                             ("3.14", "trois virgule quatorze"), ("3.14159", "trois virgule un quatre un cinq neuf"),
                             ("2 500,50 €", "deux mille cinq cents virgule cinquante €"), ("1,0", "un virgule zéro"),
                             ("12.05.2026", "douze point cinq point deux mille vingt-six"),
                             ("192.168.1.1", "cent nonante-deux point cent soixante-huit point un point un"),
                             ("1,2,3", "un virgule deux virgule trois"), ("Fin 5.", "Fin cinq."), ("5, 6", "cinq, six")):
            with self.subTest(text=text):
                self.assertEqual(speech_text.spoken_fr(text), spoken)

    def test_cents_take_an_s_only_when_the_number_ends_there(self):
        for n, spoken in ((200, "deux cents"), (300, "trois cents"), (100, "cent"), (201, "deux cent un"),
                          (1200, "mille deux cents"), (200000, "deux cent mille"), (201000, "deux cent un mille"),
                          (999999, "neuf cent nonante-neuf mille neuf cent nonante-neuf"), (80, "huitante")):
            with self.subTest(n=n):
                self.assertEqual(speech_text.spoken_fr(str(n)), spoken)
        self.assertEqual(speech_text.spoken_fr("200 élèves"), "deux cents élèves")

    def test_hours_and_minutes_are_feminine(self):
        for text, spoken in (("à 21 h", "à vingt et une heures"), ("1h", "une heure"), ("31 h 01", "trente et une heures une"),
                             ("14h21", "quatorze heures vingt et une"), ("11 h 11", "onze heures onze"),
                             ("91 h 71", "nonante et une heures septante et une"), ("14h30", "quatorze heures trente")):
            with self.subTest(text=text):
                self.assertEqual(speech_text.spoken_fr(text), spoken)

    def test_an_hour_is_not_cut_between_two_pieces(self):
        for hour in ("10 h30", "10 h 30", "10h 30"):
            with self.subTest(hour=hour):
                parts = speech_text._cut_long("x" * 47 + f" {hour} suite.", 50)
                self.assertEqual(parts, ["x" * 47, f"{hour} suite."])
                self.assertEqual(speech_text.spoken_fr(parts[1]), "dix heures trente suite.")
        self.assertEqual(speech_text._cut_long("a b  c", 1), ["a", "b", "c"])

    def test_a_long_timetable_is_cut_in_a_time_that_follows_its_length(self):
        text, segments = "10 h 30 " * 5000, []
        self.assertLess(cpu_seconds(lambda: segments.extend(speech_text.split_segments(text))), 1)
        self.assertEqual(" ".join(segments), text.strip())
        self.assertEqual({(segment[:4], segment[-4:]) for segment in segments}, {("10 h", "h 30")})  # no hour is cut


if __name__ == "__main__":
    unittest.main()
