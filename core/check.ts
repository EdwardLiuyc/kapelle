/**
 * The login check and the saved models (M9-4, #299).
 *
 * **A check session** starts one ready agent in a new temporary folder:
 * `initialize` and `session/new`, with no prompt, so no tokens. It reads the
 * model list from the `configOptions` entry with `category: "model"`, works
 * out the login state, deletes the session when the agent can, and stops the
 * agent. Every check has a time limit. A temporary folder, so a project's own
 * settings (pi and opencode read them) show only in a real session there.
 *
 * **`login` means "this agent can open a session and use its models"**, not
 * "the person has an account" (decided by the person, 2026-10-28). So
 * opencode is `ok` whenever `session/new` opens, free models included.
 *
 * **The login state comes from each agent's own signal** (§Models and login,
 * `loginSignal` in the registry). `-32000` on `session/new` is "logged out"
 * for every agent: pi, codex and kimi send it. A load is the same signal on
 * codex and kimi (`loadNeedsLogin`): they refuse a logged-out load, so one
 * that works is `ok`. claude opens a session logged out and says so in
 * `_auth/status_update` with `kind: "none"`, so its check waits for that
 * notice. copilot never says: `unknown`. A check that fails or runs out of
 * time is `unknown` too.
 *
 * **A real room session keeps the file fresh at no cost** (decided
 * 2026-10-28): `noteSession` takes what its `session/new`, a successful
 * `session/load` where measured, and its notices already said. Nothing
 * waits for it.
 *
 * The file holds facts only, as `harnesses.json` does. The login hint comes
 * from today's registry when it is read. Never an account field: only the
 * notice's kind leaves `AcpAgent`, and only the state is saved.
 *
 * **The file is a cache.** A write that fails is dropped, in one place
 * (`saveCheck`): no check, route or room fails over it, and the next check
 * writes it again.
 *
 * **Each result is saved when its own check ends** (#646), not when the
 * last one does, and `runChecks` tells `onResult` then. A streamed
 * `POST /harnesses` shows each agent as it lands, and a stream cut halfway
 * still leaves the finished results here.
 */

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpAgent, RpcError, SpawnError } from "../protocol/agent.ts";
import {
  AGENTS,
  type AgentEntry,
  resolveEnv,
  type SetupSpec,
} from "../protocol/registry.ts";
import type { SessionConfigOption } from "../protocol/types.ts";
import { replaceFileSync } from "../shared/files.ts";
import { describe, type Setup } from "./harnesses.ts";
import { stateDir } from "./runtime.ts";

type Login = "ok" | "logged_out" | "unknown";

interface Model {
  id: string;
  name: string;
}

/** One agent in `checks.json`. */
export interface AgentCheck {
  /** When a check or a real session last said something. A revive whose
   *  load sends no models says nothing, so it leaves this as it was. */
  checkedAt: string;
  /** The ACP program's version the find saw at the last check. A real
   *  session keeps it. */
  version?: string;
  login: Login;
  models?: Model[];
  model?: string;
  /** The last check could not open a session: it ran out of time, or the
   *  agent failed to start or to answer. Its login is `unknown`, and the
   *  models stay as they were: a failure disproves no list. A real session
   *  that reports clears it. */
  failed?: Failure;
}

type Failure = "timeout" | "error";

/** What a session said: a check's whole result, or part of one. */
export type Seen = Partial<Pick<AgentCheck, "login" | "models" | "model">>;

/** How long one check may take. claude's own login probe may take 5 s
 *  before its notice comes; the slowest start measured is 3.5 s. */
const CHECK_TIMEOUT_MS = 15_000;

/** How far into a check's limit claude's notice may come: 12 s of 15. It is
 *  counted from the check's start, so it covers the harness start too: a
 *  3.5 s start and a 5 s probe (§Models and login) leave 3.5 s to spare. */
const NOTICE_SHARE = 0.8;

/** `session/new` failed this way: log in first (§Models and login). */
const AUTH_REQUIRED = -32000;

