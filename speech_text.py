"""Mise en forme du texte pour la voix : ce qui se dit, et en quels morceaux.

Adapté au tuteur :
- normalize() : la réponse telle qu'elle doit être dite. Ni Markdown, ni lien, ni émoji ; le code n'est pas lu
  (il s'affiche à l'écran, et c'est le tuteur qui le dit) ; les blocs kenobi-… de l'interface sont muets.
- split_segments() : un premier morceau court (premier son plus tôt), puis des morceaux plus longs.
- StreamSegmenter : libère les phrases au fil du flux du modèle, dès qu'elles sont terminées.
- spoken_fr() : heures et nombres écrits comme on les dit en Suisse romande (septante, huitante, nonante), au choix.
"""
import re
import unicodedata

FIRST_MIN, FIRST_MAX, SEGMENT_MAX = 25, 140, 320
_SENTENCE_END = re.compile(r"(?<=[.!?…])[\"»)\]]*\s+")
_URL = re.compile(r"https?://\S+|www\.\S+")
_KENOBI_BLOCK = re.compile(r"```[ \t]*kenobi[-_][^\n]*\n[\s\S]*?(?:```|$)")
_CODE_BLOCK = re.compile(r"```.*?(?:```|$)", re.S)
_STRONG = re.compile(r"(\*\*|__|~~)(.+?)\1")
_EMPHASIS = re.compile(r"(?<![\w*])[*_](?!\s)(.+?)(?<!\s)[*_](?![\w*])")
_EMPHASIS_OPEN = re.compile(r"\*\*|__|~~|(?<![\w*])[*_](?!\s)")
_LINE_BREAK = re.compile(r"\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]")
_SYMBOLS = [
    (re.compile(r"\s*%"), " pour cent"), (re.compile(r"\s*€"), " euros"),
    (re.compile(r"\s+&\s+"), " et "), (re.compile(r"\s*(?:->|→|=>)\s*"), ", "),
    (re.compile(r"≈\s*"), "environ "), (re.compile(r"\s*°C\b"), " degrés"),
    (re.compile(r"\betc\.", re.I), "et cetera."),
]


def _drop_symbols(text):
    # Les émojis et pictogrammes ne se lisent pas.
    return "".join(c for c in text if unicodedata.category(c) not in ("So", "Sk", "Cs", "Co")
                   and c not in "\u200d\ufe0f")


def strip_interface_blocks(text):
    """Retire les blocs kenobi-… : l'interface les affiche en cartes, la voix ne les dit pas."""
    return _KENOBI_BLOCK.sub(" ", text or "")


def normalize(text):
    if not isinstance(text, str):
        return ""
    text = strip_interface_blocks(text)
    text = _CODE_BLOCK.sub(" ", text)
    text = re.sub(r"`([^`]*)`", r"\1", text)
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = _URL.sub("lien", text)
    lines = []
    for line in text.splitlines():
        line = re.sub(r"^\s{0,3}#{1,6}\s*", "", line)
        line = re.sub(r"^\s*(?:[-*+•]|\d+[.)])\s+", "", line)
        line = re.sub(r"^\s*>\s?", "", line)
        line = _STRONG.sub(r"\2", line)
        line = _EMPHASIS.sub(r"\1", line)
        line = re.sub(r"^\s*\|.*\|\s*$", "", line)
        line = re.sub(r"^\s*[-=_*|:\s]{3,}$", "", line)
        line = line.strip()
        if line:
            lines.append(line)
    # Une ligne devient une phrase (une pause), sans point ajouté à la dernière.
    text = " ".join(line if i == len(lines) - 1 or line[-1] in ".!?…:;," else line + "."
                    for i, line in enumerate(lines))
    for pattern, spoken in _SYMBOLS:
        text = pattern.sub(spoken, text)
    text = _drop_symbols(text)
    text = re.sub(r"\s+([,.!?…;:])", r"\1", text)
    text = re.sub(r"([.!?…])\1+", r"\1", text)
    return re.sub(r"\s+", " ", text).strip()


_UNITS = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit",
          "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"]
_TENS = {20: "vingt", 30: "trente", 40: "quarante", 50: "cinquante", 60: "soixante",
         70: "septante", 80: "huitante", 90: "nonante"}
_HOUR = re.compile(r"\b(\d{1,2})\s*h(?:\s*(\d{2}))?\b")
# A number of up to 6 digits, read as one: "2 500" and "1'000" (groups of three after a space or an apostrophe),
# "0,5" (a decimal), "12.05.2026" and "192.168.1.1" (two separators or more: said part by part).
# A dot is no thousands separator: it also writes versions and addresses.
_NUMBER = re.compile(
    r"\b(?:(?P<chain>\d{1,6}(?:[.,]\d{1,6}){2,})"
    r"|(?P<group>\d{1,3}(?:[ \u00a0\u202f\u2009'’]\d{3})+)(?:[.,](?P<group_fraction>\d+))?"
    r"|(?P<whole>\d{1,6})(?:[.,](?P<fraction>\d+))?)\b")


