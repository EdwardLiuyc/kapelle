/**
 * `chat/common.ts` — what both chat screens use (M4-7).
 *
 * The daemon's address, the words for a stream that ended without our
 * dismiss, the colours, the roster the resolver reads, and the refusal
 * `/term` gives on Windows. It draws nothing itself. Following a room is
 * `client/roomset.ts` (M4-11).
 */

import { join } from "node:path";

import {
  clientConfigPath,
  type DaemonAddress,
  resolveDaemonAddress,
} from "../client/daemon.ts";
import type { Named } from "../client/mention.ts";
import { type Entry, type RoomState, roster } from "../client/room.ts";
import {
  chatName,
  type Ended,
  type Followed,
  isChat,
} from "../client/roomset.ts";
import { runtimeDir } from "../core/runtime.ts";

const daemonFile = () => join(runtimeDir(), "daemon.json");

/** The configured client daemon, else the one in `daemon.json`; or a throw
 *  that says how to start one. Read again on every call: a daemon that
 *  restarts has a new token, and a client setting wins over the local file. */
async function address(): Promise<DaemonAddress> {
  const d = await resolveDaemonAddress(clientConfigPath(), daemonFile);
  if (typeof d === "string") {
    throw new Error(
      `no daemon is listening (${clientConfigPath()} has no setting and ` +
        `${daemonFile()} is missing or not ready). ` +
        "Start one with: kapelle daemon start",
    );
  }
  return d;
}

/** A send while the daemon is away: the screen waits for it (M6-7d). */
const NO_DAEMON = "the daemon did not answer; it may be restarting";

/** The line for a participant a restart left `paused` or `killed`. */
const stoppedLine = (name: string, status: string) =>
  `${status === "killed" ? "!" : "·"} ${name} is ${status}; a message revives it`;

/** The fallback line when a followed object is already gone. It is a room's,
 *  except for a chat's `removed`. It starts with `!` unless the room was
 *  dismissed or deleted. */
function endedLine(e: Ended, id: string): string {
  // `Ended` is a closed union: a new kind must choose its words here.
  // pi-lens-ignore: switch-without-default
  switch (e.kind) {
    case "dismissed":
      return "the room was dismissed";
    case "deleted":
      return "the room was deleted";
    // A chat removed while another lost stream kept the set alive reaches
    // this fallback without its `Followed` object.
    case "removed":
      return "the chat was removed";
    // The stream died, the room did not. Name the state the daemon reports
    // rather than the status of the GET that reported it, and say how to
    // get back in.
    case "alive":
      return (
        `! lost the room stream; the room is still ${e.status} — ` +
        `rejoin with: kapelle chat attach ${id}`
      );
    case "unknown":
      return `! the daemon does not know room ${id}`;
    case "refused":
      return `! lost the room stream (HTTP ${e.status}); the room may still be alive`;
    case "gone":
      return `! lost the daemon: ${e.message}`;
  }
}

/** The line for a chat whose stream ended, from what `reconcileChat`
 *  found (M11-15). `name` is its agent's. It starts with `!` unless the
 *  chat was removed. */
function chatEndedLine(e: Ended, name: string): string {
  // pi-lens-ignore: switch-without-default
  switch (e.kind) {
    case "dismissed":
    case "deleted":
    case "removed":
      return `the chat with ${name} was removed`;
    case "alive":
      return `! lost the chat's stream; ${name} is still there — rejoin with: kapelle chat attach @${name}`;
    case "unknown":
      return `! the daemon does not know the chat with ${name}`;
    case "refused":
      return `! lost the chat's stream (HTTP ${e.status}); ${name} may still be there`;
    case "gone":
      return `! lost the daemon: ${e.message}`;
  }
}

/** The end line for `r`, a room or a chat. */
const endedLineOf = (e: Ended, r: Followed) =>
  isChat(r) ? chatEndedLine(e, chatName(r)) : endedLine(e, r.entry.id);

const sgr = (open: number | string, close: number) => (s: string) =>
  `\x1b[${open}m${s}\x1b[${close}m`;
/**
 * With `NO_COLOR` set, the colours go (M7-1): the foreground and the
 * background. Bold, dim, italic, underline and inverse stay, so the history
 * list's cursor still shows. Read at each call, so a test can set it.
 */
const colour =
  (open: number | string, close: number) =>
  (s: string): string =>
    process.env.NO_COLOR ? s : sgr(open, close)(s);
