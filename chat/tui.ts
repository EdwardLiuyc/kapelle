/**
 * `chat/tui.ts` — the full-screen chat, for a terminal (M4-7).
 *
 * On a TTY, `chat.ts` is a full-screen `pi-tui` app over every room and chat
 * the daemon holds (M4-2): a sidebar of rooms and their participants, then the
 * chats (M11-1, M11-15), a transcript with each answer rendered as markdown
 * while it streams, and an editor below it. A chat is read through its own
 * line parser and commands (`parseChatLine`, `runChatCommand`).
 *
 * It puts the `chat/tui/` parts on the screen and keeps the keys, the bell,
 * the send flow and the end.
 *
 * **A question opens its own box** (M4-3): when an `ask` participant waits
 * on a permission, the TUI shows the room, the agent, the turn and the tool's
 * input, with `deny` first, so a stray Enter says no, as the timeout would.
 * It never opens over another pop-up or over typed text; then the status
 * line counts it and `ctrl+o` lists it. Which question opens, and when, is
 * `client/questions.ts` (M4-9); the box is `chat/tui/question.ts` (M4-12),
 * and this file keeps the timer.
 *
 * **A wait off screen shows under the timeline** (M4-4, #242): an activity
 * row per participant with a question or a stall (`chat/tui/banner.ts`),
 * and the terminal's bell when one starts to wait. The bell also rings when
 * the orchestrator reaches its room's turn cap (M8-7). No desktop pop-up:
 * too noisy (decided 2026-10-05, #50). A busy agent of the open room gets a
 * row too, and while one shows, the screen redraws once a second (M7-1); the
 * sidebar's busy timers need the same tick, in any room (M7-3).
 *
 * **The status line** (M7-1): the target with its mode, model and thinking
 * level on the left, its `ctx` and cost on the right, and the key hints
 * between, which drop from the right as the screen narrows. While the sidebar
 * is hidden, the left also counts waiting rooms and chats apart (M11-1).
 * A harness-start command puts a spinner and timer there until its route
 * answers (#591).
 *
 * **The layout is flat** (#242): no `HStack` below another. Read
 * `screenLayout` before you move a part.
 *
 * **With no room and no chat, the screen is the welcome screen** (#664):
 * the transcript draws it (`chat/tui/welcome.ts`), and the sidebar and its
 * strip hide. `ctrl+t` does nothing then, so the person's choice is kept
 * for when a room or a chat starts. The first one to join opens, even one
 * started elsewhere, so the welcome never shows beside a sidebar.
 *
 * **An open pop-up is in a spotlight**: the screen behind it loses its
 * colours and is drawn dim, but keeps its backgrounds in one gray
 * (`chat/tui/backdrop.ts`, #407). The box has a thick border in an accent
 * colour (`chat/tui/panel.ts`). A terminal cannot blur.
 *
 * **pi-tui is ratified under M1c-7's rule (M4-1).** It is presentation only,
 * so its worst failure is a broken screen, never a changed decision; it is
 * pinned exactly; its nested `marked` is overridden to ours, so one copy is
 * installed; and a throw from it leaves the screen before the process exits,
 * with the command to rejoin the room, which lives on in the daemon. It ships two native helpers, both loaded lazily inside a
 * try/catch: `darwin-modifiers.node` reads Shift for Shift+Enter in Apple
 * Terminal only, and `win32-console-mode.node` runs on Windows only, which
 * `package.json`'s `os` leaves out. Linux never loads either.
 */

import {
  type Component,
  Editor,
  getKeybindings,
  HStack,
  isKeyRelease,
  Key,
  matchesKey,
  ProcessTerminal,
  Spacer,
  Text,
  TuiAltScreen,
  truncateToWidth,
  VStack,
  visibleWidth,
} from "@earendil-works/pi-tui";
import {
  agentPath,
  commandFolder,
  deletePreview,
  deletePreviewLines,
  type RouteCommand,
  runChatCommand,
  runCommand,
} from "../client/command.ts";
import type {
  ChatDto,
  ChatEventLine,
  Diff,
  MessageAccepted,
  RoomEventLine,
  RoomListEntry,
} from "../client/contract.ts";
import { call, type DaemonAddress, VersionRefused } from "../client/daemon.ts";
import { agentDiff, agentForwardDiff } from "../client/diff.ts";
import { mentionsFor, targetOf } from "../client/mention.ts";
import { questionQueue } from "../client/questions.ts";
import {
  cleanLines,
  type Entry,
  inThread,
  nameOf,
  seen,
  thread,
  touchesFiles,
} from "../client/room.ts";
import {
  agentsOf,
  chatName,
  codeOf,
  cwdOf,
  type End,
  type Ended,
  type Followed,
  isChat,
  labelOf,
  listedOf,
  placeOf,
  roomSet,
} from "../client/roomset.ts";
import { parseChatLine, parseLine } from "../client/submit.ts";
import {
  DEFAULT_LOGO,
  DEFAULT_SCROLLBACK,
  type Logo,
  type Scrollback,
  saveLogo,
} from "../client/tui.ts";
import {
  address,
  bold,
  dim,
  endedLine,
  endedLineOf,
  magenta,
  NO_DAEMON,
  rosterOf,
  shellRefusal,
  unpad,
  yellow,
} from "./common.ts";
import { backdropLines } from "./tui/backdrop.ts";
import { bannerPart } from "./tui/banner.ts";
import { copySelection } from "./tui/clipboard.ts";
import { paneParts } from "./tui/pane.ts";
import { panelParts } from "./tui/panel.ts";
import { type Question, questionParts } from "./tui/question.ts";
import { railParts } from "./tui/rail.ts";
import {
  attentionCounts,
  NARROW,
  SIDEBAR_WIDTH,
  sidebarParts,
} from "./tui/sidebar.ts";
import { type Shell, startShell } from "./tui/term.ts";
import { EDITOR_THEME } from "./tui/theme.ts";
import { transcriptParts, unbar } from "./tui/transcript.ts";
import {
  activity,
  anyBusy,
  bell,
  busyIn,
  type Composer,
  dismissed,
  edited,
  footer,
  historyRow,
  messages,
  moved,
  opened,
  participantLeft,
  quiet,
  renamed,
  seenIn,
  shows,
  startsHarness,
  statusTarget,
  step,
  ticks,
  usageText,
  type View,
  viewable,
  waiting,
  where,
  workingText,
} from "./view.ts";

/**
 * pi-tui's screen, with the lines behind an open pop-up in the backdrop
 * (`chat/tui/backdrop.ts`), so the box stands out. pi-tui draws the screen
 * from its layout tree, not from `root.render`, so the hook is the step that
 * lays the pop-up over the lines.
 */
class Screen extends TuiAltScreen {
  protected override compositeOverlays(
    lines: string[],
    width: number,
    height: number,
  ) {
    const behind = this.hasOverlay() ? backdropLines(lines) : lines;
    return super.compositeOverlays(behind, width, height);
  }
}

/** What the screen says in a room with no participant (M4-5). */
const NO_AGENTS = "no agents: ctrl+o → add agent";
/** What the first ctrl+c says, and how long a second one still exits. */
const AGAIN = "press ctrl+c again to exit";
const AGAIN_MS = 1500;
/** How long in-turn changed-file signals settle before one diff read (M7-3). */
const CHANGE_REFRESH_MS = 250;
/** The longest a continuous signal burst may postpone that read (M7-3). */
const CHANGE_REFRESH_MAX_MS = 1000;

/**
 * Where the screen's parts go (#242). One `HStack`, `row`: the sidebar or
 * its strip, the timeline, the history rail and the side view. Under it,
 * full width: the banner, a gap, the status line, the composer and the bar
 * under it.
 *
 * **No `HStack` below another, and no `auto` size in one.** pi-tui gives a
 * scroll view only the rows it shows. But an `HStack` sizes each part with
 * the part's own `render()`, and a stack's `render()` draws all of it. An
 * `HStack` drawn that way joins each line of the whole transcript to the
 * line beside it, one character at a time, on every frame: 145 ms at 1,160
 * rows, against 6 ms flat (§M4 · Chat layout). An `auto` size in an `HStack`
 * makes pi-tui measure the width of every line: half a second for a
 * 10,000-line diff (M4-6). `chat/tests/layout.test.ts` checks both.
 */
