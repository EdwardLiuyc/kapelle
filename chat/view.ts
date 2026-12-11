/**
 * `chat/view.ts` — what the full-screen chat shows, and what its composer
 * pre-fills (M4-10).
 *
 * - The rows: each room, then its roster, in the sidebar's order; then each
 *   chat, one row (M11-1, M11-15). The row keys step one row down or up. A
 *   chat has no timeline: its view is its agent's thread.
 * - The pre-fill: in a thread, the composer holds `@name ` until the person
 *   types (R43, decided 2026-09-30). A pre-fill the person did not touch
 *   follows the view and a rename, and clears when no room is left.
 * - The draft (#355): one per room, and one per chat. Typed text stays
 *   across the views of its room, where a `@name` finds the same agent. A
 *   move to another room or chat keeps it as that view's draft and
 *   puts back the next one's: text never moves, where the same `@name`, or
 *   no name, can reach another agent.
 * - A thread whose participant left goes back to its room's timeline. A
 *   view in a dismissed room goes to the first row.
 * - What is on screen is seen: the timeline marks its whole room, and a
 *   thread marks its participant.
 * - Who waits on the person (M4-4): the banner shows the waits off screen,
 *   and the bell rings once for each wait, and again for a later stall
 *   warning (#348). A resolved stall warning no longer waits.
 * - The look (M7-1): each agent's colour, the activity rows under the
 *   timeline (the banner's waits and the open room's busy agents), when
 *   the screen ticks, and how the status line fits its width.
 * - The harness-start note (#591): which commands get one, and its text.
 * - Tool runs (M7-2): which tool calls fold into one line, and when.
 * - The question box's keys (M7-4): where a typed key moves its cursor.
 * - The history list (#362): which messages it lists, and a row's text.
 *   M7-7's rail reads the same two, so the two can never disagree.
 * - The history rail (M7-7): its active mark, sliding window, hit rows and
 *   two-line preview.
 *
 * **In `chat/`, not `client/`** (decided 2026-10-02): rows, the `@name`
 * pre-fill and seen marks are this screen's own rules.
 *
 * **Pure.** It reads the reducers and returns the next view, the pre-fill
 * and the ids seen. The screen sets the editor's text, calls `seen` and
 * draws. Set the pre-fill before the text: pi-tui's `setText` calls
 * `onChange` at once.
 */

import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { RouteCommand } from "../client/command.ts";
import type { ParticipantDto } from "../client/contract.ts";
import {
  type Entry,
  nameOf,
  printable,
  questionOf,
  type RoomState,
  roster,
  senderOf,
} from "../client/room.ts";

/** What the transcript shows: a room's timeline, or one participant's
 *  thread when `participantId` is set. It is also a sidebar row. `roomId`
 *  is a room's id or a chat's: the two never match (`core/ids.ts`), and a
 *  chat's view is its agent's thread. */
export interface View {
  roomId: string;
  participantId?: string;
}

/**
 * The new line under the composer (M6-11a, 4a): the open view's checkout and
 * branch. An agent thread shows its worktree and branch; the room timeline
 * shows the room's `cwd`, because a room owns neither a checkout nor a
 * branch (R14). `agents` is what the daemon last said of each agent
 * (`agentsOf`), so until a room's `GET` loads there is nothing better than
 * its folder.
 */
export function where(
  view: View,
  room: { cwd: string; agents?: readonly ParticipantDto[] | undefined },
): string {
  if (!view.participantId) return room.cwd;
  const p = room.agents?.find((x) => x.id === view.participantId);
  if (!p) return room.cwd;
  return `${p.worktree} · ${p.branch ?? "(no branch)"}`;
}

/** The followed rooms and chats by id. `rows` gives their sidebar order; a
 *  chat has its `chat`, and its agent's id in it. */
type Rooms = ReadonlyMap<
  string,
  { state: RoomState; chat?: { agent: { id: string } } }
>;

