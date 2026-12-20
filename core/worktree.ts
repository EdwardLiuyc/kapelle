/**
 * Worktrees — story M1b-3, issue #19.
 *
 * One `git worktree` per task, at `stateDirFor(root)/wt/<runId>/<taskId>`,
 * branched off a base ref as `kapelle/<runId>/<taskId>` (`core/ids.ts`). This
 * is the seam `core/run.ts`'s `taskCwd` held open: before this file, every
 * task in a run shared one working directory and only non-colliding work was
 * safe.
 *
 * **A run asks nothing of the operator's repository** (decided 2026-09-20,
 * #129). Worktrees and records used to sit at `<repo>/.kapelle/`, inside the
 * working tree of the repo being worked on, which cost three things: a
 * `.gitignore` edit and two refusals before the first run, a dirty-tree
 * refusal that forbade the operator from working alongside their own agents,
 * and a checkout nested inside the parent's `#guardPath` root. Moving the
 * state under `core/runtime.ts`'s state directory deletes all three. It
 * reverses M1b-3's own ratified decision (#62 B1, "keeping state in-repo is
 * right, discoverable and per-project") on a year of using it: discoverable
 * was true, and it was not worth the toll.
 *
 * `git` itself never minded — `worktree add` succeeds against a dirty main
 * tree, and a worktree is a separate checkout the operator's edits never
 * reach. What is left of the dirty check is one advisory line, because
 * `core/merge.ts` already refuses **per file** at the one moment a dirty
 * tree can cost work.
 *
 * **A cwd that cannot carry worktrees falls back rather than refusing**
 * (decided 2026-09-06, #19). Not a repo, or a repo with no commit to branch
 * from: the run proceeds in the shared cwd and says so once. Refusing would
 * make a git repository a precondition of the CLI's own suite, which drives
 * `--file` runs in plain `mkdtemp` directories (`integration/helpers.ts:36`).
 *
 * **The spawn transaction is in-memory only** (decided 2026-09-06, #19). A
 * task that produced nothing has its worktree *and* its branch removed, so a
 * harness that fails to start leaves neither behind. A supervisor killed with
 * `kill -9` mid-spawn can still orphan one; `core/sweep.ts` reconciles orphans
 * at the next daemon boot, for the repositories the daemon knows
 * (`repos.json`).
 *
 * **A room's fast-forward runs here** (M6-11a): `fastForwardCheckout` moves
 * the target's checked-out branch with `git merge --ff-only`, and only
 * tracked changes in that checkout refuse (2c).
 *
 * **A room's checkout is read here too** (M6-6a): `checkoutIdentity` answers
 * which branch `HEAD` is really on, and the base a rebase moved its work
 * onto, so a harness rename or rebase does not leave the room's record stale.
 * The configured base ref is kept as well as its SHA for the whole-branch diff.
 *
 * **A project's `linkPaths` are mirrored into each new checkout** (#274). A
 * listed directory becomes a real directory with one symlink per top-level
 * entry, so a directory-only ignore rule such as `folder_a/` matches without
 * editing `.gitignore`; a listed file becomes one symlink, or on Windows a
 * copy when a symlink is refused. The last step of each path is the proof that
 * Git does not see the link: a visible link is removed and refused. The paths
 * are planned again for every checkout, because a room can live for days and
 * a folder installed later must reach the next participant. A top-level
 * symlink entry out of the main checkout, or a dangling one, is refused at
 * both points (#311). Entries below that level are not walked. The links are
 * path-valued: a link is checked when it is planned and when it is made, not
 * after. A swap in the main checkout after a mirror was made is outside this
 * check (#447).
 *
 * **File links (M13-8, D12).** A normal Windows user cannot make a file
 * symlink. If a file symlink is refused with `EPERM` or `EACCES`, `makeLink`
 * copies the file with `COPYFILE_EXCL` instead and returns one notice.
 * `applyLinkSources` returns one notice per copy, and `Worktrees` keeps them
 * per task until `takeLinkNotices(taskId)` drains them. Folders keep their
 * junction. git for Windows leaves a junction, and the folders above it,
 * when it removes a checkout, so `removeLeftovers` removes them after it,
 * without entering a link (#658). A rolled-back checkout leaves no notice.
 * The fallback is not gated on platform, so the seam works everywhere;
 * `linkCopyNotice` gives Windows the Developer Mode line and other systems a
 * neutral line.
 *
 * **Windows containment (M13-7a).** Containment and `linkPaths` overlap
 * checks use `isPathInside`, `relativePathKey` and `relativePathsOverlap` from
 * `protocol/path-guard.ts`, so Windows case, `\` and `\\?\` spellings compare
 * as one path while Linux and macOS keep their rules. On POSIX `\` is a name
 * character, including in the `.git` check; the `..` shape check stays
 * conservative under both separators. The sync real paths (the queue key,
 * the workspace prefix and `stateDirRoot`'s root) use `realPathSyncOnDisk`
 * from `core/runtime.ts`, which calls `realpathSync.native` on Windows
 * because plain `realpathSync` keeps an 8.3 name as typed.
 *
 * **Long paths on Windows (M13-7c, D9).** git for Windows cannot work in a
 * folder past about 260 characters, even with `core.longpaths`: `worktree add`
 * fails with "'$GIT_DIR' too big", and git in such a folder cannot read its
 * working folder (`docs/FINDINGS.md` §Windows). So `acquire` refuses a new
 * checkout whose workspace has `LONG_CWD` (248) characters or more, before
 * `worktree add`, with a `BadBase` that names the length and a shorter
 * `XDG_STATE_HOME`, such as `C:\k`.
 */

import { existsSync, readdirSync, type Stats } from "node:fs";
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { LONG_CWD } from "../protocol/launch.ts";
import {
  isPathInside,
  relativePathKey,
  relativePathsOverlap,
} from "../protocol/path-guard.ts";
import { isAncestor } from "./diff.ts";
import { GitError, type GitOptions, git, gitLine, tryGitLine } from "./git.ts";
import { branchName } from "./ids.ts";
import { realPathSyncOnDisk, stateDirFor } from "./runtime.ts";

const GIT = { exitCodes: [0], maxBuffer: 1024 * 1024 } satisfies GitOptions;

/**
 * The one thing still kept **inside** the repository: `<repo>/.kapelle/`, which
 * since #129 holds `config.json` and nothing else (`core/config.ts:87`).
 *
 * It stays because it is a per-project setting a team may want committed, and
 * a file the operator writes on purpose — it is never auto-created, so it
 * needs no `.gitignore` line and trips no preflight. Everything a run
 * generates lives at `stateDirFor(root)` instead.
 */
export const STATE_DIR = ".kapelle";

/**
 * What `release` should do with a checkout: turn it into a commit on the task
 * branch and remove it, or leave it where it is.
 *
 * **The caller decides, because only the caller has a verdict.** A run maps
 * its `TaskStatus` through `RELEASES` (`core/run.ts`); a room has no verdict
 * at all and always keeps, because the supervisor never commits a
 * participant's branch (R37). Passing a status here would force a room to
 * borrow a task word — `done` commits work nobody approved, and `failed`
 * libels a room that was simply dismissed.
 */
type ReleaseAction = "commit" | "keep";

