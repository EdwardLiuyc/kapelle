/**
 * `chat/tui/sidebar.ts` — the full-screen chat's sidebar (M4-12).
 *
 * The list of rooms and their participants on the left, the `»` strip that
 * stands in for it while it is hidden, and the state marks (M7-3): `?` asks,
 * `!` stalls, `◐` busy, `‖` paused, `✕` killed, `◌` exited, `●` unread, `○`
 * nothing new. An agent takes two rows. The first paints its mark and name
 * in its colour and puts its busy timer on the right; an idle unread
 * agent's right side is its unread count instead. The second shows
 * `harness · role` dim, under the name. When two rows per agent would fill
 * 2/3 of the sidebar's height or more, every agent takes one row, with the
 * harness dim after the name (#332). The changed-files block sits under
 * the rooms for the open thread, after an empty row. The titles are bold
 * cyan in a dim line: `── rooms ───── «`, `── chats ─────`,
 * `── changed files ─────`.
 *
 * **Chats follow the rooms** (M11-1, M11-15) under `── chats ──`, after
 * an empty row when rooms sit above them, one top-level row each, as a
 * person in a chat app. An empty section has no title; `«` is on the first
 * one.
 *
 * A room row takes its most urgent participant's mark, `?` > `!` > `✕` >
 * `‖` > `◌` > `●` > `◐` > `○` (decided 2026-10-11). The strip shows the
 * open room's mark, or the open chat's own mark. Which rows there are is
 * `chat/view.ts`; this file draws them, draws the files, and reads a click.
 *
 * **The logo is on top** (#652), above the first title, with an empty row
 * above it and one under it. `/logo` picks its style (`chat/tui/logo.ts`),
 * and `tui.json` keeps it (`client/tui.ts`). Its rows and both empty rows
 * join the two-row sum above, and it gives way first: when the sum with
 * the logo would reach 2/3 of the height, the logo hides, and the agents
 * keep their two rows while they still fit. A hidden sidebar hides it too.
 * The row above was the person's choice on 2026-12-19, after the first
 * review. With no room and no chat there is no sidebar: the welcome screen
 * shows the logo instead (`chat/tui/welcome.ts`, #664).
 */

import { basename } from "node:path";

import {
  type Component,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Diff } from "../../client/contract.ts";
import { changesOf, type FileChange } from "../../client/diff.ts";
import {
  needsAttention,
  questionOf,
  type RoomState,
  roster,
} from "../../client/room.ts";
import { type Followed, isChat } from "../../client/roomset.ts";
import type { Logo } from "../../client/tui.ts";
import { bold, cyan, dim, fg, magenta, plain, yellow } from "../common.ts";
import { clock, colourOf, rows, same, type View } from "../view.ts";
import { logoLines } from "./logo.ts";

/** The sidebar's width, in columns. */
const SIDEBAR_WIDTH = 32;
/** Below this many columns the sidebar starts hidden. 76 keeps the
 *  timeline's 44 columns at the edge, as 70 did beside 26 (#332). */
const NARROW = 76;
/** Where an agent's name starts: the cursor, three spaces, the mark and a
 *  space. Its second row starts here too. */
const INDENT = 6;

/** One participant's state. */
type Participant = NonNullable<ReturnType<RoomState["participants"]["get"]>>;

/** A state mark: its glyph, how it paints what it is drawn on, and whether
 *  something new or waiting is behind it. */
interface Mark {
  glyph: "?" | "!" | "◐" | "‖" | "✕" | "◌" | "●" | "○";
  paint: (s: string) => string;
  /** Whether this mark contributes to `attentionCounts`'s count. */
  waits: boolean;
}

/** The room row's urgency order (decided 2026-10-11). */
const URGENCY: readonly Mark["glyph"][] = [
  "?",
  "!",
  "✕",
  "‖",
  "◌",
  "●",
  "◐",
  "○",
];