const authRequired = (err: unknown) =>
  err instanceof RpcError && err.code === AUTH_REQUIRED;

/** The next step for an agent that failed to start (M10-2, #462): its login
 *  command when it is logged out, else where its stderr went. With no log,
 *  `askVerbose` asks for `--verbose`, which a caller sets only when it is off
 *  and can be turned on. "In the foreground", because a detached run ignores
 *  the flag. A failed spawn has no stderr to ask for, so it never gets that
 *  line. A `--cmd` agent has no `setup`, so no login command of its own. */
export function startHelp(
  err: unknown,
  setup: SetupSpec | undefined,
  log: string | null,
  askVerbose = false,
): string | undefined {
  if (authRequired(err)) {
    return `log in first: ${setup?.login ?? "with the agent's own login command"}`;
  }
  if (log) return `the agent's stderr is in ${log}`;
  if (askVerbose && !(err instanceof SpawnError)) {
    return "run it again in the foreground with --verbose to see its stderr";
  }
  return undefined;
}

/** The model list and the current model, from `session/new`'s options. A
 *  grouped list is made flat. Nothing when there is no model option. A room
 *  reads a participant's live list with it too (M9-6). */
export function modelsOf(options: SessionConfigOption[]): Seen {
  const o = options.find((x) => x.category === "model");
  if (o?.type !== "select" || !Array.isArray(o.options)) return {};
  const models = o.options
    .flatMap((x) => ("options" in x ? x.options : [x]))
    .map(({ value, name }) => ({ id: value, name }));
  return { models, model: o.currentValue };
}

/** The login state a notice's kind gives. */
const fromNotice = (kind: string): Login =>
  kind === "none" ? "logged_out" : "ok";

/** The login state an open session gives, with no notice: `ok` where a
 *  logged-out agent fails `session/new`, else nothing yet (claude's notice
 *  says it) or `unknown` (copilot). */
function fromSession(setup: SetupSpec): Login | undefined {
  if (setup.loginSignal === "notice") return undefined;
  return setup.loginSignal === "none" ? "unknown" : "ok";
}

/** Checks that are running, so the daemon's shutdown can stop them too. */
const runningChecks = new Set<{
  cancel: () => void;
  done: Promise<void>;
}>();

/** Bumped by `stopChecks`, so a canceled run does not save its unknown result. */
let checkGeneration = 0;

/**
 * Cancels every check in flight and resolves once each has stopped its harness
 * and finished its own cleanup. The daemon calls this on shutdown, as it does
 * `stopNpmInstalls`, so no check outlives the process.
 */
export async function stopChecks(): Promise<void> {
  checkGeneration += 1;
  const active = [...runningChecks];
  for (const check of active) check.cancel();
  await Promise.all(active.map(({ done }) => done));
}

/** Runs one check session. Never throws: a check that could not open a
 *  session is `failed`, with its login `unknown`. */