/**
 * The paths the working tree shows as changed — M1b-4's cross-check input.
 *
 * `-z` rather than the text above, because the text is *lossy for machines*.
 * Without it Git C-quotes any unusual path (`"src/caf\303\251.ts"`) and writes
 * a rename as `old -> new`, where a path may itself contain ` -> `; with it
 * every path is verbatim and a rename's source arrives as its own entry. That
 * deleted a parser — unquoting, and a quote-state scan for the separator —
 * whose bugs a reviewer found before the code shipped (#88).
 *
 * The rename check reads **both** status columns. Git's porcelain v1 puts `R`
 * in the first for a staged rename (an unstaged one is reported as a delete
 * plus an untracked file, measured 2026-09-08), but the source entry that
 * follows must be consumed either way — reading one column would leave it to
 * be re-read as a status line and mangled.
 *
 * `--untracked-files=all` rather than a bare `--porcelain`, which
 * `status.showUntrackedFiles=no` silently empties: a task whose whole output
 * was new files then read as untouched, and its checkout was removed with the
 * work in it (measured 2026-09-07, #85). Ignored paths stay out, so nothing
 * the operator's own `.gitignore` covers reads as agent work.
 */
export async function changedPaths(cwd: string): Promise<string[]> {
  return statusPaths(cwd, "--untracked-files=all");
}

/**
 * The tracked paths the working tree shows as changed (M6-11a, decided 2c).
 * Untracked and ignored files are left out: an untracked file does not stop a
 * fast-forward, and a collision with one is Git's own refusal at merge time.
 * The parser is the one `changedPaths` uses, so a rename consumes both sides.
 */
async function trackedChangedPaths(cwd: string): Promise<string[]> {
  return statusPaths(cwd, "--untracked-files=no");
}

async function statusPaths(cwd: string, untracked: string): Promise<string[]> {
  const stdout = await git(
    cwd,
    ["status", "--porcelain", "-z", untracked],
    GIT,
  );
  const entries = stdout.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    // "XY path": two status letters, one space, then the path. Anything
    // shorter is the empty tail after the final NUL.
    const entry = entries[i];
    if (entry === undefined || entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      const from = entries[++i];
      if (from) paths.push(from);
    }
  }
  return paths;
}

/**
 * A promise chain per repository, so commands that read or write the shared
 * `.git/worktrees/` admin directory never overlap in this process (#203).
 *
 * `git worktree add` and `git worktree remove` both scan and write that
 * directory, and run concurrently they can read a sibling's half-written
 * entry. Measured 2026-10-10 on Git 2.43.0: one add in about 4,200 lost that
 * race with `fatal: failed to read .../commondir`, which `core/run.ts` then
 * recorded as a task failed for no fault of the harness. Worktrees are one
 * per task and the pool runs tasks in parallel, so the overlap is the normal
 * case, not an accident.
 *
 * Every other command that touches that directory uses this queue too:
 * `core/sweep.ts`'s `prune`, `list`, `remove --force` and `branch -D` (git
 * reads every checkout to refuse a branch that is in use; measured 2026-10-11,
 * it lost the same race), and `moveWorkspace`'s `repair`.
 *
 * The key is the common git dir (`mutationKey`), so every checkout of one
 * repository — the main one and its linked worktrees — shares one queue. It
 * is **in-process only**: two CLI processes on one repository can still
 * overlap, and a cross-process lock or retry is the upgrade if that is ever
 * measured.
 */
const worktreeMutations = new Map<string, Promise<unknown>>();

export function serializeWorktreeMutation<T>(
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  const previous = worktreeMutations.get(key) ?? Promise.resolve();
  // Both handlers are the work: a failed mutation must not wedge every later
  // one for the same repository.
  const next = previous.then(work, work);
  worktreeMutations.set(key, next);
  const settled = () => {
    if (worktreeMutations.get(key) === next) worktreeMutations.delete(key);
  };
  void next.then(settled, settled);
  return next;
}

/**
 * The key the mutation queue is shared under: the git directory every
 * checkout of one repository writes — `.git` for the main checkout, the
 * common dir git reports inside a linked worktree.
 *
 * `stateDirRoot` returns the *checkout* root, so using that directly gave a
 * linked worktree its own queue while `git worktree add` from it still wrote
 * the shared `.git/worktrees/`; two runs in one process, one per checkout,
 * could then race as before (#203).
 */
export async function mutationKey(root: string): Promise<string> {
  const common = await tryGitLine(root, ["rev-parse", "--git-common-dir"], GIT);
  const key = common === null ? root : resolve(root, common);
  // `realpath`, because two spellings of one directory — a symlinked `.git`,
  // or macOS's `/var` and `/private/var` — must share one queue (#85).
  try {
    return realPathSyncOnDisk(key);
  } catch {
    return key;
  }
}

/**
 * The root supervisor state hangs off, resolved but not checked.
 *
 * `git rev-parse --show-toplevel`, or `cwd` itself when it is not a
 * repository (`isRepo: false`, the shared-cwd fallback). **Never throws** —
 * since #129 there is nothing about a repository that can refuse a run, so
 * this is the whole of the root preflight. `daemon/routes/repos.ts` needs it to
 * answer "is this folder inside an added repository?" (403) without a second
 * git call.
 *
 * The root goes through `realPathSyncOnDisk`, because git for Windows prints
 * `C:/Users/…`. A person and the daemon see one spelling for a folder (#658).
 */
export async function stateDirRoot(
  cwd: string,
): Promise<{ root: string; isRepo: boolean }> {
  const root = await tryGitLine(cwd, ["rev-parse", "--show-toplevel"], GIT);
  if (root === null) return { root: cwd, isRepo: false };
  try {
    return { root: realPathSyncOnDisk(root), isRepo: true };
  } catch {
    return { root, isRepo: true };
  }
}

/** A base the caller cannot use: a ref that is not a commit, a commit
 *  without the subdirectory the workspace asked for, or on Windows a checkout
 *  path too long for git. The caller's setup, not a failure of git. */
export class BadBase extends Error {}

/** Why a new checkout at `workspace` is too long for git on Windows, or
 *  undefined (M13-7c). */
export function longCheckoutRefusal(
  workspace: string,
  onWindows = process.platform === "win32",
): string | undefined {
  if (!onWindows || workspace.length < LONG_CWD) return undefined;
  return (
    `the new checkout ${workspace} has ${workspace.length} characters, and ` +
    `git on Windows cannot work in a folder of ${LONG_CWD} or more. Start ` +
    "kapelle with XDG_STATE_HOME set to a shorter folder, for example " +
    "XDG_STATE_HOME=C:\\k."
  );
}

/** The checkout has work the move must not touch (M6-11a, decided 2c):
 *  tracked changes, or an untracked file the incoming files would overwrite.
 *  The message says which. */
export class DirtyCheckout extends Error {}

/** The move is not possible: the target branch is not an ancestor of the
 *  source, or the checkout is not on the branch it would move. Nothing has
 *  changed. */
export class NotFastForward extends Error {}

/** A configured worktree link that cannot be made safely: a tracked path,
 *  one whose real target leaves the checkout, an overlap, or a link git
 *  still sees as untracked. The caller answers it as invalid config. */
export class LinkPathError extends Error {}

