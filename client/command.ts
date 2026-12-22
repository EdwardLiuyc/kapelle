/**
 * Room and roster commands (M4-5): what a person types in the composer, and
 * the one route each command calls.
 *
 * **Both screens and the pop-up forms go through here**, so they cannot
 * differ (S8). `parseCommand` turns typed text into a `Command`; a form
 * builds the same `Command` from its fields; `runCommand` sends the routes it
 * names.
 *
 * **A participant command starts with `@name`**, as a message does (R43):
 * `@bob /mode ask`. With no mention it is refused, and never falls back to
 * the orchestrator, so a bare `/remove` cannot drop it. In a chat, a bare
 * participant command goes to its one agent. Room
 * commands (`/new`, `/add`, `/chat`, `/loop`, `/title`, `/cap`, `/dismiss`,
 * `/delete`, `/exit` (`/quit`), `/help`, `/term`, `/setup`, `/config`, `/logo`)
 * ignore a mention, so they work after a thread's pre-filled `@name`.
 *
 * **`/logo` is the screen's own** (#652): it sends no route. Alone it opens
 * the pick list; with a name it switches at once. A name not in `LOGOS` is
 * refused here, with the names (`client/tui.ts`).
 *
 * **`/chat` starts a chat** (M11-1, M11-15): `POST /chats`, from any view.
 *
 * **A chat has its own commands** (M11-15): `parseChatCommand` and
 * `runChatCommand`. A chat is one agent with no roster, title, cap or
 * project, so a participant command needs no `@name`, and `/add`, `/title`,
 * `/cap`, `/role`, `/ff`, `/dismiss`, `/delete` and `/config` are refused
 * before any request. Its `/remove` removes the chat.
 *
 * **`/chat` and `/add` take `--cwd`** (M11-2): that agent's own folder. With
 * none, `/add` uses the room's folder and `/chat` gets a scratch folder.
 *
 * **`/config` is always a form** (M10-5): the project config of the room on
 * screen, or of the folder the chat screen started in. Its save is the
 * `config` route command:
 * changed keys through `PATCH`, or a whole-file `PUT` after an invalid view
 * (`client/config.ts`).
 *
 * **`/loop` is `/new` with a start** (M8-5, M11-6): a room titled
 * `<recipe>-<task>`, the orchestrator `po` in `auto`, and its first message
 * from the daemon (`client/loop.ts`). `kapelle loop` builds the same command with
 * `loopCommand`, so the CLI and both screens cannot differ. A `--model` the
 * orchestrator is not confirmed on sends no start (M9-5c): it would work at
 * once on another model. The room stays, as for `kapelle room add`.
 *
 * **The screen never guesses** (M4-5). A value the daemon checks (a role, a
 * mode, a harness) is sent as typed, and a refusal is the daemon's own
 * `message`. Only the shape of the line is checked here.
 *
 * Only a known verb is a command. `/usr/bin is slow` is a message, as it was
 * before M4-5.
 *
 * Quotes go around a value, not the whole option: `--cmd "node x.mjs"`.
 * `--cmd="node x.mjs"` splits at the space. A command path with spaces needs
 * nested quotes because the daemon splits `cmd` again:
 * `/add --cmd "'C:\Program Files\nodejs\node.exe'"`.
 */

import { parseArgs } from "node:util";
import { words } from "../shared/words.ts";
import { CONFIG_APPLIES, type ConfigPatch } from "./config.ts";
import type {
  ArchivedChat,
  ChatDto,
  ConfigView,
  DeletePreview,
  MessageAccepted,
  ParticipantDto,
  RoomDto,
} from "./contract.ts";
import { call, type DaemonAddress, type Reply } from "./daemon.ts";
import { FOLDER_GONE, folderToSend } from "./folder.ts";
import { loopMessage } from "./loop.ts";
import { fold, MENTION, type Named, targetOf } from "./mention.ts";
import { printable } from "./room.ts";
import { isLogo, LOGOS, type Logo } from "./tui.ts";

/** One agent, as `POST /rooms` and `POST /rooms/:id/agents` take it. A
 *  `base` of `@name` is that participant's branch, looked up at send. */
interface AgentSpec {
  agent?: string;
  cmd?: string;
  name?: string;
  role?: string;
  mode?: string;
  base?: string;
  /** Its own folder on the daemon's disk; `folderToSend` chooses its form
   *  (M11-2, M11-5). */
  cwd?: string;
  /** The harness checks the id (M9-5); the screen sends it as typed. */
  model?: string;
  /** The daemon sends it only when the model lists it; a join still succeeds (M9-9). */
  thoughtLevel?: string;
}

/** A `POST /rooms` body. */
interface NewRoom {
  cwd: string;
  title?: string;
  agents?: AgentSpec[];
}

/** Where an agent's commands go: a room, or a chat (M11-15). */
export type Place = { roomId: string } | { chatId: string };

/** One agent's route: a room participant's, or a chat's. Both have the
 *  same tails: `/messages`, `/diff`, `/turns/current/cancel`. */
export const agentPath = (place: Place, agentId: string) =>
  "chatId" in place
    ? `/chats/${place.chatId}`
    : `/rooms/${place.roomId}/agents/${agentId}`;

