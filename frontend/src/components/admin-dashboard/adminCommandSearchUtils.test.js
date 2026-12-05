import test from "node:test";
import assert from "node:assert/strict";
import { filterAdminCommands } from "./adminCommandSearchUtils.js";

const commands = [
  { label: "Download Marks", description: "View scores", group: "Dashboard", keywords: ["assessment"] },
  { label: "SPESS Accounts", description: "Finance workspace", group: "Portal", keywords: ["bursar", "fees"] },
];

test("matches command labels, descriptions, and keywords", () => {
  assert.equal(filterAdminCommands(commands, "marks").length, 1);
  assert.equal(filterAdminCommands(commands, "bursar fees")[0].label, "SPESS Accounts");
  assert.equal(filterAdminCommands(commands, "missing command").length, 0);
});
