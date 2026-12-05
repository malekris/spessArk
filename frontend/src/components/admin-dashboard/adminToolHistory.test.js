import test from "node:test";
import assert from "node:assert/strict";
import {
  addRecentToolId,
  readStoredToolIds,
  togglePinnedToolId,
} from "./adminToolHistory.js";

test("readStoredToolIds tolerates missing and invalid storage data", () => {
  assert.deepEqual(readStoredToolIds(null, "tools"), []);
  assert.deepEqual(readStoredToolIds({ getItem: () => "not-json" }, "tools"), []);
  assert.deepEqual(readStoredToolIds({ getItem: () => JSON.stringify(["Reports", 42, ""]) }, "tools"), ["Reports", "42"]);
});

test("addRecentToolId moves the newest tool to the front and respects the limit", () => {
  assert.deepEqual(
    addRecentToolId(["Reports", "Teachers", "Calendar"], "Teachers", 3),
    ["Teachers", "Reports", "Calendar"]
  );
  assert.deepEqual(addRecentToolId(["A", "B", "C"], "D", 3), ["D", "A", "B"]);
});

test("togglePinnedToolId adds and removes one tool without disturbing the rest", () => {
  assert.deepEqual(togglePinnedToolId(["Reports"], "Calendar"), ["Reports", "Calendar"]);
  assert.deepEqual(togglePinnedToolId(["Reports", "Calendar"], "Reports"), ["Calendar"]);
});
