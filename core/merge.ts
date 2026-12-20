/**
 * Merge — story M1c-3, issue #27.
 *
 * `kapelle merge <runId> --squash` lands a run's task branches as combined,
 * unstaged working-tree changes without creating a commit. It is never
 * automatic: the branches are the run's output, and landing them is a separate
 * operator act.
 *
 * Merge reads the run record written by `core/run.ts` (`run.json`). It refuses
 * if any task is not `done`/`warned`, if two branches touch the same file or
 * overlapping file/directory positions, if the working tree already has
 * changes in a position a branch touches, or if the current HEAD has committed
 * changes in such a position since the run's base. Only after every preflight
 * passes does it run git's squash merge, then `git reset` so the combined
 * result is unstaged. A merge that still fails is rolled back over the touched
 * paths.
 *
 * **Path comparison (M13-7a).** Path keys come from `relativePathKey` and
 * are compared with `keysOverlap` in `protocol/path-guard.ts`: the path
 * module's separators compare as `/` and on Windows paths that differ only in
 * case are the same tree position.
 */

import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { keysOverlap, relativePathKey } from "../protocol/path-guard.ts";
import { type GitOptions, git, gitLine } from "./git.ts";
import { assertRunId } from "./ids.ts";
import { stateDirFor } from "./runtime.ts";
import { changedPaths, stateDirRoot } from "./worktree.ts";

const GIT = { exitCodes: [0], maxBuffer: 1024 * 1024 } satisfies GitOptions;
const GIT_LARGE = {
  exitCodes: [0],
  maxBuffer: 64 * 1024 * 1024,
} satisfies GitOptions;

interface RecordTask {
  id: string;
  status: string;
  branch?: string;
  baseSha?: string;
}

interface RunRecord {
  runId: string;
  root: string;
  tasks: RecordTask[];
}

interface TouchedPath {
  path: string;
  taskId: string;
}

/** Merge a run's branches into the current working tree, unstaged. */
export async function mergeRun(runId: string, cwd: string): Promise<void> {
  const record = await readRunRecord(runId, cwd);
  const release = record.tasks.filter(
    (t) => t.status === "done" || t.status === "warned",
  );
  const unfinished = record.tasks.filter(
    (t) => t.status !== "done" && t.status !== "warned",
  );

  if (unfinished.length > 0) {
    throw new Error(
      `run ${runId} has unfinished task${unfinished.length === 1 ? "" : "s"}: ` +
        `${unfinished.map((t) => `${t.id} (${t.status})`).join(", ")}. ` +
        `Inspect or finish them before merging.`,
    );
  }

  const touchedBy = new Map<string, TouchedPath>();
  for (const task of release) {
    if (!task.branch || !task.baseSha) {
      throw new Error(
        `run record for ${runId} is missing branch/base for ${task.id} — ` +
          `the task may have been left on another branch. Inspect before merging.`,
      );
    }
    const files = await changedFiles(record.root, task);
    for (const file of files) {
      const key = relativePathKey(file);
      const other = conflictTask(key, touchedBy);
      if (other !== undefined) {
        throw new Error(
          `cannot merge ${runId}: ${file} is touched by both ${other.taskId} and ${task.id}.`,
        );
      }
      touchedBy.set(key, { path: file, taskId: task.id });
    }
  }

  const dirty = await changedPaths(record.root);
  const conflicts = dirty.filter(
    (path) => conflictTask(relativePathKey(path), touchedBy) !== undefined,
  );
  if (conflicts.length > 0) {
    throw new Error(
      `working tree has changes on file${conflicts.length === 1 ? "" : "s"} ` +
        `a task branch touches: ${conflicts.join(", ")}. Commit or stash them first.`,
    );
  }

  // The working tree can be clean while current HEAD has moved past the run's
  // base. Those committed changes can still collide with a task branch (for
  // example, HEAD adds file `dir` while a task branch adds `dir/file.txt`), so
  // refuse before git's squash merge starts.
  for (const task of release) {
    const headFiles = await changedFilesBetween(
      record.root,
      task.baseSha as string,
      "HEAD",
      `on current HEAD since ${task.baseSha}`,
    );
    for (const path of headFiles) {
      const other = conflictTask(relativePathKey(path), touchedBy);
      if (other !== undefined) {
        throw new Error(
          `cannot merge ${runId}: current HEAD has changes on ${path}, ` +
            `conflicting with ${other.taskId}. Move or merge those changes before running merge.`,
        );
      }
    }
  }

  const branches = release.map((t) => t.branch as string);
  const touched = [...touchedBy.values()].map((entry) => entry.path);
  try {
    await git(
      record.root,
      ["merge", "--squash", "--no-commit", ...branches],
      GIT,
    );
    // The story's contract is "unstaged": squash merge stages, so reset the
    // touched paths back to the working tree without disturbing unrelated
    // changes that were already staged.
    if (touched.length > 0) {
      await git(record.root, ["reset", "--", ...touched], GIT);
    }
  } catch (err) {
    const original = err instanceof Error ? err.message : String(err);
    try {
      await restoreTouched(record.root, touched);
    } catch (rollbackErr) {
      throw new Error(
        `merge failed and rollback also failed: ${
          rollbackErr instanceof Error
            ? rollbackErr.message
            : String(rollbackErr)
        } (original: ${original})`,
      );
    }
    throw new Error(`merge failed and was rolled back: ${original}`);
  }
}