/** A participant's mark: asks, stalls, then its status, then unread. */
const mark = (state: RoomState, id: string): Mark => {
  const p = state.participants.get(id);
  if (!p) return { glyph: "○", paint: plain, waits: false };
  const waits = Boolean(p.unread) || needsAttention(state, id);
  if (questionOf(state, id)) return { glyph: "?", paint: magenta, waits: true };
  if (p.stall?.seen === false)
    return { glyph: "!", paint: yellow, waits: true };
  const colour = colourOf(state, id);
  const tint = colour === undefined ? plain : fg(colour);
  if (p.status === "busy") return { glyph: "◐", paint: tint, waits };
  if (p.status === "paused") return { glyph: "‖", paint: tint, waits };
  if (p.status === "killed") return { glyph: "✕", paint: yellow, waits };
  if (p.status === "exited") return { glyph: "◌", paint: tint, waits };
  return { glyph: p.unread ? "●" : "○", paint: tint, waits };
};

/** How a room row paints the glyph: why it waits, never an agent's colour. */
const roomPaint = (glyph: Mark["glyph"]) =>
  // Two short cases; an if/else is no clearer.
  // pi-lens-ignore: nested-ternary
  glyph === "?" ? magenta : glyph === "!" || glyph === "✕" ? yellow : plain;

/** A room's mark: its most urgent participant's (decided 2026-10-11). */
const roomMark = (state: RoomState): Mark => {
  const marks = roster(state).map((p) => mark(state, p.id));
  const at = (m: Mark) => URGENCY.indexOf(m.glyph);
  const first = marks.reduce<Mark | undefined>(
    (best, m) => (best && at(best) <= at(m) ? best : m),
    undefined,
  );
  if (!first) return { glyph: "○", paint: plain, waits: false };
  return {
    ...first,
    paint: roomPaint(first.glyph),
    waits: marks.some((m) => m.waits),
  };
};

/** How many row marks wait for the person, with chats counted apart from
 *  rooms (M11-1). */
export function attentionCounts(rooms: ReadonlyMap<string, Followed>) {
  let waitingRooms = 0;
  let waitingChats = 0;
  for (const r of rooms.values()) {
    if (!roomMark(r.state).waits) continue;
    if (isChat(r)) waitingChats += 1;
    else waitingRooms += 1;
  }
  return { rooms: waitingRooms, chats: waitingChats };
}

/** The end of `path` that fits `room`, with a leading `…` when it was cut:
 *  a long path keeps its basename. */
const tailPath = (path: string, room: number) => {
  if (room <= 0) return "";
  if (visibleWidth(path) <= room) return path;
  let out = "";
  for (const ch of [...path].toReversed()) {
    if (visibleWidth(`…${ch}${out}`) > room) break;
    out = `${ch}${out}`;
  }
  return `…${out}`;
};

/** A changed-file row: `M path +a −d`, the counts kept and the path cut at
 *  its front. The file the 512 KB cut goes through, and one with no hunk
 *  (binary, mode-only), has no counts (M7-3). */
const changeLine = (f: FileChange, inner: number) => {
  const counts =
    f.added === undefined ||
    f.removed === undefined ||
    (f.added === 0 && f.removed === 0)
      ? ""
      : ` +${f.added} −${f.removed}`;
  const room = Math.max(0, inner - 4 - visibleWidth(counts));
  const path = tailPath(f.path, room);
  const pad = " ".repeat(Math.max(0, room - visibleWidth(path)));
  return `  ${f.letter} ${path}${pad}${counts}`;
};

/**
 * The sidebar and the strip. The view is read at each draw; `toggle` and
 * `open` are the screen's. `changes` is the open thread's last diff,
 * `openFile` opens one of its files in the side pane, and `now` is the
 * clock, for a test.
 */