export function screenLayout(p: {
  sidebar: Component;
  strip: Component;
  timeline: Component;
  rail: Component;
  pane: Component;
  banner: Component;
  status: Component;
  editor: Component;
  whereBar: Component;
  sidebarShown: () => boolean;
  stripShown: () => boolean;
  timelineShown: () => boolean;
  railShown: () => boolean;
  paneShown: () => boolean;
  paneColumns: () => number;
}) {
  const row = new HStack([
    {
      component: p.sidebar,
      basis: SIDEBAR_WIDTH,
      shrink: 0,
      visible: p.sidebarShown,
    },
    {
      component: p.strip,
      basis: 2,
      shrink: 0,
      visible: p.stripShown,
    },
    {
      component: p.timeline,
      basis: 0,
      grow: 1,
      shrink: 1,
      minSize: 1,
      visible: p.timelineShown,
    },
    {
      component: p.rail,
      basis: 2,
      shrink: 0,
      visible: p.railShown,
    },
  ]);
  /** Sets the side view's width: half of what the sidebar leaves, and on a
   *  narrow screen all of it, in the timeline's place (M4-6). A stack takes
   *  a size when an entry is added, so the entry is added again, last. */
  // ponytail: one grow entry and a set width, because pi-tui 0.85.1 gives
  // the first of two `grow` entries about two thirds of the space. Two
  // `grow: 1` entries will do once pi-tui shares evenly.
  const placeSide = () => {
    row.removeChild(p.pane);
    row.addChild(p.pane, {
      basis: p.paneColumns(),
      shrink: 0,
      visible: p.paneShown,
    });
  };
  placeSide();
  const root = new VStack([
    { component: row, basis: 0, grow: 1, shrink: 1, minSize: 1 },
    // The activity rows, four at most. Under the row, so they show when the
    // side view takes the timeline's place.
    { component: p.banner, basis: "auto", shrink: 0 },
    // A gap between the conversation and the status line.
    { component: new Spacer(1), basis: 1, shrink: 0 },
    { component: p.status, basis: "auto", shrink: 0 },
    // Never shrinks: pi-tui's shrink takes at least one row from every
    // entry that may, so a full-height sidebar or a long conversation cut
    // the box's bottom border. The editor caps itself at 30% of the rows.
    { component: p.editor, basis: "auto", shrink: 0 },
    // The bar under the composer: the open view's checkout and branch.
    { component: p.whereBar, basis: "auto", shrink: 0 },
  ]);
  return { root, placeSide };
}

/** The last line for a gone daemon end: a local daemon can be started
 *  here; a configured remote client must check its tunnel first. */
function daemonGoneLine(d: DaemonAddress): string {
  if (d.fromClient) {
    return (
      `! the daemon stopped: check the SSH tunnel on local port ${d.port} ` +
      "or the remote daemon, then run kapelle chat"
    );
  }
  return "! the daemon stopped: start it with kapelle daemon start, then run kapelle chat";
}

/** The last line when the daemon answers but refuses the key (#575). A
 *  person key survives a restart (M11-8), so a remote `401` is a cancelled
 *  or wrong key, not the tunnel. The local key is read again from
 *  `daemon.json` at the next start of the chat. */
function unauthorizedLines(d: DaemonAddress): string[] {
  if (d.fromClient) {
    return [
      "! the daemon refused the accessKey in client.json (HTTP 401): it is cancelled or wrong;",
      "  on the daemon's machine run kapelle daemon key add <person> --label <label>, " +
        "put the new key in client.json, then run kapelle chat",
    ];
  }
  return [
    "! the daemon refused the key in daemon.json (HTTP 401): run kapelle chat again",
  ];
}

/** How the screen ends when no room is left and the daemon is gone: a
 *  daemon message keeps its own words, a refused key gets its own line,
 *  otherwise a local daemon gets the start command and a configured remote
 *  client gets the tunnel check. */
export function daemonGoneEnd(
  why: Extract<End, { kind: "gone" }>,
  daemon: DaemonAddress,
): { code: number; lines: string[] } {
  let lines: string[];
  if (why.message) lines = [`! ${why.message}`];
  else if (why.unauthorized) lines = unauthorizedLines(daemon);
  else lines = [daemonGoneLine(daemon)];
  return { code: 1, lines };
}

/** How the screen ends when every stream is gone; `r` is the room or chat
 *  whose stream went last. A refused version always keeps its own words; a
 *  chat that ends last with no daemon gets the local start command, or the
 *  tunnel check for a configured remote client. */
export function lostRoomEnd(
  roomId: string,
  ended: Ended,
  err: unknown,
  r: Followed | undefined,
  daemon: DaemonAddress,
): { code: number; lines: string[] } {
  if (err instanceof VersionRefused) {
    return { code: codeOf(ended), lines: [`! ${err.message}`] };
  }
  if (r && isChat(r) && ended.kind === "gone") {
    return { code: 1, lines: [daemonGoneLine(daemon)] };
  }
  const msg = err ? [`! ${(err as Error).message}`] : [];
  return {
    code: codeOf(ended),
    lines: [...msg, r ? endedLineOf(ended, r) : endedLine(ended, roomId)],
  };
}

/**
 * The full-screen chat over every room the daemon holds. Resolves with the
 * exit code.
 *
 * **One stream per room, all the time** (M4-2). Each room's stream runs into
 * its own reducer whichever view is drawn, so switching rows only redraws
 * the transcript from a reducer; nothing reconnects, and a line for a room
 * off screen still marks its row. Which rooms are followed, and when the
 * screen ends, is `client/roomset.ts` (M4-11); this file says what happened.
 *
 * **Room commands** (M4-5): `ctrl+o` opens a menu, a pick list or a form
 * in a box at the centre of the timeline, and a typed command does the same
 * work through `client/command.ts`. A refusal stays in the box; a success
 * is one status line.
 *
 * **The side pane** (M4-6): a question's diff, or what an agent changed,
 * beside the timeline, or in its place on a narrow screen. `ctrl+x` shows
 * and hides it, and it keeps what it shows. It has the keys when shown;
 * `ctrl+]` gives them to the composer and back, so a message can go out
 * while the diff stays in view.
 *
 * **The person's shell** (M4-13): `/term` puts one shell, started in the
 * open room's `cwd`, in the side pane. It lives until it exits or the chat
 * ends, and a later `/term` shows the same one. A clean `exit` hides the
 * pane; any other end leaves it, to read why. While it has the keys it
 * gets every key but `ctrl+]`, before the screen's own (`chat/tui/term.ts`).
 *
 * **A fast-forward previews before it moves** (M6-11a). `@target /ff --from
 * @source`, or the target's `ctrl+o` menu, puts the commits the move would
 * bring in the side pane; Enter confirms. A line under the composer always
 * names the open view's checkout and branch. `/delete`, typed or picked from
 * the room menu, uses the same pane to show the branches and commits it would
 * remove, and confirms with Enter (#352).
 *
 * **The composer names the target** (R43), through `client/mention.ts`, and
 * the status line shows it while the person types. A sent line is read by
 * `client/submit.ts`, as the piped screen reads it. The sidebar only picks
 * what is drawn. The rows, the `@name ` pre-fill and what is seen are
 * `chat/view.ts` (M4-10); this file sets the text and draws.
 *
 * With `setup: false`, the setup list does not open at start: `kapelle
 * demo` (#463) opens its room first. `/setup` still shows it.
 */
/** The transcript lines the chat leaves on the terminal when it exits. Only
 *  `full` renders them; `hint` renders nothing at all, so a long room exits
 *  at once (#670). A render that throws leaves none: `attach` replays the
 *  conversation. */
const exitLines = (
  scrollback: Scrollback,
  width: number,
  render: (width: number) => string[],
): string[] => {
  if (scrollback !== "full") return [];
  try {
    return render(width);
  } catch {
    return [];
  }
};