/** A command that calls a route. */
export type RouteCommand =
  | { verb: "new"; body: NewRoom }
  | { verb: "chat"; agent: AgentSpec }
  | { verb: "loop"; body: NewRoom; recipe: string; task: string; note?: string }
  | { verb: "add"; agent: AgentSpec }
  | { verb: "dismiss" }
  | { verb: "delete" }
  | { verb: "title"; title: string }
  | { verb: "cap"; turnCap: number }
  | { verb: "config"; cwd: string; patch: ConfigPatch; replace?: true }
  | { verb: "remove"; id: string; name: string }
  | { verb: "cancel"; id: string; name: string }
  | {
      verb: "forward";
      id: string;
      name: string;
      fromId: string;
      fromName: string;
    }
  | {
      verb: "patch";
      id: string;
      name: string;
      change: {
        name?: string;
        role?: string | null;
        mode?: string;
        model?: string;
        thoughtLevel?: string;
      };
    };

type PatchCommand = Extract<RouteCommand, { verb: "patch" }>;
type PatchChange = PatchCommand["change"];

/** The folder a command asks the daemon for, which it refuses
 *  `repo_not_added` until it is added: a room's, or an agent's own (M11-2). */
export function commandFolder(c: RouteCommand): string | undefined {
  if (c.verb === "new" || c.verb === "loop") return c.body.cwd;
  if (c.verb === "chat" || c.verb === "add") return c.agent.cwd;
  return undefined;
}

/** What a typed line is: a command, a form to open (a bare `/new`, `/add`,
 *  `/chat`, `/loop`, or `/config`), what an agent changed (`/diff`, M4-6),
 *  the person's shell (`/term`, M4-13), the installed agents (`/setup`,
 *  M9-3), the sidebar's logo (`/logo`, #652), or a line that is refused
 *  before any request. */
export type Command =
  | RouteCommand
  | { verb: "exit" }
  | { verb: "help" }
  | { verb: "term" }
  | { verb: "setup"; done: boolean }
  | { verb: "logo"; name?: Logo }
  | { verb: "form"; form: "new" | "add" | "chat" | "loop" | "config" }
  | { verb: "diff"; id: string; name: string; against: "head" | "base" }
  | { verb: "models"; id: string; name: string }
  | { verb: "levels"; id: string; name: string }
  | {
      verb: "ff";
      id: string;
      name: string;
      from: { id: string; name: string };
    };

export const HELP = [
  "/new [harness] [--cmd c] [--name n] [--model id] [--title t] [--cwd dir]",
  "/add <harness> [--cmd c] [--name n] [--role r] [--mode m] [--model id] [--base @name|ref] [--cwd dir]",
  "/chat <harness> [--cmd c] [--name n] [--mode m] [--model id] [--cwd dir]",
  '/loop <recipe> <task> ["note"] [--agent h] [--cmd c] [--model id] [--cwd dir]',
  "/title <new title>",
  "/cap <n>",
  "@name /rename <new name>",
  "@name /role <role|none>",
  "@name /mode <ask|safe|auto>",
  "@name /model [id]",
  "@name /level [id]",
  "@name /cancel",
  "@name /remove",
  "@name /diff [base]",
  "@name /ff --from @name",
  "/setup [done]   /config   /term   /dismiss   /delete   /exit   /quit   /help",
  `/logo [${LOGOS.join("|")}]`,
  "/new, /add, /chat and /loop alone open forms, as /config does; ctrl+o opens the menu",
];

// The parsed verb is the runtime key; this lookup is intentionally open.
// pi-lens-ignore: no-known-value-widening
export const USAGE: Record<string, string> = {
  new: HELP[0] as string,
  add: HELP[1] as string,
  chat: HELP[2] as string,
  loop: HELP[3] as string,
  title: "usage: /title <new title>",
  cap: "usage: /cap <n>",
  rename: "usage: @name /rename <new name>",
  role: "usage: @name /role <role|none>",
  mode: "usage: @name /mode <ask|safe|auto>",
  model: "usage: @name /model [id]",
  level: "usage: @name /level [id]",
  cancel: "usage: @name /cancel",
  remove: "usage: @name /remove",
  diff: "usage: @name /diff [base]",
  ff: "usage: @name /ff --from @name",
  setup: "usage: /setup [done]",
  config: "usage: /config",
  logo: `usage: /logo [${LOGOS.join("|")}]`,
};

type AgentVerb =
  | "rename"
  | "role"
  | "mode"
  | "model"
  | "level"
  | "cancel"
  | "remove"
  | "diff"
  | "ff";
type ChangeVerb = Exclude<AgentVerb, "cancel" | "remove" | "diff" | "ff">;
type SimpleTargetVerb = Exclude<AgentVerb, "diff" | "ff">;
type RoomVerb =
  | "new"
  | "add"
  | "chat"
  | "loop"
  | "title"
  | "cap"
  | "dismiss"
  | "delete"
  | "exit"
  | "help"
  | "term"
  | "setup"
  | "config"
  | "logo";
type RoomVerbFamily = "untargeted" | "setting" | "simple" | "form";

// One owner for room-verb membership and family; the parser derives both.
const ROOM_VERB_FAMILY = {
  new: "form",
  add: "form",
  chat: "form",
  loop: "simple",
  title: "setting",
  cap: "setting",
  dismiss: "untargeted",
  delete: "untargeted",
  exit: "untargeted",
  help: "untargeted",
  term: "untargeted",
  setup: "simple",
  config: "simple",
  logo: "simple",
} satisfies Record<RoomVerb, RoomVerbFamily>;

const AGENT_VERB_MEMBERS = {
  rename: true,
  role: true,
  mode: true,
  model: true,
  level: true,
  cancel: true,
  remove: true,
  diff: true,
  ff: true,
} satisfies Record<AgentVerb, true>;

function isAgentVerb(verb: string): verb is AgentVerb {
  return Object.hasOwn(AGENT_VERB_MEMBERS, verb);
}

