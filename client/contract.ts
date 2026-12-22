/**
 * The client contract, as types — stories M5-1 (#133) and M5-2 (#134).
 *
 * `docs/CLIENT-API.md` is the promise; this file is the same reply and
 * stream-event shapes for a TypeScript client. A client imports this file
 * and never `daemon.ts` or `core/`; the `run` member of the `POST /runs`
 * request body is the run file, described by `schema/run.schema.json`. The
 * ACP event types that ride inside the stream are re-exported below, so a
 * client never has to know `protocol/` exists.
 *
 * The daemon's routes (`daemon/app.ts`, `daemon/routes/`) declare their runs
 * and rooms with these types and check every other reply with `satisfies`, so a
 * removed or renamed field fails `npm run check`, and so does a field added
 * where the daemon builds the reply itself. Four shapes come from `core/`,
 * which may not import this file, and are rebuilt field by field in
 * `daemon/dto.ts` so an added core field cannot reach a reply: `GET
 * /permissions` and `GET /permissions/:id` (`core/permissions.ts`), the rows
 * of `GET /config` (`core/config.ts`), and a loop recipe
 * (`core/loop.ts`). A finished run's `report` already
 * goes through `toTaskDto`. Which shapes are stable and which will change is
 * the stability table in the doc, not this file.
 *
 * Types only, plus two constants (decided 2026-09-22, B7): a JSON Schema can
 * be added for a client in another language once one exists.
 */

import type {
  AgentEvent,
  Diff,
  PermissionReason,
  ToolCallStatus,
  ToolKind,
  Usage,
} from "../protocol/types.ts";

/** The event types a stream carries, the tool kinds a permission names, a
 *  tool call's status, and why a permission closed. Re-exported, not copied,
 *  so there is one definition. @public */
export type { AgentEvent, Diff, PermissionReason, ToolCallStatus, ToolKind };

/**
 * The contract version (B2, amended 2026-09-22). `major` goes up for a change
 * that breaks a client; `minor` goes up when something is added, or changed
 * so that old clients keep working (M12-11). A client refuses a daemon with a
 * different `major` and warns on a different `minor` (B5).
 *
 * Only a **stable** part is versioned. A provisional part changes with its
 * named story and without a version step — that is what the label is for
 * (M5-2 changed one). Which rows are stable is the table in
 * `docs/CLIENT-API.md`.
 */
export const API_VERSION = { major: 2, minor: 6 } as const;

/**
 * What this daemon can do (B4). Names are only ever added, never removed or
 * renamed, so a client checks for the one it needs.
 */
export const CAPABILITIES = [
  "repos",
  "runs",
  "events",
  "permissions",
  "rooms",
  "config",
  /** Since 1.32 (M11-13). */
  "chats",
  /** Since 1.33 (M11-5). */
  "folders",
  /** Since 2.1 (M11-6). */
  "loops",
] as const;

/** One entry of `GET /harnesses` (M4-5): a harness the daemon can launch by
 *  name, and whether its behaviour was measured (`protocol/registry.ts`). */
export interface HarnessEntry {
  id: string;
  measured: boolean;
  /** Since M9-3, what the daemon found on its `PATH`: the agent's own
   *  program and its ACP program both (`ready`), the program only
   *  (`main_only`), or not the program. */
  state?: "ready" | "main_only" | "not_installed";
  /** The agent's own program (`pi`), and its version. */
  program?: string;
  version?: string;
  /** The program kapelle starts (`pi-acp`); may be `program`. */
  acpProgram?: string;
  acpVersion?: string;
  /** The command that installs the ACP program; on `main_only` only. */
  install?: string;
  /** The ACP program is not the build kapelle measured. */
  warning?: string;
  /** Since M9-4, on a `ready` agent that was checked: `ok` (it can open a
   *  session and use its models), `logged_out`, or `unknown` (copilot never
   *  says; a check that failed). */
  login?: "ok" | "logged_out" | "unknown";
  /** What the person runs to log in; when `login` is not `ok` and the check
   *  did not fail. */
  loginHint?: string;
  /** The last check could not open a session: it ran out of time
   *  (`timeout`), or the agent failed to start or answer (`error`). `login`
   *  is then `unknown`, and `models` stay from before. */
  checkFailed?: "timeout" | "error";
  /** The agent's models, and the one its last session started with. */
  models?: { id: string; name: string }[];
  model?: string;
  /** When a check or a real session last said this. */
  loginCheckedAt?: string;
  /** Since 2.6, in a streamed `POST /harnesses` only: a `ready` agent this
   *  ask has a check to run for. It is sent with none of its saved check
   *  fields, so a client can tell "being checked" from a stale answer. */
  checking?: boolean;
}

