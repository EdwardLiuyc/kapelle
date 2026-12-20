// This suite spans records, runtime state and real git for one boot pass.
// pi-lens-ignore: high-import-coupling
/**
 * Sweep tests — story M2-5, issue #35.
 *
 * Against real git, like `core/tests/worktree.test.ts`: every claim here is a
 * claim about what git does with worktrees and refs. The clock is injected,
 * so the retention boundary is a value and not a wait.
 */

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, type TestContext, test } from "node:test";
import { promisify } from "node:util";
import {
  gitRepo,
  isolateStateHome,
  needs,
  scriptedGit,
  tempDir,
  testPipe,
  unixOnly,
  windowsOnly,
} from "../../integration/helpers.ts";
import { ownPipe, pipeName, processIdentity } from "../../shared/process.ts";
import { archivedChatDir, chatDir } from "../chat.ts";
import { DEFAULT_RETENTION_MS } from "../config.ts";
import { HALL_ID, newChatId, newRoomId } from "../ids.ts";
import { readRoomRecord, roomFile, writeRoomRecord } from "../room/record.ts";
import type { RoomRecord } from "../room/types.ts";
import { realPathSyncOnDisk, stateDirFor } from "../runtime.ts";
import { roomWork, sweepBoot, verifiedRunWriter } from "../sweep.ts";
import {
  mutationKey,
  openWorktrees,
  serializeWorktreeMutation,
} from "../worktree.ts";

isolateStateHome();

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run("git", args, { cwd })).stdout.trim();

const RUN_ID = "20260906-120000-abcd";
/** A second run id, for a worktree that must survive the first run's pass. */
const ORPHAN_ID = "20260906-120001-efgh";
const NOW = Date.parse("2026-09-17T00:00:00.000Z");

/**
 * The sweep reads `KAPELLE_*` from the process, so an ambient knob would move
 * every window in this file. Clear them around each test; a test that wants
 * the env sets it explicitly, and nothing here meets the developer's shell.
 */
let savedConfigEnv: Record<string, string> = {};

beforeEach(() => {
  savedConfigEnv = {};
  for (const name of Object.keys(process.env)) {
    if (!name.startsWith("KAPELLE_")) continue;
    savedConfigEnv[name] = process.env[name] ?? "";
    delete process.env[name];
  }
});

afterEach(() => {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("KAPELLE_")) delete process.env[name];
  }
  for (const [name, value] of Object.entries(savedConfigEnv)) {
    process.env[name] = value;
  }
});

async function sweep(
  roots: string | string[],
  childrenFile: string,
  now = NOW,
): Promise<string[]> {
  const notices: string[] = [];
  await sweepBoot({
    repos: Array.isArray(roots) ? roots : [roots],
    childrenFile,
    now,
    onNotice: (text) => notices.push(text),
  });
  return notices;
}

async function writeRun(
  root: string,
  record: Record<string, unknown>,
  id = RUN_ID,
): Promise<string> {
  const dir = join(stateDirFor(root), "runs", id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "run.json"), JSON.stringify(record, null, 2));
  return dir;
}

interface WrittenRecord {
  status: string;
  endedAt?: string;
  tasks: { id: string; status: string; branch?: string }[];
}

const readRun = async (dir: string): Promise<WrittenRecord> =>
  JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as WrittenRecord;

/** A checkout under `<stateDirFor(root)>/wt/<runId>/<taskId>`, the shape a run leaves. */
async function addWorktree(
  root: string,
  taskId: string,
  id = RUN_ID,
): Promise<string> {
  const { worktrees } = await openWorktrees(root, id);
  assert.ok(worktrees, "the fixture repository should carry worktrees");
  return worktrees.acquire(taskId);
}

async function hasBranch(root: string, branch: string): Promise<boolean> {
  try {
    await git(root, "rev-parse", "--verify", `refs/heads/${branch}`);
    return true;
  } catch {
    return false;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number): Promise<boolean> {
  for (const until = Date.now() + 5_000; Date.now() < until; ) {
    if (!isAlive(pid)) return true;
    await new Promise((ok) => setTimeout(ok, 25));
  }
  return false;
}

async function waitForIdentity(pid: number): Promise<string> {
  for (const until = Date.now() + 5_000; Date.now() < until; ) {
    const identity = await processIdentity(pid);
    if (identity) return identity;
    await new Promise((ok) => setTimeout(ok, 25));
  }
  throw new Error(`ps never named pid ${pid}`);
}

/** A process that stays alive until it is signalled or the test ends. */
function sleeper(t: TestContext): ReturnType<typeof spawn> {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGKILL"));
  return child;
}

/** A process that ignores SIGTERM until the sweep escalates to SIGKILL. */
async function sigtermIgnorer(
  t: TestContext,
): Promise<ReturnType<typeof spawn>> {
  const readyFile = join(await tempDir(t), "sigterm-ignorer-ready");
  const child = spawn(
    process.execPath,
    [
      "-e",
      "const fs = require('node:fs');" +
        " process.on('SIGTERM', () => {});" +
        " fs.writeFileSync(process.env.KAPELLE_READY, 'ready');" +
        " setInterval(() => {}, 1000)",
    ],
    {
      stdio: "ignore",
      env: { ...process.env, KAPELLE_READY: readyFile },
    },
  );
  t.after(() => child.kill("SIGKILL"));
  for (const until = Date.now() + 5_000; Date.now() < until; ) {
    if (existsSync(readyFile)) return child;
    if (child.exitCode !== null) {
      throw new Error("sigterm ignorer exited before installing its handler");
    }
    await new Promise((ok) => setTimeout(ok, 10));
  }
  throw new Error("sigterm ignorer never installed its handler");
}

// --- records left mid-flight (M2-6 -> M2-5) ---------------------------------

test("a crashed record is rewritten: running tasks killed, queued left, log untouched", async (t) => {
  const root = await gitRepo(t);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [
      { id: "a", status: "running" },
      { id: "b", status: "queued" },
    ],
  });
  // A crash can leave a half-written last line. M5-5 (#137): the sweep never
  // adds a `_client_run_finished` the run did not write, and touches nothing.
  const log = `${JSON.stringify({ seq: 1, agent: "a", update: {} })}\n{"seq":2,`;
  await writeFile(join(dir, "events.jsonl"), log);

  await sweep(root, join(await tempDir(t), "children.json"));

  const record = await readRun(dir);
  assert.equal(record.status, "killed");
  assert.equal(record.endedAt, new Date(NOW).toISOString());
  assert.deepEqual(
    record.tasks.map((task) => [task.id, task.status]),
    [
      ["a", "killed"],
      ["b", "queued"],
    ],
  );
  assert.equal(await readFile(join(dir, "events.jsonl"), "utf8"), log);
});

test("a running record is left alone while its writer is alive", {
  skip: needs("ps"),
}, async (t) => {
  const root = await gitRepo(t);
  const writer = sleeper(t);
  const pid = writer.pid as number;
  const startedAt = await waitForIdentity(pid);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
    writer: { pid, startedAt },
  });
  const path = join(dir, "run.json");
  const before = await readFile(path, "utf8");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(await readFile(path, "utf8"), before, "the record is untouched");
  const liveNotices = notices.filter((notice) => notice.includes(RUN_ID));
  assert.equal(liveNotices.length, 1, notices.join("\n"));
  assert.ok(
    liveNotices[0]?.includes(`leaving run ${RUN_ID}`) &&
      liveNotices[0]?.includes(`pid ${pid}`),
    notices.join("\n"),
  );
});

test("a running record whose writer died is rewritten as killed", {
  skip: needs("ps"),
}, async (t) => {
  const root = await gitRepo(t);
  const writer = sleeper(t);
  const pid = writer.pid as number;
  const startedAt = await waitForIdentity(pid);
  writer.kill("SIGKILL");
  assert.equal(await gone(pid), true);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
    writer: { pid, startedAt },
  });

  await sweep(root, join(await tempDir(t), "children.json"));

  const record = await readRun(dir);
  assert.equal(record.status, "killed");
  assert.equal(record.endedAt, new Date(NOW).toISOString());
  assert.deepEqual(
    record.tasks.map((task) => [task.id, task.status]),
    [["a", "killed"]],
  );
});

test("a running record whose writer pid was reused is rewritten as killed", {
  skip: needs("ps"),
}, async (t) => {
  const root = await gitRepo(t);
  const writer = sleeper(t);
  const pid = writer.pid as number;
  const startedAt = await waitForIdentity(pid);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
    writer: { pid, startedAt: `${startedAt} (not this process)` },
  });

  await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal((await readRun(dir)).status, "killed");
});