async function readRunRecord(runId: string, cwd: string): Promise<RunRecord> {
  assertRunId(runId);
  // The spelling `run.json` keeps, as `stateDirRoot` gives it (#658).
  const { root, isRepo } = await stateDirRoot(cwd);
  if (!isRepo) {
    throw new Error(`${cwd} is not a git repository.`);
  }

  const path = join(stateDirFor(root), "runs", runId, "run.json");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`no run record for ${runId} at ${path}. Run it first.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`run record ${path} is not valid JSON: ${messageOf(err)}`);
  }

  const object = asObject(parsed, "run record");
  const recordedRunId = requiredString(object.runId, "runId");
  if (recordedRunId !== runId) {
    throw new Error(
      `run record ${path} is for ${recordedRunId}, not ${runId}.`,
    );
  }
  const recordedRoot = requiredString(object.root, "root");
  if (recordedRoot !== root) {
    throw new Error(
      `run record ${path} was created in ${recordedRoot}, not ${root}. ` +
        `Refusing to merge a copied or misplaced record.`,
    );
  }
  if (!Array.isArray(object.tasks) || object.tasks.length === 0) {
    throw new Error(`run record ${path}: "tasks" must be a non-empty array.`);
  }

  const tasks = object.tasks.map((raw, index) => {
    const task = asObject(raw, `tasks[${index}]`);
    const id = requiredString(task.id, `tasks[${index}].id`);
    const status = requiredString(task.status, `tasks[${index}].status`);
    const branch =
      task.branch === undefined
        ? undefined
        : requiredString(task.branch, `tasks[${index}].branch`);
    const baseSha =
      task.baseSha === undefined
        ? undefined
        : requiredString(task.baseSha, `tasks[${index}].baseSha`);
    return { id, status, branch, baseSha };
  });

  return { runId, root, tasks };
}

async function changedFiles(root: string, task: RecordTask): Promise<string[]> {
  return changedFilesBetween(
    root,
    task.baseSha as string,
    task.branch as string,
    `by ${task.id}`,
  );
}

/** Files changed between two refs, with rename/copy preimages included. */
async function changedFilesBetween(
  root: string,
  from: string,
  to: string,
  label: string,
): Promise<string[]> {
  try {
    // `--name-status -z` is used instead of `--name-only`: renames report only
    // the destination with `--name-only`, but the preimage is just as touched
    // (a staged deletion after squash, and an overlap a branch really has).
    const stdout = await git(
      root,
      ["diff", "--name-status", "-z", from, to],
      GIT_LARGE,
    );
    const entries = stdout.split("\0");
    const files: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const status = entries[i];
      if (!status) continue;
      const first = entries[++i];
      if (first === undefined) break;
      files.push(first);
      // Rename/copy lines carry both the source and destination paths.
      if (status.startsWith("R") || status.startsWith("C")) {
        const second = entries[++i];
        if (second !== undefined) files.push(second);
      }
    }
    return files;
  } catch (err) {
    throw new Error(
      `cannot read files changed ${label}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/** The task that first touched the same tree position as `key`, if any.
 *  Callers pass a `relativePathKey(...)` key, not a raw path. */
function conflictTask(
  key: string,
  touchedBy: Map<string, TouchedPath>,
): TouchedPath | undefined {
  for (const [existing, touched] of touchedBy) {
    if (keysOverlap(key, existing)) return touched;
  }
  return undefined;
}

/** Put touched paths back to HEAD after a failed squash merge. */
async function restoreTouched(root: string, touched: string[]): Promise<void> {
  if (touched.length > 0) {
    const tracked = new Set(
      (
        await git(
          root,
          ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--", ...touched],
          GIT,
        )
      )
        .split("\0")
        .filter(Boolean),
    );
    // Clear index entries for every path the merge touched, including files that
    // only exist in the merge result. Preflight guarantees none of these paths
    // had pre-existing worktree changes we would be clobbering.
    await git(root, ["reset", "-q", "HEAD", "--", ...touched], GIT);
    // Remove files the failed merge created that are not present at HEAD.
    await git(root, ["clean", "-f", "--", ...touched], GIT);
    // Restore files that do exist at HEAD to their committed content.
    if (tracked.size > 0) {
      await git(root, ["checkout", "--", ...tracked], GIT);
    }
  }
  // A squash merge can leave .git/SQUASH_MSG even when it fails. After a rollback
  // there is no squash commit to make, so remove the stale message or a later
  // unrelated `git commit` would consume it as its default message.
  const gitDir = await gitLine(root, ["rev-parse", "--absolute-git-dir"], GIT);
  await rm(join(gitDir, "SQUASH_MSG"), { force: true });
}

function asObject(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${where} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${where} must be a non-empty string.`);
  }
  return value;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
