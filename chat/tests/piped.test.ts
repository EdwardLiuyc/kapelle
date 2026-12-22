/**
 * The piped screen's tool lines — `makePrinter` in `chat/piped.ts`, #240.
 * A pipe cannot change a line, so a tool call prints again only when what
 * it shows changed.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { RoomEventLine } from "../../client/contract.ts";
import { applyLine, newRoomState } from "../../client/room.ts";
import { makePrinter } from "../piped.ts";

test("a tool call prints again only when its title, detail or failure changed", (t) => {
  const state = newRoomState();
  const printer = makePrinter(state, () => undefined);
  let out = "";
  t.mock.method(process.stdout, "write", (s: string) => {
    out += s;
    return true;
  });
  let seq = 0;
  const send = (update: Record<string, unknown>) => {
    const e = applyLine(state, {
      seq: ++seq,
      at: "2026-10-10T00:00:00Z",
      roomId: "r1",
      participantId: "p-ann",
      update: update as unknown as RoomEventLine["update"],
    });
    if (e) printer.show(e);
  };
  send({
    sessionUpdate: "_client_participant_added",
    name: "ann",
    harness: "mock",
    mode: "auto",
  });
  send({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal" });
  send({
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    title: "ls",
    rawInput: { path: "/w" },
  });
  // A status that draws nothing new prints nothing.
  send({
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "completed",
  });
  send({
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "failed",
  });
  t.mock.restoreAll();
  assert.equal(
    out,
    "ann:\n  · Terminal\n  · ls\n    /w\n  · ls — failed\n    /w\n",
  );
});

test("a multi-line command lines up under the first line (#351)", (t) => {
  const state = newRoomState();
  const printer = makePrinter(state, () => undefined);
  let out = "";
  t.mock.method(process.stdout, "write", (s: string) => {
    out += s;
    return true;
  });
  let seq = 0;
  const send = (update: Record<string, unknown>) => {
    const e = applyLine(state, {
      seq: ++seq,
      at: "2026-10-10T00:00:00Z",
      roomId: "r1",
      participantId: "p-ann",
      update: update as unknown as RoomEventLine["update"],
    });
    if (e) printer.show(e);
  };
  send({
    sessionUpdate: "_client_participant_added",
    name: "ann",
    harness: "mock",
    mode: "auto",
  });
  // The title is the command: every line but the first is indented, and
  // `— failed` stays on the first.
  send({
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "cd /w;\nls",
    rawInput: { command: "cd /w;\nls" },
    status: "failed",
  });
  // A label title with the command as its detail: the detail is indented
  // line by line too.
  send({
    sessionUpdate: "tool_call",
    toolCallId: "t2",
    title: "shell",
    rawInput: { command: "a;\nb" },
  });
  // An intent and a list arrive on the update: both rows print (#669).
  send({ sessionUpdate: "tool_call", toolCallId: "t3", title: "ctx_search" });
  send({
    sessionUpdate: "tool_call_update",
    toolCallId: "t3",
    rawInput: { intent: "find it", queries: ["a", "b"] },
  });
  t.mock.restoreAll();
  assert.equal(
    out,
    "ann:\n  · cd /w; — failed\n    ls\n  · shell\n    a;\n    b\n" +
      "  · ctx_search\n  · ctx_search\n    find it\n    2 queries · a\n",
  );
});

test("a message from the orchestrator prints po → ann, live and queued (M8-1)", (t) => {
  const state = newRoomState();
  const printer = makePrinter(state, () => undefined);
  let out = "";
  t.mock.method(process.stdout, "write", (s: string) => {
    out += s;
    return true;
  });
  let seq = 0;
  const send = (update: Record<string, unknown>, participantId = "p-ann") => {
    const e = applyLine(state, {
      seq: ++seq,
      at: "2026-10-10T00:00:00Z",
      roomId: "r1",
      participantId,
      update: update as unknown as RoomEventLine["update"],
    });
    if (e) printer.show(e);
  };
  for (const [id, name] of [
    ["p-ann", "ann"],
    ["p-po", "po"],
  ]) {
    send(
      {
        sessionUpdate: "_client_participant_added",
        name,
        harness: "mock",
        mode: "auto",
      },
      id,
    );
  }
  send({ sessionUpdate: "_client_user_message", text: "a", turn: 1 });
  send({ sessionUpdate: "_client_message_queued", text: "b", from: "p-po" });
  send({
    sessionUpdate: "_client_user_message",
    text: "b",
    turn: 2,
    from: "p-po",
  });
  t.mock.restoreAll();
  assert.equal(
    out,
    "you → ann: a\n  (queued for ann, from po) b\npo → ann: b\n",
  );
});

test("a message names another person, and the screen's own key as you (M11-9)", (t) => {
  const state = newRoomState();
  const printer = makePrinter(state, () => "al");
  let out = "";
  t.mock.method(process.stdout, "write", (s: string) => {
    out += s;
    return true;
  });
  let seq = 0;
  const send = (update: Record<string, unknown>) => {
    const e = applyLine(state, {
      seq: ++seq,
      at: "2026-12-11T00:00:00Z",
      roomId: "r1",
      participantId: "p-ann",
      update: update as unknown as RoomEventLine["update"],
    });
    if (e) printer.show(e);
  };
  send({ sessionUpdate: "_client_participant_added", name: "ann" });
  send({ sessionUpdate: "_client_message_queued", text: "a", person: "bob" });
  send({ sessionUpdate: "_client_message_queued", text: "b", person: "al" });
  send({ sessionUpdate: "_client_user_message", text: "a", person: "bob" });
  send({ sessionUpdate: "_client_user_message", text: "b", person: "al" });
  t.mock.restoreAll();
  assert.equal(
    out,
    "  (queued for ann, from bob) a\n" +
      "  (queued for ann) b\n" +
      "bob → ann: a\n" +
      "you → ann: b\n",
  );
});

test("a queued sender named you keeps its name (M11-9)", (t) => {
  const state = newRoomState();
  const printer = makePrinter(state, () => "al");
  let out = "";
  t.mock.method(process.stdout, "write", (s: string) => {
    out += s;
    return true;
  });
  let seq = 0;
  const send = (participantId: string, update: Record<string, unknown>) => {
    const e = applyLine(state, {
      seq: ++seq,
      at: "2026-12-11T00:00:00Z",
      roomId: "r1",
      participantId,
      update: update as unknown as RoomEventLine["update"],
    });
    if (e) printer.show(e);
  };
  send("p-ann", { sessionUpdate: "_client_participant_added", name: "ann" });
  send("p-you", { sessionUpdate: "_client_participant_added", name: "you" });
  send("p-ann", {
    sessionUpdate: "_client_message_queued",
    text: "a",
    from: "p-you",
  });
  send("p-ann", {
    sessionUpdate: "_client_message_queued",
    text: "b",
    person: "you",
  });
  t.mock.restoreAll();
  assert.equal(
    out,
    "  (queued for ann, from you (name)) a\n" +
      "  (queued for ann, from you (name)) b\n",
  );
});

test("an agent named operator is never taken for the operator (M11-9)", (t) => {
  const state = newRoomState();
  const printer = makePrinter(state, () => "al");
  let out = "";
  t.mock.method(process.stdout, "write", (s: string) => {
    out += s;
    return true;
  });
  let seq = 0;
  const send = (participantId: string, update: Record<string, unknown>) => {
    const e = applyLine(state, {
      seq: ++seq,
      at: "2026-12-11T00:00:00Z",
      roomId: "r1",
      participantId,
      update: update as unknown as RoomEventLine["update"],
    });
    if (e) printer.show(e);
  };
  send("p-ann", { sessionUpdate: "_client_participant_added", name: "ann" });
  send("p-op", {
    sessionUpdate: "_client_participant_added",
    name: "Operator",
    role: "orchestrator",
  });
  send("p-ann", { sessionUpdate: "_client_user_message", text: "a" });
  send("p-ann", {
    sessionUpdate: "_client_user_message",
    text: "b",
    from: "p-op",
  });
  t.mock.restoreAll();
  assert.equal(out, "operator → ann: a\nOperator (name) → ann: b\n");
});