def _number_fr(n, final=True):
    """`final` is False when "mille" follows: "deux cent mille", but "deux cents"."""
    if n < 17:
        return _UNITS[n]
    if n < 20:
        return "dix-" + _UNITS[n - 10]
    if n < 100:
        t, u = divmod(n, 10)
        base = _TENS[t * 10]
        if u == 0:
            return base
        return base + (" et un" if u == 1 else "-" + _UNITS[u])
    if n < 1000:
        h, r = divmod(n, 100)
        head = "cent" if h == 1 else _UNITS[h] + (" cents" if r == 0 and final else " cent")
        return head if r == 0 else head + " " + _number_fr(r)
    th, r = divmod(n, 1000)
    head = "mille" if th == 1 else _number_fr(th, False) + " mille"
    return head if r == 0 else head + " " + _number_fr(r)


def _feminine(n):
    """"vingt et une": hours and minutes are feminine (11 stays "onze")."""
    words = _number_fr(n)
    return words[:-2] + "une" if n % 10 == 1 and n % 100 != 11 and n < 100 else words


def _hour(match):
    h, mn = int(match.group(1)), match.group(2)
    spoken = _feminine(h) + (" heure" if h <= 1 else " heures")
    if mn and int(mn):
        spoken += " " + _feminine(int(mn))
    return spoken


def _fraction_fr(digits):
    """Leading zeros one by one, then the rest as a number (3 digits at most) or digit by digit."""
    values = [int(char) for char in digits]
    words = []
    while values and values[0] == 0:
        words.append(_UNITS[0])
        values.pop(0)
    if len(values) > 3:
        words.extend(_UNITS[value] for value in values)
    elif values:
        words.append(_number_fr(int("".join(str(value) for value in values))))
    return " ".join(words)


def _spoken_number(match):
    if match["chain"]:
        return " ".join(("point" if part == "." else "virgule") if part in ".," else _number_fr(int(part))
                        for part in re.split(r"([.,])", match["chain"]))
    if match["group"]:
        whole, fraction = int(re.sub(r"\D", "", match["group"])), match["group_fraction"]
        if whole > 999999:
            return match[0]  # the same limit as for a number written without separators
    else:
        whole, fraction = int(match["whole"]), match["fraction"]
    return _number_fr(whole) + (" virgule " + _fraction_fr(fraction) if fraction else "")


def spoken_fr(text):
    """Heures et nombres sous la forme à prononcer, à la suisse (septante, huitante, nonante)."""
    text = _HOUR.sub(_hour, text)
    return _NUMBER.sub(_spoken_number, text)


def sentences(text):
    return [s.strip() for s in _SENTENCE_END.split(text) if s.strip()]


def _pieces(sentence):
    """The words of a sentence; an hour ("10 h 30") stays in one piece: cut, it would no longer read as an hour."""
    spans = [match.span() for match in _HOUR.finditer(sentence)]
    pieces, start = [], 0
    for space in re.finditer(r"\s+", sentence):
        if any(begin < space.start() and space.end() < end for begin, end in spans):
            continue
        pieces.append(sentence[start:space.start()])
        start = space.end()
    pieces.append(sentence[start:])
    return pieces


def _cut_long(sentence, limit):
    parts, current = [], ""
    for piece in _pieces(sentence):
        candidate = (current + " " + piece).strip()
        if current and len(candidate) > limit:
            parts.append(current)
            current = piece
        else:
            current = candidate
    if current:
        parts.append(current)
    return parts


def split_segments(text, first_max=FIRST_MAX, segment_max=SEGMENT_MAX):
    """Regroupe les phrases : un premier morceau court, puis jusqu'à segment_max."""
    units = []
    for sentence in sentences(text):
        units.extend(_cut_long(sentence, segment_max) if len(sentence) > segment_max else [sentence])
    segments, current = [], ""
    for unit in units:
        limit = first_max if not segments else segment_max
        candidate = (current + " " + unit).strip()
        if current and (len(candidate) > limit or (not segments and len(current) >= FIRST_MIN)):
            segments.append(current)
            current = unit
        else:
            current = candidate
    if current:
        segments.append(current)
    return segments


def _inside_emphasis(text):
    """True if the last line of `text` opens a bold or an italic and does not close it (it closes on its line)."""
    line = _LINE_BREAK.split(text)[-1]
    return bool(_EMPHASIS_OPEN.search(_EMPHASIS.sub(r"\1", _STRONG.sub(r"\2", line))))


class StreamSegmenter:
    """Libère des morceaux à dire depuis le flux du modèle, phrase par phrase."""

    def __init__(self):
        self.buffer, self.released = "", 0

    def _ready(self):
        # The last sentence end outside a code or interface block (an even number of ``` before it) and outside an
        # open bold or italic: normalize() strips the Markdown piece by piece, a cut asterisk would leak.
        for match in reversed(list(_SENTENCE_END.finditer(self.buffer))):
            before = self.buffer[:match.end()]
            if before.count("```") % 2 == 0 and not _inside_emphasis(before):
                ready, self.buffer = before, self.buffer[match.end():]
                return self._emit(ready)
        return []

    def _emit(self, raw):
        text = normalize(raw)
        if not text:
            return []
        groups = split_segments(text) if self.released == 0 else split_segments(text, SEGMENT_MAX)
        self.released += len(groups)
        return groups

    def feed(self, delta):
        if not isinstance(delta, str) or not delta:
            return []
        self.buffer += delta
        return self._ready()

    def finish(self):
        raw, self.buffer = self.buffer, ""
        return self._emit(raw)