/** `GET /harnesses` (M9-3): the last find, and whether the person said
 *  "done" to it. */
export interface HarnessesReply {
  checkedAt: string;
  done: boolean;
  harnesses: HarnessEntry[];
}

/** One line of a streamed `POST /harnesses` (2.6), sent as NDJSON as it
 *  happens: the find, with every ready agent it is about to check marked
 *  `checking`; one agent's entry as its own check ends; and the end, with
 *  the whole find and no marks. */
export type HarnessesLine =
  | { setup: HarnessesReply }
  | { id: string; harness: HarnessEntry }
  | { done: true; setup: HarnessesReply };

/** One line of `POST /harnesses/install` (M9-3b), sent as NDJSON as it
 *  happens: an install starts (`command`), npm writes (`output`), and last
 *  the result, with the new find. */
export type InstallLine =
  | { id: string; command: string }
  | { id: string; output: string }
  | InstallResult;

/** The last line: each install that failed, and the find after them. A
 *  failure has `command` only when running it by hand can help: npm itself
 *  failed. An install npm put off the daemon's `PATH` has none. */
export interface InstallResult {
  failed: { id: string; command?: string; error: string }[];
  setup: HarnessesReply;
}

/** `GET /version`. `capabilities` is `string[]`, not the list above: a
 *  newer daemon sends names this file does not know yet. `person` names
 *  the caller's key (M11-9, since 2.3): `operator` for the local token.
 *  `platform` is the daemon's `process.platform` (M13-7b, since 2.5), so a
 *  client splits a folder path as the daemon's disk does. */
export interface VersionReply {
  apiVersion: { major: number; minor: number };
  capabilities: string[];
  person?: string;
  platform?: string;
}

/** `POST /daemon/stop` (M13-6b, since 2.4): `202` with this body, then the
 *  daemon's full shutdown starts. Only the operator key may call it; a person
 *  or bridge key gets `403 operator_only`. */
export interface DaemonStopReply {
  stopping: true;
}

/**
 * What went wrong, one code per situation a client acts on differently (C7,
 * M5-3) — not one per status: `queue_full` means send again later, while
 * `already_decided` and `run_ended` mean stop. Codes are only ever added.
 * Before `/rooms` was stable (1.8, M6-7a), M6-2 split `room_closed` into
 * `room_dismissed` and `agent_exited`, and M6-4 replaced `room_busy` with a
 * queue and `queue_full`.
 */
export type ErrorCode =
  | "host_not_allowed"
  | "unauthorized"
  | "no_route"
  | "unsupported_media_type"
  | "body_too_large"
  | "invalid_request"
  | "invalid_run"
  | "invalid_config"
  | "repo_not_added"
  | "run_not_found"
  | "room_not_found"
  | "room_deleted"
  | "permission_not_found"
  | "no_event_log"
  | "run_ended"
  | "run_not_owned"
  | "already_decided"
  | "queue_full"
  | "turn_cap"
  | "no_turn"
  | "agent_busy"
  | "not_fast_forward"
  | "dirty_worktree"
  | "no_branch"
  | "room_dismissed"
  | "room_active"
  | "uncommitted_work"
  | "agent_exited"
  | "no_orchestrator"
  | "orchestrator_exists"
  | "name_taken"
  | "participant_not_found"
  | "invalid_sender"
  | "idempotency_conflict"
  | "idempotency_in_progress"
  | "shutting_down"
  | "room_open_failed"
  | "chat_not_found"
  | "chat_removed"
  | "chat_open_failed"
  | "no_diff"
  | "no_recipe"
  | "install_running"
  | "operator_only"
  | "internal";

