/**
 * The boot sweep — story M2-5, issue #35.
 *
 * The fuller version of "run `git worktree prune`". A daemon killed with
 * `kill -9` leaves three kinds of debris, and one boot pass reconciles all
 * three before the port opens:
 *
 * 1. **Live harnesses.** `children.json` (M2-4) names the pids that were
 *    running. Every measured harness exits when its stdin closes (§M2-4), but
 *    the file is the record for a build that does not — so a pid that is
 *    still the recorded process is signalled, and one that is not is left
 *    alone. A bare pid can be reused, so the daemon records `ps`'s start time
 *    at spawn and this pass compares it before sending anything. On Windows
 *    there is no start time (D4), so this pass names each live old agent
 *    and stops none; the person stops it (D1).
 * 2. **Records left `running`.** M2-6 writes `run.json` on every task
 *    transition, so a crash leaves a record mid-flight. Those are rewritten
 *    terminal (`killed`, M5-5: a status only this pass writes, so a client
 *    can tell a run its daemon died under from one that failed) with
 *    `endedAt` = recovery time, which is also what makes
 *    the run visible to the restore scan that follows. A record that names
 *    its writer is left alone while that exact process is still alive: a
 *    `cli.ts run --file` run in an added repository writes the same file.
 *    On Windows there is no start time (D4), so the writer's pipe proves it
 *    alive instead (D11, M13-6c). A record with no pipe there is killed,
 *    as a record with no start time is elsewhere.
 * 3. **Worktrees.** `git worktree list` is reconciled against the records: a
 *    run that is terminal **and** past the retention window loses its
 *    worktree, its branches and its run directory (log included, M2-2's only
 *    disk bound); a run inside the window keeps all of it. A worktree with no
 *    readable record is an orphan: a clean one still on a branch loses its
 *    checkout but keeps that branch, and one that is dirty or on a detached
 *    HEAD — where the work is on no ref to keep — is kept and named.
 * 4. **Rooms left live** (M6-7a, R46). A `room.json` that still reads
 *    `active` belongs to a daemon that died. It is rewritten as `crashed`
 *    has it: the room and each idle participant `paused`, each busy one
 *    `killed`. Every killed participant's checkout, a crash's or a
 *    shutdown's, gets one notice when git left its `index.lock` behind; the
 *    file is kept, since a git started by the harness's shell may still
 *    run. Nothing is added to the room's log, as for runs (M5-5). Every
 *    checkout under a room with a record is kept: it is not an orphan.
 *    A **dismissed** room past the retention window is reaped whole, by the
 *    path `DELETE /rooms/:id` takes (#235): checkouts, branches, record and
 *    log. One with uncommitted work is kept and named. A paused room is
 *    never reaped.
 * 5. **Chats** (M11-14). `<stateDir>/chats/` is one folder for the whole
 *    daemon, so it is swept once, before the repositories. A chat left
 *    `removing` is finished (`finishChatRemove`). An archive past the
 *    retention window is reaped by `removeOwnerWork`, in each
 *    repository its record names: checkouts, branches, then its folder.
 *    One with uncommitted work is kept and named. Every checkout under a
 *    chat with a `chat.json` is kept. A chat folder with no `chat.json` is
 *    named at each boot, and its checkout follows the orphan rule. The
 *    window has no project file to read, since an archive is in no
 *    repository.
 *
 * **A room's checkouts can sit in other repositories** (M11-2, decided
 * 2026-11-19, #476). A participant may work in a repository other than the
 * one its room's record is in, and the old hall's record is in its own
 * folder, which is no added repository (M11-15: no daemon opens it, but its
 * record still keeps its checkouts until the person removes them). So the pass first reads which rooms
 * have a record, in every added repository and every `roomRoots` folder,
 * and which chats do, and only then names an orphan. A room's removal goes
 * to each repository its record names, for its checkouts and its branches.
 * If a rooms or a chats folder cannot be listed, no orphan is named in any
 * repository.
 *
 * **Whole-run reaping is ordered worktree-first.** If a checkout cannot be
 * removed, the record is kept too and the run is retried on the next boot —
 * deleting the record first would orphan the checkout, which is the one state
 * this pass cannot act on later.
 *
 * Nothing here throws on a bad repository: a daemon that refused to boot over
 * one record could not be reached by the request that fixes it, the same rule
 * `restoreRuns` follows.
 */

import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { replaceFileSync } from "../shared/files.ts";
import { isAlive, pipeAnswers, processIdentity } from "../shared/process.ts";
import {
  archivedChatDir,
  type ChatRecord,
  chatDir,
  chatsDir,
  finishChatRemove,
  readChatRecord,
} from "./chat.ts";
import {
  DEFAULT_RETENTION_MS,
  readEnvConfig,
  resolveRetentionMs,
} from "./config.ts";
import {
  GitError,
  type GitOptions,
  git,
  gitWithInput,
  tryGitLine,
} from "./git.ts";
import { branchName, branchPrefix } from "./ids.ts";
import {
  crashed,
  readRoomRecord,
  roomFile,
  writeRoomRecord,
} from "./room/record.ts";
import type { RoomRecord } from "./room/types.ts";
import { stateDirFor } from "./runtime.ts";
import {
  changedPaths,
  mutationKey,
  removeLeftovers,
  serializeWorktreeMutation,
  stateDirRoot,
} from "./worktree.ts";

const GIT = { exitCodes: [0], maxBuffer: 1024 * 1024 } satisfies GitOptions;
const GIT_INPUT = {
  exitCodes: [0],
  maxBuffer: 64 * 1024 * 1024,
} satisfies GitOptions;

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

export interface SweepOptions {
  /** Repository roots to reconcile, usually `readRepos()`. */
  repos: readonly string[];
  /** The previous daemon's `children.json`; nothing is read outside it. */
  childrenFile: string;
  /** Overrides the per-repo `KAPELLE_*`/config value; the tests use it. */
  retentionMs?: number;
  /** Injectable clock, so the retention boundary is a test and not a wait. */
  now?: number;
  onNotice?: (text: string) => void;
  /**
   * Asks the operator a yes/no question, when there is one to ask (#129).
   *
   * Only `sweepStranded` uses it, and only `daemon/main.ts` supplies it —
   * and only on a TTY, which `kapelle daemon start` has and a background daemon
   * does not. Absent, every stranded workspace is reported and kept: this is
   * the one place the sweep would delete a checkout it cannot prove is debris,
   * and it does not guess.
   */
  ask?: (question: string) => Promise<boolean>;
  /** Folders whose room records keep checkouts, but which are not swept
   *  themselves: the old hall's (M11-2, M11-15). */
  roomRoots?: readonly string[];
}

/** The process a `run.json` names as its writer. */
export interface RunWriter {
  pid: number;
  /** `ps`'s start time, or `null` when `ps` could not answer at write time.
   *  Always `null` on Windows (D4). */
  startedAt: string | null;
  /** On Windows only, the writer's own pipe (D11). Absent when it could not
   *  be opened, and in a record written before M13-6c. */
  pipe?: string;
}

