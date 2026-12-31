// Text for the voice: what is said, and in which pieces. Port of speech_text.py (same output for the same input).
// Python's `re` is Unicode-aware: \s, \w, \d, \b and `$` are rebuilt below so that both versions agree.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KenobiSpeech = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  const Shared = typeof module === "object" && module.exports ? require("./shared.js") : root.KenobiShared;
  const { FIRST_MIN, FIRST_MAX, SEGMENT_MAX } = Shared.speech;

  // Python's \s (str.isspace) and \w (letters, numbers, underscore).
  const WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
  const WORD = "\\p{L}\\p{N}_";
  const re = (source, flags = "gu") => new RegExp(source, flags);

  // No lookbehind in the patterns: a browser that does not know it (Safari before 16.4) refuses the whole file. What must
  // come before is matched too, then put back.
  const SENTENCE_END = re(`[.!?…]["»)\\]]*[${WS}]+`);
  const URL = re(`https?://[^${WS}]+|www\\.[^${WS}]+`);
  // Python's `$` without MULTILINE also matches just before a final "\n".
  const KENOBI_BLOCK = re("```[ \\t]*kenobi[-_][^\\n]*\\n[^]*?(?:```|(?=\\n?$))");
  const CODE_BLOCK = re("```[^]*?(?:```|(?=\\n?$))");
  const WORD_END = re(`[${WORD}]$`, "u");
  const SYMBOLS = [
    [re(`[${WS}]*%`), " pour cent"], [re(`[${WS}]*€`), " euros"],
    [re(`[${WS}]+&[${WS}]+`), " et "], [re(`[${WS}]*(?:->|→|=>)[${WS}]*`), ", "],
    [re(`≈[${WS}]*`), "environ "], [re(`[${WS}]*°C(?![${WORD}])`), " degrés"],
    [re("[eE][tT][cC]\\."), (etc, index, text) => (WORD_END.test(text.slice(Math.max(0, index - 2), index)) ? etc : "et cetera.")],
  ];
  const INLINE_CODE = re("`([^`]*)`");
  const IMAGE = re("!\\[([^\\]]*)\\]\\([^)]*\\)");
  const LINK = re("\\[([^\\]]+)\\]\\([^)]*\\)");
  const LINE_BREAK = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/u;
  const HEADING = re(`^[${WS}]{0,3}#{1,6}[${WS}]*`);
  const BULLET = re(`^[${WS}]*(?:[-*+•]|\\p{Nd}+[.)])[${WS}]+`);
  const QUOTE = re(`^[${WS}]*>[${WS}]?`);
  const STRONG = re("(\\*\\*|__|~~)([^\\n]+?)\\1");
  const EMPHASIS = re(`(^|[^${WORD}*])[*_](?![${WS}])([^\\n]*?[^${WS}])[*_](?![${WORD}*])`);
  const TABLE_ROW = re(`^[${WS}]*\\|[^\\n]*\\|[${WS}]*$`);
  const RULE = re(`^[-=_*|:${WS}]{3,}$`);
  const SYMBOL_CHARS = /[\p{So}\p{Sk}\p{Cs}\p{Co}\u200d\ufe0f]/gu;
  const SPACE_BEFORE_PUNCT = re(" ([,.!?…;:])");
  const REPEATED_PUNCT = re("([.!?…])\\1+");
  const SPACE = re(`[${WS}]`, "u");
  const WS_RUN = re(`[${WS}]+`);
  const EMPHASIS_CLOSE = re(`[^${WS}][*_](?![${WORD}*])`);
  const EMPHASIS_OPEN = re(`\\*\\*|__|~~|(?:^|[^${WORD}*])[*_](?![${WS}])`, "u");
  const DOUBLE_MARKER = /\*\*|__|~~/u;
  const ANY_MARKER = /[*_~]/u;
  const CLOSING_MARKER = re(`\\*\\*|__|~~|[^${WS}][*_](?![${WORD}*])`, "u");
  // What StreamSegmenter stops at: a ``` (a block opens or closes) and a sentence end; then the start of one of them at
  // the very end of the text, which the next delta may complete.
  const STOP = re("```|" + SENTENCE_END.source);
  const STOP_BEGUN = re(`(?:\`{1,2}|[.!?…]["»)\\]]*[${WS}]*)$`);
  const HOUR = re(`(^|[^${WORD}])(\\p{Nd}{1,2})[${WS}]*h(?:[${WS}]*(\\p{Nd}{2}))?(?![${WORD}])`);
  // A number of up to 6 digits, read as one: "2 500" and "1'000" (groups of three after a space or an apostrophe),
  // "0,5" (a decimal), "12.05.2026" and "192.168.1.1" (two separators or more: said part by part).
  // A dot is no thousands separator: it also writes versions and addresses.
  const NUMBER = re(`(^|[^${WORD}])(?:(\\p{Nd}{1,6}(?:[.,]\\p{Nd}{1,6}){2,})`
    + `|(\\p{Nd}{1,3}(?:[ \\u00a0\\u202f\\u2009'’]\\p{Nd}{3})+)(?:[.,](\\p{Nd}+))?`
    + `|(\\p{Nd}{1,6})(?:[.,](\\p{Nd}+))?)(?![${WORD}])`);
  const NON_DIGITS = /\P{Nd}/gu;
  const DIGIT = /^\p{Nd}$/u;
  const SURROGATE = /[\ud800-\udfff]/;

  const UNITS = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit",
    "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"];
  const TENS = { 20: "vingt", 30: "trente", 40: "quarante", 50: "cinquante", 60: "soixante",
    70: "septante", 80: "huitante", 90: "nonante" };

  // Trimmed by index, as in providers.js: a pattern would start again from each space of a long run.
  function strip(text) {
    let from = 0, to = text.length;
    while (from < to && SPACE.test(text[from])) from += 1;
    while (to > from && SPACE.test(text[to - 1])) to -= 1;
    return text.slice(from, to);
  }

  // Length in code points, like Python's len().
  function length(text) {
    if (!SURROGATE.test(text)) return text.length;
    let count = 0;
    for (const _char of text) count += 1;
    return count;
  }

  function requireString(text) {
    if (typeof text !== "string") throw new TypeError("expected a string");
    return text;
  }

  function stripInterfaceBlocks(text) {
    return requireString(text || "").replace(KENOBI_BLOCK, " ");
  }

  function stripItalics(line) {
    let end = 0;
    for (const close of line.matchAll(EMPHASIS_CLOSE)) end = close.index + close[0].length;
    // Past the last marker that can close an italic, each one would look for its end up to the end of the line, in vain.
    return line.slice(0, end).replace(EMPHASIS, "$1$2") + line.slice(end);
  }

  function normalize(text) {
    if (typeof text !== "string") return "";
    text = stripInterfaceBlocks(text)
      .replace(CODE_BLOCK, " ")
      .replace(INLINE_CODE, "$1")
      .replace(IMAGE, "$1")
      .replace(LINK, "$1")
      .replace(URL, "lien");
    const lines = [];
    for (let line of text.split(LINE_BREAK)) {
      line = stripItalics(line.replace(HEADING, "").replace(BULLET, "").replace(QUOTE, "").replace(STRONG, "$2"));
      line = strip(line.replace(TABLE_ROW, "").replace(RULE, ""));
      if (line) lines.push(line);
    }
    // A line becomes a sentence (a pause), without a full stop added to the last one.
    text = lines.map((line, index) =>
      index === lines.length - 1 || ".!?…:;,".includes(line[line.length - 1]) ? line : line + "."
    ).join(" ");
    text = text.replace(WS_RUN, " ");  // before the patterns below, which would start again from each space of a long run
    for (const [pattern, spoken] of SYMBOLS) text = text.replace(pattern, spoken);
    text = text.replace(SYMBOL_CHARS, "").replace(WS_RUN, " ");
    return strip(text.replace(SPACE_BEFORE_PUNCT, "$1").replace(REPEATED_PUNCT, "$1"));
  }

  // `final` is false when "mille" follows: "deux cent mille", but "deux cents".
  function numberFr(n, final = true) {
    if (n < 17) return UNITS[n];
    if (n < 20) return "dix-" + UNITS[n - 10];
    if (n < 100) {
      const units = n % 10;
      const base = TENS[n - units];
      if (units === 0) return base;
      return base + (units === 1 ? " et un" : "-" + UNITS[units]);
    }
    if (n < 1000) {
      const hundreds = Math.floor(n / 100), rest = n % 100;
      const head = hundreds === 1 ? "cent" : UNITS[hundreds] + (rest === 0 && final ? " cents" : " cent");
      return rest === 0 ? head : head + " " + numberFr(rest);
    }
    const thousands = Math.floor(n / 1000), rest = n % 1000;
    const head = thousands === 1 ? "mille" : numberFr(thousands, false) + " mille";
    return rest === 0 ? head : head + " " + numberFr(rest);
  }

  // "vingt et une": hours and minutes are feminine (11 stays "onze").
  function feminine(n) {
    const words = numberFr(n);
    return n % 10 === 1 && n % 100 !== 11 && n < 100 ? words.slice(0, -2) + "une" : words;
  }

  // Value of a run of Unicode decimal digits, like Python's int(): every script encodes 0-9 contiguously.
  function decimal(digits) {
    let value = 0;
    for (const char of digits) {
      const code = char.codePointAt(0);
      let zero = code;
      if (code >= 48 && code <= 57) zero = 48;
      else while (zero > 0 && DIGIT.test(String.fromCodePoint(zero - 1))) zero -= 1;
      value = value * 10 + ((code - zero) % 10);
    }
    return value;
  }

  function hour(hours, minutes) {
    let spoken = feminine(hours) + (hours <= 1 ? " heure" : " heures");
    if (minutes && decimal(minutes)) spoken += " " + feminine(decimal(minutes));
    return spoken;
  }

  // Leading zeros one by one, then the rest as a number (3 digits at most) or digit by digit.
  function fractionFr(digits) {
    const values = Array.from(digits, (char) => decimal(char));
    const words = [];
    while (values.length && values[0] === 0) {
      words.push(UNITS[0]);
      values.shift();
    }
    if (values.length > 3) words.push(...values.map((value) => UNITS[value]));
    else if (values.length) words.push(numberFr(Number(values.join(""))));
    return words.join(" ");
  }

  function spokenNumber(text, before, chain, group, groupFraction, whole, fraction) {
    if (chain) {
      const parts = chain.split(/([.,])/).map((part) => (part === "." ? "point" : part === "," ? "virgule" : numberFr(decimal(part))));
      return before + parts.join(" ");
    }
    let value = 0, decimals = fraction;
    if (group) {
      value = decimal(group.replace(NON_DIGITS, ""));
      decimals = groupFraction;
      if (value > 999999) return text;  // the same limit as for a number written without separators
    } else {
      value = decimal(whole);
    }
    return before + numberFr(value) + (decimals ? " virgule " + fractionFr(decimals) : "");
  }

  function spokenFr(text) {
    return requireString(text)
      .replace(HOUR, (_match, before, hours, minutes) => before + hour(decimal(hours), minutes))
      .replace(NUMBER, spokenNumber);
  }

  function sentences(text) {
    const parts = [];
    let start = 0;
    for (const end of requireString(text).matchAll(SENTENCE_END)) {
      parts.push(text.slice(start, end.index + 1));  // up to the full stop: the quotes and brackets after it are not said
      start = end.index + end[0].length;
    }
    return [...parts, text.slice(start)].map(strip).filter(Boolean);
  }

  // The words of a sentence; an hour ("10 h 30") stays in one piece: cut, it would no longer read as an hour.
  function pieces(sentence) {
    const inside = new Set();
    for (const { 0: hour, 1: before, index } of sentence.matchAll(HOUR)) {
      for (const space of hour.slice(before.length).matchAll(WS_RUN)) inside.add(index + before.length + space.index);
    }
    const out = [];
    let start = 0;
    for (const space of sentence.matchAll(WS_RUN)) {
      if (inside.has(space.index)) continue;
      out.push(sentence.slice(start, space.index));
      start = space.index + space[0].length;
    }
    out.push(sentence.slice(start));
    return out;
  }

  function cutLong(sentence, limit) {
    const parts = [];
    let current = "";
    for (const piece of pieces(sentence)) {
      const candidate = strip(current + " " + piece);
      if (current && length(candidate) > limit) {
        parts.push(current);
        current = piece;
      } else {
        current = candidate;
      }
    }
    if (current) parts.push(current);
    return parts;
  }

  function splitSegments(text, firstMax = FIRST_MAX, segmentMax = SEGMENT_MAX) {
    const units = [];
    for (const sentence of sentences(text)) {
      if (length(sentence) > segmentMax) units.push(...cutLong(sentence, segmentMax));
      else units.push(sentence);
    }
    const segments = [];
    let current = "";
    for (const unit of units) {
      const limit = segments.length ? segmentMax : firstMax;
      const candidate = strip(current + " " + unit);
      if (current && (length(candidate) > limit || (!segments.length && length(current) >= FIRST_MIN))) {
        segments.push(current);
        current = unit;
      } else {
        current = candidate;
      }
    }
    if (current) segments.push(current);
    return segments;
  }

  // The matches of a global pattern from `index` on, like Python's finditer(text, index).
  function matchesFrom(pattern, text, index) {
    pattern.lastIndex = index;
    return text.matchAll(pattern);
  }

  // Releases pieces to say from the model's stream, sentence by sentence.
  class StreamSegmenter {
    constructor() {
      this.released = 0;
      this._hold("");
    }

    // What is still to release. It is read once, from left to right: each feed() goes on where the last one stopped.
    _hold(text) {
      this.buffer = text;
      this.read = 0;
      this.inBlock = false;
      // The current line: its start, its end so far, and what _insideEmphasis said of it.
      this.line = 0;
      this.seen = 0;
      this.inside = false;
    }

    _ready() {
      // The last sentence end outside a code or interface block (an even number of ``` before it) and outside an
      // open bold or italic: normalize() strips the Markdown piece by piece, a cut asterisk would leak.
      let cut = 0, read = this.read;
      for (const stop of matchesFrom(STOP, this.buffer, this.read)) {
        const end = stop.index + stop[0].length;
        if (stop[0] === "```") {
          this.inBlock = !this.inBlock;
          read = end;
          continue;
        }
        read = stop.index;
        if (!this.inBlock && !this._insideEmphasis(end)) cut = end;
      }
      const [begun] = matchesFrom(STOP_BEGUN, this.buffer, read);
      this.read = begun ? begun.index : this.buffer.length;
      if (!cut) return [];
      const ready = this.buffer.slice(0, cut);
      this._hold(this.buffer.slice(cut));
      return this._emit(ready);
    }

    // True if the last line of the buffer up to `end` opens a bold or an italic and does not close it (it closes there).
    _insideEmphasis(end) {
      const lines = this.buffer.slice(this.seen, end).split(LINE_BREAK);
      const last = lines[lines.length - 1];
      this.seen = end;
      if (lines.length > 1) {
        this.line = end - last.length;
        this.inside = false;
      }
      // The line is read again only when a marker that can change the answer has come.
      if ((this.inside ? CLOSING_MARKER : ANY_MARKER).test(last)) {
        const text = this.buffer.slice(this.line, end).replace(STRONG, "$2");
        this.inside = EMPHASIS_OPEN.test(stripItalics(text));
        // All that was opened is closed: what follows is read on its own.
        if (!this.inside && !DOUBLE_MARKER.test(text)) this.line = end;
      }
      return this.inside;
    }

    _emit(raw) {
      const text = normalize(raw);
      if (!text) return [];
      const groups = this.released === 0 ? splitSegments(text) : splitSegments(text, SEGMENT_MAX);
      this.released += groups.length;
      return groups;
    }

    feed(delta) {
      if (typeof delta !== "string" || !delta) return [];
      this.buffer += delta;
      return this._ready();
    }

    finish() {
      const raw = this.buffer;
      this.buffer = "";
      return this._emit(raw);
    }
  }

  return {
    FIRST_MIN, FIRST_MAX, SEGMENT_MAX,
    stripInterfaceBlocks, normalize, spokenFr, sentences, splitSegments, StreamSegmenter,
    _cutLong: cutLong, _numberFr: numberFr,
  };
});