/** Every refusal, on every route. `code` is `string`, not `ErrorCode`: a
 *  newer daemon sends codes this file does not know yet, and a client falls
 *  back to the status for those. `message` is for a person, never parsed. */
export interface ErrorReply {
  error: { code: string; message: string };
}

/** `POST /repos` answers the repository root the path belongs to. */
export interface RepoAdded {
  root: string;
}

/** `GET /repos` answers every added repository root. */
export type RepoRoots = string[];

/** `GET /folders?path=…` (M11-5, 1.33): the real path it listed, and the
 *  names of the folders in it, sorted. Hidden folders too. */
export interface FolderList {
  path: string;
  folders: string[];
}

/** One recipe the daemon can start (M11-6, since 2.1). `path` is on the
 *  daemon's disk; `wins` is false when an earlier folder's file has the same
 *  name. */
export interface LoopRecipe {
  name: string;
  path: string;
  wins: boolean;
}

/** `GET /loops?cwd=…` (M11-6, since 2.1): every recipe, and every folder the
 *  daemon searched, in precedence order. */
export interface LoopListReply {
  folders: string[];
  recipes: LoopRecipe[];
}

/** `POST /loops/message` (M11-6, since 2.1): the whole first message a loop's
 *  orchestrator receives. */
export interface LoopMessageReply {
  text: string;
}

/** A project config value: a number, or the `linkPaths` list. */
type ConfigValue = number | string[];

/** One row of the config view (M10-5, since 1.22): a project key, the value
 *  in use and where it comes from. `env` wins over the file, and the file
 *  over the default. */
export interface ConfigRow {
  key: string;
  value: ConfigValue;
  source: "default" | "config" | "env";
  default: ConfigValue;
  /** The file's value, when the file names one. Under `env` it is not in
   *  use until the variable is unset. */
  file?: ConfigValue;
  /** The `KAPELLE_*` name, when `source` is `env`. */
  env?: string;
}

/** `GET`, `PATCH` and `PUT /config` (M10-5, since 1.22; `PUT` since 1.28):
 *  a repository's project config, every key in the order the daemon lists
 *  them. */
export interface ConfigView {
  root: string;
  /** The project file, `<root>/.kapelle/config.json`; it may not exist. */
  path: string;
  rows: ConfigRow[];
  /** Since 1.28 (#504): why a safe file's content is invalid. The rows are
   *  then env/default values, and `PUT /config` may replace the file. */
  invalid?: string;
}

/** A finished task's verdict, mildest first. A run's status is the worst of
 *  its tasks. @public */
export type TaskStatus =
  | "done"
  | "warned"
  | "cancelled"
  | "skipped"
  | "timed_out"
  | "failed";

/** `killed` is written only by the daemon's boot sweep, for a run — and each
 *  task it had running — that was live when the daemon died (M5-5). It is
 *  never a verdict a run reaches on its own. @public */
export type RunStatus = "running" | TaskStatus | "killed";

/** `POST /runs` answers only the new run's id. */
export interface RunAccepted {
  id: string;
}

/** One task in a run, live or restored (M5-2). A field a restored record
 *  cannot fill is omitted, never `null`. `status` is a `TaskStatus`, or
 *  `queued` or `running` while the run is live, or `killed` after a crash; typed as `string` because a
 *  run read back from disk passes its record's word through unchecked: a
 *  client shows a word it does not know rather than failing on it. @public */
export interface TaskDto {
  id: string;
  status: string;
  /** The harness that ran the task. */
  agent?: string;
  /** Wall time the task took. */
  durationMs?: number;
  error?: string;
  usage?: Usage;
  usageSemantics?: "per-turn" | "cumulative" | "unknown";
  warnings?: { kind: string; text: string }[];
  summary?: string;
  summarySynthesised?: true;
  /** The task's worktree branch and the SHA it branched from, when it had one. */
  branch?: string;
  baseSha?: string;
  /** The harness session this task ran in (M2-6); a client can keep it for a
   *  future `session/load`. */
  sessionId?: string;
}