function roomVerbFamily(verb: string): RoomVerbFamily | undefined {
  return Object.hasOwn(ROOM_VERB_FAMILY, verb)
    ? ROOM_VERB_FAMILY[verb as RoomVerb]
    : undefined;
}

function formOptions(verb: "new" | "add" | "chat") {
  if (verb === "new") return ["cmd", "name", "model", "title", "cwd"];
  if (verb === "chat") return ["cmd", "name", "mode", "model", "cwd"];
  return ["cmd", "name", "role", "mode", "model", "base", "cwd"];
}

function changeFor(verb: ChangeVerb, value: string): PatchChange {
  if (verb === "rename") return { name: value };
  if (verb === "role") return { role: value === "none" ? null : value };
  if (verb === "model") return { model: value };
  if (verb === "level") return { thoughtLevel: value };
  return { mode: value };
}

/** The orchestrator's name in a loop's room. */
const ORCHESTRATOR = "po";

/**
 * A loop's start (M8-5) as a command: the room titled `<recipe>-<task>`, and
 * the orchestrator in `auto`, on claude unless `agent` or `cmd` names
 * another harness, and on `model` when one is given. The recipe is read when
 * the command runs, not here.
 * The task and the note are trimmed here, once, so `kapelle loop` and
 * `/loop` send the same; a blank note is none.
 */
export function loopCommand(o: {
  recipe: string;
  task: string;
  note?: string | undefined;
  agent?: string | undefined;
  cmd?: string | undefined;
  model?: string | undefined;
  cwd: string;
}): Extract<RouteCommand, { verb: "loop" }> {
  const task = o.task.trim();
  const note = o.note?.trim();
  const harness = {
    ...(o.cmd
      ? { ...(o.agent && { agent: o.agent }), cmd: o.cmd }
      : { agent: o.agent || "claude" }),
    ...(o.model && { model: o.model }),
  };
  return {
    verb: "loop",
    recipe: o.recipe,
    task,
    ...(note && { note }),
    body: {
      cwd: o.cwd,
      title: `${o.recipe}-${task}`,
      agents: [
        { ...harness, name: ORCHESTRATOR, role: "orchestrator", mode: "auto" },
      ],
    },
  };
}

/** Options and positionals, or the reason they do not parse. */
function options(
  args: string[],
  names: string[],
):
  | { values: Record<string, string | undefined>; positionals: string[] }
  | {
      error: string;
    } {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: Object.fromEntries(
        names.map((n) => [n, { type: "string" as const }]),
      ),
    });
    return {
      values: values as Record<string, string | undefined>,
      positionals,
    };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** `/add` in a chat: a chat has one agent (M11-1). */
export const ADD_IN_CHAT = "a chat is no room: use /chat for a new agent";

/** `/config` in a chat: it edits a room's project config (M11-1). A chat
 *  in a repository has one too; opening it from a chat is its own issue. */
export const CHAT_NO_CONFIG =
  "/config edits a room's project config: open a room first";

/** What a chat refuses before any request, by verb (M11-15). */
const NOT_IN_CHAT: Readonly<Record<string, string>> = {
  add: ADD_IN_CHAT,
  title: "a chat is no room: /title needs a room",
  cap: "a chat is no room: /cap needs a room",
  dismiss: "a chat is no room: /remove removes the chat",
  delete: "a chat is no room: /remove removes the chat",
  role: "a chat has no roles: /role needs a room",
  ff: "a chat has one agent: /ff needs a room",
  config: CHAT_NO_CONFIG,
};

type ParsedCommand = Command | { error: string };

function parseUntargeted(
  verb: string,
  args: string[],
): ParsedCommand | undefined {
  if (args.length) return undefined;
  if (verb === "exit") return { verb };
  if (verb === "dismiss") return { verb };
  if (verb === "delete") return { verb };
  if (verb === "help") return { verb };
  if (verb === "term") return { verb };
  return undefined;
}

function parseLoop(args: string[], remote: boolean): ParsedCommand {
  if (!args.length) return { verb: "form", form: "loop" };
  const o = options(args, ["agent", "cmd", "model", "cwd"]);
  if ("error" in o) return { error: `${o.error}; usage: ${USAGE.loop}` };
  const [recipe, task, note, ...extra] = o.positionals;
  // An empty model is a usage error, as in `kapelle loop` (M9-5c).
  if (!recipe || !task?.trim() || extra.length || o.values.model === "") {
    return { error: `usage: ${USAGE.loop}` };
  }
  const cwd = folderToSend(o.values.cwd, remote);
  if (!cwd) return { error: FOLDER_GONE };
  return loopCommand({ ...o.values, recipe, task, note, cwd });
}

function parseSimpleRoom(
  verb: string,
  args: string[],
  remote: boolean,
): ParsedCommand | undefined {
  if (verb === "logo") {
    const [name, ...extra] = args;
    if (extra.length || (name !== undefined && !isLogo(name))) {
      return { error: USAGE.logo as string };
    }
    return name === undefined ? { verb } : { verb, name };
  }
  if (verb !== "setup" && verb !== "config" && verb !== "loop") {
    return undefined;
  }
  if (verb === "setup") {
    // `/setup done` says "done" without the list.
    if (args.length > 1 || (args[0] !== undefined && args[0] !== "done")) {
      return { error: USAGE.setup as string };
    }
    return { verb, done: args[0] === "done" };
  }
  if (verb === "config") {
    return args.length
      ? { error: USAGE.config as string }
      : { verb: "form", form: "config" };
  }
  return parseLoop(args, remote);
}

interface RoomSettingInput {
  verb: string;
  args: string[];
  rest: string;
  head: string;
}

