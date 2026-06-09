import { test } from "node:test";
import assert from "node:assert/strict";
import { pathInputValueForSnapshot } from "../public/ui-state.js";

test("snapshot rendering keeps the path input on the current viewed path", () => {
  const snapshot = {
    rootPath: "C:\\",
    path: "C:\\Users\\lkr\\AppData"
  };

  assert.equal(pathInputValueForSnapshot(snapshot), "C:\\Users\\lkr\\AppData");
});