/** One entry of `GET /runs`. The shared fields are the same vocabulary as
 *  `RunDto`; filters, order and pages arrive in M5-9. */
export interface RunListEntry {
  id: string;
  cwd: string;
  root: string;
  /** A run status word; see `RunDto.status`. */
  status: string;
  source: "live" | "restored";
  startedAt?: string;
  endedAt?: string;
  tasks: { id: string; status: string }[];
}

/**
 * `GET /runs/:id`, and the `202` of `DELETE /runs/:id`. One shape for a live
 * run and one restored after a restart (M5-2): a field the record cannot
 * fill is omitted, never `null`, and `source` says where it came from.
 */
export interface RunDto {
  id: string;
  cwd: string;
  root: string;
  /** A `RunStatus`, or the word a hand-edited record carries: as with a
   *  task, a client shows a word it does not know rather than failing on it. */
  status: string;
  source: "live" | "restored";
  /** ISO 8601. On a restored run these come from the record. */
  startedAt?: string;
  endedAt?: string;
  /** The run's own elapsed time and turn count: live-only, not persisted. */
  durationMs?: number;
  turns?: number;
  /** Why the run itself failed before any task ran. It is kept in the
   *  record, so a restored run has it too. */
  error?: string;
  cancelRequested?: true;
  notices: (Notice & { taskId: string })[];
  tasks: TaskDto[];
}

/** A line a run, a room or a chat kept for the operator. @public */
export interface Notice {
  text: string;
  kind?: "containment" | "unverified" | "version" | "advisory";
}

/** One entry of `GET /permissions`: a run's task asked, a room
 *  participant's turn did (M6-5, S12a), or a chat's turn did (M11-13, 1.32).
 *  `turn` is the number on that turn's `_client_user_message`. */
export type PendingDecision = {
  id: string;
  kind: ToolKind;
  title: string;
  /** The tool's input, each value as text and cut (M4-3, 1.6). Absent when
   *  the harness sent none. It is the harness's text: remove control
   *  characters before you draw it. */
  input?: Record<string, string>;
  /** What the edit would change, as `git diff` text (M4-6, 1.7), cut at
   *  32 KB. Absent for a tool that is not an edit, and for a path outside
   *  the checkout. Remove control characters before you draw it. */
  diff?: Diff;
} & (
  | { runId: string; taskId: string }
  | { roomId: string; participantId: string; turn: number }
  | { chatId: string; turn: number }
);

/** `GET /permissions/:id` (M5-4, #136): an open decision as the list shows
 *  it, or a closed one with its answer and why it closed. A closed one's
 *  `title` is cut at 1,000 characters (M12-11, 1.31). `allow` and
 *  `reason` come together or not at all; the `never` members make a reply
 *  with only one of them fail `satisfies`, which a plain
 *  `PendingDecision | (PendingDecision & {…})` would accept, the second
 *  member being a subtype of the first. */
export type PermissionDecision =
  | (PendingDecision & { allow?: never; reason?: never })
  | (PendingDecision & { allow: boolean; reason: PermissionReason });

/** `POST /permissions/:id` answers what was decided. */
export interface PermissionAnswered {
  id: string;
  allow: boolean;
}

/** A room's status (M6-2). `paused`: a daemon shutdown or crash stopped it,
 *  until a participant revives or joins (M6-7a). A room whose participant
 *  has exited still reads `active`. @public */
export type RoomStatus = "active" | "paused" | "dismissed";

/** A participant's status (M6-2, M6-7a). `exited`: its harness died while
 *  idle. `killed`: it stopped during a turn without a clean end, so its
 *  memory may not match its files. `paused`: a shutdown stopped it cleanly.
 *  All three revive on the next message. @public */
export type ParticipantStatus =
  | "idle"
  | "busy"
  | "exited"
  | "paused"
  | "killed"
  | "dismissed";

/** A label only (R44): it picks the default target and sends no text to the
 *  harness. More roles may be added; a client shows one it does not know as
 *  plain text. @public */
export type ParticipantRole =
  | "orchestrator"
  | "developer"
  | "tester"
  | "architect"
  /** Since 1.14 (M8-3). */
  | "reviewer";