/**
 * `git merge --ff-only <sourceRef>` inside `cwd` (M6-11a).
 *
 * **The target's own checkout**, never `git update-ref`: the branch is checked
 * out there, and moving only the ref leaves the index and files behind, which
 * the agent would commit on top of. The return value says whether the branch
 * actually changed: a move to the commit it already has is a no-op the caller
 * does not log.
 *
 * Throws `DirtyCheckout` for tracked changes (2c) or a merge Git refuses
 * because an untracked file collides, `NotFastForward` when the source is not
 * ahead of the target or the checkout is not on `expectedBranch`, and
 * `BadBase` when a branch ref does not resolve. The merge runs the target
 * checkout's own `post-merge`/`post-checkout` hooks; the harness can already
 * run shell there, so this adds no trust.
 */
export async function fastForwardCheckout(
  cwd: string,
  sourceRef: string,
  expectedBranch: string,
): Promise<{ sha: string; moved: boolean }> {
  const on = await tryGitLine(
    cwd,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    GIT,
  );
  if (on !== expectedBranch) {
    throw new NotFastForward(
      `the checkout is on ${on === null ? "a detached HEAD" : `branch ${on}`}, ` +
        `not ${expectedBranch}; refusing to move a branch it is not on.`,
    );
  }
  const target = await tryGitLine(
    cwd,
    ["rev-parse", "--verify", "HEAD^{commit}"],
    GIT,
  );
  if (target === null) {
    throw new BadBase(
      `the target branch ${JSON.stringify(expectedBranch)} does not resolve ` +
        `to a commit in ${cwd}.`,
    );
  }
  const dirty = await trackedChangedPaths(cwd);
  if (dirty.length > 0) {
    throw new DirtyCheckout(
      `the checkout has ${dirty.length} uncommitted tracked ` +
        `${dirty.length === 1 ? "change" : "changes"}: ${dirty.join(", ")}. ` +
        "Commit or stash them first.",
    );
  }
  const source = await tryGitLine(
    cwd,
    ["rev-parse", "--verify", `${sourceRef}^{commit}`],
    GIT,
  );
  if (source === null) {
    throw new BadBase(
      `source branch ${JSON.stringify(sourceRef)} does not resolve to a commit ` +
        `in ${cwd}.`,
    );
  }
  if (!(await isAncestor(cwd, target, source))) {
    throw new NotFastForward(
      `${JSON.stringify(sourceRef)} is not ahead of the target branch; ` +
        "this is a merge, not a fast-forward.",
    );
  }
  const before = await gitLine(cwd, ["rev-parse", "HEAD"], GIT);
  try {
    // `LC_ALL=C` so the stderr pattern below is the one Git prints; a
    // localized message would otherwise read as a 500, not `dirty_worktree`.
    await git(cwd, ["merge", "--ff-only", source], {
      ...GIT,
      env: { ...process.env, LC_ALL: "C" },
    });
  } catch (err) {
    const text = err instanceof GitError ? err.stderr : "";
    if (
      /would be overwritten|untracked working tree files|local changes/i.test(
        text,
      )
    ) {
      throw new DirtyCheckout(
        "the checkout has files the move would overwrite; commit, stash or " +
          "remove them first.",
      );
    }
    throw err;
  }
  const sha = await gitLine(cwd, ["rev-parse", "HEAD"], GIT);
  return { sha, moved: sha !== before };
}

/** What a checkout's branch says about itself (M6-6a, M7-3). */
export interface CheckoutIdentity {
  /** The branch `HEAD` names. A harness that renamed its branch reads here. */
  branch: string;
  /** The branch this one was renamed from, when the branch's own reflog has
   *  the `Branch: renamed refs/heads/<old> to refs/heads/<new>` entry for
   *  the name the caller held, and that old ref is gone. That is the positive
   *  proof a room owns the new name; a switch to someone else's branch has no
   *  such entry. Set only on the read that first sees the new name, so it is
   *  not a standing fact once `branch` equals the caller's current name. */
  renamedFrom?: string;
  /** The commit the branch's newest rebase or `pull --rebase` finished onto,
   *  when that commit is still an ancestor of the branch. A harness that
   *  rebases onto a newer master moves the point its diff should start at. */
  rebaseBase?: string;
}

/** A branch's own actions that do not move where its work starts: its own
 *  non-merge commits, its creation and a rename. The scan passes them. A
 *  `commit (merge):` is deliberately not here: a hand-resolved merge stops
 *  the scan, as a clean one does. */