test("a running record whose writer start time is null is rewritten as killed", {
  skip: needs("ps"),
}, async (t) => {
  const root = await gitRepo(t);
  const writer = sleeper(t);
  const pid = writer.pid as number;
  await waitForIdentity(pid);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
    writer: { pid, startedAt: null },
  });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal((await readRun(dir)).status, "killed");
  assert.ok(
    notices.some(
      (notice) =>
        notice.includes(`pid ${pid}`) && notice.includes("no start time"),
    ),
    notices.join("\n"),
  );
});

test("a writer-less record written before this story is read as today", async (t) => {
  const root = await gitRepo(t);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
  });

  await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal((await readRun(dir)).status, "killed");
});

test("the Windows writer check reads the pipe, on every system (M13-6c)", async (t) => {
  const live = await testPipe(t, true);
  const gone = await testPipe(t, false);
  const pid = process.pid;

  assert.deepEqual(
    await verifiedRunWriter({ pid, startedAt: null, pipe: live }, "win32"),
    { pid, startedAt: null, pipe: live },
  );
  // A live pid, as a reused one is, with a pipe nothing holds.
  assert.equal(
    await verifiedRunWriter({ pid, startedAt: null, pipe: gone }, "win32"),
    null,
  );
  // No pipe, or an empty one, cannot be checked; a start time is not read.
  for (const pipe of [undefined, "", 7]) {
    assert.equal(
      await verifiedRunWriter({ pid, startedAt: "x", pipe }, "win32"),
      null,
      `pipe ${String(pipe)}`,
    );
  }
});

test("off Windows the writer check never reads a pipe (M13-6c)", async (t) => {
  const live = await testPipe(t, true);
  assert.equal(
    await verifiedRunWriter(
      { pid: process.pid, startedAt: null, pipe: live },
      "linux",
    ),
    null,
  );
});

test("Windows: a running record is left alone while its writer's pipe answers (M13-6c)", {
  skip: windowsOnly(),
}, async (t) => {
  const root = await gitRepo(t);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
    writer: { pid: process.pid, startedAt: null, pipe: await ownPipe() },
  });
  const path = join(dir, "run.json");
  const before = await readFile(path, "utf8");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(await readFile(path, "utf8"), before, "the record is untouched");
  assert.ok(
    notices.some((notice) => notice.includes(`leaving run ${RUN_ID}`)),
    notices.join("\n"),
  );
});

test("Windows: a running record whose writer's pipe is gone is killed, though its pid lives (M13-6c)", {
  skip: windowsOnly(),
}, async (t) => {
  const root = await gitRepo(t);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
    // A live pid, as a reused one is, and a pipe nothing holds.
    writer: { pid: process.pid, startedAt: null, pipe: pipeName() },
  });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal((await readRun(dir)).status, "killed");
  assert.ok(
    !notices.some((notice) => notice.includes("cannot be verified")),
    notices.join("\n"),
  );
});

test("Windows: a running record whose writer has no pipe is killed and named (M13-6c)", {
  skip: windowsOnly(),
}, async (t) => {
  const root = await gitRepo(t);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
    writer: { pid: process.pid, startedAt: null },
  });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal((await readRun(dir)).status, "killed");
  assert.ok(
    notices.some(
      (notice) =>
        notice.includes(`pid ${process.pid}`) && notice.includes("no pipe"),
    ),
    notices.join("\n"),
  );
});

test("a running record with missing or malformed tasks still becomes killed", async (t) => {
  const root = await gitRepo(t);
  const startedAt = "2026-09-01T00:00:00.000Z";
  const dirs = {
    "no-tasks": await writeRun(
      root,
      { runId: "no-tasks", root, cwd: root, status: "running", startedAt },
      "no-tasks",
    ),
    "bad-array": await writeRun(
      root,
      {
        runId: "bad-array",
        root,
        cwd: root,
        status: "running",
        startedAt,
        tasks: "nope",
      },
      "bad-array",
    ),
    mixed: await writeRun(
      root,
      {
        runId: "mixed",
        root,
        cwd: root,
        status: "running",
        startedAt,
        tasks: [
          null,
          42,
          {
            id: "a",
            status: "running",
            branch: "kapelle/mixed/a",
            sessionId: "s",
          },
          "x",
          { id: "b", status: "done" },
        ],
      },
      "mixed",
    ),
  };

  await sweep(root, join(await tempDir(t), "children.json"));

  for (const [id, dir] of Object.entries(dirs)) {
    const record = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
    assert.equal(record.status, "killed", id);
    assert.equal(record.endedAt, new Date(NOW).toISOString(), id);
    assert.equal(record.root, root, id);
    assert.equal(record.cwd, root, id);
    assert.equal(record.startedAt, startedAt, id);
  }
  const noTasks = JSON.parse(
    await readFile(join(dirs["no-tasks"], "run.json"), "utf8"),
  );
  assert.deepEqual(noTasks.tasks, []);
  const badArray = JSON.parse(
    await readFile(join(dirs["bad-array"], "run.json"), "utf8"),
  );
  assert.deepEqual(badArray.tasks, []);
  const mixed = JSON.parse(
    await readFile(join(dirs.mixed, "run.json"), "utf8"),
  );
  assert.deepEqual(mixed.tasks, [
    { id: "a", status: "killed", branch: "kapelle/mixed/a", sessionId: "s" },
    { id: "b", status: "done" },
  ]);
});

// --- retention ---------------------------------------------------------------

test("a terminal run past retention is reaped whole", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  await writeFile(join(dir, "events.jsonl"), "{}\n");
  await writeFile(join(dir, "a.stderr.log"), "noise\n");

  await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false, "the worktree should be gone");
  assert.equal(existsSync(dir), false, "the run directory should be gone");
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), false);
});

test("reaping reconstructs a branch the record never wrote", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const endedAt = "2026-08-01T00:00:00.000Z";
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: endedAt,
    endedAt,
    // No `branch` on either: this is the record a task killed mid-run leaves,
    // written before `acquire` could add the branch it owns.
    tasks: [
      { id: "a", status: "failed" },
      { id: "b", status: "queued" },
    ],
  });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false);
  assert.equal(existsSync(dir), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), false);
  assert.equal(
    notices.some((notice) => notice.includes("cannot delete branch")),
    false,
    "a task that never acquired a worktree has no branch to miss",
  );
});

test("the boundary holds: kept at 30 days, reaped just past it", async (t) => {
  assert.equal(DEFAULT_RETENTION_MS, 30 * 24 * 60 * 60 * 1000);
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const childrenFile = join(await tempDir(t), "children.json");
  // Hard-coded rather than derived from the constant: this is the literal
  // 30-day contract, exactly at NOW - 30 days.
  const endedAt = "2026-08-18T00:00:00.000Z";
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: endedAt,
    endedAt,
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });

  // Exactly at the window is inside it: retention is "not past".
  await sweep(root, childrenFile);
  assert.equal(existsSync(path), true);
  assert.equal(existsSync(dir), true);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), true);

  await sweep(root, childrenFile, NOW + 1);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(dir), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), false);
});

test("a terminal record with no endedAt is dated by its startedAt", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  // The record a run written before M2-6 leaves, or a hand-edited one. Without
  // a fallback stamp it is never past the window and never an orphan either,
  // so its checkout, branches and event log would be kept for good.
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });

  await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false);
  assert.equal(existsSync(dir), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), false);
});

test("a terminal record that cannot be dated is kept, not reaped", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), true, "the worktree has a record");
  assert.equal(existsSync(join(dir, "run.json")), true, "the record stays");
  assert.ok(notices.some((notice) => notice.includes("cannot be dated")));
});

test("a past-retention run loses every worktree it owns", async (t) => {
  const root = await gitRepo(t);
  const a = await addWorktree(root, "a");
  const b = await addWorktree(root, "b");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [
      { id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` },
      { id: "b", status: "failed", branch: `kapelle/${RUN_ID}/b` },
    ],
  });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(a), false, "the first checkout should be gone");
  assert.equal(existsSync(b), false, "the second checkout should be gone");
  assert.equal(existsSync(dir), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/b`), false);
  assert.ok(notices.some((notice) => notice.includes(`reaped run ${RUN_ID}`)));
});

test("a branch held in another worktree is kept, and its expired run still clears", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const branch = `kapelle/${RUN_ID}/a`;
  // Detach the run's own checkout so the branch can move to the repository
  // root, where `git branch -D` must refuse to delete a checked-out branch.
  await git(path, "checkout", "--detach");
  await git(root, "checkout", branch);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch }],
  });

  let notices: string[] = [];
  try {
    notices = await sweep(root, join(await tempDir(t), "children.json"));
  } finally {
    // Back to the base branch so the temp directory can remove the root.
    await git(root, "checkout", "-");
  }

  assert.ok(
    notices.some((notice) => notice.includes(`cannot delete branch ${branch}`)),
  );
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(dir), false);
  assert.equal(await hasBranch(root, branch), true);
});