/** A participant's settings (R15, amended 2026-09-28): the run-file `Task`
 *  fields that act in a room or a chat today. @public */
export interface ParticipantSettings {
  allowReadOutsideRoot: boolean;
}

/** One participant in full, from `GET /rooms/:id`, the `/rooms/:id/agents`
 *  routes and `GET /chats/:id`. */
export interface ParticipantDto {
  /** Opaque; a rename never moves it. */
  id: string;
  name: string;
  role?: ParticipantRole;
  /** The harness that runs it. */
  harness: string;
  /** Changed with `PATCH`. `auto` by default (R12). */
  mode: "ask" | "safe" | "auto";
  /** As they act: `safe` reads `allowReadOutsideRoot` as false. */
  settings: ParticipantSettings;
  /** Where the harness runs: its own checkout, or the cwd itself when
   *  the cwd cannot carry worktrees. */
  worktree: string;
  /** The checkout's branch and the commit its work starts from, when it has
   *  one. The daemon re-reads both after each turn: a harness that renamed
   *  its branch moves `branch`, and one that rebased moves `baseSha`. */
  branch?: string;
  baseSha?: string;
  /** The harness session, which a revive loads. A fresh revive changes
   *  it. */
  sessionId: string;
  /** How the last revive came back. `loaded`: the old session, so it
   *  remembers the turns before (M6-7b, since 1.9). `fresh`: a new session,
   *  so it does not (M6-7a). Absent before the first revive. More values
   *  may be added; a client shows one it does not know as plain text, never
   *  as `fresh`. The same holds for `resumed` on
   *  `_client_participant_revived`. */
  resumed?: "loaded" | "fresh";
  status: ParticipantStatus;
  /** The id of the participant whose message the live turn runs. Absent
   *  when the person sent it, or when no turn runs. Since 1.14 (M8-3). */
  turnFrom?: string;
  /** The model the harness runs on, as it last said. Absent when it lists
   *  no models, and before a restored participant's first revive. It may
   *  not be the one asked for: a refusal leaves a notice. Since 1.16
   *  (M9-5). */
  model?: string;
  /** The models of the harness's live session, as it sent them; a change
   *  of model never changes this list. Absent with no harness running, and
   *  when it lists none. Since 1.17 (M9-6). */
  models?: { id: string; name: string }[];
  /** The thinking level the harness is on, as it last said. Absent when
   *  its model has no level option, and before a restored participant's
   *  first revive. Since 1.23 (M9-9). */
  thoughtLevel?: string;
  /** The levels of the model in use. Unlike `models`, it changes with
   *  every change of model. Absent with no harness running, and when the
   *  model has no level option. Since 1.23 (M9-9). */
  thoughtLevels?: { id: string; name: string }[];
  notices: Notice[];
}

/** A room, from `POST /rooms`, `GET /rooms/:id` and
 *  `POST /rooms/:id/dismiss`. */
export interface RoomDto {
  id: string;
  cwd: string;
  title?: string;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. `updatedAt` moves on a message, a dismiss, a roster change,
   *  or a rename. */
  updatedAt: string;
  status: RoomStatus;
  /** The room log's size when the daemon answered: the reply counts every
   *  line up to this `seq` (M6-7a). A line above it is newer than the reply.
   *  `client/room.ts` `applyStatus` reads it. */
  seq: number;
  participants: ParticipantDto[];
}

/** `GET /rooms/:id/delete-preview` (since 1.15): what the delete would remove
 *  from git. `participant` is the current roster participant that owns the
 *  branch, when the record still knows one. `commits` holds only commits no
 *  ref outside the room can reach. A read-only snapshot. */
export interface DeletePreview {
  branches: {
    branch: string;
    participant?: string;
    /** At most 200 commits; `total` also counts the rest. */
    commits: { sha: string; subject: string }[];
    total: number;
  }[];
}

/** One entry of `GET /rooms`: the roster inline and short, so a list of
 *  rooms is one call (R9). */
