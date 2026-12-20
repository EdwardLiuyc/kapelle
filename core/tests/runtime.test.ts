/**
 * `stateDirFor` — issue #129.
 *
 * Supervisor state used to live at `<repo>/.kapelle/`, which cost every
 * repository a `.gitignore` edit before its first run. It now hangs off the
 * state directory instead, keyed on the repository's path.
 *
 * Three properties are worth proving and none of them is visible in the
 * `join` call. The folder is **readable**, because the operator reads a failed
 * task's checkout by eye. It is **unique**, because `~/src/api` and
 * `~/work/api` are both called `api` and sharing a folder would put one run's
 * worktrees in the other's sweep. And it is **stable for a path that no longer
 * exists**, because that is exactly the case `core/sweep.ts` has to report on:
 * a repository the operator moved or deleted.
 */

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { unixOnly, windowsOnly } from "../../integration/helpers.ts";
import {
  realPathSyncOnDisk,
  runtimeDir,
  stateDir,
  stateDirFor,
} from "../runtime.ts";

/** A private `XDG_STATE_HOME`, so a test never meets the developer's own. */
function withStateHome<T>(fn: (home: string) => T): T {
  // The resolver the code uses: on Windows it drops an 8.3 name.
  const home = realPathSyncOnDisk(
    mkdtempSync(join(tmpdir(), "kapelle-state-")),
  );
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = home;
  try {
    return fn(home);
  } finally {
    if (before === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = before;
  }
}

test("a repository's state dir is named for the repository, under repos/", () => {
  withStateHome((home) => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "myproject-")));
    const dir = stateDirFor(repo);

    assert.equal(dirname(dir), join(home, "kapelle", "repos"));
    assert.ok(
      basename(dir).startsWith(`${basename(repo)}-`),
      `${basename(dir)} should be named for ${basename(repo)}`,
    );
  });
});

test("two repositories with the same folder name do not collide", () => {
  withStateHome(() => {
    const parentA = mkdtempSync(join(tmpdir(), "kapelle-a-"));
    const parentB = mkdtempSync(join(tmpdir(), "kapelle-b-"));
    const a = stateDirFor(join(parentA, "api"));
    const b = stateDirFor(join(parentB, "api"));

    assert.notEqual(a, b);
    assert.equal(basename(a).split("-")[0], "api");
    assert.equal(basename(b).split("-")[0], "api");
  });
});

test("the same repository always resolves to the same state dir", () => {
  withStateHome(() => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "stable-")));
    assert.equal(stateDirFor(repo), stateDirFor(repo));
  });
});

test("a repository that no longer exists still resolves — sweep reports on it", () => {
  withStateHome(() => {
    // The path is never created. `core/sweep.ts` asks for the state dir of a
    // `repos.json` entry whose repository the operator has moved or deleted,
    // and a throw there would refuse the boot over debris.
    const gone = join(realpathSync(tmpdir()), "kapelle-deleted-repo");
    assert.equal(stateDirFor(gone), stateDirFor(gone));
    assert.equal(basename(stateDirFor(gone)).split("-")[0], "kapelle");
  });
});

/**
 * A symlinked `XDG_STATE_HOME` base must resolve to the same directory as its
 * realpath, canonically spelled — otherwise `git worktree list --porcelain`
 * (which reports symlink-resolved paths) and `stateDirFor`'s own `<wt>` root
 * disagree, and `core/sweep.ts`'s `managedWorktrees()` treats every managed
 * checkout as unrelated (`relative()` returns `..`). This reproduces the
 * macOS shape without depending on `tmpdir()` being a symlink itself.
 */
test("stateDirFor is canonical even when XDG_STATE_HOME is a symlink", {
  skip: unixOnly("a symlink"),
}, () => {
  // The link lives in its own mkdtemp, so a killed run can never leave a
  // stale path that makes `symlinkSync` throw EEXIST.
  const holder = mkdtempSync(join(realpathSync(tmpdir()), "kapelle-links-"));
  const real = join(holder, "real");
  const link = join(holder, "link");
  mkdirSync(real, { recursive: true, mode: 0o700 });
  symlinkSync(real, link);
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = link;
  let repo: string | undefined;
  try {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "linked-repo-")));
    const dir = stateDirFor(repo);
    assert.equal(
      dirname(dirname(dir)),
      join(real, "kapelle"),
      "the state dir must sit under the symlink's realpath, not its own spelling",
    );
    assert.ok(
      !dir.startsWith(link),
      "the returned path should not use the unresolved symlink spelling",
    );
  } finally {
    if (before === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = before;
    if (repo !== undefined) rmSync(repo, { recursive: true, force: true });
    rmSync(holder, { recursive: true, force: true });
  }
});

