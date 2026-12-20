/**
 * The daemon's user-level files.
 *
 * Two directories, because they answer to different lifetimes. The **runtime**
 * directory holds what is only true while a daemon is up — `daemon.json`,
 * its `.identity` sidecar and `children.json`. Linux wipes it at logout.
 * Windows does not: there it is `%LOCALAPPDATA%\kapelle\run`, which stays
 * after a logout and a restart, so an old record can be left in it. The
 * **state** directory holds what must outlive that: `repos.json`, the list of
 * repositories added with `POST /repos` (M2-6, #36), and the auto-started
 * daemon's log (M9-2).
 *
 * Its own file because the entry points need the one definition:
 * `daemon/main.ts` writes the token there, and `cli.ts` reads it back for
 * `kapelle daemon add`, bare `kapelle` and `kapelle daemon stop` (M2-4, #34;
 * M9-2). `daemon.ts` cannot be imported for it — importing it starts a
 * daemon.
 *
 * **Windows path spelling (M13-7a).** `stateDir` and `stateDirFor` resolve
 * paths through `realPathSyncOnDisk`, which uses `realpathSync.native` on
 * Windows, so an 8.3 name and the long name of one folder name one state
 * folder. Resolving `XDG_STATE_HOME` also follows a mapped or substituted
 * drive to its real target, which is the folder the state lands in.
 */

import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { replaceFileSync } from "../shared/files.ts";
import { envFolder, notOwned } from "../shared/folders.ts";

/** The disk's own spelling of a real path. Plain `realpathSync` keeps an 8.3
 *  name as typed on Windows. */
export const realPathSyncOnDisk =
  process.platform === "win32" ? realpathSync.native : realpathSync;

/**
 * `$XDG_RUNTIME_DIR/kapelle`, or a per-user directory under the system temp
 * dir where that is unset (macOS). Either way it must be ours and closed to
 * everyone else: in a shared `/tmp`, another account could create the
 * directory first, and whoever owns it can read or replace the token.
 *
 * Unset means **empty or relative**, the same rule `stateDir` follows. A
 * relative value would put the token under whatever directory the daemon
 * started in — a repository, for `kapelle daemon start`, where a checkout
 * could commit it.
 *
 * On Windows the unset case is `%LOCALAPPDATA%\kapelle\run` (D2), not the
 * temp dir: cleanup tools can delete files there at any time, and a lost
 * `daemon.json` makes the daemon stop itself. An empty or relative
 * `LOCALAPPDATA` means `%USERPROFILE%\AppData\Local`; one with no drive
 * letter is refused, like an `XDG_*` value. `kapelle` is made and checked
 * before `run`, so a link at either one is refused before anything is
 * written through it. `platform` lets a test run the Windows branch anywhere.
 */
