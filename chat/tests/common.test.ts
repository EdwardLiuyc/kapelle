/**
 * The words both chat screens use for a room or a chat whose stream ended,
 * from `chat/common.ts`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { chatEndedLine, endedLine, shellRefusal } from "../common.ts";

test("a deleted room is named plainly", () => {
  assert.equal(endedLine({ kind: "deleted" }, "r1"), "the room was deleted");
});

test("an unknown room does not guess that the daemon restarted", () => {
  assert.equal(
    endedLine({ kind: "unknown" }, "r1"),
    "! the daemon does not know room r1",
  );
});

test("the shell refusal names Windows only (M13-9)", () => {
  for (const platform of ["linux", "darwin"] as const) {
    assert.equal(shellRefusal(platform), undefined);
  }
  assert.equal(shellRefusal("win32"), "/term is not available on Windows");
});

test("a chat's end line names its agent and how to attach it (M11-15)", () => {
  assert.equal(
    chatEndedLine({ kind: "removed" }, "ann"),
    "the chat with ann was removed",
  );
  assert.equal(
    chatEndedLine({ kind: "alive", status: "active" }, "ann"),
    "! lost the chat's stream; ann is still there — rejoin with: kapelle chat attach @ann",
  );
  assert.equal(
    chatEndedLine({ kind: "refused", status: 500 }, "ann"),
    "! lost the chat's stream (HTTP 500); ann may still be there",
  );
  assert.equal(
    chatEndedLine({ kind: "unknown" }, "ann"),
    "! the daemon does not know the chat with ann",
  );
  assert.equal(
    chatEndedLine({ kind: "gone", message: "fetch failed" }, "ann"),
    "! lost the daemon: fetch failed",
  );
});
