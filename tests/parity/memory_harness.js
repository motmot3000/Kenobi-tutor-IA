// Harness for tests/test_parity_memory.py: syncBuiltinPlan changes the state it is given, so the state is returned
// with the result (also when it throws halfway, like memory.sync_builtin_plan).
"use strict";

const Memory = require("../../browser/memory.js");

function syncPlan(state, defaultState) {
  try {
    return { changed: Memory.syncBuiltinPlan(state, defaultState), state };
  } catch (error) {
    return { error: [error.name, error.message], state };
  }
}

// What server.py does before writing the state (serialize_state, _write_locked): validate, align on the shipped plan,
// file the old memory lists, MEMORY.md. The second validation is the test's: the server counts on a state that stays valid.
function pipeline(state, defaultState) {
  try {
    Memory.validateState(state);
    const changed = Memory.syncBuiltinPlan(state, defaultState);
    Memory.offerBuiltinCourses(state, defaultState);
    Memory.migrateMemory(state);
    Memory.validateState(state);
    return { changed, state, memories: state.courses.map((course) => Memory.renderCourseMemory(state, course)) };
  } catch (error) {
    return { error: [error.name, error.message] };
  }
}

// offerBuiltinCourses changes the state it is given too.
function offerCourses(state, defaultState) {
  return { changed: Memory.offerBuiltinCourses(state, defaultState), state };
}

// migrateMemory never throws: the result and the state it left.
function migrate(state) {
  return { changed: Memory.migrateMemory(state), state };
}

module.exports = { syncPlan, pipeline, offerCourses, migrate };
