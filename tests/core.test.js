const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const C = require("../core.js");

// A hand-written demonstration state: its own course (6 modules, 18 lessons) and sessions, not the plan that ships
// with the app. The plan itself is read from data/default-state.json, further down.
const state = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/demo-state.json"), "utf8"));
const course = C.getCourse(state);
const shipped = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/default-state.json"), "utf8"));

test("plural keeps the singular up to one, as French does", () => {
  assert.equal(C.plural(0, "leçon"), "0 leçon");
  assert.equal(C.plural(1, "leçon"), "1 leçon");
  assert.equal(C.plural(2, "leçon"), "2 leçons");
  assert.equal(C.plural(1500, "ligne", "1 500"), "1 500 lignes", "the number is shown as given");
  assert.equal(C.plural(1, "modèle", "un"), "un modèle");
});

test("a caught error shows the application's own French, never what the browser says", () => {
  const warned = [];
  const original = console.warn;
  console.warn = (...args) => warned.push(args.join(" "));
  try {
    class SettingsError extends Error { constructor(message) { super(message); this.name = "SettingsError"; } }
    assert.equal(C.userMessage(new Error("Disque plein.")), "Disque plein.", "an Error written in French stays");
    assert.equal(C.userMessage(new SettingsError("Choisis un fournisseur.")), "Choisis un fournisseur.");
    assert.equal(C.userMessage(new TypeError("Failed to fetch")), C.ERROR_TEXT.noAnswer, "Chrome");
    assert.equal(C.userMessage(new TypeError("NetworkError when attempting to fetch resource.")), C.ERROR_TEXT.noAnswer, "Firefox");
    assert.equal(C.userMessage(new TypeError("Load failed")), C.ERROR_TEXT.noAnswer, "Safari");
    assert.equal(C.userMessage(new TypeError("Cannot read properties of undefined (reading 'x')")), C.ERROR_TEXT.unexpected, "a bug is not a network failure");
    assert.equal(C.userMessage(new SyntaxError('Unexpected token "secret" in JSON')), C.ERROR_TEXT.unexpected);
    assert.equal(C.userMessage(new DOMException("The request is not allowed", "NotAllowedError")), C.ERROR_TEXT.unexpected);
    assert.equal(C.userMessage(new DOMException("Copie", "NotAllowedError"), "Copie refusée."), "Copie refusée.", "a context can give its own sentence");
    assert.equal(C.userMessage(undefined), C.ERROR_TEXT.unexpected);
    assert.equal(C.userMessage(new Error("  ")), C.ERROR_TEXT.unexpected, "an empty message says nothing");
    assert.ok(warned.some((line) => line.includes("Failed to fetch")), "the detail of a network failure is kept in the console");
    assert.ok(!warned.some((line) => line.includes("secret")), "the text of a SyntaxError is not logged");
  } finally {
    console.warn = original;
  }
  for (const text of Object.values(C.ERROR_TEXT)) assert.doesNotMatch(text, /HTTP|fetch|\d{3}/, "no technical word in the sentences");
});

test("an answer without a message of its own gives a sentence, not its status code", () => {
  const warned = [];
  const original = console.warn;
  console.warn = (...args) => warned.push(args.join(" "));
  try {
    assert.equal(C.httpError({ status: 502 }, {}).message, C.ERROR_TEXT.http);
    assert.equal(C.httpError({ status: 500 }, { error: "" }).message, C.ERROR_TEXT.http);
    assert.equal(C.httpError({ status: 500 }, { error: { message: "x" } }).message, C.ERROR_TEXT.http, "an object is not a sentence");
    assert.deepEqual(warned, ["Kenobi : réponse HTTP 502", "Kenobi : réponse HTTP 500", "Kenobi : réponse HTTP 500"]);
    warned.length = 0;
    assert.equal(C.httpError({ status: 409 }, { error: "L’état a changé ailleurs." }).message, "L’état a changé ailleurs.");
    assert.equal(C.httpError({ status: 500 }, undefined).message, C.ERROR_TEXT.http);
    assert.deepEqual(warned, ["Kenobi : réponse HTTP 500"], "a sentence of the server needs nothing in the console");
  } finally {
    console.warn = original;
  }
});

test("a new session is a « séance » for the learner: its summary and its error say so", () => {
  const created = C.createSession(course, "functions-write", new Date("2026-12-04T10:00:00Z"), "s-1");
  assert.equal(created.summary, `Séance consacrée à « ${created.title} ».`);
  assert.throws(() => C.createSession({ id: "vide", modules: [], sessions: [] }, "x"), { message: "Aucune leçon disponible pour cette séance." });
});

test("demo course exposes its linear progress and current lesson", () => {
  const progress = C.getProgress(course);
  assert.equal(progress.total, 18);
  assert.equal(progress.done, 6);
  assert.equal(progress.percent, 33);
  assert.equal(progress.current.id, "functions-write");
  assert.equal(progress.current.moduleTitle, "Construire avec des fonctions");
});

test("each shipped course starts at its first lesson, with no progress", () => {
  assert.ok(shipped.courses.length >= 3);
  for (const shippedCourse of shipped.courses) {
    const lessons = C.getLessons(shippedCourse);
    const progress = C.getProgress(shippedCourse);
    assert.ok(lessons.length > 0, shippedCourse.id);
    assert.equal(progress.total, lessons.length, shippedCourse.id);
    assert.equal(progress.done, 0, shippedCourse.id);
    assert.equal(progress.percent, 0, shippedCourse.id);
    assert.equal(progress.current.id, lessons[0].id, shippedCourse.id);
    assert.equal(new Set(lessons.map((lesson) => lesson.id)).size, lessons.length, `${shippedCourse.id}: unique lesson ids`);
  }
});

test("validating the lessons of the shipped plan walks through it in order", () => {
  const plan = structuredClone(C.getCourse(shipped, "python"));
  const lessons = C.getLessons(plan);
  lessons.forEach((lesson, index) => {
    assert.equal(C.getProgress(plan).current.id, lesson.id);
    const result = C.completeLesson(plan, { lessonId: lesson.id });
    assert.equal(result.validated, true);
    assert.equal(C.getProgress(plan).done, index + 1);
    assert.equal(result.next?.id ?? null, lessons[index + 1]?.id ?? null);
  });
  const end = C.getProgress(plan);
  assert.equal(end.percent, 100);
  assert.equal(end.current, null);
});

test("markdown separates prose and fenced code without losing content", () => {
  const seen = [];
  const html = C.renderMarkdown("Voici un exemple :\n\n```python\nprint('bonjour')\n```\n\nÀ toi de jouer.", {
    code: (content, language) => { seen.push([content, language]); return "<pre>code</pre>"; }
  });
  assert.deepEqual(seen, [["print('bonjour')", "python"]]);
  assert.equal(html, "<p>Voici un exemple :</p><pre>code</pre><p>À toi de jouer.</p>");
});