export async function checkAgent(
  launch: AgentEntry["launch"],
  setup: SetupSpec,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<Seen & { login: Login; failed?: Failure }> {
  let cwd: string;
  try {
    cwd = mkdtempSync(join(tmpdir(), "kapelle-check-"));
  } catch {
    return { login: "unknown", failed: "error" };
  }
  let notice: string | undefined;
  let heard: (kind: string) => void = () => {};
  const noticed = new Promise<string>((ok) => {
    heard = ok;
  });
  const agent = new AcpAgent({
    name: setup.program,
    command: launch.command,
    args: launch.args,
    env: resolveEnv(launch.env),
    cwd,
    requestTimeoutMs: timeoutMs,
    onAuthStatus: (kind) => {
      notice ??= kind;
      heard(kind);
    },
  });
  let cancel!: () => void;
  const cancelled = new Promise<undefined>((ok) => {
    cancel = () => ok(undefined);
  });
  let finish!: () => void;
  const done = new Promise<void>((ok) => {
    finish = ok;
  });
  const active = { cancel, done };
  runningChecks.add(active);
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const late = new Promise<undefined>((ok) => {
    timer = setTimeout(() => {
      timedOut = true;
      ok(undefined);
    }, timeoutMs);
  });
  // claude's notice is waited for only so long, inside the check's own
  // limit: a session that opened with no notice did not fail.
  let noticeTimer: NodeJS.Timeout | undefined;
  const noticeLate = new Promise<undefined>((ok) => {
    noticeTimer = setTimeout(() => ok(undefined), timeoutMs * NOTICE_SHARE);
  });
  const work = async (): Promise<Seen & { login: Login }> => {
    const init = await agent.start();
    try {
      await agent.newSession();
    } catch (err) {
      if (authRequired(err)) return { login: "logged_out" };
      throw err;
    }
    const seen = modelsOf(agent.configOptions);
    if (init.agentCapabilities?.sessionCapabilities?.delete) {
      await agent.deleteSession().catch(() => {});
    }
    // claude's notice comes after `initialize`, from a probe of its own.
    if (setup.loginSignal === "notice") {
      // Read `notice` after the wait: one that came in the same tick as the
      // timer is kept, not overwritten.
      const heardKind = await Promise.race([noticed, noticeLate]);
      notice ??= heardKind;
    }
    const login = notice ? fromNotice(notice) : fromSession(setup);
    return { ...seen, login: login ?? "unknown" };
  };
  // The stop below fails what a late `work` still waits on: not unhandled.
  const working = work();
  working.catch(() => {});
  try {
    return (
      (await Promise.race([working, late, cancelled])) ?? {
        login: "unknown",
        failed: timedOut ? "timeout" : "error",
      }
    );
  } catch {
    return { login: "unknown", failed: "error" };
  } finally {
    clearTimeout(timer);
    clearTimeout(noticeTimer);
    try {
      await agent.stop();
    } finally {
      // Cleanup is best effort: a harness can make its temporary folder
      // undeletable, but that must not turn the check into a throw.
      await rm(cwd, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      }).catch(() => {});
      runningChecks.delete(active);
      finish();
    }
  }
}

const checksFile = () => join(stateDir(), "checks.json");

/** What a real session last reported for an agent, field by field, and when
 *  it last wrote the entry: a reply merges a field over a check's result only
 *  when the room reported that field after the check's own answer. */
const sessionSaid = new Map<
  string,
  { at: string; fields: Partial<Record<keyof Seen, string>> }
>();

/** One map per running `runChecks`: what real sessions said while it ran,
 *  by agent. A session wins the fields it gave, the check wins the rest.
 *  "Newer" means it arrived during the check, not that it is later than the
 *  check's own answer: a live session is the stronger evidence. */
const sessionsDuringChecks = new Set<Map<string, Seen>>();

/** The saved checks, by agent id. Empty when the file is missing or bad. */
export function readChecks(): Record<string, AgentCheck> {
  try {
    const c: unknown = JSON.parse(readFileSync(checksFile(), "utf8"));
    return typeof c === "object" && c !== null && !Array.isArray(c)
      ? (c as Record<string, AgentCheck>)
      : {};
  } catch {
    return {};
  }
}

/** Changes one agent's entry, atomically. Read and write are synchronous,
 *  so a check and a room session in the same daemon never lose a write.
 *  A write that fails is dropped: the file is a cache. */
function saveCheck(id: string, change: (old?: AgentCheck) => AgentCheck) {
  const all = readChecks();
  all[id] = change(all[id]);
  try {
    // `stateDir` throws too, on a state folder that is not safe.
    const file = checksFile();
    const tmp = `${file}.tmp`;
    // The tmp+rename below is the atomic write; the repo has no JSON-store seam.
    // pi-lens-ignore: no-raw-json-store-write
    writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    replaceFileSync(tmp, file);
  } catch {
    // Dropped, as above.
  }
}

/**
 * The ready agents to check: all of them when `force` (every
 * `POST /harnesses`, decided 2026-10-28), else each one with no saved
 * check (the first start), a new version, or a list missing from an agent
 * that can open a session. One logged out, or unknown, settles: else each
 * chat start would start it again. `POST /harnesses` or a real session
 * updates it. `ok` with no list cannot loop today: every measured harness
 * sends the model option, and an empty one still saves `models: []`.
 */
