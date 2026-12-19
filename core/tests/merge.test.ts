/**
 * Merge tests — story M1c-3, issue #27.
 *
 * Against real git, like `core/tests/worktree.test.ts`: merge's claims are
 * about what git does with refs, the index and the working tree. The malformed
 * run-record matrix is #429: every refusal must leave HEAD, every ref and the
 * working tree unchanged.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { promisify } from "node:util";
import {
  isolateStateHome,
  needs,
  scriptedGit,
  unixOnly,
} from "../../integration/helpers.ts";
import { createEventBus } from "../events.ts";
import { mergeRun } from "../merge.ts";
import { runRun, type TaskExecutor } from "../run.ts";
import { validateRun } from "../runfile.ts";
import { stateDirFor } from "../runtime.ts";

isolateStateHome();

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run("git", args, { cwd })).stdout.trim();

const RUN_ID = "20260909-120000-abcd";

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "merge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function repo(t: TestContext): Promise<string> {
  const dir = await tempDir(t);
  await git(dir, "init", "-b", "main");
  await git(dir, "config", "user.email", "test@example.invalid");
  await git(dir, "config", "user.name", "Test");
  await writeFile(join(dir, "README.md"), "first\n");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-m", "first");
  return dir;
}

const runOf = (ids: string[]) =>
  validateRun({
    maxConcurrency: 2,
    tasks: ids.map((id) => ({ id, prompt: "x", agent: "opencode" })),
  });

function writer(file: string): TaskExecutor {
  return async (_task, ctx) => {
    await writeFile(join(ctx.cwd, file), "work\n");
    return { stopReason: "end_turn" };
  };
}

const perTaskWriter: TaskExecutor = async (task, ctx) => {
  await writeFile(join(ctx.cwd, `${task.id}.txt`), "work\n");
  return { stopReason: "end_turn" };
};

type MutableRecord = Record<string, unknown>;

interface RecordRefusal {
  name: string;
  rewrite: (record: MutableRecord) => string;
  expected: RegExp;
}

const asJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function firstTask(record: MutableRecord): MutableRecord {
  const task = (record.tasks as MutableRecord[])[0];
  if (!task) throw new Error("run-record refusal fixture has no task");
  return task;
}

const RECORD_REFUSALS: RecordRefusal[] = [
  {
    name: "invalid JSON",
    rewrite: () => "{\n",
    expected: /not valid JSON/,
  },
  {
    name: "wrong run id",
    rewrite: (record) => asJson({ ...record, runId: "20260909-120000-ffff" }),
    expected: /is for 20260909-120000-ffff, not 20260909-120000-abcd/,
  },
  {
    name: "non-string run id",
    rewrite: (record) => asJson({ ...record, runId: 42 }),
    expected: /runId must be a non-empty string/,
  },
  {
    name: "wrong repository root",
    rewrite: (record) => asJson({ ...record, root: "/somewhere/else" }),
    expected: /created in \/somewhere\/else, not/,
  },
  {
    name: "non-string repository root",
    rewrite: (record) => asJson({ ...record, root: 42 }),
    expected: /root must be a non-empty string/,
  },
  {
    name: "null record",
    rewrite: () => asJson(null),
    expected: /run record must be a JSON object/,
  },
  {
    name: "array record",
    rewrite: () => asJson([]),
    expected: /run record must be a JSON object/,
  },
  {
    name: "scalar record",
    rewrite: () => asJson("not an object"),
    expected: /run record must be a JSON object/,
  },
  {
    name: "empty task list",
    rewrite: (record) => asJson({ ...record, tasks: [] }),
    expected: /"tasks" must be a non-empty array/,
  },
  {
    name: "non-array task list",
    rewrite: (record) => asJson({ ...record, tasks: {} }),
    expected: /"tasks" must be a non-empty array/,
  },
  {
    name: "non-object task",
    rewrite: (record) => asJson({ ...record, tasks: [null] }),
    expected: /tasks\[0\] must be a JSON object/,
  },
  {
    name: "malformed task id",
    rewrite: (record) =>
      asJson({ ...record, tasks: [{ ...firstTask(record), id: "" }] }),
    expected: /tasks\[0\]\.id must be a non-empty string/,
  },
  {
    name: "malformed task status",
    rewrite: (record) =>
      asJson({ ...record, tasks: [{ ...firstTask(record), status: 0 }] }),
    expected: /tasks\[0\]\.status must be a non-empty string/,
  },
  {
    name: "malformed task branch",
    rewrite: (record) =>
      asJson({ ...record, tasks: [{ ...firstTask(record), branch: 42 }] }),
    expected: /tasks\[0\]\.branch must be a non-empty string/,
  },
  {
    name: "malformed task baseSha",
    rewrite: (record) =>
      asJson({ ...record, tasks: [{ ...firstTask(record), baseSha: false }] }),
    expected: /tasks\[0\]\.baseSha must be a non-empty string/,
  },
];

async function repoState(
  root: string,
): Promise<[string, string, string, string]> {
  return Promise.all([
    git(root, "rev-parse", "HEAD"),
    git(root, "for-each-ref", "--format=%(refname) %(objectname)"),
    git(root, "status", "--porcelain", "--untracked-files=all"),
    // `rev-parse HEAD` gives the commit either way; name the ref HEAD is on.
    git(root, "rev-parse", "--abbrev-ref", "HEAD"),
  ]);
}

test("a two-task run writes run.json, then merge lands both changes unstaged", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a", "b"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    perTaskWriter,
  );
  assert.equal(report.status, "done");

  const record = join(stateDirFor(root), "runs", RUN_ID, "run.json");
  assert.equal(existsSync(record), true);
  const parsed = JSON.parse(await readFile(record, "utf8")) as {
    tasks: { id: string; branch: string; baseSha: string }[];
  };
  assert.deepEqual(parsed.tasks.map((task) => task.id).sort(), ["a", "b"]);

  const before = await git(root, "rev-parse", "HEAD");
  await mergeRun(RUN_ID, root);
  assert.equal(await git(root, "rev-parse", "HEAD"), before);

  const status = await git(
    root,
    "status",
    "--porcelain",
    "--untracked-files=all",
  );
  assert.match(status, /a\.txt/);
  assert.match(status, /b\.txt/);
  // The merge must not have staged anything: added files are untracked (`??`),
  // not staged (`A `), and there is no new commit.
  assert.doesNotMatch(status, /^A /m);
});

test("an unexpected exit 1 from the changed-files diff is refused", {
  skip: needs("sh"),
}, async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    writer("a.txt"),
  );
  assert.equal(report.status, "done");

  await scriptedGit(
    t,
    () => `
if [ "$1" = "diff" ] && [ "$2" = "--name-status" ]; then
  printf '%s\\n' "simulated diff failure" >&2
  exit 1
fi
`,
  );

  await assert.rejects(
    mergeRun(RUN_ID, root),
    /cannot read files changed by a: simulated diff failure/,
  );
});

test("an unrelated dirty path is ignored — mergeRun succeeds and leaves it untouched", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    writer("a.txt"),
  );
  assert.equal(report.status, "done");

  // b.txt is dirty in the main tree but no task branch touches it.
  await writeFile(join(root, "b.txt"), "unrelated dirty\n");

  await mergeRun(RUN_ID, root);

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "work\n");
  assert.equal(
    await readFile(join(root, "b.txt"), "utf8"),
    "unrelated dirty\n",
  );
  const status = await git(
    root,
    "status",
    "--porcelain",
    "--untracked-files=all",
  );
  assert.match(status, /\?\? b\.txt/);
});

test("a conflicting local edit aborts before changing anything", async (t) => {
  const root = await repo(t);
  await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    writer("conflict.txt"),
  );

  // The main worktree does not have conflict.txt at HEAD; an untracked file at
  // the same path is still a change a task branch would touch.
  await writeFile(join(root, "conflict.txt"), "mine\n");
  const head = await git(root, "rev-parse", "HEAD");
  await assert.rejects(mergeRun(RUN_ID, root), /working tree has changes/);

  assert.equal(await readFile(join(root, "conflict.txt"), "utf8"), "mine\n");
  assert.equal(await git(root, "rev-parse", "HEAD"), head);
});

test("two branches touching the same file refuse before merging", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a", "b"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    writer("shared.txt"),
  );
  assert.equal(report.status, "done");

  await assert.rejects(mergeRun(RUN_ID, root), /touched by both a and b/);
  const status = await git(root, "status", "--porcelain");
  assert.equal(status, "");
});

test("a task left on another branch is not silently mergeable", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (_task, ctx) => {
      await git(ctx.cwd, "checkout", "-q", "-b", "agent-own-branch");
      await writeFile(join(ctx.cwd, "work.txt"), "work\n");
      await git(ctx.cwd, "add", "-A");
      await git(ctx.cwd, "commit", "-q", "-m", "agent work");
      return { stopReason: "end_turn" };
    },
  );
  assert.equal(report.status, "done");

  const record = JSON.parse(
    await readFile(join(stateDirFor(root), "runs", RUN_ID, "run.json"), "utf8"),
  ) as { tasks: { branch?: string }[] };
  assert.equal(record.tasks[0]?.branch, undefined);

  await assert.rejects(mergeRun(RUN_ID, root), /missing branch\/base/);
});

test("an incomplete run refuses and names the unfinished task", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (_task, ctx) => {
      await writeFile(join(ctx.cwd, "partial.txt"), "partial\n");
      throw new Error("harness died");
    },
  );
  assert.equal(report.status, "failed");

  await assert.rejects(mergeRun(RUN_ID, root), /unfinished task/);
});

test("a rename lands as unstaged deletion and untracked addition", async (t) => {
  const root = await repo(t);
  await writeFile(join(root, "old.txt"), "old\n");
  await git(root, "add", "-A");
  await git(root, "commit", "-m", "old");

  const report = await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (_task, ctx) => {
      await git(ctx.cwd, "mv", "old.txt", "new.txt");
      return { stopReason: "end_turn" };
    },
  );
  assert.equal(report.status, "done");
  await mergeRun(RUN_ID, root);
  const { stdout: status } = await run(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: root },
  );
  // A squash merge stages the old deletion; the reset must unstage it too.
  assert.doesNotMatch(status, /^D /m);
  assert.doesNotMatch(status, /^A /m);
  assert.match(status, /^ D old\.txt$/m);
  assert.match(status, /\?\? new\.txt/);
  assert.equal(await readFile(join(root, "new.txt"), "utf8"), "old\n");
});

test("branches whose file and directory paths overlap refuse before merging", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a", "b"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (task, ctx) => {
      if (task.id === "a") {
        await mkdir(join(ctx.cwd, "dir"), { recursive: true });
        await writeFile(join(ctx.cwd, "dir", "file.txt"), "a\n");
      } else {
        await writeFile(join(ctx.cwd, "dir"), "b\n");
      }
      return { stopReason: "end_turn" };
    },
  );
  assert.equal(report.status, "done");

  await assert.rejects(mergeRun(RUN_ID, root), /touched by both/);
  assert.equal(await git(root, "status", "--porcelain"), "");
});

test("a POSIX file name with a backslash is not a separator (M13-7a)", {
  skip: unixOnly("a backslash in a file name"),
}, async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a", "b"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (task, ctx) => {
      if (task.id === "a") {
        await writeFile(join(ctx.cwd, "a\\b"), "backslash\n");
      } else {
        await mkdir(join(ctx.cwd, "a"), { recursive: true });
        await writeFile(join(ctx.cwd, "a", "b"), "directory\n");
      }
      return { stopReason: "end_turn" };
    },
  );
  assert.equal(report.status, "done");

  await mergeRun(RUN_ID, root);
  assert.equal(await readFile(join(root, "a\\b"), "utf8"), "backslash\n");
  assert.equal(await readFile(join(root, "a", "b"), "utf8"), "directory\n");
});

test("case-only branch paths conflict only on Windows (M13-7a)", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a", "b"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (task, ctx) => {
      await writeFile(
        join(ctx.cwd, task.id === "a" ? "File.txt" : "file.txt"),
        "work\n",
      );
      return { stopReason: "end_turn" };
    },
  );
  assert.equal(report.status, "done");

  if (process.platform === "win32") {
    await assert.rejects(mergeRun(RUN_ID, root), /touched by both/);
    assert.equal(await git(root, "status", "--porcelain"), "");
  } else {
    await mergeRun(RUN_ID, root);
    assert.equal(await readFile(join(root, "File.txt"), "utf8"), "work\n");
    assert.equal(await readFile(join(root, "file.txt"), "utf8"), "work\n");
  }
});

test("a dirty file where a task branch needs a directory refuses", async (t) => {
  const root = await repo(t);
  await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (_task, ctx) => {
      await mkdir(join(ctx.cwd, "dir"), { recursive: true });
      await writeFile(join(ctx.cwd, "dir", "file.txt"), "work\n");
      return { stopReason: "end_turn" };
    },
  );

  // The main worktree has no dir/ yet; an untracked file named `dir` is still
  // in the tree position a task branch would create `dir/file.txt` under.
  await writeFile(join(root, "dir"), "mine\n");
  await assert.rejects(mergeRun(RUN_ID, root), /working tree has changes/);
  assert.equal(await readFile(join(root, "dir"), "utf8"), "mine\n");
});

test("advanced HEAD changes that conflict with a task branch refuse before merging", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    writer("shared.txt"),
  );
  assert.equal(report.status, "done");

  // Move main ahead with the same path after the run: the working tree is
  // clean, but the committed HEAD change is exactly the conflict preflight must
  // catch before Git starts a squash merge.
  await writeFile(join(root, "shared.txt"), "main\n");
  await git(root, "add", "-A");
  await git(root, "commit", "-m", "main work");
  const head = await git(root, "rev-parse", "HEAD");

  await assert.rejects(
    mergeRun(RUN_ID, root),
    /current HEAD has changes on shared\.txt/,
  );
  assert.equal(await git(root, "rev-parse", "HEAD"), head);
  assert.equal(
    await git(root, "status", "--porcelain", "--untracked-files=all"),
    "",
  );
  assert.equal(await readFile(join(root, "shared.txt"), "utf8"), "main\n");
});

test("advanced HEAD file/directory overlap refuses before merging", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (_task, ctx) => {
      await mkdir(join(ctx.cwd, "dir"), { recursive: true });
      await writeFile(join(ctx.cwd, "dir", "file.txt"), "work\n");
      return { stopReason: "end_turn" };
    },
  );
  assert.equal(report.status, "done");

  // The task branch will add dir/file.txt; main now owns a committed file named
  // dir. Git would hit a file/directory conflict, so preflight must refuse.
  await writeFile(join(root, "dir"), "main\n");
  await git(root, "add", "-A");
  await git(root, "commit", "-m", "main has a file named dir");
  const head = await git(root, "rev-parse", "HEAD");

  await assert.rejects(
    mergeRun(RUN_ID, root),
    /current HEAD has changes on dir/,
  );
  assert.equal(await git(root, "rev-parse", "HEAD"), head);
  assert.equal(
    await git(root, "status", "--porcelain", "--untracked-files=all"),
    "",
  );
  assert.equal(await readFile(join(root, "dir"), "utf8"), "main\n");
});

test("rollback removes a stale SQUASH_MSG", async (t) => {
  const root = await repo(t);
  const report = await runRun(
    runOf(["a", "b"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    perTaskWriter,
  );
  assert.equal(report.status, "done");

  // A staged unrelated change makes Git's multi-branch octopus merge refuse.
  // That failure goes through rollback but does not create SQUASH_MSG itself;
  // pre-seed one so the test proves rollback also clears stale squash state.
  await writeFile(join(root, "unrelated.txt"), "staged\n");
  await git(root, "add", "unrelated.txt");
  const squashMsg = join(
    root,
    await git(root, "rev-parse", "--git-dir"),
    "SQUASH_MSG",
  );
  await writeFile(squashMsg, "stale squash message\n");
  const head = await git(root, "rev-parse", "HEAD");

  await assert.rejects(
    mergeRun(RUN_ID, root),
    /merge failed and was rolled back/,
  );
  assert.equal(await git(root, "rev-parse", "HEAD"), head);
  assert.equal(existsSync(squashMsg), false);
  const status = await git(
    root,
    "status",
    "--porcelain",
    "--untracked-files=all",
  );
  assert.match(status, /^A {2}unrelated\.txt$/m);
});

for (const refusal of RECORD_REFUSALS) {
  test(`merge refuses a run record with ${refusal.name}`, async (t) => {
    const root = await repo(t);
    const report = await runRun(
      runOf(["a"]),
      { cwd: root, runId: RUN_ID, bus: createEventBus() },
      writer("a.txt"),
    );
    assert.equal(report.status, "done");

    const recordPath = join(stateDirFor(root), "runs", RUN_ID, "run.json");
    const record = JSON.parse(
      await readFile(recordPath, "utf8"),
    ) as MutableRecord;
    await writeFile(recordPath, refusal.rewrite(record));

    const before = await repoState(root);
    assert.match(before[1], /refs\/heads\/kapelle\/.*\/a /);
    assert.equal(before[2], "");
    await assert.rejects(mergeRun(RUN_ID, root), refusal.expected);
    assert.deepEqual(await repoState(root), before);
  });
}

test("a missing run record is a clear error", async (t) => {
  const root = await repo(t);
  await assert.rejects(mergeRun(RUN_ID, root), /no run record/);
});

test("merge refuses a run that is still going, naming the task (M2-6)", async (t) => {
  const root = await repo(t);
  let refusal: string | undefined;
  await runRun(
    runOf(["a"]),
    { cwd: root, runId: RUN_ID, bus: createEventBus() },
    async (_task, ctx) => {
      // Mid-task, so the record on disk says `running`. Before M2-6 no record
      // existed until the run was over, and merge said "Run it first" — which
      // reads as "you never ran it", not "it is running now".
      refusal = await mergeRun(RUN_ID, root).then(
        () => undefined,
        (err: Error) => err.message,
      );
      await writeFile(join(ctx.cwd, "a.txt"), "work\n");
      return { stopReason: "end_turn" };
    },
  );

  assert.match(String(refusal), /unfinished task: a \(running\)/);
});