/**
 * A `resolve(root)` keying (rather than `realpathSync(root)`) would give a
 * symlinked repository path and its realpath two different state dirs —
 * splitting one repository's worktrees across two folders.
 */
test("a symlinked repository path resolves to the same state dir as its realpath", {
  skip: unixOnly("a symlink"),
}, () => {
  withStateHome(() => {
    // Its own mkdtemp, like the test above: a pid-named link in the shared
    // temp dir throws EEXIST once a killed run leaves one behind and the pid
    // comes round again — and `symlinkSync` sits before the `try`, so that
    // throw would leak the directory too.
    const holder = mkdtempSync(join(realpathSync(tmpdir()), "kapelle-links-"));
    try {
      const real = join(holder, "repo");
      const link = join(holder, "link");
      mkdirSync(real, { recursive: true });
      symlinkSync(real, link);
      assert.equal(stateDirFor(link), stateDirFor(realpathSync(link)));
    } finally {
      rmSync(holder, { recursive: true, force: true });
    }
  });
});

/** Runs `fn` with `env` set, then puts every variable back. */
function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const before = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  const put = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  put(env);
  try {
    return fn();
  } finally {
    put(before);
  }
}

/** A new, empty `LOCALAPPDATA`: a user profile with no `kapelle` folder. */
function freshLocal(t: { after(fn: () => void): void }): string {
  const local = realpathSync(mkdtempSync(join(tmpdir(), "kapelle-local-")));
  t.after(() => rmSync(local, { recursive: true, force: true }));
  return local;
}

/**
 * The Windows branch runs on every system as `runtimeDir("win32")`. On Linux
 * and macOS `ours` also checks the owner and the mode, so a refusal reads "a
 * directory owned by you"; on Windows it reads "a real folder, not a link".
 */
const refusal = /must be a (real folder, not a link|directory owned by you)/;

test("the Windows runtime folder is %LOCALAPPDATA%\\kapelle\\run, made fresh", (t) => {
  const local = freshLocal(t);
  withEnv({ XDG_RUNTIME_DIR: undefined, LOCALAPPDATA: local }, () => {
    assert.equal(runtimeDir("win32"), join(local, "kapelle", "run"));
    assert.equal(runtimeDir("win32"), join(local, "kapelle", "run"));
    if (process.platform === "win32") {
      assert.equal(runtimeDir(), join(local, "kapelle", "run"));
    }
  });
});

test("an empty or relative LOCALAPPDATA falls back to the profile", (t) => {
  const home = freshLocal(t);
  for (const value of ["", "relative"]) {
    // `homedir()` reads USERPROFILE on Windows and HOME elsewhere.
    const env = { LOCALAPPDATA: value, USERPROFILE: home, HOME: home };
    withEnv({ XDG_RUNTIME_DIR: undefined, ...env }, () => {
      assert.equal(
        runtimeDir("win32"),
        join(home, "AppData", "Local", "kapelle", "run"),
      );
    });
  }
});

test("the Windows branch refuses a link, a dangling link or a file at kapelle or at run", (t) => {
  for (const level of [["kapelle"], ["kapelle", "run"]]) {
    for (const plant of ["link", "dangling link", "file"]) {
      const local = freshLocal(t);
      const at = join(local, ...level);
      const target = join(local, "elsewhere");
      if (plant === "link") mkdirSync(target);
      mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
      if (plant === "file") writeFileSync(at, "");
      else symlinkSync(target, at, "junction");
      withEnv({ XDG_RUNTIME_DIR: undefined, LOCALAPPDATA: local }, () => {
        assert.throws(() => runtimeDir("win32"), refusal, `${plant} at ${at}`);
      });
      const through = plant === "link" ? readdirSync(target) : [];
      assert.deepEqual(through, [], "nothing is made through a link");
      if (plant === "dangling link") assert.ok(!existsSync(target));
    }
  }
});

test("on Windows, a drive-less XDG_RUNTIME_DIR, XDG_STATE_HOME or LOCALAPPDATA is refused", {
  skip: windowsOnly(),
}, () => {
  withEnv({ XDG_RUNTIME_DIR: "/c/Users/me/run" }, () => {
    assert.throws(runtimeDir, /^Error: XDG_RUNTIME_DIR must/);
  });
  withEnv({ XDG_STATE_HOME: "/c/Users/me/state" }, () => {
    assert.throws(stateDir, /^Error: XDG_STATE_HOME must/);
  });
  // Read raw, `/c/Users/me/local` would name a folder on the current drive,
  // and the runtime folder would be made there with no message.
  const local = {
    XDG_RUNTIME_DIR: undefined,
    LOCALAPPDATA: "/c/Users/me/local",
  };
  withEnv(local, () => {
    assert.throws(runtimeDir, /^Error: LOCALAPPDATA must/);
  });
});
