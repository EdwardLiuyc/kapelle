/**
 * `chat/tui/panel.ts` — the full-screen chat's pop-up (M4-12).
 *
 * The box at the centre of the timeline (M4-5) and what it shows: the
 * ctrl+o menu, a pick list, a text box, the help, the setup list (M9-3),
 * the logo list with its preview (#652), and the forms for a new room, an
 * added agent, a loop (M9-5d) and the project config (M10-5).
 * It owns the open pop-up. Esc goes back one level, and a first-level menu
 * closes it. A command it sends goes through the
 * screen's `run`; the question box is `chat/tui/question.ts`.
 *
 * Typed letters filter a pick list (M7-5). Each menu row shows its slash
 * command on the right, and the menu has an `open` row for each room and
 * agent, because the sidebar can be hidden.
 *
 * The forms' harness row lists `–`, the measured agents the daemon found
 * ready (#367), and `command…`; with no harness states it falls back to a
 * typed agent id. Their model rows follow the chosen harness or command.
 * Each harnesses reply replaces both: the one at start, each `/setup` find
 * and each install. A reply older than the last one used is dropped.
 *
 * Enter on a form's row shows only that row's text box or pick list, so the
 * title names the row while it is open: `new room › name` (#641). An agent's
 * folder row shows the effective folder (`/add`) or `–` for a scratch folder
 * (`/chat`), with a hint while the open box is empty (#650).
 *
 * The box has a thick border, yellow for a question and cyan for the rest,
 * with the title as a chip. Every popup has one blank row under its top
 * border and one before its gray hint or bottom border. `Screen` in
 * `chat/tui.ts` dims what is behind.
 */

import {
  type Component,
  fuzzyFilter,
  getKeybindings,
  Input,
  Key,
  matchesKey,
  type OverlayHandle,
  type SelectItem,
  SelectList,
  type SelectListLayoutOptions,
  type SettingItem,
  SettingsList,
  type TuiAltScreen,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import {
  ADD_IN_CHAT,
  CHAT_NO_CONFIG,
  HELP,
  levelLines,
  loopCommand,
  participantNow,
  type RouteCommand,
} from "../../client/command.ts";
import {
  CONFIG_APPLIES,
  configInvalidRefusal,
  configPatch,
  readConfig,
  sourceText,
  valueText,
} from "../../client/config.ts";
import type {
  ConfigRow,
  HarnessesReply,
  RepoAdded,
} from "../../client/contract.ts";
import { call, type DaemonAddress } from "../../client/daemon.ts";
import {
  absoluteFolder,
  completeDaemonFolder,
  completeFolder,
  FOLDER_GONE,
  folderToSend,
} from "../../client/folder.ts";
import { listRecipes } from "../../client/loop.ts";
import { nameOf, printable, roster } from "../../client/room.ts";
import {
  type Followed,
  isChat,
  labelOf,
  placeOf,
} from "../../client/roomset.ts";
import {
  findAgainStream,
  installAgents,
  markDone,
  needsSetup,
  readHarnesses,
} from "../../client/setup.ts";
import { isLogo, LOGOS, type Logo } from "../../client/tui.ts";
import { bold, cyan, dim, inverse, NO_DAEMON, yellow } from "../common.ts";
import { rows, same, type View } from "../view.ts";
import { logoLines } from "./logo.ts";
import type { Queue } from "./question.ts";
import { type SetupLine, setupTable } from "./setup.ts";
import { EDITOR_THEME } from "./theme.ts";

/** Let a pick list size its label column to its widest row, so a command
 *  still fits on the right in the 80-column chat's pop-up. A label cut to
 *  fit ends with `…`, so a long name does not read as another name. */
const PICK_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 1,
  maxPrimaryColumnWidth: 22,
  truncatePrimary: ({ text, maxWidth }) => truncateToWidth(text, maxWidth, "…"),
};

/** The roles (R44) and modes (R12) the menu offers. The daemon checks
 *  them; an unknown one it adds later is typed as `@name /role x`. */
const ROLES = ["orchestrator", "developer", "tester", "architect", "reviewer"];
const MODES = ["auto", "ask", "safe"];
/** The last entry of the base and model lists: it turns the list into a
 *  text box, for a git ref or a model the daemon did not list. */
const OTHER_REF = "other ref…";
const OTHER_MODEL = "other model…";
/** The harness picker's command entry: it sets `cmd`, not `agent`. */
const COMMAND = "command…";
/** The setup list's title (M9-3). */
const SETUP = "agents";
/** Blank columns on each side of the setup pop-up's lines. */
const SETUP_PAD = 3;
/** How far the check box hangs in that padding, so the rows keep one left
 *  edge whatever can be installed. */
const SETUP_HANG = 2;
/** The width of the cursor and check box before an install command. */
const SETUP_BOX = 6;
/** The pop-up's own lines: the top border, the blank row under it, and the
 *  bottom border. */
const SETUP_CHROME = 3;
/** Lines the setup pop-up may draw. pi-tui keeps the first 80% of an
 *  overlay's lines, so a pop-up has to fit itself in that. */
const setupRoom = () =>
  Math.max(
    6,
    Math.floor(((process.stdout.rows || 24) * 80) / 100) - SETUP_CHROME,
  );
/** The non-harness pick entries that open a text box. */
const TYPE_IT = new Set([OTHER_REF, OTHER_MODEL]);

/**
 * The pop-up (M4-5): the ctrl+o menu, a pick list, a text box or a form, in
 * a box at the centre of the timeline, where a folder or a command fits on
 * one line (decided 2026-09-30). While it is open it has the keys, and
 * `error` holds the daemon's refusal.
 */
interface Panel {
  title: string;
  /** Text at the right of the top border: a question's `n of m` (M7-4). */
  right?: string;
  body: Component;
  /** A message above the body, such as an invalid config's validation error. */
  notice?: string;
  error?: string;
  /** Which setup opening owns this panel. Generic panels never have one. */
  setup?: number;
}

/**
 * The pop-up's top border, `width` wide, in `edge`'s colour: the corner,
 * the title, and `right` at the end (M7-4). The title is a chip in reverse
 * video, so it shows with `NO_COLOR` too. The title is cut with `…`, never
 * the corner. When the box is too narrow for both, `right` goes first: the
 * title says who wants what, and the status line still counts the
 * questions.
 */
function border(
  title: string,
  right: string | undefined,
  width: number,
  edge: (s: string) => string,
) {
  // `┏`, the chip's two spaces, at least one `━`, and `┓` take 5.
  const end = right ? ` ${right} ━` : "";
  const keep = width - 5 - visibleWidth(end) >= 4 ? end : "";
  const chip = ` ${truncateToWidth(title, Math.max(1, width - 5 - visibleWidth(keep)), "…")} `;
  const fill = "━".repeat(
    Math.max(0, width - 2 - visibleWidth(chip) - visibleWidth(keep)),
  );
  return `${edge("┏")}${inverse(edge(chip))}${edge(`${fill}${keep}┓`)}`;
}

const SETTINGS_THEME = {
  label: (s: string, on: boolean) => (on ? bold(s) : s),
  value: (s: string, on: boolean) => (on ? cyan(s) : dim(s)),
  description: dim,
  cursor: cyan("▸ "),
  hint: dim,
};

/** The pop-up over the screen. `say` sets the status line's message; the
 *  rest are the screen's. */