test("endedAt decides the window when it disagrees with startedAt", async (t) => {
  const root = await gitRepo(t);
  const keptPath = await addWorktree(root, "a", RUN_ID);
  const reapedPath = await addWorktree(root, "a", ORPHAN_ID);
  const keptDir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    // Old `startedAt`, recent `endedAt`: `endedAt` alone keeps this one.
    startedAt: "2026-07-01T00:00:00.000Z",
    endedAt: "2026-09-10T00:00:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  const reapedDir = await writeRun(
    root,
    {
      runId: ORPHAN_ID,
      root,
      cwd: root,
      status: "failed",
      // Recent `startedAt`, old `endedAt`: `endedAt` alone reaps this one.
      startedAt: "2026-09-10T00:00:00.000Z",
      endedAt: "2026-07-01T00:00:00.000Z",
      tasks: [{ id: "a", status: "failed", branch: `kapelle/${ORPHAN_ID}/a` }],
    },
    ORPHAN_ID,
  );

  await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(keptPath), true);
  assert.equal(existsSync(keptDir), true);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), true);
  assert.equal(existsSync(reapedPath), false);
  assert.equal(existsSync(reapedDir), false);
  assert.equal(await hasBranch(root, `kapelle/${ORPHAN_ID}/a`), false);
});

test("retentionMs overrides the default window", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const endedAt = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: endedAt,
    endedAt,
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });

  await sweepBoot({
    repos: [root],
    childrenFile: join(await tempDir(t), "children.json"),
    now: NOW,
    retentionMs: 60 * 60 * 1000,
    onNotice: () => {},
  });

  assert.equal(existsSync(path), false);
  assert.equal(existsSync(dir), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), false);
});

test("retention is per repository, read from each repo's config", async (t) => {
  const short = await gitRepo(t);
  const long = await gitRepo(t);
  const endedAt = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
  const record = (root: string) => ({
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: endedAt,
    endedAt,
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });

  const shortWorktree = await addWorktree(short, "a");
  const longWorktree = await addWorktree(long, "a");
  const shortDir = await writeRun(short, record(short));
  const longDir = await writeRun(long, record(long));
  // `.kapelle/` is no longer created by the run itself (#129) — the project
  // config is a file the operator writes, so the test writes it too.
  await mkdir(join(short, ".kapelle"), { recursive: true });
  // 0o644, not the umask's default: a group-writable config is refused
  // (core/config.ts), and umask 0002 would make one.
  await writeFile(
    join(short, ".kapelle", "config.json"),
    JSON.stringify({ retentionMs: 60 * 60 * 1000 }),
    { mode: 0o644 },
  );

  const notices = await sweep(
    [short, long],
    join(await tempDir(t), "children.json"),
  );

  assert.equal(existsSync(shortWorktree), false);
  assert.equal(existsSync(shortDir), false);
  assert.equal(await hasBranch(short, `kapelle/${RUN_ID}/a`), false);
  // The repository with no config keeps the built-in 30 days.
  assert.equal(existsSync(longWorktree), true, notices.join("\n"));
  assert.equal(existsSync(longDir), true);
  assert.equal(await hasBranch(long, `kapelle/${RUN_ID}/a`), true);
});