export function dueForCheck(
  s: Setup,
  checks: Record<string, AgentCheck>,
  force: boolean,
): string[] {
  return describe(s)
    .filter((a) => a.state === "ready")
    .map((a) => a.id)
    .filter((id) => {
      const c = checks[id];
      return (
        force ||
        !c ||
        c.version !== s.found[id]?.acpVersion ||
        (c.login === "ok" && !c.models)
      );
    });
}

/** Checks `ids`, all at the same time, and saves each result whole as its
 * own check ends. `onResult` hears each id then, with the entry that check
 * concluded: the file may still hold an older one when its write is
 * dropped, and a route must answer with what was decided, not with that. */
export async function runChecks(
  ids: string[],
  found: Setup["found"],
  timeoutMs?: number,
  onResult?: (id: string, entry: AgentCheck | undefined) => void,
): Promise<void> {
  const generation = checkGeneration;
  // A real session can report while a check runs: keep what it said, field
  // by field, so a models-only load does not throw away a fresh login.
  const during = new Map<string, Seen>();
  sessionsDuringChecks.add(during);
  /** The entry this check concluded, merged with what a session said while
   *  it ran and with the models a failed check does not disprove. */
  const settled = (
    id: string,
    r: NonNullable<Awaited<ReturnType<typeof checkAgent>>>,
  ): AgentCheck => {
    const old = readChecks()[id];
    const version = found[id]?.acpVersion;
    const { failed, ...result } = r;
    return {
      checkedAt: new Date().toISOString(),
      ...(version && { version }),
      ...(failed && { models: old?.models, model: old?.model }),
      ...result,
      ...during.get(id),
      // The mark explains the `unknown` login. Only a session that gave a
      // login of its own replaces both; a models-only one leaves them.
      ...(failed && !during.get(id)?.login && { failed }),
    };
  };
  try {
    await Promise.all(
      ids.map(async (id) => {
        const a = AGENTS[id];
        const r = a?.setup
          ? await checkAgent(a.launch, a.setup, timeoutMs)
          : undefined;
        // A shutdown canceled this check: its unknown answer is not a new
        // fact, and nothing is saved or told.
        const entry =
          r && generation === checkGeneration ? settled(id, r) : undefined;
        if (entry) saveCheck(id, () => entry);
        onResult?.(id, entry);
      }),
    );
  } finally {
    // Here, not after: a throw must not leave a map nobody reads.
    sessionsDuringChecks.delete(during);
  }
}

/**
 * What a real room session said (3A, decided 2026-10-28): its models replace
 * the saved ones, and its login state replaces the saved one. The version
 * stays the last check's. An agent kapelle does not look for is skipped.
 */
export function noteSession(id: string, seen: Seen): void {
  if (!Object.hasOwn(AGENTS, id) || !AGENTS[id]?.setup) return;
  if (Object.keys(seen).length === 0) return;
  const at = new Date().toISOString();
  const said = sessionSaid.get(id) ?? { at, fields: {} };
  said.at = at;
  for (const field of Object.keys(seen) as (keyof Seen)[]) {
    said.fields[field] = at;
  }
  sessionSaid.set(id, said);
  // The same rule as `runChecks`: the failed mark goes with the login it
  // explains, so only a session that gives a login clears it.
  saveCheck(id, (old) => ({
    login: "unknown",
    ...old,
    ...seen,
    ...(seen.login && { failed: undefined }),
    checkedAt: at,
  }));
  // Newer than any check running now, even when the write failed.
  for (const d of sessionsDuringChecks) d.set(id, { ...d.get(id), ...seen });
}