// One closure holds the sidebar's rows and their builders.
// pi-lens-ignore: high-complexity, high-fan-out
function sidebarParts({
  rooms,
  view,
  toggle,
  open,
  changes = () => undefined,
  openFile = () => {},
  // The tests' value; the screen passes the sidebar's real visible height.
  // Fixed, so a test's rows do not hang on the terminal it runs in (#332).
  height = () => 24,
  now = Date.now,
  logo = () => undefined,
}: {
  rooms: ReadonlyMap<string, Followed>;
  view: () => View;
  toggle: () => void;
  open: (next: View) => void;
  changes?: () => Diff | undefined;
  openFile?: (f: FileChange) => void;
  height?: () => number;
  now?: () => number;
  /** The logo to draw on top, if any (#652). */
  logo?: () => Logo | undefined;
}) {
  /** A participant's rows. With `two`, the mark, name and timer, then the
   *  harness and role, dim, under the name; without, one row with the
   *  harness dim after the name. The mark and name are one painted piece,
   *  so a colour never splits them. */
  // The row's parts are positional at its call site.
  // pi-lens-ignore: long-parameter-list
  const agentLines = (
    state: RoomState,
    p: Participant,
    cursor: string,
    inner: number,
    two: boolean,
    chat = false,
  ) => {
    // A chat is a top-level row: its name starts where a room's does.
    const indent = chat ? 4 : INDENT;
    const m = mark(state, p.id);
    const star = p.role === "orchestrator" ? " ★" : "";
    const start = Date.parse(p.turns.at(-1)?.start ?? "");
    const right =
      // Two short cases; an if/else is no clearer.
      // pi-lens-ignore: nested-ternary
      p.status === "busy" && !Number.isNaN(start)
        ? clock(now() - start)
        : p.unread
          ? String(p.unread)
          : "";
    const tail = right ? ` ${right}` : "";
    // The name's room: the row, less the cursor, the glyph, the star and
    // the timer.
    const room = Math.max(
      0,
      inner - indent - visibleWidth(star) - visibleWidth(tail),
    );
    const name = truncateToWidth(p.name, room, "…");
    const lead = " ".repeat(indent - 3);
    const head = `${cursor}${lead}${m.paint(`${m.glyph} ${name}`)}${star}`;
    const fill = (line: string) =>
      line +
      " ".repeat(Math.max(0, inner - visibleWidth(line) - visibleWidth(tail))) +
      tail;
    if (two) {
      const about = p.role ? `${p.harness} · ${p.role}` : p.harness;
      return [
        fill(head),
        `${" ".repeat(indent)}${dim(truncateToWidth(about, Math.max(0, inner - indent), "…"))}`,
      ];
    }
    // One row: the harness gives way first.
    const harnessRoom = inner - visibleWidth(head) - visibleWidth(tail) - 1;
    const harness =
      harnessRoom >= 1
        ? ` ${dim(truncateToWidth(p.harness, harnessRoom, "…"))}`
        : "";
    return [fill(head + harness)];
  };

  /** The parsed changed files, by diff identity: a frame must not
   *  re-parse a 512 KB text. */
  let parsed: { diff: Diff; all: FileChange[] } | undefined;

  /** Every sidebar row, the changed-files block included. Told with the
   *  view each row opens, the file rows a click can open, and where the
   *  block starts. */
  // The one draw routine owns every row and the files block.
  // pi-lens-ignore: high-complexity, high-fan-out
  const draw = (inner: number) => {
    const fit = (s: string) =>
      `${truncateToWidth(s, inner, "…", true)} ${dim("│")}`;
    /** A title in a dim line, `── title ───end`: bold cyan, as the
     *  transcript's headings (#332). */
    const titled = (title: string, end = "") => {
      const rest = inner - visibleWidth(`── ${title} `) - visibleWidth(end);
      return fit(
        `${dim("──")} ${bold(cyan(title))} ${dim("─".repeat(Math.max(0, rest)))}${end}`,
      );
    };
    const all = rows(rooms);
    const chatRow = (row: View) => {
      const r = rooms.get(row.roomId);
      return r !== undefined && isChat(r);
    };
    const chats = all.findIndex(chatRow);
    // Two rows per agent only while the titles, the gap before the chats
    // and the rows stay under 2/3 of the height; the rest is the changed
    // files' (#332).
    const agents = all.filter((row) => row.participantId).length;
    const titles = all.length === 0 ? 0 : chats > 0 ? 2 : 1;
    const gap = chats > 0 ? 1 : 0;
    const fits = (more: number) =>
      3 * (more + titles + gap + all.length + agents) < 2 * height();
    const two = fits(0);
    // The logo and the empty rows above and under it join that sum, and
    // give way first (#652).
    const shape = logo();
    const art = shape ? logoLines(shape) : [];
    const lines =
      art.length && fits(art.length + 2) ? ["", ...art, ""].map(fit) : [];
    // An agent can take two rows, so a click finds its view here by row.
    const opens: (View | undefined)[] = lines.map(() => undefined);
    const top = lines.length;
    // Hide an empty section. The first one carries `«`.
    if (all.length) {
      lines.push(titled(chats === 0 ? "chats" : "rooms", " «"));
      opens.push(undefined);
    }
    for (const [i, row] of all.entries()) {
      const r = rooms.get(row.roomId);
      if (!r) continue;
      if (i === chats && i > 0) {
        lines.push(fit(""));
        opens.push(undefined);
        lines.push(titled("chats"));
        opens.push(undefined);
      }
      const cursor = same(row, view()) ? "▸" : " ";
      if (!row.participantId) {
        // A chat's row is always its agent's thread (`rows`).
        if (isChat(r)) continue;
        const m = roomMark(r.state);
        const label = r.entry.title ?? r.entry.id;
        const lost = r.lost ? yellow(" lost") : "";
        const paused = r.entry.status === "paused" ? dim(" paused") : "";
        lines.push(
          fit(
            `${cursor} ${m.paint(m.glyph)} ${label} ${dim(basename(r.entry.cwd))}${paused}${lost}`,
          ),
        );
        opens.push(row);
        continue;
      }
      const p = r.state.participants.get(row.participantId);
      if (!p) continue;
      for (const l of agentLines(r.state, p, cursor, inner, two, isChat(r))) {
        lines.push(fit(l));
        opens.push(row);
      }
    }
    // The changed files, under the rooms (M7-3). `more` is the route's own
    // `files` count, so a 512 KB cut still says how many it lost.
    const files: FileChange[] = [];
    let heading = -1;
    let last = -1;
    const d = changes();
    // Keep no diff text alive once there is no block to draw.
    if (!d?.text || d.files === 0) parsed = undefined;
    if (d?.text && d.files > 0) {
      // Parse once per diff: `draw` runs on every frame and click.
      if (parsed?.diff !== d) {
        parsed = { diff: d, all: changesOf(d.text.split("\n")) };
      }
      const all = parsed.all;
      // The empty row, the heading and a `+n more` row are rows too: all
      // come out of the sidebar's visible height.
      const free = height() - lines.length;
      if (all.length && free >= 3) {
        lines.push(fit(""));
        heading = lines.length;
        lines.push(titled("changed files"));
        const whole = d.files <= all.length && all.length <= free - 2;
        const show = whole ? all.length : Math.max(0, free - 3);
        files.push(...all.slice(0, show));
        for (const f of files) lines.push(fit(changeLine(f, inner)));
        const more = d.files - files.length;
        // One guard inside the files block's loop.
        // pi-lens-ignore: deep-nesting
        if (more > 0) lines.push(fit(dim(`  +${more} more`)));
        last = lines.length - 1;
      }
    }
    return { lines, opens, top, heading, last, files };
  };

  const sidebar: Component = {
    render(width) {
      // pi-tui measures each part at the full width first, so this can be
      // any width, not only the sidebar's own 32.
      const inner = Math.max(0, width - 2);
      const { lines } = draw(inner);
      // Full height, so the border reaches the status line.
      while (lines.length < (process.stdout.rows || 24)) {
        lines.push(`${" ".repeat(inner)} ${dim("│")}`);
      }
      return lines;
    },
    handleMouse(e) {
      if (e.type !== "click" || e.button !== "left") return undefined;
      const { opens, top, heading, last, files } = draw(SIDEBAR_WIDTH - 2);
      if (e.y === top) {
        if (e.x >= e.width - 4) toggle();
        return { handled: true };
      }
      if (e.y > heading && heading >= 0 && e.y <= last) {
        const f = files[e.y - heading - 1];
        if (f) openFile(f);
        return { handled: true };
      }
      const row = opens[e.y];
      if (row) open(row);
      return { handled: true };
    },
    invalidate() {},
  };
  /** What stands in for the sidebar while it is hidden. */
  const strip: Component = {
    render: () => {
      const v = view();
      const r = rooms.get(v.roomId);
      if (!r) return ["»"];
      const m =
        v.participantId && isChat(r)
          ? mark(r.state, v.participantId)
          : roomMark(r.state);
      return [`»${m.paint(m.glyph)}`];
    },
    handleMouse(e) {
      if (e.type !== "click" || e.button !== "left") return undefined;
      toggle();
      return { handled: true };
    },
    invalidate() {},
  };
  return { sidebar, strip };
}

export { NARROW, roomMark, SIDEBAR_WIDTH, sidebarParts };