test("a bad repo's config is skipped while the env window reaps another repo", async (t) => {
  const bad = await gitRepo(t);
  const good = await gitRepo(t);
  const oldEndedAt = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
  const recentEndedAt = new Date(NOW - 30 * 60 * 1000).toISOString();
  const record = (root: string, id: string, endedAt: string) => ({
    runId: id,
    root,
    cwd: root,
    status: "failed",
    startedAt: endedAt,
    endedAt,
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${id}/a` }],
  });

  const oldWorktree = await addWorktree(good, "a", RUN_ID);
  const oldDir = await writeRun(good, record(good, RUN_ID, oldEndedAt), RUN_ID);
  const recentWorktree = await addWorktree(good, "a", ORPHAN_ID);
  const recentDir = await writeRun(
    good,
    record(good, ORPHAN_ID, recentEndedAt),
    ORPHAN_ID,
  );
  await mkdir(join(bad, ".kapelle"), { recursive: true });
  await writeFile(
    join(bad, ".kapelle", "config.json"),
    JSON.stringify({ stallIdle: 1 }),
    { mode: 0o644 },
  );

  // The env must win for `good`, but it must not hide `bad`'s broken file:
  // the sweep skips that repo instead of reaping it under the env window.
  process.env.KAPELLE_RETENTION_MS = String(60 * 60 * 1000);
  const notices = await sweep(
    [bad, good],
    join(await tempDir(t), "children.json"),
  );

  assert.ok(
    notices.some((text) => text.includes(bad) && text.includes('"stallIdle"')),
    notices.join("\n"),
  );
  assert.equal(existsSync(oldWorktree), false, notices.join("\n"));
  assert.equal(existsSync(oldDir), false);
  assert.equal(await hasBranch(good, `kapelle/${RUN_ID}/a`), false);
  // In-window for the same env: the good repo's recent run is kept.
  assert.equal(existsSync(recentWorktree), true, notices.join("\n"));
  assert.equal(existsSync(recentDir), true);
  assert.equal(await hasBranch(good, `kapelle/${ORPHAN_ID}/a`), true);
});

test("a second sweep with the same clock says nothing and changes nothing", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    startedAt: "2026-09-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
  });
  const childrenFile = join(await tempDir(t), "children.json");

  await sweep(root, childrenFile);
  const after = await readFile(join(dir, "run.json"), "utf8");
  const second = await sweep(root, childrenFile);

  assert.equal(await readFile(join(dir, "run.json"), "utf8"), after);
  assert.equal((await readRun(dir)).status, "killed");
  assert.equal(existsSync(path), true);
  assert.equal(existsSync(childrenFile), false);
  assert.deepEqual(second, []);
});

// --- orphans: no readable record --------------------------------------------

test("a clean orphan loses its checkout but keeps its branch", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), true);
  assert.ok(
    notices.some((notice) => notice.includes("removed orphan worktree")),
  );
});

test("a clean orphan is reconciled even when XDG_STATE_HOME is a symlink", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  // `git worktree list --porcelain` reports symlink-resolved paths. If
  // `stateDirFor` kept the symlink's own spelling, `managedWorktrees()`'s
  // `relative(wtRoot, path)` would read every managed checkout as `..` and
  // skip it — the shape this reproduces without depending on the platform's
  // own tmpdir being a symlink (macOS: `/var` -> `/private/var`).
  const holder = mkdtempSync(join(realpathSync(tmpdir()), "kapelle-links-"));
  t.after(() => rm(holder, { recursive: true, force: true }));
  const real = join(holder, "real");
  const link = join(holder, "link");
  await mkdir(real, { recursive: true, mode: 0o700 });
  symlinkSync(real, link);
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = link;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = before;
  });

  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false);
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), true);
  assert.ok(
    notices.some((notice) => notice.includes("removed orphan worktree")),
  );
});

test("an unreadable record counts as absent", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const dir = join(stateDirFor(root), "runs", RUN_ID);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "run.json"), '{"runId": "');

  await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false);
  assert.equal(existsSync(join(dir, "run.json")), true, "the record stays");
});

test("an unreadable runs directory skips reap and orphan cleanup", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-09-01T00:00:00.000Z",
    endedAt: "2026-09-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  const recordPath = join(dir, "run.json");
  const before = await readFile(recordPath, "utf8");
  const runsDir = join(stateDirFor(root), "runs");
  await chmod(runsDir, 0o000);
  let notices: string[] = [];
  try {
    notices = await sweep(root, join(await tempDir(t), "children.json"));
  } finally {
    await chmod(runsDir, 0o700);
  }

  assert.equal(existsSync(path), true, "the worktree is kept");
  assert.equal(
    await hasBranch(root, `kapelle/${RUN_ID}/a`),
    true,
    "the branch is kept",
  );
  assert.equal(await readFile(recordPath, "utf8"), before, "record unchanged");
  assert.ok(
    notices.some((notice) =>
      notice.includes("skipping reap and orphan cleanup"),
    ),
  );
  assert.equal(
    notices.some((notice) => notice.includes("removed orphan worktree")),
    false,
  );
});

test("an unreadable runs directory skips an expired reap too", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    // Past retention: without the unreadable-directory skip, this record
    // would be reaped, so the skip is not vacuous.
    startedAt: "2026-07-01T00:00:00.000Z",
    endedAt: "2026-07-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  const recordPath = join(dir, "run.json");
  const before = await readFile(recordPath, "utf8");
  const runsDir = join(stateDirFor(root), "runs");
  await chmod(runsDir, 0o000);
  let notices: string[] = [];
  try {
    notices = await sweep(root, join(await tempDir(t), "children.json"));
  } finally {
    await chmod(runsDir, 0o700);
  }

  assert.equal(existsSync(path), true, "the worktree is kept");
  assert.equal(
    await hasBranch(root, `kapelle/${RUN_ID}/a`),
    true,
    "the branch is kept",
  );
  assert.equal(await readFile(recordPath, "utf8"), before, "record unchanged");
  assert.ok(
    notices.some((notice) =>
      notice.includes("skipping reap and orphan cleanup"),
    ),
  );
  assert.equal(
    notices.some((notice) => notice.includes(`reaped run ${RUN_ID}`)),
    false,
  );
  assert.equal(
    notices.some((notice) => notice.includes("removed orphan worktree")),
    false,
  );
});

test("an orphan on a detached HEAD is kept, however clean it looks", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  // What `kill -9` can interrupt: the agent moved off the task branch and
  // committed, so the work is on no ref and the clean tree below is a lie.
  await git(path, "checkout", "--detach");
  await writeFile(join(path, "work.txt"), "kept\n");
  await git(path, "add", "-A");
  await git(
    path,
    "-c",
    "user.email=t@e",
    "-c",
    "user.name=t",
    "commit",
    "-m",
    "w",
  );

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), true, "the checkout carries the only copy");
  assert.ok(notices.some((notice) => notice.includes("detached HEAD")));
});

test("a dirty orphan is kept and noticed", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  await writeFile(join(path, "partial.txt"), "work\n");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(join(path, "partial.txt")), true);
  assert.ok(notices.some((notice) => notice.includes("uncommitted changes")));
});

// --- the previous daemon's children -----------------------------------------

test("a recorded harness still matching its identity is killed", {
  skip: needs("ps"),
}, async (t) => {
  const child = sleeper(t);
  const startedAt = await waitForIdentity(child.pid as number);
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(
    childrenFile,
    JSON.stringify({
      pid: process.pid,
      children: [{ pid: child.pid, runId: RUN_ID, taskId: "a", startedAt }],
    }),
  );

  const notices = await sweep([], childrenFile);

  assert.equal(await gone(child.pid as number), true);
  assert.equal(existsSync(childrenFile), false);
  assert.ok(
    notices.some((notice) =>
      notice.includes(`killed harness pid ${child.pid}`),
    ),
  );
});

test("a SIGTERM-ignoring harness is escalated to SIGKILL", {
  skip: needs("ps"),
}, async (t) => {
  const child = await sigtermIgnorer(t);
  const pid = child.pid as number;
  const startedAt = await waitForIdentity(pid);
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(
    childrenFile,
    JSON.stringify({
      pid: process.pid,
      children: [{ pid, runId: RUN_ID, taskId: "a", startedAt }],
    }),
  );

  const notices = await sweep([], childrenFile);

  assert.equal(await gone(pid), true);
  assert.equal(existsSync(childrenFile), false);
  assert.ok(
    notices.some((notice) => notice.includes(`killed harness pid ${pid}`)),
  );
});

test("a pid that no longer matches its identity is not signalled", {
  skip: needs("ps"),
}, async (t) => {
  const child = sleeper(t);
  const startedAt = await waitForIdentity(child.pid as number);
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(
    childrenFile,
    JSON.stringify({
      pid: process.pid,
      children: [
        {
          pid: child.pid,
          runId: RUN_ID,
          taskId: "a",
          startedAt: `${startedAt} (recycled)`,
        },
      ],
    }),
  );

  const notices = await sweep([], childrenFile);

  assert.equal(isAlive(child.pid as number), true);
  assert.equal(
    notices.some((notice) => notice.includes("killed")),
    false,
  );
  assert.equal(existsSync(childrenFile), false);
});

test("a pid recorded without an identity is left alone, but named", async (t) => {
  const child = sleeper(t);
  const childrenFile = join(await tempDir(t), "children.json");
  // What `daemon/children.ts` writes when `ps` could not answer at spawn:
  // `startedAt` is absent, so nothing here can tell this pid from a reused one.
  await writeFile(
    childrenFile,
    JSON.stringify({
      pid: process.pid,
      children: [{ pid: child.pid, runId: RUN_ID, taskId: "a" }],
    }),
  );

  const notices = await sweep([], childrenFile);

  assert.equal(isAlive(child.pid as number), true);
  assert.ok(
    notices.some(
      (notice) =>
        notice.includes(`${child.pid}`) && notice.includes("no start time"),
    ),
    "the file is deleted next, so the notice is the last trace of this pid",
  );
});

test("a malformed run or task id is labelled unknown, not stringified", async (t) => {
  const child = sleeper(t);
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(
    childrenFile,
    JSON.stringify({
      pid: process.pid,
      children: [{ pid: child.pid, runId: { nested: true }, taskId: 42 }],
    }),
  );

  const notices = await sweep([], childrenFile);

  assert.ok(
    notices.some((notice) =>
      notice.includes(`harness pid ${child.pid} (run unknown, task unknown)`),
    ),
    "a malformed id must not stringify into the notice",
  );
});

test("malformed children.json cannot throw and is removed", async (t) => {
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(childrenFile, "not json");

  const notices = await sweep([], childrenFile);

  assert.ok(notices.some((notice) => notice.includes("cannot read")));
  assert.equal(existsSync(childrenFile), false);
});

test("malformed children entries cannot throw and are removed", async (t) => {
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(
    childrenFile,
    JSON.stringify({ children: [null, 42, { pid: "x" }] }),
  );

  await sweep([], childrenFile);

  assert.equal(existsSync(childrenFile), false);
});

test("a dead pid with a recorded identity is ignored silently", {
  skip: needs("ps"),
}, async (t) => {
  const child = sleeper(t);
  const pid = child.pid as number;
  const startedAt = await waitForIdentity(pid);
  const exited = new Promise<void>((ok) => child.once("exit", () => ok()));
  child.kill("SIGKILL");
  await exited;
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(
    childrenFile,
    JSON.stringify({
      pid: process.pid,
      children: [{ pid, runId: RUN_ID, taskId: "a", startedAt }],
    }),
  );

  const notices = await sweep([], childrenFile);

  assert.deepEqual(notices, []);
  assert.equal(existsSync(childrenFile), false);
});

test("non-positive and non-integer pids are ignored", async (t) => {
  const childrenFile = join(await tempDir(t), "children.json");
  await writeFile(
    childrenFile,
    JSON.stringify({
      children: [
        { pid: 0, runId: RUN_ID, taskId: "a" },
        {
          pid: -1,
          runId: RUN_ID,
          taskId: "b",
          startedAt: "2026-09-01T00:00:00.000Z",
        },
        { pid: 1.5, runId: RUN_ID, taskId: "c" },
      ],
    }),
  );

  const notices = await sweep([], childrenFile);

  for (const notice of notices) {
    assert.equal(/alive|no start time|killed/.test(notice), false, notice);
  }
  assert.equal(existsSync(childrenFile), false);
});

// --- git refusing to answer --------------------------------------------------

test("worktrees that cannot be listed stop the reap, not just the list", async (t) => {
  // A root that is not a repository at all: `git worktree prune` fails there,
  // which stands in for any git that will not answer.
  const root = await tempDir(t);
  await mkdir(join(stateDirFor(root), "wt", RUN_ID, "a"), { recursive: true });
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(
    existsSync(dir),
    true,
    "an unanswered list is not an empty one: reaping here would delete " +
      "checkouts behind git's back",
  );
  assert.ok(notices.some((n) => n.includes("cannot reconcile worktrees")));
  assert.ok(notices.some((n) => n.includes("skipping reap")));
});

test("an unsupported worktree -z keeps an expired run and its branch", {
  skip: needs("sh"),
}, async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  const log = join(await tempDir(t), "calls");
  await scriptedGit(
    t,
    () => `
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
if [ "$1" = "worktree" ] && [ "$2" = "list" ] && [ "$3" = "--porcelain" ] && [ "$4" = "-z" ]; then
  printf '%s\\n' "error: unknown option 'z'" >&2
  exit 129
fi
`,
  );

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.ok(
    notices.some((notice) => notice.includes("Git 2.36 or newer")),
    notices.join("\n"),
  );
  assert.ok(
    notices.some((notice) =>
      notice.includes("skipping reap and orphan cleanup"),
    ),
  );
  assert.equal(existsSync(path), true, "the checkout is kept");
  assert.equal(existsSync(join(dir, "run.json")), true, "the record is kept");
  assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), true);
  const calls = (await readFile(log, "utf8")).split("\n").filter(Boolean);
  assert.ok(!calls.includes("worktree prune"));
});

test("a failed worktree removal keeps the run and its checkout", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "a");
  const childrenFile = join(await tempDir(t), "children.json");
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  // A locked worktree makes a single `git worktree remove --force` fail, the
  // shape a checkout the sweep cannot remove leaves behind.
  await git(root, "worktree", "lock", path);
  try {
    const notices = await sweep(root, childrenFile);

    assert.ok(
      notices.some((notice) => notice.includes("cannot remove worktree")),
    );
    assert.ok(
      notices.some((notice) => notice.includes("kept for the next sweep")),
    );
    assert.equal(existsSync(join(dir, "run.json")), true);
    assert.equal(existsSync(path), true);
    assert.equal(await hasBranch(root, `kapelle/${RUN_ID}/a`), true);
  } finally {
    try {
      await git(root, "worktree", "unlock", path);
    } catch {
      // The temp directory cleanup can still remove an unlocked-or-gone tree.
    }
  }
});

test("orphan cleanup removes what git leaves of a checkout, without entering a folder link", {
  skip: needs("ln"),
}, async (t) => {
  const root = await gitRepo(t);
  const pkg = join(root, "node_modules", "pkg");
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, "index.js"), "module\n");
  const path = await addWorktree(root, "a", ORPHAN_ID);
  const real = (await run("sh", ["-c", "command -v git"])).stdout.trim();
  // Make the remove look like git for Windows: it exits 0 and leaves the
  // folders above a link behind (#658).
  await scriptedGit(
    t,
    () => `
if [ "$1" = "worktree" ] && [ "$2" = "remove" ]; then
  ${JSON.stringify(real)} "$@" || exit $?
  mkdir -p "$4/node_modules"
  ln -s ${JSON.stringify(pkg)} "$4/node_modules/pkg"
  exit 0
fi
`,
  );

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false, notices.join("\n"));
  assert.equal(await readFile(join(pkg, "index.js"), "utf8"), "module\n");
});

test("one unwritable record does not stop the rest of the repository", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const root = await gitRepo(t);
  const kept = await addWorktree(root, "a", RUN_ID);
  const orphan = await addWorktree(root, "a", ORPHAN_ID);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "running",
    // Old enough that the `startedAt` fallback would reap this run if a
    // non-terminal record were reapable at all.
    startedAt: "2026-07-01T00:00:00.000Z",
    tasks: [{ id: "a", status: "running" }],
  });
  // Readable, not writable: `markCrashed` cannot land its temp file here.
  await chmod(dir, 0o500);

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  // Restored here rather than in an `after` hook: the temp directory's own
  // cleanup is registered first and so runs first, and it cannot unlink a
  // record out of a directory it may not write.
  await chmod(dir, 0o700);

  assert.equal((await readRun(dir)).status, "running", "retried next boot");
  assert.ok(notices.some((notice) => notice.includes("cannot mark run")));
  assert.ok(
    notices.some((notice) => notice.includes("still reads running")),
    "retention must not date a run that is not terminal",
  );
  assert.equal(
    existsSync(kept),
    true,
    "a running record's worktree is not reapable",
  );
  assert.equal(existsSync(orphan), false, "the orphan pass still ran");
});

test("a reap that cannot finish does not stop the rest of the repository", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const root = await gitRepo(t);
  const orphan = await addWorktree(root, "a", ORPHAN_ID);
  const dir = await writeRun(root, {
    runId: RUN_ID,
    root,
    cwd: root,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed" }],
  });
  // Past retention, and its run directory cannot be removed: `rmSync` throws
  // after the worktree pass, the shape the per-record catch exists for.
  await chmod(dir, 0o500);

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  await chmod(dir, 0o700);

  assert.ok(notices.some((notice) => notice.includes("cannot reap run")));
  assert.equal(existsSync(orphan), false, "later cleanup still ran");
});

// --- the repository list is the boundary ------------------------------------

test("only repositories in the list are swept", async (t) => {
  const swept = await gitRepo(t);
  const left = await gitRepo(t);
  const sweptPath = await addWorktree(swept, "a");
  const leftPath = await addWorktree(left, "a");
  const record = {
    runId: RUN_ID,
    cwd: "",
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  };
  const sweptDir = await writeRun(swept, { ...record, root: swept });
  const leftDir = await writeRun(left, { ...record, root: left });

  await sweep(swept, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(sweptPath), false);
  assert.equal(existsSync(sweptDir), false);
  assert.equal(existsSync(leftPath), true);
  assert.equal(existsSync(leftDir), true);
  assert.equal(await hasBranch(left, `kapelle/${RUN_ID}/a`), true);
});

test("one sweep reconciles every repository in the list", async (t) => {
  const first = await gitRepo(t);
  const second = await gitRepo(t);
  const firstPath = await addWorktree(first, "a", RUN_ID);
  const secondPath = await addWorktree(second, "a", ORPHAN_ID);
  const firstDir = await writeRun(first, {
    runId: RUN_ID,
    root: first,
    cwd: first,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  const secondDir = await writeRun(
    second,
    {
      runId: ORPHAN_ID,
      root: second,
      cwd: second,
      status: "failed",
      startedAt: "2026-08-01T00:00:00.000Z",
      endedAt: "2026-08-01T00:10:00.000Z",
      tasks: [{ id: "a", status: "failed", branch: `kapelle/${ORPHAN_ID}/a` }],
    },
    ORPHAN_ID,
  );

  const notices = await sweep(
    [first, second],
    join(await tempDir(t), "children.json"),
  );

  assert.equal(existsSync(firstPath), false);
  assert.equal(existsSync(secondPath), false);
  assert.equal(existsSync(firstDir), false);
  assert.equal(existsSync(secondDir), false);
  assert.equal(await hasBranch(first, `kapelle/${RUN_ID}/a`), false);
  assert.equal(await hasBranch(second, `kapelle/${ORPHAN_ID}/a`), false);
  assert.ok(notices.includes(`reaped run ${RUN_ID}`));
  assert.ok(notices.includes(`reaped run ${ORPHAN_ID}`));
});

test("a broken repository does not stop a later repository's sweep", async (t) => {
  // Not a repository at all: `git worktree prune` fails here, so the record
  // cannot be reaped, but the loop must still reach the second root.
  const bad = await tempDir(t);
  await mkdir(join(stateDirFor(bad), "wt", RUN_ID, "a"), {
    recursive: true,
  });
  const badDir = await writeRun(bad, {
    runId: RUN_ID,
    root: bad,
    cwd: bad,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });
  const good = await gitRepo(t);
  const goodPath = await addWorktree(good, "a");
  const goodDir = await writeRun(good, {
    runId: RUN_ID,
    root: good,
    cwd: good,
    status: "failed",
    startedAt: "2026-08-01T00:00:00.000Z",
    endedAt: "2026-08-01T00:10:00.000Z",
    tasks: [{ id: "a", status: "failed", branch: `kapelle/${RUN_ID}/a` }],
  });

  const notices = await sweep(
    [bad, good],
    join(await tempDir(t), "children.json"),
  );

  assert.equal(existsSync(join(badDir, "run.json")), true);
  assert.ok(
    notices.some((notice) => notice.includes("cannot reconcile worktrees")),
  );
  assert.ok(notices.some((notice) => notice.includes("skipping reap")));
  assert.equal(existsSync(goodPath), false);
  assert.equal(existsSync(goodDir), false);
  assert.equal(await hasBranch(good, `kapelle/${RUN_ID}/a`), false);
  assert.ok(notices.some((notice) => notice.includes(`reaped run ${RUN_ID}`)));
});

// --- stranded workspaces (#129) ----------------------------------------------

// Since #129 a run's state lives at `stateDirFor(root)`, keyed on the
// repository's path. Move or rename the repository and that key changes, so
// the old workspace is stranded — with, very possibly, the only copy of a
// failed task's work in it. The sweep may not guess: a path that is gone reads
// exactly the same whether the operator renamed the repository or deleted it,
// and those want opposite answers.

/** A repository, a workspace full of state, and then the repository gone. */
async function stranded(t: TestContext): Promise<{
  root: string;
  workspace: string;
}> {
  // Canonicalized with the M13-7a resolver: `repos.json` entries are
  // realpaths (`daemon/routes/repos.ts` realpaths at `POST /repos`), and
  // `stateDirFor` keys on the disk's own spelling. Plain `realpathSync`
  // keeps an 8.3 name on Windows, and `tmpdir()` is `/var` while its real
  // path is `/private/var` on macOS; either mismatch leaves `sweepStranded`
  // nothing to find.
  const root = realPathSyncOnDisk(await gitRepo(t));
  const { worktrees } = await openWorktrees(root, RUN_ID);
  assert.ok(worktrees);
  await worktrees.acquire("a");
  const workspace = stateDirFor(root);
  await rm(root, { recursive: true, force: true });
  return { root, workspace };
}

test("a repository that is gone strands its workspace, and nothing is deleted", async (t) => {
  const { root, workspace } = await stranded(t);

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.ok(existsSync(workspace), "the workspace survived the sweep");
  const stranded1 = notices.find((n) => n.includes(workspace));
  assert.ok(
    stranded1,
    `no notice named ${workspace} in ${notices.join(" | ")}`,
  );
  // `includes`, not a RegExp: a Windows path's `\` would be read as escapes.
  assert.ok(stranded1.includes(root), stranded1);
});

test("the stranded notice names an exact command for each ending", async (t) => {
  // The operator has to be able to act without reading the source: one
  // command to re-point a renamed repository, one to drop a deleted one.
  // The move is `kapelle workspace move`, never a printed `mv` — `mv` alone
  // leaves every checkout `prunable` and the next prune deletes the work.
  const { root, workspace } = await stranded(t);

  const notices = await sweep(root, join(await tempDir(t), "children.json"));
  const text = notices.find((n) => n.includes(workspace)) ?? "";

  assert.ok(text.includes(`kapelle workspace move ${root} <new-path>`));
  assert.ok(text.includes(`rm -rf ${workspace}`));
  assert.match(text, /nothing will delete it/);
});

test("an asker that says yes removes the stranded workspace", async (t) => {
  const { root, workspace } = await stranded(t);
  const asked: string[] = [];

  await sweepBoot({
    repos: [root],
    childrenFile: join(await tempDir(t), "children.json"),
    now: NOW,
    onNotice: () => {},
    ask: async (question) => {
      asked.push(question);
      return true;
    },
  });

  assert.equal(asked.length, 1, `asked ${asked.length} times`);
  assert.ok(String(asked[0]).includes(workspace), String(asked[0]));
  assert.equal(existsSync(workspace), false, "yes means remove it");
});

test("an asker that says no keeps the stranded workspace", async (t) => {
  const { root, workspace } = await stranded(t);

  await sweepBoot({
    repos: [root],
    childrenFile: join(await tempDir(t), "children.json"),
    now: NOW,
    onNotice: () => {},
    ask: async () => false,
  });

  assert.ok(existsSync(workspace), "no means keep it");
});

test("a repository that is still there is never asked about", async (t) => {
  const root = await gitRepo(t);
  const asked: string[] = [];

  await sweepBoot({
    repos: [root],
    childrenFile: join(await tempDir(t), "children.json"),
    now: NOW,
    onNotice: () => {},
    ask: async (q) => {
      asked.push(q);
      return true;
    },
  });

  assert.deepEqual(asked, []);
});

test("a repository gone with no workspace to strand says nothing", async (t) => {
  // Removing a repository that never ran leaves nothing behind, so there is
  // nothing to report and nothing to ask.
  const root = await gitRepo(t);
  await rm(root, { recursive: true, force: true });

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.deepEqual(notices, []);
});

// --- rooms (M6-7a) ---------------------------------------------------------

/** A room's record, as a daemon writes it, with one participant per
 *  `status`, each in a checkout of its own. */
async function writeRoom(
  root: string,
  roomStatus: RoomRecord["status"],
  statuses: RoomRecord["participants"][number]["status"][],
): Promise<{ id: string; file: string; worktrees: string[] }> {
  const id = newRoomId();
  const worktrees: string[] = [];
  const participants: RoomRecord["participants"] = [];
  for (const [i, status] of statuses.entries()) {
    const pid = `p${i}`;
    const worktree = await addWorktree(root, pid, id);
    worktrees.push(worktree);
    participants.push({
      id: pid,
      name: pid,
      cmd: "node mock-agent.mjs",
      harness: "mock-agent",
      mode: "auto",
      settings: { allowReadOutsideRoot: false },
      worktree,
      branch: `kapelle/${id}/${pid}`,
      baseSha: await git(root, "rev-parse", "HEAD"),
      sessionId: `sess_${i}`,
      status,
      notices: [],
    });
  }
  const file = roomFile(root, id);
  await mkdir(join(file, ".."), { recursive: true });
  writeRoomRecord(file, {
    id,
    cwd: root,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    status: roomStatus,
    notices: [],
    participants,
  });
  return { id, file, worktrees };
}

test("a room left active is paused, its busy participant killed, and its log untouched", async (t) => {
  const root = await gitRepo(t);
  const { file, worktrees } = await writeRoom(root, "active", [
    "busy",
    "idle",
    "exited",
  ]);
  const log = join(file, "..", "events.jsonl");
  await writeFile(log, '{"seq":1}\n');

  await sweep(root, join(await tempDir(t), "children.json"));

  const record = readRoomRecord(file);
  assert.equal(record.status, "paused");
  assert.deepEqual(
    record.participants.map((p) => p.status),
    ["killed", "paused", "exited"],
  );
  // SAFETY: room.json is written from a RoomRecord; this reads one field.
  const raw = JSON.parse(await readFile(file, "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(
    Object.hasOwn(raw, "tombstones"),
    false,
    "the sweep does not write an empty tombstones field",
  );
  assert.equal(await readFile(log, "utf8"), '{"seq":1}\n', "no line added");
  for (const worktree of worktrees) {
    assert.equal(existsSync(worktree), true, "a room's checkout is no orphan");
  }
});

test("a killed participant's stale index.lock gets a notice, and the file stays", async (t) => {
  const root = await gitRepo(t);
  const { file, worktrees } = await writeRoom(root, "active", ["busy", "idle"]);
  const lock = async (wt: string) => {
    const dir = await git(wt, "rev-parse", "--absolute-git-dir");
    return join(dir, "index.lock");
  };
  const killedLock = await lock(worktrees[0] as string);
  const idleLock = await lock(worktrees[1] as string);
  await writeFile(killedLock, "");
  await writeFile(idleLock, "");

  await sweep(root, join(await tempDir(t), "children.json"));

  const [killed, idle] = readRoomRecord(file).participants;
  assert.equal(killed?.notices.length, 1);
  assert.match(killed?.notices[0]?.text ?? "", /index\.lock/);
  assert.ok(killed?.notices[0]?.text.includes(killedLock));
  assert.equal(existsSync(killedLock), true, "the sweep deletes nothing");
  assert.deepEqual(idle?.notices, [], "only a killed participant is checked");
});

test("a paused or dismissed room is left as it is, and so are its checkouts", async (t) => {
  const root = await gitRepo(t);
  const paused = await writeRoom(root, "paused", ["paused", "killed"]);
  const dismissed = await writeRoom(root, "dismissed", ["dismissed"]);
  const before = [paused, dismissed].map((r) => readRoomRecord(r.file));

  await sweep(root, join(await tempDir(t), "children.json"));

  assert.deepEqual(
    [paused, dismissed].map((r) => readRoomRecord(r.file)),
    before,
  );
  for (const wt of [...paused.worktrees, ...dismissed.worktrees]) {
    assert.equal(existsSync(wt), true);
  }
});

test("a room checkout with no record is still an orphan", async (t) => {
  const root = await gitRepo(t);
  const path = await addWorktree(root, "p0", newRoomId());

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.equal(existsSync(path), false);
  assert.ok(notices.some((n) => n.includes("removed orphan worktree")));
});

test("a room record that cannot be read is named, and its checkouts are kept", async (t) => {
  const root = await gitRepo(t);
  const { file, worktrees } = await writeRoom(root, "active", ["idle"]);
  await writeFile(file, "{ not json\n");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.ok(
    notices.some((n) => n.includes(file)),
    `no notice names ${file}: ${notices.join("\n")}`,
  );
  for (const worktree of worktrees) {
    assert.equal(
      existsSync(worktree),
      true,
      "a room with a record is not orphaned",
    );
  }
});

test("a participant a shutdown killed gets the index.lock notice once", async (t) => {
  const root = await gitRepo(t);
  const { file, worktrees } = await writeRoom(root, "paused", ["killed"]);
  const lock = join(
    await git(worktrees[0] as string, "rev-parse", "--absolute-git-dir"),
    "index.lock",
  );
  await writeFile(lock, "");

  await sweep(root, join(await tempDir(t), "children.json"));
  await sweep(root, join(await tempDir(t), "children.json"));

  const [killed] = readRoomRecord(file).participants;
  assert.equal(killed?.notices.length, 1, "one notice, after two boots");
  assert.ok(killed?.notices[0]?.text.includes(lock));
  assert.equal(existsSync(lock), true);
});

test("the index.lock notice goes at the boot after the lock is deleted", async (t) => {
  const root = await gitRepo(t);
  const { file, worktrees } = await writeRoom(root, "paused", ["killed"]);
  const lock = join(
    await git(worktrees[0] as string, "rev-parse", "--absolute-git-dir"),
    "index.lock",
  );
  await writeFile(lock, "");
  await sweep(root, join(await tempDir(t), "children.json"));
  assert.equal(readRoomRecord(file).participants[0]?.notices.length, 1);

  await rm(lock);
  await sweep(root, join(await tempDir(t), "children.json"));
  assert.deepEqual(readRoomRecord(file).participants[0]?.notices, []);
});

const PAST_RETENTION = NOW + DEFAULT_RETENTION_MS + 1;

test("a dismissed room past retention is reaped whole, a failed add's checkout too", async (t) => {
  const root = await gitRepo(t);
  const { id, file, worktrees } = await writeRoom(root, "dismissed", [
    "dismissed",
  ]);
  // No participant owns these: a failed add's checkout, and a branch whose
  // checkout a dismiss removed.
  const stray = await addWorktree(root, "p-stray", id);
  await git(root, "branch", `kapelle/${id}/p-gone`);
  // Committed and merged nowhere: a delete throws it away all the same (R18).
  await writeFile(join(stray, "kept.txt"), "work\n");
  await git(stray, "add", "kept.txt");
  await git(stray, "commit", "-qm", "unmerged");
  const other = await writeRoom(root, "dismissed", ["dismissed"]);
  writeRoomRecord(other.file, {
    ...readRoomRecord(other.file),
    updatedAt: new Date(PAST_RETENTION).toISOString(),
  });

  const notices = await sweep(
    root,
    join(await tempDir(t), "children.json"),
    PAST_RETENTION,
  );

  assert.ok(notices.includes(`reaped room ${id}`), notices.join("\n"));
  for (const path of [...worktrees, stray]) {
    assert.equal(existsSync(path), false, `${path} is removed`);
  }
  assert.equal(existsSync(join(stateDirFor(root), "wt", id)), false);
  assert.equal(existsSync(join(file, "..")), false, "record and log go");
  assert.equal(
    await git(root, "for-each-ref", `refs/heads/kapelle/${id}`),
    "",
    "every branch of the room goes",
  );
  assert.equal(existsSync(other.file), true, "a room inside its window stays");
  assert.equal(await hasBranch(root, `kapelle/${other.id}/p0`), true);
});

test("a dismissed room past retention with uncommitted work is kept and named", async (t) => {
  const root = await gitRepo(t);
  const { id, file, worktrees } = await writeRoom(root, "dismissed", [
    "dismissed",
  ]);
  await writeFile(join(worktrees[0] as string, "new.txt"), "work\n");

  const notices = await sweep(
    root,
    join(await tempDir(t), "children.json"),
    PAST_RETENTION,
  );

  assert.ok(
    notices.some((n) => n.includes(id) && n.includes("new.txt")),
    notices.join("\n"),
  );
  assert.equal(existsSync(file), true);
  assert.equal(existsSync(worktrees[0] as string), true);
  assert.equal(await hasBranch(root, `kapelle/${id}/p0`), true);
});

test("a paused room is never reaped, however old", async (t) => {
  const root = await gitRepo(t);
  const { id, file, worktrees } = await writeRoom(root, "paused", ["paused"]);

  await sweep(root, join(await tempDir(t), "children.json"), PAST_RETENTION);

  assert.equal(existsSync(file), true);
  assert.equal(existsSync(worktrees[0] as string), true);
  assert.equal(await hasBranch(root, `kapelle/${id}/p0`), true);
});

test("a branch that cannot be deleted is named, and the rest of the room still goes", async (t) => {
  const root = await gitRepo(t);
  const { id, file, worktrees } = await writeRoom(root, "dismissed", [
    "dismissed",
  ]);
  // Checked out outside the room's folder, so git refuses to delete it.
  const held = `kapelle/${id}/p-held`;
  await git(root, "branch", held);
  await git(root, "worktree", "add", join(await tempDir(t), "held"), held);

  const notices = await sweep(
    root,
    join(await tempDir(t), "children.json"),
    PAST_RETENTION,
  );

  assert.ok(
    notices.some((n) => n.includes(held)),
    `no notice names ${held}: ${notices.join("\n")}`,
  );
  assert.equal(existsSync(file), false, "the record goes anyway");
  assert.equal(existsSync(worktrees[0] as string), false);
  assert.equal(await hasBranch(root, `kapelle/${id}/p0`), false);
  assert.equal(await hasBranch(root, held), true);
});

test("a room checkout removed by hand does not keep its branch", async (t) => {
  const root = await gitRepo(t);
  const { id, file } = await writeRoom(root, "dismissed", ["dismissed"]);
  await rm(join(stateDirFor(root), "wt", id), { recursive: true });

  await sweep(root, join(await tempDir(t), "children.json"), PAST_RETENTION);

  assert.equal(existsSync(file), false);
  assert.equal(await hasBranch(root, `kapelle/${id}/p0`), false);
});

test("a dismissed room whose updatedAt cannot be read is kept and named", async (t) => {
  const root = await gitRepo(t);
  const { id, file } = await writeRoom(root, "dismissed", ["dismissed"]);
  writeRoomRecord(file, { ...readRoomRecord(file), updatedAt: "soon" });

  const notices = await sweep(
    root,
    join(await tempDir(t), "children.json"),
    PAST_RETENTION,
  );

  assert.ok(
    notices.some((n) => n.includes(id) && n.includes("updatedAt")),
    notices.join("\n"),
  );
  assert.equal(existsSync(file), true);
});

test("a runtime room sweep waits for the worktree queue (#203)", async (t) => {
  // `roomWork` runs `worktree prune` and `worktree list` from the live
  // `DELETE /rooms/:id` path. If those bypass the queue, a room delete can
  // race another room's `worktree add`; hold the queue and prove it waits.
  const root = await gitRepo(t);
  const { worktrees } = await openWorktrees(root, RUN_ID);
  assert.ok(worktrees);
  await worktrees.acquire("a");

  const gate = Promise.withResolvers<void>();
  const held = serializeWorktreeMutation(await mutationKey(root), async () => {
    await gate.promise;
  });
  let done = false;
  const runRoomWork = async () => {
    const files = await roomWork(root, RUN_ID);
    done = true;
    return files;
  };
  const work = runRoomWork();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(done, false, "roomWork bypassed the worktree queue");
  gate.resolve();
  await held;
  assert.deepEqual(await work, []);
});

// --- chats (M11-14) ---------------------------------------------------------

/** A chat's record, as `core/chat.ts` writes it, with its one agent in a
 *  checkout of `root`. In the archive when `archived`, or when `inArchive`
 *  puts a `removing` record there, as a crash after the move leaves it. */
async function writeChat(
  root: string,
  lifecycle: "active" | "removing" | "archived",
  removedAt = new Date(NOW).toISOString(),
  inArchive = lifecycle === "archived",
): Promise<{ id: string; file: string; worktree: string; branch: string }> {
  const id = newChatId();
  const worktree = await addWorktree(root, "p-solo", id);
  const branch = `kapelle/${id}/p-solo`;
  const dir = inArchive ? archivedChatDir(id) : chatDir(id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "chat.json");
  await writeFile(
    file,
    JSON.stringify({
      id,
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
      lifecycle,
      ...(lifecycle !== "active" && { removedAt }),
      notices: [],
      repositories: [root],
      participant: {
        id: "p-solo",
        name: "solo",
        cmd: "node mock-agent.mjs",
        harness: "mock-agent",
        mode: "auto",
        settings: { allowReadOutsideRoot: false },
        worktree,
        cwd: root,
        branch,
        baseSha: await git(root, "rev-parse", "HEAD"),
        sessionId: "sess_0",
        status: "exited",
        notices: [],
      },
    }),
  );
  return { id, file, worktree, branch };
}

test("a live chat's checkout and branch are kept; one with no record is an orphan", async (t) => {
  const root = await gitRepo(t);
  const chat = await writeChat(root, "active");
  const strayId = newChatId();
  await mkdir(chatDir(strayId), { recursive: true });
  const stray = await addWorktree(root, "p-solo", strayId);
  const husk = archivedChatDir(newChatId());
  await mkdir(husk, { recursive: true });
  // A file in either chats folder is no chat, and is not named as one.
  for (const dir of [join(chatDir("x"), ".."), join(husk, "..")]) {
    await writeFile(join(dir, "notes.txt"), "not a chat\n");
  }

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  for (const dir of [chatDir(strayId), husk]) {
    assert.ok(
      notices.some((n) => n.includes(dir) && n.includes("no chat.json")),
      `the folder with no record is named: ${notices.join(" | ")}`,
    );
  }
  assert.equal(
    notices.some((n) => n.includes("notes.txt")),
    false,
    `a file is not named as a chat folder: ${notices.join(" | ")}`,
  );
  assert.equal(existsSync(chat.worktree), true, notices.join("\n"));
  assert.equal(await hasBranch(root, chat.branch), true);
  assert.equal(
    existsSync(join(chatDir(strayId), "chat.json")),
    false,
    "the stray chat folder has no record",
  );
  assert.equal(existsSync(stray), false, "the orphan rule applies (B1)");
});

test("a removed chat inside retention is kept, and one past it is reaped once with its branch", async (t) => {
  const root = await gitRepo(t);
  const old = await writeChat(root, "archived");
  const recent = await writeChat(
    root,
    "archived",
    new Date(PAST_RETENTION).toISOString(),
  );
  const boundary = await writeChat(
    root,
    "archived",
    new Date(PAST_RETENTION - DEFAULT_RETENTION_MS).toISOString(),
  );
  const children = join(await tempDir(t), "children.json");

  const notices = await sweep(root, children, PAST_RETENTION);

  assert.ok(notices.includes(`reaped chat ${old.id}`), notices.join("\n"));
  assert.equal(existsSync(old.worktree), false);
  assert.equal(await hasBranch(root, old.branch), false);
  assert.equal(existsSync(archivedChatDir(old.id)), false);
  assert.equal(existsSync(recent.worktree), true, "inside its window");
  assert.equal(await hasBranch(root, recent.branch), true);
  assert.equal(existsSync(recent.file), true);
  assert.equal(
    existsSync(boundary.worktree),
    true,
    "the window is not past at exactly its edge",
  );
  assert.equal(await hasBranch(root, boundary.branch), true);
  assert.equal(existsSync(boundary.file), true);

  const again = await sweep(root, children, PAST_RETENTION);
  assert.equal(
    again.some((n) => n.includes(old.id)),
    false,
    "a reap happens once",
  );
});

test("a removed chat's window is KAPELLE_RETENTION_MS, not a project file", async (t) => {
  const root = await gitRepo(t);
  await mkdir(join(root, ".kapelle"), { recursive: true });
  await writeFile(
    join(root, ".kapelle", "config.json"),
    JSON.stringify({ retentionMs: 1 }),
  );
  const chat = await writeChat(root, "archived");
  const children = join(await tempDir(t), "children.json");

  await sweep(root, children, NOW + 1_000);
  assert.equal(existsSync(chat.file), true, "the project file is not read");

  process.env.KAPELLE_RETENTION_MS = "500";
  await sweep(root, children, NOW + 1_000);
  assert.equal(existsSync(chat.file), false, "the variable is read");
});

test("a removed chat past retention with uncommitted work is kept and named", async (t) => {
  const root = await gitRepo(t);
  const chat = await writeChat(root, "archived");
  await writeFile(join(chat.worktree, "new.txt"), "work\n");

  const notices = await sweep(
    root,
    join(await tempDir(t), "children.json"),
    PAST_RETENTION,
  );

  assert.ok(
    notices.some((n) => n.includes(chat.id) && n.includes("new.txt")),
    notices.join("\n"),
  );
  assert.equal(existsSync(chat.file), true);
  assert.equal(existsSync(chat.worktree), true);
  assert.equal(await hasBranch(root, chat.branch), true);
});

test("a chat.json that cannot be read is kept and named once, live or archived, and never reaped", async (t) => {
  const root = await gitRepo(t);
  const chat = await writeChat(root, "archived");
  await writeFile(chat.file, "{ not json\n");
  const live = await writeChat(root, "active");
  await writeFile(live.file, "{ not json\n");

  const notices = await sweep(
    root,
    join(await tempDir(t), "children.json"),
    PAST_RETENTION,
  );

  const named = notices.filter((n) => n.includes(chat.id));
  assert.equal(
    named.length,
    1,
    `one notice for one cause: ${named.join(" | ")}`,
  );
  assert.ok(
    named[0]?.includes(`cannot read chat ${chat.id}'s record`),
    named[0],
  );
  assert.equal(existsSync(chat.file), true);
  assert.equal(existsSync(chat.worktree), true);
  assert.equal(await hasBranch(root, chat.branch), true);
  const liveNamed = notices.filter((n) => n.includes(live.id));
  assert.equal(liveNamed.length, 1, liveNamed.join(" | "));
  assert.ok(
    liveNamed[0]?.includes(`cannot read chat ${live.id}'s record`),
    liveNamed[0],
  );
  assert.equal(existsSync(live.worktree), true, "a live chat's checkout too");
});

test("a chat left removing is finished at boot", async (t) => {
  const root = await gitRepo(t);
  const chat = await writeChat(root, "removing");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.ok(
    notices.includes(`finished the remove of chat ${chat.id}`),
    notices.join("\n"),
  );
  assert.equal(existsSync(chatDir(chat.id)), false);
  const file = join(archivedChatDir(chat.id), "chat.json");
  assert.equal(JSON.parse(await readFile(file, "utf8")).lifecycle, "archived");
  assert.equal(existsSync(chat.worktree), false, "the clean checkout goes");
  assert.equal(await hasBranch(root, chat.branch), false);
});

test("a chat a crash left removing after the move is finished, and reaped in the same pass", async (t) => {
  const root = await gitRepo(t);
  const old = await writeChat(root, "removing", undefined, true);
  const recent = await writeChat(
    root,
    "removing",
    new Date(PAST_RETENTION).toISOString(),
    true,
  );

  const notices = await sweep(
    root,
    join(await tempDir(t), "children.json"),
    PAST_RETENTION,
  );

  for (const chat of [old, recent]) {
    assert.ok(
      notices.includes(`finished the remove of chat ${chat.id}`),
      notices.join("\n"),
    );
  }
  assert.ok(notices.includes(`reaped chat ${old.id}`), notices.join("\n"));
  assert.equal(existsSync(archivedChatDir(old.id)), false);
  assert.equal(existsSync(old.worktree), false);
  assert.equal(await hasBranch(root, old.branch), false);
  const record = JSON.parse(await readFile(recent.file, "utf8"));
  assert.equal(record.lifecycle, "archived", "inside its window");
  assert.equal(await hasBranch(root, recent.branch), true);
});

test("a chat remove does not read the project config", async (t) => {
  const root = await gitRepo(t);
  // A removed chat is outside every repository, so its finish must not read
  // this file for link paths. Any read of the invalid file would throw.
  await mkdir(join(root, ".kapelle"), { recursive: true });
  await writeFile(join(root, ".kapelle", "config.json"), "{ not json\n");
  const chat = await writeChat(root, "removing");

  const notices = await sweep(root, join(await tempDir(t), "children.json"));

  assert.ok(
    notices.includes(`finished the remove of chat ${chat.id}`),
    notices.join("\n"),
  );
  assert.equal(existsSync(chat.worktree), false);
  assert.equal(existsSync(chatDir(chat.id)), false);
  const file = join(archivedChatDir(chat.id), "chat.json");
  assert.equal(JSON.parse(await readFile(file, "utf8")).lifecycle, "archived");
});

test("a chats folder that cannot be read skips orphan cleanup in every repository", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const a = await gitRepo(t);
  const b = await gitRepo(t);
  const orphans = [await addWorktree(a, "x"), await addWorktree(b, "x")];
  await mkdir(chatDir(newChatId()), { recursive: true });
  const dir = join(chatDir("x"), "..");
  await chmod(dir, 0o000);
  let notices: string[] = [];
  try {
    notices = await sweep([a, b], join(await tempDir(t), "children.json"));
  } finally {
    await chmod(dir, 0o700);
  }

  assert.ok(
    notices.some((n) => n.startsWith("cannot list chats")),
    notices.join("\n"),
  );
  for (const path of orphans) {
    assert.equal(existsSync(path), true, `${path} is kept`);
  }
  assert.equal(
    notices.filter((n) => n.startsWith("skipping orphan cleanup")).length,
    2,
  );
});

test("the old hall's checkouts are untouched", async (t) => {
  const root = await gitRepo(t);
  const hall = await tempDir(t);
  const worktree = await addWorktree(root, "p0", HALL_ID);
  const file = roomFile(hall, HALL_ID);
  await mkdir(join(file, ".."), { recursive: true });
  writeRoomRecord(file, {
    id: HALL_ID,
    cwd: hall,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    status: "paused",
    notices: [],
    repositories: [root],
    participants: [
      {
        id: "p0",
        name: "solo",
        cmd: "node mock-agent.mjs",
        harness: "mock-agent",
        mode: "auto",
        settings: { allowReadOutsideRoot: false },
        worktree,
        cwd: root,
        branch: `kapelle/${HALL_ID}/p0`,
        sessionId: "sess_0",
        status: "paused",
        notices: [],
      },
    ],
  });
  await writeChat(root, "archived");

  await sweepBoot({
    repos: [root],
    roomRoots: [hall],
    childrenFile: join(await tempDir(t), "children.json"),
    now: PAST_RETENTION,
    onNotice: () => {},
  });

  assert.equal(existsSync(worktree), true);
  assert.equal(await hasBranch(root, `kapelle/${HALL_ID}/p0`), true);
});