/** The composer after a change: the pre-fill, and the text to set, if the
 *  text changes. */
export interface Composer {
  prefill: string;
  text?: string;
}

export const same = (a: View, b: View) =>
  a.roomId === b.roomId && a.participantId === b.participantId;

/** Every row, in sidebar order: each room, then its roster; then each
 *  chat, as its agent's thread. */
export const rows = (rooms: Rooms): View[] => {
  const roomRows: View[] = [];
  const chatRows: View[] = [];
  for (const [roomId, { state, chat }] of rooms) {
    if (chat) chatRows.push({ roomId, participantId: chat.agent.id });
    else {
      roomRows.push(
        { roomId },
        ...roster(state).map((p) => ({ roomId, participantId: p.id })),
      );
    }
  }
  return [...roomRows, ...chatRows];
};

/** The view to show for `view`: a chat has no timeline, so a view of it
 *  opens its agent's thread. */
export function viewable(rooms: Rooms, view: View): View {
  const chat = rooms.get(view.roomId)?.chat;
  if (view.participantId || !chat) return view;
  return { roomId: view.roomId, participantId: chat.agent.id };
}

/** The row below `view`, or above it; `undefined` past the end. A view
 *  that is not a row, as `{ roomId: "" }` after the last room went, steps
 *  down to the first row and up to nothing. */
export function step(rooms: Rooms, view: View, down: boolean) {
  const all = rows(rooms);
  return all[all.findIndex((row) => same(row, view)) + (down ? 1 : -1)];
}

/** Whether the person typed in the composer: text that is not the
 *  pre-fill. */
export const touched = (text: string, prefill: string) =>
  text !== "" && text !== prefill;

/** The `@name ` a thread's composer holds, or "" in a timeline. */
const mention = (state: RoomState, view: View) =>
  view.participantId ? `@${nameOf(state, view.participantId)} ` : "";

/** One message the history list shows: a turn-start message with no `kind`,
 *  so a `reply` or a `copy` the daemon wrote cannot be one, even for a
 *  caller that builds its own instead of using `messages` (#364 review). */
export type Message = Entry & { type: "user"; kind?: undefined };

/** The messages in `entries` someone meant to send (M4-4, #362): the
 *  person's, and an orchestrator's orders to its workers. A `reply` or a
 *  `copy` the daemon wrote at the end of a turn carries a `kind`, so it is
 *  left out. Only a `user` entry counts, so a message that waited in a
 *  queue is listed once, when its turn starts. M7-7's rail reads the same
 *  list. */
export const isMessage = (e: Entry): e is Message =>
  e.type === "user" && e.kind === undefined;

export const messages = (entries: readonly Entry[]): Message[] =>
  entries.filter(isMessage);

/** One history row: both ends of the message, then its text on one line
 *  (#362). The person's own reads `you → ana`, another person's
 *  `bob → ana`, an order `po → ana`. `me` is `senderOf`'s. */
export const historyRow = (
  state: RoomState,
  e: Message,
  me: string | undefined,
) =>
  `${senderOf(state, e, me)} → ${nameOf(state, e.participantId)}: ${printable(
    e.text,
  )
    .replace(/\s+/g, " ")
    .trim()}`;

/** The rail's visible mark range: `start` is included, `end` is not. */
export interface RailWindow {
  start: number;
  end: number;
}

/** A click row in the rail: either chevron, or one message mark. */
export type RailHit =
  | { kind: "up" }
  | { kind: "down" }
  | { kind: "mark"; at: number };

/**
 * The active mark: the last message whose top is at or above the viewport
 * top. Before the first message, the first mark is active, so a visible rail
 * always has one. `topAt` is monotonic in mark order, so this is a binary
 * search and does not build a list of every mark.
 */