const bold = sgr(1, 22);
const dim = sgr(2, 22);
const italic = sgr(3, 23);
const underline = sgr(4, 24);
const inverse = sgr(7, 27);
const cyan = colour(36, 39);
const green = colour(32, 39);
const red = colour(31, 39);
const yellow = colour(33, 39);
const magenta = colour(35, 39);
/** One of the 256 colours, as text and as background. */
const fg = (n: number) => colour(`38;5;${n}`, 39);
const bg = (n: number) => colour(`48;5;${n}`, 49);
const truecolor = () =>
  /^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? "");
/** An RGB background and its 256-colour fallback. `COLORTERM` chooses at
 *  each call, so a test can set it. */
const bgRgb = (r: number, g: number, b: number, fallback: number) => {
  const exact = colour(`48;2;${r};${g};${b}`, 49);
  const back = bg(fallback);
  return (s: string): string => (truecolor() ? exact(s) : back(s));
};
/** The xterm cube's six levels. */
const LEVELS = [0, 95, 135, 175, 215, 255];
/** The nearest of the 256 colours to `rgb`: a cube colour or a gray. */
const nearest256 = (rgb: readonly number[]) => {
  const at = rgb.map((v) =>
    // pi-lens-ignore: nested-ternary
    v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40),
  );
  const [r = 0, g = 0, b = 0] = at;
  const gray = Math.min(
    23,
    Math.max(0, Math.round((rgb.reduce((a, v) => a + v, 0) / 3 - 8) / 10)),
  );
  const far = (to: readonly number[]) =>
    rgb.reduce((sum, v, i) => sum + (v - (to[i] ?? 0)) ** 2, 0);
  const cube = at.map((i) => LEVELS[i] ?? 0);
  const g8 = 8 + 10 * gray;
  return far([g8, g8, g8]) < far(cube) ? 232 + gray : 16 + 36 * r + 6 * g + b;
};
/** An RGB foreground, or the nearest 256 colour without truecolor. */
const fgRgb = (rgb: readonly number[]) => {
  const exact = colour(`38;2;${rgb.join(";")}`, 39);
  const back = fg(nearest256(rgb));
  return (s: string): string => (truecolor() ? exact(s) : back(s));
};
/** The same as a background. */
const bgOf = (rgb: readonly number[]) =>
  bgRgb(rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0, nearest256(rgb));
const plain = (s: string) => s;

/** A rendered line without its padding: the trailing spaces and the style
 *  codes among them go, and a styled line ends with a reset, because a
 *  wrapped line can open a style and leave it open. */
const unpad = (line: string) => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching SGR codes
  const text = line.replace(/(?: |\x1b\[[0-9;]*m)+$/, "");
  return text.includes("\x1b") ? `${text}\x1b[0m` : text;
};

/** The line for a revive, named `name`. It starts with `!` when the
 *  participant's memory may be behind its files (M6-7b). */
function revivedLine(
  name: string,
  e: Extract<Entry, { type: "revived" }>,
): string {
  if (e.resumed === "fresh") {
    return (
      `↻ ${name} is back with a fresh session; it does not remember the ` +
      "earlier turns"
    );
  }
  // A value from a newer daemon, as sent (docs/CLIENT-API.md).
  if (e.resumed !== "loaded") return `↻ ${name} is back (${e.resumed})`;
  if (e.behind) {
    return (
      `! ${name} is back with its old session, but it stopped during a ` +
      "turn: what it remembers may be behind its files"
    );
  }
  return `↻ ${name} is back with its old session`;
}

/** The roster the resolver reads. Before the stream replays the roster
 *  lines, the one the daemon sent with the room stands in. Only before:
 *  once the last participant is removed, the stand-in would name it. */
const rosterOf = (state: RoomState, fallback: readonly Named[]) =>
  state.participants.size > 0 ? roster(state) : fallback;

/** Why `/term` cannot run here, or `undefined` where it can. The reason is
 *  the top of `chat/tui/term.ts` (M13 D1); both screens ask this and start
 *  nothing. A function of its own so the choice is tested on every system
 *  (M13 D15). */
function shellRefusal(
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return platform === "win32" ? "/term is not available on Windows" : undefined;
}

export {
  address,
  bg,
  bgOf,
  bgRgb,
  bold,
  chatEndedLine,
  cyan,
  dim,
  endedLine,
  endedLineOf,
  fg,
  fgRgb,
  green,
  inverse,
  italic,
  magenta,
  NO_DAEMON,
  nearest256,
  plain,
  red,
  revivedLine,
  rosterOf,
  sgr,
  shellRefusal,
  stoppedLine,
  underline,
  unpad,
  yellow,
};