/** What the sweep managed to do to a harness whose identity it verified. */
type StopOutcome = "gone" | "killed" | "survived";

/**
 * SIGTERM, half a second, then SIGKILL.
 *
 * **Not `AcpAgent.stop()`'s order**, which closes stdin first and only SIGKILLs
 * a harness still alive after 5 s, and never sends SIGTERM at all. Closing
 * stdin is the stop that works — §M2-4 measured SIGTERM leaving opencode's
 * shell command alive where end of file left nothing — but the sweep inherits
 * no pipe to a process it did not spawn, so signals are all it has. The grace
 * is short for the same reason: SIGTERM is the signal measured not to be
 * enough, so waiting the harness's own 5 s on it would only delay the boot.
 *
 * Returns what actually happened instead of assuming the signal worked:
 * `gone` when the pid exited before it could be signalled, `killed` once it
 * is gone or a fatal signal was delivered, `survived` when it could not be
 * signalled at all.
 */
async function terminate(pid: number): Promise<StopOutcome> {
  if (!isAlive(pid)) return "gone";
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return isAlive(pid) ? "survived" : "gone";
  }
  for (let i = 0; i < 20 && isAlive(pid); i++) {
    await new Promise((ok) => setTimeout(ok, 25));
  }
  if (!isAlive(pid)) return "killed";
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    return isAlive(pid) ? "survived" : "killed";
  }
  // The kernel took a fatal signal; a zombie it leaves is its parent's to
  // reap, not a harness still running.
  return "killed";
}

/** Step 1: the harnesses the previous daemon could not stop. */
async function sweepChildren(
  childrenFile: string,
  onNotice: (text: string) => void,
): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(childrenFile, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      onNotice(`cannot read ${childrenFile}: ${messageOf(err)}`);
    }
    rmSync(childrenFile, { force: true });
    return;
  }
  const entries =
    isObject(parsed) && Array.isArray(parsed.children) ? parsed.children : [];
  for (const raw of entries) {
    if (!isObject(raw)) continue;
    const pid = raw.pid;
    if (!isNumber(pid) || !Number.isInteger(pid) || pid <= 0) continue;
    // S14's shape is `{pid, kind, ownerId, unitId}`. A legacy
    // `{pid, runId, taskId}` entry — written by a daemon from before rooms
    // landed — is read as a run, so an upgrade never strands a live harness.
    const kind = raw.kind === "room" || raw.kind === "chat" ? raw.kind : "run";
    let owner = "unknown";
    if (isString(raw.ownerId)) owner = raw.ownerId;
    else if (isString(raw.runId)) owner = raw.runId;
    let unit = "unknown";
    if (isString(raw.unitId)) unit = raw.unitId;
    else if (isString(raw.taskId)) unit = raw.taskId;
    let where = `run ${owner}, task ${unit}`;
    if (kind === "room") where = `room ${owner}, participant ${unit}`;
    else if (kind === "chat") where = `chat ${owner}`;
    // Without the recorded identity this cannot prove the pid is the harness,
    // and a recycled pid would make the signal land on a stranger — so an
    // unverifiable pid is left alive, which is the safer of two bad answers.
    // **Never silently**: `children.json` is deleted a few lines down, so this
    // notice is the last trace of a harness someone may have to stop by hand.
    const startedAt = raw.startedAt;
    if (!isString(startedAt)) {
      if (isAlive(pid)) {
        onNotice(
          `harness pid ${pid} (${where}) is alive but was recorded with no ` +
            `start time, so it cannot be told apart from a reused pid; left ` +
            `alone — stop it by hand if it is still running`,
        );
      }
      continue;
    }
    if ((await processIdentity(pid)) !== startedAt) {
      if (isAlive(pid)) {
        onNotice(
          `pid ${pid} (${where}) is alive but no longer the recorded ` +
            `harness; left alone`,
        );
      }
      continue;
    }
    const stopped = await terminate(pid);
    if (stopped === "killed") {
      onNotice(
        `killed harness pid ${pid} (${where}) left by a previous daemon`,
      );
    } else if (stopped === "survived") {
      onNotice(
        `harness pid ${pid} (${where}) could not be stopped; stop it by hand`,
      );
    }
  }
  rmSync(childrenFile, { force: true });
}

/**
 * A run record as read from disk. Only the fields the sweep uses are named;
 * every one is decoded where it is read, because a crash can leave the file
 * truncated or hand-edited, and `JSON.parse` is `unknown` until that decode.
 */
type RunRecord = Record<string, unknown>;

type TaskEntry = Record<string, unknown>;

/** Is `value` a JSON object (not `null`, not an array)? */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** The usable pid a record names as its writer, and the raw proof that can
 *  verify it: the start time, or on Windows the pipe. */
interface RecordedRunWriter {
  pid: number;
  startedAt: unknown;
  pipe: unknown;
}

function recordedRunWriter(value: unknown): RecordedRunWriter | null {
  if (!isObject(value)) return null;
  const pid = value.pid;
  if (!isNumber(pid) || !Number.isInteger(pid) || pid <= 0) return null;
  return { pid, startedAt: value.startedAt, pipe: value.pipe };
}

/** What `platform` checks a writer by, and the record's value for it, or
 *  `null` when the record has none: on Windows a pipe name (D11), elsewhere a
 *  start time. An empty name is none: `pipeAnswers("")` reads as alive. */
function writerProof(
  writer: RecordedRunWriter,
  platform: NodeJS.Platform,
): { kind: "pipe" | "start time"; value: string | null } {
  if (platform === "win32") {
    const { pipe } = writer;
    return { kind: "pipe", value: isString(pipe) && pipe !== "" ? pipe : null };
  }
  const { startedAt } = writer;
  return { kind: "start time", value: isString(startedAt) ? startedAt : null };
}

/**
 * The writer a record names, when that exact process is still alive.
 *
 * A pid alone can be reused. Matching the recorded `ps` start time is what
 * tells a live writer from a later process with the same number. On Windows
 * there is no start time (D4), so the writer's pipe answers instead: Windows
 * deletes it when the process ends, so a reused pid cannot fool it (D11). A
 * record with no pipe there reads as one with no start time does elsewhere.
 * `platform` is a parameter so both checks are tested on every system.
 */
export async function verifiedRunWriter(
  value: unknown,
  platform: NodeJS.Platform = process.platform,
): Promise<RunWriter | null> {
  const writer = recordedRunWriter(value);
  if (!writer) return null;
  const proof = writerProof(writer, platform);
  if (proof.value === null) return null;
  if (proof.kind === "pipe") {
    return (await pipeAnswers(proof.value))
      ? { pid: writer.pid, startedAt: null, pipe: proof.value }
      : null;
  }
  return (await processIdentity(writer.pid)) === proof.value
    ? { pid: writer.pid, startedAt: proof.value }
    : null;
}