const NEUTRAL_REFLOG =
  /^(commit(?! \(merge\))( \(|:)|branch: Created|Branch: renamed)/;

/** The rename entry `git branch -m` writes into the new branch's reflog. */
const RENAME_REFLOG =
  /^Branch: renamed refs\/heads\/(.+) to refs\/heads\/(.+)$/;

/** The commit named at the end of a rebase or `pull --rebase` finish. */
const REBASE_ONTO = /\(finish\).*\bonto ([0-9a-f]{40,64})$/;

/**
 * What the checkout at `cwd` is now: the branch `HEAD` names and, when its
 * own reflog says a rebase moved it, the commit its work starts from.
 *
 * **The branch is read live, not from the worktree's creation record.** A
 * harness may run `git branch -m` or `git switch -c`; `symbolic-ref` is the
 * one answer already true. `null` for a detached HEAD; a git failure may
 * throw, and `syncCheckout` treats that as no answer and keeps its record.
 * `expected` is the branch name the caller held: when the current name was
 * renamed into from it, the reflog's own `Branch: renamed …` entry and the
 * disappearance of the old ref prove it, and `renamedFrom` is set. A rename
 * is the positive fact a room needs; a stale entry copied onto a branch that
 * still has the old ref is not.
 *
 * **The rebase base comes from the branch ref's reflog.** A `rebase
 * (finish)` subject names the commit the branch was replayed onto, whether
 * the rebase was explicit or a `pull --rebase`; the newest one that is still
 * an ancestor of the branch is the base its diff should use. The scan walks
 * past the branch's own commits, a rename, and a rebase onto its own history
 * (a squash), and stops at any other action:
 * a merge or reset may have moved the branch somewhere this function cannot
 * describe, and a wrong base is worse than the recorded one.
 */
export async function checkoutIdentity(
  cwd: string,
  expected?: string,
): Promise<CheckoutIdentity | null> {
  const branch = await tryGitLine(
    cwd,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    GIT,
  );
  if (branch === null) return null;
  // 500 entries is far more than one turn can write, and enough to reach the
  // last rebase after a long run of commits. A missing or unreadable reflog
  // is not an error: the branch alone is still the answer.
  const reflog = await tryGitLine(
    cwd,
    [
      "reflog",
      "show",
      "--format=%H%x00%gs",
      "-n",
      "500",
      branch,
      // After the ref, so a branch named like a path (`docs`, `src`) is not
      // ambiguous. Before the ref, `--` makes the name a pathspec, which reads
      // the wrong reflog (or nothing).
      "--",
    ],
    GIT,
  );
  if (reflog === null || reflog === "") return { branch };
  const lines = reflog.split("\n");
  // Ownership is a positive fact: find the rename entry that says this name
  // came from the name the caller held. A switch to a branch that already
  // existed has no such entry.
  let renamedFrom: string | undefined;
  if (expected !== undefined) {
    for (const line of lines) {
      const nul = line.indexOf("\0");
      if (nul < 0) continue;
      const match = RENAME_REFLOG.exec(line.slice(nul + 1));
      if (match?.[1] === expected && match[2] === branch) {
        // A pre-existing branch can carry a rename entry from the same old
        // name; only a rename that removed that old ref is this checkout's.
        const previous = await tryGitLine(
          cwd,
          ["rev-parse", "--verify", "--quiet", `refs/heads/${expected}`],
          GIT,
        );
        if (previous === null) renamedFrom = expected;
        break;
      }
    }
  }
  const identity: CheckoutIdentity = {
    branch,
    ...(renamedFrom !== undefined && { renamedFrom }),
  };
  for (const [i, line] of lines.entries()) {
    const nul = line.indexOf("\0");
    if (nul < 0) continue;
    const tip = line.slice(0, nul);
    const subject = line.slice(nul + 1);
    if (NEUTRAL_REFLOG.test(subject)) continue;
    const onto = REBASE_ONTO.exec(subject)?.[1];
    if (onto === undefined) break;
    const base = await tryGitLine(
      cwd,
      ["rev-parse", "--verify", `${onto}^{commit}`],
      GIT,
    );
    if (base === null || !(await isAncestor(cwd, base, tip))) break;
    // A rebase onto the branch's own history, such as a squash, brings in no
    // new base: pass it, as a commit is passed. The line below is the tip
    // before the rebase; without it, nothing can tell the two apart.
    const before = lines[i + 1]?.split("\0")[0];
    if (!before) break;
    if (await isAncestor(cwd, base, before)) continue;
    return { ...identity, rebaseBase: base };
  }
  return identity;
}

/** One task's checkout, held from `acquire` to `release`. */
interface Held {
  /** The checkout root — what `git worktree remove` is given. Not what the
   *  task runs in when `--cwd` named a subdirectory. */
  path: string;
  branch: string;
  /** The commit the branch started at. `release` compares against it to tell
   *  a task that did nothing from one that failed with work worth keeping. */
  baseSha: string;
  /** The configured ref a room re-resolves for its whole-branch diff. */
  baseRef?: string;
  /** True when the branch is a name the harness renamed into, proven by the
   *  branch's own reflog. Absent for a switch to a branch this run did not
   *  create, and for an ordinary acquired task. */
  renamed?: true;
  /** Copy-fallback notices from `acquire`, drained by `takeLinkNotices`. */
  linkNotices?: string[];
}

export interface Worktrees {
  /** Creates the worktree and its branch, and returns the path to run in —
   *  the checkout root, or the same subdirectory inside it that `cwd` named.
   *  Throws — naming the ref — if `baseRef` does not resolve to a commit. */
  acquire(taskId: string, baseRef?: string): Promise<string>;
  /** Commits and removes on success, keeps on failure, and rolls back a task
   *  that produced nothing at all. Safe to call for a task never acquired.
   *  When a crash already removed the checkout, finishes its untouched branch.
   *  Returns a warning to print when it kept a checkout or branch it meant to
   *  remove, and `null` when retention went as planned. */
  release(taskId: string, action: ReleaseAction): Promise<string | null>;
  /** The branch, base SHA and configured ref for an acquired task, or
   *  undefined when it never acquired a worktree. Runs use the first two. */
  info(
    taskId: string,
  ): { branch: string; baseSha: string; baseRef?: string } | undefined;
  /** The copy-fallback notices made for `taskId`'s checkout, drained by this
   *  call. Empty for an unknown task or one with no copies. */
  takeLinkNotices(taskId: string): string[];
  /** Follows a checkout the harness changed in place: a renamed branch, or a
   *  rebase that moved the commit its work starts from (`checkoutIdentity`).
   *  `release` and `info` read this record, so a room releases the branch the
   *  harness is really on. Runs do not call it; their old caution stands. */
  update(
    taskId: string,
    changes: { branch?: string; baseSha?: string; renamed?: boolean },
  ): void;
  /** Holds a checkout an earlier daemon acquired, as if this one had, so
   *  `release` can act on it (M6-7a: a room restored after a restart). It
   *  creates nothing. */
  adopt(
    taskId: string,
    info: {
      branch: string;
      baseSha: string;
      baseRef?: string;
      renamed?: boolean;
    },
  ): void;
}

/** Replaces `symlink` in one link call; a test seam for the Windows fallback. */
export type LinkSymlink = (
  source: string,
  target: string,
  type?: "file" | "junction",
) => void | Promise<void>;

export interface WorktreeSetupOptions {
  /**
   * Test seam: awaited once per worktree-admin git command, inside the
   * per-repository queue. The real race is one lost add in about 4,200
   * (measured 2026-10-10, #203), far too rare to trigger on demand, so
   * `core/tests/worktree.test.ts` holds here and asserts two commands never
   * overlap.
   */
  onWorktreeMutation?: () => void | Promise<void>;
  /** Project `linkPaths`, already through `core/config.ts`'s shape rules.
   *  Absent means no links. */
  linkPaths?: readonly string[];
  /** The caller already ran `validateWorktreeLinks` on `linkPaths`, so the
   *  preflight does not plan them again (#322). `acquire` still does. */
  linksChecked?: boolean;
  /** `false` skips the dirty-tree advisory and its `git status` (#322). A
   *  room never shows it; a run does. */
  advisory?: boolean;
  /** Test seam: awaited between the plan and the mirror, so a test can plant
   *  an entry the preflight could not see (#311). */
  onLinkPlan?: () => void | Promise<void>;
  /** Test seam: replaces the `symlink` call, so a test can force Windows'
   *  `EPERM` or `EACCES` on every system. */
  onLinkSymlink?: LinkSymlink;
}

export interface WorktreeSetup {
  /** `null` when the cwd cannot carry worktrees; `notice` says why. */
  worktrees: Worktrees | null;
  /** Containment-shaped, so `--quiet` never drops it (#13): it says isolation
   *  is absent. */
  notice?: string;
  /** Advisory, and `--quiet` drops it (#129): the operator's uncommitted work
   *  will not reach any task. Set only on the worktree path — in the
   *  shared-cwd fallback the tasks run *in* the dirty tree, so it would be a
   *  lie there. */
  advisory?: string;
  /** Which repository this run's supervisor state hangs off — the repository
   *  root whenever git reports one (including the no-commit fallback), or the
   *  requested cwd itself when there is no repository at all. The state
   *  itself lives at `stateDirFor(root)`, outside the repository since #129;
   *  this is the key, not the location. Returned because worktrees are not
   *  the only state kept there — M1b-7's stderr logs go beside them — and a
   *  caller that guessed `cwd` would split the directory in two whenever
   *  `--cwd` named a subdirectory. */
  root: string;
}

/** One configured path the worktree linker will make. */
interface LinkSource {
  /** The relative path as configured. */
  path: string;
  /** The absolute path in the main checkout. */
  source: string;
  /** `<repo>/.kapelle/config.json: "linkPaths[i]"`, for error messages. */
  where: string;
  /** Realpath of the main checkout, for entry containment (#311). */
  realRoot: string;
}

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** Resolve `path` and refuse it unless the result is the main checkout or
 *  inside it. `where` names the configured path or one of its entries. */
async function realPathInRoot(
  path: string,
  realRoot: string,
  where: string,
): Promise<string> {
  let realPath: string;
  try {
    realPath = await realpath(path);
  } catch (err) {
    throw new LinkPathError(`${where} cannot be resolved: ${messageOf(err)}.`);
  }
  if (!isPathInside(realRoot, realPath)) {
    throw new LinkPathError(
      `${where} resolves outside ${realRoot}, to ${realPath}.`,
    );
  }
  return realPath;
}

/**
 * Plan the configured links against the main checkout. `core/config.ts`
 * checks the list's shape; the answers that need git or the filesystem are
 * here: tracked, real-target containment, entry containment, and overlap. A
 * path that does not exist is skipped.
 */
async function planLinkSources(
  root: string,
  paths: readonly string[],
): Promise<LinkSource[]> {
  if (paths.length === 0) return [];
  const realRoot = await realpath(root);
  const configFile = join(root, STATE_DIR, "config.json");
  const plans: LinkSource[] = [];
  const seen: string[] = [];

  for (const [index, path] of paths.entries()) {
    const where = `${configFile}: "linkPaths[${index}]"`;
    checkLinkPath(path, where, seen);
    const plan = await planLinkSource(root, realRoot, path, where);
    if (plan) plans.push(plan);
  }
  return plans;
}

/** The shape rules `core/config.ts` already applies, repeated for this
 *  function's test seam: relative, inside the checkout, not `.git`, and no
 *  overlap with an earlier entry. */
function checkLinkPath(path: string, where: string, seen: string[]): void {
  const key = relativePathKey(path);
  // `..` stays refused under either separator on every system: this is a
  // conservative shape check, while overlap keys follow the path module.
  if (path === "" || isAbsolute(path) || path.split(/[\\/]+/).includes("..")) {
    throw new LinkPathError(
      `${where} must be a relative path inside the checkout; ` +
        `got ${JSON.stringify(path)}.`,
    );
  }
  // `relativePathKey` folds case only on Windows, so fold again here:
  // `.GIT` is git's directory on every system.
  if (key === "" || key.toLowerCase().split("/").includes(".git")) {
    throw new LinkPathError(
      `${where} must not name .git or anything inside it; got ` +
        `${JSON.stringify(path)}.`,
    );
  }
  for (const seenPath of seen) {
    if (relativePathsOverlap(path, seenPath)) {
      throw new LinkPathError(
        `${where} overlaps ${JSON.stringify(seenPath)}; ` +
          "each path must stand alone.",
      );
    }
  }
  seen.push(path);
}

/**
 * Read the top-level entries of a linked directory and refuse any symlink
 * that leaves the main checkout or does not resolve (#311). Called when the
 * links are planned and again just before they are made: a room lives for
 * days, and a link planted in between must not reach a new checkout.
 */
async function linkEntries(
  source: string,
  realRoot: string,
  where: string,
): Promise<string[]> {
  // The directory itself can be swapped for an outside symlink after the
  // plan. Recheck it here, then check each entry below.
  await realPathInRoot(source, realRoot, where);
  let names: string[];
  try {
    names = await readdir(source);
  } catch (err) {
    throw new LinkPathError(`${where} cannot be read: ${messageOf(err)}.`);
  }
  for (const name of names) {
    const entry = join(source, name);
    let entryStat: Stats;
    try {
      entryStat = await lstat(entry);
    } catch (err) {
      throw new LinkPathError(
        `${where} entry ${JSON.stringify(name)} cannot be read: ` +
          `${messageOf(err)}.`,
      );
    }
    if (!entryStat.isSymbolicLink()) continue;
    let realEntry: string;
    try {
      realEntry = await realpath(entry);
    } catch (err) {
      throw new LinkPathError(
        `${where} entry ${JSON.stringify(name)} cannot be resolved: ` +
          `${messageOf(err)}. Reinstall or remove the link, then try again.`,
      );
    }
    if (!isPathInside(realRoot, realEntry)) {
      throw new LinkPathError(
        `${where} entry ${JSON.stringify(name)} resolves outside ` +
          `${realRoot}, to ${realEntry}.`,
      );
    }
  }
  return names;
}

/** One path's git and filesystem checks, or `undefined` when it is missing. */
async function planLinkSource(
  root: string,
  realRoot: string,
  path: string,
  where: string,
): Promise<LinkSource | undefined> {
  // Tracked is a refusal even when the working copy is missing: the new
  // checkout would check the path out and collide with the link.
  const listed = await git(
    root,
    ["--literal-pathspecs", "ls-files", "-z", "--", path],
    GIT,
  );
  if (listed !== "") {
    throw new LinkPathError(
      `${where} is tracked by git; a new checkout would collide with it.`,
    );
  }

  const source = resolve(root, path);
  const sourceStat = await statOrMissing(source, where);
  if (sourceStat === undefined) return undefined;

  // `realpath` follows a symlink, so a listed path that points outside the
  // checkout is refused no matter how it is spelled. `linkEntries` starts
  // with that same check for a directory, so only a file needs it here.
  if (sourceStat.isDirectory()) await linkEntries(source, realRoot, where);
  else await realPathInRoot(source, realRoot, where);

  return { path, source, where, realRoot };
}

/** `stat`, with a missing path as the `undefined` the caller skips. */
async function statOrMissing(
  source: string,
  where: string,
): Promise<Stats | undefined> {
  try {
    return await stat(source);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new LinkPathError(`${where} cannot be read: ${messageOf(err)}.`);
  }
}

/** Check the configured links without creating anything. Request paths use
 *  it to answer `invalid_config` before a run or a room starts. */
export async function validateWorktreeLinks(
  root: string,
  paths: readonly string[],
): Promise<void> {
  await planLinkSources(root, paths);
}

/** The link type Windows needs, and whether the source is a folder so a
 *  refused file link can fall back to a copy while a folder cannot. */
async function linkType(source: string): Promise<{
  directory: boolean;
  type: "file" | "junction" | undefined;
}> {
  let directory = false;
  try {
    const sourceStat = await stat(source);
    directory = sourceStat.isDirectory();
  } catch {
    // A racy disappearance is left to the symlink call to report.
  }
  if (process.platform !== "win32") return { directory, type: undefined };
  return { directory, type: directory ? "junction" : "file" };
}

/** Notice for a file copied after its link was refused. Windows gets the
 *  Developer Mode advice; other systems get a neutral line. */
export function linkCopyNotice(
  relativePath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    return (
      `Windows refused a file link, so kapelle copied ${relativePath} into ` +
      "this worktree.\nTurn on Developer Mode (Settings → System → For " +
      "developers) to get links next time."
    );
  }
  return (
    `A file link could not be made for ${relativePath}, so kapelle copied it ` +
    "into this worktree."
  );
}