export function runtimeDir(platform = process.platform): string {
  const base = envFolder(process.env, "XDG_RUNTIME_DIR");
  if (base === undefined && platform === "win32") {
    const local =
      envFolder(process.env, "LOCALAPPDATA") ??
      join(homedir(), "AppData", "Local");
    const kapelle = made(join(local, "kapelle"));
    return made(join(kapelle, "run"));
  }
  const dir =
    base !== undefined
      ? join(base, "kapelle")
      : join(tmpdir(), `kapelle-${userInfo().uid}`);
  try {
    // Never create an absolute base: logind may mount its real tmpfs there
    // later, hiding this daemon's record while the process keeps its port.
    mkdirSync(dir, { recursive: base === undefined, mode: 0o700 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (base !== undefined && (code === "ENOENT" || code === "ENOTDIR")) {
      throw new Error(
        `XDG_RUNTIME_DIR must name an existing directory: ${base}`,
      );
    }
    if (code !== "EEXIST") throw err;
  }
  return ours(dir);
}

/**
 * `dir`, made if missing, then checked. When the `mkdir` fails but something is
 * at `dir`, `ours` judges it, so a file or a dangling link gets its refusal and
 * not Node's error: `EEXIST` for a file, and `ENOENT` on Linux for a dangling
 * link, which a recursive `mkdir` follows.
 */
function made(dir: string): string {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    if (!lstatSync(dir, { throwIfNoEntry: false })) throw err;
  }
  return ours(dir);
}

/**
 * `dir`, once it is ours and closed to everyone else.
 *
 * `lstat`, so a symlink planted where the directory should be is refused
 * rather than followed. Both directories take it: one holds the token, the
 * other holds the list of repositories the daemon will run harnesses in, and
 * neither is something to inherit from whoever got there first. On Windows
 * only the "a real folder, not a link" half applies (`shared/folders.ts`).
 */
function ours(dir: string): string {
  const st = lstatSync(dir);
  const mode = st.mode & 0o777;
  const refused = notOwned(dir, st, {
    kind: "folder",
    unix: {
      mode: (m) => (m & 0o077) === 0,
      refusal:
        `${dir} must be a directory owned by you with mode 0700; it is ` +
        `owned by uid ${st.uid} with mode ${mode.toString(8)}. Fix or remove ` +
        `it, then try again.`,
    },
  });
  if (refused) throw new Error(refused);
  return dir;
}

/**
 * `$XDG_STATE_HOME/kapelle`, or `~/.local/state/kapelle` where that is unset.
 *
 * **Not `runtimeDir()`** (decided 2026-09-16, #36). On Linux that resolves to
 * `/run/user/<uid>`, a tmpfs cleared at logout, so a repository list kept
 * there would survive a daemon restart and not a reboot — and a list that is
 * sometimes there is worse than one that never was.
 *
 * Guarded exactly as `runtimeDir` is. The default sits under `$HOME` and is
 * not the shared place `tmpdir()` is, but `XDG_STATE_HOME` can name anywhere,
 * and this file decides which folders the daemon will start harnesses in —
 * a list worth no less care than the token beside it.
 *
 * Exported for the auto-started daemon's log (M9-2). Everything else in the
 * folder goes through `stateDirFor` or the repository list here.
 */
export function stateDir(): string {
  // XDG says an empty or relative value means unset, and `runtimeDir` already
  // treats an empty base the same way. A `""` base here would otherwise
  // resolve to the relative `./kapelle`, putting the list in whatever
  // directory the daemon happened to start in.
  const base =
    envFolder(process.env, "XDG_STATE_HOME") ??
    join(homedir(), ".local", "state");
  const dir = join(base, "kapelle");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Canonicalize `base`, not `dir`: `dir` is the thing `ours` is about to
  // guard, and following symlinks before that guard runs would let a symlink
  // planted at `<base>/kapelle` point the guard at a directory it did not
  // check. `git worktree list --porcelain` reports symlink-resolved paths
  // (macOS: `tmpdir()` is `/var`, realpath is `/private/var`), so a spelling
  // that disagreed with that would make every managed checkout look unrelated
  // to `core/sweep.ts`'s `managedWorktrees()` and go unreconciled. On Windows
  // the native resolver also follows a mapped or substituted drive to its
  // real target, so the state folder and git's worktree paths agree.
  return ours(join(realPathSyncOnDisk(base), "kapelle"));
}

/** Where the repository list lives. */
function reposFile(): string {
  return join(stateDir(), "repos.json");
}

/**
 * Where one repository's supervisor state lives (issue #129).
 *
 * `<stateDir()>/repos/<name>-<hash>` — worktrees, run records, event logs and
 * stderr logs. It used to be `<repo>/.kapelle/`, which cost every repository a
 * `.gitignore` edit and two refusals before its first run
 * (`core/worktree.ts`), for state that belongs to this machine and to no
 * repository. Only `<repo>/.kapelle/config.json` stays behind, and that one is
 * a file the operator writes on purpose and may commit.
 *
 * **Both halves of the name earn their place.** The basename is for the
 * operator, who reads a failed task's checkout by eye; the digest is because
 * `~/src/api` and `~/work/api` are both `api`, and one folder for both would
 * put one repository's worktrees into the other's sweep.
 *
 * **Eight hex characters, not the whole digest**, because the operator reads
 * this folder name and a 64-character tail would bury the part that is for
 * them. It is a 32-bit space: one operator with a thousand repositories has
 * about a 1-in-10,000 chance of a collision, and the cost of one is confusion
 * rather than loss — two repositories would share a `runs/` and a `wt/`, but
 * `managedWorktrees` reads `git worktree list` **per repository**, so neither
 * one's sweep can ever see the other's checkouts. Widen it if a shared cache
 * of repositories ever hangs off this function; a person's laptop does not
 * need it.
 *
 * **Keyed on the path, so a moved or renamed repository strands its
 * workspace** (decided 2026-09-20, #129). A marker file inside `.git/` would
 * survive the move, and was judged more machinery than the problem is worth.
 * `core/sweep.ts` reports a stranded workspace instead of guessing, because a
 * path that is gone reads the same whether the operator renamed the
 * repository or deleted it, and those want opposite answers.
 *
 * Never throws for a path that does not exist, for that same reason: the sweep
 * asks about repositories that are gone, and a throw there would refuse a boot
 * over debris. `realpath` first so a symlinked `--cwd` and the real path agree
 * — `git rev-parse --show-toplevel` already resolves, and subtracting one from
 * the other is what #85 measured going wrong elsewhere.
 *
 * Does throw, though, through `stateDir()`: that call creates the state
 * directory and guards it with `ours` (yours and `0700` on Linux and macOS,
 * a real folder on Windows), so a wrong state directory is a refusal here,
 * not a silent pass-through.
 */
export function stateDirFor(root: string): string {
  let real: string;
  try {
    real = realPathSyncOnDisk(root);
  } catch {
    real = resolve(root);
  }
  const hash = createHash("sha256").update(real).digest("hex").slice(0, 8);
  return join(stateDir(), "repos", `${basename(real)}-${hash}`);
}

/**
 * Every repository added to the daemon (M2-6, #36).
 *
 * A missing, unreadable or malformed file reads as an empty list rather than
 * throwing: that is the state before the first `POST /repos`, and a daemon
 * that refuses to boot over it would be unreachable by the very request that
 * fixes it. Entries are re-checked on use, so a repository that has since
 * moved is refused then, not here.
 *
 * Entries are canonical realpaths — `daemon/routes/repos.ts` realpaths at
 * `POST /repos`, matching what `stateDirFor` keys on — because a path that is
 * gone cannot be re-resolved to check it against anything else.
 */
export function readRepos(): string[] {
  // Outside the `try`, so the directory guard is never swallowed: a state
  // directory somebody else owns is a refusal to start, the same answer the
  // runtime directory gives, and not an empty list that looks like a fresh
  // install.
  const path = reposFile();
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

/** Replace the list, atomically — a half-written one reads as empty. */
export function writeRepos(repos: readonly string[]): void {
  const path = reposFile();
  const tmp = `${path}.tmp`;
  // The tmp+rename below is the atomic write; the repo has no JSON-store seam.
  // pi-lens-ignore: no-raw-json-store-write
  writeFileSync(tmp, `${JSON.stringify([...repos], null, 2)}\n`, {
    mode: 0o600,
  });
  replaceFileSync(tmp, path);
}