/** The task objects in a record, ignoring anything malformed. */
function taskEntries(record: RunRecord): TaskEntry[] {
  if (!Array.isArray(record.tasks)) return [];
  return record.tasks.filter(isObject);
}

/** `run.json`, or `null` when it is missing, truncated or not this run's.
 *
 * Exported for `daemon/run.ts`: `DELETE /runs/:id` must recognise a live
 * external writer without a second, weaker decode of the same file.
 */
export function readRunRecord(path: string, id: string): RunRecord | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(parsed)) return null;
    return parsed.runId === id && isString(parsed.status) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * When a record's retention window starts: its `endedAt`, falling back to its
 * `startedAt`.
 *
 * The fallback is what keeps a record mortal. A terminal record with no
 * readable `endedAt` — written before M2-6 added the field, or hand-edited
 * since — is otherwise never past the window *and* never an orphan either,
 * because its worktree does have a record; it would keep its checkout, its
 * branches and its `events.jsonl` forever, and retention is M2-2's only disk
 * bound. `null` only when neither stamp parses, which is a record the sweep
 * cannot date at all and reports rather than reaps.
 */
function terminalSince(record: RunRecord): number | null {
  for (const value of [record.endedAt, record.startedAt]) {
    if (!isString(value)) continue;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Rewrite with temp file plus `rename`, the shape `core/run.ts` uses: a reader
 * racing the sweep sees the old record or the new one, never half of either.
 *
 * The temp name carries this process's pid because the sweep is **not** the
 * only writer of `run.json`: a `node cli.ts run --file` run in an added
 * repository writes the same file on every task transition, and a shared
 * `run.json.tmp` is exactly how two processes turn one atomic write into a
 * torn one.
 *
 * The record itself names its writer, so the sweep can tell a live CLI run
 * from one whose process is gone before deciding to rewrite it.
 */
async function writeRecord(path: string, record: RunRecord): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  // The tmp+rename below is the atomic write; the repo has no JSON-store seam.
  // pi-lens-ignore: no-raw-json-store-write
  await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  replaceFileSync(tmp, path);
}

/** One managed checkout, keyed by the run that owns it. */
interface ManagedWorktree {
  path: string;
  runId: string;
}

/** One repository's sweep, in one bag so the helpers stay readable. */
interface RepoPass {
  root: string;
  runsDir: string;
  retentionMs: number;
  now: number;
  onNotice: (text: string) => void;
}

/**
 * Worktrees under `<stateDirFor(root)>/wt`, after pruning vanished checkouts.
 *
 * `null` — not `[]` — when git could not answer, because the two mean opposite
 * things to every caller below. An empty list says "this run owns no
 * checkouts", which sends `reapRun` straight to `rmSync` and `branch -D`,
 * removing checkouts behind git's back and leaving stale `.git/worktrees`
 * admin entries; and it makes every real checkout look like an orphan. A
 * repository whose worktrees cannot be listed is left for the next boot.
 */
async function managedWorktrees(
  pass: RepoPass,
): Promise<ManagedWorktree[] | null> {
  const { root, onNotice } = pass;
  try {
    return await listWorktrees(root);
  } catch (err) {
    onNotice(`cannot reconcile worktrees in ${root}: ${messageOf(err)}`);
    return null;
  }
}

/** Git below 2.36 rejects `-z` as a usage error. Other failures are not about
 *  the version, and must keep their own message. */
function lacksWorktreeZ(err: unknown): err is GitError {
  return (
    err instanceof GitError &&
    (err.exitCode === 129 ||
      /unknown (?:option|switch)|unrecognized option/i.test(err.stderr))
  );
}

/** `managedWorktrees`, but a throw when git cannot answer. */
async function listWorktrees(root: string): Promise<ManagedWorktree[]> {
  // Probe before prune: an older git must not change the admin directory
  // before the sweep knows it can read every path safely.
  try {
    await worktreeGit(root, ["worktree", "list", "--porcelain", "-z"]);
  } catch (err) {
    if (!lacksWorktreeZ(err)) throw err;
    throw new Error(
      "worktree paths need `git worktree list --porcelain -z` " +
        `(Git 2.36 or newer): ${err.message}`,
    );
  }
  // An admin entry whose working tree is gone is what plain `git worktree
  // prune` exists for; clearing it first keeps the list below honest.
  await worktreeGit(root, ["worktree", "prune"]);
  const out = await worktreeGit(root, [
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ]);
  const wtRoot = join(stateDirFor(root), "wt");
  const managed: ManagedWorktree[] = [];
  for (const field of out.split("\0")) {
    if (!field.startsWith("worktree ")) continue;
    const path = field.slice("worktree ".length);
    const rel = relative(wtRoot, path);
    // The repository's own checkout is a `..` away and is never ours.
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) continue;
    const runId = rel.split(sep)[0];
    if (!runId) continue;
    managed.push({ path, runId });
  }
  return managed;
}

/**
 * A room's checkouts, found on disk under `wt/<roomId>/` and not from its
 * roster (#235, #187 review): a failed add whose harness wrote into its
 * checkout keeps it, and no participant owns it. Throws when git cannot
 * answer.
 */
export async function roomCheckouts(
  root: string,
  roomId: string,
): Promise<string[]> {
  if (!existsSync(join(stateDirFor(root), "wt", roomId))) return [];
  const all = await listWorktrees(root);
  return all.filter((w) => w.runId === roomId).map((w) => w.path);
}

type SavedParticipant = RoomRecord["participants"][number];

/**
 * A room's record, or why it cannot be read, and the repositories its
 * checkouts are in (M11-2): its own root first, then every repository the
 * record remembers, and each participant's current repository. The remembered
 * list keeps a removed participant's checkout or a failed add's checkout in
 * the delete even after no participant names it. A participant whose folder
 * is no repository has no checkout to name.
 */
async function roomRepos(root: string, roomId: string) {
  let record: RoomRecord | undefined;
  let error: unknown;
  const file = roomFile(root, roomId);
  if (existsSync(file)) {
    try {
      record = readRoomRecord(file);
    } catch (err) {
      error = err;
    }
  }
  const repos = await ownerRepos(
    [root, ...(record?.repositories ?? [])],
    [...(record?.participants ?? []), ...(record?.tombstones ?? [])],
    root,
  );
  return { record, error, repos };
}

/**
 * Each repository an owner's record names, with the saved participants that
 * work in it. A participant with no `cwd` works in `home`, or in a scratch
 * folder when the owner has none; a folder that is no repository has no
 * checkout to name.
 */
