// browser/speech.js: what is said, in which pieces. The same cases as SpeechTextTests in tests/test_voice.py.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const S = require("../browser/speech.js");

function released(chunks) {
  const segmenter = new S.StreamSegmenter();
  const pieces = chunks.flatMap((chunk) => segmenter.feed(chunk));
  return pieces.concat(segmenter.finish());
}

// Processor time of work() in seconds, which a busy computer does not change much.
function cpuSeconds(work) {
  const begin = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(begin);
  return (user + system) / 1e6;
}

test("no script of the page has a lookbehind, which Safari before 16.4 refuses with the whole file", () => {
  const root = path.join(__dirname, "..");
  for (const folder of ["", "browser", "account"]) {
    for (const name of fs.readdirSync(path.join(root, folder)).filter((item) => item.endsWith(".js"))) {
      assert.doesNotMatch(fs.readFileSync(path.join(root, folder, name), "utf-8"), /\(\?<[=!]/, path.join(folder, name));
    }
  }
  // Two matches side by side: what one needs before it is the end of the other.
  assert.equal(S.normalize("a, b, etc.etc. et xetc."), "a, b, et cetera.et cetera. et xetc.");
  assert.equal(S.normalize("*a* *b* _c_,_d_ 𝒜*e*"), "a b c,d 𝒜*e*");
  assert.equal(S.spokenFr("1h 2h30,3h x4h 1,2 3 é5 𝒜6"), "une heure deux heures trente,trois heures x4h un virgule deux trois é5 𝒜6");
});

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
    const spent = cpuSeconds(() => {
      for (let index = 0; index < text.length; index += 8) assert.deepEqual(segmenter.feed(text.slice(index, index + 8)), []);
    });
    assert.ok(spent < 1, `${opening.trim()}: ${spent} s`);
  }
});

test("a line full of asterisks or spaces is cleaned in a time that follows its length", () => {
  const cases = [["*a ".repeat(60000), "*a ".repeat(60000).trim()], ["Un" + " ".repeat(24000) + "mot", "Un mot"],
    [" ".repeat(60000) + "x", "x"], ["*a ".repeat(60000) + "b*", "a " + "*a ".repeat(59999) + "b"]];
  for (const [text, said] of cases) {
    let result = "";
    const spent = cpuSeconds(() => { result = S.normalize(text); });
    assert.ok(spent < 1, `${JSON.stringify(text.slice(0, 6))}: ${spent} s`);
    assert.ok(result === said, JSON.stringify(result.slice(0, 60)));
  }
  assert.equal(S.normalize("Ça  coûte 5 \u00a0 €  ,\tsoit  50 \u202f %  !  A  ->  B 😀 . . "),
    "Ça coûte 5 euros, soit 50 pour cent! A, B.");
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

test("a long timetable is cut in a time that follows its length", () => {
  const text = "10 h 30 ".repeat(25000);
  let segments = [];
  const spent = cpuSeconds(() => { segments = S.splitSegments(text); });
  assert.ok(spent < 1, `${spent} s`);
  assert.equal(segments.join(" "), text.trim());
  assert.ok(segments.every((segment) => segment.startsWith("10 h") && segment.endsWith("h 30")));  // no hour is cut
});