function chatTui(
  d: DaemonAddress,
  list: RoomListEntry[],
  chats: ChatDto[],
  selected?: string,
  setup = true,
  logo: Logo = DEFAULT_LOGO,
  scrollback: Scrollback = DEFAULT_SCROLLBACK,
): Promise<number> {
  /** The screen's end, set where the screen's own end lives. */
  let quit = (_why: End) => {};
  /** The line `away` put on the status line, so the poll can take it back. */
  let awayLine = "";
  /** The log's size when each room's first `GET /rooms/:id` answered: a
   *  cap event at or below it is replay, not news. */
  const attachedAt = new Map<string, number>();
  /** Cap events that beat that answer. The snapshot tells a new one from a
   *  replayed one, so none is judged before it arrives. */
  const pendingCaps = new Map<string, (RoomEventLine | ChatEventLine)[]>();
  const set = roomSet(d, address, {
    line: (roomId, participantId, line, e) =>
      onLine(roomId, participantId, line, e),
    loaded: (roomId) => {
      if (!attachedAt.has(roomId)) {
        const r = set.rooms.get(roomId);
        const attached = (r && (isChat(r) ? r.chat.seq : r.dto?.seq)) ?? 0;
        attachedAt.set(roomId, attached);
        const pending = pendingCaps.get(roomId) ?? [];
        pendingCaps.delete(roomId);
        if (pending.some((line) => line.seq > attached)) ring(true);
      }
      if (view.roomId === roomId) redraw();
    },
    // A turn read the room again for a branch or base that moved. Only the
    // header and status change; rebuilding the transcript would lose the
    // reader's place in it.
    reloaded: (roomId) => {
      if (view.roomId === roomId) setStatus();
    },
    polled: () => {
      // A room or chat started elsewhere joins on a poll. With the welcome
      // screen up, open the first row (#664).
      if (!view.roomId) {
        const next = step(rooms, view, true);
        if (next) open(next);
      }
      // The same daemon came back: no `restarted` would clear the line.
      if (awayLine && flash === awayLine) {
        flash = "the daemon is back";
        setStatus();
      }
      awayLine = "";
      tui.requestRender();
    },
    restarted: (warning) => {
      flash = warning ? `! ${warning}` : "the daemon restarted";
      setStatus();
    },
    away: (ms) => {
      awayLine = `! the daemon is away; waiting up to ${ms / 1000} s for it to come back`;
      flash = awayLine;
      setStatus();
    },
    closed: (id, ended, r) => onClosed(id, ended, r),
    end: (why) => quit(why),
  });
  const { rooms } = set;
  // A selection goes through the system's clipboard tool, not only OSC 52,
  // so "Copied!" is true under WSL (`chat/tui/clipboard.ts`). The timeline's
  // `▎` bars stay on the screen (`unbar`).
  const terminal = new ProcessTerminal();
  const copy = copySelection((data) => terminal.write(data));
  const tui = new Screen(terminal, undefined, undefined, {
    copySelection: (text) => copy(unbar(text)),
  });
  // pi-tui's screen reads keys before ours, and would take the page keys
  // for the timeline while the side view has the keys. Ours route them
  // (#228).
  const keys = getKeybindings();
  keys.setUserBindings({
    ...keys.getUserBindings(),
    "tui.altScreen.pageUp": [],
    "tui.altScreen.pageDown": [],
  });
  /** The status line's parts; `footer` fits them to the width at each
   *  draw. */
  let statusParts = { left: "", hints: [] as string[], right: "" };
  const statusText = new Text("", 1, 0);
  const status: Component = {
    render: (width) => {
      statusText.setText(
        footer(
          width - 2,
          statusParts.left,
          statusParts.hints,
          statusParts.right,
          visibleWidth,
          dim,
        ),
      );
      return statusText.render(width);
    },
    invalidate: () => statusText.invalidate(),
  };
  /** The route that is waiting for a harness (#591), and when it was sent.
   *  One slot: `run`'s busy guard lets one command through at a time. */
  let working: { command: RouteCommand; startedAt: number } | undefined;
  /** The once-a-second redraw (M7-1): an activity row with a busy agent,
   *  a busy agent's sidebar timer in any room while the sidebar is shown
   *  (M7-3), or a harness-start note. */
  const moving = () =>
    working !== undefined ||
    ticks(activity(rooms, view).rows) ||
    busyIn(rooms, view.roomId) ||
    (shown && anyBusy(rooms));
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => {
    if (timer || !moving()) return;
    timer = setInterval(() => {
      if (!moving()) {
        clearInterval(timer);
        timer = undefined;
        tui.requestRender();
      } else if (working) {
        setStatus();
      } else {
        tui.requestRender();
      }
    }, 1000);
  };

  /** The open thread's changed files (M7-3): the last
   *  `GET .../diff?against=base` reply. Only the open thread's block is
   *  read, so only it is kept; the entry goes when the view leaves it. */
  let changeEntry: { key: string; diff: Diff } | undefined;
  const changeKey = (roomId: string, participantId: string) =>
    `${roomId} ${participantId}`;
  /** The open thread's key, or "" in a room timeline. */
  const openChangeKey = () => {
    const id = view.participantId;
    return id ? changeKey(view.roomId, id) : "";
  };

  /** Loads a thread's changed-files block (M7-3): one request, on the
   *  thread's open, after its in-turn file signals settle, and at each turn's
   *  end or exit. A failure, `409 no_diff` included, leaves no block; only the
   *  newest reply for the open thread wins, so two loads cannot land out of
   *  order. */
  let changeSeq = 0;
  const loadChanges = async (roomId: string, participantId: string) => {
    const key = changeKey(roomId, participantId);
    const seq = ++changeSeq;
    try {
      const r = rooms.get(roomId);
      if (!r) return;
      const res = await agentDiff(d, placeOf(r), participantId, "base");
      if (seq !== changeSeq || key !== openChangeKey()) return;
      changeEntry = res.ok
        ? { key, diff: { ...res.body, text: cleanLines(res.body.text) } }
        : undefined;
    } catch {
      // The daemon went away mid-request: no block, as for a refusal.
      if (seq === changeSeq && key === openChangeKey()) changeEntry = undefined;
    }
    tui.requestRender();
  };

  /** At most one in-turn diff request runs; later signals wait for one more. */
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshDue: number | undefined;
  let refreshRunning = false;
  let refreshQueued: { roomId: string; participantId: string } | undefined;
  const cancelRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    refreshDue = undefined;
    refreshQueued = undefined;
  };
  const refreshChanges = async (roomId: string, participantId: string) => {
    if (changeKey(roomId, participantId) !== openChangeKey()) return;
    if (refreshRunning) {
      refreshQueued = { roomId, participantId };
      return;
    }
    refreshRunning = true;
    try {
      await loadChanges(roomId, participantId);
    } finally {
      refreshRunning = false;
      const next = refreshQueued;
      refreshQueued = undefined;
      if (
        next &&
        changeKey(next.roomId, next.participantId) === openChangeKey()
      ) {
        void refreshChanges(next.roomId, next.participantId);
      }
    }
  };
  const refreshChangesSoon = (roomId: string, participantId: string) => {
    if (changeKey(roomId, participantId) !== openChangeKey()) return;
    const now = Date.now();
    if (refreshDue === undefined) refreshDue = now + CHANGE_REFRESH_MAX_MS;
    const due = refreshDue;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(
      () => {
        refreshTimer = undefined;
        refreshDue = undefined;
        void refreshChanges(roomId, participantId);
      },
      Math.max(0, Math.min(CHANGE_REFRESH_MS, due - now)),
    );
  };

  /** The one-line bar under the composer (M6-11a, 4a). Empty until the
   *  room set has something to show; `setWhere` fills it. */
  let whereText = "";
  const whereBar: Component = {
    render: (width) =>
      whereText ? [dim(truncateToWidth(whereText, width, "…", true))] : [],
    invalidate: () => {},
  };
  const editor = new Editor(tui, EDITOR_THEME, { paddingX: 1 });
  // The room or chat asked for, else the first room, else the first chat.
  // A chat opens as its agent's thread: it has no timeline.
  const chatView = (c: ChatDto): View => ({
    roomId: c.id,
    participantId: c.agent.id,
  });
  const asked = chats.find((c) => c.id === selected);
  const land =
    list.find((r) => r.id === selected) ?? (asked ? undefined : list[0]);
  const first = asked ?? chats[0];
  let view: View = { roomId: "" };
  if (land) view = { roomId: land.id };
  else if (first) view = chatView(first);
  let shown = (process.stdout.columns || 80) >= NARROW;
  /** No room or chat open (#664): the welcome screen, with no sidebar. A
   *  room that joins with none open opens, so this means none is left. */
  const welcome = () => !view.roomId;
  /** The columns left of the timeline: the sidebar, its strip or none. */
  const gutter = () => {
    if (welcome()) return 0;
    return shown ? SIDEBAR_WIDTH : 2;
  };
  /** One line about a room that ended, until the next view change. */
  let flash = "";
  /** Takes the ctrl+c tip away once it runs out. */
  let leaving: ReturnType<typeof setTimeout> | undefined;
  /** The `@name ` this screen put in the composer, while it is untouched. */
  let prefill = "";
  /** Typed drafts while another view is open (#355): one per room, and
   *  one per chat. */
  const drafts = new Map<string, string>();
  const draftKey = (v: View) => v.roomId;
  /** The open questions over every room, oldest first (M4-3). The reducers
   *  hold them; the queue keeps their order and the ones put aside. */
  const queue = questionQueue<{ r: Followed; q: Question }>((roomId, id) => {
    const r = rooms.get(roomId);
    const q = r?.state.questions.get(id);
    return r && q ? { r, q } : undefined;
  });
  /** Whether the screen ended, how it ends, and how it sends a command:
   *  set where the screen's own end lives. The pop-up and the question box
   *  call them. */
  let done = false;
  let end = (_code: number, ..._last: string[]) => {};
  let run = (_c: RouteCommand, _roomId?: string) => Promise.resolve(false);
  let changes = (
    _who: { id: string; name: string },
    _against: "head" | "base",
  ) => Promise.resolve(false);
  let forward = (
    _target: { id: string; name: string },
    _from: { id: string; name: string },
  ) => Promise.resolve(false);
  let previewDelete = async () => false;
  /** The daemon went away mid-request: say so, and wait for it, as the
   *  streams do (M6-7d). The set ends the screen if it does not come back.
   *  Answers false, so a typed line goes back to the composer. */
  const gone = (err: unknown) => {
    flash = `! ${NO_DAEMON} (${(err as Error).message})`;
    setStatus();
    return false;
  };
  // A chat is rejoined by its agent's name (M11-15).
  const left = () => {
    const r = rooms.get(view.roomId);
    if (r && isChat(r)) {
      return `left the chat; rejoin with: kapelle chat attach @${chatName(r)}`;
    }
    return view.roomId
      ? `left room ${view.roomId}; rejoin with: kapelle chat attach ${view.roomId}`
      : "left the chat";
  };
  const say = (text: string) => {
    flash = text;
  };
  /** `/logo` (#652): draw it now, then save it in `tui.json`. A failed save
   *  keeps it for this run and says why. */
  const setLogo = async (next: Logo) => {
    logo = next;
    say(`logo: ${next}`);
    setStatus();
    await saveLogo(next).catch((err: Error) => {
      say(`! logo ${next} not saved: ${err.message}`);
      setStatus();
    });
  };
  /** The participants that waited at the bell's last look (M4-4). */
  let waited = new Set<string>();
  let ringing = false;
  let capRinging = false;
  /** Rings once a participant starts to wait, or a cap event arrives after
   *  its room's first `GET /rooms/:id`. After this chunk of lines, as a
   *  question box opens: a replay rings only for what is still open at its
   *  end, and a cap event from that replay stays silent. A chunk that splits
   *  a question from its close still rings: cosmetic. */
  const ring = (capReached = false) => {
    capRinging ||= capReached;
    if (ringing) return;
    ringing = true;
    setImmediate(() => {
      ringing = false;
      const b = bell(waited, waiting(rooms));
      waited = b.keys;
      if ((b.ring || capRinging) && !done) process.stdout.write("\x07");
      capRinging = false;
    });
  };

  // The parts of the screen (M4-12). A part calls back through an arrow,
  // as what it calls is set further down.
  let closeRail = () => {};
  let syncRail = () => {};
  const {
    transcript,
    scroll,
    warn,
    draw,
    redraw,
    jump,
    model: transcriptModel,
  } = transcriptParts({
    tui,
    rooms,
    view: () => view,
    setStatus: () => setStatus(),
    viewportRows: () => sidebarRows(),
    me: () => d.person,
    logo: () => logo,
  });
  const side = paneParts({
    tui,
    editor,
    setStatus: () => setStatus(),
    gutter,
    height: () => sidebarRows(),
    released: () => offer(),
    changed: () => closeRail(),
    mouse: () => closeRail(),
  });
  /** Puts a diff in the side pane (M4-6), with the keys that switch
   *  `against` and reload it. `at` jumps to a file's header line (M7-3).
   *  `body.text` must already be `cleanLines`d (#229). */
  const showDiff = (
    who: { id: string; name: string },
    against: "head" | "base",
    body: Diff,
    at?: number,
  ) => {
    const other = against === "head" ? "base" : "head";
    side.fill(
      {
        title: `${who.name} · ${against === "head" ? "uncommitted" : "whole branch"}`,
        diff: body,
        keys: [
          {
            key: "b",
            hint: `b ${other === "head" ? "uncommitted" : "whole branch"}`,
            run: () => void changes(who, other).catch(gone),
          },
          {
            key: "r",
            hint: "r reload",
            run: () => void changes(who, against).catch(gone),
          },
        ],
      },
      at,
    );
  };
  const box = panelParts({
    d,
    fresh: set.fresh,
    tui,
    editor,
    queue,
    rooms,
    view: () => view,
    gutter,
    say,
    setStatus: () => setStatus(),
    offer: () => offer(),
    question: (id) => question(id),
    changes: (who) => void changes(who, "head").catch(gone),
    forward: (target, from) => void forward(target, from).catch(gone),
    deleteRoom: () => void previewDelete().catch(gone),
    open: (next) => open(next),
    run: (c) => run(c),
    end: (code, ...last) => end(code, ...last),
    left,
  });
  const {
    hidePanel,
    menu,
    showHelp,
    newForm,
    addForm,
    chatForm,
    loopForm,
    askToAdd,
  } = box;
  const { question, offer, syncBox } = questionParts({
    d,
    fresh: set.fresh,
    queue,
    editor,
    box,
    side,
    setStatus: () => setStatus(),
    say,
    done: () => done,
    prefill: () => prefill,
  });
  const attention = bannerPart({
    rooms,
    view: () => view,
    open: (next) => open(next),
    question: (id) => question(id),
  });
  /** The rows the sidebar really has (M7-3): the terminal, less the parts
   *  under the row — the banner, asked for its drawn height; the Spacer(1)
   *  and the one-line status (the `2`); the editor; and the where bar. The
   *  two `render` calls must stay side-effect-free: this runs inside the
   *  sidebar's and the transcript's render. */
  const sidebarRows = () => {
    const width = process.stdout.columns || 80;
    const rows = process.stdout.rows || 24;
    const banner = attention.render(width).length;
    const editorRows = editor.render(width).length;
    return Math.max(1, rows - banner - 2 - editorRows - (whereText ? 1 : 0));
  };
  const rail = railParts({
    tui,
    scroll,
    model: transcriptModel,
    viewportRows: sidebarRows,
    jump,
    text: (entry) => {
      const r = rooms.get(view.roomId);
      return r ? historyRow(r.state, entry, d.person) : "";
    },
  });
  closeRail = rail.close;
  syncRail = rail.sync;

  const { sidebar, strip } = sidebarParts({
    rooms,
    view: () => view,
    toggle: () => toggle(),
    open: (next) => open(next),
    height: sidebarRows,
    logo: () => logo,
    changes: () =>
      changeEntry?.key === openChangeKey() ? changeEntry.diff : undefined,
    openFile: (f) => {
      const id = view.participantId;
      const r = id ? rooms.get(view.roomId) : undefined;
      const entry = changeEntry;
      if (!id || !r || !entry || entry.key !== openChangeKey()) return;
      showDiff({ id, name: nameOf(r.state, id) }, "base", entry.diff, f.line);
    },
  });

  const layout = screenLayout({
    sidebar,
    strip,
    timeline: scroll,
    rail: rail.rail,
    pane: side.pane,
    banner: attention,
    status,
    editor,
    whereBar,
    sidebarShown: () => shown && !welcome(),
    stripShown: () => !shown && !welcome(),
    timelineShown: () => !side.shown || side.wide(),
    railShown: () => (!side.shown || side.wide()) && rail.shown(),
    paneShown: () => side.shown,
    paneColumns: () => side.columns(),
  });
  // The root sees a move or wheel no part took. Returning undefined leaves a
  // click to the layout dispatcher and a wheel to pi-tui's primary scroll;
  // calling Container.handleMouse again would dispatch the event twice.
  layout.root.handleMouse = (event) => {
    if (event.type === "move" || event.type === "wheel") rail.miss(event);
    return undefined;
  };
  const placeSide = () => {
    closeRail();
    layout.placeSide();
    tui.requestRender();
  };
  process.stdout.on("resize", placeSide);
  tui.setLayoutRoot(layout.root);
  tui.setFocus(editor);

  // `@name` completion (M4-4): typing a leading `@`, or Tab after it, lists
  // the view's room's participants. Only a leading mention: `targetOf`
  // reads no other.
  editor.setAutocompleteProvider({
    triggerCharacters: ["@"],
    getSuggestions: async (lines, line, col) => {
      const r = rooms.get(view.roomId);
      const before = line === 0 ? (lines[0] ?? "").slice(0, col) : "";
      const roster = r ? rosterOf(r.state, listedOf(r)) : [];
      const names = mentionsFor(before, roster);
      if (!names?.length) return null;
      return {
        prefix: before.trimStart(),
        items: names.map((p) => ({
          value: p.name,
          label: `@${p.name}`,
          ...(p.role && { description: p.role }),
        })),
      };
    },
    applyCompletion: (lines, _line, col, item, prefix) => {
      const first = lines[0] ?? "";
      const head = `${first.slice(0, col - prefix.length)}@${item.value} `;
      return {
        lines: [head + first.slice(col).trimStart(), ...lines.slice(1)],
        cursorLine: 0,
        cursorCol: head.length,
      };
    },
  });

  const setWhere = () => {
    const r = rooms.get(view.roomId);
    whereText = r ? where(view, { cwd: cwdOf(r), agents: agentsOf(r) }) : "";
  };

  const setStatus = () => {
    setWhere();
    const r = rooms.get(view.roomId);
    const parts: string[] = [];
    let right: string[] = [];
    if (r) {
      const roster = rosterOf(r.state, listedOf(r));
      const t =
        roster.length > 0
          ? targetOf(editor.getText(), roster)
          : { error: NO_AGENTS };
      if ("id" in t) {
        const p = r.state.participants.get(t.id);
        // The model and level in use (M9-5, M9-9) are in the room's reply,
        // read again after a join, a turn or a revive, and after either
        // changes.
        const dto = agentsOf(r)?.find((q) => q.id === t.id);
        parts.push(
          `${bold(`→ ${nameOf(r.state, t.id)}`)}${p ? ` ${dim(statusTarget(p.mode, dto?.model, dto?.thoughtLevel))}` : ""}`,
        );
        right = usageText(p?.usage);
      } else parts.push(yellow(`! ${t.error}`));
    }
    const asked = queue.open().length;
    // The question in the box or in the pane is not one that waits.
    if (asked && !queue.asking && !(side.focused && side.content?.question)) {
      parts.push(
        magenta(`? ${asked} question${asked > 1 ? "s" : ""} · ctrl+o`),
      );
    }
    // The tip on screen is the arm: keep it visible even while a command
    // waits, or a second ctrl+c exits with no warning.
    if (flash === AGAIN) {
      parts.push(flash);
    } else if (working) {
      const note = workingText(working.command, Date.now() - working.startedAt);
      if (note) parts.push(note);
    } else if (flash) {
      parts.push(flash.startsWith("!") ? yellow(flash) : flash);
    }
    if (!shown) {
      const marked = attentionCounts(rooms);
      if (marked.rooms) {
        parts.push(`● ${marked.rooms} room${marked.rooms > 1 ? "s" : ""}`);
      }
      if (marked.chats) {
        parts.push(`● ${marked.chats} chat${marked.chats > 1 ? "s" : ""}`);
      }
    }
    // A pop-up takes the row keys and turns ctrl+o into close: name the
    // keys that work there instead.
    let hints: string[];
    if (box.panel) hints = ["esc back", "ctrl+o close"];
    else if (shellShown()) hints = ["ctrl+] keys back"];
    else if (side.focused)
      hints = ["esc keys back", "ctrl+] type", "ctrl+x hide"];
    else if (side.shown)
      hints = ["enter to send", "ctrl+] view", "ctrl+x hide", "ctrl+o menu"];
    else
      hints = [
        "enter to send",
        "ctrl+o menu",
        "alt+↑↓ rows",
        "ctrl+t rooms",
        "ctrl+x view",
      ];
    statusParts = {
      left: parts.join(dim(" · ")),
      hints,
      right: right.map(dim).join(dim(" · ")),
    };
    syncRail();
    tick();
    tui.requestRender();
  };
  const toggle = () => {
    closeRail();
    shown = !shown;
    placeSide();
    setStatus();
  };

  /** The person's shell (M4-13): one per chat, until it exits. */
  let shell: Shell | undefined;
  /** The shell has the keys: shown, focused and still running. */
  const shellShown = () => {
    const c = side.content;
    if (!side.focused || !c || !("shell" in c)) return false;
    return c.shell.ended === undefined;
  };
  /** Shows the shell in the side pane, and starts it in the open room's
   *  `cwd` first when there is none, or the last one exited. On Windows it
   *  answers in the status line and starts nothing (M13 D1). */
  const term = () => {
    const refused = shellRefusal();
    if (refused) {
      flash = `! ${refused}`;
      setStatus();
      return;
    }
    if (!shell || shell.ended !== undefined) {
      const r = rooms.get(view.roomId);
      if (!r) {
        flash = "! no room: ctrl+o → new room";
        setStatus();
        return;
      }
      const started = startShell(
        cwdOf(r),
        { cols: side.columns() - 2, rows: sidebarRows() - 2 },
        () => {
          // Output off screen asks for no frame: each one redraws the whole
          // screen, 28-42% of a core for 100 lines a second (measured
          // 2026-10-13). The pane reads the screen when it is shown again.
          const c = side.content;
          if (side.shown && c && "shell" in c && c.shell === started) {
            tui.requestRender();
          }
        },
        (how) => {
          // A clean `exit` hides the view, as a terminal closes. Any other
          // end keeps the screen to read why, and the keys go back to the
          // composer.
          const c = side.content;
          if (c && "shell" in c && c.shell === started) {
            if (how === "exited (code 0)") side.toggle(false);
            else side.focus(false);
          }
          setStatus();
        },
      );
      shell = started;
    }
    side.fill({ title: `shell · ${shell.cwd}`, shell, keys: [] });
  };

  /** The messages the view shows in its history, oldest first: `messages`
   *  in `chat/view.ts` says which ones (#362). */
  // ponytail: in a thread this walks the timeline twice on each frame while
  // the list shows — once for `thread`, once for `messages` — so that
  // `messages` stays the one place the history's rule lives. Keep the list
  // per view if a long room makes it lag.
  const sent = () => {
    const r = rooms.get(view.roomId);
    if (!r) return [];
    const id = view.participantId;
    const all = id ? thread(r.state, id) : r.state.timeline;
    return messages(all).map((e) => ({ r, e }));
  };
  /** The history list (M4-4, `ctrl+r`): the messages in the view, one row
   *  each, in the side view. A row names both ends, so an order reads
   *  `po → ana`, another person's `bob → ana` and the person's own
   *  `you → ana` (#362, M11-9). A pick
   *  scrolls the transcript to it; on a narrow screen the view hides first,
   *  so the transcript shows. It follows the view, and grows as messages
   *  are sent. */
  const history = () => {
    closeRail();
    return side.fill({
      title: "history",
      list: {
        rows: () => sent().map(({ r, e }) => historyRow(r.state, e, d.person)),
        pick: (at) => {
          const s = sent()[at];
          if (!s) return;
          if (!side.wide()) side.toggle(false);
          jump(s.e);
        },
        empty: "no messages in this view yet",
      },
      keys: [],
    });
  };

  /** Sets what `chat/view.ts` decided the composer holds. The pre-fill
   *  first: `setText` calls `onChange` at once. */
  const compose = (c: Composer) => {
    prefill = c.prefill;
    if (c.text !== undefined) editor.setText(c.text);
  };
  /** pi-tui's `setText` keeps the old text as an undo step. At a room
   *  boundary that step would bring another room's draft back (#355). */
  const clearComposerUndo = () => {
    // SAFETY: pi-tui 1.1.0 has no public undo clear; its Editor undoStack
    // is an ordinary UndoStack field, whose clear method is public. A
    // release that moves it must not throw here: the undo step comes back,
    // and the PTY test in `tests/chat-tui-nav.test.ts` fails at the bump.
    (
      editor as unknown as { undoStack?: { clear?(): void } }
    ).undoStack?.clear?.();
  };

  const open = (asked: View) => {
    const next = viewable(rooms, asked);
    closeRail();
    cancelRefresh();
    // A pop-up belongs to the view it opened on.
    if (box.panel) hidePanel();
    const from = view;
    const fromKey = draftKey(from);
    const nextKey = draftKey(next);
    view = next;
    // The welcome screen started or ended, so the sidebar came or went: the
    // side view takes its width again (#664).
    if (!from.roomId !== !next.roomId) placeSide();
    flash = "";
    // A thread shows the files its agent changed (M7-3).
    if (next.participantId) void loadChanges(next.roomId, next.participantId);
    const r = rooms.get(next.roomId);
    const changingView = nextKey !== fromKey;
    // A large paste is a marker in `getText`, and its content lives in the
    // editor. A draft leaves the editor, so save the content it stands for.
    const text = changingView ? editor.getExpandedText() : editor.getText();
    if (!changingView) compose(opened(r?.state, next, text, prefill));
    else {
      // A draft stays in its room, or in its chat (#355).
      const c = moved(r?.state, next, { text, prefill }, drafts.get(nextKey));
      // With no view open, `fromKey` is "": not a draft slot.
      if (fromKey) {
        if (c.left) drafts.set(fromKey, c.left);
        else drafts.delete(fromKey);
      }
      compose(c);
      clearComposerUndo();
    }
    // The person looks at the view: its lines are seen.
    if (r) for (const id of seenIn(r.state, next)) seen(r.state, id);
    redraw();
  };

  const onLine = (
    roomId: string,
    participantId: string,
    line: RoomEventLine | ChatEventLine,
    e?: Entry,
  ) => {
    const r = rooms.get(roomId);
    if (!r || quiet(r.state, participantId, line)) return;
    const u = line.update;
    const kind = u.sessionUpdate;
    const attached = attachedAt.get(roomId);
    if (kind === "_client_turn_cap_reached" && attached === undefined) {
      const pending = pendingCaps.get(roomId) ?? [];
      pending.push(line);
      pendingCaps.set(roomId, pending);
    }
    // A cap event from the initial replay is history: ring only for one
    // that arrived after the room's first `GET /rooms/:id` answered. An
    // earlier one waits for that answer above. The call stays for every
    // line: `ring` defers the question bell to the end of the chunk.
    ring(
      kind === "_client_turn_cap_reached" &&
        attached !== undefined &&
        line.seq > attached,
    );
    // After this chunk of lines: a replay can close a question in a later
    // line, and its box should not flash open first. A chunk that splits
    // the two lines still flashes it, then closes it: cosmetic.
    if (kind === "_client_permission_queued") {
      queue.add(u.id, roomId);
      setImmediate(offer);
    }
    // Closed elsewhere: another client, the timer, a cancel or a mode change.
    if (
      kind === "_client_permission_answered" &&
      queue.asking === u.id &&
      e?.type === "permission"
    ) {
      hidePanel();
      flash = `${nameOf(r.state, e.participantId)}'s question closed: ${e.allow ? "allowed" : "denied"} (${e.reason})`;
      offer();
    }
    // The question the side view shows closed: its diff stays, and says how.
    if (kind === "_client_permission_answered" && e?.type === "permission") {
      side.closed(u.id, `${e.allow ? "allowed" : "denied"} (${e.reason})`);
    }
    // A question came or closed behind the box.
    syncBox();
    // The open thread's participant left the roster: back to the room's
    // timeline.
    const back =
      kind === "_client_participant_removed"
        ? participantLeft(view, roomId, participantId)
        : undefined;
    if (back) {
      // Our own remove may have set the status line already.
      const keep = flash;
      open(back);
      flash = keep;
      setStatus();
      return;
    }
    const openThread =
      roomId === view.roomId && participantId === view.participantId;
    if (openThread) {
      if (u.sessionUpdate === "_client_wrote_file") {
        refreshChangesSoon(roomId, participantId);
      } else if (
        (u.sessionUpdate === "tool_call" ||
          u.sessionUpdate === "tool_call_update") &&
        (u.status === "completed" || u.status === "failed") &&
        touchesFiles(r.state, participantId, u.toolCallId)
      ) {
        // The reducer kept the call's facts, also from before the thread
        // opened.
        refreshChangesSoon(roomId, participantId);
      }
    }
    const onScreen = shows(view, roomId, participantId);
    if (onScreen) seen(r.state, participantId);
    // A thread also shows the messages its participant sent. Their line
    // names the recipient, so `shows` alone misses them (#362). The room
    // still has to be the open one: a participant id is unique within one
    // room only (`core/ids.ts`), which is why `shows` checks it too.
    if (
      e &&
      (onScreen ||
        (roomId === view.roomId &&
          view.participantId &&
          inThread(e, view.participantId)))
    ) {
      draw(r.state, e);
    }
    // The open thread's files reload when its turn ends (M7-3). An exit
    // ends the work too, and R46 is why its files matter. Either replaces a
    // refresh still waiting on its debounce.
    if (
      e &&
      e.participantId === view.participantId &&
      roomId === view.roomId &&
      (e.type === "turn_ended" || e.type === "exited")
    ) {
      cancelRefresh();
      void loadChanges(roomId, e.participantId);
    }
    // A rename moves an untouched thread pre-fill to the new name.
    const c = renamed(r.state, roomId, view, editor.getText(), prefill);
    if (c) compose(c);
    // A roster line can rename the target, and any line can change the
    // hidden-sidebar count of waiting rooms and chats.
    setStatus();
  };

  /** A stream ended and the screen goes on. With no room or chat left it
   *  stays, so the person can open one (M4-5). */
  const onClosed = (id: string, ended: Ended, r?: Followed) => {
    const gone =
      ended.kind === "dismissed" ||
      ended.kind === "deleted" ||
      ended.kind === "removed";
    if (gone) syncBox();
    const label = r ? labelOf(r) : id;
    const next = gone ? dismissed(rooms, view, id) : undefined;
    if (next) open(next);
    // A removed chat's or deleted room's draft has no view to come back
    // to. After `open`, which saves the draft of the view it leaves.
    if (gone) drafts.delete(id);
    if (ended.kind === "dismissed") flash = `${label} was dismissed`;
    else if (ended.kind === "deleted") flash = `${label} was deleted`;
    else if (ended.kind === "removed") flash = `${label} was removed`;
    else flash = r ? endedLineOf(ended, r) : endedLine(ended, id);
    setStatus();
  };

  return new Promise((finish) => {
    // With `scrollback: "full"` the transcript is printed to the normal
    // screen on exit, so the conversation stays in scrollback. Not by
    // `tui.stop()`'s own reprint: that pads every line to the full width, and
    // a terminal that wraps at the last column at once (Windows ConPTY, some
    // multiplexers) then shows an empty line after each one. It would also
    // copy the status line and the editor. So only the transcript is
    // printed, with the padding cut. The default, `"hint"` (#670), prints
    // only `last`: the exit line and any error. `attach` replays the rest.
    end = (code: number, ...last: string[]) => {
      if (done) return;
      done = true;
      closeRail();
      set.stop();
      shell?.kill();
      clearInterval(timer);
      clearTimeout(leaving);
      cancelRefresh();
      // The screen is going: a later throw gets Node's default again, a
      // stack and a non-zero exit, instead of being swallowed here.
      process.off("uncaughtException", crash);
      process.stdout.off("resize", placeSide);
      process.off("unhandledRejection", crash);
      const lines = exitLines(
        scrollback,
        process.stdout.columns || 80,
        (width) => transcript.render(width, true),
      );
      tui.stop({ preserveScreen: true });
      for (const line of lines) console.log(unpad(line));
      for (const line of last) console.log(line);
      finish(code);
    };

    quit = (why) => {
      if (why.kind === "gone") {
        const settled = daemonGoneEnd(why, d);
        end(settled.code, ...settled.lines);
        return;
      }
      const { roomId, ended, err } = why;
      const settled = lostRoomEnd(roomId, ended, err, rooms.get(roomId), d);
      end(settled.code, ...settled.lines);
    };

    tui.addInputListener((data) => {
      // A terminal with the kitty keyboard protocol also sends each key's
      // release, and `matchesKey` matches it. pi-tui drops it before the
      // focused component; drop it here too, or a key acts twice.
      if (isKeyRelease(data)) return undefined;
      // The shell gets every key but ctrl+], ctrl+c and Esc included.
      if (shellShown() && !box.panel) {
        if (matchesKey(data, Key.ctrl("]"))) side.focus(false);
        else side.key(data);
        return { consume: true };
      }
      // ctrl+c twice exits, as in Claude Code: one stray press does not
      // close the screen. The first one only says so, for a short time.
      // The tip on screen is the arm: whatever replaces it disarms too.
      if (matchesKey(data, Key.ctrl("c"))) {
        clearTimeout(leaving);
        if (flash === AGAIN) {
          end(0, left());
          return { consume: true };
        }
        const keep = flash;
        flash = AGAIN;
        setStatus();
        leaving = setTimeout(() => {
          if (flash !== AGAIN) return;
          flash = keep;
          setStatus();
        }, AGAIN_MS);
        return { consume: true };
      }
      if (matchesKey(data, Key.ctrl("o"))) {
        if (box.panel) hidePanel();
        else {
          // The menu has the keys, and the composer after it.
          side.focus(false);
          menu();
        }
        return { consume: true };
      }
      if (matchesKey(data, Key.ctrl("t"))) {
        if (!welcome()) toggle();
        return { consume: true };
      }
      // A pop-up keeps every key: switching rows would close it and drop
      // what was typed. Esc first. Both sets are one job: `alt+↑↓` is the
      // easy one, `ctrl+p/n` works where a terminal sends no alt+arrow.
      if (box.panel) return undefined;
      // The side view (decided 2026-10-05): ctrl+x shows and hides it, and
      // ctrl+] moves the keys between it and the composer.
      if (matchesKey(data, Key.ctrl("x"))) {
        closeRail();
        side.toggle();
        return { consume: true };
      }
      if (matchesKey(data, Key.ctrl("r"))) {
        history();
        return { consume: true };
      }
      if (side.shown && matchesKey(data, Key.ctrl("]"))) {
        side.focus(!side.focused);
        return { consume: true };
      }
      if (side.focused) {
        side.key(data);
        return { consume: true };
      }
      // The page keys scroll what is drawn where the timeline goes. A page
      // keeps 4 lines, as pi-tui's did; the side view's keeps 1, as it did
      // since #204. `scrollBy` stops following above the end and follows
      // again at it, as pi-tui's page keys did.
      let page = 0;
      if (matchesKey(data, Key.pageUp)) page = -1;
      else if (matchesKey(data, Key.pageDown)) page = 1;
      if (page) {
        closeRail();
        // A shell that does not have the keys scrolls its history: the key
        // is not for the program in it.
        const c = side.content;
        if (side.shown && !side.wide() && c && "shell" in c) {
          c.shell.scroll(page * Math.max(1, sidebarRows() - 3));
        } else if (side.shown && !side.wide()) side.key(data);
        else scroll.scrollBy(page * Math.max(1, scroll.viewportHeight - 4));
        tui.requestRender();
        return { consume: true };
      }
      const down =
        matchesKey(data, Key.alt("down")) || matchesKey(data, Key.ctrl("n"));
      const up =
        matchesKey(data, Key.alt("up")) || matchesKey(data, Key.ctrl("p"));
      if (!down && !up) return undefined;
      const next = step(rooms, view, down);
      if (next) open(next);
      return { consume: true };
    });

    editor.onChange = (text) => {
      // In a thread, an empty composer refills with `@name `. The editor
      // has already cleared its state when it reports "".
      const c = edited(rooms.get(view.roomId)?.state, view, text, prefill);
      compose(c);
      // A text set above came back through this handler, which set the
      // status line then.
      if (c.text === undefined) setStatus();
      // A question that came while the person typed opens once the text is
      // sent or deleted.
      offer();
    };
    // pi-tui calls this and drops the promise, so a throw (the daemon gone
    // mid-request) must be caught here, or it crashes on the alt screen.
    editor.onSubmit = (text) => {
      submit(text).catch(gone);
    };
    const submit = async (text: string) => {
      if (!text.trim()) return;
      flash = "";
      const r = rooms.get(view.roomId);
      const roster = r ? rosterOf(r.state, listedOf(r)) : [];
      /** Refused before any request: give the text back to fix. The editor
       *  trims what it submits, so a bare mention gets its space back, or
       *  the next letter would join the name (`@bobx`). In a thread the
       *  pre-fill put back on the clear is already this. */
      const giveBack = () => {
        const bare = "id" in targetOf(text, roster);
        const back = bare ? `${text} ` : text;
        if (editor.getText() !== back) editor.setText(back);
      };
      const agent = r && isChat(r) ? roster[0] : undefined;
      const c = agent
        ? parseChatLine(text, agent, d.fromClient)
        : parseLine(text, roster, d.fromClient);
      if ("error" in c) {
        flash = `! ${c.error}`;
        setStatus();
        return giveBack();
      }
      if (c.verb === "exit") return end(0, left());
      if (c.verb === "help") return showHelp();
      if (c.verb === "setup") {
        editor.addToHistory(text);
        return c.done ? box.setupDone() : box.showSetup();
      }
      if (c.verb === "logo") {
        editor.addToHistory(text);
        if (c.name) return setLogo(c.name);
        return box.pickLogo(logo, (next) => void setLogo(next));
      }
      // Typed again to show the shell: ↑ brings it back (ctrl+p steps rows).
      if (c.verb === "term") {
        editor.addToHistory(text);
        return term();
      }
      if (c.verb === "form") {
        switch (c.form) {
          case "new":
            return newForm();
          case "add":
            return addForm();
          case "chat":
            return chatForm();
          case "loop":
            return loopForm();
          case "config":
            return void box.configForm().catch(gone);
          default: {
            const unknown: never = c.form;
            return unknown;
          }
        }
      }
      if (c.verb === "delete") {
        editor.addToHistory(text);
        if (!(await previewDelete().catch(gone))) giveBack();
        return;
      }
      if (c.verb === "ff") {
        editor.addToHistory(text);
        if (!(await forward(c, c.from).catch(gone))) giveBack();
        return;
      }
      if (c.verb === "diff") {
        editor.addToHistory(text);
        if (!(await changes(c, c.against).catch(gone))) giveBack();
        return;
      }
      if (c.verb === "models") {
        editor.addToHistory(text);
        return box.pickModel({ id: c.id, name: c.name });
      }
      if (c.verb === "levels") {
        editor.addToHistory(text);
        return box.pickLevel({ id: c.id, name: c.name });
      }
      if (c.verb !== "message") {
        editor.addToHistory(text);
        if (!(await run(c))) giveBack();
        return;
      }
      if (!r) {
        flash = "! no room: ctrl+o → new room";
        setStatus();
        return giveBack();
      }
      if (roster.length === 0) {
        warn(`! ${NO_AGENTS}`);
        return giveBack();
      }
      const t = c.target;
      if ("error" in t) {
        warn(`! ${t.error}`);
        return giveBack();
      }
      editor.addToHistory(text);
      await set.fresh();
      let res: Awaited<ReturnType<typeof call<MessageAccepted>>>;
      try {
        res = await call<MessageAccepted>(
          d,
          `${agentPath(placeOf(r), t.id)}/messages`,
          { method: "POST", body: { text: t.text } },
        );
      } catch {
        // A restart: the screen waits for the daemon (M6-7d).
        warn(`! ${NO_DAEMON}`);
        return giveBack();
      }
      if (!res.ok) warn(`! ${res.error.message}`);
    };

    /**
     * What an agent changed, in the side pane (M4-6): what is not committed,
     * or the whole branch. `b` switches and `r` asks again; a refusal, such
     * as no branch, goes to the status line and leaves the pane as it was.
     * Answers whether the view was filled.
     */
    changes = async (
      who: { id: string; name: string },
      against: "head" | "base",
    ) => {
      await set.fresh();
      const r = rooms.get(view.roomId);
      const res = await agentDiff(
        d,
        r ? placeOf(r) : { roomId: view.roomId },
        who.id,
        against,
      );
      if (!res.ok) {
        flash = `! ${res.error.message}`;
        setStatus();
        return false;
      }
      showDiff(who, against, {
        ...res.body,
        text: cleanLines(res.body.text),
      });
      // A menu close can open a waiting question: that box keeps the keys,
      // and the view lets go of them, so the composer gets them after it.
      if (box.panel) {
        side.focus(false);
        box.focusPanel();
      }
      return true;
    };

    /**
     * Sends a command from the composer or the pop-up. A refusal stays in
     * the open pop-up, with its values, or goes to the status line; a
     * success closes the pop-up and says so on the status line. The
     * transcript is never written. Answers whether it went through. One
     * at a time: a second Enter on a form would send it again.
     */
    /** A delete route that no longer knows the room has already finished it. */
    const dropMissingRoom = (id: string, code: string | undefined) => {
      if (code !== "room_not_found") return false;
      if (box.panel) hidePanel();
      set.drop(id);
      const next = dismissed(rooms, view, id);
      if (next) open(next);
      drafts.delete(id);
      flash = "the room was deleted";
      setStatus();
      return true;
    };
    let busy = false;
    run = async (c: RouteCommand, roomId?: string): Promise<boolean> => {
      if (busy) {
        const wait = "wait: the last command is still running";
        if (box.panel) {
          box.panel.error = wait;
          tui.requestRender();
        } else {
          flash = `! ${wait}`;
          setStatus();
        }
        return false;
      }
      busy = true;
      try {
        return await send(c, roomId);
      } finally {
        busy = false;
      }
    };
    const send = async (c: RouteCommand, target?: string): Promise<boolean> => {
      // A sidebar click or arrow key can move the view while a dismiss or
      // delete waits. Every step of this command stays on the room or chat
      // it began in (#352 review).
      const roomId = target ?? view.roomId;
      const here = rooms.get(roomId);
      if (c.verb === "dismiss") {
        flash = `dismissing ${here ? labelOf(here) : roomId}: stopping its harnesses…`;
        setStatus();
      }
      if (c.verb === "delete" && roomId) set.retain(roomId);
      if (startsHarness(c)) {
        flash = "";
        working = { command: c, startedAt: Date.now() };
        setStatus();
      }
      let out: Awaited<ReturnType<typeof runCommand>>;
      try {
        await set.fresh();
        out =
          here && isChat(here)
            ? await runChatCommand(d, roomId, c)
            : await runCommand(d, roomId || undefined, c);
      } catch {
        // A restart: the screen waits for the daemon (M6-7d).
        working = undefined;
        flash = `! ${NO_DAEMON}`;
        setStatus();
        return false;
      } finally {
        if (working) {
          working = undefined;
          setStatus();
        }
      }
      if (!out.ok) {
        const folder = commandFolder(c);
        if (out.code === "repo_not_added" && folder) {
          askToAdd(folder, () => run(c));
          return true;
        }
        if (c.verb === "delete" && roomId) {
          if (dropMissingRoom(roomId, out.code)) return true;
          const status =
            out.room?.status ??
            (here && !isChat(here) ? here.entry.status : undefined);
          set.retain(roomId, status === "dismissed");
        }
        const text =
          c.verb === "delete" && out.code === "uncommitted_work"
            ? `! ${out.message}; commit or remove them, then type /delete again`
            : `! ${out.message}`;
        if (box.panel) {
          box.panel.error = text.slice(2);
          tui.requestRender();
        } else {
          flash = text;
          setStatus();
        }
        return false;
      }
      if (box.panel) hidePanel();
      if (c.verb === "delete") {
        set.drop(roomId);
        const next = dismissed(rooms, view, roomId);
        if (next) open(next);
        // `open` saves the draft of the room it leaves; a deleted room has
        // nowhere to return to.
        drafts.delete(roomId);
        flash = out.line;
        setStatus();
        return true;
      }
      if (c.verb === "title" && out.room?.title) {
        set.retitle(out.room.id, out.room.title);
      }
      if ((c.verb === "new" || c.verb === "loop") && out.room) {
        const { id, cwd, title, status, updatedAt, participants } = out.room;
        set.add({
          id,
          cwd,
          title,
          status,
          updatedAt,
          participants: participants.map((p) => ({
            id: p.id,
            name: p.name,
            role: p.role,
            status: p.status,
          })),
        });
        open({ roomId: id });
      }
      if (c.verb === "chat" && out.chat) {
        set.addChat(out.chat);
        open(chatView(out.chat));
      }
      // A dismiss ends the room's stream, and `closed` says so.
      if (c.verb !== "dismiss") flash = out.line;
      setStatus();
      return true;
    };

    /** Shows what `/delete` would remove in the side pane, and confirms on
     *  Enter (#352). Answers whether the request was handled: the pane was
     *  filled, or the room was already gone. */
    previewDelete = async () => {
      const id = view.roomId;
      if (!id) {
        flash = "! no room: ctrl+o → new room";
        setStatus();
        return false;
      }
      await set.fresh();
      const res = await deletePreview(d, id);
      if (!res.ok) {
        if (dropMissingRoom(id, res.error.code)) return true;
        flash = `! ${res.error.message}`;
        setStatus();
        return false;
      }
      const n = res.body.branches.length;
      const r = rooms.get(id);
      side.fill({
        title: `${r ? labelOf(r) : id} · delete · ${n} branch${n === 1 ? "" : "es"}`,
        text: deletePreviewLines(res.body),
        keys: [
          {
            key: "enter",
            hint: "enter delete room",
            run: () =>
              // A refusal must give the composer its keys back: the retry
              // is a typed `/delete` again.
              void run({ verb: "delete" }, id)
                .then(() => side.toggle(false))
                .catch(gone),
          },
        ],
      });
      setStatus();
      return true;
    };

    /** Shows what a fast-forward would bring in the side pane, and confirms
     *  the move on Enter (M6-11a, 3b). Answers whether the pane was filled. */
    forward = async (target, from) => {
      const roomId = view.roomId;
      await set.fresh();
      const res = await agentForwardDiff(d, roomId, target.id, from.id);
      if (!res.ok) {
        flash = `! ${res.error.message}`;
        setStatus();
        return false;
      }
      side.fill({
        title: `${target.name} ← ${from.name} · fast-forward`,
        diff: { ...res.body, text: cleanLines(res.body.text) },
        keys: [
          {
            key: "enter",
            hint: `enter fast-forward ${target.name}`,
            run: () =>
              void run(
                {
                  verb: "forward",
                  id: target.id,
                  name: target.name,
                  fromId: from.id,
                  fromName: from.name,
                },
                roomId,
              )
                .then((ok) => {
                  if (ok) side.toggle(false);
                })
                .catch(gone),
          },
        ],
      });
      setStatus();
      return true;
    };

    // pi-tui draws off our call stack, so a bug in it is an uncaught throw
    // that would end the process on the alternate screen. Leave the screen
    // first: M1c-7 needs its worst failure to stay cosmetic.
    const crash = (err: unknown) =>
      end(
        1,
        `! the chat screen failed: ${err instanceof Error ? err.message : String(err)}`,
        left(),
      );
    process.on("uncaughtException", crash);
    process.on("unhandledRejection", crash);
    try {
      tui.start();
    } catch (err) {
      crash(err);
      return;
    }
    if (selected && list.find((r) => r.id === selected)?.status === "dismissed")
      set.retain(selected);
    set.start(list, chats);
    open(view);
    // The shell or a diff in the side view keeps the keys (M9-3).
    void box.atStart(() => side.shown, setup).catch(gone);
  });
}

export { chatTui, exitLines };