async function makeLink(
  source: string,
  target: string,
  relativePath: string,
  where: string,
  onLinkSymlink?: LinkSymlink,
): Promise<string | undefined> {
  const { directory, type } = await linkType(source);
  const link = onLinkSymlink ?? ((from, to, kind) => symlink(from, to, kind));
  try {
    await link(source, target, type);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (directory || (code !== "EPERM" && code !== "EACCES")) {
      throw new LinkPathError(
        `${where} cannot be linked at ${target}: ${messageOf(err)}.`,
      );
    }
    try {
      await copyFile(source, target, constants.COPYFILE_EXCL);
    } catch (copyErr) {
      throw new LinkPathError(
        `${where} cannot be linked at ${target}, and the copy failed: ` +
          `${messageOf(copyErr)}.`,
      );
    }
    return linkCopyNotice(relativePath);
  }
  return undefined;
}

/**
 * Make the planned links inside one fresh checkout. The last step of each
 * path is the point of the whole design: `git status` must show nothing for
 * it, or the link would later read as a task's work and could be committed.
 * Any link made before a refusal is removed again, so the caller's normal
 * rollback sees an untouched checkout. Returns one notice for each file
 * copied through the Windows fallback.
 */
async function applyLinkSources(
  checkout: string,
  plans: readonly LinkSource[],
  onLinkSymlink?: LinkSymlink,
): Promise<string[]> {
  const created: string[] = [];
  const notices: string[] = [];
  try {
    const realCheckout = await realpath(checkout);
    for (const plan of plans) {
      const target = resolve(checkout, plan.path);
      if (target === checkout || !isPathInside(checkout, target)) {
        throw new LinkPathError(
          `${plan.where} must stay inside the checkout; ` +
            `got ${JSON.stringify(plan.path)}.`,
        );
      }
      const targetPath = relative(checkout, target);

      const parent = dirname(target);
      const parentStat = await linkParent(parent, plan.where, realCheckout);
      if (!parentStat.isDirectory()) {
        throw new LinkPathError(
          `${plan.where} would be linked inside ${parent}, which is not a ` +
            "folder in the checkout.",
        );
      }

      // Read the kind again, not from the plan: a file can become a directory
      // between planning and mirroring. A stale "file" would then link the
      // whole directory and skip its entries' containment checks.
      const sourceStat = await statOrMissing(plan.source, plan.where);
      if (sourceStat === undefined) {
        throw new LinkPathError(
          `${plan.where} cannot be read after it was planned: it is missing ` +
            `or is a dangling symlink.`,
        );
      }
      if (sourceStat.isDirectory()) {
        const names = await linkEntries(plan.source, plan.realRoot, plan.where);
        try {
          await mkdir(target);
        } catch (err) {
          throw new LinkPathError(
            `${plan.where} cannot be made at ${target}: ${messageOf(err)}.`,
          );
        }
        created.push(target);
        for (const name of names) {
          const notice = await makeLink(
            join(plan.source, name),
            join(target, name),
            join(targetPath, name),
            plan.where,
            onLinkSymlink,
          );
          if (notice) notices.push(notice);
        }
      } else {
        // The file itself can be replaced after the plan. Resolve it again
        // immediately before making the link, so a late symlink cannot walk
        // the new checkout outside.
        await realPathInRoot(plan.source, plan.realRoot, plan.where);
        const notice = await makeLink(
          plan.source,
          target,
          targetPath,
          plan.where,
          onLinkSymlink,
        );
        created.push(target);
        if (notice) notices.push(notice);
      }

      const dirty = await git(
        checkout,
        [
          "--literal-pathspecs",
          "status",
          "--porcelain",
          "--untracked-files=all",
          "--",
          targetPath,
        ],
        GIT,
      );
      if (dirty !== "") {
        throw new LinkPathError(
          `${plan.where} is not ignored in a new checkout: git status ` +
            `reports ${JSON.stringify(dirty.split("\n")[0])}. Add an ignore ` +
            "rule that matches the link, or remove it from linkPaths.",
        );
      }
    }
  } catch (err) {
    for (const target of created.toReversed()) {
      await discardLink(target);
    }
    throw err;
  }
  return notices;
}