/** What a room needs to report its session: the models in it, and the
 *  state an open session gives. A `loaded` session gives it only where the
 *  registry says `loadNeedsLogin`, which is codex and kimi: they refuse a
 *  load logged out, so one that works is `ok`. The other four, pi, opencode,
 *  claude and copilot, load a session logged out (§Models and login,
 *  2026-10-30), so for them a load that works proves nothing.
 *
 *  Its models after a load need no rule of their own; saving them is safe:
 *  a harness that sends no options on a load gives `{}`, and `noteSession`
 *  writes nothing, not even `checkedAt`; one that sends options answers for
 *  itself. claude's notice after a load is the same: the harness's own
 *  statement of its login, not a guess from a load that worked. */
export function sessionSeen(
  setup: SetupSpec,
  options: SessionConfigOption[],
  loaded: boolean,
): Seen {
  // A working load is the ok signal when the harness refuses a logged-out
  // one, unless the registry names the notice as its login signal: that
  // notice comes during the load, and this report would overwrite it. codex
  // sends a notice too, without that flag; its notice and its load agree.
  let login: Login | undefined;
  if (!loaded) login = fromSession(setup);
  else if (setup.loadNeedsLogin && setup.loginSignal !== "notice") login = "ok";
  return { ...modelsOf(options), ...(login && { login }) };
}

/** The state a notice gives, for a room. */
export const noticeSeen = (kind: string): Seen => ({ login: fromNotice(kind) });

/** `-32000` on a room's `session/new`: logged out. Nothing for another
 *  error. */
export const failureSeen = (err: unknown): Seen | undefined =>
  authRequired(err) ? { login: "logged_out" } : undefined;

/** The entry a reply sends for `id`: what a stream's own check concluded,
 *  with only the fields a room's session reported after it merged over.
 *
 *  The file is not read as a whole. A room's report writes its fields over
 *  whatever the file held, so a models-only report re-dates an entry whose
 *  login may be older than the check's, and that stale login must not come
 *  back. A file entry a later check wrote is newer all through, and is
 *  taken as it is; one the check's own write left behind is older, and the
 *  check's conclusion is the answer. */
export function entryForReply(
  mine: AgentCheck | undefined,
  saved: AgentCheck | undefined,
  id: string,
): AgentCheck | undefined {
  if (!mine || !saved) return mine ?? saved;
  // Only a time that is a real one and later than the check's makes the file
  // newer. A stale entry, or one whose time was written by hand, leaves the
  // check's own conclusion as the answer.
  const mineAt = Date.parse(mine.checkedAt);
  if (!(Date.parse(saved.checkedAt) > mineAt)) return mine;
  const said = sessionSaid.get(id);
  if (!said || said.at !== saved.checkedAt) return saved;
  // The room wrote the file last, so the entry's time is its own: a field it
  // did not report may be older than this check's answer, and must not come
  // back. Merge only the fields the room reported after the check, and keep
  // the file's time as the last time anything was said.
  const merged: AgentCheck = { ...mine, checkedAt: saved.checkedAt };
  for (const field of Object.keys(said.fields) as (keyof Seen)[]) {
    const at = said.fields[field];
    if (!at || !(Date.parse(at) > mineAt)) continue;
    if (field === "login") {
      merged.login = saved.login;
      merged.failed = saved.failed;
    } else if (field === "models") {
      merged.models = saved.models;
    } else if (field === "model") {
      merged.model = saved.model;
    }
  }
  return merged;
}

/** The fields a check adds to `GET /harnesses`'s entry. */
interface CheckFields {
  login?: Login;
  loginHint?: string;
  checkFailed?: Failure;
  models?: Model[];
  model?: string;
  loginCheckedAt?: string;
}

/** One agent's saved check, as `GET /harnesses` shows it. The hint only
 *  when the person may need it. */
export function checkFields(
  id: string,
  c: AgentCheck | undefined,
): CheckFields {
  if (!c) return {};
  const hint = AGENTS[id]?.setup?.login;
  return {
    login: c.login,
    // A failed check is no login problem: no login advice for it.
    ...(c.failed
      ? { checkFailed: c.failed }
      : c.login !== "ok" && hint && { loginHint: hint }),
    ...(c.models && { models: c.models }),
    ...(c.model !== undefined && { model: c.model }),
    loginCheckedAt: c.checkedAt,
  };
}