export interface RoomListEntry {
  id: string;
  cwd: string;
  title?: string;
  status: RoomStatus;
  updatedAt: string;
  participants: {
    id: string;
    name: string;
    role?: ParticipantRole;
    status: ParticipantStatus;
  }[];
}

/** One kept scratch folder, from `GET /chats/scratch`. `kind` is `directory` for a folder the command may
 *  remove, `symlink` or `other` for an entry it reports but never follows or
 *  removes. `entries` holds the immediate children; a child directory ends in
 *  `/` and a symlink in `@`. `files` and `bytes` count regular files below the
 *  folder, without following symlinks. Since 1.27. */
export interface ScratchFolder {
  id: string;
  path: string;
  inUse: boolean;
  /** The live participant's name when `inUse` is true. */
  participant?: string;
  kind: "directory" | "symlink" | "other";
  files: number;
  bytes: number;
  entries: string[];
  problem?: string;
}

/** One folder's result from `POST /chats/scratch/clean`. A failure does
 *  not stop the other folders. Since 1.27. */
export interface ScratchCleanResult {
  id: string;
  path: string;
  removed: boolean;
  /** The owner's live list protected the folder. Not a removal failure. */
  protected?: true;
  error?: string;
}

/** The reply of `POST /chats/scratch/clean`. Since 1.27. */
export interface ScratchCleanReply {
  results: ScratchCleanResult[];
}

/** `POST /rooms/:id/messages`, `POST /rooms/:id/agents/:agentId/messages`
 *  and `POST /chats/:id/messages`. `seq` is the log's size before the
 *  message. `queued` is how many of the participant's turns come first, the
 *  live one included: 0 means it started at once. Its turn is over at the
 *  `queued + 1`th `_client_turn_ended` of that participant with a `seq`
 *  above `seq`. */
export interface MessageAccepted {
  seq: number;
  queued: number;
}

/**
 * The JSON in one SSE `data:` line of a run. `agent` is the task id.
 * `update` is the raw ACP `session/update` value or one of this client's
 * `_client_*` events.
 *
 * @public — read by clients, never built by the daemon, which writes the
 * line as text.
 */
export interface EventLine {
  seq: number;
  /** ISO 8601, when the line was written (M5-5). Absent on older lines. */
  at?: string;
  /** `""` for the run's own `_client_run_finished`, which is no task's. */
  agent: string;
  update: AgentEvent;
}

/**
 * The JSON in one SSE `data:` line of a room (S10). A room line has no
 * `agent`: `participantId` is the opaque id, and the name is the roster's,
 * which a rename changes.
 *
 * @public — read by clients, never built by the daemon.
 */
export interface RoomEventLine {
  seq: number;
  at: string;
  roomId: string;
  participantId: string;
  update: AgentEvent;
}

/** A chat (M11-13, since 1.32): one agent outside every room, from
 *  `POST /chats`, `GET /chats`, `GET /chats/:id`, `PATCH /chats/:id` and
 *  its cancel. */
export interface ChatDto {
  id: string;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. It moves on a message, a turn's end, a revive and a change. */
  updatedAt: string;
  /** The chat log's size when the daemon answered, as `RoomDto.seq`. */
  seq: number;
  /** Its one agent. The chat's own notices come first in its `notices`. */
  agent: ParticipantDto;
}

/** One removed chat, from `GET /chats/archive` and the answer of
 *  `DELETE /chats/:id` (M11-13, since 1.32). Read only. */
export interface ArchivedChat {
  id: string;
  /** Its agent's name when it was removed. */
  name: string;
  harness: string;
  /** ISO 8601. */
  createdAt: string;
  removedAt: string;
  /** The archived folder: its record, its log and its stderr logs. */
  folder: string;
  /** The chat's own lines, such as a checkout its remove kept. */
  notices: Notice[];
}

/**
 * The JSON in one SSE `data:` line of a chat (M11-13, since 1.32). `seq`
 * counts from 1 in each chat. A chat has one agent, so the line names no
 * participant.
 *
 * @public — read by clients, never built by the daemon.
 */
export interface ChatEventLine {
  seq: number;
  at: string;
  chatId: string;
  update: AgentEvent;
}
