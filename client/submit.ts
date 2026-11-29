/**
 * What a typed line is (M4-8): a command, or a message and its target.
 *
 * **Both screens read a line through here**, so they cannot differ (S8).
 * `parseLine` runs `parseCommand` first, then `resolveTarget`, and does no
 * I/O. Each screen then does its own part: the TUI opens a form or asks to
 * add a folder, and the piped screen prints the command to run or waits for
 * the turn to end. A refusal that names a key, such as `ctrl+o`, keeps its
 * words in the screen.
 *
 * A command refused and a target refused stay apart: the TUI shows the first
 * on the status line and the second as a line in the transcript. The TUI
 * checks "no room" and "no agents" itself, on a message, before it shows the
 * target's refusal: both name `ctrl+o`, and the piped screen has neither.
 *
 * A chat (M11-15) has its own line: `parseChatLine`. Its one agent is
 * every line's target, so a message or a participant command needs no
 * `@name`, and a verb that needs a room is refused (`parseChatCommand`).
 */

import { type Command, parseChatCommand, parseCommand } from "./command.ts";
import {
  fold,
  MENTION,
  type Named,
  resolveTarget,
  type Target,
} from "./mention.ts";

/** A typed line: a command, a command refused before any request, or a
 *  message with its target (or the reason it has none). */
export type Line =
  | Command
  | { error: string }
  | { verb: "message"; target: Target };

/** What `text` is in a room, with this roster. `remote` is a daemon named
 *  in `client.json` (`parseCommand`). */
export function parseLine(
  text: string,
  roster: readonly Named[],
  remote = false,
): Line {
  const command = parseCommand(text, roster, undefined, remote);
  if (command) return command;
  return { verb: "message", target: resolveTarget(text, roster) };
}

/** What `text` is in a chat, whose one agent is `agent` (M11-15). */
export function parseChatLine(
  text: string,
  agent: Named,
  remote = false,
): Line {
  const command = parseChatCommand(text, agent, remote);
  if (command) return command;
  // A chat has no participants to name: a mention that is not its agent
  // says whose chat this is.
  const m = MENTION.exec(text.trimStart());
  if (m && fold(m[1] ?? "") !== fold(agent.name)) {
    return {
      verb: "message",
      target: { error: `this chat is with @${agent.name}` },
    };
  }
  return { verb: "message", target: resolveTarget(text, [agent]) };
}
