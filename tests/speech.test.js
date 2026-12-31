// browser/speech.js: what is said, in which pieces. The same cases as SpeechTextTests in tests/test_voice.py.
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../browser/speech.js");

function released(chunks) {
  const segmenter = new S.StreamSegmenter();
  const pieces = chunks.flatMap((chunk) => segmenter.feed(chunk));
  return pieces.concat(segmenter.finish());
}

test("a sentence end inside a code block is not a cut", () => {
  const chunks = ["Voici :\n", "```python\n", 'print("Bonjour, je suis Kenobi.")\n', "```", "\nFin de l'exemple."];
  assert.deepEqual(released(chunks), ["Voici: Fin de l'exemple."]);
  const segmenter = new S.StreamSegmenter();
  // What comes before an open block is already said: only the block waits for its end.
  assert.deepEqual(segmenter.feed("Regarde ce code.\n```python\nx = 1. \n"), ["Regarde ce code."]);
  assert.deepEqual(segmenter.feed("```\nVoilà. "), ["Voilà."]);
});

test("a bold or italic is not cut in two", () => {
  for (const marker of ["**", "__", "*", "~~"]) {
    const pieces = released([`${marker}Attention. Il faut`, `${marker} lire la suite. Voilà la fin. `]);
    assert.deepEqual(pieces, ["Attention. Il faut lire la suite.", "Voilà la fin."], marker);
  }
  const segmenter = new S.StreamSegmenter();
  assert.deepEqual(segmenter.feed("Bonjour. **Attention. Il faut"), ["Bonjour."]);  // the sentence before is free
  assert.deepEqual(segmenter.feed("** lire. Fin. "), ["Attention. Il faut lire. Fin."]);
  // A bullet, a product and a snake_case name open nothing: said at once, nothing held back.
  for (const text of ["Un point. * Puce. Suite. ", "Prix 2*3. Puis 4 * 5. ", "snake_case_name. Fin. "]) {
    assert.ok(new S.StreamSegmenter().feed(text).length > 0, text);
  }
});

test("a delta may end anywhere", () => {
  // In the middle of a ```, between a full stop and the spaces after it, inside a bold: the same words are said.
  const text = 'Un exemple. \n```python\nprint("Salut. ")\n```\nIl dit « oui. » Puis **Attention. Lis** bien.\r\n'
    + "Un *mot. Deux* mots (fin.)  \n``` x. ``` Le _reste. Et_ voilà.";
  const said = "Un exemple. Il dit « oui. » Puis Attention. Lis bien. Un mot. Deux mots (fin. Le reste. Et voilà.";
  const inTwo = Array.from({ length: text.length + 1 }, (_, cut) => [text.slice(0, cut), text.slice(cut)]);
  for (const chunks of [[...text], ...inTwo]) {  // one character at a time, then in two
    // A ")" after the full stop stays only at the end of a piece.
    assert.equal(released(chunks).join(" ").replace(")", ""), said, JSON.stringify(chunks[0]));
  }
});

test("a block or a bold never closed is not read again at each delta", () => {
  // Reading them from their start at each delta took from seconds to minutes: the voice, and the page, stood still.
  for (const [opening, sentence, length] of [["```python\n", "# a. b. c. \n", 51200], ["**Attention. ", "Il faut lire. ", 12800]]) {
    const text = opening + sentence.repeat(length / sentence.length);
    const segmenter = new S.StreamSegmenter();
    const begin = process.cpuUsage();
    for (let index = 0; index < text.length; index += 8) assert.deepEqual(segmenter.feed(text.slice(index, index + 8)), []);
    const { user, system } = process.cpuUsage(begin);
    assert.ok(user + system < 1e6, `${opening.trim()}: ${(user + system) / 1000} ms`);
  }
});

test("a number with separators is read as one", () => {
  const cases = [
    ["2 500 euros", "deux mille cinq cents euros"], ["1 000 lignes", "mille lignes"],
    ["999 999 grains", "neuf cent nonante-neuf mille neuf cent nonante-neuf grains"],
    ["1'000", "mille"], ["1’000", "mille"], ["1\u00a0000", "mille"], ["12\u202f345", "douze mille trois cent quarante-cinq"],
    ["1 000 000", "1 000 000"], ["1000000", "1000000"], ["12 3456", "douze trois mille quatre cent cinquante-six"],
  ];
  for (const [text, spoken] of cases) assert.equal(S.spokenFr(text), spoken, text);
});

test("decimals say virgule and chains say each part", () => {
  const cases = [
    ["0,5 seconde", "zéro virgule cinq seconde"], ["0,05", "zéro virgule zéro cinq"], ["3.14", "trois virgule quatorze"],
    ["3.14159", "trois virgule un quatre un cinq neuf"], ["2 500,50 €", "deux mille cinq cents virgule cinquante €"],
    ["1,0", "un virgule zéro"], ["12.05.2026", "douze point cinq point deux mille vingt-six"],
    ["192.168.1.1", "cent nonante-deux point cent soixante-huit point un point un"],
    ["1,2,3", "un virgule deux virgule trois"], ["Fin 5.", "Fin cinq."], ["5, 6", "cinq, six"],
  ];
  for (const [text, spoken] of cases) assert.equal(S.spokenFr(text), spoken, text);
});

test("cents take an s only when the number ends there", () => {
  const cases = [
    [200, "deux cents"], [300, "trois cents"], [100, "cent"], [201, "deux cent un"], [1200, "mille deux cents"],
    [200000, "deux cent mille"], [201000, "deux cent un mille"],
    [999999, "neuf cent nonante-neuf mille neuf cent nonante-neuf"], [80, "huitante"],
  ];
  for (const [n, spoken] of cases) assert.equal(S.spokenFr(String(n)), spoken, String(n));
  assert.equal(S.spokenFr("200 élèves"), "deux cents élèves");
});

test("hours and minutes are feminine", () => {
  const cases = [
    ["à 21 h", "à vingt et une heures"], ["1h", "une heure"], ["31 h 01", "trente et une heures une"],
    ["14h21", "quatorze heures vingt et une"], ["11 h 11", "onze heures onze"],
    ["91 h 71", "nonante et une heures septante et une"], ["14h30", "quatorze heures trente"],
  ];
  for (const [text, spoken] of cases) assert.equal(S.spokenFr(text), spoken, text);
});

test("an hour is not cut between two pieces", () => {
  for (const hour of ["10 h30", "10 h 30", "10h 30"]) {
    const parts = S._cutLong("x".repeat(47) + ` ${hour} suite.`, 50);
    assert.deepEqual(parts, ["x".repeat(47), `${hour} suite.`], hour);
    assert.equal(S.spokenFr(parts[1]), "dix heures trente suite.");
  }
  assert.deepEqual(S._cutLong("a b  c", 1), ["a", "b", "c"]);
});