async function ownerRepos(
  roots: readonly string[],
  saved: readonly SavedParticipant[],
  home?: string,
): Promise<Map<string, SavedParticipant[]>> {
  const repos = new Map<string, SavedParticipant[]>(roots.map((r) => [r, []]));
  for (const p of saved) {
    let at = home;
    if (p.cwd !== undefined) {
      const found = await stateDirRoot(p.cwd);
      if (!found.isRepo) continue;
      at = found.root;
    }
    if (at === undefined) continue;
    repos.set(at, [...(repos.get(at) ?? []), p]);
  }
  return repos;
}

/** Each uncommitted file, untracked ones too, as a full path, in an owner's
 *  checkouts in `roots`. */
async function ownerWork(
  ownerId: string,
  roots: Iterable<string>,
): Promise<string[]> {
  const files: string[] = [];
  for (const at of roots) {
    for (const path of await roomCheckouts(at, ownerId)) {
      for (const file of await changedPaths(path)) files.push(join(path, file));
    }
  }
  return files;
}

/** The most commits one branch's preview carries. A branch with more shows
 *  `total` minus the returned list as a count. */
const DELETE_PREVIEW_COMMITS = 200;

/** What `DELETE /rooms/:id` would remove from git: every branch the room
 *  owns, with the commits each one holds that no ref outside the room can
 *  reach. A branch merged into another branch outside the room has no such
 *  commits. */
export interface RoomDeletePreview {
  branches: {
    branch: string;
    participant?: string;
    commits: { sha: string; subject: string }[];
    /** Every unreachable commit on the branch, including those left out of
     *  `commits` by the preview cap. */
    total: number;
  }[];
}

/**
 * What a room delete would lose (#235): each checkout's uncommitted files,
 * untracked ones too, as full paths. Empty means the room can go.
 */
export async function roomWork(
  root: string,
  roomId: string,
): Promise<string[]> {
  const { repos } = await roomRepos(root, roomId);
  return ownerWork(roomId, repos.keys());
}

/**
 * The branches a room owns in one repository: its own namespace, plus the
 * names its record marks as a rename from the room's own, for the
 * participants `saved` that work there. A branch the record only shows as a
 * switch to is named in `left` and left alone.
 */
async function roomBranches(
  root: string,
  roomId: string,
  saved: readonly SavedParticipant[],
  left: string[],
): Promise<Set<string>> {
  const prefix = branchPrefix(roomId);
  const refs = await git(
    root,
    [
      "for-each-ref",
      "--format=%(refname:lstrip=2)",
      `refs/heads/${prefix.slice(0, -1)}`,
    ],
    GIT,
  );
  const branches = new Set(refs.split("\n").filter(Boolean));
  for (const p of saved) {
    const branch = p.branch;
    if (!branch || branches.has(branch)) continue;
    let original: string;
    try {
      original = branchName(roomId, p.id);
    } catch {
      left.push(
        `cannot check branch ${branch}: participant ${p.id} has no valid id`,
      );
      continue;
    }
    // The record's rename flag is the positive fact. Without it, a name
    // that is not the room's own belongs to whoever had it first.
    if (branch !== original && p.branchRenamed !== true) {
      left.push(
        `branch ${branch} was not created by room ${roomId}; left in place`,
      );
      continue;
    }
    if (await hasBranch(root, branch)) branches.add(branch);
  }
  return branches;
}

/**
 * The branches `DELETE /rooms/:id` would remove, each with the commits that
 * would become unreachable (#352). "Outside the room" means every other ref,
 * local or remote, plus a tag or a detached HEAD. That is what a delete
 * leaves behind, so work merged into `main` reads as merged while a branch
 * based on another room branch still shows the commits both will lose.
 */
export async function roomDeletePreview(
  root: string,
  roomId: string,
): Promise<RoomDeletePreview> {
  // An unreadable record names no participant: as `removeRoom`, only the
  // room's own namespace can be named.
  const { repos } = await roomRepos(root, roomId);
  const branches: RoomDeletePreview["branches"] = [];
  for (const [at, saved] of repos) {
    branches.push(...(await repoDeletePreview(at, roomId, saved)));
  }
  return { branches };
}

/** `roomDeletePreview` for one repository. */
async function repoDeletePreview(
  root: string,
  roomId: string,
  saved: readonly SavedParticipant[],
): Promise<RoomDeletePreview["branches"]> {
  // A room whose cwd is no repository has no branches to lose, as
  // `removeRoom` says.
  if ((await tryGitLine(root, ["rev-parse", "--git-dir"], GIT)) === null)
    return [];
  const branches = await roomBranches(root, roomId, saved, []);
  if (branches.size === 0) return [];

  const owned = new Set([...branches].map((branch) => `refs/heads/${branch}`));
  const refs = await git(
    root,
    ["for-each-ref", "--format=%(refname)"],
    GIT_INPUT,
  );
  const outside = refs.split("\n").filter((ref) => ref && !owned.has(ref));
  // A detached main checkout is a ref too: its commit survives the delete.
  if (
    (await tryGitLine(
      root,
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      GIT,
    )) === null
  ) {
    outside.push("HEAD");
  }
  const names = new Map<string, string>();
  for (const p of saved) {
    if (p.branch) names.set(p.branch, p.name);
  }

  // `--stdin` keeps a repository with thousands of refs off the argv.
  const negative = outside.map((ref) => `^${ref}`).join("\n");
  const sorted = [...branches].sort((a, b) => {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  });
  return Promise.all(
    sorted.map(async (branch) => {
      const log = await gitWithInput(
        root,
        [
          "log",
          "--format=%H%x00%s",
          `--max-count=${DELETE_PREVIEW_COMMITS + 1}`,
          branch,
          "--stdin",
          "--",
        ],
        negative,
        GIT_INPUT,
      );
      const commits = log.split("\n").flatMap((line) => {
        if (!line) return [];
        const [sha = "", subject = ""] = line.split("\0");
        return [{ sha, subject }];
      });
      const total =
        commits.length > DELETE_PREVIEW_COMMITS
          ? Number(
              await gitWithInput(
                root,
                ["rev-list", "--count", branch, "--stdin", "--"],
                negative,
                GIT_INPUT,
              ),
            )
          : commits.length;
      return {
        branch,
        ...(names.has(branch) && { participant: names.get(branch) }),
        commits: commits.slice(0, DELETE_PREVIEW_COMMITS),
        total,
      };
    }),
  );
}

/**
 * Removes a room's checkouts, then its branches, then its folder (record and
 * log), as `reapRun` orders a run: a checkout that cannot be removed throws
 * and leaves the record, so a later delete or boot can try again. The
 * caller checks `roomWork` first. Branches go even when nothing merged them
 * (R18): a delete throws the room away. A branch the harness renamed into is
 * still the room's, read from `room.json`; a branch it switched to that
 * already existed is left for its owner.
 *
 * A branch git will not delete, such as one checked out elsewhere, is left,
 * as `dropBranches` leaves a run's: the checkouts are gone by then, and a
 * retry would fail the same way forever. Answers one line per branch left.
 */
