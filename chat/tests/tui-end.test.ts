/**
 * How the full-screen chat ends when every stream is gone — `lostRoomEnd`
 * in `chat/tui.ts`, M11-1, M11-15.
 *
 * A refused client version is the reason even when a chat is the last one.
 * With no daemon, a chat gets the local start command, or the tunnel check
 * for a configured remote client. A daemon that refuses the key gets its own
 * line, which names the key and not the tunnel (#575).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { type DaemonAddress, VersionRefused } from "../../client/daemon.ts";
import { newChatState } from "../../client/room.ts";
import type { FollowedChat } from "../../client/roomset.ts";
import { daemonGoneEnd, lostRoomEnd } from "../tui.ts";

const at = "2026-11-29T00:00:00.000Z";
const CHAT: FollowedChat = {
  chat: {
    id: "chat-20261129-000000-abcd",
    createdAt: at,
    updatedAt: at,
    seq: 1,
    agent: {
      id: "p-1",
      name: "ann",
      harness: "mock",
      mode: "auto",
      settings: { allowReadOutsideRoot: false },
      worktree: "/tmp/ann",
      sessionId: "s-1",
      status: "idle",
      notices: [],
    },
  },
  state: newChatState("p-1"),
};
const ID = CHAT.chat.id;

const LOCAL: DaemonAddress = { port: 4719, token: "tok", fromClient: false };
const REMOTE: DaemonAddress = { ...LOCAL, fromClient: true };
const LOCAL_STOPPED =
  "! the daemon stopped: start it with kapelle daemon start, then run kapelle chat";
const REMOTE_STOPPED =
  "! the daemon stopped: check the SSH tunnel on local port 4719 or the remote daemon, then run kapelle chat";
const gone = { kind: "gone", message: "no daemon" } as const;

test("a refused version keeps its words when a chat ends last (M11-1)", () => {
  const err = new VersionRefused(
    "the daemon speaks API 2.0 and this client 1.25",
  );
  assert.deepEqual(lostRoomEnd(ID, gone, err, CHAT, LOCAL), {
    code: 1,
    lines: [`! ${err.message}`],
  });
});

test("a chat with no daemon names the command that starts one (M11-1)", () => {
  assert.deepEqual(lostRoomEnd(ID, gone, undefined, CHAT, LOCAL), {
    code: 1,
    lines: [LOCAL_STOPPED],
  });
});

test("a remote client is sent to its SSH tunnel, not a local daemon (#567)", () => {
  const result = lostRoomEnd(ID, gone, undefined, CHAT, REMOTE);
  assert.deepEqual(result, { code: 1, lines: [REMOTE_STOPPED] });
  const line = result.lines.join("\n");
  assert.match(line, /local port 4719/);
  assert.doesNotMatch(line, /kapelle daemon start/);
});

test("with no room, a local daemon names the command that starts one (#567)", () => {
  assert.deepEqual(daemonGoneEnd({ kind: "gone" }, LOCAL), {
    code: 1,
    lines: [LOCAL_STOPPED],
  });
});

test("with no room, a remote client is sent to its SSH tunnel (#567)", () => {
  const result = daemonGoneEnd({ kind: "gone" }, REMOTE);
  assert.deepEqual(result, { code: 1, lines: [REMOTE_STOPPED] });
  assert.doesNotMatch(result.lines.join("\n"), /kapelle daemon start/);
});

test("with no room, a daemon message keeps its own words (#567)", () => {
  const message = "the daemon speaks API 2.0 and this client 1.25";
  assert.deepEqual(daemonGoneEnd({ kind: "gone", message }, REMOTE), {
    code: 1,
    lines: [`! ${message}`],
  });
});

test("with no room, a local 401 says to run the chat again, not to start a daemon (#575)", () => {
  const result = daemonGoneEnd({ kind: "gone", unauthorized: true }, LOCAL);
  assert.deepEqual(result, {
    code: 1,
    lines: [
      "! the daemon refused the key in daemon.json (HTTP 401): run kapelle chat again",
    ],
  });
  assert.doesNotMatch(result.lines.join("\n"), /kapelle daemon start/);
});

test("with no room, a remote 401 names the accessKey, not the SSH tunnel (#575)", () => {
  const result = daemonGoneEnd({ kind: "gone", unauthorized: true }, REMOTE);
  assert.equal(result.code, 1);
  // The claim, then the fix: one long line is hard to read at 80 columns.
  assert.equal(result.lines.length, 2);
  const line = result.lines.join("\n");
  assert.match(line, /refused the accessKey in client\.json \(HTTP 401\)/);
  assert.match(
    line,
    /on the daemon's machine run kapelle daemon key add <person> --label <label>/,
  );
  assert.match(line, /put the new key in client\.json/);
  assert.doesNotMatch(line, /tunnel/);
  assert.doesNotMatch(line, /kapelle daemon start/);
});

test("a chat whose stream ends with the daemon up names its agent (M11-15)", () => {
  const alive = { kind: "alive", status: "active" } as const;
  assert.deepEqual(lostRoomEnd(ID, alive, undefined, CHAT, LOCAL), {
    code: 1,
    lines: [
      "! lost the chat's stream; ann is still there — rejoin with: kapelle chat attach @ann",
    ],
  });
});

test("a removed chat already out of the set is not called a room (M11-15)", () => {
  assert.deepEqual(
    lostRoomEnd(ID, { kind: "removed" }, undefined, undefined, LOCAL),
    { code: 0, lines: ["the chat was removed"] },
  );
});
