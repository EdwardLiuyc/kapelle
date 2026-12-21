/**
 * What leaving the screen prints — `chat/tui.ts` (#670): `hint` does not
 * render the transcript at all, `full` renders it once, and a render that
 * throws leaves nothing.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { exitLines } from "../tui.ts";

test("hint never renders the transcript, and full renders it once (#670)", () => {
  let calls = 0;
  const render = (width: number) => {
    calls++;
    return [`w${width}`];
  };
  assert.deepEqual(exitLines("hint", 80, render), []);
  assert.equal(calls, 0);
  assert.deepEqual(exitLines("full", 80, render), ["w80"]);
  assert.equal(calls, 1);
});

test("a transcript that fails to draw leaves nothing", () => {
  assert.deepEqual(
    exitLines("full", 80, () => {
      throw new Error("no");
    }),
    [],
  );
});