export async function removeRoom(
  root: string,
  roomId: string,
): Promise<string[]> {
  // Before anything is removed: it checks the id.
  const prefix = branchPrefix(roomId);
  const left: string[] = [];
  // A harness can rename its branch out of the prefix. The record still
  // names it, and it is the room's to delete; read the record before its
  // folder goes.
  const { error, repos } = await roomRepos(root, roomId);
  if (error !== undefined) {
    left.push(
      `cannot read the room record: ${messageOf(error)}; only branches ` +
        `under ${prefix} are removed`,
    );
  }
  await removeOwnerWork(roomId, repos, left);
  rmSync(join(stateDirFor(root), "rooms", roomId), {
    recursive: true,
    force: true,
  });
  return left;
}

/**
 * `removeRoom`'s steps for any owner, a room or a chat (M11-14): in each
 * repository the caller names, the owner's checkouts, then its branches.
 * The caller removes its own folder after. Adds a line to `left` for each
 * branch it leaves.
 */
async function removeOwnerWork(
  ownerId: string,
  repos: ReadonlyMap<string, readonly SavedParticipant[]>,
  left: string[],
): Promise<void> {
  for (const [at, saved] of repos) {
    for (const path of await roomCheckouts(at, ownerId)) {
      await removeCheckout(at, path);
    }
    rmSync(join(stateDirFor(at), "wt", ownerId), {
      recursive: true,
      force: true,
    });
    // A room whose cwd is no repository has no branches.
    if ((await tryGitLine(at, ["rev-parse", "--git-dir"], GIT)) === null)
      continue;
    // A checkout removed by hand leaves an admin entry that still holds its
    // branch; `roomCheckouts` skipped the prune when the folder was gone.
    await worktreeGit(at, ["worktree", "prune"]);
    for (const branch of await roomBranches(at, ownerId, saved, left)) {
      try {
        await worktreeGit(at, ["branch", "-D", branch]);
      } catch (err) {
        left.push(`cannot delete branch ${branch}: ${messageOf(err)}`);
      }
    }
  }
}

/**
 * Reaps a dismissed room past retention (#235), unless a checkout holds
 * work nobody committed: that room is kept and named, at every boot until
 * someone looks. Answers whether the room is gone.
 */
async function reapRoom(id: string, pass: RepoPass): Promise<boolean> {
  const { root, onNotice } = pass;
  try {
    const work = await roomWork(root, id);
    if (work.length > 0) {
      onNotice(
        `keeping dismissed room ${id} in ${root} past retention: ` +
          `${work.length} uncommitted ${work.length === 1 ? "file" : "files"}, ` +
          `such as ${work[0]}`,
      );
      return false;
    }
    for (const line of await removeRoom(root, id)) {
      onNotice(`room ${id} in ${root}: ${line}`);
    }
  } catch (err) {
    onNotice(`cannot reap room ${id} in ${root}: ${messageOf(err)}`);
    return false;
  }
  onNotice(`reaped room ${id}`);
  return true;
}

/** What the chat pass needs, as `RepoPass` for one repository. */
interface ChatPass {
  /** `null` when the window cannot be read: no archive is reaped. */
  retentionMs: number | null;
  now: number;
  onNotice: (text: string) => void;
}

/**
 * Step 5: the chats (M11-14). Finishes each remove a daemon left at
 * `removing`, then reaps each archive past retention. Answers the id of
 * every chat with a `chat.json`, live or archived, so its checkouts are not
 * taken for orphans; `null` when a chats folder cannot be listed. A chat
 * folder with no `chat.json` names no chat: it is named, and its checkout
 * follows the orphan rule (decided at pickup 2026-11-27, #557).
 */
async function sweepChats(pass: ChatPass): Promise<Set<string> | null> {
  const kept = new Set<string>();
  const live = listChats(chatsDir(), pass.onNotice);
  if (live === null) return null;
  for (const id of live) {
    if (id === "archive") continue;
    const record = readChatFolder(chatDir(id), id, pass);
    if (record === null) continue;
    kept.add(id);
    if (record?.lifecycle === "removing") await finishRemove(id, pass);
  }
  // After the finishes, which move folders here.
  const archived = listChats(join(chatsDir(), "archive"), pass.onNotice);
  if (archived === null) return null;
  for (const id of archived) {
    const dir = archivedChatDir(id);
    let record = readChatFolder(dir, id, pass);
    if (record === null) continue;
    kept.add(id);
    if (record?.lifecycle === "removing") {
      await finishRemove(id, pass);
      // A finish writes `archived`; one that failed left `removing`.
      record = readChatFolder(dir, id, pass);
    }
    if (!record) continue;
    const since = Date.parse(record.removedAt ?? "");
    if (Number.isNaN(since)) {
      pass.onNotice(
        `keeping removed chat ${id}: its record carries no readable ` +
          "removedAt, so it cannot be dated against retention",
      );
      continue;
    }
    const past =
      record.lifecycle === "archived" &&
      pass.retentionMs !== null &&
      pass.now - since > pass.retentionMs;
    if (past && (await reapChat(record, pass.onNotice))) kept.delete(id);
  }
  return kept;
}

/**
 * The `chat.json` in `dir`. `null` when there is none: the folder names no
 * chat, and a notice names it, since nothing deletes it. `undefined` when
 * it cannot be read: the chat is kept and named.
 */
function readChatFolder(
  dir: string,
  id: string,
  { onNotice }: ChatPass,
): ChatRecord | null | undefined {
  const file = join(dir, "chat.json");
  if (!existsSync(file)) {
    onNotice(
      `the chat folder ${dir} has no chat.json, so its checkout follows ` +
        "the orphan rule; read any stderr log in it, then delete it by hand",
    );
    return null;
  }
  try {
    return readChatRecord(file, id);
  } catch (err) {
    onNotice(
      `cannot read chat ${id}'s record, so its checkout is kept and ` +
        `nothing of it is removed: ${messageOf(err)}`,
    );
    return undefined;
  }
}

/** The folders in `dir`, `[]` when it is missing, `null` when it cannot be
 *  read. A file there is no chat. */
function listChats(
  dir: string,
  onNotice: (text: string) => void,
): string[] | null {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    onNotice(`cannot list chats under ${dir}: ${messageOf(err)}`);
    return null;
  }
}

/** Finishes a chat's remove its record says is `removing`. A finish that
 *  throws is named, and the chat stays `removing`. */
async function finishRemove(id: string, { onNotice }: ChatPass): Promise<void> {
  try {
    for (const notice of await finishChatRemove(id)) {
      onNotice(`chat ${id}: ${notice.text}`);
    }
    onNotice(`finished the remove of chat ${id}`);
  } catch (err) {
    onNotice(`cannot finish chat ${id}: ${messageOf(err)}`);
  }
}

/**
 * Reaps a removed chat past retention, by `removeOwnerWork` in each
 * repository its record names, then its archived folder. One with
 * uncommitted work is kept and named, as a dismissed room is. A scratch
 * folder is left to `kapelle chat scratch`. Answers whether the chat is gone.
 */