function parseRoomSetting({
  verb,
  args,
  rest,
  head,
}: RoomSettingInput): ParsedCommand | undefined {
  if (verb !== "title" && verb !== "cap") return undefined;
  if (verb === "title") {
    // The rest of the line: spaces inside a title stay. One pair of quotes
    // around the whole title, with no such quote inside, is quoting.
    const raw = rest.trimStart().slice(head.length).trim();
    const quoted = /^(["'])((?:(?!\1)[\s\S])*)\1$/.exec(raw);
    const title = (quoted?.[2] ?? raw).trim();
    return title ? { verb, title } : { error: USAGE.title as string };
  }
  if (args.length !== 1) return { error: USAGE.cap as string };
  const turnCap = Number(args[0]);
  return Number.isFinite(turnCap)
    ? { verb, turnCap }
    : { error: USAGE.cap as string };
}

function parseAgentSpec(
  verb: "add" | "chat",
  agent: string | undefined,
  values: Record<string, string | undefined>,
  own: string | undefined,
): ParsedCommand {
  const { cmd, name, mode, role, base, model } = values;
  if (verb === "chat") {
    return {
      verb,
      agent: { agent, cmd, name, mode, model, ...(own && { cwd: own }) },
    };
  }
  // `none` is no role, as in `@name /role none` and the form.
  const spec: AgentSpec = {
    agent,
    cmd,
    name,
    role: role === "none" ? undefined : role,
    mode,
    model,
    base,
    ...(own && { cwd: own }),
  };
  return { verb, agent: spec };
}

function parseNewRoom(
  agent: string | undefined,
  values: Record<string, string | undefined>,
  remote: boolean,
): ParsedCommand {
  const { cmd, name, title, cwd, model } = values;
  if (!agent && !cmd && (name || model)) {
    const flag = name ? "--name" : "--model";
    return { error: `${flag} needs a harness or --cmd; ${USAGE.new}` };
  }
  const folder = folderToSend(cwd, remote);
  if (!folder) return { error: FOLDER_GONE };
  return {
    verb: "new",
    body: {
      cwd: folder,
      title,
      agents:
        agent || cmd ? [{ agent, cmd, name, model, role: "developer" }] : [],
    },
  };
}

function parseAgentForm(
  verb: string,
  args: string[],
  remote: boolean,
): ParsedCommand | undefined {
  if (verb !== "new" && verb !== "add" && verb !== "chat") return undefined;
  if (!args.length) return { verb: "form", form: verb };
  const names = formOptions(verb);
  const o = options(args, names);
  if ("error" in o) return { error: `${o.error}; ${USAGE[verb]}` };
  // Typed empty models are usage errors; forms keep empty as no model (#466).
  if (o.values.model === "") return { error: USAGE[verb] as string };
  const [agent, ...extra] = o.positionals;
  if (extra.length) return { error: `one harness only; ${USAGE[verb]}` };
  const cwd = o.values.cwd;
  // `/chat` and `/add` send a folder only when one was typed (M11-2).
  const own = cwd === undefined ? undefined : folderToSend(cwd, remote);
  if (cwd !== undefined && !own) return { error: FOLDER_GONE };
  if (verb === "new") return parseNewRoom(agent, o.values, remote);
  return parseAgentSpec(verb, agent, o.values, own);
}

function parseForward(
  args: string[],
  roster: readonly Named[],
  id: string,
  name: string,
): ParsedCommand {
  const o = options(args, ["from"]);
  if ("error" in o) return { error: `${o.error}; ${USAGE.ff}` };
  const [extra, ...more] = o.positionals;
  const source = o.values.from;
  if (extra !== undefined || more.length > 0 || !source?.startsWith("@")) {
    return { error: USAGE.ff as string };
  }
  const wanted = fold(source.slice(1));
  const from = roster.find((p) => fold(p.name) === wanted);
  if (!from) return { error: `no participant named ${source}` };
  return {
    verb: "ff",
    id,
    name,
    from: { id: from.id, name: from.name },
  };
}

interface TargetInput {
  verb: AgentVerb;
  args: string[];
  rest: string;
  text: string;
  mention: RegExpExecArray | null;
  roster: readonly Named[];
  direct?: string;
}

function targetFor({
  verb,
  rest,
  text,
  mention,
  roster,
  direct,
}: TargetInput): ReturnType<typeof targetOf> {
  if (mention) return targetOf(text, roster);
  if (!direct) return { error: `name the agent: @name /${verb}` };
  return { id: direct, text: rest };
}

function parseDiff(args: string[], id: string, name: string): ParsedCommand {
  // What is not committed, or with `base` the whole branch.
  if (args.length > 1 || (args[0] !== undefined && args[0] !== "base")) {
    return { error: USAGE.diff as string };
  }
  return { verb: "diff", id, name, against: args[0] ? "base" : "head" };
}

function parseSimpleTarget(
  { verb, args }: TargetInput & { verb: SimpleTargetVerb },
  id: string,
  name: string,
): ParsedCommand {
  if (verb === "cancel") {
    return args.length ? { error: USAGE.cancel as string } : { verb, id, name };
  }
  if (verb === "remove") {
    return args.length ? { error: USAGE.remove as string } : { verb, id, name };
  }
  // The live list with no id (M9-6, M9-9).
  if (verb === "model" && !args.length) return { verb: "models", id, name };
  if (verb === "level" && !args.length) return { verb: "levels", id, name };
  if (args.length !== 1) return { error: USAGE[verb] as string };
  const value = args[0] as string;
  return { verb: "patch", id, name, change: changeFor(verb, value) };
}

function parseTargeted(input: TargetInput): ParsedCommand {
  const { verb, args, roster } = input;
  const t = targetFor(input);
  if ("error" in t) return t;
  const target = roster.find((p) => p.id === t.id);
  const name = target?.name ?? t.id;
  const id = t.id;
  if (verb === "ff") return parseForward(args, roster, id, name);
  if (verb === "diff") return parseDiff(args, id, name);
  return parseSimpleTarget({ ...input, verb }, id, name);
}

/** A typed line's parts: the mention, the rest, and its first word. */
function split(input: string) {
  const text = input.trim();
  const m = MENTION.exec(text);
  const rest = m ? text.slice(m[0].length) : text;
  const [head = "", ...args] = words(rest);
  return { text, m, rest, head, args };
}

/**
 * The command a typed line is, or `undefined` for a message. `{ error }` is
 * a command refused before any request; the screen shows it and gives the
 * text back. `direct` is a chat's agent id, used by a command with no
 * mention. `remote` is a daemon named in `client.json`: a typed `--cwd` goes
 * as typed (`client/folder.ts`).
 */
export function parseCommand(
  input: string,
  roster: readonly Named[],
  direct?: string,
  remote = false,
): ParsedCommand | undefined {
  const { text, m, rest, head, args } = split(input);
  if (!head.startsWith("/")) return undefined;
  // `/quit` is an alias of `/exit`; both end the chat screen.
  const typed = head.slice(1);
  const verb = typed === "quit" ? "exit" : typed;

  const family = roomVerbFamily(verb);
  switch (family) {
    case "untargeted":
      return parseUntargeted(verb, args);
    case "setting":
      return parseRoomSetting({ verb, args, rest, head });
    case "simple":
      return parseSimpleRoom(verb, args, remote);
    case "form":
      return parseAgentForm(verb, args, remote);
    case undefined:
      break;
    default: {
      const unhandled: never = family;
      return unhandled;
    }
  }
  if (!isAgentVerb(verb)) return undefined;
  return parseTargeted({
    verb,
    args,
    rest,
    text,
    mention: m,
    roster,
    direct,
  });
}

/**
 * The command a line typed in a chat is (M11-15), as `parseCommand` reads
 * it: a participant command goes to `agent` with no `@name`. A verb that
 * needs a room is refused here, by the chat's own rules, before it parses.
 */
export function parseChatCommand(
  input: string,
  agent: Named,
  remote = false,
): ParsedCommand | undefined {
  const { head } = split(input);
  const refusal = head.startsWith("/") ? NOT_IN_CHAT[head.slice(1)] : undefined;
  if (refusal) return { error: refusal };
  return parseCommand(input, [agent], agent.id, remote);
}

/** What a route said: a line for the status bar, or the daemon's refusal. */
export type Outcome =
  | {
      ok: true;
      line: string;
      room?: RoomDto;
      participant?: ParticipantDto;
      chat?: ChatDto;
    }
  | { ok: false; code: string; message: string; room?: RoomDto };

const refused = (message: string, code = "", room?: RoomDto): Outcome => ({
  ok: false,
  code,
  message,
  ...(room && { room }),
});

/** What `DELETE /rooms/:id` would remove from git (since 1.15). */
export const deletePreview = (
  d: DaemonAddress,
  roomId: string,
): Promise<Reply<DeletePreview>> =>
  call<DeletePreview>(d, `/rooms/${roomId}/delete-preview`);

/** The preview as rows both screens can draw. A branch says `all merged`
 *  when the delete would not make any of its commits unreachable. */
export function deletePreviewLines(preview: DeletePreview): string[] {
  if (preview.branches.length === 0)
    return ["no room-owned branches would be removed"];
  return preview.branches.flatMap((b) => {
    const who = b.participant
      ? printable(b.participant)
      : "no current participant";
    const n = b.total;
    let state = "all merged";
    if (n > 0) state = `${n} unmerged commit${n === 1 ? "" : "s"}`;
    const more = b.total - b.commits.length;
    const suffix = more === 1 ? "" : "s";
    const moreRows = more > 0 ? [`  … and ${more} more commit${suffix}`] : [];
    return [
      `${state} · ${who}`,
      `  ${printable(b.branch)}`,
      ...b.commits.map(
        (commit) => `  ${commit.sha.slice(0, 8)} ${printable(commit.subject)}`,
      ),
      ...moreRows,
    ];
  });
}

/** An agent spec as the daemon takes it: empty fields left out, and a
 *  `base` of `@name` turned into that participant's branch. */
async function agentBody(
  d: DaemonAddress,
  roomId: string,
  a: AgentSpec,
): Promise<{ body: Record<string, string> } | Outcome> {
  const body = Object.fromEntries(
    Object.entries(a).filter(([, v]) => v !== undefined && v !== ""),
  ) as Record<string, string>;
  if (!body.base?.startsWith("@")) return { body };
  const r = await call<RoomDto>(d, `/rooms/${roomId}`);
  if (!r.ok) return refused(r.error.message, r.error.code);
  const want = fold(body.base.slice(1));
  const p = r.body.participants.find((q) => fold(q.name) === want);
  if (!p) return refused(`no participant named ${body.base}`);
  if (!p.branch) return refused(`${p.name} has no branch to start from`);
  body.base = p.branch;
  return { body };
}

/** Whether the reply confirms the model asked for. Asking for none is
 *  always confirmed; asking for one needs the participant's matching model. */
export const modelConfirmed = (
  asked: string | undefined,
  p: ParticipantDto | undefined,
): boolean => !asked || asked === p?.model;

/** Why a model did not land, the same words for `kapelle room add` and
 *  `/loop` (M9-5b, M9-5c): the model asked for, then the one in use or none. */
export const notConfirmedOn = (
  asked: string | undefined,
  p: ParticipantDto | undefined,
) =>
  `is not confirmed on the model "${asked}"; ${p?.model ? `it runs on "${p.model}"` : "it has no model"}`;

/** A model the reply does not confirm still adds the agent (M9-5): the
 *  line says so at once. It claims neither why nor what runs: a set that
 *  timed out may still apply, and a harness may rename the id. The room's
 *  notice says both, the one place that saw them. */
const notOn = (asked: string | undefined, p: ParticipantDto | undefined) =>
  modelConfirmed(asked, p) ? "" : `; ! not confirmed on the model "${asked}"`;

/** What `@name /model <id>` did (M9-6). An idle harness answered before
 *  the reply; a busy one, or one with no harness, hears of it later. As
 *  `notOn`, the line never says why a model is not in use: the room's
 *  notice does. */
function modelChanged(name: string, asked: string, p: ParticipantDto) {
  if (asked === p.model) return `${name} now runs on the model "${asked}"`;
  if (p.status === "busy") {
    return `${name} gets the model "${asked}" before its next turn`;
  }
  if (p.status !== "idle") {
    return `${name} gets the model "${asked}" when it starts again`;
  }
  return `! ${name} is not confirmed on the model "${asked}"`;
}

/** What `@name /level <id>` did (M9-9), as `modelChanged`. The daemon
 *  refused an unlisted level already, so a level not in use here waits, or
 *  was refused by the harness, which the room's notice says. */
function levelChanged(name: string, asked: string, p: ParticipantDto) {
  if (asked === p.thoughtLevel) {
    return `${name} now thinks at the level "${asked}"`;
  }
  if (p.status === "busy") {
    return `${name} gets the thinking level "${asked}" before its next turn`;
  }
  if (p.status !== "idle") {
    return `${name} gets the thinking level "${asked}" when it starts again`;
  }
  return `! ${name} is not confirmed on the thinking level "${asked}"`;
}

/** One participant, or a chat's agent, as the daemon has it now: its live
 *  models for `@name /model` (M9-6). A refusal is the daemon's own message. */
export async function participantNow(
  d: DaemonAddress,
  place: Place,
  id: string,
): Promise<{ ok: true; p: ParticipantDto } | { ok: false; message: string }> {
  if ("chatId" in place) {
    const r = await call<ChatDto>(d, agentPath(place, id));
    return r.ok
      ? { ok: true, p: r.body.agent }
      : { ok: false, message: r.error.message };
  }
  const r = await call<ParticipantDto>(d, agentPath(place, id));
  return r.ok
    ? { ok: true, p: r.body }
    : { ok: false, message: r.error.message };
}

/** `@name /model` as lines: the model in use, then the live list, the one
 *  in use marked. A participant with no harness running has no list. */
export function modelLines(p: ParticipantDto): string[] {
  if (!p.models?.length) {
    const on = p.model ? `; it runs on "${p.model}"` : "";
    return [
      printable(
        p.status === "idle" || p.status === "busy"
          ? `${p.name} lists no models${on}`
          : `${p.name} has no harness running; its list shows after its next start`,
      ),
    ];
  }
  return [
    printable(
      p.model ? `${p.name} runs on "${p.model}"` : `${p.name}'s models`,
    ),
    ...p.models.map((m) =>
      printable(
        `${m.id === p.model ? "*" : " "} ${m.id}${m.name && m.name !== m.id ? `  ${m.name}` : ""}`,
      ),
    ),
    `@${printable(p.name)} /model <id> picks one`,
  ];
}

/** `@name /level` as lines (M9-9), as `modelLines`: the level in use,
 *  then the model's levels, the one in use marked. */
export function levelLines(p: ParticipantDto): string[] {
  if (!p.thoughtLevels?.length) {
    let detail: string;
    if (p.status === "idle" || p.status === "busy") {
      const model = p.model ? ` on the model "${p.model}"` : "";
      detail = `${p.name} has no thinking level${model}`;
    } else {
      detail = `${p.name} has no harness running; its levels show after its next start`;
    }
    return [printable(detail)];
  }
  return [
    printable(
      p.thoughtLevel
        ? `${p.name} thinks at "${p.thoughtLevel}"`
        : `${p.name}'s thinking levels`,
    ),
    ...p.thoughtLevels.map((l) =>
      printable(
        `${l.id === p.thoughtLevel ? "*" : " "} ${l.id}${l.name && l.name !== l.id ? `  ${l.name}` : ""}`,
      ),
    ),
    `@${printable(p.name)} /level <id> picks one`,
  ];
}

/** The line for an agent that joined: `did` is `added`, or `started a
 *  chat with`. */
function joinedLine(
  did: string,
  p: ParticipantDto,
  asked: string | undefined,
): string {
  const role = p.role ? `, ${p.role}` : "";
  const model = p.model ? `, ${p.model}` : "";
  return printable(
    `${did} ${p.name} (${p.harness}${role}, ${p.mode}${model})${notOn(asked, p)}`,
  );
}

/** `POST /rooms/:id/agents`, for `/add`. */
async function addAgent(
  d: DaemonAddress,
  roomId: string,
  agent: AgentSpec,
): Promise<Outcome> {
  const spec = await agentBody(d, roomId, agent);
  if (!("body" in spec)) return spec;
  const r = await call<ParticipantDto>(d, `/rooms/${roomId}/agents`, {
    method: "POST",
    body: spec.body,
  });
  if (!r.ok) return refused(r.error.message, r.error.code);
  return {
    ok: true,
    line: joinedLine("added", r.body, spec.body.model),
    participant: r.body,
  };
}

/** `POST /chats`, for `/chat` (M11-15): a new chat, from any view. */
async function startChat(d: DaemonAddress, agent: AgentSpec): Promise<Outcome> {
  const body = Object.fromEntries(
    Object.entries(agent).filter(([, v]) => v !== undefined && v !== ""),
  );
  const r = await call<ChatDto>(d, "/chats", { method: "POST", body });
  if (!r.ok) return refused(r.error.message, r.error.code);
  return {
    ok: true,
    line: joinedLine("started a chat with", r.body.agent, agent.model),
    participant: r.body.agent,
    chat: r.body,
  };
}

/**
 * Sends one command to its route. `roomId` is the room on screen; `/new`
 * needs none. Never throws for a refusal; a daemon that cannot be reached
 * throws as `fetch` does.
 */
function patchLine(c: PatchCommand, p: ParticipantDto): string {
  const { name, role, mode, model, thoughtLevel } = c.change;
  if (name !== undefined) return `renamed ${c.name} to ${p.name}`;
  if (role === null) return `${c.name} has no role`;
  if (role !== undefined) return `${c.name} is now ${p.role}`;
  if (model !== undefined) return modelChanged(c.name, model, p);
  if (thoughtLevel !== undefined) {
    return levelChanged(c.name, thoughtLevel, p);
  }
  return `${c.name} is now in ${mode} mode`;
}

type NewRoomCommand = Extract<RouteCommand, { verb: "new" }>;
type LoopRouteCommand = Extract<RouteCommand, { verb: "loop" }>;
type ConfigCommand = Extract<RouteCommand, { verb: "config" }>;
type RoomLifecycleCommand = Extract<
  RouteCommand,
  { verb: "dismiss" | "delete" | "title" | "cap" }
>;
type RosterCommand = Extract<
  RouteCommand,
  { verb: "add" | "remove" | "cancel" | "forward" | "patch" }
>;

async function openRoom(d: DaemonAddress, c: NewRoomCommand): Promise<Outcome> {
  const agents = c.body.agents?.map((a) =>
    Object.fromEntries(Object.entries(a).filter(([, v]) => v)),
  );
  const body = Object.fromEntries(
    Object.entries({ ...c.body, agents }).filter(([, v]) => v),
  );
  const r = await call<RoomDto>(d, "/rooms", { method: "POST", body });
  if (!r.ok) return refused(r.error.message, r.error.code);
  const off = notOn(c.body.agents?.[0]?.model, r.body.participants[0]);
  return {
    ok: true,
    line: printable(`opened room ${r.body.title ?? r.body.id}${off}`),
    room: r.body,
  };
}

async function startLoop(
  d: DaemonAddress,
  c: LoopRouteCommand,
): Promise<Outcome> {
  // The recipe first: a missing one opens no room.
  const start = await loopMessage(d, c.body.cwd, c);
  if (!start.ok) return refused(start.error.message, start.error.code);
  const r = await call<RoomDto>(d, "/rooms", {
    method: "POST",
    body: c.body,
  });
  if (!r.ok) return refused(r.error.message, r.error.code);
  const opened = `opened room ${printable(r.body.title ?? r.body.id)}`;
  const asked = c.body.agents?.[0]?.model;
  const po = r.body.participants[0];
  if (!modelConfirmed(asked, po)) {
    return refused(
      `${opened}, but ${ORCHESTRATOR} ` +
        printable(
          `${notConfirmedOn(asked, po)}. The room has no start. To drop the room: kapelle chat dismiss ${r.body.id}`,
        ),
      "model_not_confirmed",
      r.body,
    );
  }
  const sent = await call<MessageAccepted>(d, `/rooms/${r.body.id}/messages`, {
    method: "POST",
    body: { text: start.body.text },
  });
  if (!sent.ok) {
    return refused(
      `${opened}, but its first message failed: ${sent.error.message}`,
      sent.error.code,
      r.body,
    );
  }
  return {
    ok: true,
    line: `${opened}; ${ORCHESTRATOR} has the start`,
    room: r.body,
  };
}

async function saveConfig(
  d: DaemonAddress,
  c: ConfigCommand,
): Promise<Outcome> {
  const keys = Object.keys(c.patch);
  if (!keys.length) {
    return c.replace
      ? refused(
          "config: nothing entered; enter a value or fix the file by hand",
          "invalid_request",
        )
      : { ok: true, line: "config: nothing changed" };
  }
  const r = await call<ConfigView>(
    d,
    `/config?cwd=${encodeURIComponent(c.cwd)}`,
    { method: c.replace ? "PUT" : "PATCH", body: c.patch },
  );
  if (!r.ok) return refused(r.error.message, r.error.code);
  const line = c.replace
    ? `replaced ${printable(r.body.path)} with ${keys.join(", ")}; ${CONFIG_APPLIES}`
    : `saved ${keys.join(", ")} to ${printable(r.body.path)}; ${CONFIG_APPLIES}`;
  return { ok: true, line };
}

type DismissedRoom = { room?: RoomDto } | { error: string; code: string };

async function dismissForDelete(
  d: DaemonAddress,
  room: string,
): Promise<DismissedRoom> {
  const closed = await call<RoomDto>(d, `${room}/dismiss`, { method: "POST" });
  if (closed.ok) return { room: closed.body };
  if (closed.error.code !== "room_dismissed") {
    return { error: closed.error.message, code: closed.error.code };
  }
  const got = await call<RoomDto>(d, room);
  return got.ok ? { room: got.body } : {};
}

async function deleteRoom(d: DaemonAddress, roomId: string): Promise<Outcome> {
  const room = `/rooms/${roomId}`;
  let r = await call<void>(d, room, { method: "DELETE" });
  let dismissed: RoomDto | undefined;
  if (!r.ok && r.error.code === "room_active") {
    const closed = await dismissForDelete(d, room);
    if ("error" in closed) return refused(closed.error, closed.code);
    dismissed = closed.room;
    r = await call<void>(d, room, { method: "DELETE" });
  }
  if (!r.ok) return refused(r.error.message, r.error.code, dismissed);
  return { ok: true, line: `deleted ${roomId}` };
}

async function runRoomLifecycle(
  d: DaemonAddress,
  roomId: string,
  c: RoomLifecycleCommand,
): Promise<Outcome> {
  if (c.verb === "delete") return deleteRoom(d, roomId);
  const room = `/rooms/${roomId}`;
  if (c.verb === "dismiss") {
    const r = await call<RoomDto>(d, `${room}/dismiss`, { method: "POST" });
    if (!r.ok) return refused(r.error.message, r.error.code);
    return { ok: true, line: `dismissed ${roomId}`, room: r.body };
  }
  const body = c.verb === "title" ? { title: c.title } : { turnCap: c.turnCap };
  const r = await call<RoomDto>(d, room, { method: "PATCH", body });
  if (!r.ok) return refused(r.error.message, r.error.code);
  const line =
    c.verb === "title"
      ? `renamed the room to ${printable(c.title)}`
      : `raised the orchestrator turn cap to ${c.turnCap}`;
  return { ok: true, line, room: r.body };
}

async function runRosterCommand(
  d: DaemonAddress,
  roomId: string,
  c: RosterCommand,
): Promise<Outcome> {
  if (c.verb === "add") return addAgent(d, roomId, c.agent);
  const room = `/rooms/${roomId}`;
  if (c.verb === "remove") {
    const r = await call<RoomDto>(d, `${room}/agents/${c.id}`, {
      method: "DELETE",
    });
    if (!r.ok) return refused(r.error.message, r.error.code);
    return { ok: true, line: `removed ${c.name}` };
  }
  if (c.verb === "cancel") {
    const r = await call<ParticipantDto>(
      d,
      `${room}/agents/${c.id}/turns/current/cancel`,
      { method: "POST" },
    );
    if (!r.ok) return refused(r.error.message, r.error.code);
    return { ok: true, line: `cancelling ${c.name}'s turn` };
  }
  if (c.verb === "forward") {
    const r = await call<ParticipantDto>(
      d,
      `${room}/agents/${c.id}/fast-forward`,
      { method: "POST", body: { from: c.fromId } },
    );
    if (!r.ok) return refused(r.error.message, r.error.code);
    return {
      ok: true,
      line: `moved ${c.name} up to ${c.fromName}'s commit`,
    };
  }
  const r = await call<ParticipantDto>(d, `${room}/agents/${c.id}`, {
    method: "PATCH",
    body: c.change,
  });
  if (!r.ok) return refused(r.error.message, r.error.code);
  return {
    ok: true,
    line: printable(patchLine(c, r.body)),
    participant: r.body,
  };
}

export async function runCommand(
  d: DaemonAddress,
  roomId: string | undefined,
  c: RouteCommand,
): Promise<Outcome> {
  if (c.verb === "new") return openRoom(d, c);
  if (c.verb === "loop") return startLoop(d, c);
  if (c.verb === "config") return saveConfig(d, c);
  if (c.verb === "chat") return startChat(d, c.agent);
  if (!roomId) return refused("no room: open one first");
  if (
    c.verb === "dismiss" ||
    c.verb === "delete" ||
    c.verb === "title" ||
    c.verb === "cap"
  ) {
    return runRoomLifecycle(d, roomId, c);
  }
  return runRosterCommand(d, roomId, c);
}

/**
 * Sends one command typed in chat `chatId` (M11-15). `/new`, `/loop` and
 * `/chat` work as in a room; `/config`, like every other room-only verb, is
 * refused. `/remove` removes the chat; its line names a checkout the remove
 * kept. A room's command, which `parseChatCommand` already refused, is
 * refused here too.
 */
export async function runChatCommand(
  d: DaemonAddress,
  chatId: string,
  c: RouteCommand,
): Promise<Outcome> {
  if (c.verb === "new" || c.verb === "loop") {
    return runCommand(d, undefined, c);
  }
  if (c.verb === "chat") return startChat(d, c.agent);
  const chat = `/chats/${chatId}`;
  if (c.verb === "remove") {
    const r = await call<ArchivedChat>(d, chat, { method: "DELETE" });
    if (!r.ok) return refused(r.error.message, r.error.code);
    const kept = r.body.notices.map((n) => `; ! ${n.text}`).join("");
    return { ok: true, line: printable(`removed ${c.name}${kept}`) };
  }
  if (c.verb === "cancel") {
    const r = await call<ChatDto>(d, `${chat}/turns/current/cancel`, {
      method: "POST",
    });
    if (!r.ok) return refused(r.error.message, r.error.code);
    return { ok: true, line: `cancelling ${c.name}'s turn` };
  }
  if (c.verb === "patch") {
    const r = await call<ChatDto>(d, chat, { method: "PATCH", body: c.change });
    if (!r.ok) return refused(r.error.message, r.error.code);
    return {
      ok: true,
      line: printable(patchLine(c, r.body.agent)),
      participant: r.body.agent,
      chat: r.body,
    };
  }
  // `NOT_IN_CHAT` is keyed by the typed verb: `/ff` builds `forward`.
  const typed = c.verb === "forward" ? "ff" : c.verb;
  return refused(NOT_IN_CHAT[typed] ?? "a chat is no room", "invalid_request");
}