test("Python highlighting escapes markup and classifies useful tokens", () => {
  const html = C.highlightCode("def test():\n    return '<script>' # comment", "python");
  assert.match(html, /token-keyword/);
  assert.match(html, /token-string/);
  assert.match(html, /token-comment/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test("inline message text escapes HTML and keeps inline code", () => {
  const html = C.renderMarkdown("Utilise `print` et pas <b>ceci</b>.");
  assert.match(html, /<code>print<\/code>/);
  assert.match(html, /&lt;b&gt;/);
  assert.doesNotMatch(html, /<b>/);
});

test("markdown renders emphasis, lists and headings without trusting HTML", () => {
  const html = C.renderMarkdown("### Bilan\n\n**Objectif :** écrire `aire_rectangle`.\n\n- un\n- deux\n\n1. prédire\n2. lancer\n\n<img src=x onerror=alert(1)>");
  assert.match(html, /<h4>Bilan<\/h4>/);
  assert.match(html, /<strong>Objectif :<\/strong>/);
  assert.match(html, /<code>aire_rectangle<\/code>/);
  assert.match(html, /<ul><li>un<\/li><li>deux<\/li><\/ul>/);
  assert.match(html, /<ol><li>prédire<\/li><li>lancer<\/li><\/ol>/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test("a title keeps the hash glued to its last word, and drops a closing sequence", () => {
  assert.equal(C.renderMarkdown("# Le langage C#"), "<h3>Le langage C#</h3>");
  assert.equal(C.renderMarkdown("### F# et C# ###"), "<h4>F# et C#</h4>");
  assert.equal(C.renderMarkdown("## Titre ##"), "<h3>Titre</h3>");
  assert.equal(C.renderMarkdown("## Titre#"), "<h3>Titre#</h3>");
  assert.equal(C.renderMarkdown("#Pas un titre"), "<p>#Pas un titre</p>");
});

test("a quote holds paragraphs, lists, code and other quotes, and ends with its marks", () => {
  assert.equal(C.renderMarkdown("Avant\n> a\n> b\n> > c\n> d\nAprès"),
    "<p>Avant</p><blockquote><p>a<br>b</p><blockquote><p>c</p></blockquote><p>d</p></blockquote><p>Après</p>");
  assert.equal(C.renderMarkdown(">a\n\n> b"), "<blockquote><p>a</p></blockquote><blockquote><p>b</p></blockquote>");
  assert.equal(C.renderMarkdown("> - un\n>   suite\n> - deux\n- trois"), "<blockquote><ul><li>un<br>suite</li><li>deux</li></ul></blockquote><ul><li>trois</li></ul>");
  assert.equal(C.renderMarkdown("> | a | b |\n> |---|---|\n> | 1 | 2 |\n| 3 | 4 |").match(/<tr>/g).length, 2, "the table ends with the quote");
  const code = (source) => {
    const seen = [];
    return [C.renderMarkdown(source, { code: (content) => { seen.push(content); return "<pre></pre>"; } }), ...seen];
  };
  assert.deepEqual(code("> ```\n> > 1\n> ```\n> fin"), ["<blockquote><pre></pre><p>fin</p></blockquote>", "> 1"], "a mark inside the code is code");
  assert.deepEqual(code("> ```\n> x = 1\nFin"), ["<blockquote><pre></pre></blockquote><p>Fin</p>", "x = 1"], "code never closed stops with the quote");
  assert.deepEqual(code("```\n> x\n```"), ["<pre></pre>", "> x"]);
});

test("quotes nest a few levels at most: what is quoted deeper stays readable, in one pass", () => {
  const nested = (levels, inside) => "<blockquote>".repeat(levels) + inside + "</blockquote>".repeat(levels);
  assert.equal(C.renderMarkdown(">".repeat(6) + " Bonjour"), nested(6, "<p>Bonjour</p>"));
  assert.equal(C.renderMarkdown(">".repeat(7) + " a\n" + ">".repeat(9) + " b\n> c"), "<blockquote>" + nested(5, "<p>a</p><p>b</p>") + "<p>c</p></blockquote>");
  assert.equal(C.renderMarkdown(["```", "x = 1", "```", "- un", "- deux"].map((line) => ">".repeat(40) + line).join("\n"), { code: (content) => `<pre>${content}</pre>` }),
    nested(6, "<pre>x = 1</pre><ul><li>un</li><li>deux</li></ul>"));
  // A line of marks, or many deep lines: neither the call stack nor the memory pays for the depth.
  assert.equal(C.renderMarkdown(">".repeat(200000) + "Bonjour"), nested(6, "<p>Bonjour</p>"));
  assert.equal(C.renderMarkdown("> ".repeat(100000) + "Bonjour"), nested(6, "<p>Bonjour</p>"));
  const start = Date.now();
  assert.equal(C.renderMarkdown(Array(200).fill("> ".repeat(5000) + "x").join("\n")), nested(6, `<p>${Array(200).fill("x").join("<br>")}</p>`));
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});

test("no line and no table makes the rendering explode", () => {
  const many = 100000;
  const spaces = " ".repeat(many);
  const start = Date.now();
  assert.equal(C.renderMarkdown("[".repeat(many)), `<p>${"[".repeat(many)}</p>`);
  assert.equal(C.renderMarkdown("[a](https://b".repeat(10000)), `<p>${"[a](https://b".repeat(10000)}</p>`);
  assert.equal(C.renderMarkdown(`# a${spaces}b`), `<h3>a${spaces}b</h3>`);
  assert.equal(C.renderMarkdown(`|\n${spaces}x`), `<p>|<br>${spaces}x</p>`);
  assert.equal(C.renderMarkdown(`|\n--${spaces}x`), `<p>|<br>--${spaces}x</p>`);
  assert.equal(C.renderMarkdown(`\`\`\`\n\na${"\n".repeat(many)}b\n\n\`\`\``, { code: (content) => content }), `a${"\n".repeat(many)}b`);
  // A wide head over short rows: one empty cell stands for all those that are missing.
  const wide = C.renderMarkdown(`${"|a".repeat(5000)}|\n|--|\n${"|1|2|\n".repeat(5000)}`);
  assert.ok(wide.length < 1000000, `${wide.length} characters`);
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
  assert.match(C.renderMarkdown("| a | b | c |\n|---|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |"),
    /<tbody><tr><td>1<\/td><td colspan="2"><\/td><\/tr><tr><td>1<\/td><td>2<\/td><td>3<\/td><\/tr><\/tbody>/);
});

test("emphasis never reaches the address of a link", () => {
  const html = C.renderMarkdown("[lien](https://a.com/__init__.py) et __init__ puis [**gras**](https://a.com/_x_/y_z_) ou [`code`](https://a.com/*a*b*)");
  assert.match(html, /<a href="https:\/\/a\.com\/__init__\.py" target="_blank" rel="noopener noreferrer">lien<\/a> et <strong>init<\/strong>/);
  assert.match(html, /<a href="https:\/\/a\.com\/_x_\/y_z_" [^>]*><strong>gras<\/strong><\/a>/);
  assert.match(html, /<a href="https:\/\/a\.com\/\*a\*b\*" [^>]*><code>code<\/code><\/a>/);
  assert.doesNotMatch(html, /href="[^"]*<(?:strong|em)/);
  assert.match(C.renderMarkdown("[a & b](https://a.com/?x=1&y=\"2\")"), /<a href="https:\/\/a\.com\/\?x=1&amp;y=&quot;2&quot;"/);
  // A bracket opened before the link is not part of its text; an address may hold brackets.
  assert.match(C.renderMarkdown("[voir [ici](https://a.com/?x[]=1&y[0]=2)"), /^<p>\[voir <a href="https:\/\/a\.com\/\?x\[\]=1&amp;y\[0\]=2" [^>]*>ici<\/a><\/p>$/);
});

test("markdown keeps snake_case identifiers and sends fences to the code renderer", () => {
  const seen = [];
  const html = C.renderMarkdown("La fonction aire_rectangle_total marche.\n\n```text\n12\n```", {
    code: (content, language) => { seen.push([content, language]); return "<div>code</div>"; }
  });
  assert.doesNotMatch(html, /<em>/);
  assert.deepEqual(seen, [["12", "text"]]);
  assert.equal(C.languageLabel("text"), "Sortie");
  assert.equal(C.languageLabel(""), "Code");
  assert.ok(C.isOutputLanguage("text"));
});

test("tutor roles are recognised whatever the stored name", () => {
  assert.equal(C.normalizeRole("assistant"), "tutor");
  assert.equal(C.normalizeRole("tutor"), "tutor");
  assert.equal(C.normalizeRole("user"), "user");
});

test("Kenobi blocks are extracted, parsed and hidden from the visible text", () => {
  const reply = "On démarre.\n\n```kenobi-lecon\nobjectif: Distinguer print et return\ncritère: Prédire la sortie\ncritere: Écrire une fonction qui renvoie\n```";
  const result = C.extractKenobiBlocks(reply);
  assert.equal(result.text, "On démarre.");
  assert.equal(result.pending, false);
  assert.equal(result.blocks[0].type, "lecon");
  assert.equal(result.blocks[0].fields.objectif, "Distinguer print et return");
  assert.deepEqual(result.blocks[0].fields.critere, ["Prédire la sortie", "Écrire une fonction qui renvoie"]);

  const streaming = C.extractKenobiBlocks("Bilan prêt.\n\n```kenobi-bilan\nstatut: acq");
  assert.equal(streaming.text, "Bilan prêt.");
  assert.equal(streaming.pending, true);
  assert.equal(streaming.blocks.length, 0);
});

test("block fields accept accents, aliases and list continuation", () => {
  const fields = C.parseBlockFields("statut: acquise\nÀ revoir: portée des variables\nacquis:\n- écrit une boucle for\n- lit une erreur\nprochaine étape: module 1\nrésumé: séance courte");
  assert.equal(fields.statut, "acquise");
  assert.deepEqual(fields.a_revoir, ["portée des variables"]);
  assert.deepEqual(fields.acquis, ["écrit une boucle for", "lit une erreur"]);
  assert.equal(fields.prochaine_etape, "module 1");
  assert.equal(fields.resume, "séance courte");
  assert.ok(C.isValidatedStatus("acquise"));
  assert.ok(!C.isValidatedStatus("a-consolider"));
});

test("a bullet of an open list stays an item even when it holds a colon", () => {
  const fields = C.parseBlockFields("objectif: Lire une liste\nacquis:\n- Boucle for : itérer sur une liste\n- Lecture d'une erreur\n* Écrire une fonction\nà revoir:\n- Portée : locale ou globale\nrésumé: séance courte");
  assert.equal(fields.objectif, "Lire une liste");
  assert.deepEqual(fields.acquis, ["Boucle for : itérer sur une liste", "Lecture d'une erreur", "Écrire une fonction"]);
  assert.deepEqual(fields.a_revoir, ["Portée : locale ou globale"]);
  assert.equal(fields.resume, "séance courte");
  assert.equal(fields.boucle_for, undefined);
  const quiz = C.parseBlockFields("choix:\n- A : une liste\n- B : un dictionnaire\nréponse: 2");
  assert.deepEqual(quiz.choix, ["A : une liste", "B : un dictionnaire"]);
  assert.equal(quiz.reponse, "2");
  // A bullet that names another field of the block still starts that field.
  const bulleted = C.parseBlockFields("- statut: acquise\n- acquis: écrit une boucle\n- à revoir: portée\n- résumé: bien");
  assert.deepEqual(bulleted, { statut: "acquise", acquis: ["écrit une boucle"], a_revoir: ["portée"], resume: "bien" });
});

test("a validated bilan closes the lesson, moves on and files its notions without moving them the wrong way", () => {
  const clone = structuredClone(course);
  const session = C.createSession(clone, "functions-write", new Date("2026-11-08T10:00:00"), "session-bilan");
  clone.sessions.push(session);
  const now = new Date("2026-11-08T11:00:00");
  const result = C.applyBilan(clone, session, {
    statut: "acquise",
    acquis: ["écrit une fonction qui renvoie une valeur", "utiliser une boucle FOR sur une liste"],
    a_revoir: ["différence print / return", "condition d’arrêt d’une boucle while"],
    revision: ["différence print / return | J+7"],
    prochaine_etape: "Leçon suivante",
    resume: "Fonction écrite seul."
  }, { validate: true, now });
  assert.equal(result.validated, true);
  assert.equal(C.getLesson(clone, "functions-write").status, "done");
  assert.notEqual(result.next.id, "functions-write");
  assert.equal(session.status, "completed");
  assert.equal(session.summary, "Fonction écrite seul.");
  const noted = { updatedAt: "2026-11-08", lessonId: "functions-write" };
  assert.deepEqual(clone.memory.skills.slice(0, 4), [
    { name: "condition d’arrêt d’une boucle while", level: "difficulte", note: "deux boucles infinies de suite", ...noted },
    { name: "différence print / return", level: "fragile", ...noted },
    { name: "utiliser une boucle FOR sur une liste", level: "solide", ...noted },
    { name: "écrit une fonction qui renvoie une valeur", level: "acquis", ...noted }
  ], "« acquis » never lowers a solid notion, « à revoir » never hides a difficulty; one line per notion");
  assert.equal(clone.memory.skills.length, 8);
  for (const gone of ["acquired", "toReview", "reviews"]) assert.equal(clone.memory[gone], undefined, "no spaced review any more");
  assert.equal(clone.memory.nextFocus, "Leçon suivante");
  assert.equal(clone.memory.lastSessionId, "session-bilan");
});

test("a level is read whatever its wording, and a line of Kenobi gives a notion, its level and what showed it", () => {
  const levels = [["solide", "solide"], ["Nickel", "solide"], ["maîtrisée", "solide"], ["acquis", "acquis"], ["Acquise", "acquis"],
    ["fragile", "fragile"], ["à revoir", "fragile"], ["a_revoir", "fragile"], ["incertaine", "fragile"], ["difficulté", "difficulte"],
    ["en difficulté", "difficulte"], ["difficile", "difficulte"], ["bloqué", "difficulte"], ["excellent", null], ["", null], [null, null]];
  for (const [text, level] of levels) assert.equal(C.skillLevelOf(text), level, String(text));
  assert.deepEqual(C.parseSkillLine("boucle while | fragile | oublie le compteur"), { name: "boucle while", level: "fragile", note: "oublie le compteur" });
  assert.deepEqual(C.parseSkillLine(" f-strings |Solide"), { name: "f-strings", level: "solide", note: "" });
  assert.deepEqual(C.parseSkillLine("range | acquis | 2 essais | sans aide"), { name: "range", level: "acquis", note: "2 essais | sans aide" });
  for (const line of ["range | niveau inconnu", " | acquis", "pas de barre", "", null]) assert.equal(C.parseSkillLine(line), null, String(line));
});

test("a notion keeps one line, the newest first; « stronger » never lowers it and « weaker » never raises it", () => {
  const memory = {};
  assert.equal(C.upsertSkill(memory, { name: "  ", level: "acquis" }), null);
  assert.equal(C.upsertSkill(memory, { name: "x", level: "excellent" }), null);
  C.upsertSkill(memory, { name: "Boucle  for", level: "fragile", note: "oublie range" }, { today: "2026-11-01" });
  C.upsertSkill(memory, { name: "affectation", level: "acquis" }, { today: "2026-11-02" });
  assert.deepEqual(memory.skills.map((skill) => skill.name), ["affectation", "Boucle for"]);
  C.upsertSkill(memory, { name: "boucle FOR", level: "fragile" }, { today: "2026-11-03" });
  assert.deepEqual(memory.skills[0], { name: "boucle FOR", level: "fragile", note: "oublie range", updatedAt: "2026-11-03" }, "the note stays with its level");
  C.upsertSkill(memory, { name: "boucle for", level: "acquis" }, { today: "2026-11-04" });
  assert.deepEqual(memory.skills[0], { name: "boucle for", level: "acquis", updatedAt: "2026-11-04" }, "Kenobi's reading sets the level, the old note goes");
  C.upsertSkill(memory, { name: "boucle for", level: "fragile" }, { keep: "stronger" });
  assert.deepEqual(memory.skills[0], { name: "boucle for", level: "acquis", updatedAt: "2026-11-04" }, "no day given: the last one stays");
  C.upsertSkill(memory, { name: "boucle for", level: "solide" }, { keep: "weaker" });
  assert.equal(memory.skills[0].level, "acquis");
  C.upsertSkill(memory, { name: "boucle for", level: "solide" }, { keep: "stronger" });
  assert.equal(memory.skills[0].level, "solide");
  assert.equal(memory.skills.length, 2);
  C.upsertSkill(memory, { name: "affectation", level: "acquis" }, { today: "2026-11-05", lessonId: "variables" });
  C.upsertSkill(memory, { name: "Affectation", level: "solide" }, { today: "2026-11-06" });
  assert.deepEqual(memory.skills[0], { name: "Affectation", level: "solide", updatedAt: "2026-11-06", lessonId: "variables" }, "no lesson given: the last one stays");
  C.upsertSkill(memory, { name: "affectation", level: "solide" }, { lessonId: "boucles" });
  assert.equal(memory.skills[0].lessonId, "boucles");
  assert.ok(C.sameItem("Condition d’arrêt", " condition  d’ARRET "), "a notion is the same whatever the case, the accents or the spaces");
  assert.ok(!C.sameItem("print", "print()"));

  const full = { skills: Array.from({ length: 200 }, (_, index) => ({ name: `n${index}`, level: index === 199 ? "fragile" : "acquis" })) };
  C.upsertSkill(full, { name: "nouvelle", level: "fragile" });
  assert.equal(full.skills.length, 200);
  assert.equal(full.skills[0].name, "nouvelle");
  assert.ok(full.skills.some((skill) => skill.name === "n199"), "a fragile notion is kept");
  assert.ok(!full.skills.some((skill) => skill.name === "n198"), "the oldest acquired one goes");
  // Nothing acquired to give up: a fragile notion goes before one in difficulty, however old that one is.
  const weak = { skills: Array.from({ length: 200 }, (_, index) => ({ name: `n${index}`, level: index % 2 ? "difficulte" : "fragile" })) };
  C.upsertSkill(weak, { name: "nouvelle", level: "difficulte" });
  assert.equal(weak.skills.length, 200);
  assert.deepEqual(["n199", "n198", "n196"].map((name) => weak.skills.some((skill) => skill.name === name)), [true, false, true]);
});

test("what gave trouble during a lesson makes the notion fragile, and never hides a deeper trouble", () => {
  const memory = { skills: [{ name: "Boucle while", level: "difficulte", note: "boucle infinie" }, { name: "print", level: "solide" }] };
  const noted = C.noteDifficulties(memory, { difficulte: ["boucle while | oublie le compteur", "print | a écrit Print()", " | rien", "range"] },
    { today: "2026-11-09", lessonId: "loops" });
  assert.equal(noted.length, 3);
  assert.deepEqual(memory.skills, [
    { name: "range", level: "fragile", updatedAt: "2026-11-09", lessonId: "loops" },
    { name: "print", level: "fragile", note: "a écrit Print()", updatedAt: "2026-11-09", lessonId: "loops" },
    { name: "boucle while", level: "difficulte", note: "oublie le compteur", updatedAt: "2026-11-09", lessonId: "loops" }
  ]);
  assert.deepEqual(C.noteDifficulties(memory, {}), []);
  assert.deepEqual(C.noteDifficulties(memory, null), []);
  assert.deepEqual(C.weakSkills(memory).map((skill) => skill.name), ["boucle while", "range", "print"], "the ones in difficulty first");
  assert.deepEqual(C.weakSkills(memory, 1).map((skill) => skill.name), ["boucle while"]);
  assert.deepEqual(C.weakSkills({}), []);
  assert.deepEqual(C.weakSkills({ skills: [{ name: "a", level: "solide" }] }), []);
});

test("the journal keeps one line per validated lesson, the latest", () => {
  const clone = structuredClone(course);
  const session = C.createSession(clone, "functions-write", new Date("2026-11-08T10:00:00"), "session-journal");
  clone.sessions.push(session);
  const first = C.recordJournal(clone, session, { now: new Date("2026-11-08T11:00:00") });
  assert.deepEqual(first, { id: "functions-write", title: "Écrire une fonction", date: "2026-11-08" }, "the summary a session starts with says nothing");
  session.summary = "Fonction écrite seul, du premier coup.";
  C.recordJournal(clone, session, { now: new Date("2026-11-10T09:00:00") });
  assert.deepEqual(clone.memory.journal, [
    { id: "loops", title: "Boucles for et while", date: "2026-10-31", note: "Les boucles for sont comprises sur des listes simples." },
    { id: "functions-write", title: "Écrire une fonction", date: "2026-11-10", note: "Fonction écrite seul, du premier coup." }
  ]);
  clone.memory.journal = Array.from({ length: 120 }, (_, index) => ({ id: `l${index}`, title: `Leçon ${index}`, date: "2026-10-01" }));
  C.recordJournal(clone, session, { now: new Date("2026-11-10T09:00:00") });
  assert.equal(clone.memory.journal.length, 120);
  assert.deepEqual([clone.memory.journal[0].id, clone.memory.journal.at(-1).id], ["l1", "functions-write"]);
});

test("Kenobi's reading of a validated lesson sets the levels, rewrites the profile and notes the lesson in the journal", () => {
  const clone = structuredClone(course);
  const session = clone.sessions.find((item) => item.id === "session-loops-2");
  const reply = "```kenobi-memoire\n"
    + "journal: Deux boucles écrites seul ; la condition d'arrêt a encore coincé une fois.\n"
    + "profil: Avance mieux par petits pas.\n"
    + "profil: Relit son code avant de le lancer.\n"
    + "oublier: Définition et appel d’une fonction\n"
    + "competence: Condition d’arrêt d’une boucle while | fragile | s'est arrêté seul la deuxième fois\n"
    + "compétence: utiliser une boucle for sur une liste | Solide\n"
    + "competence: range | niveau inconnu\n"
    + "competence: définir et appeler une fonction | acquis | deux appels justes\n"
    + "retenir: aime les exemples de jeux\n"
    + "prochaine étape: Écrire une fonction qui renvoie une valeur.\n```";
  const fields = C.extractKenobiBlocks(reply).blocks[0].fields;
  const done = C.applyMemoryUpdate(clone, session, fields, { now: new Date("2026-11-12T10:00:00") });
  assert.deepEqual(done, { skills: 3, profile: true, journal: true });
  const memory = clone.memory;
  assert.deepEqual(memory.profile, ["Avance mieux par petits pas.", "Relit son code avant de le lancer."], "the profile is written again whole");
  const skill = (name) => memory.skills.find((item) => item.name === name);
  assert.deepEqual(skill("Condition d’arrêt d’une boucle while"),
    { name: "Condition d’arrêt d’une boucle while", level: "fragile", note: "s'est arrêté seul la deuxième fois", updatedAt: "2026-11-12", lessonId: "loops" },
    "Kenobi's level stands, higher or lower than before");
  assert.equal(skill("utiliser une boucle for sur une liste").level, "solide");
  assert.equal(skill("Définition et appel d’une fonction"), undefined, "merged into the new line");
  assert.equal(skill("définir et appeler une fonction").level, "acquis");
  assert.equal(memory.skills.length, 6);
  assert.deepEqual(memory.facts, ["aime les exemples de jeux"]);
  assert.equal(memory.journal[0].note, "Deux boucles écrites seul ; la condition d'arrêt a encore coincé une fois.");
  assert.equal(memory.nextFocus, "Écrire une fonction qui renvoie une valeur.");

  const many = C.applyMemoryUpdate(clone, session, { profil: Array.from({ length: 10 }, (_, index) => `constat ${index}`), competence: ["x | inconnu"] });
  assert.deepEqual(many, { skills: 0, profile: true, journal: false });
  assert.equal(memory.profile.length, 8);
  const other = C.createSession(clone, "functions-write", new Date("2026-11-12T10:00:00"), "session-other");
  assert.deepEqual(C.applyMemoryUpdate(clone, other, { resume: "Rien." }), { skills: 0, profile: false, journal: false }, "no journal line for a lesson not validated");
  assert.equal(memory.profile.length, 8, "a reading without profile keeps the one there is");
  assert.deepEqual(C.applyMemoryUpdate(clone, other, undefined), { skills: 0, profile: false, journal: false });
});

test("the digest of a validated lesson gives Kenobi what the interface counted", () => {
  const clone = structuredClone(course);
  const session = C.createSession(clone, "functions-write", new Date("2026-11-08T10:00:00"), "session-digest");
  const prompt = (id) => C.QUICK_ACTIONS.find((action) => action.id === id).prompt;
  const say = (id, content) => ({ id, role: "tutor", content });
  const ask = (id, content, extra = {}) => ({ id, role: "user", content, ...extra });
  session.messages = [
    say("t1", "Écris une fonction.\n\n```kenobi-exercice\nfichier: exercice.py\nattendu: 12\n```"),
    ask("u1", "[Exécution]", { run: { status: "error" } }),
    say("t2", "Pas encore.\n\n```kenobi-verdict\nrésultat: pas encore\n```"),
    ask("u2", prompt("hint")),
    say("t3", "Regarde le return."),
    ask("u3", "[Exécution]", { run: { status: "ok", attempt: 2 } }),
    say("t4", "Bravo.\n\n```kenobi-verdict\nrésultat: réussi\n```"),
    say("t5", "Qu'affiche ce code ?\n\n```python\n# 2 fois 6 ?\nprint(2 * 6)\n```\n\n```kenobi-qcm\nchoix: 26\nchoix: 12\nréponse: 2\n```"),
    ask("u4", "[QCM]", { qcm: { messageId: "t5", choice: "26", correct: false } }),
    say("t6", "Non.\n\n```kenobi-qcm\nquestion: Que renvoie f ?\nchoix: None\nchoix: 3\nréponse: 1\n```"),
    ask("u5", "[QCM]", { qcm: { messageId: "t6", choice: "None", correct: true } }),
    ask("u6", prompt("explain")), ask("u7", prompt("explain")), ask("u8", prompt("bilan"))
  ];
  const head = "[Interface — la leçon « Écrire une fonction » vient d'être validée. Voici ce que l'interface a compté pendant la séance.]";
  const tail = "Mets à jour la mémoire d'après cette leçon : un seul bloc kenobi-memoire.";
  assert.equal(C.lessonDigest(clone, session), [head,
    "- Consignes : 1, réussies : 1. Tentatives par consigne : 2.",
    "- Verdicts rendus : 1 réussi(s), 1 « pas encore », 0 « sortie juste ».",
    "- QCM : 2 réponses, 1 fausse (« Qu'affiche ce code ? » → a choisi « 26 »).",
    "- Aide demandée : 1 × « Un indice », 2 × « Explique autrement ».",
    "- Messages de l'apprenant : 8.", tail].join("\n"));
  // A reply cut on its way shows no verdict: it is not one that was given.
  const whole = C.lessonDigest(clone, session);
  const cut = { ...session, messages: [...session.messages, ask("u9", "[Exécution]", { run: { status: "ok" } }), { ...say("t7", "```kenobi-verdict\nrésultat: réussi\n```\nBra"), error: true, failure: "Coupée." }] };
  assert.equal(C.lessonDigest(clone, cut), whole.replace("l'apprenant : 8", "l'apprenant : 9"));
  session.messages = session.messages.slice(9, 11);
  assert.equal(C.lessonDigest(clone, session), [head, "- QCM : 1 réponse, toutes justes.", "- Aide demandée : aucune.",
    "- Messages de l'apprenant : 1.", tail].join("\n"));
  assert.equal(C.lessonDigest(clone, { lessonId: "inconnue", title: "Séance libre" }).split("\n")[0],
    "[Interface — la leçon « Séance libre » vient d'être validée. Voici ce que l'interface a compté pendant la séance.]");
});

test("the digest of a long session reads each message a few times, not once per reply", () => {
  const readsOf = (count) => {
    let reads = 0;
    const messages = Array.from({ length: count }, (_, index) => Object.defineProperty(
      index % 2 ? { role: "user", content: "[Exécution]", run: { status: "error" } } : { role: "tutor", content: "```kenobi-verdict\nrésultat: pas encore\n```" },
      "id", { enumerable: true, get() { reads += 1; return `m${index}`; } }
    ));
    assert.match(C.lessonDigest(course, { lessonId: "functions-write", messages }), new RegExp(`- Verdicts rendus : 0 réussi\\(s\\), ${count / 2 - 1} « pas encore »`));
    return reads / count;
  };
  const [short, long] = [readsOf(40), readsOf(400)];
  assert.ok(long <= short + 1, `${short} then ${long} reads of a message`);
});

test("the review lines of a bilan schedule nothing: what it calls fragile waits in the notions", () => {
  const clone = structuredClone(course);
  const now = new Date("2026-11-08T12:00:00");
  const session = C.createSession(clone, "functions-write", now, "s1");
  clone.sessions.push(session);
  C.applyBilan(clone, session, {
    statut: "acquise",
    a_revoir: ["point A"],
    revision: ["point A | J+1", "point B", "point C"],
    revu: ["point D | ok"]
  }, { validate: false, now });
  assert.equal(clone.memory.reviews, undefined);
  const names = clone.memory.skills.map((skill) => skill.name);
  assert.ok(names.includes("point A"));
  for (const name of ["point B", "point C", "point D"]) assert.ok(!names.includes(name), name);
  assert.deepEqual(C.weakSkills(clone.memory).map((skill) => skill.name),
    ["Condition d’arrêt d’une boucle while", "point A", "Différence entre print et return", "Définition et appel d’une fonction"]);
});

test("progress normalization keeps one current lesson, the first incomplete", () => {
  const clone = structuredClone(course);
  clone.modules[0].lessons[0].status = "todo";
  C.normalizeCourseProgress(clone);
  const lessons = C.getLessons(clone);
  assert.equal(lessons.filter((lesson) => lesson.status === "current").length, 1);
  assert.equal(lessons[0].status, "current");
  assert.equal(lessons[1].status, "done");
});

test("new sessions point to the requested lesson and contain no fake answer", () => {
  const now = new Date("2026-11-03T12:00:00Z");
  const session = C.createSession(course, "functions-write", now, "session-test");
  assert.equal(session.id, "session-test");
  assert.equal(session.lessonId, "functions-write");
  assert.equal(session.status, "active");
  assert.equal(session.startedAt, now.toISOString());
  assert.deepEqual(session.messages, []);
});

test("sessions opened in the same millisecond, lesson or review, each have their own identifier", () => {
  const now = new Date("2026-11-03T12:00:00Z");
  const open = [
    () => C.createSession(course, "functions-write", now),
    () => C.createRecallSession(course, { id: "recall-1", number: 1, items: ["a"] }, now)
  ];
  const ids = Array.from({ length: 100 }, (_, index) => open[index % 2]().id);
  assert.equal(new Set(ids).size, 100);
  for (const id of ids) assert.match(id, /^session-[A-Za-z0-9.:-]{16,100}$/, "an identifier the tutor accepts");
});

test("resume prefers the active session attached to the current lesson", () => {
  const session = C.getResumeSession(course, "functions-write");
  assert.equal(session.id, "session-functions-1");
});

const failingRun = {
  cmd: "cd ~/Kenobi/python/m0-types && python3 exercice.py",
  exit: 1,
  cwd: "~/Kenobi/python/m0-types",
  file: "exercice.py",
  source: "run",
  durationMs: 84,
  code: "nom = input()\nprint(nom.uper())\n",
  output: "Tom\nTraceback (most recent call last):\n  File \"~/Kenobi/python/m0-types/exercice.py\", line 2, in <module>\n    print(nom.uper())\n          ^^^^^^^^\nAttributeError: 'str' object has no attribute 'uper'. Did you mean: 'upper'?"
};

test("only Python commands are seen, and the REPL is told apart", () => {
  for (const command of ["python3 exercice.py", "cd ~/x && python3 a.py", "PYTHONPATH=. python -m pytest", "pip install rich", "./outil.py", "/usr/bin/python3.13 a.py"]) {
    assert.ok(C.isPythonCommand(command), command);
  }
  for (const command of ["python exercice.py", "py exercice.py", "C:\\Python313\\python.exe a.py", "cd ~\\Kenobi\\python\\x; python exercice.py"]) {
    assert.ok(C.isPythonCommand(command), command);
  }
  for (const command of ["ls -la", "cat .env", "git status", "nano exercice.py", "Get-ChildItem"]) {
    assert.ok(!C.isPythonCommand(command), command);
  }
  assert.ok(C.isReplCommand("python3"));
  assert.ok(C.isReplCommand("python3 -q"));
  assert.ok(!C.isReplCommand("python3 exercice.py"));
  assert.ok(!C.isReplCommand("python3 -c 'print(1)'"));
});

test("tracebacks give the error type, message and the line in the learner's file", () => {
  assert.deepEqual(C.parseTraceback(failingRun.output, "exercice.py"), {
    type: "AttributeError",
    message: "'str' object has no attribute 'uper'. Did you mean: 'upper'?",
    line: 2,
    file: "exercice.py"
  });
  const nested = "Traceback (most recent call last):\n  File \"/x/exercice.py\", line 7, in <module>\n    main()\n  File \"/usr/lib/python3.13/json/__init__.py\", line 346, in loads\n    return _default_decoder.decode(s)\njson.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)";
  const parsed = C.parseTraceback(nested, "exercice.py");
  assert.equal(parsed.type, "JSONDecodeError");
  assert.equal(parsed.line, 7);
  const syntax = "  File \"/x/exercice.py\", line 3\n    if x = 2:\n         ^\nSyntaxError: invalid syntax";
  assert.equal(C.parseTraceback(syntax, "exercice.py").line, 3);
  assert.equal(C.parseTraceback("42", "exercice.py"), null);
  assert.equal(C.runStatus({ exit: 0 }), "ok");
  assert.equal(C.runStatus({ exit: 130 }), "interrupted");
  assert.equal(C.runStatus({ exit: 1, output: "Traceback…\nKeyboardInterrupt" }), "interrupted");
  assert.equal(C.runLabel(C.summarizeRun(failingRun), 1), "AttributeError · ligne 2");
});

test("a Windows traceback still gives the line in the learner's file, not the library's", () => {
  const windows = "Traceback (most recent call last):\n  File \"C:\\Users\\Tom\\Kenobi\\python\\exercice.py\", line 7, in <module>\n    main()\n  File \"C:\\Python313\\Lib\\json\\decoder.py\", line 355, in raw_decode\n    raise JSONDecodeError(\"Expecting value\", s, err.value) from None\njson.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)";
  for (const file of ["exercice.py", "C:\\Users\\Tom\\Kenobi\\python\\exercice.py"]) {
    const parsed = C.parseTraceback(windows, file);
    assert.deepEqual([parsed.type, parsed.line, parsed.file], ["JSONDecodeError", 7, "exercice.py"]);
  }
  assert.equal(C.runLabel(C.summarizeRun({ exit: 1, file: "exercice.py", output: windows }), 1), "JSONDecodeError · ligne 7");
  // Without the learner's file among the frames, the deepest one is still reported.
  assert.equal(C.parseTraceback(windows, "autre.py").line, 355);
});

test("secrets are masked but ordinary exercise values are kept", () => {
  const text = "OPENAI_API_KEY=sk-proj-abcdefghijklmnop1234\ntoken = \"a8f9c7e6d5b4a3928171\"\npassword = input('Mot de passe : ')\nif password == \"1234\":\nAuthorization: Bearer abcdef123456789xyz";
  const masked = C.maskSecrets(text);
  assert.doesNotMatch(masked, /sk-proj/);
  assert.doesNotMatch(masked, /a8f9c7e6d5b4a3928171/);
  assert.doesNotMatch(masked, /abcdef123456789xyz/);
  assert.match(masked, /password = input\('Mot de passe : '\)/);
  assert.match(masked, /"1234"/);
});

test("a secret without a digit is masked, a function call or a short value is not", () => {
  const masked = C.maskSecrets([
    "password = \"correcthorsebatterystaple\"",
    "token = \"abcdefghijklmnopqrstuvwx\"",
    "API_KEY=abcdefghijklmnopqrstuvwx",
    "passphrase_secret = \"correct.horse.battery.staple\"",
    "secret_number = random.randrange(1, 100)",
    "token = secrets.token_urlsafe(32)",
    "mot_de_passe = \"abc\""
  ].join("\n"));
  assert.doesNotMatch(masked, /correcthorse|correct\.horse|abcdefghijklmnop/);
  assert.equal(masked.match(/\[masqué\]/g).length, 4);
  assert.match(masked, /secret_number = random\.randrange\(1, 100\)/);
  assert.match(masked, /token = secrets\.token_urlsafe\(32\)/);
  assert.match(masked, /mot_de_passe = "abc"/);
  assert.equal(C.maskSecrets(masked), masked);
});

test("code that merely names a secret is left readable", () => {
  const code = [
    "self.token = self.bridge.token",
    "Object.assign(reply, { firstToken: event.data.firstToken, mode: event.data.mode });",
    "if stamp != self._token_stamp:",
    "    self._token_stamp = stamp"
  ].join("\n");
  assert.equal(C.maskSecrets(code), code);
});

test("a secret is masked under other names and in other shapes too", () => {
  for (const [line, secret] of [
    ["const key = \"abcd1234abcd1234\"", "abcd1234abcd1234"],
    ["clef = 'abcd1234abcd1234'", "abcd1234abcd1234"],
    ["Clé API : a8f9c7e6d5b4a3928171", "a8f9c7e6d5b4a3928171"],
    ["ENCRYPTION_KEY=a8f9c7e6d5b4a3928171", "a8f9c7e6d5b4a3928171"],
    ["token = \"x7Kp2mQ9\"", "x7Kp2mQ9"],
    ["api_key: str = \"a8f9c7e6d5b4a3928171\"", "a8f9c7e6d5b4a3928171"],
    ["password = \"my secret phrase\"", "my secret phrase"],
    ["\"password\": \"S3cr3t!Pass@2024#x\"", "S3cr3t!Pass"],
    ["passphrase = \"correcthorsebatterystaple\"", "correcthorse"],
    ["Authorization: bearer abcdef123456789xyz", "abcdef123456789xyz"],
    ["authorization: Bearer correcthorsebatterystaple", "correcthorse"],
    ["Authorization: Basic dG9tOmh1bnRlcjI=", "dG9tOmh1bnRlcjI"],
    ["mot de passe: hunter2hunter2", "hunter2hunter2"]
  ]) {
    const masked = C.maskSecrets(line);
    assert.ok(!masked.includes(secret) && masked.includes("[masqué]"), masked);
    assert.equal(C.maskSecrets(masked), masked);
    assert.ok(!C.formatRunForKenobi({ ...failingRun, output: line }).includes(secret), line);
    assert.ok(!C.formatAttachedFile({ name: "notes.txt", content: line, lines: 1 }).includes(secret), line);
  }
});

test("what an exercise is made of stays readable: short values, words, hashes, long names, messages", () => {
  for (const line of [
    "cle = \"abc\"", "d = {\"cle\": \"valeur\"}", "sorted(mots, key=len)", "if (event.key === \"ArrowLeft\")", "const LAYOUT_KEY = \"kenobiLayoutVersion2\";",
    "key = \"user_profile_2024_backup\"", "key = sha256HashOfTheFile", "article = \"REF2024ABC12345XYZ\"",
    "commit 3f2a9c1e5b7d8f0a1b2c3d4e5f60718293a4b5c6", "sha = \"da39a3ee5e6b4b0d3255bfef95601890afd80709\"", "identifiant_de_session_tres_long_2024 = 1",
    "mot_de_passe = \"python3\"", "secret = \"hunter2hunter2\"", "password: motDePasse2,", "message_secret = \"attaque a l aube demain\"",
    "token = \"NOMBRE\"", "tokenizer = \"WhitespaceTokenizer\"", "def ouvre(token: str, password: str = None):",
    "Mot de passe : incorrect", "Token : 12", "The Bearer authentication scheme",
    "errors.password = \"Mot de passe trop court\"", "password: \"your password is too short\"", "password = \"^(?=.*[A-Z])(?=.*[0-9]).{8,}$\""
  ]) assert.equal(C.maskSecrets(line), line);
  const start = Date.now();
  for (const text of ["token", "api_key_", "a.", "password = \"a"]) C.maskSecrets(text.repeat(100000 / text.length));
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});

test("a password inside an address is masked, a user name is not", () => {
  assert.equal(C.maskSecrets("postgres://tom:Motdepasse@localhost/db"), "postgres://tom:[masqué]@localhost/db");
  assert.equal(C.maskSecrets("git clone https://ghp_abcdefghijklmnopqrstuvwx@github.com/tom/x.git"), "git clone https://[masqué]@github.com/tom/x.git");
  for (const harmless of ["git clone git@github.com:tom/x.git", "git clone ssh://git@github.com/tom/x.git", "http://localhost:8080/page", "https://exemple.fr/a:b@c"]) {
    assert.equal(C.maskSecrets(harmless), harmless);
  }
});

test("a secret typed in the command, folder or error never reaches Kenobi nor the conversation", () => {
  const typed = [
    ["OPENAI_API_KEY=sk-proj-abcdefghijklmnop1234 python3 exercice.py", "sk-proj-abcdefghijklmnop1234"],
    ["API_KEY=correcthorsebatterystaple python3 exercice.py", "correcthorsebatterystaple"],
    ["PGPASSWORD=hunter2 python3 exercice.py", "hunter2"],
    ["python3 exercice.py --password hunter2 --verbose", "hunter2"],
    ["python3 exercice.py --api-key=hunter2", "hunter2"],
    ["curl -H \"Authorization: Bearer abcdef123456789xyz\" https://api.exemple.fr/v1 && python3 exercice.py", "abcdef123456789xyz"],
    ["git clone https://tom:Motdepasse@github.com/tom/projet.git && python3 exercice.py", "Motdepasse"],
    ["git clone https://ghp_abcdefghijklmnopqrstuvwx@github.com/tom/projet.git", "ghp_abcdefghijklmnopqrstuvwx"],
    ["curl 'https://api.exemple.fr/v1?token=hunter2'", "hunter2"]
  ];
  for (const [cmd, secret] of typed) {
    const run = { ...failingRun, cmd, cwd: "~/Kenobi/python/sk-proj-abcdefghijklmnop1234" };
    const message = C.formatRunForKenobi(run, { reason: "error" });
    assert.ok(!message.includes(secret), `message : ${cmd}`);
    assert.ok(!message.includes("sk-proj-abcdefghijklmnop1234"), "dossier");
    assert.ok(!JSON.stringify(C.runRecord(run)).includes(secret), `enregistrement : ${cmd}`);
    assert.match(message, /Commande : `[^`]*(?:python3 exercice\.py|projet\.git|api\.exemple\.fr)/);
    assert.match(message, /\[masqué\]/);
  }
  const normal = { ...failingRun, cmd: "echo token is here && python3 exercice.py --token-file clef.txt --password-stdin" };
  assert.equal(C.runRecord(normal).cmd, normal.cmd);
  assert.match(C.formatRunForKenobi(normal), /Commande : `echo token is here && python3 exercice\.py --token-file clef\.txt --password-stdin`/);

  const leaking = { ...failingRun, output: "Traceback (most recent call last):\n  File \"exercice.py\", line 3, in <module>\nValueError: clé refusée token=abcdefghijklmnopqrstuvwx" };
  const summary = C.summarizeRun(leaking);
  assert.equal(summary.errorMessage, "clé refusée token=[masqué]");
  assert.ok(!C.formatRunForKenobi(leaking).includes("abcdefghijklmnop"));
  assert.ok(!JSON.stringify(C.runRecord(leaking)).includes("abcdefghijklmnop"));
  // Masked before the cut: a secret straddling the limit must not survive as a short, unmasked start.
  const straddling = { ...failingRun, output: `  File "exercice.py", line 3, in <module>\nValueError: ${"x".repeat(222)} token=abcdefghijklmnopqrstuvwxyz` };
  assert.ok(!C.summarizeRun(straddling).errorMessage.includes("abcdefgh"));
  const longCommand = { ...failingRun, cmd: `${"x".repeat(285)} API_KEY=abcdefghijklmnopqrstuvwxyz` };
  assert.ok(!C.runRecord(longCommand).cmd.includes("abcdefgh"));
});

test("durations read in seconds, and an almost instant reply says so", () => {
  assert.equal(C.formatSeconds(2.34), "2,3 s");
  assert.equal(C.formatSeconds(12.5), "12,5 s");
  assert.equal(C.formatSeconds(0.1), "0,1 s");
  assert.equal(C.formatSeconds(0.05), "0,1 s");
  assert.equal(C.formatSeconds(0.03), "moins d’une seconde");
  assert.equal(C.formatSeconds(0.0001), "moins d’une seconde");
  for (const none of [0, -1, NaN, undefined, null, "x"]) assert.equal(C.formatSeconds(none), "", String(none));
});

test("the code, output and screens sent to Kenobi are masked too", () => {
  const key = "sk-proj-abcdefghijklmnop1234";
  const run = { ...failingRun, exit: 0, code: `API_KEY = "${key}"\nprint("ok")\n`, output: `clé : ${key}\nok` };
  const message = C.formatRunForKenobi(run, { reason: "manual" });
  assert.ok(!message.includes(key));
  assert.match(message, /API_KEY = "\[masqué\]"\nprint\("ok"\)/);
  assert.match(message, /clé : \[masqué\]\nok/);
  assert.ok(!C.formatFileForKenobi({ file: "exercice.py", code: `token = "${key}"` }).includes(key));
  assert.ok(!C.formatTerminalSnapshot(`export OPENAI_API_KEY=${key}`).includes(key));
  assert.ok(!C.formatCheckForKenobi(`$ echo ${key}\n${key}`).includes(key));
  assert.ok(!C.formatAttachedFile({ name: "clef.txt", content: `secret: ${key}`, lines: 1 }).includes(key));
});

test("the shared terminal screen masks typed commands, not program output or exercise code", () => {
  const typed = [
    ['eleve@pc:~/projet$ API_SECRET="hunter2hunter2" node server.js', "hunter2hunter2", "node server.js"],
    ["eleve@pc projet % export DB_PASSWORD=Short1pw", "Short1pw", "export DB_PASSWORD="],
    ['PS C:\\Users\\eleve\\projet> $env:API_TOKEN="abc123def"; python app.py', "abc123def", "; python app.py"],
    ['PS C:\\Users\\eleve\\projet> $env:API_TOKEN = "abc123def"', "abc123def", "$env:API_TOKEN = "],
    ["eleve@pc:~/projet$ python3 app.py --password hunter2 --verbose", "hunter2", "--verbose"]
  ];
  const clean = "Serveur démarré sur http://localhost:3000\npassword = \"abc\"\nif password == \"abc\":\nsecret_number = 7";
  for (const format of [C.formatTerminalSnapshot, C.formatCheckForKenobi]) {
    for (const [line, secret, kept] of typed) {
      const message = format(`${clean}\n${line}\nSuite`);
      assert.ok(!message.includes(secret), line);
      assert.ok(message.includes(kept) && message.includes("[masqué]"), line);
      assert.ok(message.includes(`${clean}\n`), `sortie et code intacts : ${line}`);
    }
    const key = "-----BEGIN RSA PRIVATE KEY-----\nabcd\nefgh\n-----END RSA PRIVATE KEY-----";
    assert.ok(!format(`$ cat clef.pem\n${key}`).includes("abcd"));
    // A line is masked on its own: an opened quote never swallows the next line.
    assert.ok(format("$ echo \"PASSWORD=\nmot de passe : oublié").includes("mot de passe : oublié"));
  }
  assert.ok(!C.formatTerminalSnapshot(typed[0][0], { selection: true }).includes("hunter2hunter2"));
  // The same rule holds for the command of a run, whatever the shell.
  for (const [line, secret] of typed.slice(2, 4)) {
    const cmd = line.replace(/^PS [^>]*> /, "");
    assert.ok(!C.runRecord({ ...failingRun, cmd }).cmd.includes(secret), cmd);
    assert.ok(!C.formatRunForKenobi({ ...failingRun, cmd }).includes(secret), cmd);
  }
});

test("a secret masked in the command is masked where the same run prints it back", () => {
  const failing = (cmd, echoed, more = {}) => ({
    ...failingRun,
    cmd,
    output: `Traceback (most recent call last):\n  File "exercice.py", line 1, in <module>\nValueError: ${echoed}\n`,
    ...more
  });
  const seen = (run) => `${C.formatRunForKenobi(run, { reason: "manual" })}\n${JSON.stringify(C.runRecord(run))}`;

  // The program copies its own command line into the error.
  const echo = failing("API_SECRET=\"hunter2hunter2\" node server.js", "bad value in API_SECRET=\"hunter2hunter2\" node server.js");
  assert.ok(!seen(echo).includes("hunter2hunter2"));
  assert.equal(C.runRecord(echo).errorMessage, "bad value in API_SECRET=\"[masqué]\" node server.js");
  assert.match(C.formatRunForKenobi(echo), /Erreur repérée : ValueError à la ligne 1 — bad value in API_SECRET="\[masqué\]" node server\.js/);
  // A value masked by the generic rules is echoed alone, and every occurrence goes.
  const bare = failing("API_KEY=correcthorsebatterystaple python3 exercice.py", "bad key correcthorsebatterystaple");
  assert.ok(!seen({ ...bare, output: `${bare.output}correcthorsebatterystaple et correcthorsebatterystaple\n` }).includes("correcthorse"));
  const repeated = failing("PGPASSWORD=Short1pw psql", "Short1pw Short1pw", { output: "Short1pw, Short1pw puis Short1pw\n" });
  assert.match(C.formatRunForKenobi(repeated), /```text\n\[masqué\], \[masqué\] puis \[masqué\]\n/);
  // Characters that mean something in a regular expression are taken literally, and the text around stays.
  const special = failing("python3 app.py --token 'a.b(c)[d]*+?^$|e\\f'", "near a.b(c)[d]*+?^$|e\\f and a.b done");
  assert.equal(C.runRecord(special).errorMessage, "near [masqué] and a.b done");
  assert.ok(!seen(special).includes("a.b(c)[d]"));
  // Under 6 characters a value would hide unrelated text: only the command itself is masked.
  const short = failing("PASSWORD=abc python3 exercice.py", "abcdef écrit par abc", { output: "abcdef écrit par abc\n" });
  assert.match(C.formatRunForKenobi(short), /Commande : `PASSWORD=\[masqué\] python3 exercice\.py`/);
  assert.match(C.formatRunForKenobi(short), /```text\nabcdef écrit par abc\n/);
  assert.equal(C.runRecord(short).errorMessage, "");
  // The exercise code stays readable, and so does a run without secret in its command.
  const code = failing("API_SECRET=\"hunter2hunter2\" node server.js", "hunter2hunter2", { code: "secret = \"hunter2hunter2\"\nprint(secret)\n" });
  assert.match(C.formatRunForKenobi(code), /```python\nsecret = "hunter2hunter2"\nprint\(secret\)\n/);
  assert.equal(C.runRecord(failing("python3 exercice.py", "hunter2hunter2")).errorMessage, "hunter2hunter2");
  // A long output is read once per value: no quadratic work.
  const huge = failing("PASSWORD=hunter2hunter2 python3 exercice.py", "x", { output: `${"hunte".repeat(300000)}\nhunter2hunter2\n` });
  const started = Date.now();
  assert.ok(!C.formatRunForKenobi(huge).includes("hunter2hunter2"));
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
});

test("a run sent to Kenobi carries the real command, code and output within budget", () => {
  const message = C.formatRunForKenobi(failingRun, { reason: "error" });
  assert.match(message, /^\[Exécution — exécution libre, envoyée seule : le programme s'est arrêté sur une erreur\.\]/);
  const attempt = C.formatRunForKenobi(failingRun, { reason: "exercise", attempt: 3, expected: "TOM" });
  assert.match(attempt, /^\[Exécution — tentative n° 3 pour la consigne en cours\. Attendu : « TOM »\.\]/);
  assert.match(message, /Commande : `cd ~\/Kenobi\/python\/m0-types && python3 exercice\.py`/);
  assert.match(message, /code de retour 1 · 0,1 s/);
  assert.match(message, /Erreur repérée : AttributeError à la ligne 2/);
  assert.match(message, /```python\nnom = input\(\)\nprint\(nom\.uper\(\)\)\n\n```/);
  assert.match(message, /```text\nTom\nTraceback/);

  const huge = { ...failingRun, code: "x = 1\n".repeat(4000), output: Array.from({ length: 900 }, (_, index) => `ligne ${index}`).join("\n") };
  const bounded = C.formatRunForKenobi(huge, { reason: "attached", budget: 7000 });
  assert.ok(bounded.length < 7000, `longueur ${bounded.length}`);
  assert.match(bounded, /\[… fichier coupé …\]/);
  assert.match(bounded, /lignes coupées/);
  assert.match(bounded, /ligne 899/);

  const tiny = C.formatRunForKenobi(failingRun, { budget: 500 });
  assert.doesNotMatch(tiny, /```/);
  assert.equal(C.fence("text", "a ``` b"), "````text\na ``` b\n````");
});

test("runs are kept in the conversation as a short record", () => {
  assert.deepEqual(C.runRecord({ ...failingRun, id: "3f9a", lesson: "m0-types" }), {
    id: "3f9a",
    cmd: failingRun.cmd,
    exit: 1,
    file: "exercice.py",
    lesson: "m0-types",
    source: "run",
    durationMs: 84,
    status: "error",
    errorType: "AttributeError",
    errorLine: 2,
    errorMessage: "'str' object has no attribute 'uper'. Did you mean: 'upper'?"
  });
});

test("files from the learner's computer are checked, read and formatted for Kenobi", () => {
  assert.equal(C.cleanFileName("C:\\projets\\jeu`1`.py"), "jeu1.py");
  assert.equal(C.attachedFileLanguage("jeu.PY"), "python");
  assert.equal(C.attachedFileLanguage("notes.txt"), "texte");
  assert.equal(C.attachedFileLanguage("photo.png"), null);
  assert.ok(C.ATTACH_ACCEPT.split(",").includes(".py"));
  assert.match(C.attachmentProblem({ name: "photo.png", size: 10 }), /fichiers texte/);
  assert.match(C.attachmentProblem({ name: "gros.py", size: 600 * 1024 }), /trop gros/);
  const five = Array.from({ length: 5 }, (_, index) => ({ name: `f${index}.py`, chars: 10 }));
  assert.match(C.attachmentProblem({ name: "a.py", size: 10 }, five), /5 fichiers/);
  assert.equal(C.attachmentProblem({ name: "a.py", size: 10 }), null);
  assert.match(C.readAttachment("bin.py", "a\u0000b").error, /pas un fichier texte/);
  assert.match(C.readAttachment("vide.py", "  \n").error, /vide/);
  assert.match(C.readAttachment("long.py", "x".repeat(60001)).error, /trop long/);
  assert.match(C.readAttachment("b.py", "x".repeat(50000), [{ name: "a.py", chars: 60000 }]).error, /Trop de texte/);
  // A file saved as Windows-1252 (a French Excel CSV) reads as U+FFFD in UTF-8: refused in words, never sent damaged.
  const damaged = C.readAttachment("notes.csv", "Caf\ufffd ; \ufffd l'\ufffdcole");
  assert.match(damaged.error, /^notes\.csv n’est pas enregistré en UTF-8/);
  assert.equal(damaged.file, undefined);
  assert.equal(C.readAttachment("notes.csv", "Café ; à l’école, déjà").file.content, "Café ; à l’école, déjà");
  const { file } = C.readAttachment("jeu.py", "\ufeffimport random\r\nprint('```')\r\napi_key = 'sk4abcdefgh12345678'\r\n");
  assert.deepEqual([file.lines, file.content.includes("\r"), file.content.startsWith("import")], [3, false, true]);
  const text = C.formatAttachedFile(file);
  assert.match(text, /^\[Fichier joint : `jeu\.py` — 3 lignes/);
  assert.match(text, /\n````python\nimport random\n/);
  assert.ok(text.endsWith("\n````"));
  assert.ok(!text.includes("sk4abcdefgh12345678"));
});

test("a pairing code is read alone, from a copied line or from a Kenobi link", () => {
  const token = "a".repeat(40) + "0123abcd";
  assert.deepEqual(C.parsePairing(`  8194-${token}  `), { port: 8194, token });
  assert.deepEqual(C.parsePairing(`http://192.168.1.20:8192/#terminal=8196-${token.toUpperCase()}`), { port: 8196, token });
  assert.deepEqual(C.parsePairing(`Code à coller dans Kenobi :\n  8195-${token}\n`), { port: 8195, token });
  assert.deepEqual(C.parsePairing(`« 8195-${token}ʼ.`), { port: 8195, token });
  assert.deepEqual(C.parsePairing(`"8197-${token}".`), { port: 8197, token });
  assert.equal(C.parsePairing(`8194-${token.slice(1)}`), null);
  assert.equal(C.parsePairing(`8194-${token}f`), null);
  assert.equal(C.parsePairing(`80-${token}`), null);
  assert.equal(C.parsePairing(`99999-${token}`), null);
  assert.equal(C.parsePairing("8194-abc"), null);
  assert.equal(C.parsePairing(""), null);
});

test("a bridge proof is the HMAC-SHA-256 that the Python bridge computes, without Web Crypto", () => {
  const crypto = require("node:crypto");
  // RFC 4231, test case 2, and the classic fox.
  assert.equal(C.hmacSha256Hex("Jefe", "what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  assert.equal(C.hmacSha256Hex("key", "The quick brown fox jumps over the lazy dog"), "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
  for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 5000]) {
    for (const keyLength of [1, 48, 64, 65, 131]) {
      const key = "k".repeat(keyLength);
      const message = Array.from({ length }, (_, index) => String.fromCharCode(32 + ((index * 7) % 3000))).join("");
      assert.equal(C.hmacSha256Hex(key, message), crypto.createHmac("sha256", key).update(message, "utf8").digest("hex"), `${keyLength}/${length}`);
    }
  }
  // The same vector is in tests/test_terminal_bridge.py (terminal_bridge.auth_proof).
  const token = "a".repeat(48);
  assert.equal(C.bridgeProof("bridge", token, 8194, "0123456789abcdef", "fedcba9876543210"), "c7ac7945b96b8717d2d242637e2e16a93e190a5d6122e536df0d138c2e78a234");
  assert.equal(C.bridgeProof("page", token, 8194, "0123456789abcdef", "fedcba9876543210"), "27faf08d9e3ccbee58a91c4ab95d09d92c3ad41f6c4531380602ba110620aaee");
  assert.notEqual(C.bridgeProof("bridge", token, 8195, "0123456789abcdef", "fedcba9876543210"), C.bridgeProof("bridge", token, 8194, "0123456789abcdef", "fedcba9876543210"));
  assert.ok(C.sameText("abc", "abc") && !C.sameText("abc", "abd") && !C.sameText("abc", "ab") && !C.sameText("", "a"));
  assert.match(C.randomHex(16), /^[0-9a-f]{32}$/);
  assert.notEqual(C.randomHex(16), C.randomHex(16));
});

test("a bridge older than the page's protocol is recognised from its health answer", () => {
  assert.equal(C.BRIDGE_PROTOCOL_MIN, 3);
  assert.equal(C.bridgeTooOld({ ok: true, protocol: 2, version: "1.3.0" }), true);
  assert.equal(C.bridgeTooOld({ ok: true }), true);
  assert.equal(C.bridgeTooOld(null), true);
  assert.equal(C.bridgeTooOld({ ok: true, protocol: 3 }), false);
  assert.equal(C.bridgeTooOld({ ok: true, protocol: 4 }), false);
});

test("the bridge launch command runs the newest copy in the real downloads folder", () => {
  assert.equal(C.clientOs({ userAgentData: { platform: "Windows" } }), "windows");
  assert.equal(C.clientOs({ platform: "Win32" }), "windows");
  assert.equal(C.clientOs({ platform: "MacIntel" }), "macos");
  assert.equal(C.clientOs({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }), "linux");
  // Windows gives the real place of the folder, which its properties can move to another drive; the usual one comes too.
  assert.equal(C.bridgeLaunch("windows").command, 'py "$((ls "$((New-Object -ComObject Shell.Application).NameSpace(\'shell:Downloads\').Self.Path)'
    + '\\kenobi-terminal*.py","$HOME\\Downloads\\kenobi-terminal*.py" -ea 0 | sort LastWriteTime | select -Last 1).FullName)"');
  assert.equal(C.bridgeLaunch("macos").command, 'python3 "$(ls -t ~/Downloads/kenobi-terminal*.py | head -n 1)"');
  for (const system of ["windows", "macos", "linux"]) assert.match(C.bridgeLaunch(system).note, /dernière copie/);
});

test("the documentation gives the commands of the panel", () => {
  const guide = fs.readFileSync(path.join(__dirname, "..", "docs", "terminal.md"), "utf8");
  for (const system of ["windows", "macos", "linux"]) {
    assert.ok(guide.includes(`\`${C.bridgeLaunch(system).command}\``), system);
  }
});

test("on Linux the launch command finds the newest copy, whatever the folder is called and whatever the shell", (t) => {
  const where = (program) => (spawnSync("sh", ["-c", `command -v ${program}`], { encoding: "utf8" }).stdout || "").trim();
  if (process.platform === "win32" || !where("python3")) return t.skip("needs python3 and a Unix shell");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kenobi-launch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = path.join(root, "bin");
  fs.mkdirSync(tools);
  for (const tool of ["sh", "ls", "head", "python3"]) fs.symlinkSync(where(tool), path.join(tools, tool));
  // xdg-user-dir names the folder of the system language, or the home folder when nothing has set it.
  const withXdg = path.join(root, "xdg");
  fs.mkdirSync(withXdg);
  fs.writeFileSync(path.join(withXdg, "xdg-user-dir"), '#!/bin/sh\necho "${TEST_DOWNLOADS:-$HOME}"\n', { mode: 0o755 });
  const save = (folder, name, says, minutesAgo) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, name), `print(${JSON.stringify(says)})\n`);
    const at = Date.now() / 1000 - minutesAgo * 60;
    fs.utimesSync(path.join(folder, name), at, at);
  };
  const home = (name) => path.join(root, `chez ${name}`);
  save(path.join(home("french"), "Téléchargements"), "kenobi-terminal.py", "vieux", 60);
  save(path.join(home("french"), "Téléchargements"), "kenobi-terminal (1).py", "neuf", 5);
  save(path.join(home("unset"), "Downloads"), "kenobi-terminal.py", "neuf", 5);
  save(path.join(home("both"), "Téléchargements"), "kenobi-terminal.py", "vieux", 60);
  save(path.join(home("both"), "Downloads"), "kenobi-terminal.py", "neuf", 5);
  const { command } = C.bridgeLaunch("linux");
  for (const shell of ["sh", "bash", "zsh"].map(where).filter(Boolean)) {
    const run = (name, { xdg = true, downloads = "" } = {}) => spawnSync(shell, ["-c", command], {
      encoding: "utf8",
      env: { HOME: home(name), PATH: xdg ? `${withXdg}:${tools}` : tools, TEST_DOWNLOADS: downloads && path.join(home(name), downloads) }
    });
    for (const [label, result] of Object.entries({
      "a folder in French": run("french", { downloads: "Téléchargements" }),
      "a system without named folders": run("unset"),
      "a system without xdg-user-dir": run("unset", { xdg: false }),
      "a copy in each folder": run("both", { downloads: "Téléchargements" })
    })) assert.deepEqual([result.stdout, result.stderr, result.status], ["neuf\n", "", 0], `${shell}: ${label}`);
  }
});

test("on Windows the launch command finds the newest copy, wherever the downloads folder has been moved", (t) => {
  if (process.platform === "win32" || spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status !== 0) return t.skip("needs PowerShell 7 on Unix");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kenobi-launch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const save = (folder, name, minutesAgo) => {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    fs.writeFileSync(path.join(root, folder, name), "");
    const at = Date.now() / 1000 - minutesAgo * 60;
    fs.utimesSync(path.join(root, folder, name), at, at);
  };
  save("Disque d'à côté", "kenobi-terminal.py", 60);
  save("Disque d'à côté", "kenobi-terminal(1).py", 5);
  save("usual/Downloads", "kenobi-terminal (2).py", 5);
  fs.mkdirSync(path.join(root, "moved"));
  // What Windows has and this computer has not: two aliases, the object that knows its folders, the Python launcher.
  const script = `
    Set-Alias ls Get-ChildItem; Set-Alias sort Sort-Object
    function New-Object { [CmdletBinding()] param($ComObject)
      if (!$env:TEST_DOWNLOADS) { $PSCmdlet.ThrowTerminatingError([System.Management.Automation.ErrorRecord]::new([Exception]::new("refused"), "refused", "PermissionDenied", $null)) }
      [pscustomobject]@{} | Add-Member ScriptMethod NameSpace { param($name) if ($name -eq 'shell:Downloads') { @{ Self = @{ Path = $env:TEST_DOWNLOADS } } } } -PassThru }
    function py { Write-Output "$($args.Count) $(Split-Path -Leaf $args[0])" }
    ${C.bridgeLaunch("windows").command}`;
  const launch = (home, downloads) => spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", env: { PATH: process.env.PATH, HOME: path.join(root, home), TEST_DOWNLOADS: downloads && path.join(root, downloads) } }).stdout.trim();
  assert.equal(launch("moved", "Disque d'à côté"), "1 kenobi-terminal(1).py");
  assert.equal(launch("usual", "usual/Downloads"), "1 kenobi-terminal (2).py");
  assert.equal(launch("usual", ""), "1 kenobi-terminal (2).py", "a computer that refuses the question still has the usual folder");
});

const exerciseMessage = { id: "m1", role: "tutor", content: "Écris un programme qui affiche ton prénom en majuscules.\n\n```kenobi-exercice\nfichier: prenom.py\nattendu: TOM\n```" };
const verdictMessage = (id, verdict, more = "") => ({ id, role: "tutor", content: `Voilà.${more}\n\n\`\`\`kenobi-verdict\nresultat: ${verdict}\n\`\`\`` });

test("an instruction stays open until Kenobi says it is passed, whatever the runs", () => {
  const session = { messages: [exerciseMessage, { id: "m2", role: "user", content: "…", run: { status: "error" } }] };
  assert.deepEqual(C.openTask(session), { messageId: "m1", file: "prenom.py", expected: "TOM", attempts: 1, verdict: null, done: false, open: true });
  assert.equal(C.taskState(session, "m1").done, false);
  // A run that ends without error is not a pass: only the verdict closes the instruction.
  session.messages.push(verdictMessage("m3", "pas-encore"), { id: "m4", role: "user", content: "…", run: { status: "ok" } });
  assert.equal(C.openTask(session).attempts, 2);
  assert.equal(C.openTask(session).verdict, "pas-encore");
  session.messages.push(verdictMessage("m5", "presque"), { id: "m6", role: "user", content: "…", attempt: 3 });
  assert.equal(C.openTask(session).attempts, 3);
  session.messages.push(verdictMessage("m7", "réussi"));
  assert.equal(C.openTask(session), null);
  assert.deepEqual(C.taskState(session, "m1"), { messageId: "m1", file: "prenom.py", expected: "TOM", attempts: 3, verdict: "reussi", done: true, open: false });
  // Later runs belong to no instruction.
  session.messages.push({ id: "m8", role: "user", content: "…", run: { status: "ok" } });
  assert.equal(C.taskState(session, "m1").attempts, 3);
  const blocks = C.extractKenobiBlocks(session.messages[0].content);
  assert.equal(blocks.text, "Écris un programme qui affiche ton prénom en majuscules.");
  assert.equal(blocks.blocks[0].type, "exercice");
});

test("a verdict written with the next exercise closes the previous one and opens the new", () => {
  const session = { messages: [
    exerciseMessage,
    { id: "m2", role: "user", content: "…", run: { status: "ok" } },
    { id: "m3", role: "tutor", content: "Juste. Suite.\n\n```kenobi-exercice\nfichier: age.py\nattendu: 42\n```\n\n```kenobi-verdict\nresultat: reussi\n```" }
  ] };
  assert.equal(C.taskState(session, "m1").done, true);
  assert.deepEqual(C.openTask(session), { messageId: "m3", file: "age.py", expected: "42", attempts: 0, verdict: null, done: false, open: true });
  // A newer exercise without verdict replaces the one before it.
  session.messages.push({ id: "m4", role: "tutor", content: "Autre idée.\n\n```kenobi-exercice\nattendu: 7\n```" });
  assert.equal(C.taskState(session, "m3").open, false);
  assert.equal(C.openTask(session).messageId, "m4");
  assert.equal(C.openTask({ messages: [{ id: "x", role: "tutor", content: "Bonjour." }] }), null);
});

test("a verdict only counts as the answer to a run, and a repeated block opens nothing", () => {
  const again = (id, more = "") => ({ id, role: "tutor", content: `Regarde le pas.${more}\n\n\`\`\`kenobi-exercice\nfichier: prenom.py\nattendu: tom\n\`\`\`` });
  const session = { messages: [
    exerciseMessage,
    { id: "m2", role: "user", content: "…", run: { status: "error", attempt: 1 }, reason: "exercise" },
    verdictMessage("m3", "presque"),
    { id: "m4", role: "user", content: "Donne-moi la solution." },
    // The solution, the same block again and a verdict nobody asked for: the instruction stays as it was.
    { id: "m5", role: "tutor", content: "Voici.\n\n```kenobi-exercice\nfichier: prenom.py\nattendu: TOM\n```\n\n```kenobi-verdict\nresultat: reussi\n```" },
    { id: "m6", role: "user", content: "C'est quoi upper ?" },
    again("m7")
  ] };
  assert.deepEqual(C.openTask(session), { messageId: "m1", file: "prenom.py", expected: "TOM", attempts: 1, verdict: "presque", done: false, open: true });
  assert.equal(C.answersAttempt(session, "m3"), true);
  assert.equal(C.answersAttempt(session, "m5"), false);
  assert.equal(C.taskState(session, "m5"), null);
  assert.equal(C.repeatsOpenTask(session, "m5", { fichier: "prenom.py", attendu: "TOM" }), true);
  assert.equal(C.repeatsOpenTask(session, "m7", { attendu: "tom" }), true);
  assert.equal(C.repeatsOpenTask(session, "m1", { fichier: "prenom.py", attendu: "TOM" }), false);
  assert.equal(C.repeatsOpenTask(session, "m7", { attendu: "42" }), false);
  // The run that passes, answered with the same block once more: passed, and not opened again.
  session.messages.push({ id: "m8", role: "user", content: "…", run: { status: "ok", attempt: 2 }, reason: "exercise" },
    { id: "m9", role: "tutor", content: "Juste.\n\n```kenobi-exercice\nattendu: TOM\n```\n\n```kenobi-verdict\nresultat: reussi\n```" });
  assert.equal(C.openTask(session), null);
  assert.deepEqual([C.taskState(session, "m1").attempts, C.taskState(session, "m1").done], [2, true]);
  // Asked again later, the same exercise is a new instruction.
  session.messages.push({ id: "m10", role: "user", content: "Encore." }, again("m11"));
  assert.equal(C.openTask(session).messageId, "m11");
  assert.equal(C.repeatsOpenTask(session, "m11", { attendu: "tom" }), false);
});

test("a call that ends between an attempt and its reply takes nothing from the verdict, a question does", () => {
  // The voice gateway adds the reply of a call at the end of the session, behind the attempt sent meanwhile.
  const session = { messages: [
    exerciseMessage,
    { id: "call-1", role: "user", content: "[Appel vocal] C'est quoi upper ?", voice: true },
    { id: "m2", role: "user", content: "…", run: { status: "ok", attempt: 1 }, reason: "exercise" },
    { id: "call-2", role: "tutor", content: "Une méthode des chaînes.", voice: true },
    verdictMessage("m3", "reussi")
  ] };
  assert.equal(C.answersAttempt(session, "m3"), true);
  assert.equal(C.openTask(session), null);
  // What the learner asked last is what a reply answers: a verdict nobody waits for closes nothing.
  session.messages.splice(4, 0, { id: "m4", role: "user", content: "Et lower ?" });
  assert.equal(C.answersAttempt(session, "m3"), false);
  assert.deepEqual([C.openTask(session).attempts, C.openTask(session).verdict], [1, null]);
});

test("sessions from before the verdicts keep their handed-in exercises", () => {
  const session = { messages: [
    exerciseMessage,
    { id: "m2", role: "user", content: "…", run: { status: "error" }, auto: true, reason: "error" },
    { id: "m3", role: "tutor", content: "Regarde la ligne 1." },
    { id: "m4", role: "user", content: "…", run: { status: "ok" }, auto: true, reason: "exercise" },
    { id: "m5", role: "tutor", content: "Bien vu." }
  ] };
  assert.deepEqual(C.taskState(session, "m1"), { messageId: "m1", file: "prenom.py", expected: "TOM", attempts: 2, verdict: "reussi", done: true, open: false });
  assert.equal(C.openTask(session), null);
});

test("verdicts are read whatever the wording", () => {
  for (const [value, expected] of [["reussi", "reussi"], ["Réussi", "reussi"], ["ok", "reussi"], ["presque", "presque"], ["Presque !", "presque"],
    ["pas-encore", "pas-encore"], ["pas encore", "pas-encore"], ["raté", "pas-encore"], ["", null], ["peut-être", null]]) {
    assert.equal(C.verdictOf({ resultat: value }), expected, value);
  }
  const parsed = C.extractKenobiBlocks("Presque.\n\n```kenobi-verdict\nrésultat: presque\n```");
  assert.deepEqual(parsed.blocks, [{ type: "verdict", fields: { resultat: "presque" } }]);
  assert.equal(C.VERDICTS[C.verdictOf(parsed.blocks[0].fields)].label, "Presque");
});

test("a right output that misses the instruction sounds right but keeps the instruction open", () => {
  for (const [value, expected] of [["sortie-juste", "sortie-juste"], ["Sortie juste", "sortie-juste"], ["consigne incomplète", "sortie-juste"],
    ["consigne non respectée", "sortie-juste"], ["juste", "reussi"]]) {
    assert.equal(C.verdictOf({ resultat: value }), expected, value);
  }
  assert.deepEqual([C.VERDICTS.reussi.sound, C.VERDICTS["sortie-juste"].sound, C.VERDICTS["pas-encore"].sound, C.VERDICTS.presque.sound],
    ["success", "success", "error", "error"]);
  assert.equal(C.VERDICTS.reussi.title, "Bravo, c’est réussi !");
  // Kenobi writes the verdict first: it is read as soon as its block is closed, before the rest arrives.
  assert.equal(C.replyVerdict("```kenobi-verdict\nresultat: sortie-juste\n```\n\nLa liste est"), "sortie-juste");
  assert.equal(C.replyVerdict("```kenobi-verdict\nresultat: reus"), null);
  assert.equal(C.replyVerdict("Pas de verdict."), null);
  const session = { messages: [
    { id: "m1", role: "tutor", content: "Refais-le en compréhension.\n\n```kenobi-exercice\nattendu: ['chat', 'rat']\n```" },
    { id: "m2", role: "user", content: "…", run: { status: "ok", attempt: 1 }, reason: "exercise" },
    { id: "m3", role: "tutor", content: "```kenobi-verdict\nresultat: sortie-juste\n```\n\nIl manque la compréhension." }
  ] };
  assert.equal(C.openTask(session).verdict, "sortie-juste");
  assert.equal(C.openTask(session).open, true);
});

test("the verdict card does not say the verdict twice, and keeps the next step apart after a success", () => {
  assert.equal(C.stripVerdictLead("**Presque** : ta boucle tourne bien."), "ta boucle tourne bien.");
  assert.equal(C.stripVerdictLead("**Bravo, c'est réussi !** La liste est juste."), "La liste est juste.");
  assert.equal(C.stripVerdictLead("**Pas encore réussi** — ligne 2."), "ligne 2.");
  assert.equal(C.stripVerdictLead("**Ligne 2** : `range(5)` commence à 0."), "**Ligne 2** : `range(5)` commence à 0.");
  assert.deepEqual(C.firstParagraph("Juste.\n\n**Écris une fonction** qui double."), ["Juste.", "**Écris une fonction** qui double."]);
  assert.deepEqual(C.firstParagraph("```python\nx = 1\n\ny = 2\n```\nSuite"), ["```python\nx = 1\n\ny = 2\n```\nSuite", ""]);
  assert.deepEqual(C.firstParagraph("\n\nSeul paragraphe."), ["Seul paragraphe.", ""]);
  const start = Date.now();
  assert.deepEqual(C.firstParagraph(`${"\n".repeat(40000)}Un.\n\nDeux.`), ["Un.", "Deux."]);
  assert.ok(Date.now() - start < 1000, `${Date.now() - start} ms after many blank lines`);
});

test("the lesson theory, its neighbours in the plan and what a session brought", () => {
  const lecon = "```kenobi-lecon\nobjectif: Écrire une fonction\ncritere: def\ncritere: return\n```";
  const copy = JSON.parse(JSON.stringify(course));
  copy.sessions = [
    { id: "s-old", lessonId: "functions-write", updatedAt: "2026-11-10T10:00:00Z", messages: [{ id: "o1", role: "tutor", content: "Ancien cours.\n\n" + lecon }] },
    { id: "s-new", lessonId: "functions-write", updatedAt: "2026-11-12T10:00:00Z", messages: [
      { id: "n1", role: "tutor", content: "**Ce qu'on va faire**\nUne fonction.\n\n" + lecon },
      { id: "n2", role: "tutor", content: "Erreur", error: true }
    ] },
    { id: "s-bilan", lessonId: "variables-types", updatedAt: "2026-11-01T10:00:00Z", status: "completed", messages: [
      { id: "b1", role: "tutor", content: "Bilan.\n\n```kenobi-bilan\nstatut: acquise\nacquis: affecter une variable\nacquis: lire un type\n```" }
    ] }
  ];
  const theory = C.lessonTheory(copy, "functions-write");
  assert.deepEqual([theory.text, theory.objective, theory.criteria, theory.sessionId], ["**Ce qu'on va faire**\nUne fonction.", "Écrire une fonction", ["def", "return"], "s-new"]);
  // The open session comes first, even when another one of the lesson is more recent.
  assert.equal(C.lessonTheory(copy, "functions-write", "s-old").text, "Ancien cours.");
  assert.equal(C.lessonTheory(copy, "variables-types"), null);
  const [before, after] = C.lessonNeighbours(copy, "functions-write");
  assert.equal(C.getLessons(copy)[C.getLessons(copy).findIndex((lesson) => lesson.id === "functions-write") - 1].id, before.id);
  assert.ok(after.moduleTitle);
  const lessons = C.getLessons(copy);
  assert.deepEqual(C.lessonNeighbours(copy, lessons[0].id)[0], null);
  assert.deepEqual(C.lessonNeighbours(copy, lessons[lessons.length - 1].id)[1], null);
  assert.deepEqual(C.lessonNeighbours(copy, "absente"), [null, null]);
  assert.deepEqual(C.sessionBilan(copy.sessions[2]).acquis, ["affecter une variable", "lire un type"]);
  assert.equal(C.sessionBilan(copy.sessions[0]), null);
});

const loneSurrogate = (text) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

test("text is cut by code points, never inside an emoji the server could not save", () => {
  const memory = { facts: [] };
  const [kept] = C.rememberFacts(memory, { retenir: [`${"a".repeat(239)}😀😀`] });
  assert.equal(Array.from(kept).length, 240);
  assert.ok(kept.endsWith("😀") && !loneSurrogate(memory.facts[0]));
  // What a run leaves in the conversation or sends to Kenobi: command, error, output, code, expected result.
  const run = {
    ...failingRun,
    cmd: `${"x".repeat(299)}😀😀`,
    code: "😀".repeat(5000),
    output: `${"😀".repeat(5000)}\n  File "exercice.py", line 3, in <module>\nValueError: ${"x".repeat(239)}😀😀`
  };
  const record = C.runRecord(run);
  assert.equal(Array.from(record.cmd).length, 300);
  assert.equal(Array.from(record.errorMessage).length, 240);
  assert.ok(!loneSurrogate(record.cmd) && !loneSurrogate(record.errorMessage));
  assert.ok(!loneSurrogate(C.formatRunForKenobi(run, { reason: "exercise", attempt: 2, expected: `a${"😀".repeat(400)}` })));
  const cut = C.truncateLines("😀".repeat(5000), { max: 1000 });
  assert.match(cut, /sortie coupée/);
  assert.ok(!loneSurrogate(cut));
  assert.equal(C.truncateLines("😀".repeat(400), { max: 1000 }), "😀".repeat(400));
  assert.ok(!loneSurrogate(C.cleanFileName(`${"a".repeat(119)}😀😀.py`)));
});

test("facts Kenobi asks to remember join the course memory once", () => {
  const memory = { facts: ["préfère les exemples de jeux"] };
  const blocks = C.extractKenobiBlocks("Noté.\n\n```kenobi-memoire\nretenir: veut créer des outils pour sa classe\nretenir: Préfère les exemples de jeux\noublier: inconnu\n```").blocks;
  assert.equal(blocks[0].type, "memoire");
  assert.deepEqual(C.rememberFacts(memory, blocks[0].fields), ["veut créer des outils pour sa classe", "Préfère les exemples de jeux"]);
  assert.deepEqual(memory.facts, ["veut créer des outils pour sa classe", "Préfère les exemples de jeux"]);
  C.rememberFacts(memory, { oublier: ["veut créer des outils pour sa classe"] });
  assert.deepEqual(memory.facts, ["Préfère les exemples de jeux"]);
});

const quizReply = (id, more = "") => ({ id, role: "tutor", content: `Qu'affiche \`print(fruits[-1])\` ?${more}\n\n\`\`\`kenobi-qcm\nchoix: \`pomme\`\nchoix: \`figue\`\nchoix: une erreur IndexError\nréponse: 2\nexplication: L'indice -1 désigne le dernier élément.\n\`\`\`` });

test("the course ends with a ready block, and answer buttons are read with their labels", () => {
  const course = "**Ce qu'on va faire** : une liste.\n\n```kenobi-lecon\nobjectif: Lire une liste\ncritere: Afficher un élément\n```\n\n```kenobi-prêt\nbouton: C'est parti !\n```";
  const parsed = C.extractKenobiBlocks(course);
  assert.equal(parsed.text, "**Ce qu'on va faire** : une liste.");
  assert.deepEqual(parsed.blocks.map((block) => block.type), ["lecon", "pret"]);
  assert.deepEqual(C.replyLabels(parsed.blocks[1].fields, ["C’est parti !"]), ["C’est parti !"]);
  assert.deepEqual(C.replyLabels({}, ["C’est parti !"]), ["C’est parti !"]);
  const buttons = C.extractKenobiBlocks("On continue ?\n\n```kenobi-boutons\nbouton: Oui, la suite\nbouton: oui,  la suite\nbouton: Encore un exemple\nbouton: Un\nbouton: De trop\n```").blocks[0];
  assert.equal(buttons.type, "boutons");
  assert.deepEqual(C.replyLabels(buttons.fields), ["Oui, la suite", "Encore un exemple", "Un"]);
  const session = { messages: [{ id: "a", role: "tutor", content: course }] };
  assert.ok(C.isLastMessage(session, "a"));
  session.messages.push({ id: "b", role: "user", content: "C’est parti !" });
  assert.ok(!C.isLastMessage(session, "a"));
  assert.ok(!C.isLastMessage({ messages: [] }, "a"));
});

test("a QCM knows its right option whatever the way Kenobi names it", () => {
  const options = ["`pomme`", "`figue`", "une erreur IndexError"];
  for (const [value, expected] of [["2", 1], ["2.", 1], ["2 — `figue`", 1], ["B", 1], ["b)", 1], ["c", 2], ["`figue`", 1], ["Figue", 1],
    ["une erreur indexerror", 2], ["4", -1], ["", -1], ["la deuxième", -1]]) {
    assert.equal(C.quizAnswerIndex(value, options), expected, value);
  }
  // Numbers as options: the text is found when it is not a position.
  assert.equal(C.quizAnswerIndex("5", ["6", "5", "4"]), 1);
  assert.equal(C.quizAnswerIndex("2 lignes", ["1 ligne", "3 lignes", "2 lignes"]), 2);
  assert.equal(C.quizAnswerIndex("a = 5", ["b = 5", "a = 5"]), 1);
  // The option written exactly like the answer comes before one that only looks like it.
  assert.equal(C.quizAnswerIndex("true", ["`True`", "`true`", "`TRUE`"]), 1);
  assert.equal(C.quizAnswerIndex("`\"12\"`", ["`12`", "\"12\"", "une erreur"]), 1);
  // A one-letter option is its own text before being a position.
  assert.equal(C.quizAnswerIndex("c", ["c", "une erreur IndexError", "rien"]), 0);
  assert.equal(C.quizAnswerIndex("C)", ["c", "une erreur IndexError", "rien"]), 2);
  assert.equal(C.quizAnswerIndex("d", ["a", "b", "c"]), -1);
});

test("QCM options are mixed the same way every time, and the right one moves between messages", () => {
  const fields = C.extractKenobiBlocks(quizReply("q1").content).blocks[0].fields;
  assert.deepEqual(fields.choix, ["`pomme`", "`figue`", "une erreur IndexError"]);
  const quiz = C.quizOf(fields, "q1");
  assert.deepEqual(C.quizOf(fields, "q1"), quiz);
  assert.equal(quiz.judged, true);
  assert.equal(quiz.explanation, "L'indice -1 désigne le dernier élément.");
  assert.deepEqual([...quiz.options.map((option) => option.text)].sort(), [...fields.choix].sort());
  assert.deepEqual(quiz.options.filter((option) => option.correct).map((option) => option.text), ["`figue`"]);
  const places = new Set(Array.from({ length: 40 }, (_, index) => C.quizOf(fields, `message-${index}`).options.findIndex((option) => option.correct)));
  assert.deepEqual([...places].sort(), [0, 1, 2]);
  assert.equal(C.quizOf({ choix: ["seul"] }, "x"), null);
  assert.equal(C.quizOf({ choix: ["a", "b", "c"], reponse: "peut-être" }, "x").judged, false);
});

test("a QCM card always asks its question, once", () => {
  const reply = "```python\nprint(len([1, 2]))\n```\n\n```kenobi-qcm\nquestion: Qu'affiche ce `print` ?\nchoix: 1\nchoix: 2\nchoix: 3\nreponse: 2\n```";
  const { text, blocks } = C.extractKenobiBlocks(reply);
  const quiz = C.quizOf(blocks[0].fields, "q");
  assert.equal(quiz.question, "Qu'affiche ce `print` ?");
  assert.equal(C.quizPrompt(quiz, text), "Qu'affiche ce `print` ?");
  // Already asked in the text above the card: not twice.
  assert.equal(C.quizPrompt(quiz, "Bien vu. Qu’affiche ce print ?"), "");
  // Asked nowhere: the options never stand alone.
  const bare = C.quizOf({ choix: ["1", "2"], reponse: "2" }, "q");
  const plain = "Quelle est la bonne réponse ?";
  assert.equal(C.quizPrompt(bare, "Bien vu."), plain);
  assert.equal(C.quizPrompt(bare, "Que vaut `x` ?"), "");
  // The « ? » of a program asks nothing, and the options do not answer « On continue ? ».
  assert.equal(C.quizPrompt(bare, "Regarde.\n\n```js\nconst x = a ? b : c;\n```"), plain);
  assert.equal(C.quizPrompt(bare, "Regarde `a ? b : c`."), plain);
  assert.equal(C.quizPrompt(bare, "Bien vu ! On continue ?\n\n```python\nprint(1)\n```"), plain);
  assert.equal(C.quizPrompt(bare, "Bien vu ! **On continue ?**"), plain);
  assert.equal(C.quizPrompt(bare, "On continue ? Que vaut `x` ?\n\n```python\nx = 1\n```"), "");
});

test("a question asked in the text in nearly the same words is not asked again by the card, another one is", () => {
  const shown = (question, text) => C.quizPrompt({ question }, text);
  for (const [question, text] of [
    ["Quelle est la sortie du programme ?", "Quelle est la sortie ?"],
    ["Quelle est la sortie ?", "Bien vu. À ton avis, **quelle est la sortie de ce code ?**\n\n```python\nprint(1)\n```"],
    ["Que va afficher `print(x)` ?", "Que va afficher le print(x) ci-dessus\u00a0?"],
    ["Qu’affiche ce programme ?", "Qu'affiche l'extrait suivant ?"]
  ]) assert.equal(shown(question, text), "", question);
  for (const [question, text] of [
    ["Que vaut `y` après la boucle ?", "Que vaut `x` après la boucle ? 3. Et ensuite :"],
    ["Que vaut `d` ?", "Que vaut `l` ?"],
    ["Que vaut `code` ?", "Que vaut `la` ?"],
    ["Que vaut `a - b` ?", "Que vaut `a + b` ?"],
    ["Que renvoie `f(1)` ?", "Que renvoie `f(2)` ?"],
    ["Que renvoie `type(\"12\")` ?", "Que renvoie `type(12)` ? `int`. Et ici :"],
    ["Que vaut `True` ?", "Que vaut `true` ?"],
    ["Que vaut `x` après la boucle ?", "Que vaut `x` ?"],
    ["Quelle est la sortie ?", "Voici quelle est la sortie : 12."],
    ["Ce code ?", "Prêt ?"]
  ]) assert.equal(shown(question, text), question, text);
});

test("a QCM without two different choices stays in the text, to be answered in words", () => {
  const read = (body) => C.extractKenobiBlocks(`Regarde.\n\n\`\`\`kenobi-qcm\n${body}\n\`\`\`\n\nÀ toi.`);
  assert.deepEqual(read("question: Que vaut `x` ?\nchoix: 12\nreponse: 1\nexplication: 3 fois 4,\ndonc 12"),
    { text: "Regarde.\n\nQue vaut `x` ?\n- 12\n\nÀ toi.", blocks: [], pending: false }, "its answer is not given away");
  assert.equal(read("question: Que vaut x ?\nA. 12\nB : 13\nchoix 3: 14\nréponse: A").text, "Regarde.\n\nQue vaut x ?\nA. 12\nB : 13\nchoix 3: 14\n\nÀ toi.");
  assert.equal(read("question: Que vaut x ?\nréponse: 2\n- 12\n- 13").text, "Regarde.\n\nQue vaut x ?\n- 12\n- 13\n\nÀ toi.", "nothing named its choices");
  assert.equal(read("choix:\n- oui\n- oui\nreponse: 1").text, "Regarde.\n\n- oui\n- oui\n\nÀ toi.", "the same choice twice is one choice");
  assert.equal(read("choix: oui\nchoix: non").blocks.length, 1, "two choices are enough");
  // It takes the place of nothing: the QCM before it still waits for its click.
  const session = { status: "active", messages: [quizReply("q1"), { id: "q2", role: "tutor", content: "Et là ?\n\n```kenobi-qcm\nchoix: 12\n```" }] };
  assert.equal(C.latestQuiz(session), "q1");
  assert.equal(C.messageQuiz(session.messages[1]), null);
});

test("a reply has one QCM to click: a second one stays in the text", () => {
  const quiz = (question, right) => `\`\`\`kenobi-qcm\nquestion: ${question}\nchoix: a\nchoix: b\nreponse: ${right}\n\`\`\``;
  const { text, blocks } = C.extractKenobiBlocks(`Deux questions.\n\n${quiz("Un ?", 1)}\n\n${quiz("Deux ?", 2)}`);
  assert.deepEqual(blocks.map((block) => block.fields.question), ["Un ?"], "a click is judged by the QCM it was made on");
  assert.equal(text, "Deux questions.\n\nDeux ?\n- a\n- b");
});

test("the same choice written twice is one option, and the click and the message tell the same verdict", () => {
  for (const [reponse, right] of [["1", "Oui"], ["2", "Oui"], ["3", "Non"], ["Non", "Non"]]) {
    for (const seed of ["a", "b", "c", "d"]) {
      const quiz = C.quizOf({ choix: ["Oui", "Oui", "Non"], reponse }, seed);
      assert.deepEqual(quiz.options.map((option) => option.text).sort(), ["Non", "Oui"], reponse);
      assert.deepEqual(quiz.options.filter((option) => option.correct).map((option) => option.text), [right], reponse);
      for (const option of quiz.options) assert.equal(/: c'est la bonne réponse/.test(C.formatQuizAnswer(quiz, option.text)), option.correct);
    }
  }
  assert.equal(C.quizOf({ choix: ["Oui", "Oui"], reponse: "1" }, "a"), null);
  // Case, quotes and type matter in code: these are different choices.
  assert.equal(C.quizOf({ choix: ["`True`", "`true`", "`\"True\"`"], reponse: "1" }, "a").options.length, 3);
  // A choice too many is still a choice: the right one is not left out.
  const long = C.quizOf({ choix: ["1", "2", "3", "4", "aucun"], reponse: "5" }, "a");
  assert.deepEqual([long.options.length, long.options.find((option) => option.correct).text], [5, "aucun"]);
});

test("a QCM is answered once, with the newest one alone waiting for a click", () => {
  const session = { messages: [quizReply("q1")] };
  const quiz = C.messageQuiz(session.messages[0]);
  assert.equal(C.latestQuiz(session), "q1");
  assert.equal(C.quizAnswer(session, "q1"), null);
  assert.equal(C.formatQuizAnswer(quiz, "`figue`"), "[QCM — il a choisi « `figue` » : c'est la bonne réponse. L'interface le lui a dit et a montré l'explication.]");
  assert.equal(C.formatQuizAnswer(quiz, "`pomme`"), "[QCM — il a choisi « `pomme` » : ce n'est pas la bonne réponse, qui était « `figue` ». L'interface le lui a dit et a montré l'explication.]");
  assert.match(C.formatQuizAnswer(C.quizOf({ choix: ["a", "b"] }, "x"), "a"), /ne connaît pas la bonne réponse/);
  const answer = { id: "a1", role: "user", content: "[QCM — …]", qcm: { messageId: "q1", choice: "`pomme`", correct: false } };
  session.messages.push(answer, quizReply("q2", " Et maintenant ?"));
  assert.equal(C.quizAnswer(session, "q1"), answer);
  assert.equal(C.latestQuiz(session), "q2");
  // A QCM changes nothing to the instruction in progress.
  const tasks = { messages: [exerciseMessage, quizReply("q3")] };
  assert.equal(C.openTask(tasks).messageId, "m1");
  assert.equal(C.messageQuiz({ id: "x", role: "tutor", content: "Rien." }), null);
  assert.equal(C.messageQuiz({ ...quizReply("p"), pending: true }), null);
});

test("a yes/no question is told apart from a question to answer in words", () => {
  for (const question of ["Prêt ?", "On continue ?", "Tu veux un autre exemple ?", "Tu veux que je t’explique autrement ?",
    "Est-ce que c’est clair ?", "Tu voulais dire « prédire » ?", "**C’est clair** pour toi ?", "Ok, on passe à la suite ?"]) {
    assert.ok(C.closedQuestion(C.closingQuestion(question)), question);
  }
  for (const question of ["Qu’affiche ce code ?", "Pourquoi `liste[4]` provoque-t-il une erreur ?", "Tu préfères un QCM ou un exercice ?",
    "Avec `age = 15`, quelle ligne s’affiche ?", "Tu vois pourquoi ?", "Combien de lignes affiche `range(1, 10, 4)` ?"]) {
    assert.ok(!C.closedQuestion(C.closingQuestion(question)), question);
  }
  assert.equal(C.closingQuestion("Bien vu : `x.append(3)` ajoute **à la fin**.\n\nTu veux un autre exemple ?"), "Tu veux un autre exemple ?");
  assert.equal(C.closingQuestion("Voici :\n```python\nprint('ok ?')\n```"), "");
  assert.equal(C.closingQuestion("Prêt ? Alors lance."), "");
  assert.equal(C.closingQuestion("Vraiment ??"), "?");
  const start = Date.now();
  assert.equal(C.closingQuestion("un mot ".repeat(20000)), "");
  assert.ok(Date.now() - start < 1000, `${Date.now() - start} ms for a long line without punctuation`);
});

test("answers in one click are offered when Kenobi asks a yes/no question without buttons", () => {
  const reply = (content, extra = {}) => ({ id: "r", role: "tutor", content, ...extra });
  const offer = (message, more = {}) => C.fallbackReplies({ status: "active", messages: [{ id: "u", role: "user", content: "?" }, message], ...more }, message);
  assert.deepEqual(offer(reply("Bien vu. Tu veux un autre exemple ?")), ["Oui", "Non"]);
  assert.deepEqual(offer(reply("Qu’affiche ce code ?\n\n```python\nprint(2 * 3)\n```\n\nÀ ton avis, quelle valeur ?")), []);
  assert.deepEqual(offer(reply("Voilà la différence entre `print` et `return`.")), ["On continue"]);
  // Kenobi's own buttons, a QCM, an instruction or the start of practice: nothing more to offer.
  assert.deepEqual(offer(reply("On continue ?\n\n```kenobi-boutons\nbouton: Oui\nbouton: Encore un exemple\n```")), []);
  assert.deepEqual(offer(quizReply("r")), []);
  assert.deepEqual(offer(reply("**Écris une boucle**.\n\n```kenobi-exercice\nattendu: 1, 2 et 3\n```")), []);
  assert.deepEqual(offer(reply("Des questions ?\n\n```kenobi-pret\nbouton: C'est parti !\n```")), []);
  assert.deepEqual(offer(reply("Acquis.\n\n```kenobi-bilan\nstatut: acquise\n```")), []);
  assert.deepEqual(offer(reply("Encore fragile.\n\n```kenobi-bilan\nstatut: a-consolider\n```")), ["On continue"]);
  // While an instruction is open, he works in the editor: only a yes/no question gets its buttons.
  const working = { status: "active", messages: [exerciseMessage, { id: "u", role: "user", content: "C’est quoi range ?" }] };
  const answer = reply("`range` produit une suite de nombres.");
  assert.deepEqual(C.fallbackReplies({ ...working, messages: [...working.messages, answer] }, answer), []);
  const hint = reply("Tu veux un indice ?");
  assert.deepEqual(C.fallbackReplies({ ...working, messages: [...working.messages, hint] }, hint), ["Oui", "Non"]);
  // Only under the last, complete message of an open session.
  const message = reply("Tu veux un autre exemple ?");
  assert.deepEqual(C.fallbackReplies({ status: "active", messages: [message, { id: "u2", role: "user", content: "Oui" }] }, message), []);
  assert.deepEqual(offer(message, { status: "completed" }), []);
  for (const flag of ["pending", "error", "stopped"]) assert.deepEqual(offer(reply("Tu veux un autre exemple ?", { [flag]: true })), [], flag);
});

test("a course says what it works with: terminal, language, default file", () => {
  assert.deepEqual(C.courseTools({ id: "python" }), { label: "Python", file: "exercice.py", runs: true, terminal: true, language: "python" });
  assert.equal(C.courseTools({ id: "autre-cours" }).terminal, false);
  const git = C.courseTools({ tools: { terminal: true, language: "shell", file: "" } });
  assert.deepEqual([git.terminal, git.language, git.file, git.runs], [true, "shell", "exercice.sh", false]);
  assert.deepEqual([C.courseTools({ tools: { terminal: true, language: "cobol" } }).language, C.courseTools({ tools: { terminal: false } }).language], ["autre", ""]);
  assert.equal(C.courseTools({ tools: { terminal: true, language: "javascript", file: "app.js" } }).file, "app.js");
  assert.deepEqual([C.courseMonogram({ shortTitle: "Python" }), C.courseMonogram({ title: "Git et GitHub" }), C.courseMonogram({ shortTitle: "Réseaux" }), C.courseMonogram({})], ["Py", "Ge", "Re", "Co"]);
});

test("a C++ exercise keeps its language from the editor to the tutor", () => {
  const course = { tools: { terminal: true, language: "cpp" } };
  const tools = C.courseTools(course);
  assert.deepEqual([tools.label, tools.file, tools.runs], ["C++", "exercice.cpp", true]);
  assert.equal(C.courseEmblem(course).value, "C++");
  assert.equal(C.attachedFileLanguage("fare.h"), "cpp");
  assert.equal(C.attachedFileLanguage("main.cpp"), "cpp");
  const cmd = "cd lesson && clang++ -std=c++20 exercice.cpp -o demo && ./demo";
  assert.ok(C.isCourseCommand(cmd, "cpp"));
  assert.ok(C.isCourseCommand("ctest --test-dir build", "cpp"));
  assert.ok(!C.isCourseCommand("echo g++", "cpp"));
  const text = C.formatRunForKenobi({ cmd, file: tools.file, code: "int main() {}", exit: 0, output: "" });
  assert.match(text, /```cpp\nint main\(\) \{\}/);
});

test("what Kenobi follows in the terminal depends on the course", () => {
  assert.ok(C.isCourseCommand("python3 exercice.py", "python"));
  assert.ok(!C.isCourseCommand("git status", "python"));
  for (const command of ["node exercice.js", "npm test", "./outil.mjs", "npx vitest"]) assert.ok(C.isCourseCommand(command, "javascript"), command);
  assert.ok(!C.isCourseCommand("python3 a.py", "javascript"));
  assert.ok(C.isCourseCommand("git status", "shell"));
  assert.ok(C.isCourseCommand("gcc main.c && ./a.out", "autre"));
  assert.ok(!C.isCourseCommand("ls", ""));
  assert.ok(C.isReplCommand("node"));
  assert.ok(!C.isReplCommand("node exercice.js"));
  const check = C.formatCheckForKenobi("$ git status\nOn branch main\ntoken ghp_abcdefghijklmnopqrstuvwxyz123456", { attempt: 2, expected: "un commit" });
  assert.match(check, /^\[Exécution — tentative n° 2 pour la consigne en cours\. Attendu : « un commit »\.\]/);
  assert.match(check, /On branch main/);
  assert.doesNotMatch(check, /ghp_abcdefghij/);
});

test("a closed block of an unknown kind keeps the text around it, only a block never closed hides what follows", () => {
  const unknown = "Salut.\n\n```kenobi-inconnu\nx: 1\n```\n\nLa suite de la réponse.";
  assert.deepEqual(C.extractKenobiBlocks(unknown), { text: unknown, blocks: [], pending: false });
  const known = C.extractKenobiBlocks("Salut.\n\n```kenobi-pret\nbouton: Go\n```\n\nLa suite de la réponse.");
  assert.deepEqual([known.text, known.blocks.map((block) => block.type), known.pending], ["Salut.\n\nLa suite de la réponse.", ["pret"], false]);
  const mixed = C.extractKenobiBlocks("A\n```kenobi-foo\nx\n```\nB\n```kenobi-qcm\nchoix: a");
  assert.deepEqual([mixed.text, mixed.blocks, mixed.pending], ["A\n```kenobi-foo\nx\n```\nB", [], true]);
  assert.equal(C.extractKenobiBlocks("Voilà.\n```kenobi-exercice\nfichier: a").pending, true);
  assert.deepEqual(C.extractKenobiBlocks("```kenobi-constructor\nx\n```").blocks, []);
  const start = Date.now();
  C.extractKenobiBlocks("```kenobi-" + "a".repeat(200000));
  assert.ok(Date.now() - start < 1000, "a long line of letters must not make the match quadratic");
});

test("the vocabulary of the blocks is the one of the tutor (shared.js, generated from tutor.py)", () => {
  const shared = require("../browser/shared.js");
  const tutor = shared.tutor;
  assert.deepEqual(C.SKILL_LEVELS, shared.memory.SKILL_LEVELS);
  assert.deepEqual(C.BLOCK_KINDS, tutor.BLOCK_KINDS);
  assert.deepEqual(C.FIELD_ALIASES, tutor.FIELD_ALIASES);
  assert.deepEqual([...C.MULTI_FIELDS].sort(), [...tutor.MULTI_FIELDS].sort());
  const reading = (word) => {
    const value = C.stripAccents(word).toLowerCase().trim();
    const found = tutor.VERDICT_PATTERNS.find(([, pattern]) => new RegExp(pattern).test(value));
    return value && found ? found[0] : null;
  };
  for (const word of ["reussi", "Réussie", "ok", "juste", "correct", "valide", "presque", "Presque !", "pas encore", "non", "raté", "échec",
    "incorrect", "faux", "sortie-juste", "Sortie juste", "consigne non respectée", "consigne-incomplète", "incomplet", "peut-être", ""]) {
    assert.equal(C.verdictOf({ resultat: word }), reading(word), word);
  }
});

test("the progress percentage rounds halves up, like the memory of the course", () => {
  const withDone = (done, total) => ({ modules: [{ id: "m", lessons: Array.from({ length: total }, (_, index) => ({ id: `l${index}`, status: index < done ? "done" : "todo" })) }] });
  for (const [done, total, expected] of [[1, 8, 13], [5, 8, 63], [23, 40, 58], [0, 8, 0], [8, 8, 100], [1, 3, 33], [2, 3, 67], [0, 0, 0]]) {
    assert.equal(C.getProgress(withDone(done, total)).percent, expected, `${done} / ${total}`);
  }
});
