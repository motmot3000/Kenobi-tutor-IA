// Harness of tests/test_parity_tutor.py (CoreParityTests): what the interface (core.js) reads of the blocks, to compare
// it with what the tutor reads (tutor.py, browser/tutor.js).
"use strict";

const Core = require("../../core.js");

module.exports = {
  tables: () => ({ blockKinds: Core.BLOCK_KINDS, fieldAliases: Core.FIELD_ALIASES, multiFields: [...Core.MULTI_FIELDS] }),
  blocks(text) {
    const { text: clean, blocks, pending } = Core.extractKenobiBlocks(text);
    return [clean, blocks, pending];
  },
  hasOpenTask: (session) => Core.openTask(session) !== null,
  openTask(session) {
    const task = Core.openTask(session);
    return task ? { file: task.file, expected: task.expected } : null;
  },
  theory(course, lessonId, sessionId) {
    const found = Core.lessonTheory(course, lessonId, sessionId);
    return found ? found.text : "";
  },
  verdict: (fields) => Core.verdictOf(fields),
};