/** The target's parent must exist, be a real directory, and resolve inside
 *  the checkout; otherwise a nested link can follow a symlink out. */
async function linkParent(
  parent: string,
  where: string,
  realCheckout: string,
): Promise<Stats> {
  let parentStat: Stats;
  try {
    parentStat = await lstat(parent);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new LinkPathError(
        `${where} has no parent folder in the checkout: ${parent}.`,
      );
    }
    throw new LinkPathError(
      `${where} cannot read its parent ${parent}: ${messageOf(err)}.`,
    );
  }
  let realParent: string;
  try {
    realParent = await realpath(parent);
  } catch (err) {
    throw new LinkPathError(
      `${where} cannot resolve its parent ${parent}: ${messageOf(err)}.`,
    );
  }
  if (!isPathInside(realCheckout, realParent)) {
    throw new LinkPathError(
      `${where} would be linked through a parent outside the checkout: ` +
        `${parent}.`,
    );
  }
  return parentStat;
}

/** Rollback is best effort: the refusal that led here is the error to report. */
async function discardLink(target: string): Promise<void> {
  try {
    await rm(target, { recursive: true, force: true });
  } catch {
    // The original LinkPathError still says what was refused.
  }
}

/**
 * Preflight, then a handle for the run.
 *
 * Returns a fallback with a notice when the cwd cannot carry worktrees. Since
 * #129 it **throws for nothing a repository can be in**: state no longer
 * lands in the working tree, so there is nothing to ignore, and a dirty tree
 * is a notice rather than a refusal. `core/merge.ts` still refuses a dirty
 * path a task branch touched, which is the one moment dirtiness costs work.
 *
 * Every read or write of one repository's `.git/worktrees/` in the client
 * goes through the per-repository queue below — this file's `add` and
 * `remove`, `core/sweep.ts`'s admin commands, and `moveWorkspace`'s `repair`
 * — so tasks, rooms and the sweep cannot race each other (#203). `options`
 * carries the test seam for that queue, the project's `linkPaths`, and the
 * two checks a room skips: the link plan it already ran and the advisory it
 * never shows (#322).
 */
