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
_EMPHASIS_CLOSE = re.compile(r"\S[*_](?![\w*])")
_EMPHASIS_OPEN = re.compile(r"\*\*|__|~~|(?<![\w*])[*_](?!\s)")
_DOUBLE_MARKER = re.compile(r"\*\*|__|~~")
_ANY_MARKER = re.compile(r"[*_~]")
_CLOSING_MARKER = re.compile(r"\*\*|__|~~|\S[*_](?![\w*])")
# What StreamSegmenter stops at: a ``` (a block opens or closes) and a sentence end; then the start of one of them at
# the very end of the text, which the next delta may complete.
_STOP = re.compile(r"```|[.!?…][\"»)\]]*\s+")
_STOP_BEGUN = re.compile(r"(?:`{1,2}|[.!?…][\"»)\]]*\s*)\Z")
_SPACES = re.compile(r"\s+")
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


def _strip_italics(line):
    end = 0
    for close in _EMPHASIS_CLOSE.finditer(line):
        end = close.end()
    # Past the last marker that can close an italic, each one would look for its end up to the end of the line, in vain.
    return _EMPHASIS.sub(r"\1", line[:end]) + line[end:]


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
        line = _strip_italics(_STRONG.sub(r"\2", line))
        line = re.sub(r"^\s*\|.*\|\s*$", "", line)
        line = re.sub(r"^[-=_*|:\s]{3,}$", "", line)
        line = line.strip()
        if line:
            lines.append(line)
    # Une ligne devient une phrase (une pause), sans point ajouté à la dernière.
    text = " ".join(line if i == len(lines) - 1 or line[-1] in ".!?…:;," else line + "."
                    for i, line in enumerate(lines))
    text = _SPACES.sub(" ", text)  # before the patterns below, which would start again from each space of a long run
    for pattern, spoken in _SYMBOLS:
        text = pattern.sub(spoken, text)
    text = _SPACES.sub(" ", _drop_symbols(text))
    text = re.sub(r" ([,.!?…;:])", r"\1", text)
    return re.sub(r"([.!?…])\1+", r"\1", text).strip()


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
    inside = {hour.start() + space.start() for hour in _HOUR.finditer(sentence) for space in _SPACES.finditer(hour[0])}
    pieces, start = [], 0
    for space in _SPACES.finditer(sentence):
        if space.start() in inside:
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


class StreamSegmenter:
    """Libère des morceaux à dire depuis le flux du modèle, phrase par phrase."""

    def __init__(self):
        self.released = 0
        self._hold("")

    def _hold(self, text):
        """What is still to release. It is read once, left to right: each feed() goes on where the last one stopped."""
        self.buffer, self.read, self.in_block = text, 0, False
        self.line, self.seen, self.inside = 0, 0, False  # the current line: its start, its end so far, _inside_emphasis

    def _ready(self):
        # The last sentence end outside a code or interface block (an even number of ``` before it) and outside an
        # open bold or italic: normalize() strips the Markdown piece by piece, a cut asterisk would leak.
        cut, read = 0, self.read
        for stop in _STOP.finditer(self.buffer, self.read):
            if stop[0] == "```":
                self.in_block, read = not self.in_block, stop.end()
                continue
            read = stop.start()
            if not self.in_block and not self._inside_emphasis(stop.end()):
                cut = stop.end()
        begun = _STOP_BEGUN.search(self.buffer, read)
        self.read = begun.start() if begun else len(self.buffer)
        if not cut:
            return []
        ready = self.buffer[:cut]
        self._hold(self.buffer[cut:])
        return self._emit(ready)

    def _inside_emphasis(self, end):
        """True if the last line of buffer[:end] opens a bold or an italic and does not close it (it closes there)."""
        lines, self.seen = _LINE_BREAK.split(self.buffer[self.seen:end]), end
        if len(lines) > 1:
            self.line, self.inside = end - len(lines[-1]), False
        # The line is read again only when a marker that can change the answer has come.
        if (_CLOSING_MARKER if self.inside else _ANY_MARKER).search(lines[-1]):
            text = _STRONG.sub(r"\2", self.buffer[self.line:end])
            self.inside = bool(_EMPHASIS_OPEN.search(_strip_italics(text)))
            if not self.inside and not _DOUBLE_MARKER.search(text):
                self.line = end  # all that was opened is closed: what follows is read on its own
        return self.inside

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