async function reapChat(
  record: ChatRecord,
  onNotice: (text: string) => void,
): Promise<boolean> {
  const { id } = record;
  try {
    const repos = await ownerRepos(record.repositories ?? [], [
      record.participant,
    ]);
    const work = await ownerWork(id, repos.keys());
    if (work.length > 0) {
      onNotice(
        `keeping removed chat ${id} past retention: ${work.length} ` +
          `uncommitted ${work.length === 1 ? "file" : "files"}, such as ${work[0]}`,
      );
      return false;
    }
    const left: string[] = [];
    await removeOwnerWork(id, repos, left);
    for (const line of left) onNotice(`chat ${id}: ${line}`);
    rmSync(archivedChatDir(id), { recursive: true, force: true });
  } catch (err) {
    onNotice(`cannot reap chat ${id}: ${messageOf(err)}`);
    return false;
  }
  onNotice(`reaped chat ${id}`);
  return true;
}

/**
 * Remove one orphan checkout. The branch stays: with no record, the sweep
 * cannot tell whether it carries work worth keeping (decided at pickup).
 */
async function reconcileOrphan(path: string, pass: RepoPass): Promise<void> {
  const { root, onNotice } = pass;
  let changed: string[];
  try {
    changed = await changedPaths(path);
  } catch (err) {
    onNotice(`cannot inspect orphan worktree ${path}: ${messageOf(err)}`);
    return;
  }
  if (changed.length > 0) {
    onNotice(`leaving orphan worktree ${path}: it has uncommitted changes`);
    return;
  }
  // **A clean checkout is not the same as an empty one, and "the branch is
  // kept" only holds while HEAD is still on a branch.** `release`
  // (`core/worktree.ts`) refuses the same way and for the same measured reason
  // (#85): an agent that ran `git checkout <sha>` and committed left that work
  // on no ref at all, and removing the checkout takes its reflog with it, so
  // the commits become unreachable. Orphans are precisely the `kill -9` case,
  // which is when an agent is most likely to have been interrupted mid-move.
  const on = await tryGitLine(
    path,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    GIT,
  );
  if (on === null) {
    onNotice(
      `leaving orphan worktree ${path}: it is on a detached HEAD, so any ` +
        `commit there is on no branch and removing it would lose the work`,
    );
    return;
  }
  try {
    await removeCheckout(root, path);
  } catch (err) {
    onNotice(`cannot remove orphan worktree ${path}: ${messageOf(err)}`);
    return;
  }
  onNotice(`removed orphan worktree ${path}; its branch ${on} is kept`);
}