// One preflight: the ordered refusals are its contract, and the tests pin them.
// pi-lens-ignore: high-complexity, high-fan-out
export async function openWorktrees(
  cwd: string,
  runId: string,
  options: WorktreeSetupOptions = {},
): Promise<WorktreeSetup> {
  const { root, isRepo } = await stateDirRoot(cwd);
  if (!isRepo) {
    return {
      worktrees: null,
      root,
      notice:
        `${cwd} is not a git repository — every task runs in it directly, ` +
        `so tasks that touch the same files will collide.`,
    };
  }

  // An unborn HEAD is a repository with nothing to branch from. Same fallback
  // as no repository at all: `git worktree add` would fail per task, and one
  // notice up front beats N identical spawn failures.
  if (
    (await tryGitLine(root, ["rev-parse", "--verify", "HEAD"], GIT)) === null
  ) {
    return {
      worktrees: null,
      root,
      notice:
        `${root} has no commits yet — nothing to branch from, so every task ` +
        `runs in it directly and tasks that touch the same files will collide.`,
    };
  }

  // The project's links are checked once, before any task runs: a tracked
  // path or one that leaves the checkout refuses the whole setup, not the
  // first task that happens to acquire a worktree. `acquire` plans them again,
  // because a room lives for days and a path installed later must reach the
  // next participant.
  const linkPaths = options.linkPaths ?? [];
  if (!options.linksChecked) await planLinkSources(root, linkPaths);

  // A notice, never a refusal (#129). A supervisor whose whole point is to
  // work while the operator works cannot demand a clean tree first: that
  // forces a stash-or-temp-commit decision on changes the run never touches.
  // What is left is the surprise — a run branches off a commit — and one line
  // closes that. The count and the base, not the list: someone working
  // alongside a run has a long list and does not need it read back.
  //
  // `core/merge.ts` keeps the refusal that matters, per file, at the one
  // moment a dirty tree can actually cost work.
  const dirty =
    options.advisory === false ? 0 : (await changedPaths(root)).length;
  const advisory =
    dirty === 0
      ? undefined
      : `${dirty} uncommitted ${dirty === 1 ? "file" : "files"} in ${root} ` +
        `will not reach any task — tasks branch from HEAD ` +
        `(${await gitLine(root, ["rev-parse", "--short", "HEAD"], GIT)}).`;

  // Where `cwd` sits inside the repository, so each task's checkout can be
  // entered at the same place. Empty for a run started at the repo root, which
  // is every run today — `join(path, "")` is `path`.
  //
  // **Both sides are real paths before they are subtracted** (#85). `git
  // rev-parse --show-toplevel` resolves symlinks; `--cwd` is whatever string
  // was typed. Subtracting a real root from a symlinked cwd yields a prefix
  // full of `..`, and measured 2026-09-07 that walked one task into *another
  // task's checkout* — the collision worktrees exist to prevent, with the
  // escaping task's own branch left empty. `process.cwd()` is already real, so
  // this only ever changes an explicit `--cwd`.
  const prefix = relative(realPathSyncOnDisk(root), realPathSyncOnDisk(cwd));

  const held = new Map<string, Held>();
  const queueKey = await mutationKey(root);

  // Every mutation below runs through the repository's queue; the optional
  // hook is the test seam for `core/tests/worktree.test.ts`, not behaviour.
  const mutateWorktrees = <T>(work: () => Promise<T>): Promise<T> =>
    serializeWorktreeMutation(queueKey, async () => {
      await options.onWorktreeMutation?.();
      return work();
    });

  return {
    root,
    advisory,
    worktrees: {
      async acquire(taskId, baseRef = "HEAD") {
        const branch = branchName(runId, taskId);
        // Resolved to a sha, and the worktree created from the sha: a branch
        // used as a base could move between two tasks of the same run, which
        // would silently give them different starting points.
        const baseSha = await tryGitLine(
          root,
          ["rev-parse", "--verify", `${baseRef}^{commit}`],
          GIT,
        );
        if (baseSha === null) {
          throw new BadBase(
            `base ref ${JSON.stringify(baseRef)} does not resolve to a commit ` +
              `in ${root}.`,
          );
        }

        // A room re-resolves a ref for diffs, in the participant checkout.
        // Keep its full name so HEAD means the repository's branch. Detached
        // HEAD prints HEAD; a revision such as HEAD~1 prints nothing. Both
        // stay pinned to the SHA above.
        const symbolic = await tryGitLine(
          root,
          ["rev-parse", "--verify", "--symbolic-full-name", baseRef],
          GIT,
        );
        const configuredRef =
          symbolic && symbolic !== "HEAD" ? symbolic : baseSha;

        const path = join(stateDirFor(root), "wt", runId, taskId);
        const tooLong = longCheckoutRefusal(join(path, prefix));
        if (tooLong) throw new BadBase(tooLong);
        await mutateWorktrees(() =>
          git(root, ["worktree", "add", "-b", branch, path, baseSha], GIT),
        );
        const heldTask: Held = {
          path,
          branch,
          baseSha,
          baseRef: configuredRef,
        };
        held.set(taskId, heldTask);

        // **The workspace root keeps its shape.** `--cwd packages/app` in a
        // monorepo asks for that subtree and nothing else, and `#guardPath`
        // bounds this client's file service to whatever it is handed. Returning
        // the checkout root would quietly widen that to the whole repository —
        // a safety boundary moved by an implementation detail of where a
        // worktree happens to live (measured 2026-09-07, #85).
        const inside = join(path, prefix);

        // Defence in depth on a boundary that has already broken once. The
        // `realpath` pair above is what makes `prefix` relative and keeps it
        // so; this says out loud that nothing may leave the checkout, and
        // fails the task rather than the run if it ever does. No input reaches
        // it today — that is the point, not an oversight.
        if (!isPathInside(path, resolve(inside))) {
          throw new Error(
            `refusing to run ${taskId} at ${inside}: it is outside the ` +
              `worktree ${path}. The workspace root must sit inside the ` +
              `task's own checkout.`,
          );
        }

        if (!existsSync(inside)) {
          // Worded for runs and rooms alike: a room client reads it too.
          throw new BadBase(
            `the folder ${prefix} is not in ${baseRef}, so a checkout of that ` +
              "commit has no such folder to work in. Commit the folder, or " +
              "start from a commit that has it.",
          );
        }
        const plans = await planLinkSources(root, linkPaths);
        await options.onLinkPlan?.();
        const notices = await applyLinkSources(
          path,
          plans,
          options.onLinkSymlink,
        );
        if (notices.length) heldTask.linkNotices = notices;
        return inside;
      },

      info(taskId) {
        // Deliberately the declared shape, never the `Held` record: callers
        // spread what they get, and `Held.path` is the checkout root — not the
        // workspace `acquire` returned when `--cwd` named a subdirectory.
        const task = held.get(taskId);
        return (
          task && {
            branch: task.branch,
            baseSha: task.baseSha,
            ...(task.baseRef && { baseRef: task.baseRef }),
          }
        );
      },

      takeLinkNotices(taskId) {
        const task = held.get(taskId);
        if (!task?.linkNotices) return [];
        const notices = task.linkNotices;
        task.linkNotices = undefined;
        return notices;
      },

      update(taskId, changes) {
        const task = held.get(taskId);
        // No checkout, no record: `info` must stay `undefined` for a task that
        // never acquired one.
        if (!task) return;
        if (changes.branch !== undefined) {
          task.branch = changes.branch;
          // A rename is proven by the reflog; anything else means the
          // checkout switched to a branch this run did not create.
          task.renamed = changes.renamed === true ? true : undefined;
        }
        if (changes.baseSha !== undefined) task.baseSha = changes.baseSha;
      },

      adopt(taskId, { branch, baseSha, baseRef, renamed }) {
        const path = join(stateDirFor(root), "wt", runId, taskId);
        held.set(taskId, {
          path,
          branch,
          baseSha,
          ...(baseRef && { baseRef }),
          ...(renamed === true && { renamed: true }),
        });
      },

      async release(taskId, action) {
        const task = held.get(taskId);
        if (!task) return null;
        held.delete(taskId);

        // **Retention assumes the checkout is still on the task branch, and
        // says so out loud rather than assuming silently.** An agent that runs
        // `git checkout -b` in its own worktree moves HEAD, and every line
        // below would then act on the wrong ref: the commit lands elsewhere
        // (or dangles, on a detached HEAD), the forced removal takes the
        // checkout away, and the branch this run advertises stays at its base
        // ref — so M1c-3 would merge nothing and call it a success (measured
        // 2026-09-07, #85). Keeping the checkout is the only safe answer: the
        // work is on disk, and a person can see where it went.
        //
        // `update` may track a name the harness renamed into (a room does).
        // That name is ours only when the branch's own reflog proved the
        // rename from the name we held; a switch to a branch this run did
        // not create clears the flag, so that name is never deleted.
        const original = branchName(runId, taskId);
        const ours = task.branch === original || task.renamed === true;
        // A crash can land between `worktree remove` and `branch -D`: the
        // checkout is gone and only its branch is left. Finish that remove
        // when the branch is still ours and at its base. A branch that moved
        // may hold committed work, so it is kept and named. Only `keep`
        // deletes: a `commit` keeps a branch at its base (#19), and with no
        // checkout there is nothing to commit.
        if (!existsSync(task.path)) {
          const head = await tryGitLine(
            root,
            ["rev-parse", "--verify", `refs/heads/${task.branch}`],
            GIT,
          );
          if (head === null) return null;
          if (!ours) {
            return (
              `left branch ${task.branch}: its checkout is gone and the ` +
              `branch is not one ${runId} created. Nothing was removed.`
            );
          }
          if (action === "commit") {
            return (
              `left branch ${task.branch}: its checkout is gone, so nothing ` +
              "was committed. Nothing was removed."
            );
          }
          if (head !== task.baseSha) {
            return (
              `left branch ${task.branch}: its checkout is gone and the ` +
              "branch is past its base, so it may hold work. Nothing was " +
              "removed."
            );
          }
          await mutateWorktrees(() =>
            git(root, ["branch", "-D", task.branch], GIT),
          );
          return null;
        }
        const on = await tryGitLine(
          task.path,
          ["symbolic-ref", "--quiet", "--short", "HEAD"],
          GIT,
        );
        if (on !== task.branch || !ours) {
          return (
            `left its worktree at ${task.path}: it is on ` +
            `${on === null ? "a detached HEAD" : `branch ${on}`}, not ` +
            `${ours ? task.branch : original}, so committing there would put ` +
            `the work on a ref this run does not track. Nothing was committed ` +
            `or removed.`
          );
        }

        const dirty = (await changedPaths(task.path)).length > 0;
        const head = await gitLine(task.path, ["rev-parse", "HEAD"], GIT);
        const untouched = !dirty && head === task.baseSha;

        // Nothing was produced, so there is nothing to inspect. The branch
        // decision still keys on the action: a committing task with an empty
        // diff leaves its branch at the base ref (#19), while a task that
        // failed before it wrote anything is the rollback half of the
        // transactional spawn — no worktree and no branch.
        if (untouched) {
          await mutateWorktrees(() => removeWorktree(root, task.path));
          if (action === "keep") {
            // `branch -D` reads every checkout to refuse a branch in use, so
            // a concurrent `worktree add` can hand it a half-written entry.
            await mutateWorktrees(() =>
              git(root, ["branch", "-D", task.branch], GIT),
            );
          }
          return null;
        }

        if (action === "keep") return null;

        // The commit is what makes "remove the worktree, keep the branch"
        // coherent: without it, removal either refuses on the dirty tree or
        // throws the work away, and M1c-3 would later merge a branch sitting
        // at its own base ref.
        if (dirty) {
          await git(task.path, ["add", "-A"], GIT);
          await git(
            task.path,
            ["commit", "--no-verify", "-m", `kapelle: ${taskId} (${runId})`],
            GIT,
          );
        }
        await mutateWorktrees(() => removeWorktree(root, task.path));
        return null;
      },
    },
  };
}

