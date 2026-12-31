// Port of memory.py for the browser version: state validation, the plan of the course shipped with the
// application, and the course memories (MEMORY.md). memory.py stays the reference: same messages, same results.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KenobiMemory = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const Shared = typeof module === "object" && module.exports ? require("./shared.js") : root.KenobiShared;
  const { FORMER_LESSON_IDS, PLAN_COURSE_FIELDS, PLAN_MODULE_FIELDS, PLAN_LESSON_FIELDS, FIRST_BUILTIN_COURSES,
    SKILL_LEVELS, SKILL_TITLES, LEGACY_MEMORY_KEYS, RECALL_STATUSES, SESSION_STATUSES, MESSAGE_ROLES,
    RECENT_SESSIONS } = Shared.memory;
  const LESSON_STATUSES = Shared.memory.LESSON_STATUSES;
  // memory.COURSE_ID_RE and memory.ITEM_ID_RE are used with fullmatch: anchored here.
  const COURSE_ID_RE = /^[a-z0-9-]{1,100}$/;
  const ITEM_ID_RE = /^(?!\.)[^\x00-\x1f\x7f<>"'&`\/\\]{1,200}$/u;

  // `message` is a sentence for the person who imports or saves the backup; `detail` keeps the technical path
  // (« state.courses doit être un tableau. »), for the logs.
  class StateValidationError extends Error {
    constructor(message, detail = "") {
      super(message);
      this.name = "StateValidationError";
      this.detail = detail || message;
    }
  }

  // ── Python semantics on JSON values ─────────────────────────────────────────
  // sync_builtin_plan also runs on hand-written states: where Python would fail (KeyError, TypeError,
  // AttributeError, which server.py ignores), the same error name is thrown at the same point.

  class PythonError extends Error {
    constructor(name, message) {
      super(message);
      this.name = name;
    }
  }

  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const isDict = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const isNone = (value) => value === null || value === undefined;

  function typeName(value) {
    if (isNone(value)) return "NoneType";
    if (typeof value === "boolean") return "bool";
    if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
    if (typeof value === "string") return "str";
    return Array.isArray(value) ? "list" : "dict";
  }

  function truthy(value) {
    if (isNone(value)) return false;
    if (typeof value === "number") return value !== 0; // NaN is true in Python
    if (typeof value === "string" || Array.isArray(value)) return value.length > 0;
    if (typeof value === "object") return Object.keys(value).length > 0;
    return Boolean(value);
  }

  const orList = (value) => (truthy(value) ? value : []);

  // mapping.get(key, fallback)
  function get(mapping, key, fallback) {
    if (!isDict(mapping)) throw new PythonError("AttributeError", `'${typeName(mapping)}' object has no attribute 'get'`);
    return hasOwn(mapping, key) ? mapping[key] : fallback;
  }

  // container[key] with a string key
  function item(container, key) {
    if (isDict(container)) {
      if (hasOwn(container, key)) return container[key];
      throw new PythonError("KeyError", repr(key));
    }
    if (Array.isArray(container)) throw new PythonError("TypeError", "list indices must be integers or slices, not str");
    if (typeof container === "string") throw new PythonError("TypeError", "string indices must be integers, not 'str'");
    throw new PythonError("TypeError", `'${typeName(container)}' object is not subscriptable`);
  }

  // key in container
  function contains(container, key) {
    if (isDict(container)) return hasOwn(container, key);
    if (Array.isArray(container)) return container.some((value) => equal(value, key));
    if (typeof container === "string") return container.includes(key);
    throw new PythonError("TypeError", `argument of type '${typeName(container)}' is not iterable`);
  }

  // for value in container
  function iterate(container) {
    if (Array.isArray(container)) return container;
    if (typeof container === "string") return Array.from(container);
    if (isDict(container)) return Object.keys(container);
    throw new PythonError("TypeError", `'${typeName(container)}' object is not iterable`);
  }

  // Key of a Python dict or set: 1, 1.0 and True are the same key, lists and dicts cannot be keys.
  function hashKey(value) {
    if (isNone(value)) return "None";
    if (typeof value === "string") return `s:${value}`;
    if (typeof value === "boolean") return `n:${value ? 1 : 0}`;
    if (typeof value === "number") return Number.isNaN(value) ? {} : `n:${value === 0 ? 0 : value}`;
    throw new PythonError("TypeError", `unhashable type: '${typeName(value)}'`);
  }

  // ==, for JSON values
  function equal(a, b) {
    if (isNone(a) || isNone(b)) return isNone(a) && isNone(b);
    const numeric = (value) => typeof value === "number" || typeof value === "boolean";
    if (numeric(a) && numeric(b)) return Number(a) === Number(b);
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, index) => equal(value, b[index]));
    if (isDict(a)) {
      if (!isDict(b)) return false;
      const keys = Object.keys(a);
      return keys.length === Object.keys(b).length && keys.every((key) => hasOwn(b, key) && equal(a[key], b[key]));
    }
    return a === b;
  }

  function deepCopy(value) {
    if (Array.isArray(value)) return value.map(deepCopy);
    if (isDict(value)) return Object.fromEntries(Object.keys(value).map((key) => [key, deepCopy(value[key])]));
    return value;
  }

  function floatRepr(number) {
    if (Number.isNaN(number)) return "nan";
    if (!Number.isFinite(number)) return number > 0 ? "inf" : "-inf";
    if (number === 0) return Object.is(number, -0) ? "-0.0" : "0.0";
    const [mantissa, exponent] = Math.abs(number).toExponential().split("e");
    const digits = mantissa.replace(".", "");
    const point = Number(exponent) + 1;
    let text;
    if (point > 16 || point <= -4) {
      const power = point - 1;
      text = `${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ""}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
    } else if (point <= 0) {
      text = `0.${"0".repeat(-point)}${digits}`;
    } else if (point >= digits.length) {
      text = `${digits}${"0".repeat(point - digits.length)}.0`;
    } else {
      text = `${digits.slice(0, point)}.${digits.slice(point)}`;
    }
    return number < 0 ? `-${text}` : text;
  }

  // JavaScript has one number type: a number is printed as Python prints it after reading JSON.stringify's text
  // (an int below 1e21, a float otherwise).
  const numberText = (number) => (Number.isInteger(number) && Math.abs(number) < 1e21 ? String(number) : floatRepr(number));

  const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

  function reprText(text) {
    const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
    let out = quote;
    for (const character of text) {
      const code = character.codePointAt(0);
      if (character === quote || character === "\\") out += `\\${character}`;
      else if (character === "\t") out += "\\t";
      else if (character === "\n") out += "\\n";
      else if (character === "\r") out += "\\r";
      else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, "0")}`;
      else if (code < 0x7f || !NOT_PRINTABLE.test(character)) out += character;
      else if (code <= 0xff) out += `\\x${code.toString(16).padStart(2, "0")}`;
      else if (code <= 0xffff) out += `\\u${code.toString(16).padStart(4, "0")}`;
      else out += `\\U${code.toString(16).padStart(8, "0")}`;
    }
    return out + quote;
  }

  function repr(value) {
    if (isNone(value)) return "None";
    if (typeof value === "boolean") return value ? "True" : "False";
    if (typeof value === "number") return numberText(value);
    if (typeof value === "string") return reprText(value);
    if (Array.isArray(value)) return `[${value.map(repr).join(", ")}]`;
    return `{${Object.keys(value).map((key) => `${reprText(key)}: ${repr(value[key])}`).join(", ")}}`;
  }

  // str(value), as in an f-string
  const str = (value) => (typeof value === "string" ? value : repr(value));

  const JSON_ESCAPES = { '"': '\\"', "\\": "\\\\", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\b": "\\b", "\f": "\\f" };

  // json.dumps(value, ensure_ascii=False)
  function jsonDumps(value) {
    if (typeof value === "string") {
      return `"${value.replace(/[\x00-\x1f"\\]/g, (character) =>
        JSON_ESCAPES[character] || `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
    }
    if (isNone(value)) return "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "number") {
      if (Number.isNaN(value)) return "NaN";
      if (!Number.isFinite(value)) return value > 0 ? "Infinity" : "-Infinity";
      return numberText(value);
    }
    if (Array.isArray(value)) return `[${value.map(jsonDumps).join(", ")}]`;
    return `{${Object.keys(value).map((key) => `${jsonDumps(key)}: ${jsonDumps(value[key])}`).join(", ")}}`;
  }

  const isSpace = (code) => (code >= 0x09 && code <= 0x0d) || (code >= 0x1c && code <= 0x20) || code === 0x85 ||
    code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 ||
    code === 0x202f || code === 0x205f || code === 0x3000;

  function strip(text) {
    let start = 0;
    let end = text.length;
    while (start < end && isSpace(text.charCodeAt(start))) start += 1;
    while (end > start && isSpace(text.charCodeAt(end - 1))) end -= 1;
    return text.slice(start, end);
  }

  function rstrip(text) {
    let end = text.length;
    while (end > 0 && isSpace(text.charCodeAt(end - 1))) end -= 1;
    return text.slice(0, end);
  }

  // Python compares strings by code point; JavaScript's < compares UTF-16 units.
  function compareText(a, b) {
    if (!/[\ud800-\udfff]/.test(a + b)) return a < b ? -1 : a > b ? 1 : 0;
    const left = Array.from(a, (character) => character.codePointAt(0));
    const right = Array.from(b, (character) => character.codePointAt(0));
    for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
      if (left[index] !== right[index]) return left[index] - right[index];
    }
    return left.length - right.length;
  }

  // sorted(values, key=key, reverse=reverse): stable, equal keys keep their order.
  function sortedBy(values, key, reverse = false) {
    const entries = Array.from(iterate(values), (value, index) => ({ value, index, key: key(value) }));
    entries.sort((a, b) => (reverse ? compareText(b.key, a.key) : compareText(a.key, b.key)) || a.index - b.index);
    return entries.map((entry) => entry.value);
  }

  // ── Validation ──────────────────────────────────────────────────────────────

  // What a validation sentence says, without a field name: the usual name of each key of the state. The keys that exist
  // at several levels (id, title…) also carry the one of their container. Same text as memory.py.
  const KEY_NAMES = {
    activeCourseId: "le cours ouvert", courses: "la liste des cours", id: "l’identifiant", title: "le titre",
    description: "la description", updatedAt: "la date de mise à jour", goals: "les objectifs du cours",
    tools: "les outils du cours", language: "le langage des outils", file: "le fichier des outils",
    modules: "la liste des modules", brief: "la présentation du module", source: "le titre d’origine du module",
    lessons: "la liste des leçons", objectives: "les objectifs de la leçon", duration: "la durée",
    status: "l’état", sessions: "la liste des séances", startedAt: "la date de début",
    lessonId: "la leçon", summary: "le résumé", messages: "la liste des messages",
    role: "l’auteur d’un message", createdAt: "la date d’un message", content: "le texte d’un message",
    memory: "la mémoire du cours", lastSessionId: "la dernière séance de la mémoire", acquired: "les points acquis",
    toReview: "les points à revoir", nextFocus: "la prochaine étape", notes: "les notes",
    facts: "ce que Kenobi a retenu", reviews: "les révisions prévues", item: "la notion d’une révision",
    due: "la date d’une révision", kind: "le type de la leçon", profile: "le profil de l’apprenant",
    skills: "les notions suivies", name: "le nom d’une notion", level: "le niveau d’une notion",
    journal: "les leçons faites", date: "la date d’une leçon faite", note: "la note",
    recallId: "la révision à la demande d’une séance", recalls: "les révisions à la demande",
    items: "les notions d’une révision à la demande", number: "le numéro d’une révision à la demande",
    attempts: "le nombre d’essais d’une révision à la demande", madeAt: "la date d’une révision à la demande",
    triedAt: "la date du dernier essai d’une révision à la demande",
    doneAt: "la date de fin d’une révision à la demande",
  };
  const CONTAINER_NAMES = {
    state: "de la sauvegarde", courses: "d’un cours", modules: "d’un module", lessons: "d’une leçon",
    sessions: "d’une séance", messages: "d’un message", reviews: "d’une révision", skills: "d’une notion",
    journal: "d’une leçon faite", recalls: "d’une révision à la demande",
  };
  const AT_SEVERAL_LEVELS = new Set(["id", "title", "description", "updatedAt", "status", "duration", "summary", "note", "lessonId"]);
  const PATH_PART = /^([A-Za-z]+)(?:\[[0-9]+\])?$/;

  // The usual name of what a path of the state designates (« le titre d'une leçon »).
  function whatIs(path) {
    const parts = path.split(".");
    const last = PATH_PART.exec(parts[parts.length - 1]);
    const key = last ? last[1] : parts[parts.length - 1];
    let name = hasOwn(KEY_NAMES, key) ? KEY_NAMES[key] : "une valeur";
    if (AT_SEVERAL_LEVELS.has(key) && parts.length > 1) {
      const container = PATH_PART.exec(parts[parts.length - 2]);
      const holder = container ? container[1] : parts[parts.length - 2];
      name += " " + (hasOwn(CONTAINER_NAMES, holder) ? CONTAINER_NAMES[holder] : "");
    }
    return name.replace(/ +$/, "");
  }

  // The validation error: a sentence without a field name, and the technical detail apart.
  function fail(rule, path, detail) {
    const what = whatIs(path);
    const many = what.startsWith("les "); // the subject is plural: « les points acquis contiennent… »
    let message;
    if (path === "state") message = "Ce fichier n’est pas une sauvegarde de Kenobi.";
    else if (rule === "version") message = "Cette sauvegarde vient d’une autre version de Kenobi : elle ne peut pas être lue ici.";
    else if (rule === "unique") message = "Cette sauvegarde est incohérente : deux cours ont le même identifiant.";
    else if (rule === "active") message = "Cette sauvegarde est incohérente : le cours ouvert n’existe pas dans la liste des cours.";
    else if (rule === "missing") message = `Cette sauvegarde est incomplète : ${what} ${many ? "manquent" : "manque"}.`;
    else if (rule === "characters") message = `Cette sauvegarde est abîmée : ${what} ${many ? "contiennent" : "contient"} des caractères interdits.`;
    else if (rule === "value") message = `Cette sauvegarde est abîmée : ${what} ${many ? "ont" : "a"} une valeur inconnue.`;
    else if (path.endsWith("]")) message = `Cette sauvegarde est incomplète : ${what} ${many ? "contiennent" : "contient"} une valeur illisible.`;
    else message = `Cette sauvegarde est incomplète : ${what} ${many ? "sont illisibles" : "est illisible"}.`;
    throw new StateValidationError(message, detail);
  }

  function mapping(value, path) {
    if (!isDict(value)) fail("type", path, `${path} doit être un objet.`);
    return value;
  }

  function string(value, path, nonempty = false) {
    if (typeof value !== "string" || (nonempty && !strip(value))) {
      fail("type", path, `${path} doit être une chaîne${nonempty ? " non vide" : ""}.`);
    }
    return value;
  }

  // A number both versions read the same (memory._is_number): finite, at most 2**53 in size.
  const isNumber = (value) => typeof value === "number" && Math.abs(value) <= 2 ** 53;

  function duration(value, path) {
    if (typeof value !== "string" && !isNumber(value)) fail("type", path, `${path} doit être une chaîne ou un nombre.`);
    return value;
  }

  function number(value, path) {
    if (!isNumber(value)) fail("type", path, `${path} doit être un nombre.`);
    return value;
  }

  function stringList(value, path) {
    if (!Array.isArray(value)) fail("type", path, `${path} doit être un tableau.`);
    for (let index = 0; index < value.length; index += 1) string(value[index], `${path}[${index}]`);
    return value;
  }

  function requiredString(object, key, path, nonempty = false) {
    if (!hasOwn(object, key)) fail("missing", `${path}.${key}`, `${path}.${key} est requis.`);
    return string(object[key], `${path}.${key}`, nonempty);
  }

  function requiredId(object, path) {
    const value = requiredString(object, "id", path, true);
    if (!ITEM_ID_RE.test(value)) fail("characters", `${path}.id`, `${path}.id contient un caractère interdit ou dépasse 200 caractères.`);
    return value;
  }

  /** Validates the whole state and returns it unchanged; throws StateValidationError. */
  function validateState(state) {
    mapping(state, "state");
    if (get(state, "version") !== 1) fail("version", "state.version", "state.version doit être égal à 1.");
    const activeCourseId = requiredString(state, "activeCourseId", "state");
    const courses = get(state, "courses");
    if (!Array.isArray(courses)) fail("type", "state.courses", "state.courses doit être un tableau.");
    if (hasOwn(state, "updatedAt")) string(state.updatedAt, "state.updatedAt");

    const courseIds = [];
    courses.forEach((course, courseIndex) => {
      const path = `state.courses[${courseIndex}]`;
      mapping(course, path);
      const courseId = requiredString(course, "id", path, true);
      if (!COURSE_ID_RE.test(courseId)) fail("characters", `${path}.id`, `${path}.id ne peut contenir que les caractères a-z, 0-9 et - (100 au plus).`);
      courseIds.push(courseId);
      for (const key of ["title", "description"]) requiredString(course, key, path);
      if (hasOwn(course, "updatedAt")) string(course.updatedAt, `${path}.updatedAt`);
      if (hasOwn(course, "goals")) stringList(course.goals, `${path}.goals`);
      if (hasOwn(course, "tools")) {
        const tools = mapping(course.tools, `${path}.tools`);
        for (const key of ["language", "file"]) {
          if (hasOwn(tools, key)) string(tools[key], `${path}.tools.${key}`);
        }
      }

      const modules = get(course, "modules");
      if (!Array.isArray(modules)) fail("type", `${path}.modules`, `${path}.modules doit être un tableau.`);
      modules.forEach((module, moduleIndex) => {
        const modulePath = `${path}.modules[${moduleIndex}]`;
        mapping(module, modulePath);
        requiredId(module, modulePath);
        for (const key of ["title", "description"]) requiredString(module, key, modulePath);
        for (const key of ["brief", "source"]) {
          if (hasOwn(module, key)) string(module[key], `${modulePath}.${key}`);
        }
        const lessons = get(module, "lessons");
        if (!Array.isArray(lessons)) fail("type", `${modulePath}.lessons`, `${modulePath}.lessons doit être un tableau.`);
        lessons.forEach((lesson, lessonIndex) => {
          const lessonPath = `${modulePath}.lessons[${lessonIndex}]`;
          mapping(lesson, lessonPath);
          requiredId(lesson, lessonPath);
          requiredString(lesson, "title", lessonPath);
          if (hasOwn(lesson, "objectives")) stringList(lesson.objectives, `${lessonPath}.objectives`);
          if (hasOwn(lesson, "kind")) string(lesson.kind, `${lessonPath}.kind`);
          if (!hasOwn(lesson, "duration")) fail("missing", `${lessonPath}.duration`, `${lessonPath}.duration est requis.`);
          duration(lesson.duration, `${lessonPath}.duration`);
          const status = requiredString(lesson, "status", lessonPath);
          if (!LESSON_STATUSES.includes(status)) {
            fail("value", `${lessonPath}.status`, `${lessonPath}.status doit valoir : ${[...LESSON_STATUSES].sort().join(", ")}.`);
          }
        });
      });

      const sessions = get(course, "sessions");
      if (!Array.isArray(sessions)) fail("type", `${path}.sessions`, `${path}.sessions doit être un tableau.`);
      sessions.forEach((session, sessionIndex) => {
        const sessionPath = `${path}.sessions[${sessionIndex}]`;
        mapping(session, sessionPath);
        requiredId(session, sessionPath);
        for (const key of ["title", "startedAt", "updatedAt", "status", "lessonId", "summary"]) {
          requiredString(session, key, sessionPath);
        }
        if (!hasOwn(session, "duration")) fail("missing", `${sessionPath}.duration`, `${sessionPath}.duration est requis.`);
        duration(session.duration, `${sessionPath}.duration`);
        if (hasOwn(session, "recallId")) string(session.recallId, `${sessionPath}.recallId`);
        const messages = get(session, "messages");
        if (!Array.isArray(messages)) fail("type", `${sessionPath}.messages`, `${sessionPath}.messages doit être un tableau.`);
        messages.forEach((message, messageIndex) => {
          const messagePath = `${sessionPath}.messages[${messageIndex}]`;
          mapping(message, messagePath);
          requiredId(message, messagePath);
          for (const key of ["role", "createdAt", "content"]) requiredString(message, key, messagePath);
        });
      });

      const memory = mapping(get(course, "memory"), `${path}.memory`);
      if (!hasOwn(memory, "lastSessionId")) fail("missing", `${path}.memory.lastSessionId`, `${path}.memory.lastSessionId est requis.`);
      if (!isNone(memory.lastSessionId)) string(memory.lastSessionId, `${path}.memory.lastSessionId`);
      // The lists from before the profile are still read: an old backup stays valid, migrateMemory files them.
      for (const key of ["acquired", "toReview"]) {
        if (hasOwn(memory, key)) stringList(memory[key], `${path}.memory.${key}`);
      }
      for (const key of ["nextFocus", "notes"]) requiredString(memory, key, `${path}.memory`);
      for (const key of ["facts", "profile"]) {
        if (hasOwn(memory, key)) stringList(memory[key], `${path}.memory.${key}`);
      }
      if (hasOwn(memory, "reviews")) {
        const reviews = memory.reviews;
        if (!Array.isArray(reviews)) fail("type", `${path}.memory.reviews`, `${path}.memory.reviews doit être un tableau.`);
        reviews.forEach((review, reviewIndex) => {
          const reviewPath = `${path}.memory.reviews[${reviewIndex}]`;
          mapping(review, reviewPath);
          requiredString(review, "item", reviewPath, true);
          requiredString(review, "due", reviewPath, true);
        });
      }
      if (hasOwn(memory, "skills")) {
        const skills = memory.skills;
        if (!Array.isArray(skills)) fail("type", `${path}.memory.skills`, `${path}.memory.skills doit être un tableau.`);
        skills.forEach((skill, skillIndex) => {
          const skillPath = `${path}.memory.skills[${skillIndex}]`;
          mapping(skill, skillPath);
          requiredString(skill, "name", skillPath, true);
          const level = requiredString(skill, "level", skillPath);
          if (!SKILL_LEVELS.includes(level)) {
            fail("value", `${skillPath}.level`, `${skillPath}.level doit valoir : ${SKILL_LEVELS.join(", ")}.`);
          }
          for (const key of ["note", "updatedAt", "lessonId"]) {
            if (hasOwn(skill, key)) string(skill[key], `${skillPath}.${key}`);
          }
        });
      }
      if (hasOwn(memory, "journal")) {
        const journal = memory.journal;
        if (!Array.isArray(journal)) fail("type", `${path}.memory.journal`, `${path}.memory.journal doit être un tableau.`);
        journal.forEach((entry, entryIndex) => {
          const entryPath = `${path}.memory.journal[${entryIndex}]`;
          mapping(entry, entryPath);
          requiredId(entry, entryPath);
          requiredString(entry, "title", entryPath);
          requiredString(entry, "date", entryPath, true);
          if (hasOwn(entry, "note")) string(entry.note, `${entryPath}.note`);
        });
      }
      if (hasOwn(memory, "recalls")) {
        const recalls = memory.recalls;
        if (!Array.isArray(recalls)) fail("type", `${path}.memory.recalls`, `${path}.memory.recalls doit être un tableau.`);
        recalls.forEach((recall, recallIndex) => {
          const recallPath = `${path}.memory.recalls[${recallIndex}]`;
          mapping(recall, recallPath);
          requiredId(recall, recallPath);
          if (!hasOwn(recall, "items")) fail("missing", `${recallPath}.items`, `${recallPath}.items est requis.`);
          stringList(recall.items, `${recallPath}.items`);
          if (hasOwn(recall, "status") && !RECALL_STATUSES.includes(string(recall.status, `${recallPath}.status`))) {
            fail("value", `${recallPath}.status`, `${recallPath}.status doit valoir : ${RECALL_STATUSES.join(", ")}.`);
          }
          for (const key of ["number", "attempts"]) {
            if (hasOwn(recall, key)) number(recall[key], `${recallPath}.${key}`);
          }
          for (const key of ["madeAt", "triedAt", "doneAt"]) {
            if (hasOwn(recall, key)) string(recall[key], `${recallPath}.${key}`);
          }
        });
      }
    });

    if (new Set(courseIds).size !== courseIds.length) fail("unique", "state.courses", "Les identifiants de cours doivent être uniques.");
    if (!courseIds.includes(activeCourseId) && (courses.length > 0 || activeCourseId !== "")) {
      fail("active", "state.activeCourseId", "state.activeCourseId doit désigner un cours existant.");
    }
    return state;
  }

  // ── Plan of the course shipped with the application ─────────────────────────

  function* lessonsOf(course) {
    for (const module of iterate(item(course, "modules"))) {
      for (const lesson of iterate(item(module, "lessons"))) yield [module, lesson];
    }
  }

  /** The plan of a shipped course follows data/default-state.json, the learner keeps progress and sessions (see
   * memory.sync_builtin_plan); an active session whose lesson left the plan is closed. Mutates `state`; returns true if
   * it changed. */
  function syncBuiltinPlan(state, defaultState) {
    let changed = false;
    const references = new Map();
    for (const course of iterate(orList(get(truthy(defaultState) ? defaultState : {}, "courses")))) {
      if (isDict(course)) references.set(hashKey(get(course, "id")), course);
    }
    for (const course of iterate(orList(get(state, "courses")))) {
      const key = hashKey(get(course, "id"));
      const reference = deepCopy(references.has(key) ? references.get(key) : null);
      if (!truthy(reference)) continue;
      const planIds = new Set();
      for (const [, lesson] of lessonsOf(reference)) planIds.add(hashKey(item(lesson, "id")));
      const moved = new Map();
      for (const [former, renamed] of Object.entries(FORMER_LESSON_IDS)) {
        if (planIds.has(hashKey(renamed))) moved.set(hashKey(former), renamed);
      }
      const current = Array.from(lessonsOf(course), ([, lesson]) => lesson);
      const known = current.some((lesson) =>
        planIds.has(hashKey(get(lesson, "id"))) || moved.has(hashKey(get(lesson, "id"))));
      if (!known) continue; // an imported course that has the same id
      const done = new Set();
      for (const lesson of current) {
        if (get(lesson, "status") !== "done") continue;
        const id = get(lesson, "id");
        const idKey = hashKey(id);
        done.add(hashKey(moved.has(idKey) ? moved.get(idKey) : id));
      }
      const currentIds = current.map((lesson) => get(lesson, "id"));
      const modules = [];
      for (const module of iterate(orList(get(reference, "modules")))) {
        const lessons = [];
        for (const lesson of iterate(orList(get(module, "lessons")))) {
          const entry = {};
          for (const field of PLAN_LESSON_FIELDS) if (contains(lesson, field)) entry[field] = item(lesson, field);
          entry.status = done.has(hashKey(item(lesson, "id"))) ? "done" : "todo";
          lessons.push(entry);
        }
        // A lesson that arrived later, in a module whose project (its last lesson) is already validated, is behind. A
        // renamed lesson did not arrive: the learner had it, it keeps its state.
        if (lessons.length && lessons[lessons.length - 1].status === "done") {
          for (const lesson of lessons) {
            const names = [lesson.id, ...Object.keys(FORMER_LESSON_IDS).filter((former) => equal(FORMER_LESSON_IDS[former], lesson.id))];
            if (!names.some((name) => currentIds.some((id) => equal(id, name)))) lesson.status = "done";
          }
        }
        const entry = {};
        for (const field of PLAN_MODULE_FIELDS) if (contains(module, field)) entry[field] = item(module, field);
        entry.lessons = lessons;
        modules.push(entry);
      }
      const first = modules.flatMap((module) => module.lessons).find((lesson) => lesson.status !== "done");
      if (first) first.status = "current";
      const titles = new Map();
      for (const module of modules) {
        for (const lesson of module.lessons) {
          const id = item(lesson, "id");
          const title = item(lesson, "title");
          titles.set(hashKey(id), title);
        }
      }
      for (const session of iterate(orList(get(course, "sessions")))) {
        const lessonKey = hashKey(get(session, "lessonId"));
        const renamed = moved.has(lessonKey) ? moved.get(lessonKey) : null;
        if (!truthy(renamed)) {
          // The lesson left the plan: « Reprendre » must not lead back to it.
          if (equal(get(session, "status"), "active") && !truthy(get(session, "recallId")) && !planIds.has(lessonKey)) {
            session.status = "completed";
            changed = true;
          }
          continue;
        }
        session.lessonId = renamed;
        if (!titles.has(hashKey(renamed))) throw new PythonError("KeyError", repr(renamed));
        session.title = titles.get(hashKey(renamed));
        changed = true;
      }
      if (!equal(get(course, "modules"), modules)) {
        course.modules = modules;
        changed = true;
      }
      for (const field of PLAN_COURSE_FIELDS) {
        if (hasOwn(reference, field) && !equal(get(course, field), reference[field])) {
          course[field] = reference[field];
          changed = true;
        }
      }
    }
    return changed;
  }

  /** A course shipped after a learner started joins the state once, as data/default-state.json gives it; a course the
   * learner removed does not come back (see memory.offer_builtin_courses). Never throws. Mutates `state`; returns true
   * if it changed. */
  function offerBuiltinCourses(state, defaultState) {
    const field = (mapping, key) => (isDict(mapping) && hasOwn(mapping, key) ? mapping[key] : null);
    const courses = field(state, "courses");
    const references = field(defaultState, "courses");
    if (!Array.isArray(courses) || !Array.isArray(references)) return false;
    const known = field(state, "builtinCourses");
    const offered = Array.isArray(known) ? known.filter((id) => typeof id === "string") : [...FIRST_BUILTIN_COURSES];
    const before = [...offered];
    const present = new Set();
    for (const course of courses) {
      const id = field(course, "id");
      if (typeof id === "string") present.add(id);
    }
    const added = [];
    for (const reference of references) {
      const id = field(reference, "id");
      if (typeof id !== "string" || !id || offered.includes(id)) continue;
      offered.push(id);
      if (!present.has(id)) {
        courses.push(deepCopy(reference));
        present.add(id);
        added.push(id);
      }
    }
    if (equal(offered, before) && (isNone(known) || equal(known, offered))) return false;
    state.builtinCourses = offered;
    if (added.length && field(state, "activeCourseId") === "") state.activeCourseId = added[0];
    return true;
  }

  const LEGACY_DELAY = /(?: ?\(J\+[0-9]+\))+$/;

  // A skill name as it is compared: no case, no accents, spaces brought down to one.
  function skillKey(text) {
    return strip(text.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "").replace(/[ \t\r\n]+/g, " "));
  }

  function levelRank(level) {
    const position = SKILL_LEVELS.indexOf(level);
    return position === -1 ? SKILL_LEVELS.length : position;
  }

  // A skill of the old memory filed in the list: when it is already there, the more fragile reading wins.
  function takeLegacySkill(skills, name, level) {
    if (typeof name !== "string") return;
    const clean = strip(strip(name).replace(LEGACY_DELAY, ""));
    if (!clean) return;
    const key = skillKey(clean);
    for (const skill of skills) {
      if (isDict(skill) && typeof skill.name === "string" && skillKey(skill.name) === key) {
        if (levelRank(level) < levelRank(get(skill, "level"))) skill.level = level;
        return;
      }
    }
    skills.push({ name: clean, level });
  }

  /** The memories from before the profile (« acquired » and « to review » lists, spaced reviews J+N) become skills
   * with a level: a review still at its first step is fragile, a review already passed (J+7, J+21) is acquired, and the
   * more fragile reading wins. The old keys go away, so it can run at every read and every write; cleanState goes with
   * it. Never throws. Mutates `state`; returns true if it changed (see memory.migrate_memory). */
  function migrateMemory(state) {
    const courses = isDict(state) ? state.courses : null;
    if (!Array.isArray(courses)) return false;
    let changed = false;
    for (const course of courses) {
      const memory = isDict(course) ? course.memory : null;
      if (!isDict(memory) || !LEGACY_MEMORY_KEYS.some((key) => hasOwn(memory, key))) continue;
      const skills = Array.isArray(memory.skills) ? memory.skills : [];
      const list = (key) => (Array.isArray(memory[key]) ? memory[key] : []);
      for (const name of list("acquired")) takeLegacySkill(skills, name, "acquis");
      for (const review of list("reviews")) {
        if (!isDict(review)) continue;
        const step = review.step;
        const fresh = typeof step !== "number" || step <= 1;
        takeLegacySkill(skills, review.item, fresh ? "fragile" : "acquis");
      }
      for (const name of list("toReview")) takeLegacySkill(skills, name, "fragile");
      memory.skills = skills;
      for (const key of LEGACY_MEMORY_KEYS) delete memory[key];
      changed = true;
    }
    return cleanState(state) || changed;
  }

  // The same fields and the same rules as memory._clean_state.
  const FILE_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
  const DURATION_TEXT = /^[^\x00-\x1f\x7f<>"&]{0,40}$/u;
  const isText = (value) => typeof value === "string";
  const isNumberOrNone = (value) => isNone(value) || isNumber(value);
  const isRecallResult = (value) => isDict(value) && isText(value.messageId) && typeof value.passed === "boolean" &&
    Array.isArray(value.items) && value.items.every((entry) => isDict(entry) && isText(entry.name) &&
      (isNone(entry.ok) || typeof entry.ok === "boolean"));
  const SESSION_FIELDS = { contract: isDict, recallResult: isRecallResult };
  const MESSAGE_FIELDS = { attempt: isNumber, elapsed: isNumberOrNone, firstToken: isNumberOrNone, run: isDict, qcm: isDict,
    files: Array.isArray, failure: isText };
  const RUN_FIELDS = { attempt: isNumber, exit: isNumberOrNone, errorLine: isNumberOrNone, durationMs: isNumberOrNone };
  const RECALL_FIELDS = { number: isNumber, attempts: isNumber };

  const mappings = (value) => (Array.isArray(value) ? value.filter(isDict) : []);

  // Removes the fields of `object` that do not hold what the application writes there. True if one went.
  function keepTyped(object, fields) {
    const stray = Object.keys(fields).filter((key) => hasOwn(object, key) && !fields[key](object[key]));
    for (const key of stray) delete object[key];
    return stray.length > 0;
  }

  function cleanDuration(object) {
    const value = get(object, "duration", 0);
    if (isNumber(value) || (typeof value === "string" && DURATION_TEXT.test(value))) return false;
    object.duration = 0;
    return true;
  }

  function cleanMessage(message) {
    let changed = keepTyped(message, MESSAGE_FIELDS);
    if (typeof message.role === "string" && !MESSAGE_ROLES.includes(message.role.toLowerCase())) {
      message.role = "user"; // as the interface and the tutor read it
      changed = true;
    }
    if (hasOwn(message, "run")) changed = keepTyped(message.run, RUN_FIELDS) || changed;
    if (hasOwn(message, "files") && mappings(message.files).length < message.files.length) {
      message.files = mappings(message.files);
      changed = true;
    }
    return changed;
  }

  function cleanSession(session) {
    let changed = cleanDuration(session);
    changed = keepTyped(session, SESSION_FIELDS) || changed;
    changed = keepTyped(get(session, "contract", {}), { criteria: Array.isArray }) || changed;
    if (typeof session.status === "string" && !SESSION_STATUSES.includes(session.status)) {
      session.status = "completed"; // as the interface reads anything but « active »
      changed = true;
    }
    for (const message of mappings(session.messages)) changed = cleanMessage(message) || changed;
    return changed;
  }

  // Puts back in order the secondary fields that the page shows, or the tutor reads, as they are (memory._clean_state):
  // an odd value comes from a file edited by hand or from a forged backup, and must not cost the learner the rest.
  // A field it does not know is left alone. Never throws. Mutates `state`; returns true if it changed.
  function cleanState(state) {
    let changed = false;
    for (const course of mappings(isDict(state) ? state.courses : null)) {
      const file = isDict(course.tools) ? course.tools.file : null;
      if (typeof file === "string" && file && !FILE_RE.test(file)) {
        course.tools.file = ""; // the default file of the language takes its place
        changed = true;
      }
      for (const module of mappings(course.modules)) {
        for (const lesson of mappings(module.lessons)) changed = cleanDuration(lesson) || changed;
      }
      for (const session of mappings(course.sessions)) changed = cleanSession(session) || changed;
      for (const recall of mappings(isDict(course.memory) ? course.memory.recalls : null)) {
        changed = keepTyped(recall, RECALL_FIELDS) || changed;
      }
    }
    return changed;
  }

  // ── MEMORY.md ───────────────────────────────────────────────────────────────

  // A value on one line: a line break in a title or a note must not add a heading or an item to the document.
  function line(value) {
    const text = str(value);
    return /[\r\n]/.test(text) ? text.split(/[\r\n]+/).map(strip).filter(Boolean).join(" ") : text;
  }

  function listSection(lines, values, emptyLabel) {
    if (truthy(values)) {
      for (const value of iterate(values)) lines.push(`- ${line(value)}`);
    } else {
      lines.push(`- ${emptyLabel}`);
    }
  }

  const orText = (value, fallback) => (truthy(value) ? value : fallback);

  const UTC_STAMP = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2})(?::[0-9]{2}(?:\.[0-9]+)?)?Z$/;

  // "2026-12-04T18:42:13.123Z" becomes "2026-12-04 18:42 UTC"; another text stays as it is. The server does not know the
  // learner's time zone: the time is said in UTC, and says so (memory.py writes the same).
  function utcLabel(stamp) {
    const match = UTC_STAMP.exec(stamp);
    return match ? `${match[1]} ${match[2]} UTC` : stamp;
  }

  // « notion — what showed it (2026-12-18) »: the note and the date, when there are some.
  function skillLine(skill) {
    let text = `- ${line(item(skill, "name"))}`;
    if (truthy(get(skill, "note"))) text += ` — ${line(item(skill, "note"))}`;
    if (truthy(get(skill, "updatedAt"))) text += ` (${line(item(skill, "updatedAt"))})`;
    return text;
  }

  function journalLine(entry) {
    const text = `${line(item(entry, "date"))} — ${line(item(entry, "title"))}`;
    return truthy(get(entry, "note")) ? `${text} : ${line(item(entry, "note"))}` : text;
  }

  /** French MEMORY.md of a course, from the course data only (state accepted by validateState). */
  function renderCourseMemory(state, course) {
    const lessons = Array.from(lessonsOf(course), ([, lesson]) => lesson);
    const doneCount = lessons.filter((lesson) => item(lesson, "status") === "done").length;
    // Halves go up, like the interface (core.js, getProgress) and memory.py: 1 lesson out of 8 is 13 %, not 12 %.
    const percent = lessons.length ? Math.round((doneCount * 100) / lessons.length) : 0;
    const nextLesson = lessons.find((lesson) => item(lesson, "status") === "current") ||
      lessons.find((lesson) => item(lesson, "status") === "todo") || null;

    let updatedAt = get(course, "updatedAt");
    if (!truthy(updatedAt)) updatedAt = orText(get(state, "updatedAt"), "");
    const memory = item(course, "memory");
    const title = item(course, "title");
    const lines = ["---", "type: apprentissage", `cours: ${jsonDumps(title)}`, `mis_a_jour: ${jsonDumps(updatedAt)}`,
      "---", "", `# Mémoire — ${line(title)}`, ""];
    const goals = iterate(orList(get(course, "goals"))).filter(truthy);
    if (goals.length) {
      lines.push("## Objectifs du cours", "");
      for (const goal of goals) lines.push(`- ${line(goal)}`);
      lines.push("");
    }
    const suffix = lessons.length > 1 ? "s" : "";
    lines.push("## Progression", "", `${doneCount} / ${lessons.length} leçon${suffix} terminée${suffix} (${percent} %).`, "",
      "## Prochaine leçon", "", nextLesson ? line(item(nextLesson, "title")) : "Aucune leçon à venir.", "",
      "## Profil de l’apprenant", "");
    listSection(lines, orList(get(memory, "profile")), "Pas encore d’analyse : Kenobi la fait à chaque leçon validée.");
    lines.push("", "## Notions");
    const skills = orList(get(memory, "skills"));
    if (!skills.length) lines.push("", "- Aucune notion enregistrée pour l’instant.");
    for (const level of SKILL_LEVELS) {
      const group = skills.filter((skill) => item(skill, "level") === level);
      if (group.length) lines.push("", `### ${SKILL_TITLES[level]}`, "", ...group.map(skillLine));
    }
    const journal = sortedBy(orList(get(memory, "journal")), (entry) => item(entry, "date"), true);
    lines.push("", "## Leçons faites", "");
    listSection(lines, journal.map(journalLine), "Aucune leçon validée pour l’instant.");
    lines.push("", "## Ce que Kenobi a retenu", "");
    listSection(lines, orList(get(memory, "facts")), "Rien de noté pour l’instant.");
    lines.push("", "## Prochaine étape", "", line(item(memory, "nextFocus")) || "Aucune prochaine étape enregistrée.",
      "", "## Notes", "", line(item(memory, "notes")) || "Aucune note enregistrée.", "", "## Séances récentes", "");

    const sessions = sortedBy(item(course, "sessions"), (session) => item(session, "updatedAt"), true);
    if (!sessions.length) lines.push("Aucune séance enregistrée.");
    for (const session of sessions.slice(0, RECENT_SESSIONS)) {
      lines.push(`### ${line(item(session, "title"))}`, "", `Mis à jour : ${utcLabel(line(item(session, "updatedAt")))}`, "",
        line(item(session, "summary")) || "Aucun résumé enregistré.", "");
    }
    const older = sessions.length - RECENT_SESSIONS;
    if (older > 0) {
      lines.push(older > 1 ? `Et ${older} séances plus anciennes, gardées dans Kenobi.`
        : "Et 1 séance plus ancienne, gardée dans Kenobi.");
    }
    return `${rstrip(lines.join("\n"))}\n`;
  }

  return Object.freeze({
    COURSE_ID_RE,
    LESSON_STATUSES,
    FORMER_LESSON_IDS,
    PLAN_COURSE_FIELDS,
    PLAN_MODULE_FIELDS,
    PLAN_LESSON_FIELDS,
    FIRST_BUILTIN_COURSES,
    StateValidationError,
    validateState,
    syncBuiltinPlan,
    offerBuiltinCourses,
    migrateMemory,
    renderCourseMemory
  });
});
