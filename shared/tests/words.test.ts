import assert from "node:assert/strict";
import test from "node:test";
import { words } from "../words.ts";

test("words keeps quoted groups and treats a backslash as a character", () => {
  assert.deepEqual(
    words(
      String.raw`node "C:\Program Files\demo agent\x.mjs" 'two words' C:\temp\y.mjs`,
    ),
    [
      "node",
      String.raw`C:\Program Files\demo agent\x.mjs`,
      "two words",
      String.raw`C:\temp\y.mjs`,
    ],
  );
});

test("a quoted run is its own word; unbalanced and mid-word quotes stay literal", () => {
  assert.deepEqual(words('node "a b'), ["node", '"a', "b"]);
  assert.deepEqual(words('--opt="a b"'), ['--opt="a', 'b"']);
  assert.deepEqual(words('"a b"c'), ["a b", "c"]);
  assert.deepEqual(words('"a""b"'), ["a", "b"]);
});