export function activeMark(
  count: number,
  topAt: (at: number) => number,
  viewportTop: number,
): number | undefined {
  if (count <= 0) return undefined;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (topAt(mid) <= viewportTop) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/**
 * The marks the rail shows. They are one row each, so a long answer changes
 * no mark's place. The window centres on the active mark and clamps at both
 * ends. At the transcript end it takes the tail unless that would leave the
 * active mark outside the window; the active mark wins that conflict.
 */
export function railWindow(
  count: number,
  active: number,
  rows: number,
  atEnd: boolean,
): RailWindow {
  const slots = Math.max(0, Math.floor(rows) - 2);
  if (slots === 0) return { start: 0, end: 0 };
  const last = Math.max(0, count - slots);
  const centred = active - Math.floor(slots / 2);
  const target = atEnd ? Math.min(last, active) : centred;
  const start = Math.max(0, Math.min(last, target));
  return { start, end: Math.min(count, start + slots) };
}

/** The previous or next mark from the active one (Q1=A). */
export function railNeighbour(
  count: number,
  active: number,
  up: boolean,
): number | undefined {
  const at = active + (up ? -1 : 1);
  return at >= 0 && at < count ? at : undefined;
}

/** Which rail row `at` hits, if any. Row 0 and the last row are chevrons. */
export function railHit(
  window: RailWindow,
  rows: number,
  at: number,
): RailHit | undefined {
  if (at < 0 || at >= rows) return undefined;
  if (at === 0) return { kind: "up" };
  if (at === rows - 1) return { kind: "down" };
  const index = window.start + at - 1;
  return index < window.end ? { kind: "mark", at: index } : undefined;
}

/** The same history row, wrapped to at most two lines. A third line cuts the
 *  second with `…`, so the preview never grows past two lines. */
export function historyPreview(text: string, width: number): string[] {
  const columns = Math.max(1, Math.floor(width));
  const lines = wrapTextWithAnsi(text, columns);
  if (lines.length <= 2) return lines;
  const second = lines[1] ?? "";
  const cut = truncateToWidth(
    second,
    Math.max(0, columns - 1),
    "",
    true,
  ).trimEnd();
  return [lines[0] ?? "", `${cut}…`];
}

/** The participants the person sees in `view`. The timeline marks every
 *  one, those off the roster too. */
export const seenIn = (state: RoomState, view: View) =>
  view.participantId ? [view.participantId] : [...state.participants.keys()];

/** The composer when `next` opens in the same room, with this state: an
 *  untouched pre-fill follows the view, and typed text stays. With no room
 *  (`state` unset), an untouched pre-fill clears, as in a timeline. */
export function opened(
  state: RoomState | undefined,
  next: View,
  text: string,
  prefill: string,
): Composer {
  if (touched(text, prefill)) return { prefill };
  const p = state ? mention(state, next) : "";
  return { prefill: p, text: p };
}

/** The composer when `next` opens in another room (#355): that room's
 *  `draft`, or its pre-fill. `left` is the draft the room left keeps: its
 *  typed text, or "" when there is none, since a pre-fill is not a draft. */
export function moved(
  state: RoomState | undefined,
  next: View,
  now: { text: string; prefill: string },
  draft?: string,
): Composer & { left: string } {
  const left = touched(now.text, now.prefill) ? now.text : "";
  if (draft) return { prefill: "", text: draft, left };
  const p = state ? mention(state, next) : "";
  return { prefill: p, text: p, left };
}

/** The composer after the person edits it. Typed text drops the
 *  pre-fill. In a thread, an empty composer always holds `@name `: when
 *  the thread opens, after a send, and after a delete by hand. */
export function edited(
  state: RoomState | undefined,
  view: View,
  text: string,
  prefill: string,
): Composer {
  if (text === "" && view.participantId && state) {
    const p = mention(state, view);
    return { prefill: p, text: p };
  }
  return { prefill: text === prefill ? prefill : "" };
}

/** A line came in room `roomId`: an untouched thread pre-fill moves to the
 *  participant's new name. `undefined` when nothing changes. */
// Each call site passes these in this order; an object adds nothing.
// pi-lens-ignore: long-parameter-list
export function renamed(
  state: RoomState,
  roomId: string,
  view: View,
  text: string,
  prefill: string,
): Composer | undefined {
  if (roomId !== view.roomId || !view.participantId || !prefill) return;
  const next = mention(state, view);
  if (next !== prefill && text === prefill)
    return { prefill: next, text: next };
}

/** Whether a line from this participant in this room is on screen. */
export const shows = (view: View, roomId: string, participantId: string) =>
  roomId === view.roomId &&
  (!view.participantId || view.participantId === participantId);

/** A participant left the roster. When the open thread was theirs, the view
 *  to go back to: the room's timeline. Its `@name` can no longer resolve,
 *  and it has no row. */
export const participantLeft = (
  view: View,
  roomId: string,
  participantId: string,
) =>
  roomId === view.roomId && view.participantId === participantId
    ? { roomId }
    : undefined;

/** A followed room ended. When the view was in it, the view to go to: the
 *  first row, or `{ roomId: "" }` when no room is left. `rooms` no longer
 *  holds it. */
export const dismissed = (rooms: Rooms, view: View, roomId: string) =>
  view.roomId === roomId ? (rows(rooms)[0] ?? { roomId: "" }) : undefined;

/** A thing a participant waits on the person for (M4-4): its oldest open
 *  question, or its live stall warning that nothing resolved yet. A
 *  participant can have both. */
export interface Wait {
  roomId: string;
  participantId: string;
  why: "question" | "stall";
  /** The question's title, or the stall warning's text. */
  text: string;
  /** The question's id. */
  question?: string;
  /** The stall warning's `seq`, so a later warning rings again. */
  seq?: number;
}

/** Every wait, seen or not, in sidebar order: a participant's question
 *  before its stall. */
export function waiting(rooms: Rooms): Wait[] {
  const out: Wait[] = [];
  for (const { roomId, participantId } of rows(rooms)) {
    if (!participantId) continue;
    const state = rooms.get(roomId)?.state;
    const p = state?.participants.get(participantId);
    if (!state || !p) continue;
    const at = { roomId, participantId };
    const q = questionOf(state, participantId);
    const turn = p.turns.at(-1);
    if (q) {
      out.push({ ...at, why: "question", text: q.title, question: q.id });
    }
    if (turn?.state === "open" && p.stall) {
      out.push({ ...at, why: "stall", text: p.stall.text, seq: p.stall.seq });
    }
  }
  return out;
}

/** The banner's rows (M4-4): one per participant that waits off screen,
 *  its question first. A stall the person saw is gone; a question stays
 *  until it closes. */
export function banner(rooms: Rooms, view: View) {
  const rows = new Map<string, Wait>();
  for (const w of waiting(rooms)) {
    const key = `${w.roomId} ${w.participantId}`;
    if (rows.has(key) || shows(view, w.roomId, w.participantId)) continue;
    const p = rooms.get(w.roomId)?.state.participants.get(w.participantId);
    if (w.why === "question" || p?.stall?.seen === false) rows.set(key, w);
  }
  return [...rows.values()];
}

/**
 * The agents' colours (M7-1): six 256-colour codes, picked by eye, because a
 * test cannot judge a colour. Not a basic red, green, yellow or magenta:
 * those mean failed, done, stall and question. Not cyan: it colours
 * headings and links.
 */
export const PALETTE = [75, 141, 208, 37, 180, 174] as const;

/** An agent's colour, by the order it joined the room. The removed ones
 *  count, so an agent keeps its colour after another leaves; a seventh
 *  reuses the first. `undefined` for an id the room never added: no
 *  agent's colour, so its line cannot pass for the first agent's. */
export function colourOf(state: RoomState, id: string) {
  const at = [...state.participants.keys()].indexOf(id);
  return at < 0 ? undefined : PALETTE[at % PALETTE.length];
}

/** An activity row (M7-1): a wait, or an agent busy in the open room. */
export type Activity =
  | Wait
  | { roomId: string; participantId: string; why: "busy" };

/** At most this many activity rows; past it, one fewer and `+n more`. */
const MOST = 4;

/**
 * The activity rows: the banner's waits, from any room, then each busy
 * agent of the open room. One row per agent: a wait comes first. `more`
 * counts the rows cut.
 */
export function activity(rooms: Rooms, view: View) {
  const all: Activity[] = banner(rooms, view);
  const state = rooms.get(view.roomId)?.state;
  for (const p of state ? roster(state) : []) {
    if (p.status !== "busy") continue;
    if (all.some((w) => w.participantId === p.id)) continue;
    all.push({ roomId: view.roomId, participantId: p.id, why: "busy" });
  }
  if (all.length <= MOST) return { rows: all, more: 0 };
  return { rows: all.slice(0, MOST - 1), more: all.length - MOST + 1 };
}

/** Whether an activity row shows a busy agent (M7-2): its spinner and
 *  timer. A busy agent cut from these rows still gets a frame from the
 *  screen: `busyIn` for the open room, and `anyBusy` while the sidebar
 *  draws timers (M7-3). */
export const ticks = (rows: readonly Activity[]) =>
  rows.some((a) => a.why === "busy");

/** Whether a room's roster has a busy participant. */
const hasBusy = (state: RoomState) =>
  roster(state).some((p) => p.status === "busy");

/** Whether this room has a busy participant (M7-3): its transcript draws a
 *  running tool's spinner, which needs the tick even when no activity row
 *  shows. */
export const busyIn = (rooms: Rooms, roomId: string) => {
  const state = rooms.get(roomId)?.state;
  return state ? hasBusy(state) : false;
};

/** Whether any room has a busy participant (M7-3): its sidebar row shows a
 *  timer, wherever the room is. */
export const anyBusy = (rooms: Rooms) =>
  [...rooms.values()].some(({ state }) => hasBusy(state));

/** One frame a second: the tick is the only thing that moves it. */
const SPINNER = ["◐", "◓", "◑", "◒"];

/** The spinner's frame at `ms`, for an activity row and a running tool. */
export const spin = (ms: number) =>
  SPINNER[Math.floor(ms / 1000) % SPINNER.length] ?? "";

type Tool = Extract<Entry, { type: "tool" }>;

/** One agent's tool calls between two of its notes (M7-2). */
export interface Run {
  tools: Tool[];
  /** One line now, until a click opens it. */
  folded: boolean;
  /** Its turn ended: a call with no final status is not running. */
  over: boolean;
}

/**
 * Sorts a view's entries into runs (M7-2). Give each entry once, in order,
 * when it is first drawn. It answers the run a tool call joined, and the
 * runs that fold with this entry. The screen sets `folded`, so it can
 * measure the rows before and after.
 *
 * - A tool call joins its agent's open run, or starts one.
 * - A question ends the open run, and does not fold it, so a deny is
 *   always on screen.
 * - The agent's next note, its turn's end, or the message that starts its
 *   next turn (the last one was cut) folds each of its runs not folded yet.
 *   The last two also end the turn's runs.
 *
 * Another agent's lines change nothing. The live run stays open.
 */
export function runs() {
  /** Each agent's open run. */
  const open = new Map<string, Run>();
  /** Each agent's runs not folded yet. */
  const waiting = new Map<string, Run[]>();
  /** Each agent's runs in its live turn. */
  const turn = new Map<string, Run[]>();
  const push = (m: Map<string, Run[]>, id: string, run: Run) => {
    const list = m.get(id);
    if (list) list.push(run);
    else m.set(id, [run]);
  };
  return (e: Entry): { run?: Run; fold: Run[] } => {
    const id = e.participantId;
    switch (e.type) {
      case "tool": {
        let run = open.get(id);
        if (!run) {
          run = { tools: [], folded: false, over: false };
          open.set(id, run);
          push(waiting, id, run);
          push(turn, id, run);
        }
        run.tools.push(e);
        return { run, fold: [] };
      }
      case "permission":
        open.delete(id);
        return { fold: [] };
      case "answer":
      case "turn_ended":
      case "user": {
        open.delete(id);
        const fold = waiting.get(id) ?? [];
        waiting.delete(id);
        if (e.type !== "answer") {
          for (const r of turn.get(id) ?? []) r.over = true;
          turn.delete(id);
        }
        return { fold };
      }
      default:
        return { fold: [] };
    }
  };
}

/** A folded run's line, without its mark: `6 tool calls · 4 read · 2
 *  edit`, the kinds most first. A call with no kind is `other`. `failed`
 *  is the count the screen adds in red. */
export function runText(tools: readonly Tool[]) {
  const kinds = new Map<string, number>();
  for (const t of tools) {
    const k = t.kind ?? "other";
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  const by = [...kinds].sort((a, b) => b[1] - a[1]);
  const n = tools.length;
  return {
    text: [
      `${n} tool call${n === 1 ? "" : "s"}`,
      ...by.map(([k, c]) => `${c} ${k}`),
    ].join(" · "),
    failed: tools.filter((t) => t.status === "failed").length,
  };
}

/** A timer's text: `42s`, `3m 07s`, `1h 02m`. */
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
}

/** The note's typed-text width: 32 columns, the daemon's name limit (D1). */
const NOTE_TEXT_COLUMNS = 32;
/** Shorten a typed name or recipe so it cannot overrun the status line. */
const shortText = (text: string) =>
  truncateToWidth(printable(text), NOTE_TEXT_COLUMNS, "…");
const noteName = (name: string | undefined) =>
  shortText(name?.trim() || "agent");

/** The note's text for a command that waits for a harness (#591). */
const noteText = (c: RouteCommand): string | undefined => {
  switch (c.verb) {
    case "add":
      return `adding ${noteName(c.agent.name)}: starting its harness…`;
    case "chat":
      return `starting a chat with ${noteName(c.agent.name)}: starting its harness…`;
    case "new": {
      const agent = c.body.agents?.[0];
      return agent
        ? `opening a room with ${noteName(agent.name)}: starting its harness…`
        : undefined;
    }
    case "loop":
      return `starting loop ${shortText(c.recipe)}: starting ${noteName(c.body.agents?.[0]?.name)}'s harness…`;
    default:
      return undefined;
  }
};

/** Whether a command starts a harness, and so gets the working note. */
export const startsHarness = (c: RouteCommand) => noteText(c) !== undefined;

/**
 * The status line while a command waits for a harness (#591). The spinner and
 * clock are the M7 helpers above.
 */
export function workingText(c: RouteCommand, ms: number): string | undefined {
  const text = noteText(c);
  return text ? `${spin(ms)} ${text} ${clock(ms)}` : undefined;
}

/**
 * One agent's numbers for the footer (M7-1), each only when the harness
 * sends it. Never a total: the cost is a running total per session (§M0-5).
 * `used: 0` is "unknown" on claude, so no `ctx`. A cost of `0` is "not
 * billed" (opencode), so no cost. `~`, because neither is a measure:
 * copilot's `size` is not its real window, and claude's cost is a list
 * price under a subscription. `used` above `size` means the `size` is
 * wrong: claude sends 200,000 for all of the first turn, whatever the
 * model's window, so no `ctx` then either, never `ctx ~150%`.
 */
export function usageText(u?: {
  used: number;
  size: number;
  cost?: { amount: number; currency: string };
}): string[] {
  if (!u) return [];
  const out: string[] = [];
  if (u.used > 0 && u.size > 0 && u.used <= u.size) {
    out.push(`ctx ~${Math.round((u.used / u.size) * 100)}%`);
  }
  if (u.cost && u.cost.amount > 0) {
    const n = u.cost.amount.toFixed(2);
    out.push(u.cost.currency === "USD" ? `~$${n}` : `~${n} ${u.cost.currency}`);
  }
  return out;
}

/**
 * The status line's target part (M7-1): its mode, model and thinking level,
 * each after the one before it and only when it is known (#510).
 */
export function statusTarget(
  mode: string,
  model?: string,
  thoughtLevel?: string,
): string {
  const parts = [mode, model, thoughtLevel].filter(
    (part): part is string => part !== undefined && part !== "",
  );
  return printable(parts.join(" · "));
}

/**
 * The status line at `width` columns (M7-1): `left`, then the key hints,
 * then `right` at the right edge. The hints drop from the right until it
 * fits; `paint` paints the ones kept, as one piece. When `left` and `right`
 * alone do not fit, they are joined and the line wraps: a flash is never
 * cut. `measure` is the drawn width.
 */
// Each call site passes these in this order; an object adds nothing.
// pi-lens-ignore: long-parameter-list
export function footer(
  width: number,
  left: string,
  hints: readonly string[],
  right: string,
  measure: (s: string) => number,
  paint = (s: string) => s,
) {
  const sep = " · ";
  for (let n = hints.length; n >= 0; n--) {
    const kept = hints.slice(0, n).join(sep);
    // Two short cases; an if/else is no clearer.
    // pi-lens-ignore: nested-ternary
    const line = left + (n ? paint(`${left ? sep : ""}${kept}`) : "");
    const gap = width - measure(line) - measure(right);
    if (!right && gap >= 0) return line;
    if (right && gap >= 2) return line + " ".repeat(gap) + right;
  }
  return right && left ? `${left}${sep}${right}` : left || right;
}

/** Whether a line changes nothing on screen, so it asks for no frame: a
 *  thought chunk that did not set the thinking flag. One room's log was 95%
 *  thought chunks (§M4 · Chat layout). */
export const quiet = (
  state: RoomState,
  participantId: string,
  line: { seq: number; update: { sessionUpdate: string } },
) => {
  const p = state.participants.get(participantId);
  return (
    line.update.sessionUpdate === "agent_thought_chunk" &&
    p?.thinking !== line.seq &&
    p?.stallResolvedAt !== line.seq
  );
};

/** The question box's keys (M7-4), each to its row: deny, allow, view diff. */
// A typed key is looked up by string, so the index stays open.
// pi-lens-ignore: no-known-value-widening
const PICK: Record<string, number> = { "1": 0, n: 0, "2": 1, y: 1, "3": 2 };

/**
 * Where a typed key moves the question box's cursor (M7-4). A key only
 * moves it; Enter answers. Any other character moves it back to deny
 * (decided 2026-10-13): the box opens by itself, so a sentence typed into
 * it by mistake, as `try it⏎`, still ends on deny. A chunk counts its last
 * character. `undefined` for a key that types nothing, such as an arrow or
 * Enter: the list has it. So is a chunk that holds a control character, as
 * `2\r` from a paste: the list matches none of it, so nothing moves and
 * nothing is answered. `rows` is 2 when there is no `view diff`.
 */
export function pickRow(typed: string, rows: number): number | undefined {
  if (!typed || /\p{Cc}/u.test(typed)) return undefined;
  const row = PICK[typed.slice(-1).toLowerCase()] ?? 0;
  return row < rows ? row : 0;
}

/** The waits now, and whether one of them is new: the bell rings once for
 *  a question and once for each stall warning, on screen or not. A question
 *  after a stall the person saw rings; the stall left when the question
 *  closes does not. */
export function bell(before: ReadonlySet<string>, now: readonly Wait[]) {
  const keys = new Set(
    now.map((w) => `${w.roomId} ${w.participantId} ${w.why} ${w.seq ?? ""}`),
  );
  return { keys, ring: [...keys].some((k) => !before.has(k)) };
}