/** `--force` because `git worktree remove` refuses while *ignored* files are
 *  present — a `node_modules/` the task installed would block every removal.
 *  Tracked work is committed before this runs; what --force discards is by
 *  definition what the repository was told not to keep.
 *
 *  Callers must hold the repository's mutation queue — `mutateWorktrees` in
 *  `openWorktrees` — because `remove` races a concurrent `add` on the shared
 *  `.git/worktrees/` directory (#203). */
async function removeWorktree(root: string, path: string): Promise<void> {
  await git(root, ["worktree", "remove", "--force", path], GIT);
  await removeLeftovers(path);
}

/**
 * What `git worktree remove` left of a checkout it no longer lists. git for
 * Windows keeps a `linkPaths` junction and the folders above it, and exits 0
 * (#658). A link is removed, never entered, so the main checkout's files it
 * points at stay. Elsewhere git leaves nothing, and this does nothing.
 *
 * It is a walk, not `rm` with `recursive`, so the rule "never enter a link"
 * is in this code and does not rest on what Node's `rm` does with a
 * junction. A missing path is the only error treated as nothing. Any other
 * error is thrown, and its message says the folder is left: git no longer
 * lists the checkout, so no later sweep finds it.
 */
export async function removeLeftovers(path: string): Promise<void> {
  try {
    await removeTree(path);
  } catch (err) {
    if (err instanceof Error) {
      err.message =
        `git removed the worktree, but its folder is left at ${path}, and ` +
        `no later sweep finds it; remove it by hand: ${err.message}`;
    }
    throw err;
  }
}

async function removeTree(path: string): Promise<void> {
  const entry = await lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return undefined;
    throw err;
  });
  if (entry === undefined) return;
  // Node reads a Windows junction as a symlink, and `unlink` removes it.
  if (!entry.isDirectory()) return unlink(path);
  for (const name of await readdir(path)) {
    await removeTree(join(path, name));
  }
  await rmdir(path);
}

/**
 * Carry a repository's workspace to where the repository now is (#129).
 *
 * `stateDirFor` keys on the path, so renaming or moving a repository strands
 * its workspace — with, very possibly, the only copy of a failed task's work
 * in it. This is the repair `core/sweep.ts`'s stranded notice names.
 *
 * **One command, because the two halves must not be separable.** `rename`
 * alone is not the fix: measured 2026-09-20, git keeps the old absolute path
 * on both sides of a worktree link, so after the move `git worktree list`
 * reports the checkout at its old path and marks it `prunable` — and the next
 * `git worktree prune` deletes the work. `git worktree repair` rewrites both
 * sides. An operator who moved the workspace by hand and not the repair would
 * be left in exactly the shape that loses the work they moved, which is why
 * no recipe is printed.
 *
 * Refuses rather than guesses: a destination that is not a repository, a
 * source with no workspace, and a destination that already has one. The last
 * matters most — merging two workspaces would put two repositories' run
 * records in one directory.
 *
 * **Same device, because both paths come from `stateDirFor`.** Both are under
 * `stateDir()/repos`, so `rename` never crosses a filesystem (`EXDEV`).
 *
 * Returns the new workspace path.
 */
export async function moveWorkspace(
  fromRepo: string,
  toRepo: string,
): Promise<string> {
  const { root: to, isRepo } = await stateDirRoot(toRepo);
  if (!isRepo) {
    throw new Error(
      `${toRepo} is not a git repository, so it has no workspace to move to.`,
    );
  }

  const from = stateDirFor(fromRepo);
  if (!existsSync(from)) {
    throw new Error(`${fromRepo} has no kapelle workspace at ${from}.`);
  }

  const target = stateDirFor(to);
  if (target === from) return from;
  if (existsSync(target)) {
    throw new Error(
      `${to} already has a workspace at ${target}. Moving ${from} onto it ` +
        `would put two repositories' worktrees and run records in one ` +
        `directory. Move or remove one of them first.`,
    );
  }

  await rename(from, target);

  // Every checkout at once: `repair` takes the *new* paths and fixes the link
  // from both ends. A path that is no longer a checkout is reported and
  // skipped by git itself, so a workspace holding debris still repairs the
  // rest — which is the case this exists for.
  const checkouts: string[] = [];
  const wt = join(target, "wt");
  if (existsSync(wt)) {
    for (const runId of readdirSync(wt)) {
      for (const taskId of readdirSync(join(wt, runId))) {
        checkouts.push(join(wt, runId, taskId));
      }
    }
  }
  if (checkouts.length > 0) {
    await serializeWorktreeMutation(await mutationKey(to), () =>
      git(to, ["worktree", "repair", ...checkouts], GIT),
    );
  }

  return target;
}