function panelParts({
  d,
  fresh,
  tui,
  editor,
  queue,
  rooms,
  view,
  gutter,
  say,
  setStatus,
  offer,
  question,
  changes,
  forward,
  deleteRoom,
  open,
  run,
  end,
  left,
}: {
  d: DaemonAddress;
  /** The daemon address read again, so a request after a restart has the
   *  new token (M6-7d). */
  fresh: () => Promise<void>;
  tui: TuiAltScreen;
  editor: Component;
  queue: Queue;
  rooms: ReadonlyMap<string, Followed>;
  view: () => View;
  /** The columns left of the timeline: the sidebar, its strip or none. */
  gutter: () => number;
  say: (text: string) => void;
  setStatus: () => void;
  offer: () => void;
  question: (id: string) => void;
  /** Opens what an agent changed in the side pane (M4-6). */
  changes: (who: { id: string; name: string }) => void;
  /** Opens the fast-forward preview in the side pane (M6-11a, 3b). */
  forward: (
    target: { id: string; name: string },
    from: { id: string; name: string },
  ) => void;
  /** Opens the delete preview in the side pane (#352). */
  deleteRoom: () => void;
  /** Opens a room or a thread, as a sidebar row does (M7-5). */
  open: (next: View) => void;
  run: (c: RouteCommand) => Promise<boolean>;
  end: (code: number, ...last: string[]) => void;
  left: () => string;
}) {
  /** The open pop-up, while one is open (M4-5), and pi-tui's handle on it. */
  let panel: Panel | undefined;
  let overlay: OverlayHandle | undefined;
  /** Incremented whenever the pop-up opens, closes or is replaced. An async
   *  panel load captures it, so a late answer cannot replace a newer box. */
  let panelGeneration = 0;
  /** Each opening of the setup list, and whether the person has opened or
   *  dismissed it. The startup response must not reopen it after a close. */
  let setupGeneration = 0;
  let setupTouched = false;
  /** A typed folder as the `cwd` to send (M11-5); none is the default. */
  const folder = (typed?: string) => folderToSend(typed, d.fromClient);
  /** How many rows a list in the pop-up may show. */
  const panelRoom = () =>
    Math.max(3, Math.min(12, (process.stdout.rows || 24) - 12));
  /** The pop-up's box: the title in its top border, a blank row, then the
   *  body, a key hint for a list, and the refusal. The border is yellow for
   *  a question and cyan for the rest. */
  const frame: Component = {
    render(width) {
      if (!panel) return [];
      const edge = queue.asking ? yellow : cyan;
      const inner = Math.max(1, width - 4);
      const side = (l: string) =>
        `${edge("┃")} ${truncateToWidth(l, inner, "…", true)} ${edge("┃")}`;
      const lines = [border(panel.title, panel.right, width, edge), side("")];
      if (panel.notice) {
        for (const l of wrapTextWithAnsi(yellow(`! ${panel.notice}`), inner)) {
          lines.push(side(l));
        }
      }
      for (const l of panel.body.render(inner)) lines.push(side(l));
      if (panel.error) {
        for (const l of wrapTextWithAnsi(yellow(`! ${panel.error}`), inner)) {
          lines.push(side(l));
        }
      }
      lines.push(edge(`┗${"━".repeat(Math.max(0, width - 2))}┛`));
      return lines;
    },
    handleInput: (key) => panel?.body.handleInput?.(key),
    invalidate: () => panel?.body.invalidate(),
  };

  /** Closes the pop-up. A question box the person closes means "away", so
   *  the next question waits too; any other box makes way for one. An
   *  answer, or a close from elsewhere, opens the next itself. */
  const hidePanel = () => {
    panelGeneration += 1;
    const away = queue.away();
    panel = undefined;
    overlay?.hide();
    overlay = undefined;
    tui.setFocus(editor);
    setStatus();
    if (!away) offer();
  };

  /** The measured harnesses the daemon found ready (#367), from the last
   *  harnesses reply. Unset until `GET /harnesses` answers, and for good
   *  when this daemon has no such route or the ask failed: then the harness
   *  row is a text box. */
  let ready: string[] | undefined;
  /** Whether that reply supplied harness states. An old daemon's bare list
   *  does not, so the row keeps the typed-agent text box. */
  let harnessStatesKnown = false;
  /** Each harness's saved model ids (M9-4), from the same reply. */
  const models = new Map<string, string[]>();
  /** Replies can take seconds while the daemon checks agents, so one asked
   *  for earlier can land after a newer find or install. Remember the order,
   *  and never let an older reply put the row back. */
  let harnessAsked = 0;
  let harnessLearned = 0;
  /** Takes the harness row and the models from a harnesses reply, if it is
   *  at least as new as the last one learned: the one at start, a new find,
   *  or an install's. So an agent installed from `/setup` shows in the forms
   *  with no restart. An entry with no `state` is left out: there is no
   *  fallback for a daemon older than M9-3. */
  const learn = (r: HarnessesReply, order: number) => {
    if (order < harnessLearned) return;
    harnessLearned = order;
    const ids: string[] = [];
    models.clear();
    for (const h of r.harnesses) {
      if (h.measured && h.state === "ready") ids.push(h.id);
      if (h.models?.length)
        models.set(
          h.id,
          h.models.map((m) => m.id),
        );
    }
    ready = ids.sort((a, b) => a.localeCompare(b));
    harnessStatesKnown = r.harnesses.some((h) => h.state !== undefined);
  };
  /** Asks `GET /harnesses` once, when the screen is up, and does not wait.
   *  Its answer fills `ready`, and opens the setup list when the person
   *  has not said "done" or no agent is ready (M9-3), unless a pop-up, a
   *  question or `busy` (the side view) came first. With `open` false it
   *  only fills `ready` (#463). */
  const atStart = async (busy: () => boolean = () => false, open = true) => {
    const order = ++harnessAsked;
    const res = await readHarnesses(d).catch(() => undefined);
    if (!res?.ok) return;
    learn(res.body, order);
    // A manual /setup, or its close, while this GET was pending is the
    // person's answer: the late startup reply must not reopen the list.
    // The side view too: a list over the shell the person just opened
    // would take the keys they are typing.
    if (
      open &&
      needsSetup(res.body) &&
      !setupTouched &&
      !panel &&
      !queue.asking &&
      !busy()
    ) {
      await showSetup(res.body);
    }
  };

  /** Shows `body` in the pop-up. A new body replaces the last one in
   *  the same box, as the menu gives way to a pick list. */
  const showPanel = (title: string, body: Component, setup?: number) => {
    panelGeneration += 1;
    panel = { title, body, ...(setup !== undefined && { setup }) };
    queue.show(undefined);
    if (!overlay) {
      // Centred on the timeline, not the terminal: pi-tui centres on
      // the terminal, so move right by half the sidebar.
      // ponytail: placed once; a resize or ctrl+t while it is open
      // leaves it where it was, until it closes.
      const cols = process.stdout.columns || 80;
      const cut = gutter();
      overlay = tui.showOverlay(frame, {
        anchor: "center",
        offsetX: Math.floor(cut / 2),
        width: Math.max(10, Math.min(80, cols - cut - 4)),
        maxHeight: "80%",
      });
    }
    tui.setFocus(frame);
    setStatus();
  };
  /** Gives an open pop-up the keys back after another view took them. */
  const focusPanel = () => {
    if (panel) tui.setFocus(frame);
  };
  /** A filterable list. Typed letters filter the rows (M7-5), fuzzy over
   *  the label and the description, which holds a row's slash command, best
   *  match first. pi-tui's `setFilter` is not used: it matches only the
   *  start of the hidden `value`. Esc first clears the filter, then calls
   *  `back`. */
  // Its calls are one component's render, input and list plumbing.
  // pi-lens-ignore: high-fan-out
  const picker = (
    items: SelectItem[],
    current: string | undefined,
    then: (value: string) => void,
    back: () => void,
  ): Component & { selected: () => string | undefined } => {
    const filter = textBox("");
    const listOf = (shown: SelectItem[]) => {
      const l = new SelectList(
        shown,
        panelRoom(),
        EDITOR_THEME.selectList,
        PICK_LAYOUT,
      );
      l.onSelect = ({ value }) => then(value);
      // The full list starts on the current value, also after the filter
      // is cleared, so Enter on it keeps the value. A filtered list starts
      // on its best match.
      const at =
        shown === items ? items.findIndex((i) => i.value === current) : -1;
      if (at > 0) l.setSelectedIndex(at);
      return l;
    };
    let list = listOf(items);
    const narrow = () => {
      const q = filter.getValue().trim();
      list = listOf(
        q
          ? fuzzyFilter(items, q, (i) => `${i.label} ${i.description ?? ""}`)
          : items,
      );
    };
    const LIST_KEYS = [
      "tui.select.up",
      "tui.select.down",
      "tui.select.pageUp",
      "tui.select.pageDown",
      "tui.select.confirm",
    ] as const;
    // SelectList draws descriptions only above 40 columns. The default
    // 80-column chat's pop-up body is 40, so render at 41 and crop the
    // result. The narrow label column leaves the command inside that line.
    const listLines = (w: number) =>
      list
        .render(Math.max(w, 41))
        .map((line) => truncateToWidth(line, w, "…", true));
    return {
      render: (w) => [
        ...(filter.getValue() ? filter.render(w) : []),
        ...listLines(w),
        "",
        dim(
          filter.getValue()
            ? "↑↓ Enter · Esc clear"
            : "type to filter · ↑↓ Enter · Esc back",
        ),
      ],
      handleInput(key) {
        const kb = getKeybindings();
        if (kb.matches(key, "tui.select.cancel")) {
          if (!filter.getValue()) return back();
          filter.setValue("");
          narrow();
        } else if (LIST_KEYS.some((k) => kb.matches(key, k))) {
          list.handleInput(key);
        } else {
          const was = filter.getValue();
          filter.handleInput(key);
          if (filter.getValue() !== was) narrow();
        }
        tui.requestRender();
      },
      invalidate: () => {
        filter.invalidate();
        list.invalidate();
      },
      selected: () => list.getSelectedItem()?.value,
    };
  };
  /** A pick list in the pop-up. `back` is where Esc goes: the parent menu
   *  on a second-level list, and the whole pop-up closes by default. */
  // The fifth parameter is the optional Esc fallback, not a required input.
  // pi-lens-ignore: long-parameter-list
  const pickList = (
    title: string,
    items: SelectItem[],
    current: string | undefined,
    then: (value: string) => void,
    back: () => void = hidePanel,
  ) => showPanel(title, picker(items, current, then, back));
  const words = (values: string[]) =>
    values.map((v) => ({ value: v, label: v }));
  /** A text box holding `value`, with the cursor after it: pi-tui's
   *  `setValue` leaves it at the start, where typing would go in front. */
  const textBox = (value: string) => {
    const input = new Input();
    input.setValue(value);
    input.handleInput("\x05"); // ctrl+e: the line's end
    input.focused = true;
    return input;
  };
  /** The dim hint line under an empty text box. */
  const emptyHint = (input: Input, hint: string | undefined, width: number) =>
    hint && !input.getValue().trim() ? wrapTextWithAnsi(dim(hint), width) : [];
  /** A text box body: the input, one blank row, then an optional hint while
   *  empty. With no hint, the blank row is bottom padding. */
  const inputPanel = (input: Input, hint?: string): Component => ({
    render: (w) => [...input.render(w), "", ...emptyHint(input, hint, w)],
    handleInput: (key) => input.handleInput(key),
    invalidate: () => input.invalidate(),
  });

  /** Where the open view's agent commands go: its room, or its chat. */
  const placeNow = () => {
    const r = rooms.get(view().roomId);
    return r ? placeOf(r) : { roomId: view().roomId };
  };

  /** `@name /model` (M9-6): the live session's models, the cursor on the
   *  one in use, then `other model…` to type one; a text box when it lists
   *  none. The change goes through `run`, as `/mode` does. */
  const pickModel = async (
    who: { id: string; name: string },
    back: () => void = hidePanel,
  ) => {
    const place = placeNow();
    await fresh();
    const r = await participantNow(d, place, who.id).catch(() => undefined);
    if (!r?.ok) {
      say(`! ${r ? r.message : NO_DAEMON}`);
      setStatus();
      return;
    }
    const title = `${who.name} · model`;
    const { id, name } = who;
    const set = (model: string) =>
      void run({ verb: "patch", id, name, change: { model: model.trim() } });
    const type = () => {
      const input = textBox("");
      // Enter on nothing is Esc: an empty id is no model to ask for.
      input.onSubmit = (model) => (model.trim() ? set(model) : back());
      input.onEscape = back;
      showPanel(title, inputPanel(input));
    };
    const { models, model } = r.p;
    if (!models?.length) return type();
    pickList(
      title,
      [
        ...models.map((m) => ({
          value: m.id,
          label: printable(m.id),
          ...(m.name && m.name !== m.id && { description: printable(m.name) }),
        })),
        { value: OTHER_MODEL, label: OTHER_MODEL },
      ],
      model,
      (v) => (v === OTHER_MODEL ? type() : set(v)),
      back,
    );
  };

  /** `@name /level` (M9-9): the model's levels to pick from. No `other…`
   *  row: the daemon refuses a level its list does not hold. Only the
   *  typed command opens it, never the menu (decided 2026-11-18, #508), so
   *  no panel is open before it and Esc closes it. */
  const pickLevel = async (who: { id: string; name: string }) => {
    const place = placeNow();
    await fresh();
    const r = await participantNow(d, place, who.id).catch(() => undefined);
    if (!r?.ok) {
      say(`! ${r ? r.message : NO_DAEMON}`);
      setStatus();
      return;
    }
    const { thoughtLevels, thoughtLevel } = r.p;
    if (!thoughtLevels?.length) {
      say(levelLines(r.p).join(" "));
      setStatus();
      return;
    }
    const { id, name } = who;
    pickList(
      `${who.name} · thinking level`,
      thoughtLevels.map((l) => ({
        value: l.id,
        label: printable(l.id),
        ...(l.name && l.name !== l.id && { description: printable(l.name) }),
      })),
      thoughtLevel,
      (v) => void run({ verb: "patch", id, name, change: { thoughtLevel: v } }),
      hidePanel,
    );
  };

  /** `/logo` (#652): the styles, the cursor on `current`, and the one under
   *  the cursor drawn above the list. The preview is here, not in the
   *  sidebar, because the screen behind a pop-up loses its colours. Esc
   *  changes nothing. */
  const pickLogo = (current: Logo, choose: (logo: Logo) => void) => {
    const list = picker(
      words([...LOGOS]),
      current,
      (v) => {
        hidePanel();
        if (isLogo(v)) choose(v);
      },
      hidePanel,
    );
    showPanel("logo", {
      render: (w) => {
        const at = list.selected();
        const art = isLogo(at) ? logoLines(at) : [];
        return [
          ...art.map((l) => truncateToWidth(l, w, "…", true)),
          "",
          ...list.render(w),
        ];
      },
      handleInput: (key) => list.handleInput?.(key),
      invalidate: () => list.invalidate(),
    });
  };

  /** The commands, short, in the pop-up. Esc goes back; Enter closes. */
  const showHelp = (back: () => void = hidePanel) =>
    showPanel("commands", {
      render: (w) => [...HELP.flatMap((l) => wrapTextWithAnsi(l, w)), ""],
      handleInput(key) {
        if (matchesKey(key, Key.escape)) back();
        else if (matchesKey(key, Key.enter)) hidePanel();
      },
      invalidate() {},
    });

  /** `/setup done`, or Enter in the setup list: the list stops opening at
   *  start. A refusal stays in the list when it is open. */
  const setupDone = async () => {
    setupTouched = true;
    // Capture the opening, not the title: a late answer for this one must
    // not close a newer /setup, and an unrelated "agents" panel is not ours.
    const target = panel?.setup;
    await fresh();
    const r = await markDone(d).catch(() => undefined);
    const error = !r ? NO_DAEMON : !r.ok ? r.error.message : undefined;
    const stillOurs = target !== undefined && panel?.setup === target;
    if (error && stillOurs && panel) {
      panel.error = error;
      return tui.requestRender();
    }
    if (stillOurs) hidePanel();
    say(error ? `! ${error}` : "setup done: /setup shows the list again");
    setStatus();
  };

  /** A find whose `checking` marks are gone: what a stream that ended early
   *  drew, once nothing is being checked any more. */
  const settled = (r: HarnessesReply | undefined): HarnessesReply | undefined =>
    r && {
      ...r,
      harnesses: r.harnesses.map((h) =>
        h.checking ? { ...h, checking: undefined } : h,
      ),
    };

  /** One setup line, in its tone. */
  const toned = (l: { text: string; tone?: "dim" | "warn" }) =>
    l.tone === "dim"
      ? dim(l.text)
      : l.tone === "warn"
        ? yellow(l.text)
        : l.text;

  /** A line an install left above the table: what it says (`keep`), or
   *  npm's output. */
  interface BeforeLine {
    text: string;
    tone?: "dim" | "warn";
    keep?: boolean;
  }
  /** A drawn `BeforeLine`. */
  interface BeforePiece {
    text: string;
    keep?: boolean;
  }

  /** The setup list's body: the lines `before` (an install's result), then
   *  the table (`chat/tui/setup.ts`), each line in three columns of padding.
   *  A "main program only" agent has a check box (M9-3b) on its command
   *  line: ↑↓ move, Space checks, and Enter installs the checked ones, or
   *  is "done" when none is. Esc closes it, and it opens again at the next
   *  start. `checked` and `focus` outlive one body, so the new find keeps a
   *  checked box and the cursor on the agent the person chose. */
  const setupList = (
    r: HarnessesReply | undefined,
    before: BeforeLine[] = [],
    checked = new Set<string>(),
    focus?: { id?: string },
  ): Component => {
    const boxes = (r?.harnesses ?? [])
      .filter((h) => h.state === "main_only" && h.install)
      .map((h) => h.id);
    for (const id of checked) if (!boxes.includes(id)) checked.delete(id);
    let at = focus?.id === undefined ? 0 : Math.max(0, boxes.indexOf(focus.id));
    if (focus) focus.id = boxes[at];
    const pad = (s: string) => `${" ".repeat(SETUP_PAD)}${s}`;
    const hint = () => {
      if (checked.size) return "Enter setup · Space check · Esc later";
      if (boxes.length) return "Space check · Enter done · Esc later";
      return "Enter done · Esc later";
    };
    /** One table line as drawn. The first piece of a command line is tagged
     *  with the agent its check box installs. */
    const piecesOf = (
      l: SetupLine,
      w: number,
    ): { text: string; install?: string }[] => {
      if (!l.install) {
        return wrapTextWithAnsi(toned(l), w).map((text) => ({
          text: pad(text),
        }));
      }
      // The box hangs in the padding; a wrapped command goes on under its
      // own start.
      const box = `${boxes[at] === l.install ? cyan("›") : " "} [${checked.has(l.install) ? "x" : " "}] `;
      const indent = SETUP_PAD - SETUP_HANG;
      const [head, ...tail] = wrapTextWithAnsi(
        toned(l),
        Math.max(1, w - (SETUP_BOX - SETUP_HANG)),
      );
      return [
        {
          text: `${" ".repeat(indent)}${box}${head ?? ""}`,
          install: l.install,
        },
        ...tail.map((piece) => ({
          text: `${" ".repeat(indent + SETUP_BOX)}${piece}`,
        })),
      ];
    };
    /** The rows that fit `room` lines, around the selected command (#646):
     *  pi-tui cuts a pop-up's lines at 80% of the terminal's rows, from the
     *  bottom, so the header, the legend and the key hint must not depend on
     *  how many agents there are. Rows beyond the window are not scrolled
     *  to: a taller terminal is how the person reaches them (decided
     *  2026-12-21). */
    const scrolled = (
      rows: { text: string; install?: string }[],
      room: number,
    ): string[] => {
      // Two lines for the hidden-row markers, when there is room for them.
      const marks = room >= 3;
      const size = Math.max(1, marks ? room - 2 : room);
      const selected = rows.findIndex((row) => row.install === boxes[at]);
      let start = 0;
      if (selected > size - 1) {
        start = Math.min(selected - (size - 1), rows.length - size);
      }
      const hidden = (n: number) => dim(`… ${n} row${n === 1 ? "" : "s"}`);
      return [
        ...(marks && start > 0 ? [pad(hidden(start))] : []),
        ...rows.slice(start, start + size).map((row) => row.text),
        ...(marks && start + size < rows.length
          ? [pad(hidden(rows.length - start - size))]
          : []),
      ];
    };
    /** The install's lines that fit `room` rows: what it says (`keep`)
     *  first, then the newest of npm's output. */
    const trimmed = (lines: BeforePiece[], room: number): BeforePiece[] => {
      if (room <= 0) return [];
      if (lines.length <= room) return lines;
      const said = lines.filter((line) => line.keep);
      return [
        ...said,
        ...lines.filter((line) => !line.keep).slice(-(room - said.length)),
      ].slice(0, room);
    };
    return {
      render: (w) => {
        const inner = Math.max(1, w - 2 * SETUP_PAD);
        const table = r ? setupTable(r) : undefined;
        const head = r
          ? table?.header
          : { text: "looking for agents…", tone: "dim" as const };
        const top = head ? piecesOf(head, inner).map((p) => p.text) : [];
        const tail = [
          "",
          ...(table
            ? wrapTextWithAnsi(toned(table.legend), inner).map(pad)
            : []),
          "",
          ...wrapTextWithAnsi(dim(hint()), inner).map(pad),
        ];
        const rows = (table?.rows ?? []).flatMap((l) => piecesOf(l, inner));
        // The header and the footer always fit; the install's result comes
        // next, and the table keeps a row with its markers (#646).
        const spare = setupRoom() - top.length - tail.length;
        const drawn = before.flatMap((l) =>
          wrapTextWithAnsi(toned(l), inner).map((text) => ({
            text: pad(text),
            ...(l.keep && { keep: true }),
          })),
        );
        const said = drawn.filter((line) => line.keep);
        const lines = trimmed(
          drawn,
          Math.max(said.length, spare - Math.min(rows.length, 3) - 1),
        );
        const above = [
          ...lines.map((line) => line.text),
          ...(lines.length ? [""] : []),
        ];
        const room = spare - above.length;
        return [
          ...above,
          ...top,
          ...(rows.length > room
            ? scrolled(rows, room)
            : rows.map((row) => row.text)),
          ...tail,
        ];
      },
      handleInput(key) {
        if (matchesKey(key, Key.escape)) hidePanel();
        else if (matchesKey(key, Key.up)) {
          at = Math.max(0, at - 1);
          if (focus) focus.id = boxes[at];
        } else if (matchesKey(key, Key.down)) {
          at = Math.min(boxes.length - 1, at + 1);
          if (focus) focus.id = boxes[at];
        } else if (matchesKey(key, Key.space) && boxes[at]) {
          const id = boxes[at] as string;
          if (!checked.delete(id)) checked.add(id);
        } else if (matchesKey(key, Key.enter)) {
          void (checked.size ? setupInstall([...checked]) : setupDone());
        }
        tui.requestRender();
      },
      invalidate() {},
    };
  };

  /** The setup list (M9-3): a new find each time it opens, then the table.
   *  `inHand` shows while the daemon looks, so the start draws the reply it
   *  already has; the new find then catches an install made since that find
   *  was saved. The find is streamed (#646): the table comes first and each
   *  agent's login cell changes when that agent's own check ends. */
  const showSetup = async (inHand?: HarnessesReply) => {
    setupTouched = true;
    const generation = ++setupGeneration;
    const checked = new Set<string>();
    const focus: { id?: string } = {};
    showPanel(SETUP, setupList(inHand, [], checked, focus), generation);
    await fresh();
    const order = ++harnessAsked;
    // The spinner moves once a second while an agent is checked. A closed
    // or replaced pop-up stops the ticker instead of redrawing behind it.
    let ticker: ReturnType<typeof setInterval> | undefined;
    const stopTicker = () => {
      if (ticker === undefined) return;
      clearInterval(ticker);
      ticker = undefined;
    };
    ticker = setInterval(() => {
      if (panel?.setup !== generation) return stopTicker();
      tui.requestRender();
    }, 1000);
    let found: HarnessesReply | undefined;
    /** The find as last drawn, so a stream that never ended can be settled. */
    let drawn: HarnessesReply | undefined;
    let cut = false;
    let error: string | undefined;
    try {
      const r = await findAgainStream(d, (reply) => {
        drawn = reply;
        // Closed, or replaced, while the daemon looked.
        if (panel?.setup !== generation) return;
        showPanel(SETUP, setupList(reply, [], checked, focus), generation);
        tui.requestRender();
      });
      if ("cut" in r) cut = true;
      else if (r.ok) found = r.body;
      else error = r.error.message;
    } catch (err) {
      // `fetch` throws a TypeError when no daemon answers. A broken reply is
      // another Error, so it keeps its message.
      if (err instanceof TypeError) error = NO_DAEMON;
      else error = err instanceof Error ? err.message : String(err);
    }
    stopTicker();
    // Only a finished find is learned: one that ended early still has
    // agents whose saved models it never read, and learning it would drop
    // them from the forms.
    if (found) learn(found, order);
    if (panel?.setup !== generation) return;
    if (found) {
      showPanel(SETUP, setupList(found, [], checked, focus), generation);
    } else if (cut || drawn !== undefined) {
      // Keep what was drawn, but stop saying anything is being checked: the
      // stream is over, whether it ended or broke, and nobody will report
      // for those rows. A read that broke says so.
      showPanel(
        SETUP,
        setupList(settled(drawn), [], checked, focus),
        generation,
      );
      if (error !== undefined) panel.error = error;
    } else {
      panel.error = error ?? NO_DAEMON;
    }
    tui.requestRender();
  };

  /** The "setup" button (M9-3b): the daemon installs the checked agents,
   *  and the list shows npm's output as it comes, then the new find. A
   *  failed install shows its error and the command to run by hand. Esc
   *  hides the output; the install goes on, and the status line says how
   *  it ended. */
  const setupInstall = async (ids: string[]) => {
    const generation = ++setupGeneration;
    const out: string[] = [];
    // Only the last ten lines ever draw. npm can write for three minutes, so
    // keep the list from growing with its whole output.
    const remember = (line: string) => {
      out.push(line);
      if (out.length > 10) out.splice(0, out.length - 10);
    };
    showPanel(
      SETUP,
      {
        render: (w) => [
          dim(`installing ${ids.map(printable).join(", ")}…`),
          ...out.flatMap((l) => wrapTextWithAnsi(dim(l), w)),
          "",
          dim("Esc hides this; the install goes on"),
        ],
        handleInput(key) {
          if (matchesKey(key, Key.escape)) hidePanel();
        },
        invalidate() {},
      },
      generation,
    );
    await fresh();
    const r = await installAgents(d, ids, (l) => {
      const text = "command" in l ? `$ ${l.command}` : l.output;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) remember(printable(line));
      }
      if (panel?.setup === generation) tui.requestRender();
    }).catch((err: unknown) =>
      // `fetch` throws a TypeError when no daemon answers. A broken reply is
      // another Error, so it keeps its message.
      err instanceof TypeError
        ? NO_DAEMON
        : err instanceof Error
          ? err.message
          : String(err),
    );
    const ours = panel?.setup === generation;
    if (typeof r === "string" || !r.ok) {
      const error = typeof r === "string" ? r : r.error.message;
      if (ours && panel) panel.error = error;
      else {
        say(`! setup: ${error}`);
        setStatus();
      }
      return tui.requestRender();
    }
    const { failed, setup } = r.body;
    learn(setup, ++harnessAsked);
    if (!ours) {
      say(
        failed.length
          ? `! setup: ${failed.map((f) => printable(f.id)).join(", ")} failed: /setup`
          : `setup: installed ${ids.map(printable).join(", ")}`,
      );
      setStatus();
      return tui.requestRender();
    }
    // The command on its own line, so it does not wrap and stays copyable.
    // A failure with no command is one a hand run cannot help (#374).
    const before: BeforeLine[] = failed.flatMap((f) =>
      f.command
        ? [
            {
              text: `! ${printable(f.id)}: ${printable(f.error)}. Run it yourself:`,
              tone: "warn" as const,
              keep: true,
            },
            {
              text: `  ${printable(f.command)}`,
              tone: "warn" as const,
              keep: true,
            },
          ]
        : [
            {
              text: `! ${printable(f.id)}: ${printable(f.error)}.`,
              tone: "warn" as const,
              keep: true,
            },
          ],
    );
    if (failed.length) {
      for (const l of out.slice(-6)) before.push({ text: l, tone: "warn" });
    }
    showPanel(SETUP, setupList(setup, before), generation);
    tui.requestRender();
  };

  /** Opens the ctrl+o menu. `pid` is the agent whose commands it lists;
   *  `back` is where Esc goes. It reopens itself as `self`, so a menu or
   *  form it opens can return here. */
  const openMenu = (pid: string | undefined, back: () => void) => {
    const r = rooms.get(view().roomId);
    const p = pid ? r?.state.participants.get(pid) : undefined;
    const items: SelectItem[] = queue.open().map(({ r: qr, q }) => ({
      value: `?${q.id}`,
      label: `? ${nameOf(qr.state, q.participantId)} asks: ${q.title}`,
    }));
    // Each command row shows its slash command on the right, so the person
    // learns it (M7-5).
    const row = (value: string, label: string, command: string) => ({
      value,
      label,
      description: command,
    });
    if (p) {
      const forwardable = r
        ? roster(r.state).some((q) => q.id !== p.id)
        : false;
      // Only the command: `@name ` before it would push it out of a narrow
      // box when the name is long. The title names the agent (M7-5).
      items.push(
        row("cancel", "cancel turn", "/cancel"),
        // The value is in the label: the right column holds the command.
        row("mode", `mode · ${p.mode}`, "/mode"),
        row("model", "model …", "/model"),
      );
      // A chat has no roles (M11-15).
      if (r && !isChat(r)) {
        items.push(row("role", `role · ${p.role ?? "none"}`, "/role"));
      }
      items.push(
        row("rename", "rename …", "/rename"),
        row("diff", "view changes", "/diff"),
      );
      if (forwardable) {
        items.push(row("forward", "fast-forward from …", "/ff"));
      }
      // In a chat, `/remove` removes the whole chat.
      const removes = r && isChat(r) ? "remove chat" : `remove ${p.name}`;
      items.push(row("remove", removes, "/remove"));
    } else if (r && roster(r.state).length > 0) {
      items.push({ value: "agent", label: "agent …" });
    }
    // A chat is no room (M11-1): `/chat` adds an agent, from any view.
    if (r && !isChat(r)) {
      items.push(row("add", "add agent …", "/add"));
      items.push(row("title", "rename room …", "/title"));
    }
    items.push(row("new", "new room …", "/new"));
    items.push(row("chat", "new chat …", "/chat"));
    items.push(row("loop", "loop …", "/loop"));
    // A chat's `/remove` removes it (M11-15).
    if (r && !isChat(r)) {
      items.push(row("dismiss", "dismiss room", "/dismiss"));
      items.push(row("delete", "delete room …", "/delete"));
    }
    // A row for each room and agent, as the sidebar has, because the
    // sidebar can be hidden. The view the person is on is left out.
    const opens = rows(rooms).filter((v) => !same(v, view()));
    opens.forEach((v, i) => {
      const f = rooms.get(v.roomId);
      if (!f) return;
      const room = labelOf(f);
      items.push(
        v.participantId
          ? {
              value: `>${i}`,
              label: `open @${nameOf(f.state, v.participantId)}`,
              description: isChat(f) ? "chat" : room,
            }
          : { value: `>${i}`, label: `open ${room}` },
      );
    });
    items.push(row("help", "help", "/help"));
    // After help, so the rows above keep their place (M10-5). A chat
    // refuses `/config`, so its menu has no row for it.
    if (!r || !isChat(r)) items.push(row("config", "config …", "/config"));
    items.push(row("leave", "leave", "/leave"));
    let title = "menu";
    if (p) title = `${p.name} · ${p.harness}${p.role ? ` · ${p.role}` : ""}`;
    else if (r) title = labelOf(r);
    const self = () => openMenu(pid, back);
    pickList(
      title,
      items,
      undefined,
      (value) => {
        const next = value.startsWith(">") && opens[Number(value.slice(1))];
        if (next) open(next);
        else choose(value, p, self);
      },
      back,
    );
  };

  /** The first-level menu for the open view: an agent's commands in a
   *  thread, the room's menu otherwise. Esc closes the pop-up. */
  const menu = () => openMenu(view().participantId, hidePanel);

  const choose = (
    value: string,
    p: ReturnType<typeof roster>[number] | undefined,
    self: () => void,
  ) => {
    const r = rooms.get(view().roomId);
    if (value.startsWith("?")) return question(value.slice(1));
    if (value === "leave") return end(0, left());
    if (value === "help") return showHelp(self);
    if (value === "new") return newForm(self);
    if (value === "loop") return loopForm(self);
    if (value === "add") return addForm(self);
    if (value === "chat") return chatForm(self);
    if (value === "config") return void configForm(self);
    if (value === "dismiss") return void run({ verb: "dismiss" });
    if (value === "delete") {
      hidePanel();
      deleteRoom();
      return;
    }
    if (value === "title" && r && !isChat(r)) {
      const input = textBox(r.entry.title ?? "");
      // An empty title is the daemon's refusal, shown in the pop-up.
      input.onSubmit = (title) =>
        void run({ verb: "title", title: title.trim() });
      input.onEscape = self;
      return showPanel(
        `rename ${r.entry.title ?? r.entry.id}`,
        inputPanel(input),
      );
    }
    if (value === "agent" && r) {
      const ps = roster(r.state);
      const items = ps.map((q) => ({
        value: q.id,
        label: q.name,
        ...(q.role && { description: q.role }),
      }));
      return pickList(
        "pick an agent",
        items,
        undefined,
        (id) => openMenu(id, self),
        self,
      );
    }
    if (!p) return;
    const who = { id: p.id, name: p.name };
    if (value === "diff") {
      hidePanel();
      return changes(who);
    }
    if (value === "forward" && r) {
      const ps = roster(r.state).filter((q) => q.id !== p.id);
      const items = ps.map((q) => ({
        value: q.id,
        label: q.name,
        ...(q.role && { description: q.role }),
      }));
      return pickList(
        `fast-forward ${p.name} from`,
        items,
        undefined,
        (id) => {
          const from = ps.find((q) => q.id === id);
          if (!from) return;
          hidePanel();
          forward({ id: p.id, name: p.name }, { id: from.id, name: from.name });
        },
        self,
      );
    }
    if (value === "cancel") return void run({ verb: "cancel", ...who });
    if (value === "remove") return void run({ verb: "remove", ...who });
    if (value === "mode") {
      return pickList(
        `${p.name} · mode`,
        words(MODES),
        p.mode,
        (mode) => run({ verb: "patch", ...who, change: { mode } }),
        self,
      );
    }
    if (value === "model") return void pickModel(who, self);
    if (value === "role") {
      const roles = words(["none", ...ROLES]);
      return pickList(
        `${p.name} · role`,
        roles,
        p.role ?? "none",
        (role) =>
          run({
            verb: "patch",
            ...who,
            change: { role: role === "none" ? null : role },
          }),
        self,
      );
    }
    if (value === "rename") {
      const input = textBox(p.name);
      input.onSubmit = (name) =>
        void run({ verb: "patch", ...who, change: { name: name.trim() } });
      input.onEscape = self;
      showPanel(`rename ${p.name}`, inputPanel(input));
    }
  };

  /**
   * A form in the pop-up: one row per field, then the row that sends it.
   * Enter on a row opens a text box, or a pick list for a field with
   * `pick`. A refusal keeps the form open with its values. `back` is where
   * Esc goes; by default the pop-up closes. An open row hides the list, so
   * the title names it, `<form> › <label>` (#641): `<form>` is the title up
   * to its first ` · `, so `config · <root>` edits as `config › ttlMs`.
   * Closing the row puts the title back.
   */
  // The fifth parameter is the optional Esc fallback, not a required input.
  // The shared row coordinator keeps text, folder, pick and async states together.
  // pi-lens-ignore: long-parameter-list, high-fan-out, high-complexity
  const form = (
    title: string,
    fields: {
      id: string;
      label: string;
      value: string;
      /** A pick list, or one worked out from the form's values when the row
       *  opens; none there makes the row a text box. A promise shows loading. */
      pick?:
        | string[]
        | ((
            v: Record<string, string>,
          ) => string[] | undefined | Promise<string[] | undefined>);
      /** What an empty asynchronous pick list says. */
      empty?: string;
      /** Tab completes a folder path. */
      folder?: true;
      /** A hint under an open text box while it is empty. */
      hint?: string;
      /** A picker that can also choose a command: `sentinel` opens a text
       *  box for `target` with `hint`, and any other pick clears it. */
      command?: { sentinel: string; target: string; hint: string };
      /** What Enter on an empty box leaves in the form (#650). */
      emptyValue?: string;
      /** Every value is literal: `–` and the `other…` names are not sentinels. */
      verbatim?: true;
      /** How the row shows a value; `–` for none by default. */
      shown?: (v: string) => string;
      /** A line under the list while the row is selected. */
      description?: string;
    }[],
    go: string,
    command: (v: Record<string, string>) => RouteCommand | { error: string },
    back: () => void = hidePanel,
    goDescription?: string,
  ) => {
    const values: Record<string, string> = Object.fromEntries(
      fields.map((f) => [f.id, f.value]),
    );
    for (const f of fields) {
      if (f.command && !(f.command.target in values)) {
        values[f.command.target] = "";
      }
    }
    const verbatim = new Set(fields.flatMap((f) => (f.verbatim ? [f.id] : [])));
    const show = (v: string) => v || "–";
    // A long root would push the field off the right of the border.
    const crumb = title.split(" · ")[0];
    /** A text box that hands its value to `done`, or nothing on Esc. */
    const field = (
      value: string,
      done: (v?: string) => void,
      asIs = false,
      emptyValue = "",
    ): Input => {
      const input = textBox(value);
      input.onSubmit = (v) => {
        const typed = v.trim();
        done(asIs ? typed : typed || emptyValue || show(""));
      };
      input.onEscape = () => done();
      return input;
    };
    /** A text box with a hint under it while empty. */
    const hintedField = (
      value: string,
      done: (v?: string) => void,
      {
        hint,
        asIs = false,
        emptyValue = "",
      }: { hint?: string; asIs?: boolean; emptyValue?: string },
    ): Component => inputPanel(field(value, done, asIs, emptyValue), hint);
    /** A folder field: Tab completes the path, and the folders that still
     *  match are listed below the box. A hint shows while the box is empty. */
    const folderField = (
      value: string,
      done: (v?: string) => void,
      f: { verbatim?: true; hint?: string; emptyValue?: string } = {},
    ): Component => {
      const input = field(value, done, f.verbatim, f.emptyValue);
      let options: string[] = [];
      return {
        render(w) {
          const hint = emptyHint(input, f.hint, w);
          const lines = input.render(w);
          const shown = options.slice(0, 12).map((o) => `${o}/`);
          if (options.length > 12) shown.push("…");
          return [
            ...lines,
            ...(shown.length ? wrapTextWithAnsi(dim(shown.join("  ")), w) : []),
            "",
            ...hint,
          ];
        },
        handleInput(key) {
          options = [];
          if (!matchesKey(key, Key.tab)) return input.handleInput(key);
          const typed = input.getValue();
          const show = (c: { value: string; options: string[] }) => {
            // A late answer for a line the person has changed since.
            if (input.getValue() !== typed) return;
            input.setValue(c.value);
            input.handleInput("\x05"); // ctrl+e: the line's end
            options = c.options;
            tui.requestRender();
          };
          // A remote daemon's folders are on its disk, not ours (M11-5).
          if (!d.fromClient)
            return show(completeFolder(typed, absoluteFolder()));
          void fresh()
            .then(() => completeDaemonFolder(d, typed))
            .then(show, () => {});
        },
        invalidate: () => input.invalidate(),
      };
    };
    const shown = new Map(fields.map((f) => [f.id, f.shown ?? show]));
    const items: SettingItem[] = fields.map((f) => {
      const item: SettingItem = {
        id: f.id,
        label: f.label,
        currentValue: (f.shown ?? show)(f.value),
        ...(f.description && { description: f.description }),
        // One submenu owns the loading, picking, typing and closing states.
        // pi-lens-ignore: high-complexity
        submenu: (_, done) => {
          const value = values[f.id] ?? "";
          const alternate = f.command;
          const pick = typeof f.pick === "function" ? f.pick(values) : f.pick;
          // askToAdd can put the same form body back under a new Panel, so
          // identify the owner by the body rather than the Panel object.
          const owner = panel?.body;
          if (panel) panel.title = `${crumb} › ${f.label}`;
          let open = true;
          const finish = (v?: string) => {
            open = false;
            // A pop-up that replaced the form keeps its own title.
            if (panel && panel.body === owner) panel.title = title;
            done(v);
          };
          let now: Component = {
            render: () => [dim("loading…"), "", dim("Esc back")],
            handleInput: (key) => {
              if (matchesKey(key, Key.escape)) finish();
            },
            invalidate() {},
          };
          const choose = (v: string) => {
            if (alternate && v === alternate.sentinel) {
              now = hintedField(
                values[alternate.target] ?? "",
                (typed) => {
                  // Esc closes the box and keeps the choice as it was.
                  if (typed === undefined) return finish();
                  values[f.id] = "";
                  values[alternate.target] = typed;
                  item.currentValue = typed ? `command: ${typed}` : show("");
                  finish();
                },
                { hint: alternate.hint, asIs: true },
              );
              tui.requestRender();
              return;
            }
            if (f.verbatim || !TYPE_IT.has(v)) return finish(v);
            now = hintedField("", finish, {});
            tui.requestRender();
          };
          const loaded = (options: string[] | undefined) => {
            if (!options) {
              now = f.folder
                ? folderField(value, finish, f)
                : hintedField(value, finish, {
                    hint: f.hint,
                    asIs: f.verbatim,
                    emptyValue: f.emptyValue,
                  });
              return;
            }
            if (!options.length && f.empty) {
              const empty = f.empty;
              now = {
                render: () => [dim(empty), "", dim("Enter/Esc back")],
                handleInput: (key) => {
                  if (
                    matchesKey(key, Key.enter) ||
                    matchesKey(key, Key.escape)
                  ) {
                    finish();
                  }
                },
                invalidate() {},
              };
              return;
            }
            // The last pick can turn the list into a text box: a git ref,
            // a model, or this row's command.
            now = picker(
              words(options),
              alternate && values[alternate.target]
                ? alternate.sentinel
                : value,
              choose,
              () => finish(),
            );
          };
          if (pick instanceof Promise) {
            void pick.then(
              (options) => {
                if (!open || !owner || panel?.body !== owner) return;
                loaded(options);
                tui.requestRender();
              },
              (err) => {
                if (!open || !owner || panel?.body !== owner) return;
                if (panel) {
                  panel.error = `cannot load ${f.label}: ${printable((err as Error).message)}`;
                }
                finish();
                tui.requestRender();
              },
            );
          } else {
            loaded(pick);
          }
          return {
            render: (w) => now.render(w),
            handleInput: (k) => now.handleInput?.(k),
            invalidate: () => now.invalidate(),
          };
        },
      };
      return item;
    });
    items.push({
      id: "",
      label: go,
      currentValue: "",
      values: [""],
      ...(goDescription && { description: goDescription }),
    });
    const list = new SettingsList(
      items,
      panelRoom(),
      SETTINGS_THEME,
      (id, v) => {
        if (id) {
          const next = verbatim.has(id) || v !== "–" ? v : "";
          values[id] = next;
          const alternate = fields.find((f) => f.id === id)?.command;
          if (alternate) values[alternate.target] = "";
          const item = items.find((i) => i.id === id);
          if (item) item.currentValue = (shown.get(id) ?? show)(next);
        } else {
          const c = command(values);
          if (!("error" in c)) void run(c);
          else if (panel) {
            panel.error = c.error;
            tui.requestRender();
          }
        }
      },
      back,
    );
    showPanel(title, list);
  };

  /** The harness row: `–`, the ready harnesses (#367), then `command…` to
   *  type a command. A typed-agent text box while harness states are
   *  unavailable: the daemon has no `GET /harnesses`, it has not answered
   *  or failed, or an old daemon sent no states. `–` is no harness for an
   *  empty room or a command; a loop's empty harness is its default, claude. */
  const harnessField = () => ({
    id: "agent",
    label: "harness",
    value: "",
    hint: "e.g. pi, claude, opencode",
    command: {
      sentinel: COMMAND,
      target: "cmd",
      hint: "e.g. pi-acp or node mock-agent.mjs",
    },
    // Read when the row opens, not when the form opens: a find or install
    // can land while the form is already on screen (#367).
    pick: () =>
      ready !== undefined && harnessStatesKnown
        ? ["–", ...ready, COMMAND]
        : undefined,
  });

  /** The model row (M9-5): the chosen harness's saved models, then
   *  `other model…` to type one. A text box when it has none saved, such as
   *  a `command`. `–` is the harness's own model. */
  const modelField = () => ({
    id: "model",
    label: "model",
    value: "",
    pick: (v: Record<string, string>) => {
      const saved = v.cmd ? undefined : models.get(v.agent ?? "");
      return saved && ["–", ...saved, OTHER_MODEL];
    },
  });

  /**
   * `/new`, `/loop`, `/config`, or `/chat` or `/add` with an agent's own
   * folder (M11-2), in a folder the daemon has not added: ask,
   * in the pop-up, and on yes add its repository and go on in one step
   * (`then`: open the room, or the config form). The question is ours, from
   * the code: the daemon's message is advice for a program.
   */
  const askToAdd = (cwd: string, then: () => Promise<unknown>) => {
    const back = panel;
    const toForm = () => {
      if (back) showPanel(back.title, back.body);
      else hidePanel();
    };
    const items = [
      { value: "add", label: "add and open" },
      { value: "back", label: back ? "back to the form" : "cancel" },
    ];
    pickList(
      "folder not added",
      items,
      undefined,
      async (v) => {
        if (v !== "add") return toForm();
        let added: Awaited<ReturnType<typeof call<RepoAdded>>>;
        await fresh();
        try {
          added = await call<RepoAdded>(d, "/repos", {
            method: "POST",
            body: { path: cwd },
          });
        } catch {
          // A restart: the screen waits for the daemon (M6-7d).
          if (panel) panel.error = NO_DAEMON;
          else say(`! ${NO_DAEMON}`);
          tui.requestRender();
          return;
        }
        if (!added.ok) {
          if (panel) panel.error = added.error.message;
          tui.requestRender();
          return;
        }
        await then();
      },
      toForm,
    );
    if (panel)
      // The daemon adds the whole repository the folder is in.
      panel.error = `${cwd} is not added to the daemon. Add its repository?`;
    tui.requestRender();
  };

  const addForm = (back: () => void = hidePanel) => {
    const r = rooms.get(view().roomId);
    if (!r || isChat(r)) {
      say(`! ${r ? ADD_IN_CHAT : "no room: open one first"}`);
      return setStatus();
    }
    const others = roster(r.state).map((p) => `@${p.name}`);
    form(
      "add agent",
      [
        harnessField(),
        { id: "name", label: "name", value: "" },
        {
          id: "role",
          label: "role",
          value: "none",
          pick: ["none", ...ROLES],
        },
        { id: "mode", label: "mode", value: "auto", pick: MODES },
        modelField(),
        {
          id: "base",
          label: "base",
          value: "HEAD",
          pick: ["HEAD", ...others, OTHER_REF],
        },
        ownFolderField(r.entry.cwd, "Empty = room's folder"),
      ],
      "add",
      (v) => {
        const cwd = ownFolder(v.cwd);
        if (cwd === null) return { error: FOLDER_GONE };
        return {
          verb: "add",
          agent: {
            agent: v.agent,
            cmd: v.cmd,
            name: v.name,
            role: v.role === "none" ? undefined : v.role,
            mode: v.mode,
            model: v.model || undefined,
            base: v.base === "HEAD" ? undefined : v.base,
            cwd:
              cwd === undefined || cwd === folder(r.entry.cwd)
                ? undefined
                : cwd,
          },
        };
      },
      back,
    );
  };

  /** An agent's own folder (M11-2, #650): `/add` shows and edits the room's
   *  folder; `/chat` keeps `–` for a scratch folder. */
  const ownFolderField = (roomCwd?: string, hint?: string) => ({
    id: "cwd",
    label: "folder",
    value: roomCwd ?? "",
    folder: true as const,
    hint,
    emptyValue: roomCwd,
  });
  /** The field's value as `cwd`: undefined when empty, `null` when it
   *  cannot be read. */
  const ownFolder = (typed: string | undefined) =>
    typed ? (folder(typed) ?? null) : undefined;

  /** A new chat (M11-1, M11-15): `POST /chats`, from any view. */
  const chatForm = (back: () => void = hidePanel) =>
    form(
      "new chat",
      [
        harnessField(),
        { id: "name", label: "name", value: "" },
        { id: "mode", label: "mode", value: "auto", pick: MODES },
        modelField(),
        ownFolderField(undefined, "Leave empty for a scratch folder"),
      ],
      "start",
      (v) => {
        const cwd = ownFolder(v.cwd);
        if (cwd === null) return { error: FOLDER_GONE };
        return {
          verb: "chat",
          agent: {
            agent: v.agent,
            cmd: v.cmd,
            name: v.name,
            mode: v.mode,
            model: v.model || undefined,
            cwd,
          },
        };
      },
      back,
    );

  const newForm = (back: () => void = hidePanel) =>
    form(
      "new room",
      [
        {
          id: "cwd",
          label: "folder",
          value: folder() ?? "",
          folder: true,
        },
        { id: "title", label: "title", value: "" },
        harnessField(),
        { id: "name", label: "name", value: "" },
        modelField(),
      ],
      "open",
      (v) => {
        const cwd = folder(v.cwd);
        if (!cwd) return { error: FOLDER_GONE };
        // As `/new --model` alone is refused: an empty room has no agent
        // to set it on.
        if (v.model && !v.agent && !v.cmd) {
          return { error: "a model needs a harness or a command" };
        }
        return {
          verb: "new",
          body: {
            cwd,
            title: v.title || undefined,
            agents:
              v.agent || v.cmd
                ? [
                    {
                      agent: v.agent,
                      cmd: v.cmd,
                      name: v.name,
                      model: v.model || undefined,
                      role: "developer",
                    },
                  ]
                : [],
          },
        };
      },
      back,
    );

  /** `/loop` as a form (M9-5d). The recipe list and its empty state belong
   *  to the folder at the moment the row opens, not to the form's first cwd. */
  const loopForm = (back: () => void = hidePanel) => {
    let listedFolder: string | undefined;
    let listedFolders: string[] = [];
    let recipeNames: string[] = [];
    form(
      "loop",
      [
        {
          id: "cwd",
          label: "folder",
          value: folder() ?? "",
          folder: true,
          verbatim: true,
        },
        {
          id: "recipe",
          label: "recipe",
          value: "",
          empty: "no recipes",
          verbatim: true,
          pick: async (v) => {
            const cwd = folder(v.cwd);
            if (!cwd) throw new Error(FOLDER_GONE);
            const found = await listRecipes(d, cwd);
            if (!found.ok) throw new Error(found.error.message);
            const names = found.body.recipes
              .filter((r) => r.wins)
              .map((r) => r.name);
            // A late read for a folder the person already left must not
            // validate a submission for the folder now in the form.
            if (folder(v.cwd) === cwd) {
              listedFolder = cwd;
              listedFolders = found.body.folders;
              recipeNames = names;
            }
            return names;
          },
        },
        { id: "task", label: "task", value: "", verbatim: true },
        { id: "note", label: "note", value: "", verbatim: true },
        harnessField(),
        modelField(),
      ],
      "start",
      (v) => {
        const cwd = folder(v.cwd);
        if (!cwd) return { error: FOLDER_GONE };
        if (!v.task.trim()) return { error: "a task is required" };
        if (listedFolder !== cwd) {
          return {
            error: "open the recipe row and choose one for this folder",
          };
        }
        // A guard only: the package ships `starter` (M10-4), so the list and
        // this refusal are empty only when an install lost `assets/loops/`.
        if (!recipeNames.length) {
          return {
            error: `no recipes: looked in ${listedFolders.join(" and ")}`,
          };
        }
        if (!recipeNames.includes(v.recipe)) {
          return { error: "choose a recipe from the list" };
        }
        return loopCommand({
          recipe: v.recipe,
          task: v.task,
          note: v.note,
          agent: v.agent,
          cmd: v.cmd,
          model: v.model,
          cwd,
        });
      },
      back,
    );
  };

  /** A config row's value as the form shows it: the file's, then what is
   *  in use and why; after an edit, that it is not saved yet. */
  const configShown = (row: ConfigRow) => (v: string) => {
    const was = valueText(row.file);
    if (v.trim() !== was) {
      return `${v || "–"} (unsaved${v ? "" : `: default ${valueText(row.default)}`})`;
    }
    if (row.source === "default")
      return `– (default ${valueText(row.default)})`;
    if (row.source === "config") return `${v} (config)`;
    return `${v || "–"} (env ${valueText(row.value)} wins)`;
  };

  /** What a config row says while it is selected. */
  const configNote = (row: ConfigRow) =>
    [
      `in use: ${valueText(row.value)}, ${sourceText(row)}.`,
      row.source === "env"
        ? "The file value applies once the variable is unset."
        : "",
      row.key === "linkPaths"
        ? 'A JSON array of relative paths, such as ["node_modules"].'
        : "",
      `Blank removes it from the file; the default is ${valueText(row.default)}.`,
    ]
      .filter(Boolean)
      .join(" ");

  /**
   * `/config` (M10-5): the project config of the room on screen, or of the
   * folder the chat screen started in when no room is open. A chat refuses
   * it, as `parseChatCommand` does. Each row is the
   * file's value, and Enter edits it; the save row sends only the changed
   * keys. A safe invalid file opens with its refusal above the rows and
   * saves through `PUT /config`, so the whole invalid file is replaced.
   */
  const configForm = async (back: () => void = hidePanel): Promise<void> => {
    const open = rooms.get(view().roomId);
    const opening = panelGeneration;
    const fail = (text: string) => {
      if (panel) {
        panel.error = text;
        tui.requestRender();
      } else {
        say(`! ${text}`);
        setStatus();
      }
    };
    if (open && isChat(open)) return fail(CHAT_NO_CONFIG);
    const cwd = open ? open.entry.cwd : folder();
    if (!cwd) return fail(FOLDER_GONE);
    await fresh();
    if (panelGeneration !== opening) return;
    let r: Awaited<ReturnType<typeof readConfig>>;
    try {
      r = await readConfig(d, cwd);
    } catch {
      if (panelGeneration !== opening) return;
      return fail(NO_DAEMON);
    }
    if (panelGeneration !== opening) return;
    if (!r.ok) {
      if (r.error.code === "repo_not_added") {
        return askToAdd(cwd, () => configForm(back));
      }
      return fail(r.error.message);
    }
    const { rows, root, invalid } = r.body;
    form(
      `config · ${printable(root)}`,
      rows.map((row) => ({
        id: row.key,
        label: row.key,
        value: valueText(row.file),
        verbatim: true as const,
        shown: configShown(row),
        description: printable(configNote(row)),
      })),
      "save",
      (v) => ({
        verb: "config",
        cwd,
        patch: configPatch(rows, v),
        ...(invalid !== undefined && { replace: true as const }),
      }),
      back,
      invalid === undefined
        ? `Saves only the changed keys to ${printable(r.body.path)}; ${CONFIG_APPLIES}.`
        : `Replaces the invalid file at ${printable(r.body.path)}; any key you do not enter is removed; ${CONFIG_APPLIES}.`,
    );
    if (invalid !== undefined && panel) {
      panel.notice = configInvalidRefusal(invalid);
      tui.requestRender();
    }
  };

  return {
    get panel() {
      return panel;
    },
    hidePanel,
    showPanel,
    focusPanel,
    words,
    menu,
    pickModel,
    pickLevel,
    pickLogo,
    showHelp,
    showSetup,
    setupDone,
    atStart,
    newForm,
    addForm,
    chatForm,
    loopForm,
    configForm,
    askToAdd,
  };
}

export { border, panelParts };