/** Does the repository have this exact local branch? */
async function hasBranch(root: string, branch: string): Promise<boolean> {
  try {
    await git(
      root,
      ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
      GIT,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete every branch the run owns. A task killed mid-run never reached the
 * record write that carries `branch`, so its name is reconstructed from the
 * run and task ids (`core/ids.ts`); a task that never acquired one has no
 * branch to delete and is skipped.
 */
async function dropBranches(
  root: string,
  id: string,
  record: RunRecord,
  onNotice: (text: string) => void,
): Promise<void> {
  for (const task of taskEntries(record)) {
    const taskId = task.id;
    if (!isString(taskId)) continue;
    let branch = isString(task.branch) ? task.branch : null;
    if (branch === null) {
      try {
        branch = branchName(id, taskId);
      } catch {
        // An id the naming scheme refuses names no branch of ours.
        continue;
      }
    }
    try {
      if (!(await hasBranch(root, branch))) continue;
      await worktreeGit(root, ["branch", "-D", branch]);
    } catch (err) {
      // A branch checked out somewhere else cannot be deleted, and the run is
      // still past retention; the record goes and the ref is left behind
      // rather than blocking the reap forever.
      onNotice(
        `cannot delete branch ${branch} for run ${id}: ${messageOf(err)}`,
      );
    }
  }
}

/** Remove a whole run past its window. Worktrees first; see the file header. */
async function reapRun(
  id: string,
  record: RunRecord,
  managed: readonly ManagedWorktree[],
  pass: RepoPass,
): Promise<void> {
  const { root, runsDir, onNotice } = pass;
  for (const worktree of managed) {
    if (worktree.runId !== id) continue;
    try {
      await removeCheckout(root, worktree.path);
    } catch (err) {
      onNotice(
        `cannot remove worktree ${worktree.path} for run ${id}; the run is ` +
          `kept for the next sweep: ${messageOf(err)}`,
      );
      return;
    }
  }
  // The checkouts are gone; the run's own husk of a directory may not be.
  rmSync(join(stateDirFor(root), "wt", id), { recursive: true, force: true });

  await dropBranches(root, id, record, onNotice);

  rmSync(join(runsDir, id), { recursive: true, force: true });
  onNotice(`reaped run ${id}`);
}

/**
 * `git` for a command that reads or writes `.git/worktrees/`: the same
 * per-repository queue `core/worktree.ts` uses, because a concurrent
 * `worktree add` can leave an entry these commands read half-written (#203).
 */
async function worktreeGit(cwd: string, args: string[]): Promise<string> {
  return serializeWorktreeMutation(await mutationKey(cwd), () =>
    git(cwd, args, GIT),
  );
}

/** `git worktree remove --force`, then what git for Windows left (#658). */
async function removeCheckout(root: string, path: string): Promise<void> {
  await worktreeGit(root, ["worktree", "remove", "--force", path]);
  await removeLeftovers(path);
}

/** Every run record under one repository, or `null` when the directory cannot be read. */
function readRecords(pass: RepoPass): Map<string, RunRecord | null> | null {
  const { runsDir, onNotice } = pass;
  const records = new Map<string, RunRecord | null>();
  let ids: string[] = [];
  try {
    ids = readdirSync(runsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return records;
    onNotice(`skipping runs under ${runsDir}: ${messageOf(err)}`);
    return null;
  }
  for (const id of ids) {
    records.set(id, readRunRecord(join(runsDir, id, "run.json"), id));
  }
  return records;
}

/**
 * A run left mid-flight is terminal from here on: `killed`, and so is each
 * task it had running, with a fresh `endedAt`, which is also what keeps it
 * inside the retention window. `killed` is a record word like `queued` and
 * `running` — `core/run.ts` never settles on it — and it tells a client the
 * daemon died under the run rather than that the run failed (M5-5, #137).
 * `events.jsonl` is left alone: a `_client_run_finished` the run never wrote
 * would be a lie, and a stream that ends without one already means "ask
 * `GET /runs/:id`".
 *
 * Returns the ids left running for a verified live writer, so retention does
 * not report the same run a second time.
 */
async function markCrashed(
  records: Map<string, RunRecord | null>,
  pass: RepoPass,
): Promise<Set<string>> {
  const { runsDir, now, onNotice } = pass;
  const liveWriters = new Set<string>();
  for (const [id, record] of records) {
    if (record?.status !== "running") continue;
    const recorded = recordedRunWriter(record.writer);
    const writer = await verifiedRunWriter(record.writer);
    if (writer) {
      onNotice(
        `leaving run ${id} in ${pass.root} alone: its writer pid ` +
          `${writer.pid} is still alive`,
      );
      liveWriters.add(id);
      continue;
    }
    const proof = recorded && writerProof(recorded, process.platform);
    if (recorded && proof?.value === null && isAlive(recorded.pid)) {
      onNotice(
        `marking run ${id} in ${pass.root} killed: its recorded writer pid ` +
          `${recorded.pid} is alive but has no ${proof.kind}, so it cannot be ` +
          "verified; stop it by hand if it is still running",
      );
    }
    const rewritten: RunRecord = {
      ...record,
      status: "killed",
      endedAt: new Date(now).toISOString(),
      tasks: taskEntries(record).map((task) =>
        task.status === "running" ? { ...task, status: "killed" } : task,
      ),
    };
    // Isolated per record: one unwritable `run.json` — a full disk, a
    // read-only mount, the wrong owner — must not take this repository's
    // worktree reconciliation, reaping and orphan cleanup down with it, which
    // is what an escape to `sweepBoot`'s catch would do on this and every
    // later boot. The old record stays `running` and is retried next time.
    try {
      await writeRecord(join(runsDir, id, "run.json"), rewritten);
      records.set(id, rewritten);
    } catch (err) {
      onNotice(
        `cannot mark run ${id} in ${pass.root} as killed: ${messageOf(err)}`,
      );
    }
  }
  return liveWriters;
}

/** Reap every run whose window has passed. */
async function reapExpired(
  records: Map<string, RunRecord | null>,
  managed: readonly ManagedWorktree[],
  pass: RepoPass,
  liveWriters: ReadonlySet<string>,
): Promise<void> {
  for (const [id, record] of records) {
    if (!record) continue;
    // Only terminal runs are reapable. A `running` record can still be here:
    // `markCrashed` above isolates a write that failed, and a live
    // `cli.ts run --file` run in an added repository writes the same status.
    // Its worktree is the one thing this pass exists to keep, and `startedAt`
    // is no licence to remove it — the story reaps terminal runs only.
    if (record.status === "running") {
      if (!liveWriters.has(id)) {
        pass.onNotice(
          `keeping run ${id} in ${pass.root}: it still reads running, so it ` +
            `is not terminal and retention does not apply`,
        );
      }
      continue;
    }
    const since = terminalSince(record);
    if (since === null) {
      pass.onNotice(
        `keeping run ${id} in ${pass.root}: its record carries no readable ` +
          `startedAt or endedAt, so it cannot be dated against retention`,
      );
      continue;
    }
    if (pass.now - since <= pass.retentionMs) continue;
    try {
      await reapRun(id, record, managed, pass);
    } catch (err) {
      // Isolated like `markCrashed`: a directory that cannot be removed must
      // not take the repository's later records and orphan pass down with it.
      pass.onNotice(`cannot reap run ${id} in ${pass.root}: ${messageOf(err)}`);
    }
  }
}

/**
 * Step 4: rewrite each room a crash left `active`, and answer which rooms
 * have a record, so their checkouts are not taken for orphans. A record
 * that cannot be read is named and its room's checkouts are kept anyway:
 * the directory is ours, so whatever is in it is not an orphan's.
 */
async function sweepRooms(pass: RepoPass): Promise<Set<string>> {
  const { root, onNotice } = pass;
  const dir = join(stateDirFor(root), "rooms");
  const kept = new Set<string>();
  let ids: string[];
  try {
    ids = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      onNotice(`skipping rooms under ${dir}: ${messageOf(err)}`);
    }
    return kept;
  }
  for (const id of ids) {
    const file = join(dir, id, "room.json");
    if (!existsSync(file)) continue;
    kept.add(id);
    let record: RoomRecord;
    try {
      record = readRoomRecord(file);
    } catch (err) {
      onNotice(`skipping ${file}: ${messageOf(err)}`);
      continue;
    }
    // A dismissed room is dated from its dismiss, which moves `updatedAt`.
    // A paused one is never reaped: it can still revive.
    const since = Date.parse(record.updatedAt);
    if (record.status === "dismissed" && Number.isNaN(since)) {
      onNotice(
        `keeping room ${id} in ${root}: its record carries no readable ` +
          "updatedAt, so it cannot be dated against retention",
      );
    } else if (
      record.status === "dismissed" &&
      pass.now - since > pass.retentionMs
    ) {
      if (await reapRoom(id, pass)) kept.delete(id);
      continue;
    }
    const fixed = crashed(record);
    let changed = fixed !== record;
    // A crash or a shutdown's grace can kill a turn. Once per lock: the
    // notice stays in the record while the file does, and goes at the boot
    // after it is deleted, revived or not. Tombstones have no live harness and
    // their notices are frozen; nothing displays a tombstone notice today.
    for (const p of fixed.participants) {
      const noted = p.notices.filter(isLockNotice);
      if (p.status !== "killed" && noted.length === 0) continue;
      const lock = await indexLock(p.worktree);
      if (!lock && noted.length > 0) {
        changed = true;
        p.notices = p.notices.filter((n) => !isLockNotice(n));
      } else if (lock && !noted.some((n) => n.text.includes(lock))) {
        changed = true;
        p.notices = [...p.notices, { text: lockNotice(lock) }];
      }
    }
    if (!changed) continue;
    try {
      writeRoomRecord(file, fixed);
    } catch (err) {
      onNotice(
        `cannot mark room ${id} in ${root} as paused: ${messageOf(err)}`,
      );
    }
  }
  return kept;
}

const LOCK_NOTICE_START = "git left ";

/** The notice for a lock a cut turn left. */
const lockNotice = (lock: string) =>
  `${LOCK_NOTICE_START}${lock} when this participant's turn was cut; git ` +
  "refuses to commit in this checkout while it is there. Check that no git " +
  "process still runs in it, then delete the file.";

/** Whether `notice` is one `lockNotice` wrote. */
const isLockNotice = (notice: { text: string }) =>
  notice.text.startsWith(LOCK_NOTICE_START) &&
  notice.text.includes("index.lock when this participant's turn was cut");

/** The checkout's `index.lock`, when git left one, or `null`. */
async function indexLock(worktree: string): Promise<string | null> {
  const gitDir = await tryGitLine(
    worktree,
    ["rev-parse", "--absolute-git-dir"],
    GIT,
  );
  if (gitDir === null) return null;
  const lock = join(gitDir, "index.lock");
  return existsSync(lock) ? lock : null;
}

/** Steps 2 to 4 for one repository. */
async function sweepRepo(
  root: string,
  retentionMs: number,
  now: number,
  onNotice: (text: string) => void,
  recorded: ReadonlySet<string> | null,
): Promise<void> {
  const pass: RepoPass = {
    root,
    runsDir: join(stateDirFor(root), "runs"),
    retentionMs,
    now,
    onNotice,
  };
  // Before the runs: a runs directory that cannot be read must not leave a
  // crashed room reading `active`.
  const rooms = await sweepRooms(pass);
  const records = readRecords(pass);
  if (records === null) {
    onNotice(`skipping reap and orphan cleanup in ${root} until the next boot`);
    return;
  }
  const liveWriters = await markCrashed(records, pass);

  const managed = existsSync(join(stateDirFor(root), "wt"))
    ? await managedWorktrees(pass)
    : [];
  // Records were still worth marking — that needs no git — but nothing below
  // is safe without the list: see `managedWorktrees` on why `null` is not `[]`.
  if (managed === null) {
    onNotice(`skipping reap and orphan cleanup in ${root} until the next boot`);
    return;
  }

  await reapExpired(records, managed, pass, liveWriters);

  // Without every room's and chat's record, a checkout here is not
  // provably an orphan (M11-2, M11-14).
  if (recorded === null) {
    onNotice(`skipping orphan cleanup in ${root} until the next boot`);
    return;
  }
  // Orphans last: a run reaped just above may have failed to remove a
  // checkout, in which case its record is still there and it is not an orphan.
  for (const worktree of managed) {
    const id = worktree.runId;
    if (records.get(id) || rooms.has(id) || recorded.has(id)) continue;
    await reconcileOrphan(worktree.path, pass);
  }
}

/**
 * Every room id with a `room.json` under one of `roots`, read before any
 * repository is swept (M11-2): a participant's checkout can be in another
 * repository than its room's record. `null` when a rooms folder cannot be
 * read, so no orphan is named on a guess.
 */
function recordedRooms(
  roots: readonly string[],
  onNotice: (text: string) => void,
): Set<string> | null {
  const ids = new Set<string>();
  for (const root of roots) {
    const dir = join(stateDirFor(root), "rooms");
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      onNotice(`cannot list rooms under ${dir}: ${messageOf(err)}`);
      return null;
    }
    for (const id of names) {
      if (existsSync(join(dir, id, "room.json"))) ids.add(id);
    }
  }
  return ids;
}

/**
 * The window for removed chats. An archive is in no repository, so no
 * project file sets it: the option (tests), then `KAPELLE_RETENTION_MS`,
 * then the default. `null`, and named, when the variable is bad.
 */
function chatRetentionMs(
  override: number | undefined,
  onNotice: (text: string) => void,
): number | null {
  if (override !== undefined) return override;
  try {
    return readEnvConfig().retentionMs ?? DEFAULT_RETENTION_MS;
  } catch (err) {
    onNotice(`not reaping removed chats: ${messageOf(err)}`);
    return null;
  }
}

/**
 * A workspace whose repository is no longer at the path that keys it (#129).
 *
 * State is keyed on the repository's path (`stateDirFor`), which is the
 * decision that makes this case exist: a rename changes the key, and the old
 * workspace — possibly holding the only copy of a failed task's work — is
 * orphaned. A path that is gone reads identically for a rename, a move and a
 * delete, and those want opposite answers, so this **never deletes on its own
 * judgement**. With an asker it asks; without one it reports and keeps.
 */
async function sweepStranded(
  root: string,
  onNotice: (text: string) => void,
  ask?: (question: string) => Promise<boolean>,
): Promise<void> {
  const workspace = stateDirFor(root);
  // A repository that never ran leaves nothing behind, so there is nothing to
  // report and nobody to interrupt.
  if (!existsSync(workspace)) return;

  const where = `${root} is gone, but its kapelle workspace is still at ${workspace}`;
  if (ask && (await ask(`${where}. Remove it?`))) {
    try {
      rmSync(workspace, { recursive: true, force: true });
      onNotice(`removed the stranded workspace ${workspace}`);
    } catch (err) {
      onNotice(`cannot remove ${workspace}: ${messageOf(err)}`);
    }
    return;
  }

  // Both endings get an exact command. The move is one verb rather than a
  // printed `mv`, because `mv` alone leaves every checkout `prunable` and the
  // next `git worktree prune` deletes the work it just moved (measured
  // 2026-09-20; `moveWorkspace` in `core/worktree.ts` does the repair).
  onNotice(
    `${where}. It holds that repository's worktrees and run records, and ` +
      `nothing will delete it. If you moved or renamed the repository: ` +
      `kapelle workspace move ${root} <new-path>. If you deleted it: ` +
      `rm -rf ${workspace}.`,
  );
}

/**
 * Reconcile every added repository, then the previous daemon's children.
 * Called between the instance claim and `restoreRuns`, so no request ever
 * meets half-swept state.
 */
export async function sweepBoot(options: SweepOptions): Promise<void> {
  const {
    repos,
    childrenFile,
    retentionMs: overrideRetentionMs,
    now = Date.now(),
    onNotice = (text: string) => console.error(text),
  } = options;

  // Caught like a repository: `sweepChildren` removes files and signals
  // processes, and the file header's promise is that nothing here throws — an
  // unhandled rejection out of the boot path would exit past `daemon/main.ts`'s
  // `orExit` and leave the claim file behind.
  try {
    await sweepChildren(childrenFile, onNotice);
  } catch (err) {
    onNotice(`cannot sweep ${childrenFile}: ${messageOf(err)}`);
  }
  // Once per boot, before the repositories: `<stateDir>/chats/` is one
  // folder for the whole daemon (M11-14).
  let chats: Set<string> | null = null;
  try {
    chats = await sweepChats({
      retentionMs: chatRetentionMs(overrideRetentionMs, onNotice),
      now,
      onNotice,
    });
  } catch (err) {
    onNotice(`cannot sweep chats: ${messageOf(err)}`);
  }
  const rooms = recordedRooms(
    [...repos, ...(options.roomRoots ?? [])],
    onNotice,
  );
  const recorded = rooms && chats && new Set([...rooms, ...chats]);
  for (const root of repos) {
    try {
      // The repository itself is gone — moved, renamed, or deleted. Its
      // workspace is not, and the three cases are indistinguishable from
      // here, so nothing is reaped without an answer (#129).
      if (!existsSync(root)) {
        await sweepStranded(root, onNotice, options.ask);
        continue;
      }
      // M2-7: per repository. An explicit option (tests) wins, then
      // `KAPELLE_RETENTION_MS`, then that repo's `.kapelle/config.json`,
      // then the built-in — and a bad config skips only this repo.
      const retentionMs =
        overrideRetentionMs ?? resolveRetentionMs(root) ?? DEFAULT_RETENTION_MS;
      await sweepRepo(root, retentionMs, now, onNotice, recorded);
    } catch (err) {
      onNotice(`cannot sweep ${root}: ${messageOf(err)}`);
    }
  }
}
