(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KenobiCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PYTHON_KEYWORDS = new Set("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield".split(" "));
  const PYTHON_BUILTINS = new Set("print len range str int float bool list dict set tuple input open sum min max enumerate zip type isinstance sorted abs round".split(" "));
  const TUTOR_ROLES = new Set(["tutor", "assistant", "kenobi"]);
  const LANGUAGE_LABELS = {
    python: "Python", py: "Python", python3: "Python", cpp: "C++", "c++": "C++",
    text: "Sortie", txt: "Sortie", output: "Sortie", sortie: "Sortie", console: "Console", pycon: "Console",
    bash: "Terminal", sh: "Terminal", shell: "Terminal", zsh: "Terminal",
    json: "JSON", csv: "CSV", sql: "SQL", html: "HTML", css: "CSS", javascript: "JavaScript", js: "JavaScript",
    typescript: "TypeScript", markdown: "Markdown", yaml: "YAML", toml: "TOML", ini: "Réglages", xml: "XML",
    powershell: "PowerShell", texte: "Texte"
  };
  const OUTPUT_LANGUAGES = new Set(["text", "txt", "output", "sortie", "console", "pycon"]);
  const BLOCK_KINDS = {
    lecon: "lecon", "leçon": "lecon", bilan: "bilan", revision: "revision", "révision": "revision",
    exercice: "exercice", exercise: "exercice", verdict: "verdict", memoire: "memoire", "mémoire": "memoire", memory: "memoire",
    pret: "pret", "prêt": "pret", ready: "pret", qcm: "qcm", quiz: "qcm", boutons: "boutons", bouton: "boutons", buttons: "boutons",
    rappel: "rappel", recall: "rappel"
  };
  // « revision » and « revu »: the spaced reviews from before the module recaps. Replies already saved still carry
  // them; they are read, and nothing files them in the memory any more.
  const MULTI_FIELDS = new Set(["critere", "acquis", "a_revoir", "revision", "revu", "preuve", "retenir", "oublier", "choix", "bouton",
    "profil", "competence", "difficulte"]);
  // The verdict on a run: the title of its card in the conversation, the chip in the terminal bar, its tone and its
  // sound. « sortie-juste » : the output is right but the instruction is not quite followed (the right sound, the
  // instruction stays open). « presque » only exists in sessions from before 2026-12-02.
  const VERDICTS = {
    reussi: { label: "Réussi", title: "Bravo, c’est réussi !", short: "Bravo, c’est réussi !", tone: "ok", sound: "success" },
    "sortie-juste": { label: "Sortie juste", title: "La sortie est juste, mais ce n’est pas encore la consigne", short: "Sortie juste, consigne à revoir", tone: "near", sound: "success" },
    presque: { label: "Presque", title: "Presque : pas encore réussi", short: "Presque", tone: "near", sound: "error" },
    "pas-encore": { label: "Pas encore", title: "Pas encore réussi", short: "Pas encore réussi", tone: "miss", sound: "error" }
  };
  const FIELD_ALIASES = {
    criteres: "critere", critere: "critere", criterion: "critere",
    acquis: "acquis", acquise: "acquis",
    a_revoir: "a_revoir", arevoir: "a_revoir", fragile: "a_revoir",
    revision: "revision", revisions: "revision",
    revu: "revu", revue: "revu",
    profil: "profil", profils: "profil", profile: "profil",
    competence: "competence", competences: "competence",
    difficulte: "difficulte", difficultes: "difficulte",
    preuve: "preuve", preuves: "preuve",
    objectif: "objectif", but: "objectif",
    statut: "statut", status: "statut",
    prochaine_etape: "prochaine_etape", suite: "prochaine_etape",
    resume: "resume", journal: "resume",
    fichier: "fichier", file: "fichier",
    attendu: "attendu", expected: "attendu", sortie_attendue: "attendu",
    resultat: "resultat", result: "resultat", verdict: "resultat",
    retenir: "retenir", note: "retenir", retiens: "retenir", oublier: "oublier",
    choix: "choix", option: "choix", options: "choix", proposition: "choix", propositions: "choix",
    reponse: "reponse", bonne_reponse: "reponse", answer: "reponse", correct: "reponse",
    explication: "explication", explanation: "explication", pourquoi: "explication",
    bouton: "bouton", boutons: "bouton", button: "bouton", question: "question"
  };
  const KNOWN_FIELDS = new Set(Object.values(FIELD_ALIASES));

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function stripAccents(value) {
    return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  // « 0 ligne », « 1 ligne », « 2 lignes » : French keeps the singular up to one. `shown` is the number as displayed.
  function plural(count, word, shown = count) {
    return `${shown} ${word}${count > 1 ? "s" : ""}`;
  }

  const ERROR_TEXT = Object.freeze({
    noAnswer: "Pas de réponse : vérifie ta connexion, puis réessaie.",
    http: "Le serveur n’a pas répondu correctement : réessaie dans un instant.",
    unexpected: "Quelque chose n’a pas marché : réessaie dans un instant."
  });
  const BROWSER_ERROR_NAMES = /^(TypeError|SyntaxError|RangeError|ReferenceError|EvalError|URIError|AggregateError)$/;
  const NETWORK_FAILURE = /fetch|network|load failed|body stream|connection|terminated|socket|time ?out/i;

  // What the browser itself throws (a failed fetch, a refused clipboard or microphone, a bug) is English and means nothing
  // to the learner. The name is tested, not instanceof: the error may come from another realm.
  function isBrowserError(error) {
    if (!error || typeof error !== "object") return true;
    return BROWSER_ERROR_NAMES.test(String(error.name || "")) || error.constructor?.name === "DOMException";
  }

  // The sentence to show for a caught error: the application's own (an Error written in French, an answer of the server)
  // as it is, the browser's replaced by a fixed one. The detail goes to the console, never the text of a SyntaxError
  // (it can quote what was parsed) nor a message of ours.
  function userMessage(error, fallback = ERROR_TEXT.unexpected) {
    if (!isBrowserError(error)) return String(error.message || "").trim() || fallback;
    const name = String(error?.name || typeof error);
    const detail = /^(TypeError|RangeError|ReferenceError)$/.test(name) ? String(error.message || "") : "";
    globalThis.console?.warn?.("Kenobi : erreur du navigateur", name, detail);
    return name === "TypeError" && NETWORK_FAILURE.test(detail) ? ERROR_TEXT.noAnswer : fallback;
  }

  // A failed answer with no sentence of its own (a proxy answering in HTML): the learner reads a sentence, the status
  // goes to the console.
  function httpError(response, data) {
    const own = typeof data?.error === "string" ? data.error.trim() : "";
    if (!own) globalThis.console?.warn?.("Kenobi : réponse HTTP", response?.status);
    return new Error(own || ERROR_TEXT.http);
  }

  // Cuts by code points: a UTF-16 cut inside an emoji leaves a lone surrogate, which the server cannot write as UTF-8.
  function clip(value, max) {
    const text = String(value ?? "");
    return text.length > max ? Array.from(text).slice(0, max).join("") : text;
  }

  // Inline Markdown on escaped text: code spans and safe links are set aside first (emphasis must never edit an
  // address, so only the text of a link gets emphasis), then emphasis, then everything is put back. The text of a link
  // stops at the next « [ » and its address at the next « ]( »: a line full of openings is not read again from each.
  function inlineMarkdown(value) {
    const spans = [];
    const keep = (html) => `\u0000${spans.push(html) - 1}\u0000`;
    let html = escapeHtml(value)
      .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`))
      .replace(/\[([^[\]\n]+)\]\((https?:\/\/(?:[^\s)\]]|\](?!\())+)\)/g, (_, label, url) =>
        `${keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">`)}${label}${keep("</a>")}`);
    html = html
      .replace(/\*\*([^*\n](?:[^*\n]|\*(?!\*))*?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^\w])__([^_\n]+?)__(?=[^\w]|$)/g, "$1<strong>$2</strong>")
      .replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?=[^*\w]|$)/g, "$1<em>$2</em>")
      .replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?=[^\w]|$)/g, "$1<em>$2</em>");
    return html.replace(/\u0000(\d+)\u0000/g, (_, index) => spans[Number(index)]);
  }

  function languageLabel(language) {
    const key = String(language || "").toLowerCase();
    return LANGUAGE_LABELS[key] || (key ? key : "Code");
  }

  function isOutputLanguage(language) {
    return OUTPUT_LANGUAGES.has(String(language || "").toLowerCase());
  }

  function defaultCodeRenderer(content, language) {
    return `<pre><code>${highlightCode(content, language)}</code></pre>`;
  }

  function splitTableRow(line) {
    return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
  }

  const TABLE_RULE = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?$/;
  const LIST_ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(\S.*|)$/;
  // Each quote narrows its text, and a browser gives up on very deep pages: past this depth, quotes no longer nest.
  const QUOTE_DEPTH = 6;

  // Takes the quote marks off the start of a line, `most` at most: [how many came off, what they quote].
  function unquote(line, most = Infinity) {
    const mark = /\s*>\s?/y;
    let depth = 0;
    let from = 0;
    while (depth < most && mark.test(line)) {
      depth += 1;
      from = mark.lastIndex;
    }
    return [depth, line.slice(from)];
  }

  // Small, safe Markdown renderer for tutor messages (escape first, never trust HTML). One pass over the lines: a quote
  // inside a quote is a greater depth, not another call.
  function renderMarkdown(source, options = {}) {
    const renderCode = options.code || defaultCodeRenderer;
    const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let depth = 0;
    let paragraph = [];
    const flush = () => {
      if (!paragraph.length) return;
      out.push(`<p>${inlineMarkdown(paragraph.join("\n")).replace(/\n/g, "<br>")}</p>`);
      paragraph = [];
    };
    const quoteTo = (wanted) => {
      if (wanted === depth) return;
      flush();
      const steps = Math.min(wanted, QUOTE_DEPTH) - Math.min(depth, QUOTE_DEPTH);
      out.push((steps > 0 ? "<blockquote>" : "</blockquote>").repeat(Math.abs(steps)));
      depth = wanted;
    };
    // A line as the quotes now open read it; null past the end, or where one of them stops.
    const quoted = (at) => {
      const [found, text] = at < lines.length ? unquote(lines[at], depth) : [];
      return found === depth ? text : null;
    };
    let index = 0;
    let next;
    while (index < lines.length) {
      const [marks, line] = unquote(lines[index]);
      quoteTo(marks);
      const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/);
      if (fence) {
        flush();
        const marker = fence[1];
        const body = [];
        index += 1;
        while ((next = quoted(index)) !== null && !next.trim().startsWith(marker)) {
          body.push(next);
          index += 1;
        }
        if (next !== null) index += 1;
        while (body.length && !body[body.length - 1]) body.pop();
        out.push(renderCode(body.slice(body.findIndex(Boolean)).join("\n"), fence[2] || ""));
        continue;
      }
      if (!line.trim()) { flush(); index += 1; continue; }
      const heading = line.match(/^\s*(#{1,6})\s+(\S.*)$/);
      if (heading) {
        flush();
        const level = heading[1].length <= 2 ? 3 : 4;
        out.push(`<h${level}>${inlineMarkdown(heading[2].trimEnd().replace(/^(.*\S)\s+#+$/, "$1"))}</h${level}>`);
        index += 1;
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push("<hr>"); index += 1; continue; }
      if (line.includes("|") && TABLE_RULE.test((quoted(index + 1) || "").trim())) {
        flush();
        const head = splitTableRow(line);
        index += 2;
        const rows = [];
        while ((next = quoted(index)) !== null && next.includes("|")) {
          rows.push(splitTableRow(next));
          index += 1;
        }
        // One empty cell stands for all those a short row does not have.
        const cells = (row) => row.slice(0, head.length).map((cell) => `<td>${inlineMarkdown(cell)}</td>`).join("")
          + (row.length < head.length ? `<td colspan="${head.length - row.length}"></td>` : "");
        out.push(`<div class="table-wrap"><table><thead><tr>${head.map((cell) => `<th>${inlineMarkdown(cell)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${cells(row)}</tr>`).join("")}</tbody></table></div>`);
        continue;
      }
      const item = line.match(LIST_ITEM);
      if (item) {
        flush();
        const ordered = /\d/.test(item[2]);
        const start = ordered ? parseInt(item[2], 10) : 1;
        const items = [];
        while ((next = quoted(index)) !== null) {
          const current = next.match(LIST_ITEM);
          if (current && /\d/.test(current[2]) === ordered) items.push([current[3]]);
          else if (items.length && /^\s{2,}\S/.test(next) && !/^\s*(`{3,}|~{3,})/.test(next)) items[items.length - 1].push(next.trim());
          else break;
          index += 1;
        }
        const tag = ordered ? "ol" : "ul";
        const startAttribute = ordered && start !== 1 ? ` start="${start}"` : "";
        out.push(`<${tag}${startAttribute}>${items.map((parts) => `<li>${inlineMarkdown(parts.join("\n")).replace(/\n/g, "<br>")}</li>`).join("")}</${tag}>`);
        continue;
      }
      paragraph.push(line);
      index += 1;
    }
    flush();
    quoteTo(0);
    return out.join("");
  }

  function highlightCode(value, language) {
    const source = String(value ?? "");
    if (!["python", "py", "python3"].includes(String(language).toLowerCase())) return escapeHtml(source);
    const tokens = /(#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|[fFrRbB]?"(?:\\.|[^"\\\n])*"|[fFrRbB]?'(?:\\.|[^'\\\n])*'|\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|nonlocal|not|or|pass|raise|return|True|try|while|with|yield)\b|\b(?:print|len|range|str|int|float|bool|list|dict|set|tuple|input|open|sum|min|max|enumerate|zip|type|isinstance|sorted|abs|round)\b|\b\d+(?:\.\d+)?\b)/g;
    let output = "";
    let cursor = 0;
    let match;
    while ((match = tokens.exec(source)) !== null) {
      output += escapeHtml(source.slice(cursor, match.index));
      const token = match[0];
      let className = "token-number";
      if (token.startsWith("#")) className = "token-comment";
      else if (/^[fFrRbB]?["']/.test(token)) className = "token-string";
      else if (PYTHON_KEYWORDS.has(token)) className = "token-keyword";
      else if (PYTHON_BUILTINS.has(token)) className = "token-builtin";
      output += `<span class="${className}">${escapeHtml(token)}</span>`;
      cursor = match.index + token.length;
    }
    return output + escapeHtml(source.slice(cursor));
  }

  function normalizeRole(role) {
    return TUTOR_ROLES.has(String(role || "").toLowerCase()) ? "tutor" : "user";
  }

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function normalizeFieldName(name) {
    const key = stripAccents(name).toLowerCase().trim().replace(/[\s-]+/g, "_");
    return hasOwn(FIELD_ALIASES, key) ? FIELD_ALIASES[key] : key;
  }

  function parseBlockFields(body) {
    const fields = {};
    let lastMulti = null;
    for (const raw of String(body ?? "").split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const bullet = /^[-*•]\s+/.test(line);
      const text = line.replace(/^[-*•]\s+/, "");
      const pair = text.match(/^([A-Za-zÀ-ÿ_ -]{2,30}?)\s*:\s*(.*)$/);
      const key = pair ? normalizeFieldName(pair[1]) : "";
      // In an open list a bullet is an item, « : » or not, unless it names another field of the block.
      if (lastMulti && bullet && !KNOWN_FIELDS.has(key)) {
        fields[lastMulti].push(text);
      } else if (pair) {
        const value = pair[2].trim();
        if (MULTI_FIELDS.has(key)) {
          fields[key] = fields[key] || [];
          if (value) fields[key].push(value);
          lastMulti = key;
        } else {
          fields[key] = value;
          lastMulti = null;
        }
      }
    }
    return fields;
  }

  // A QCM without two different choices has nothing to click, and a click answers one QCM per reply, the first: the
  // question and the lines of the others stay in the text, to be answered in words, but not their answer nor explanation.
  function plainQuiz(body) {
    const lines = [];
    let hidden = false;
    for (const line of body.split("\n")) {
      const [key, value] = Object.entries(parseBlockFields(line))[0] || [];
      if (KNOWN_FIELDS.has(key)) hidden = key === "explication"; // it may go on over several lines
      if (hidden || key === "reponse") continue;
      if (key === "question") lines.push(value);
      else if (key === "choix") lines.push(...value.map((choice) => `- ${choice}`));
      else lines.push(line.trim());
    }
    return lines.join("\n");
  }

  // Interface blocks emitted by Kenobi at the end of a reply (```kenobi-lecon, -pret, -qcm, -boutons, -exercice,
  // -verdict, -bilan, -revision, -memoire). Only a closed block is a block. A closed block of an unknown kind stays in
  // the text, and the text after it with it; only a block that is never closed is « pending » (still being written, or
  // cut), and hides what follows it. tutor.py and browser/tutor.js read the blocks the same way (read_blocks).
  // The kind is matched as a whole word, so a long line of letters cannot make the match quadratic.
  function extractKenobiBlocks(value) {
    const source = String(value ?? "");
    const blocks = [];
    const pattern = /```[ \t]*kenobi[-_]([A-Za-zÀ-ÿ]+)(?![A-Za-zÀ-ÿ])[^\n]*\n([\s\S]*?)```/g;
    let clean = source.replace(pattern, (whole, kind, body) => {
      const plain = stripAccents(kind).toLowerCase();
      const lower = kind.toLowerCase();
      const type = hasOwn(BLOCK_KINDS, plain) ? BLOCK_KINDS[plain] : hasOwn(BLOCK_KINDS, lower) ? BLOCK_KINDS[lower] : null;
      if (!type) return whole;
      const fields = parseBlockFields(body);
      if (type === "qcm" && (new Set(fields.choix).size < 2 || blocks.some((block) => block.type === "qcm"))) return plainQuiz(body);
      blocks.push({ type, fields });
      return "";
    });
    const open = clean.search(/```[ \t]*kenobi[-_](?![\s\S]*?```)/);
    const pending = open !== -1;
    if (pending) clean = clean.slice(0, open);
    return { text: clean.replace(/\n{3,}/g, "\n\n").trim(), blocks, pending };
  }

  function localDate(date = new Date()) {
    const value = date instanceof Date ? date : new Date(date);
    const pad = (number) => String(number).padStart(2, "0");
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }

  function sameItem(a, b) {
    return stripAccents(a).toLowerCase().replace(/\s+/g, " ").trim() === stripAccents(b).toLowerCase().replace(/\s+/g, " ").trim();
  }

  function prependUnique(list, values) {
    const result = Array.isArray(list) ? [...list] : [];
    for (const value of [...values].reverse()) {
      const text = String(value || "").trim();
      if (!text) continue;
      const position = result.findIndex((existing) => sameItem(existing, text));
      if (position !== -1) result.splice(position, 1);
      result.unshift(text);
    }
    return result;
  }

  function isValidatedStatus(status) {
    return /^acquise?$/i.test(stripAccents(String(status || "")).trim());
  }

  // ── Memory: the skills with their level, the profile, the lessons done ─────

  // The levels of a skill, the most fragile first (memory.SKILL_LEVELS: the position is the rank).
  const SKILL_LEVELS = ["difficulte", "fragile", "acquis", "solide"];
  const SKILL_LIMIT = 200;
  const PROFILE_LIMIT = 8;
  const JOURNAL_LIMIT = 120;
  // What Kenobi writes for a level, whatever the accents or the wording.
  const LEVEL_WORDS = [
    ["difficulte", /^(?:en )?(?:difficult|difficile|bloqu)/], ["fragile", /^(?:fragile|a revoir|incertain)/],
    ["acquis", /^acquis/], ["solide", /^(?:solide|nickel|maitris)/]
  ];
  const levelRank = (level) => SKILL_LEVELS.indexOf(level);

  function skillLevelOf(text) {
    const value = stripAccents(String(text ?? "")).toLowerCase().replace(/[\s_-]+/g, " ").trim();
    const found = LEVEL_WORDS.find(([, pattern]) => pattern.test(value));
    return found ? found[0] : null;
  }

  // A skill of the memory: its name (a know-how), its level, what showed it, the day and the lesson where it was last
  // noted (`lessonId`; a day or a lesson not given keeps the previous one). `keep` « stronger » never lowers a
  // skill and « weaker » never raises one (a bilan says « acquis » or « à revoir » without knowing better); without it the
  // level is the one given (Kenobi's reading of a validated lesson). The newest skill comes first, and when the list is
  // over its limit the oldest acquired or solid ones go first, then the oldest fragile ones.
  function upsertSkill(memory, { name, level, note = "" }, { today = "", keep = null, lessonId = "" } = {}) {
    const label = clip(String(name ?? "").replace(/\s+/g, " ").trim(), 160);
    if (!label || !SKILL_LEVELS.includes(level)) return null;
    const skills = Array.isArray(memory.skills) ? memory.skills : [];
    const at = skills.findIndex((skill) => sameItem(skill.name, label));
    const previous = at === -1 ? null : skills[at];
    let next = level;
    if (previous && keep && levelRank(previous.level) !== -1) {
      const before = levelRank(previous.level);
      const now = levelRank(level);
      if ((keep === "stronger" && before > now) || (keep === "weaker" && before < now)) next = previous.level;
    }
    if (at !== -1) skills.splice(at, 1);
    const entry = { name: label, level: next };
    const text = clip(String(note ?? "").trim(), 240) || (previous && previous.level === next ? previous.note || "" : "");
    if (text) entry.note = text;
    const day = today || previous?.updatedAt;
    if (day) entry.updatedAt = day;
    const lesson = (typeof lessonId === "string" && lessonId) || previous?.lessonId;
    if (lesson) entry.lessonId = lesson;
    skills.unshift(entry);
    while (skills.length > SKILL_LIMIT) {
      const strength = skills.map((skill) => Math.min(levelRank(skill.level), levelRank("acquis")));
      skills.splice(strength.lastIndexOf(Math.max(...strength)), 1);
    }
    memory.skills = skills;
    return entry;
  }

  function removeSkill(memory, name) {
    if (!Array.isArray(memory.skills)) return false;
    const count = memory.skills.length;
    memory.skills = memory.skills.filter((skill) => !sameItem(skill.name, name));
    return memory.skills.length !== count;
  }

  // « notion | niveau | ce qui l'a montré » (a `competence` line of Kenobi): {name, level, note}, or null when the name or
  // the level cannot be read.
  function parseSkillLine(line) {
    const [name = "", levelPart = "", ...rest] = String(line ?? "").split("|");
    const level = skillLevelOf(levelPart);
    return name.trim() && level ? { name: name.trim(), level, note: rest.join("|").trim() } : null;
  }

  // What gave the learner trouble, noted during the lesson (`difficulte: notion | ce qui a coincé`): the notion becomes
  // fragile, unless it was already in more trouble.
  function noteDifficulties(memory, fields, { today = "", lessonId = "" } = {}) {
    const noted = [];
    for (const line of fields?.difficulte || []) {
      const [name = "", ...rest] = String(line ?? "").split("|");
      const entry = upsertSkill(memory, { name, level: "fragile", note: rest.join("|").trim() }, { today, keep: "weaker", lessonId });
      if (entry) noted.push(entry);
    }
    return noted;
  }

  // The skills that still cost something, the ones in difficulty first.
  function weakSkills(memory, limit = 4) {
    const skills = Array.isArray(memory?.skills) ? memory.skills : [];
    return [...skills.filter((skill) => skill.level === "difficulte"), ...skills.filter((skill) => skill.level === "fragile")].slice(0, limit);
  }

  // The lesson of a session, validated: one line of the journal (day, title, how it went). A lesson validated again keeps
  // its latest line only.
  function recordJournal(course, session, { now = new Date() } = {}) {
    const memory = course.memory;
    const lesson = getLesson(course, session.lessonId);
    const summary = String(session.summary || "").trim();
    const entry = { id: session.lessonId, title: lesson ? lesson.title : session.title, date: localDate(now) };
    // The summary a session starts with (createSession) says nothing about how it went.
    if (summary && !summary.startsWith("Séance consacrée à")) entry.note = clip(summary, 240);
    const journal = (Array.isArray(memory.journal) ? memory.journal : []).filter((item) => item.id !== entry.id);
    journal.push(entry);
    memory.journal = journal.slice(-JOURNAL_LIMIT);
    return entry;
  }

  // What Kenobi wrote in his reading of a validated lesson (a kenobi-memoire block): the skills with their level, the whole
  // profile (it replaces the previous one), the line of the journal for this lesson, the facts and the next step. The
  // skills he asks to forget go first, so that a skill he writes again under the same name stays.
  function applyMemoryUpdate(course, session, fields, { now = new Date() } = {}) {
    const memory = course.memory;
    const today = localDate(now);
    for (const name of fields?.oublier || []) removeSkill(memory, name);
    let skills = 0;
    for (const line of fields?.competence || []) {
      const parsed = parseSkillLine(line);
      if (parsed && upsertSkill(memory, parsed, { today, lessonId: session.lessonId })) skills += 1;
    }
    rememberFacts(memory, fields);
    const profile = (fields?.profil || []).map((line) => clip(String(line).trim(), 240)).filter(Boolean).slice(0, PROFILE_LIMIT);
    if (profile.length) memory.profile = profile;
    const note = clip(String(fields?.resume || "").trim(), 240);
    const entry = Array.isArray(memory.journal) ? memory.journal.find((item) => item.id === session.lessonId) : null;
    if (note && entry) entry.note = note;
    if (fields?.prochaine_etape) memory.nextFocus = clip(String(fields.prochaine_etape).trim(), 300);
    return { skills, profile: profile.length > 0, journal: Boolean(note && entry) };
  }

  // Applies a bilan to the course memory; `validate` also closes the lesson and the session.
  function applyBilan(course, session, bilan, { validate = false, now = new Date() } = {}) {
    const memory = course.memory;
    const today = localDate(now);
    const lessonId = session.lessonId;
    for (const name of bilan.acquis || []) upsertSkill(memory, { name, level: "acquis" }, { today, keep: "stronger", lessonId });
    for (const name of bilan.a_revoir || []) upsertSkill(memory, { name, level: "fragile" }, { today, keep: "weaker", lessonId });
    if (bilan.prochaine_etape) memory.nextFocus = bilan.prochaine_etape;
    if (bilan.resume) session.summary = bilan.resume;
    memory.lastSessionId = session.id;
    session.updatedAt = now.toISOString();
    if (!validate) return { validated: false, next: getProgress(course).current };
    return completeLesson(course, session, now);
  }

  // Closes the lesson of a session once the learner confirms the bilan.
  function completeLesson(course, session, now = new Date()) {
    for (const module of course.modules || []) {
      const lesson = (module.lessons || []).find((item) => item.id === session.lessonId);
      if (lesson) lesson.status = "done";
    }
    normalizeCourseProgress(course);
    session.status = "completed";
    session.validatedAt = now.toISOString();
    session.updatedAt = now.toISOString();
    return { validated: true, next: getProgress(course).current };
  }

  function getCourse(state, courseId) {
    if (!state || !Array.isArray(state.courses)) return null;
    return state.courses.find((course) => course.id === (courseId || state.activeCourseId)) || state.courses[0] || null;
  }

  function getLessons(course) {
    if (!course || !Array.isArray(course.modules)) return [];
    return course.modules.flatMap((module) => (module.lessons || []).map((lesson) => ({ ...lesson, moduleId: module.id, moduleTitle: module.title })));
  }

  function getProgress(course) {
    const lessons = getLessons(course);
    const done = lessons.filter((lesson) => lesson.status === "done").length;
    const total = lessons.length;
    const current = lessons.find((lesson) => lesson.status === "current") || lessons.find((lesson) => lesson.status !== "done") || null;
    // The same percentage as MEMORY.md (memory.py, browser/memory.js): one multiplication first, then halves go up.
    return { done, total, percent: total ? Math.round((done * 100) / total) : 0, current };
  }

  function normalizeCourseProgress(course) {
    const lessons = getLessons(course);
    const firstIncomplete = lessons.find((lesson) => lesson.status !== "done");
    for (const module of course.modules || []) {
      for (const lesson of module.lessons || []) {
        if (lesson.status === "done") continue;
        lesson.status = firstIncomplete && lesson.id === firstIncomplete.id ? "current" : "todo";
      }
    }
    return course;
  }

  function getLesson(course, lessonId) {
    return getLessons(course).find((lesson) => lesson.id === lessonId) || null;
  }

  function sortedSessions(course) {
    return [...(course?.sessions || [])].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  // A recall in progress is not the course: « Reprendre » never lands in it.
  function getResumeSession(course, lessonId) {
    const sessions = sortedSessions(course).filter((session) => !session.recallId);
    return sessions.find((session) => session.status === "active" && session.lessonId === lessonId)
      || sessions.find((session) => session.status === "active")
      || null;
  }

  // Drawn at random, not read from the clock: two sessions opened in the same millisecond, here or in another page, stay two.
  const newSessionId = () => `session-${randomHex()}`;

  function createSession(course, lessonId, now = new Date(), id) {
    const lesson = getLesson(course, lessonId) || getProgress(course).current;
    if (!lesson) throw new Error("Aucune leçon disponible pour cette séance.");
    const timestamp = now.toISOString();
    return {
      id: id || newSessionId(),
      title: lesson.title,
      startedAt: timestamp,
      updatedAt: timestamp,
      duration: 0,
      status: "active",
      lessonId: lesson.id,
      summary: `Séance consacrée à « ${lesson.title} ».`,
      messages: []
    };
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function formatDate(value, now = new Date()) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Date inconnue";
    if (sameDay(date, now)) return "Aujourd’hui";
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(date, yesterday)) return "Hier";
    return new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: date.getFullYear() !== now.getFullYear() ? "numeric" : undefined }).format(date);
  }

  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(date);
  }

  function formatSeconds(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return "";
    if (number < 0.05) return "moins d’une seconde";
    return `${number.toLocaleString("fr-FR", { maximumFractionDigits: 1, minimumFractionDigits: number < 10 ? 1 : 0 })} s`;
  }

  // ── Verdicts, mémoire et consigne en cours ─────────────────────────────────

  // « reussi », « sortie-juste », « presque » or « pas-encore », whatever the accents or the wording of the model.
  function verdictOf(fields) {
    const value = stripAccents(String(fields?.resultat || "")).toLowerCase().trim();
    if (!value) return null;
    if (/^(sortie|consigne[- ]?(non|pas|incompl)|incomplet)/.test(value)) return "sortie-juste";
    if (/^(reussi|reussie|ok|juste|correct|valide)/.test(value)) return "reussi";
    if (/^presque/.test(value)) return "presque";
    if (/^(pas|non|rate|echec|incorrect|faux)/.test(value)) return "pas-encore";
    return null;
  }

  // The verdict a reply gives, or null.
  function replyVerdict(content) {
    for (const block of extractKenobiBlocks(content).blocks) {
      const verdict = block.type === "verdict" ? verdictOf(block.fields) : null;
      if (verdict) return verdict;
    }
    return null;
  }

  // The card says the verdict: a leading « **Presque** : » or « **Bravo, c'est réussi !** » would say it twice.
  function stripVerdictLead(text) {
    return String(text ?? "").replace(/^\s*\*\*\s*(?:r[ée]ussi|presque|pas encore(?: r[ée]ussi)?|bravo[^*\n]*|sortie juste[^*\n]*|la sortie est juste[^*\n]*)\s*\*\*\s*(?:[:—–-]\s*)?/i, "").trim();
  }

  // The first paragraph of a text (outside code blocks), and the rest.
  function firstParagraph(text) {
    const lines = String(text ?? "").split("\n");
    let fenced = false;
    let started = false;
    for (let index = 0; index < lines.length; index += 1) {
      const blank = !lines[index].trim();
      if (/^\s*```/.test(lines[index])) fenced = !fenced;
      else if (blank && started && !fenced) return [lines.slice(0, index).join("\n").trim(), lines.slice(index + 1).join("\n").trim()];
      if (!blank) started = true;
    }
    return [String(text ?? "").trim(), ""];
  }

  // ── Théorie de la leçon, voisines dans le plan, bilan d'une séance ─────────

  // The course that opened a lesson (Kenobi's reply carrying the kenobi-lecon block): its text and its contract, from
  // the given session first, then from the other sessions of the lesson, newest first.
  function lessonTheory(course, lessonId, sessionId = null) {
    const sessions = (course?.sessions || []).filter((session) => session.lessonId === lessonId)
      .sort((a, b) => Number(b.id === sessionId) - Number(a.id === sessionId) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    for (const session of sessions) {
      const messages = Array.isArray(session.messages) ? session.messages : [];
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (normalizeRole(message.role) !== "tutor" || message.pending || message.error) continue;
        const { text, blocks } = extractKenobiBlocks(message.content);
        const lesson = blocks.find((block) => block.type === "lecon");
        if (!lesson || !text) continue;
        return {
          text, objective: String(lesson.fields.objectif || ""), criteria: lesson.fields.critere || [],
          sessionId: session.id, messageId: message.id, createdAt: message.createdAt
        };
      }
    }
    return null;
  }

  // The lessons around one in the plan: [before, after], each with its module title, or null.
  function lessonNeighbours(course, lessonId) {
    const lessons = getLessons(course);
    const index = lessons.findIndex((lesson) => lesson.id === lessonId);
    if (index === -1) return [null, null];
    return [index > 0 ? lessons[index - 1] : null, index + 1 < lessons.length ? lessons[index + 1] : null];
  }

  // What a session brought: the fields of its last bilan (acquired skills, points to review), or null.
  function sessionBilan(session) {
    const messages = Array.isArray(session?.messages) ? session.messages : [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const bilan = messageBlocks(messages[index]).find((block) => block.type === "bilan");
      if (bilan) return bilan.fields;
    }
    return null;
  }

  function messageBlocks(message) {
    return normalizeRole(message?.role) === "tutor" && !message.pending && !message.error ? extractKenobiBlocks(message.content).blocks : [];
  }

  // True when the learner's message carries a run or a check: only then can the reply hold a verdict.
  function carriesAttempt(message) {
    return Boolean(message && (message.run || message.attempt));
  }

  function sameTask(a, b) {
    return Boolean(a && b && a.expected && b.expected) && sameItem(a.expected, b.expected) && (!a.file || !b.file || a.file === b.file);
  }

  // Every instruction of a session, in order. An exercise block opens one; it stays open until a « reussi »
  // verdict or a different exercise. Models are not that disciplined, so two things are read strictly:
  // a verdict only counts as the answer to a run or a check, and a block that says the open instruction again
  // (or the one this very message just passed) opens nothing.
  function sessionTasks(session) {
    const tasks = [];
    let current = null;
    let answered = null;
    const pass = (task) => Object.assign(task, { verdict: "reussi", done: true, open: false });
    for (const message of Array.isArray(session?.messages) ? session.messages : []) {
      if (normalizeRole(message.role) === "user") {
        if (current && carriesAttempt(message)) {
          current.attempts += 1;
          // Sessions from before the verdicts: a run that worked was the exercise handed in.
          if (message.reason === "exercise" && message.run?.status === "ok" && !message.run.attempt) {
            pass(current);
            current = null;
          }
        }
        answered = message;
        continue;
      }
      const blocks = messageBlocks(message);
      const judged = carriesAttempt(answered) ? blocks.map((item) => (item.type === "verdict" ? verdictOf(item.fields) : null)).find(Boolean) : null;
      let passed = null;
      if (judged && current) {
        current.verdict = judged;
        if (judged === "reussi") {
          passed = pass(current);
          current = null;
        }
      }
      const block = blocks.find((item) => item.type === "exercice");
      if (!block) continue;
      const next = { messageId: message.id, file: block.fields.fichier || "", expected: block.fields.attendu || "", attempts: 0, verdict: null, done: false, open: true };
      if (sameTask(current || passed, next)) continue;
      if (current) current.open = false;
      current = next;
      tasks.push(next);
    }
    return tasks;
  }

  // The state of the instruction opened by a message: runs sent since, last verdict, done or not.
  function taskState(session, messageId) {
    return sessionTasks(session).find((task) => task.messageId === messageId) || null;
  }

  // The instruction Kenobi is waiting on, if any.
  function openTask(session) {
    const tasks = sessionTasks(session);
    const last = tasks[tasks.length - 1];
    return last && last.open ? last : null;
  }

  // True when the exercise block of a message only says again the instruction already open before it: the
  // interface keeps the first card, with its attempts.
  function repeatsOpenTask(session, messageId, fields) {
    const messages = Array.isArray(session?.messages) ? session.messages : [];
    const index = messages.findIndex((message) => message.id === messageId);
    if (index < 1) return false;
    return sameTask(openTask({ messages: messages.slice(0, index) }), { file: fields?.fichier || "", expected: fields?.attendu || "" });
  }

  // True when a tutor message answers a run or a check: the only place where a verdict is shown.
  function answersAttempt(session, messageId) {
    const messages = Array.isArray(session?.messages) ? session.messages : [];
    let index = messages.findIndex((message) => message.id === messageId) - 1;
    while (index >= 0 && normalizeRole(messages[index].role) !== "user") index -= 1;
    return index >= 0 && carriesAttempt(messages[index]);
  }

  // Durable facts Kenobi asked the interface to keep (kenobi-memoire): newest first, no duplicate, bounded.
  function rememberFacts(memory, fields, limit = 30) {
    const kept = (fields?.retenir || []).map((item) => clip(String(item).trim(), 240)).filter(Boolean);
    const dropped = (fields?.oublier || []).map((item) => String(item).trim()).filter(Boolean);
    let facts = (Array.isArray(memory.facts) ? memory.facts : []).filter((fact) => !dropped.some((item) => sameItem(item, fact)));
    facts = prependUnique(facts, kept).slice(0, limit);
    memory.facts = facts;
    return kept;
  }

  // Help the learner can ask for in one click (help-seeking stays their decision).
  const QUICK_ACTIONS = [
    { id: "hint", label: "Un indice", prompt: "Donne-moi un indice, sans la solution." },
    { id: "explain", label: "Explique autrement", prompt: "Je ne comprends pas encore. Explique autrement, avec un exemple très simple." },
    { id: "example", label: "Un exemple", prompt: "Montre-moi un exemple résolu proche, puis laisse-moi essayer." },
    { id: "solution", label: "La solution", prompt: "Donne-moi la solution, puis une variante à refaire seul." },
    { id: "bilan", label: "Faire le bilan", prompt: "Fais le bilan de cette leçon : est-ce que j’ai acquis l’essentiel pour la valider, ou reste-t-il une compétence clé à retravailler ?" }
  ];

  // The question of a QCM as the learner read it: the block's, else the last line above the block that asks one.
  function quizQuestion(message) {
    const quiz = messageQuiz(message);
    if (!quiz) return "";
    if (quiz.question) return quiz.question;
    const lines = extractKenobiBlocks(message.content).text.replace(CODE_FENCES, "\n").split("\n").map((line) => line.trim());
    return lines.reverse().find((line) => line.endsWith("?")) || "";
  }

  // What the interface counted during a session, sent to Kenobi when the lesson is validated so that he updates the memory
  // from facts rather than from his impression: instructions and their attempts, verdicts, QCM answers, help asked.
  function lessonDigest(course, session) {
    const lesson = getLesson(course, session?.lessonId);
    const messages = Array.isArray(session?.messages) ? session.messages : [];
    const learner = messages.filter((message) => normalizeRole(message.role) === "user");
    const lines = [`[Interface — la leçon « ${lesson ? lesson.title : session?.title || ""} » vient d'être validée. Voici ce que l'interface a compté pendant la séance.]`];
    const reading = readSession(session);
    const tasks = [...reading.tasks.values()];
    if (tasks.length) {
      lines.push(`- Consignes : ${tasks.length}, réussies : ${tasks.filter((task) => task.done).length}. Tentatives par consigne : ${tasks.map((task) => task.attempts).join(", ")}.`);
    }
    const verdicts = { reussi: 0, "sortie-juste": 0, "pas-encore": 0 };
    for (const message of messages) {
      const verdict = !message.error && reading.answering.has(message.id) ? replyVerdict(message.content) : null;
      if (verdict && hasOwn(verdicts, verdict)) verdicts[verdict] += 1;
    }
    if (verdicts.reussi + verdicts["sortie-juste"] + verdicts["pas-encore"]) {
      lines.push(`- Verdicts rendus : ${verdicts.reussi} réussi(s), ${verdicts["pas-encore"]} « pas encore », ${verdicts["sortie-juste"]} « sortie juste ».`);
    }
    const answers = learner.filter((message) => message.qcm && typeof message.qcm === "object");
    if (answers.length) {
      const missed = answers.filter((message) => message.qcm.correct === false);
      const detail = missed.slice(0, 4).map((message) => {
        const question = quizQuestion(messages.find((item) => item.id === message.qcm.messageId)) || "question";
        return `« ${clip(question, 120)} » → a choisi « ${clip(String(message.qcm.choice ?? ""), 80)} »`;
      });
      lines.push(`- QCM : ${plural(answers.length, "réponse")}, ${missed.length ? `${plural(missed.length, "fausse")} (${detail.join(" ; ")})` : "toutes justes"}.`);
    }
    const asked = QUICK_ACTIONS.filter((action) => action.id !== "bilan")
      .map((action) => [action, learner.filter((message) => message.content === action.prompt).length])
      .filter(([, count]) => count);
    lines.push(asked.length ? `- Aide demandée : ${asked.map(([action, count]) => `${count} × « ${action.label} »`).join(", ")}.` : "- Aide demandée : aucune.");
    lines.push(`- Messages de l'apprenant : ${learner.length}.`);
    lines.push("Mets à jour la mémoire d'après cette leçon : un seul bloc kenobi-memoire.");
    return lines.join("\n");
  }

  // ── QCM et boutons de réponse ──────────────────────────────────────────────

  // A small seeded generator (FNV-1a hash, then mulberry32): the same message always shows its options the same way.
  function seededRandom(seed) {
    let state = 2166136261;
    for (const character of String(seed ?? "")) state = Math.imul(state ^ character.codePointAt(0), 16777619) >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = Math.imul(state ^ (state >>> 15), state | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffledIndexes(count, seed) {
    const random = seededRandom(seed);
    const order = Array.from({ length: count }, (_, index) => index);
    for (let index = count - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [order[index], order[other]] = [order[other], order[index]];
    }
    return order;
  }

  const plainOption = (value) => stripAccents(value).replace(/[`*_"«»]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

  // The right option as Kenobi gave it: its number as asked (« 2 », « 2 — … »), else its text, else its letter.
  function quizAnswerIndex(value, options) {
    const raw = String(value ?? "").trim();
    if (!raw) return -1;
    const number = raw.match(/^(?:n°\s*)?(\d)\s*(?:[).:]\s*)?(?:$|[-—–]\s)/);
    if (number && Number(number[1]) >= 1 && Number(number[1]) <= options.length) return Number(number[1]) - 1;
    // The option written the same way first: `True` and `true` are two options, `12` and `"12"` too.
    for (const read of [(text) => text.replace(/`/g, ""), plainOption]) {
      const named = options.findIndex((option) => read(option) === read(raw));
      if (named !== -1) return named;
    }
    const letter = raw.match(/^([a-h])\s*(?:[).:]\s*)?(?:$|[-—–]\s)/i);
    const position = letter ? letter[1].toLowerCase().charCodeAt(0) - 97 : -1;
    return position < options.length ? position : -1;
  }

  // A QCM ready to show: options in a stable mixed order (models tend to put the right answer at the same place),
  // each one knowing whether it is the right one. A choice written twice is one option: the answer is kept by its text.
  // `judged` is false when Kenobi gave no usable answer.
  function quizOf(fields, seed) {
    const choices = (fields?.choix || []).map((item) => String(item).trim()).filter(Boolean).slice(0, 8);
    const options = [...new Set(choices)];
    if (options.length < 2) return null;
    const right = choices[quizAnswerIndex(fields.reponse, choices)];
    return {
      question: String(fields.question || "").trim(),
      explanation: String(fields.explication || "").trim(),
      options: shuffledIndexes(options.length, seed).map((index) => ({ text: options[index], correct: options[index] === right })),
      judged: right !== undefined
    };
  }

  // What tells a question from another: its words, without those that change when it is said again (« la sortie de ce
  // code », « la sortie du programme »). A code span counts as it is written.
  const SMALL_WORDS = /\b(?:[dl]'|(?:une?|l[ae]s?|d[ue]|des|ce[st]?|cette|ci-dess(?:us|ous)|suivante?|code|programme|script|extrait)\b)/g;
  function questionWords(text) {
    const parts = String(text ?? "").replace(/[‘’]/g, "'").split(/`([^`\n]*)`/)
      .map((part, index) => (index % 2 ? part : stripAccents(part).toLowerCase().replace(/[*«»]/g, " ").replace(SMALL_WORDS, " ")));
    return ` ${(parts.join(" ").match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) || []).join(" ")} `;
  }

  // The question the QCM card shows: the block's, unless the text above already asks it. With a question nowhere, a
  // plain one, so the options never stand alone: neither a « ? » in the code nor « On continue ? » is their question.
  function quizPrompt(quiz, text) {
    const question = quiz?.question || "";
    if (question) {
      const words = questionWords(question);
      return /[\p{L}\p{N}]/u.test(words) && questionWords(text).includes(words) ? "" : question;
    }
    const asked = proseOf(text).split("?").slice(0, -1).map((before) => `${before.split(/[.!…\n]/).pop()}?`);
    return asked.some((sentence) => !closedQuestion(sentence)) ? "" : "Quelle est la bonne réponse ?";
  }

  // The QCM a message carries, or null.
  function messageQuiz(message) {
    const block = messageBlocks(message).find((item) => item.type === "qcm");
    return block ? quizOf(block.fields, message.id) : null;
  }

  // The learner's answer to the QCM of a message: a later message that names it.
  function quizAnswer(session, messageId) {
    return (Array.isArray(session?.messages) ? session.messages : []).find((message) => message.qcm?.messageId === messageId) || null;
  }

  // Only the newest QCM of a session waits for a click; an older one stays as it was left.
  function latestQuiz(session) {
    const messages = Array.isArray(session?.messages) ? session.messages : [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messageBlocks(messages[index]).some((block) => block.type === "qcm")) return messages[index].id;
    }
    return null;
  }

  // What Kenobi receives when the learner clicks an option. The interface has already told right from wrong.
  function formatQuizAnswer(quiz, choice) {
    const picked = quiz?.options.find((option) => option.text === choice);
    if (!quiz?.judged || !picked) return `[QCM — il a choisi « ${choice} ». L'interface ne connaît pas la bonne réponse : dis-lui si c'est juste.]`;
    if (picked.correct) return `[QCM — il a choisi « ${choice} » : c'est la bonne réponse. L'interface le lui a dit et a montré l'explication.]`;
    const right = quiz.options.find((option) => option.correct);
    return `[QCM — il a choisi « ${choice} » : ce n'est pas la bonne réponse, qui était « ${right.text} ». L'interface le lui a dit et a montré l'explication.]`;
  }

  // Answer buttons (« C'est parti ! », kenobi-boutons) only make sense under the last message of the conversation.
  function isLastMessage(session, messageId) {
    const messages = Array.isArray(session?.messages) ? session.messages : [];
    return messages.length > 0 && messages[messages.length - 1].id === messageId;
  }

  // Labels of answer buttons: short, unique, three at most; the fallback when Kenobi wrote none.
  function replyLabels(fields, fallback = []) {
    const labels = [];
    for (const item of fields?.bouton || []) {
      const text = String(item).replace(/\s+/g, " ").replace(/(\p{L})'(\p{L})/gu, "$1’$2").trim().slice(0, 60);
      if (text && !labels.some((label) => sameItem(label, text))) labels.push(text);
    }
    return (labels.length ? labels : fallback).slice(0, 3);
  }

  // A text with its code and its emphasis set aside.
  const CODE_FENCES = /```[\s\S]*?(?:```|$)/g;
  const proseOf = (text) => String(text || "").replace(CODE_FENCES, " ").replace(/`[^`\n]*`/g, "x").replace(/[*_]+/g, "").trim();

  // The question a reply ends on, if it ends on one: its last sentence.
  function closingQuestion(text) {
    const last = proseOf(text).split("\n").map((line) => line.trim()).filter(Boolean).pop() || "";
    const match = last.match(/(?:^|[.!?…])([^.!?…]*\?)[\s»"’)]*$/);
    return match ? match[1].trim() : "";
  }

  // A yes/no question: it opens like one (« Tu veux… », « On continue », « Prêt », « Est-ce que… ») and asks for
  // nothing else (no « quel », « comment », « pourquoi », no « ou » between two choices).
  const CLOSED_OPENING = /^(?:et |alors,? |bon,? |donc,? |bien,? |parfait,? |d'accord,? |ok,? )?(?:tu veux|veux-tu|tu voudrais|voudrais-tu|tu preferes|on continue|on passe|on y va|on enchaine|on valide|on reprend|on commence|on attaque|on essaie|on refait|on fait|pret|prete|tu es pret|es-tu pret|c'est clair|c'est bon|ca te va|ca va|tu as compris|as-tu compris|c'est compris|tu me suis|tu vois|d'accord|ok|est-ce que|est-ce clair|tu voulais dire|tu te sens|tu t'en sens|tu as des questions|des questions|une question)\b/;
  const OPEN_WORDS = /\b(?:quel|quelle|quels|quelles|lequel|laquelle|lesquels|lesquelles|comment|pourquoi|combien|quoi|ou|quand)\b/;

  function closedQuestion(question) {
    const plain = stripAccents(String(question || "")).toLowerCase().replace(/[’`]/g, "'").replace(/^[\s«"'(]+/, "").trim();
    return plain.endsWith("?") && CLOSED_OPENING.test(plain) && !OPEN_WORDS.test(plain);
  }

  // Answers in one click under Kenobi's last message when he wrote no button (what can be clicked should not
  // have to be typed): « Oui » / « Non » under a yes/no question, « On continue » under a reply
  // that asks nothing while no instruction is open. Nothing when there is already something to click or to do.
  function fallbackReplies(session, message) {
    if (!session || session.status !== "active" || !message || normalizeRole(message.role) !== "tutor") return [];
    if (message.pending || message.error || message.stopped || !isLastMessage(session, message.id)) return [];
    const { text, blocks } = extractKenobiBlocks(message.content);
    if (blocks.some((block) => ["pret", "boutons", "qcm", "exercice"].includes(block.type))) return [];
    if (blocks.some((block) => block.type === "bilan" && isValidatedStatus(block.fields.statut))) return [];
    const question = closingQuestion(text);
    if (question) return closedQuestion(question) ? ["Oui", "Non"] : [];
    return text.trim() && !openTask(session) ? ["On continue"] : [];
  }

  // ── Cours ──────────────────────────────────────────────────────────────────

  const COURSE_LANGUAGES = {
    python: { label: "Python", file: "exercice.py", runs: true },
    javascript: { label: "JavaScript", file: "exercice.js", runs: true },
    cpp: { label: "C++", file: "exercice.cpp", runs: true },
    shell: { label: "Ligne de commande", file: "exercice.sh", runs: false },
    autre: { label: "Code", file: "exercice.txt", runs: false }
  };

  // What the course works with: a terminal or not, the language Kenobi follows, the default file of the editor.
  function courseTools(course) {
    const tools = course && typeof course.tools === "object" && course.tools ? course.tools : null;
    if (!tools) {
      const legacy = course?.id === "python";
      return { ...COURSE_LANGUAGES.python, terminal: legacy, language: legacy ? "python" : "" };
    }
    let language = String(tools.language || "").toLowerCase();
    if (!COURSE_LANGUAGES[language]) language = tools.terminal ? "autre" : "";
    const preset = COURSE_LANGUAGES[language] || { label: "", file: "", runs: false };
    return { terminal: Boolean(tools.terminal), language, ...preset, file: tools.file || preset.file };
  }

  function courseShort(course) {
    return String(course?.shortTitle || course?.title || "Cours").trim();
  }

  // Two letters for the course badge: « Py » for Python, initials for several words.
  function courseMonogram(course) {
    const words = stripAccents(courseShort(course)).replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "··";
    const text = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
    return text[0].toUpperCase() + text.slice(1).toLowerCase();
  }

  // ── Accueil ────────────────────────────────────────────────────────────────

  // The mark of a course on the home page: the prompt of its language, a drawn mark (Git, a course without a
  // terminal), otherwise its monogram.
  function courseEmblem(course) {
    const tools = courseTools(course);
    if (!tools.terminal) return { kind: "icon", value: "book" };
    if (tools.language === "python") return { kind: "text", value: ">>>" };
    if (tools.language === "javascript") return { kind: "text", value: "JS" };
    if (tools.language === "cpp") return { kind: "text", value: "C++" };
    if (tools.language === "shell") {
      const git = /\bgit\b/.test(stripAccents(`${course?.id || ""} ${courseShort(course)}`).toLowerCase());
      return git ? { kind: "icon", value: "branch" } : { kind: "text", value: "$_" };
    }
    return { kind: "text", value: courseMonogram(course) };
  }

  // The modules of a course as the home page draws them: the lessons validated in each one, and the module that
  // holds the next lesson. A module without a lesson is left out.
  function courseOutline(course) {
    const next = getProgress(course).current;
    return (Array.isArray(course?.modules) ? course.modules : []).map((module) => {
      const lessons = Array.isArray(module.lessons) ? module.lessons : [];
      return {
        id: module.id,
        title: module.title,
        done: lessons.filter((lesson) => lesson.status === "done").length,
        total: lessons.length,
        current: Boolean(next) && lessons.some((lesson) => lesson.id === next.id)
      };
    }).filter((module) => module.total);
  }

  // The lessons that come after one in the plan and are not validated yet.
  function upcomingLessons(course, lessonId, count = 1) {
    const lessons = getLessons(course);
    const at = lessons.findIndex((lesson) => lesson.id === lessonId);
    return at === -1 ? [] : lessons.slice(at + 1).filter((lesson) => lesson.status !== "done").slice(0, count);
  }

  // Where « Reprendre » leads from the home page: the session in progress the learner touched last, whatever its
  // course; without one, the next lesson of the course on screen, then of the first course that still has one.
  function resumePoint(state) {
    const courses = Array.isArray(state?.courses) ? state.courses : [];
    let running = null;
    for (const course of courses) {
      for (const session of course.sessions || []) {
        if (session.status !== "active" || session.recallId) continue;
        if (!running || String(session.updatedAt) > String(running.session.updatedAt)) running = { course, session };
      }
    }
    if (running) return { ...running, lesson: getLesson(running.course, running.session.lessonId) };
    const active = getCourse(state);
    const course = [active, ...courses].find((item) => item && getProgress(item).current);
    return course ? { course, session: null, lesson: getProgress(course).current } : null;
  }

  // The learning as a whole: lessons validated, and the session touched last.
  function learningSummary(state) {
    const courses = Array.isArray(state?.courses) ? state.courses : [];
    const summary = { courses: courses.length, done: 0, total: 0, sessions: 0, last: null };
    for (const course of courses) {
      const progress = getProgress(course);
      summary.done += progress.done;
      summary.total += progress.total;
      summary.sessions += (course.sessions || []).length;
      const latest = sortedSessions(course)[0];
      if (latest && (!summary.last || String(latest.updatedAt) > String(summary.last.session.updatedAt))) summary.last = { course, session: latest };
    }
    return summary;
  }

  function greeting(now = new Date()) {
    const hour = now.getHours();
    return hour >= 18 || hour < 5 ? "Bonsoir" : "Bonjour";
  }

  // ── Révisions à la demande (« rappels ») ───────────────────────────────────
  // A recall is a short session the learner may open from the home page, on a few notions the memory marks as weak
  // (memory.skills, levels « difficulte » and « fragile »). The notions are packed as they pile up; a pack is done
  // once, or kept as it is to be tried again another day. In the state: memory.recalls, and session.recallId.

  const RECALL_MIN = 3; // weak notions waiting before a pack is made: about five to ten minutes of questions
  const RECALL_SIZE = 4; // notions in a pack, at most
  const RECALL_OPEN = 3; // packs waiting in a course, at most: the rest waits in the memory
  const RECALL_KEPT = 40; // packs a course remembers, the ones done included
  const RECALL_PASS = 0.75; // « about 80 % » of a pack of four: three notions, not all of them
  const RECALL_OK = /^(?:ok|oui|reussi|juste|acquis|bien|solide|valide)/;
  const RECALL_MISSED = /^(?:a revoir|a refaire|refaire|rate|ko|non|faux|echec|pas|insuffisant|fragile)/;
  const recallWord = (value) => stripAccents(String(value ?? "")).toLowerCase().replace(/[\s_-]+/g, " ").trim();

  function recallList(memory) {
    return (Array.isArray(memory?.recalls) ? memory.recalls : []).filter((recall) => recall && typeof recall === "object" && Array.isArray(recall.items));
  }

  // The packs still to do, each with the notions that are still weak: one that got better in a lesson, or that Kenobi
  // renamed or dropped when he reread the memory, leaves its pack.
  function pendingRecalls(course) {
    const weak = weakSkills(course?.memory, Infinity);
    return recallList(course?.memory).filter((recall) => recall.status !== "done")
      .map((recall) => ({ ...recall, items: recall.items.filter((name) => weak.some((skill) => sameItem(skill.name, name))) }))
      .filter((recall) => recall.items.length);
  }

  // Makes the packs the memory calls for. The notions that got better leave their pack for good, and a pack with nothing
  // left to review goes; the weak notions that are in no pack are packed, RECALL_MIN at least and RECALL_SIZE at most, the
  // ones in difficulty first, while fewer than RECALL_OPEN packs wait. Returns the packs just made.
  function syncRecalls(course, { now = new Date() } = {}) {
    const memory = course?.memory;
    if (!memory || typeof memory !== "object") return [];
    const weak = weakSkills(memory, Infinity);
    const isWeak = (name) => weak.some((skill) => sameItem(skill.name, name));
    const before = recallList(memory);
    for (const recall of before) if (recall.status !== "done") recall.items = recall.items.filter(isWeak);
    const kept = before.filter((recall) => recall.status === "done" || recall.items.length);
    const open = () => kept.filter((recall) => recall.status !== "done");
    const waiting = weak.filter((skill) => !open().some((recall) => recall.items.some((name) => sameItem(name, skill.name))));
    const made = [];
    let number = kept.reduce((highest, recall) => Math.max(highest, Number(recall.number) || 0), 0);
    while (waiting.length >= RECALL_MIN && open().length < RECALL_OPEN) {
      number += 1;
      const recall = { id: `recall-${number}-${now.getTime()}`, number, madeAt: localDate(now), items: waiting.splice(0, RECALL_SIZE).map((skill) => skill.name), attempts: 0, status: "todo" };
      kept.push(recall);
      made.push(recall);
    }
    // The oldest packs done go first once the list is over its limit.
    while (kept.length > RECALL_KEPT && kept.some((recall) => recall.status === "done")) kept.splice(kept.findIndex((recall) => recall.status === "done"), 1);
    if (made.length || kept.length !== before.length) memory.recalls = kept;
    return made;
  }

  function sessionRecall(course, session) {
    return session?.recallId ? recallList(course?.memory).find((recall) => recall.id === session.recallId) || null : null;
  }

  // What a pack shows: its notions with what the memory says of them, the modules they come from, and about how long
  // it takes.
  function recallDetails(course, recall) {
    const skills = Array.isArray(course?.memory?.skills) ? course.memory.skills : [];
    const items = (recall?.items || []).map((name) => {
      const skill = skills.find((entry) => sameItem(entry.name, name));
      const lesson = skill?.lessonId ? getLesson(course, skill.lessonId) : null;
      return { name: skill?.name || name, level: skill?.level || "", note: skill?.note || "", lesson };
    });
    return {
      items,
      modules: [...new Set(items.map((item) => item.lesson?.moduleTitle).filter(Boolean))],
      minutes: Math.max(5, Math.min(10, 2 * items.length + 1)),
      session: sortedSessions(course).find((session) => session.recallId === recall?.id && session.status === "active") || null
    };
  }

  function createRecallSession(course, recall, now = new Date(), id) {
    const timestamp = now.toISOString();
    const count = pendingRecalls(course).find((item) => item.id === recall.id)?.items.length || recall.items.length;
    return {
      id: id || newSessionId(),
      title: `Révision ${recall.number}`,
      startedAt: timestamp,
      updatedAt: timestamp,
      duration: 0,
      status: "active",
      lessonId: "",
      recallId: recall.id,
      summary: `Révision à la demande : ${plural(count, "notion")}.`,
      messages: []
    };
  }

  // What Kenobi says at the end of a recall (kenobi-rappel): the result as a whole and notion by notion. His result
  // decides. Without a readable one, the notions of the pack do: about 80 % of them back is a pass, one he says nothing of
  // not being one that came back. A model that closes with a bilan instead is read the same way.
  function recallFields(block) {
    if (block?.type === "rappel") return block.fields;
    if (block?.type !== "bilan") return null;
    const fields = block.fields;
    return {
      resultat: isValidatedStatus(fields.statut) ? "reussie" : "a-refaire",
      revu: [...(fields.acquis || []).map((name) => `${name} | ok`), ...(fields.a_revoir || []).map((name) => `${name} | a-revoir`)],
      resume: fields.resume
    };
  }

  function recallOutcome(recall, fields) {
    const lines = (fields?.revu || []).map((line) => {
      const [name = "", ...rest] = String(line ?? "").split("|");
      const word = recallWord(rest.join("|"));
      return { name: name.trim(), ok: RECALL_OK.test(word) && !RECALL_MISSED.test(word) };
    }).filter((line) => line.name);
    const items = (recall?.items || []).map((name) => {
      const line = lines.find((entry) => sameItem(entry.name, name));
      return { name, ok: line ? line.ok : null };
    });
    const word = recallWord(fields?.resultat);
    const passed = RECALL_MISSED.test(word) ? false
      : RECALL_OK.test(word) ? true
      : items.length > 0 && items.filter((item) => item.ok).length / items.length >= RECALL_PASS;
    return { passed, items };
  }

  // The end of a recall session, once. Passed: the pack is done, and each notion that came back goes up to « acquis »
  // (one that did not stays as the memory has it, and will join a later pack). Not passed: the pack stays as it is, to
  // be tried again another day. The session closes either way, even when its pack has left the memory meanwhile.
  // Returns { passed, items, recall }, or null when the session is not a recall in progress.
  function applyRecall(course, session, fields, { now = new Date() } = {}) {
    if (!session?.recallId || session.status !== "active") return null;
    const found = sessionRecall(course, session);
    const recall = found && found.status !== "done" ? found : null;
    const memory = course.memory;
    const today = localDate(now);
    const outcome = recallOutcome(recall || { items: [] }, fields);
    if (recall) {
      recall.attempts = (Number(recall.attempts) || 0) + 1;
      recall.triedAt = today;
    }
    if (recall && outcome.passed) {
      recall.status = "done";
      recall.doneAt = today;
      for (const item of outcome.items) {
        const known = (Array.isArray(memory.skills) ? memory.skills : []).some((skill) => sameItem(skill.name, item.name));
        if (known && item.ok !== false) upsertSkill(memory, { name: item.name, level: "acquis", note: "retrouvée en révision" }, { today, keep: "stronger" });
      }
    }
    session.status = "completed";
    session.updatedAt = now.toISOString();
    session.summary = clip(String(fields?.resume || "").trim(), 300) || (outcome.passed ? "Révision réussie." : "Révision à refaire un autre jour.");
    return { ...outcome, recall };
  }

  // ── Exécutions du terminal intégré ─────────────────────────────────────────

  const PYTHON_TOOL = /^(?:python(?:3(?:\.\d+)?)?|py|pip3?|ipython3?)(?:\.exe)?$/i;
  const PYTHON_INTERPRETER = /^(?:python(?:3(?:\.\d+)?)?|py|ipython3?)(?:\.exe)?$/i;
  const programName = (word) => String(word || "").split(/[\\/]/).pop();
  const SECRET_PATTERNS = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\bAIza[0-9A-Za-z_-]{35}\b/g,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
  ];
  // What a name receives, on its line: `"token": "…"`, `token: str = "…"`, « Mot de passe : … ». Code is not a secret: a
  // call (`secrets.token_hex(16)`) or an unquoted attribute path (`self.bridge.token`) stays readable.
  const SIGN = String.raw`["']?(?:[ \t]*:[ \t]*[A-Za-z][\w.|[\] \t]{0,30})?[ \t]*[:=][ \t]*`;
  const VALUE_END = String.raw`(?![A-Za-z0-9_\-./+=(])`;
  const PASSWORD_NAMES = "passw(?:or)?d|passphrase|mot[_ -]?de[_ -]?passe";
  const SECRET_ASSIGNMENT = new RegExp(`((?:api[_-]?key|secret|token(?!i[sz])|${PASSWORD_NAMES}|authorization)[A-Za-z0-9_]{0,60}${SIGN}["']?)([A-Za-z0-9_\\-./+=]{8,})${VALUE_END}`, "gi");
  const KEY_ASSIGNMENT = new RegExp(`((?:key|(?:^|[^A-Za-zÀ-ÿ])cl[eé]f?(?: api)?)[A-Za-z0-9_]{0,60}${SIGN}["']?)([A-Za-z0-9_\\-./+=]{16,})${VALUE_END}`, "gi");
  const PHRASE_ASSIGNMENT = new RegExp(`((?:${PASSWORD_NAMES})\\d?${SIGN}(["']))([^"'\\n()[\\]{}<>\\\\|^]{16,200})(?=\\2)`, "gi");
  const BEARER = /((?:authorization["']?[ \t]*[:=][ \t]*["']?(?:bearer|basic)|\bbearer)\s+)([A-Za-z0-9._~+/-]{12,}=*)/gi;
  const ATTRIBUTE_PATH = /^[A-Za-z_]+(?:\.[A-Za-z_]+)+$/;
  // A message for the user (`errors.password = "Mot de passe trop court"`), not a passphrase.
  const SENTENCE = /^[A-ZÀ-Ý]\D*$|[:?!.…]\s*$|[Mm]ot de passe|[Pp]assword/;
  const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:@/]*:)[^\s@/]+(?=@)/gi;
  // On a command line nothing is an exercise value: what a secret-looking variable or flag receives is a secret.
  const COMMAND_VARIABLE = /(\b[A-Za-z0-9_]*(?:api[_-]?key|secret|token|passw(?:or)?d|pwd|mot_de_passe)[A-Za-z0-9_]*=)(?!=|\$|["']?\[masqué\])("[^"]*"|'[^']*'|[^\s"';&|]+)/gi;
  // PowerShell allows spaces around the sign: `$env:API_TOKEN = "…"`.
  const COMMAND_POWERSHELL = /(\$env:[A-Za-z0-9_]*(?:api[_-]?key|secret|token|passw(?:or)?d|pwd|mot_de_passe)[A-Za-z0-9_]*[ \t]*=[ \t]*)(?!=|\$|["']?\[masqué\])("[^"]*"|'[^']*'|[^\s"';&|]+)/gi;
  const COMMAND_FLAG = /(--[A-Za-z-]*?(?:api[-_]?key|secret|token|passw(?:or)?d|pwd)(?:=|\s+))(?![-$]|["']?\[masqué\])("[^"]*"|'[^']*'|[^\s;&|]+)/gi;
  const RUN_HEADERS = {
    error: "exécution libre, envoyée seule : le programme s'est arrêté sur une erreur.",
    fixed: "exécution libre, envoyée seule : nouvelle version après ton indice, terminée sans erreur.",
    attached: "dernière exécution, jointe par l'interface à son message.",
    manual: "exécution envoyée par lui depuis le terminal."
  };
  const NODE_TOOL = /^(?:node|nodejs|npm|npx|pnpm|yarn|deno|bun|tsx|ts-node)(?:\.exe|\.cmd)?$/i;
  const CPP_TOOL = /^(?:g\+\+|clang\+\+|c\+\+|cmake|ctest)(?:\.exe)?$/i;

  function commandSegments(command) {
    return String(command || "").split(/&&|\|\||;|\|/).map((part) => part.trim()).filter(Boolean);
  }

  function segmentWords(segment) {
    const words = (segment.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((word) => word.replace(/^(["'])(.*)\1$/, "$2"));
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    return words;
  }

  // Recognise Python commands for local diagnostics.
  function isPythonCommand(command) {
    return commandSegments(command).some((segment) => {
      const words = segmentWords(segment);
      return Boolean(words.length) && (PYTHON_TOOL.test(programName(words[0])) || /\.py$/i.test(words[0]));
    });
  }

  function isReplCommand(command) {
    return commandSegments(command).some((segment) => {
      const words = segmentWords(segment);
      if (!words.length) return false;
      if (/^(?:node|nodejs)(?:\.exe)?$/i.test(programName(words[0]))) return words.length === 1;
      if (!PYTHON_INTERPRETER.test(programName(words[0]))) return false;
      return !words.slice(1).some((word) => /\.py$/.test(word) || word === "-c" || word === "-m");
    });
  }

  // Which commands get a local status in the terminal bar.
  function isCourseCommand(command, language) {
    if (language === "python") return isPythonCommand(command);
    if (language === "cpp") return commandSegments(command).some((part) => CPP_TOOL.test(programName(segmentWords(part)[0])));
    if (language === "javascript") {
      return commandSegments(command).some((segment) => {
        const words = segmentWords(segment);
        return Boolean(words.length) && (NODE_TOOL.test(programName(words[0])) || /\.(?:js|mjs|cjs|ts)$/i.test(words[0]));
      });
    }
    if (language === "shell" || language === "autre") return Boolean(String(command || "").trim());
    return false;
  }

  function formatCheckForKenobi(text, { attempt = 1, expected = "", selection = false } = {}) {
    return [
      `[Exécution — tentative n° ${attempt} pour la consigne en cours.${expected ? ` Attendu : « ${clip(expected, 300)} ».` : ""}]`,
      selection ? "Sélection du terminal envoyée pour vérification :" : "Écran de son terminal, envoyé par lui pour vérification :",
      fence("text", truncateLines(maskScreen(text), { max: 7000 }) || "(écran vide)")
    ].join("\n");
  }

  function parseTraceback(output, file) {
    const lines = String(output || "").split("\n");
    let index = -1;
    let type = "";
    let message = "";
    for (let position = lines.length - 1; position >= 0; position -= 1) {
      const match = lines[position].match(/^([A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Warning))(?::\s?(.*))?$/);
      if (match) {
        type = match[1].split(".").pop();
        message = (match[2] || "").trim();
        index = position;
        break;
      }
    }
    if (!type) return null;
    let line = null;
    let where = "";
    for (let position = index; position >= 0; position -= 1) {
      const frame = lines[position].match(/^\s*File "([^"]+)", line (\d+)/);
      if (!frame) continue;
      const name = programName(frame[1]);
      if (!where) { where = name; line = Number(frame[2]); }
      if (file && name === programName(file)) { where = name; line = Number(frame[2]); break; }
    }
    return { type, message, line, file: where || null };
  }

  function runStatus(run) {
    if (run?.exit === 0) return "ok";
    if (run?.exit === 130 || /(^|\n)KeyboardInterrupt\s*$/.test(String(run?.output || ""))) return "interrupted";
    return "error";
  }

  function summarizeRun(run) {
    const status = runStatus(run);
    const error = status === "error" ? parseTraceback(run.output, run.file) : null;
    const message = error?.message ? maskKnownValues(maskSecrets(error.message), commandSecretValues(run.cmd)) : "";
    return {
      status,
      errorType: error?.type || "",
      errorLine: error?.line || null,
      errorMessage: clip(message, 240)
    };
  }

  function runLabel(summary, exit) {
    // « Sans erreur », pas « Réussi » : seul le verdict de Kenobi dit si la consigne est réussie.
    if (summary.status === "ok") return "Sans erreur";
    if (summary.status === "interrupted") return "Interrompu";
    if (summary.errorType) return `${summary.errorType}${summary.errorLine ? ` · ligne ${summary.errorLine}` : ""}`;
    return `Erreur · code ${exit ?? "?"}`;
  }

  // What the conversation keeps of a run: enough for the card, never the whole output, secrets masked before the cut. Its
  // identifier leads back to the terminal bar, when the run is sent again.
  function runRecord(run) {
    return {
      id: run.id || "",
      cmd: clip(maskCommand(run.cmd), 300),
      exit: Number.isInteger(run.exit) ? run.exit : null,
      file: run.file || "",
      lesson: run.lesson || "",
      source: run.source || "shell",
      durationMs: Number.isFinite(run.durationMs) ? run.durationMs : null,
      ...summarizeRun(run)
    };
  }

  // How many times a letter follows a digit: a random value has some, a word or a numbered name (`python3`,
  // `layoutVersion2`) has none.
  const randomness = (value) => (value.match(/\d[A-Za-z]/g) || []).length;
  const isQuoted = (prefix) => /["']$/.test(prefix);

  // Under a secret name, a long value is a secret even without a digit. A short one may be what the exercise is about
  // (`mot_de_passe = "python3"`): only a random one is, printed on a screen or given to a token or an API key.
  function isSecret(prefix, value) {
    if (value.length >= 16) return isQuoted(prefix) || !ATTRIBUTE_PATH.test(value);
    return randomness(value) > 0 && (isQuoted(prefix) ? /^(?:api|token)/i : /:[ \t]*$/).test(prefix);
  }

  // « key » and « clé » name many other things: only a long random value is a secret, and without quotes it can be the
  // name of a variable (`key = sha256OfTheFile`).
  const isRandomKey = (prefix, value) => randomness(value) >= (isQuoted(prefix) ? 1 : 2);
  // « Bearer authentication » is a phrase, unless it follows « Authorization: ».
  const isBearer = (prefix, value) => /^authorization/i.test(prefix) || !/^[a-z]+$/.test(value);

  // The generic masking pass. When `found` is an array, it also receives each secret taken out, as written.
  function redactSecrets(text, found) {
    const hide = (secret) => {
      if (found) found.push(secret);
      return "[masqué]";
    };
    const hideIf = (test) => (whole, prefix, secret) => (test(prefix, secret) ? prefix + hide(secret) : whole);
    let value = String(text ?? "");
    for (const pattern of SECRET_PATTERNS) value = value.replace(pattern, hide);
    return value
      .replace(BEARER, hideIf(isBearer))
      .replace(URL_PASSWORD, (whole, prefix) => prefix + hide(whole.slice(prefix.length)))
      .replace(PHRASE_ASSIGNMENT, (whole, prefix, quote, phrase) => (SENTENCE.test(phrase) ? whole : prefix + hide(phrase)))
      .replace(SECRET_ASSIGNMENT, hideIf(isSecret))
      .replace(KEY_ASSIGNMENT, hideIf(isRandomKey));
  }

  function maskSecrets(text) {
    return redactSecrets(text);
  }

  // The strict command rules alone, so that they can also run line by line on a screen. Same `found` as above, quotes off.
  function maskTyped(line, found) {
    const hide = (whole, prefix, secret) => {
      if (found) found.push(secret.replace(/^(["'])(.*)\1$/, "$2"));
      return `${prefix}[masqué]`;
    };
    return line.replace(COMMAND_VARIABLE, hide).replace(COMMAND_POWERSHELL, hide).replace(COMMAND_FLAG, hide);
  }

  function maskCommand(command) {
    return maskTyped(maskSecrets(command));
  }

  // The values that `maskCommand` takes out of a command line, without their quotes.
  function commandSecretValues(command) {
    const found = [];
    maskTyped(redactSecrets(command, found), found);
    return found;
  }

  // A program may print back the secret it was given (an error that copies its command line): the same values, word
  // for word, are masked in its output. Short values would hide unrelated text, and the work stays linear: a plain
  // string split per value, a handful of values at most.
  function maskKnownValues(text, values) {
    const wanted = [...new Set(values)].filter((secret) => secret.length >= 6 && !"[masqué]".includes(secret));
    wanted.sort((a, b) => b.length - a.length);
    let value = String(text ?? "");
    for (const secret of wanted.slice(0, 20)) value = value.split(secret).join("[masqué]");
    return value;
  }

  // The terminal screen shows each command the learner typed after the prompt, so it gets the strict rules too: generic
  // masking on the whole text first (a key block spans lines), then the command rules on each line, never across two.
  function maskScreen(text) {
    return maskSecrets(text).split("\n").map((line) => maskTyped(line)).join("\n");
  }

  function truncateLines(text, { head = 60, tail = 40, max = 4000 } = {}) {
    let value = String(text ?? "");
    const lines = value.split("\n");
    if (lines.length > head + tail) value = [...lines.slice(0, head), `[… ${lines.length - head - tail} lignes coupées …]`, ...lines.slice(-tail)].join("\n");
    const chars = Array.from(value);
    if (chars.length > max) {
      const half = Math.max(50, Math.floor((max - 30) / 2));
      value = `${chars.slice(0, half).join("")}\n[… sortie coupée …]\n${chars.slice(-half).join("")}`;
    }
    return value;
  }

  function truncateCode(code, max = 5000) {
    const value = String(code ?? "");
    const cut = clip(value, max);
    return cut.length < value.length ? `${cut}\n# [… fichier coupé …]` : value;
  }

  function fence(language, content) {
    const longest = Math.max(2, ...(String(content).match(/`+/g) || []).map((ticks) => ticks.length));
    const marker = "`".repeat(longest + 1);
    return `${marker}${language}\n${content}\n${marker}`;
  }

  function fileLanguage(file) {
    const name = String(file || "");
    if (/\.py$/i.test(name)) return "python";
    if (/\.(?:cpp|hpp|h)$/i.test(name)) return "cpp";
    if (/\.(?:js|mjs|cjs)$/i.test(name)) return "javascript";
    if (/\.sh$/i.test(name)) return "bash";
    return "text";
  }

  // Message sent to Kenobi for a run: the real command, code and output, secrets masked, under 12 000 characters.
  function formatRunForKenobi(run, { reason = "manual", budget = 9000, attempt = 1, expected = "" } = {}) {
    const summary = summarizeRun(run);
    const seconds = Number.isFinite(run.durationMs) ? formatSeconds(Math.max(run.durationMs, 100) / 1000) : "";
    const header = reason === "exercise"
      ? `tentative n° ${attempt} pour la consigne en cours.${expected ? ` Attendu : « ${clip(expected, 300)} ».` : ""}`
      : RUN_HEADERS[reason] || RUN_HEADERS.manual;
    const lines = [`[Exécution — ${header}]`];
    const folder = run.cwd ? maskSecrets(run.cwd) : "";
    lines.push(`Commande : \`${maskCommand(run.cmd)}\`${folder ? ` · dossier \`${folder}\`` : ""} · code de retour ${run.exit ?? "inconnu"}${seconds ? ` · ${seconds}` : ""}`);
    if (summary.status === "error" && summary.errorType) {
      lines.push(`Erreur repérée : ${summary.errorType}${summary.errorLine ? ` à la ligne ${summary.errorLine}` : ""}${summary.errorMessage ? ` — ${summary.errorMessage}` : ""}`);
    }
    if (summary.status === "interrupted") lines.push("Programme interrompu par lui (Ctrl+C).");
    const room = budget - lines.join("\n").length - 160;
    if (room > 600) {
      const codeMax = run.code ? Math.min(5000, Math.floor(room * 0.55)) : 0;
      if (run.code) lines.push("", `Fichier \`${run.file || "exercice.py"}\` :`, fence(fileLanguage(run.file), truncateCode(maskSecrets(run.code), codeMax)));
      const printed = maskKnownValues(maskSecrets(run.output || ""), commandSecretValues(run.cmd));
      const output = truncateLines(printed, { max: Math.max(300, room - codeMax) });
      lines.push("", run.truncated ? "Sortie du terminal (début et fin) :" : "Sortie du terminal :", fence("text", output || "(aucune sortie)"));
    }
    return lines.join("\n");
  }

  function formatFileForKenobi({ file, code }, { budget = 6000 } = {}) {
    return [
      `[Fichier ouvert dans l'éditeur, joint par l'interface : \`${file}\` — sortie non capturée]`,
      fence(fileLanguage(file), truncateCode(maskSecrets(code), Math.max(400, Math.min(5000, budget - 200))))
    ].join("\n");
  }

  function formatTerminalSnapshot(text, { selection = false } = {}) {
    return [
      `[Terminal — ${selection ? "sélection" : "écran"} envoyé par lui depuis l'interface]`,
      fence("text", truncateLines(maskScreen(text), { max: 6000 }) || "(écran vide)")
    ].join("\n");
  }

  function formatShellActivity({ commands, cwd }, { attempt = 0, expected = "", budget = 7000 } = {}) {
    const recent = commands.slice(-12);
    const values = recent.flatMap(({ cmd }) => commandSecretValues(cmd));
    const redact = (text) => maskKnownValues(maskScreen(text), values);
    // Allocate space to every command, not just the last long output.
    const perCommand = Math.max(220, Math.floor((budget - 700) / recent.length));
    const transcript = recent.map((entry) => {
      const command = truncateLines(maskKnownValues(maskCommand(entry.cmd), values), { max: Math.min(600, Math.floor(perCommand * 0.43)) });
      const folder = truncateLines(redact(entry.cwd), { max: Math.min(180, Math.floor(perCommand * 0.19)) });
      const status = Number.isInteger(entry.exit) ? entry.exit : "inconnu";
      const output = truncateLines(redact(entry.output), { max: Math.max(45, perCommand - command.length - folder.length - 85) });
      return `${folder ? `Dossier de départ : ${folder}\n` : ""}$ ${command}\nCode de retour : ${status}\nSortie${entry.truncated ? " (tronquée)" : ""} : ${output || "(aucune sortie)"}`;
    }).join("\n\n");
    return [
      attempt ? `[Exécution — tentative n° ${attempt} pour la consigne en cours.${expected ? ` Attendu : « ${clip(expected, 300)} ».` : ""}]`
        : "[Terminal — activité récente de la séance]",
      "Commandes terminées, dans l’ordre (sorties parfois abrégées).",
      cwd && `Dernier dossier signalé par le terminal : ${clip(redact(cwd), 240)}`,
      fence("text", transcript)
    ].filter(Boolean).join("\n");
  }

  // ── Fichiers joints à un message (code écrit ailleurs : VS Code, son propre terminal) ──

  const ATTACH_LIMITS = { files: 5, fileChars: 60000, totalChars: 100000, bytes: 512 * 1024 };
  const ATTACH_LANGUAGES = {
    py: "python", pyw: "python", pyi: "python", cpp: "cpp", hpp: "cpp", h: "cpp",
    json: "json", csv: "csv", tsv: "csv", sql: "sql", html: "html",
    htm: "html", css: "css", js: "javascript", mjs: "javascript", ts: "typescript", sh: "bash", ps1: "powershell",
    md: "markdown", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", cfg: "ini", conf: "ini", xml: "xml",
    txt: "texte", log: "texte", rst: "texte"
  };
  const ATTACH_ACCEPT = Object.keys(ATTACH_LANGUAGES).map((suffix) => `.${suffix}`).join(",");

  // The name as Kenobi and the conversation show it: no path, no backtick or line break.
  function cleanFileName(name) {
    return clip(String(name ?? "").split(/[\\/]/).pop().replace(/[`\u0000-\u001f]/g, "").trim(), 120) || "fichier.txt";
  }

  function attachedFileLanguage(name) {
    const suffix = String(name ?? "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
    return ATTACH_LANGUAGES[suffix] || null;
  }

  // Why this file cannot join the message (null when it can), before reading it.
  function attachmentProblem({ name, size }, joined = []) {
    if (!attachedFileLanguage(name)) return `${name} : seuls les fichiers texte se joignent (.py, .txt, .csv, .json, .md…).`;
    if (joined.length >= ATTACH_LIMITS.files) return `${ATTACH_LIMITS.files} fichiers au plus par message.`;
    if (size > ATTACH_LIMITS.bytes) return `${name} est trop gros pour la discussion : colle seulement la partie utile.`;
    return null;
  }

  // The file once read: { file } ready to join, or { error } in words for the learner.
  function readAttachment(name, text, joined = []) {
    const content = String(text ?? "").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
    if (content.includes("\u0000")) return { error: `${name} n’est pas un fichier texte.` };
    // The browser reads UTF-8: a file saved as Windows-1252 (French Excel CSV) arrives with « � » for each accent.
    if (content.includes("\ufffd")) return { error: `${name} n’est pas enregistré en UTF-8 : les accents seraient illisibles. Réenregistre-le en UTF-8 (dans Excel : « CSV UTF-8 »), puis joins-le de nouveau.` };
    if (!content.trim()) return { error: `${name} est vide.` };
    if (content.length > ATTACH_LIMITS.fileChars) return { error: `${name} est trop long (60 000 caractères au plus, environ 1 500 lignes) : joins la partie utile.` };
    const total = joined.reduce((sum, item) => sum + item.chars, 0) + content.length;
    if (total > ATTACH_LIMITS.totalChars) return { error: `Trop de texte pour un seul message (100 000 caractères au plus) : envoie ${name} dans le message suivant.` };
    const lines = content.replace(/\n$/, "").split("\n").length;
    return { file: { name, content, lines, chars: content.length } };
  }

  // A whole file for Kenobi, secrets masked; the conversation shows it as a card.
  function formatAttachedFile({ name, content, lines }) {
    return [
      `[Fichier joint : \`${name}\` — ${lines} ligne${lines > 1 ? "s" : ""}, pris sur son ordinateur]`,
      fence(attachedFileLanguage(name) || "texte", maskSecrets(content).replace(/\n$/, ""))
    ].join("\n");
  }

  // ── Connect the integrated terminal to the local shell ────────────────────

  const BRIDGE_FILE = "kenobi-terminal.py";

  // Code printed by the bridge ("8194-<48 hex>"): alone, inside a line copied from its window (spaces, quotes,
  // final dot) or inside a Kenobi link (#terminal=…).
  function parsePairing(value) {
    const match = String(value ?? "").match(/(?:^|[^0-9a-z])(?:terminal=)?(\d{4,5})-([0-9a-f]{48})(?![0-9a-z])/i);
    if (!match) return null;
    const port = Number(match[1]);
    return port >= 1024 && port <= 65535 ? { port, token: match[2].toLowerCase() } : null;
  }

  // The bridge never receives the pairing token: page and bridge prove to each other that they know it (HMAC-SHA-256
  // over both nonces, the bridge's port and the role). The page may be served over plain HTTP, where Web Crypto
  // (crypto.subtle) does not exist, so SHA-256 is computed here. terminal_bridge.py (PROTOCOL, PROOF_LABEL) is the
  // other side: tests/test_terminal_bridge.py and tests/core.test.js check the same vector.
  const BRIDGE_PROTOCOL_MIN = 3;
  const BRIDGE_PROOF_LABEL = "kenobi-terminal.v3";
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function sha256(bytes) {
    const length = bytes.length;
    const padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
    padded.set(bytes);
    padded[length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
    view.setUint32(padded.length - 4, (length << 3) >>> 0);
    const state = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    for (let offset = 0; offset < padded.length; offset += 64) {
      for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
      for (let i = 16; i < 64; i += 1) {
        const x = w[i - 15];
        const y = w[i - 2];
        w[i] = w[i - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[i - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10));
      }
      let [a, b, c, d, e, f, g, h] = state;
      for (let i = 0; i < 64; i += 1) {
        const one = h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i];
        const two = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c));
        h = g;
        g = f;
        f = e;
        e = (d + one) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (one + two) >>> 0;
      }
      [a, b, c, d, e, f, g, h].forEach((value, index) => { state[index] += value; });
    }
    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    state.forEach((value, index) => outView.setUint32(index * 4, value));
    return out;
  }

  const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

  function hmacSha256Hex(key, message) {
    const encoder = new TextEncoder();
    let keyBytes = encoder.encode(String(key));
    if (keyBytes.length > 64) keyBytes = sha256(keyBytes);
    const body = encoder.encode(String(message));
    const inner = new Uint8Array(64 + body.length);
    const outer = new Uint8Array(96);
    for (let i = 0; i < 64; i += 1) {
      inner[i] = (keyBytes[i] || 0) ^ 0x36;
      outer[i] = (keyBytes[i] || 0) ^ 0x5c;
    }
    inner.set(body, 64);
    outer.set(sha256(inner), 64);
    return toHex(sha256(outer));
  }

  // role: "bridge" (the bridge's proof, checked by the page) or "page" (answered once the bridge has proved itself).
  function bridgeProof(role, secret, port, pageNonce, bridgeNonce) {
    return hmacSha256Hex(secret, `${BRIDGE_PROOF_LABEL}|${role}|${port}|${pageNonce}|${bridgeNonce}`);
  }

  // The bridge speaks an older protocol than this page: it cannot prove itself, the learner has to download the new one.
  function bridgeTooOld(info) {
    return Number(info?.protocol || 1) < BRIDGE_PROTOCOL_MIN;
  }

  function sameText(left, right) {
    const a = String(left);
    const b = String(right);
    let difference = a.length ^ b.length;
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return difference === 0;
  }

  function randomHex(size = 16) {
    const bytes = new Uint8Array(size);
    globalThis.crypto.getRandomValues(bytes);
    return toHex(bytes);
  }

  function clientOs(nav = {}) {
    const platform = String(nav.userAgentData?.platform || nav.platform || "").toLowerCase();
    const agent = String(nav.userAgent || "").toLowerCase();
    if (/win/.test(platform) || /windows/.test(agent)) return "windows";
    if (/mac|iphone|ipad/.test(platform) || /mac os x|macintosh/.test(agent)) return "macos";
    return "linux";
  }

  // The command runs the newest copy in the downloads folder: a browser names the next download
  // « kenobi-terminal(1).py », and an older copy may have been set for another address of Kenobi. The system says where
  // that folder is: on Linux it has the name of its language (Téléchargements…), on Windows it can be moved to another
  // drive. Where it cannot say, browsers save in Downloads. `sh` because zsh refuses a pattern that finds nothing.
  const BRIDGE_GLOB = BRIDGE_FILE.replace(".py", "*.py");

  function bridgeLaunch(os) {
    if (os === "windows") {
      return {
        command: `py "$((ls "$((New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path)\\${BRIDGE_GLOB}","$HOME\\Downloads\\${BRIDGE_GLOB}" -ea 0 | sort LastWriteTime | select -Last 1).FullName)"`,
        where: "Dans PowerShell",
        note: "Elle lance la dernière copie téléchargée. Ou double-clique sur le fichier. Il faut Python 3 : python.org, ou « winget install Python.Python.3.13 »."
      };
    }
    if (os === "macos") {
      return {
        command: `python3 "$(ls -t ~/Downloads/${BRIDGE_GLOB} | head -n 1)"`,
        where: "Dans le Terminal",
        note: "Elle lance la dernière copie téléchargée. Python 3 est là sur la plupart des Mac ; sinon python.org."
      };
    }
    return {
      command: `python3 "$(sh -c 'ls -t "$(xdg-user-dir DOWNLOAD)"/${BRIDGE_GLOB} ~/Downloads/${BRIDGE_GLOB}' 2>/dev/null | head -n 1)"`,
      where: "Dans ton terminal",
      note: "Elle trouve ton dossier de téléchargements (Téléchargements, Downloads…) et lance la dernière copie. Enregistré ailleurs : tape python3 et une espace, glisse le fichier dans le terminal, puis Entrée."
    };
  }

  // ── A whole session at once ────────────────────────────────────────────────

  // What drawing a session asks message after message (taskState, answersAttempt, quizAnswer, latestQuiz), read in one
  // pass: each of them reads the whole session again. A settled message whose instruction is not in `tasks` only says
  // again the one already open (repeatsOpenTask).
  function readSession(session) {
    const reading = {
      tasks: new Map(sessionTasks(session).map((task) => [task.messageId, task])),
      answering: new Set(),
      quizAnswers: new Map(),
      latestQuiz: latestQuiz(session)
    };
    let asked = null;
    for (const message of Array.isArray(session?.messages) ? session.messages : []) {
      if (normalizeRole(message.role) === "user") {
        asked = message;
        const quiz = message.qcm?.messageId;
        if (quiz && !reading.quizAnswers.has(quiz)) reading.quizAnswers.set(quiz, message);
      } else if (carriesAttempt(asked)) reading.answering.add(message.id);
    }
    return reading;
  }

  // ── Server-sent events ─────────────────────────────────────────────────────

  // Reads a stream of events piece by piece: each call returns the events that end with this piece, { type, data }, their
  // data read as JSON (an event whose data is not JSON is dropped). A line ends with \n, \r\n or \r, and a piece can
  // stop anywhere, between the two characters of a \r\n included.
  function eventReader() {
    let buffer = "";
    let halfEnd = false;
    return (text) => {
      const piece = String(text ?? "");
      if (!piece) return [];
      buffer += (halfEnd && piece.startsWith("\n") ? piece.slice(1) : piece).replace(/\r\n?/g, "\n");
      halfEnd = piece.endsWith("\r");
      const events = [];
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const event = parseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (event) events.push(event);
      }
      return events;
    };
  }

  function parseEvent(raw) {
    let type = "message";
    const data = [];
    for (const line of raw.split("\n")) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    try {
      return data.length ? { type, data: JSON.parse(data.join("\n")) } : null;
    } catch {
      return null;
    }
  }

  // ── Several pages, one saved state ─────────────────────────────────────────
  // Two tabs, a phone or a call through the voice gateway can save while a page holds changes of its own. Both started
  // from the same saved state, the common ancestor: each side's changes are read against it, and the saved ones join
  // the page's state in place (the page holds its sessions and messages, the reply being written among them).
  // What only one side changed is kept. Lists of objects are merged entry by entry: what each side added stays, what
  // one side removed goes unless the other changed it. What both changed stays as the page has it, except where the
  // other version knows more: the furthest status of a lesson or a recall, the latest date, the notion seen last.

  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const entryId = (entry) => String(entry?.id ?? "");
  const skillId = (skill) => stripAccents(skill?.name).toLowerCase().replace(/\s+/g, " ").trim();
  // Written by looking at a course, not by working in it: no reason to bring back one deleted on the other side, nor to
  // draw the page again.
  const VISIT_FIELDS = new Set(["updatedAt", "lastSessionId"]);
  const LESSON_PROGRESS = ["todo", "current", "review", "done"];

  function moment(value) {
    const time = Date.parse(value ?? "");
    return Number.isNaN(time) ? -Infinity : time;
  }

  // The same JSON data: neither the order of the keys nor a key without a value makes a difference.
  function sameData(a, b, ignored = null) {
    if (a === b) return true;
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameData(item, b[index], ignored));
    if (!isObject(a) || !isObject(b)) return false;
    const keys = (value) => Object.keys(value).filter((key) => value[key] !== undefined && !ignored?.has(key));
    const left = keys(a);
    return left.length === keys(b).length && left.every((key) => hasOwn(b, key) && sameData(a[key], b[key], ignored));
  }

  // One field. `settle(page, saved)` picks the value when both sides changed it, the page's by default.
  function mergeField(base, page, saved, key, settle = (own) => own) {
    const [before, own, other] = [base?.[key], page[key], saved[key]];
    if (sameData(own, other) || sameData(before, other)) return false;
    const value = sameData(before, own) || own === undefined ? other : other === undefined ? own : settle(own, other);
    if (sameData(value, own)) return false;
    if (value === undefined) delete page[key];
    else page[key] = value;
    return true;
  }

  // Every field but those of `skip`, merged by their own rule. True when what the page shows changed.
  function mergeFields(base, page, saved, settle = {}, skip = []) {
    let changed = false;
    for (const key of new Set([...Object.keys(page), ...Object.keys(saved)])) {
      if (skip.includes(key) || key === "__proto__") continue;
      if (mergeField(base, page, saved, key, hasOwn(settle, key) ? settle[key] : undefined) && !VISIT_FIELDS.has(key)) changed = true;
    }
    return changed;
  }

  // Entries by key. Two entries that share one (an old collision of identifiers) are told apart by their rank.
  function keyed(list, keyOf) {
    const seen = new Map();
    return (Array.isArray(list) ? list : []).map((entry) => {
      const key = keyOf(entry);
      const rank = seen.get(key) || 0;
      seen.set(key, rank + 1);
      return [rank ? `${key}\u0000${rank}` : key, entry];
    });
  }

  // The saved entries the page did not have, each after the one it follows there.
  function insertEntries(kept, theirs, fresh) {
    const ours = new Set(kept.map(([key]) => key));
    const followers = new Map([[null, []]]);
    let anchor = null;
    for (const [key, entry] of theirs) {
      if (fresh.has(entry)) followers.get(anchor).push(entry);
      else if (ours.has(key)) followers.set((anchor = key), []);
    }
    return [...followers.get(null), ...kept.flatMap(([key, entry]) => [entry, ...(followers.get(key) || [])])];
  }

  // The same for messages, one exchange (a question and what answers it) at a time: in time order with the exchanges
  // the page added at the same place, and never in the middle of one. A verdict is read on the answer that comes right
  // after an attempt.
  function insertExchanges(kept, theirs, fresh) {
    const list = kept.map(([, message]) => message);
    const ours = new Map(kept);
    const shared = new Set(theirs.map(([key]) => ours.get(key)));
    const asks = (message) => normalizeRole(message?.role) === "user";
    const nextQuestion = (from) => {
      let at = from;
      while (at < list.length && !asks(list[at])) at += 1;
      return at;
    };
    let previous = null;
    for (let index = 0; index < theirs.length; index += 1) {
      const [key, message] = theirs[index];
      if (!fresh.has(message)) {
        previous = ours.get(key) || previous;
        continue;
      }
      const exchange = [message];
      while (index + 1 < theirs.length && fresh.has(theirs[index + 1][1]) && !asks(theirs[index + 1][1])) {
        index += 1;
        exchange.push(theirs[index][1]);
      }
      let at = previous ? list.indexOf(previous) + 1 : 0;
      if (asks(message)) {
        at = nextQuestion(at);
        while (at < list.length && !shared.has(list[at]) && moment(list[at].createdAt) <= moment(message.createdAt)) at = nextQuestion(at + 1);
      }
      list.splice(at, 0, ...exchange);
      previous = exchange[exchange.length - 1];
    }
    return list;
  }

  // Merges a list of objects in place. `mergeEntry(base, page, saved)` merges an entry both sides have and tells whether
  // the page's changed; `insert` places the entries only the saved list has. A list that only the other side changed is
  // taken in its order.
  function mergeList(base, page, saved, { keyOf = entryId, mergeEntry = mergeFields, ignored = null, insert = insertEntries } = {}) {
    const news = { changed: false, added: [], removed: [] };
    if (sameData(base, saved)) return news;
    const untouched = sameData(base, page);
    const before = new Map(keyed(base, keyOf));
    const theirs = keyed(saved, keyOf);
    const others = new Map(theirs);
    const unchanged = (key, entry) => before.has(key) && sameData(before.get(key), entry, ignored);
    const kept = keyed(page, keyOf).filter(([key, entry]) => {
      if (others.has(key)) {
        if (mergeEntry(before.get(key), entry, others.get(key))) news.changed = true;
        return true;
      }
      if (!unchanged(key, entry)) return true;
      news.removed.push(entry);
      return false;
    });
    const ours = new Map(kept);
    news.added = theirs.filter(([key, entry]) => !ours.has(key) && !unchanged(key, entry)).map(([, entry]) => entry);
    const fresh = new Set(news.added);
    const merged = untouched ? theirs.map(([key, entry]) => ours.get(key) || entry) : insert(kept, theirs, fresh);
    if (merged.length !== page.length || merged.some((entry, index) => entry !== page[index])) {
      page.length = 0;
      for (const entry of merged) page.push(entry);
      news.changed = true;
    }
    return news;
  }

  // A list inside an object: merged by its entries when both sides have one, like any other field otherwise.
  function mergeListOf(base, page, saved, key, options) {
    if (!Array.isArray(page[key]) || !Array.isArray(saved[key])) return mergeField(base, page, saved, key);
    return mergeList(base?.[key], page[key], saved[key], options).changed;
  }

  // An entry that only makes sense as a whole (a level with the note that goes with it): one version or the other.
  function mergeWhole(prefersSaved) {
    return (base, page, saved) => {
      if (sameData(page, saved) || sameData(base, saved)) return false;
      if (!sameData(base, page) && !prefersSaved(page, saved)) return false;
      for (const key of Object.keys(page)) delete page[key];
      Object.assign(page, saved);
      return true;
    };
  }

  // The facts of the memory, newest first.
  function mergeFacts(base, page, saved) {
    const has = (list, text) => (Array.isArray(list) ? list : []).some((item) => sameItem(item, text));
    if (sameData(base, saved) || sameData(page, saved)) return false;
    const merged = sameData(base, page) ? [...saved]
      : [...saved.filter((text) => !has(page, text) && !has(base, text)), ...page.filter((text) => has(saved, text) || !has(base, text))];
    if (sameData(merged, page)) return false;
    page.splice(0, page.length, ...merged);
    return true;
  }

  const latest = (own, other) => (moment(other) > moment(own) ? other : own);
  const furthest = (steps) => (own, other) => (steps.indexOf(other) > steps.indexOf(own) ? other : own);
  const RECALL_SETTLE = { status: furthest(["todo", "done"]), attempts: (own, other) => Math.max(Number(own) || 0, Number(other) || 0), triedAt: latest, doneAt: latest };
  const LESSON_SETTLE = { status: furthest(LESSON_PROGRESS) };

  function mergeMemory(base, page, saved) {
    const parts = [
      mergeListOf(base, page, saved, "skills", { keyOf: skillId, mergeEntry: mergeWhole((own, other) => moment(other.updatedAt) > moment(own.updatedAt)) }),
      mergeListOf(base, page, saved, "journal", { mergeEntry: mergeWhole((own, other) => moment(other.date) > moment(own.date)) }),
      mergeListOf(base, page, saved, "recalls", { mergeEntry: (before, own, other) => mergeFields(before, own, other, RECALL_SETTLE) }),
      Array.isArray(page.facts) && Array.isArray(saved.facts) ? mergeFacts(base?.facts, page.facts, saved.facts) : mergeField(base, page, saved, "facts"),
      mergeFields(base, page, saved, {}, ["skills", "journal", "recalls", "facts"])
    ];
    return parts.some(Boolean);
  }

  function mergeSession(base, page, saved) {
    const messages = mergeListOf(base, page, saved, "messages", { insert: insertExchanges });
    return mergeFields(base, page, saved, { updatedAt: latest }, ["messages"]) || messages;
  }

  function mergeModule(base, page, saved) {
    const lessons = mergeListOf(base, page, saved, "lessons", { mergeEntry: (before, own, other) => mergeFields(before, own, other, LESSON_SETTLE) });
    return mergeFields(base, page, saved, {}, ["lessons"]) || lessons;
  }

  // Two pages that open on the same memory each pack its weak notions: the pack already saved is the one kept, unless
  // the learner has started the other.
  function dropTwinRecalls(base, course, saved) {
    const known = new Set(recallList(base?.memory).map(entryId));
    const theirs = recallList(saved.memory);
    const news = theirs.filter((recall) => !known.has(entryId(recall)));
    const twin = (recall) => news.some((other) => other.items.length === recall.items.length && other.items.every((name) => recall.items.some((item) => sameItem(item, name))));
    const extra = recallList(course.memory).filter((recall) => !known.has(entryId(recall)) && !theirs.some((other) => entryId(other) === entryId(recall))
      && twin(recall) && !(course.sessions || []).some((session) => session.recallId === recall.id));
    if (extra.length) course.memory.recalls = course.memory.recalls.filter((recall) => !extra.includes(recall));
  }

  function mergeCourse(base, page, saved) {
    const modules = mergeListOf(base, page, saved, "modules", { mergeEntry: mergeModule });
    const sessions = mergeListOf(base, page, saved, "sessions", { mergeEntry: mergeSession });
    const memory = isObject(page.memory) && isObject(saved.memory) ? mergeMemory(base?.memory, page.memory, saved.memory) : mergeField(base, page, saved, "memory");
    const fields = mergeFields(base, page, saved, { updatedAt: latest }, ["modules", "sessions", "memory"]);
    // One lesson in progress, the first that is not validated, whatever each side had.
    if (modules) normalizeCourseProgress(page);
    if (memory) dropTwinRecalls(base, page, saved);
    return modules || sessions || memory || fields;
  }

  // Merges the saved state into the page's, `base` being the one both started from. The course on screen stays the
  // page's own. Returns what came in: `changed`, the number of messages, the identifiers of the courses that joined or
  // left.
  function mergeStates(base, page, saved) {
    const messageIds = () => page.courses.flatMap((course) => (course.sessions || []).flatMap((session) => (session.messages || []).map(entryId)));
    const known = new Set(messageIds());
    const courses = mergeList(base?.courses, page.courses, saved.courses, { mergeEntry: mergeCourse, ignored: VISIT_FIELDS });
    const fields = mergeFields(base, page, saved, { updatedAt: latest }, ["courses", "activeCourseId"]);
    return {
      changed: courses.changed || fields,
      messages: messageIds().filter((id) => !known.has(id)).length,
      added: courses.added.map(entryId),
      removed: courses.removed.map(entryId)
    };
  }

  return {
    escapeHtml,
    inlineMarkdown,
    renderMarkdown,
    highlightCode,
    languageLabel,
    isOutputLanguage,
    normalizeRole,
    parseBlockFields,
    extractKenobiBlocks,
    BLOCK_KINDS,
    FIELD_ALIASES,
    MULTI_FIELDS,
    localDate,
    isValidatedStatus,
    SKILL_LEVELS,
    sameItem,
    skillLevelOf,
    upsertSkill,
    removeSkill,
    parseSkillLine,
    noteDifficulties,
    weakSkills,
    recordJournal,
    applyMemoryUpdate,
    lessonDigest,
    QUICK_ACTIONS,
    applyBilan,
    completeLesson,
    getCourse,
    getLessons,
    getLesson,
    getProgress,
    normalizeCourseProgress,
    sortedSessions,
    getResumeSession,
    createSession,
    formatDate,
    formatTime,
    formatSeconds,
    isPythonCommand,
    isReplCommand,
    parseTraceback,
    runStatus,
    summarizeRun,
    runLabel,
    runRecord,
    maskSecrets,
    truncateLines,
    fence,
    formatRunForKenobi,
    formatFileForKenobi,
    formatTerminalSnapshot,
    VERDICTS,
    verdictOf,
    replyVerdict,
    stripVerdictLead,
    firstParagraph,
    lessonTheory,
    lessonNeighbours,
    sessionBilan,
    taskState,
    openTask,
    repeatsOpenTask,
    answersAttempt,
    rememberFacts,
    quizAnswerIndex,
    quizOf,
    quizPrompt,
    messageQuiz,
    quizAnswer,
    latestQuiz,
    formatQuizAnswer,
    isLastMessage,
    replyLabels,
    closingQuestion,
    closedQuestion,
    fallbackReplies,
    courseTools,
    courseShort,
    courseMonogram,
    courseEmblem,
    courseOutline,
    upcomingLessons,
    resumePoint,
    learningSummary,
    greeting,
    RECALL_MIN,
    RECALL_SIZE,
    RECALL_OPEN,
    pendingRecalls,
    syncRecalls,
    sessionRecall,
    recallDetails,
    createRecallSession,
    recallFields,
    recallOutcome,
    applyRecall,
    isCourseCommand,
    formatCheckForKenobi,
    formatShellActivity,
    stripAccents,
    ATTACH_LIMITS,
    ATTACH_ACCEPT,
    plural,
    ERROR_TEXT,
    userMessage,
    httpError,
    cleanFileName,
    attachedFileLanguage,
    attachmentProblem,
    readAttachment,
    formatAttachedFile,
    parsePairing,
    bridgeProof,
    bridgeTooOld,
    sameText,
    randomHex,
    hmacSha256Hex,
    BRIDGE_PROTOCOL_MIN,
    clientOs,
    bridgeLaunch,
    readSession,
    eventReader,
    mergeStates
  };
});
