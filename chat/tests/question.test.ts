/**
 * The question box's first line — `whereAsked` in `chat/tui/question.ts`.
 * A room's question names the room; a chat's names its agent (M11-1,
 * M11-15).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { newChatState, newRoomState } from "../../client/room.ts";
import type { FollowedChat, FollowedRoom } from "../../client/roomset.ts";
import { whereAsked } from "../tui/question.ts";

const at = "2026-11-29T00:00:00.000Z";

const room = (title?: string): FollowedRoom => ({
  entry: {
    id: "room-1",
    cwd: "/w",
    ...(title && { title }),
    status: "active",
    updatedAt: at,
    participants: [],
  },
  state: newRoomState(),
});

const chat: FollowedChat = {
  chat: {
    id: "chat-1",
    createdAt: at,
    updatedAt: at,
    seq: 0,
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

test("a room's question names the room, and a chat's names its agent (M11-1)", () => {
  assert.equal(
    whereAsked(room("fix login"), "ann", " · turn 2"),
    "room   fix login · turn 2",
  );
  assert.equal(whereAsked(room(), "ann", ""), "room   room-1");
  assert.equal(whereAsked(chat, "ann", " · turn 2"), "chat   ann · turn 2");
});
