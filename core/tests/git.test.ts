import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  gitRepo,
  isolateStateHome,
  needs,
  scriptedGit,
  tempDir,
  unixOnly,
  windowsOnly,
} from "../../integration/helpers.ts";
import {
  GitError,
  type GitOptions,
  git,
  gitArgs,
  gitLine,
  gitSync,
  gitWithInput,
  tryGit,
  tryGitLine,
} from "../git.ts";
import { newRoomId } from "../ids.ts";
import { stateDirFor } from "../runtime.ts";
import { roomCheckouts } from "../sweep.ts";

isolateStateHome();

const GIT = { exitCodes: [0], maxBuffer: 1024 * 1024 } satisfies GitOptions;
const DIFF = { exitCodes: [0, 1], maxBuffer: 1024 * 1024 } satisfies GitOptions;

async function rejectedGit(run: () => Promise<unknown>): Promise<GitError> {
  try {
    await run();
  } catch (err) {
    assert.ok(err instanceof GitError);
    return err;
  }
  assert.fail("expected git to reject");
}

test("git keeps raw stdout and GitError carries the exit streams", async (t) => {
  const root = await gitRepo(t);
  await git(root, ["config", "test.raw", "  keep  "], GIT);

  assert.equal(
    await git(root, ["config", "--get", "test.raw"], GIT),
    "  keep  \n",
  );
  assert.equal(
    await gitLine(root, ["config", "--get", "test.raw"], GIT),
    "  keep  ",
  );

  await writeFile(join(root, "a.txt"), "a\n");
  await writeFile(join(root, "b.txt"), "b\n");
  await assert.rejects(
    git(root, ["diff", "--no-index", "a.txt", "b.txt"], GIT),
    (err: unknown) => {
      assert.ok(err instanceof GitError);
      assert.equal(err.exitCode, 1);
      assert.match(err.stdout, /^diff --git /);
      assert.equal(err.stderr, "");
      return true;
    },
  );

  const outside = await tempDir(t);
  await assert.rejects(
    git(outside, ["rev-parse", "--show-toplevel"], GIT),
    (err: unknown) => {
      assert.ok(err instanceof GitError);
      assert.equal(typeof err.exitCode, "number");
      assert.equal(err.stdout, "");
      assert.match(err.stderr, /not a git repository/);
      return true;
    },
  );
  assert.equal(
    await tryGit(outside, ["rev-parse", "--show-toplevel"], GIT),
    null,
  );
  assert.equal(
    await tryGitLine(outside, ["rev-parse", "--show-toplevel"], GIT),
    null,
  );
});

test("git accepts exit 1 only for the call that asks for it", async (t) => {
  const root = await gitRepo(t);
  await writeFile(join(root, "a.txt"), "a\n");
  await writeFile(join(root, "b.txt"), "b\n");

  assert.match(
    await git(root, ["diff", "--no-index", "a.txt", "b.txt"], DIFF),
    /^diff --git /,
  );
  await assert.rejects(
    git(root, ["grep", "no-such-pattern"], GIT),
    (err: unknown) => {
      assert.ok(err instanceof GitError);
      assert.equal(err.exitCode, 1);
      assert.equal(err.stdout, "");
      return true;
    },
  );
});

test("git returns output larger than the old 1 MiB default buffer", async (t) => {
  const root = await gitRepo(t);
  const big = "x".repeat(1024 * 1024 + 64);
  await writeFile(join(root, "big.txt"), big);
  await git(root, ["add", "big.txt"], GIT);
  await git(root, ["commit", "-m", "big"], GIT);

  const out = await git(root, ["show", "HEAD:big.txt"], {
    ...GIT,
    maxBuffer: big.length + 1024,
  });
  assert.equal(out.length, big.length);
});

test("git and gitWithInput reject a stream past maxBuffer", async (t) => {
  const root = await gitRepo(t);
  const big = "x".repeat(2048);
  await writeFile(join(root, "big.txt"), big);
  await git(root, ["add", "big.txt"], GIT);
  await git(root, ["commit", "-m", "big"], GIT);
  const tiny = { ...GIT, maxBuffer: 16 };

  await assert.rejects(
    git(root, ["show", "HEAD:big.txt"], tiny),
    (err: unknown) => {
      assert.ok(err instanceof GitError);
      assert.equal(err.exitCode, null);
      assert.equal(err.stdout.length, 16);
      assert.match(err.message, /16-byte stdout buffer/);
      return true;
    },
  );
  await assert.rejects(
    gitWithInput(root, ["show", "HEAD:big.txt"], "", tiny),
    (err: unknown) => {
      assert.ok(err instanceof GitError);
      assert.equal(err.exitCode, null);
      assert.equal(err.stdout.length, 16);
      assert.match(err.message, /16-byte stdout buffer/);
      return true;
    },
  );
});

test("git and gitWithInput name the stderr buffer", async (t) => {
  const root = await gitRepo(t);
  const tiny = { ...GIT, maxBuffer: 16 };

  for (const run of [
    () => git(root, ["worktree", "list", "--bogus"], tiny),
    () => gitWithInput(root, ["worktree", "list", "--bogus"], "", tiny),
  ]) {
    await assert.rejects(run(), (err: unknown) => {
      assert.ok(err instanceof GitError);
      assert.equal(err.exitCode, null);
      assert.match(err.message, /16-byte stderr buffer/);
      return true;
    });
  }
});

test("both helpers require exit 0 to be accepted", async (t) => {
  const root = await gitRepo(t);
  const noSuccess = { ...GIT, exitCodes: [1] };

  for (const run of [
    () => git(root, ["rev-parse", "HEAD"], noSuccess),
    () => gitWithInput(root, ["rev-parse", "HEAD"], "", noSuccess),
  ]) {
    const err = await rejectedGit(run);
    assert.equal(err.exitCode, 0);
    assert.match(err.stdout, /^[0-9a-f]{40}\n$/);
  }
});

test("an unaccepted exit 0 carries the same stderr from both helpers", {
  skip: needs("sh"),
}, async (t) => {
  const root = await gitRepo(t);
  await scriptedGit(
    t,
    () => `
if [ "$1" = "diagnostic" ]; then
  printf '%s\\n' "out"
  printf '%s\\n' "err" >&2
  exit 0
fi
`,
  );
  const noSuccess = { ...GIT, exitCodes: [1] };
  const fromGit = await rejectedGit(() => git(root, ["diagnostic"], noSuccess));
  const fromInput = await rejectedGit(() =>
    gitWithInput(root, ["diagnostic"], "", noSuccess),
  );

  for (const err of [fromGit, fromInput]) {
    assert.equal(err.exitCode, 0);
    assert.equal(err.stdout, "out\n");
    assert.equal(err.stderr, "err\n");
    assert.equal(err.message, fromGit.message);
    assert.equal(err.callerError, true);
  }
});

test("tryGit does not swallow an unaccepted-success caller error", {
  skip: needs("sh"),
}, async (t) => {
  const root = await gitRepo(t);
  await scriptedGit(
    t,
    () => `
if [ "$1" = "diagnostic" ]; then
  printf '%s\\n' "out"
  printf '%s\\n' "err" >&2
  exit 0
fi
`,
  );
  const noSuccess = { ...GIT, exitCodes: [1] };

  for (const run of [
    () => tryGit(root, ["diagnostic"], noSuccess),
    () => tryGitLine(root, ["diagnostic"], noSuccess),
  ]) {
    const err = await rejectedGit(run);
    assert.equal(err.callerError, true);
    assert.equal(err.stderr, "err\n");
  }
});

test("tryGit rethrows an overflow but accepts the exact buffer", {
  skip: needs("sh"),
}, async (t) => {
  const root = await gitRepo(t);
  await scriptedGit(
    t,
    () => `
if [ "$1" = "payload" ]; then
  printf '1234'
  exit 0
fi
`,
  );

  assert.equal(
    await tryGit(root, ["payload"], { ...GIT, maxBuffer: 4 }),
    "1234",
  );
  assert.equal(
    await tryGitLine(root, ["payload"], { ...GIT, maxBuffer: 4 }),
    "1234",
  );

  for (const run of [
    () => tryGit(root, ["payload"], { ...GIT, maxBuffer: 3 }),
    () => tryGitLine(root, ["payload"], { ...GIT, maxBuffer: 3 }),
  ]) {
    const err = await rejectedGit(run);
    assert.equal(err.exitCode, null);
    assert.equal(err.stdout, "123");
    assert.equal(err.callerError, true);
    assert.match(err.message, /3-byte stdout buffer/);
  }
});

test("both helpers keep a multibyte overflow prefix valid", {
  skip: needs("sh"),
}, async (t) => {
  const root = await gitRepo(t);
  await scriptedGit(
    t,
    () => `
if [ "$1" = "unicode" ]; then
  printf '\\303\\251x\\n'
  exit 0
fi
if [ "$1" = "emoji" ]; then
  printf '\\360\\237\\230\\200\\n'
  exit 0
fi
`,
  );
  const run = (command: string, maxBuffer: number) => [
    () => git(root, [command], { ...GIT, maxBuffer }),
    () => gitWithInput(root, [command], "", { ...GIT, maxBuffer }),
  ];
  const rejectedPair = async (calls: Array<() => Promise<string>>) => {
    const errors: GitError[] = [];
    for (const call of calls) errors.push(await rejectedGit(call));
    return errors;
  };

  for (const err of await rejectedPair(run("unicode", 1))) {
    assert.equal(err.stdout, "");
    assert.equal(err.stdout.includes("\uFFFD"), false);
  }
  for (const err of await rejectedPair(run("unicode", 2))) {
    assert.equal(err.stdout, "é");
    assert.equal(err.stdout.includes("\uFFFD"), false);
  }
  for (const err of await rejectedPair(run("emoji", 1))) {
    assert.equal(err.stdout, "");
    assert.equal(err.stdout.includes("\uFFFD"), false);
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(err.stdout), false);
  }
  for (const call of run("unicode", 4)) {
    assert.equal(await call(), "éx\n");
  }
  for (const call of run("emoji", 5)) {
    assert.equal(await call(), "😀\n");
  }
});

test("gitWithInput sends stdin and keeps the raw answer", async (t) => {
  const root = await gitRepo(t);

  assert.match(
    await gitWithInput(root, ["hash-object", "--stdin"], "hello\n", GIT),
    /^[0-9a-f]{40}\n$/,
  );
});

test("gitWithInput refuses an exit it does not accept, with both streams", async (t) => {
  const root = await gitRepo(t);
  await writeFile(join(root, "a.txt"), "a\n");
  await writeFile(join(root, "b.txt"), "b\n");

  await assert.rejects(
    gitWithInput(root, ["diff", "--no-index", "a.txt", "b.txt"], "", GIT),
    (err: unknown) => {
      assert.ok(err instanceof GitError);
      assert.equal(err.exitCode, 1);
      assert.match(err.stdout, /^diff --git /);
      assert.equal(err.stderr, "");
      return true;
    },
  );
});

test("worktree listing keeps newline, spaces and non-ASCII paths", {
  skip: unixOnly("a newline in a file name"),
}, async (t) => {
  const root = await gitRepo(t);
  const roomId = newRoomId();
  const base = join(stateDirFor(root), "wt", roomId);
  const paths = [
    join(base, "line\nbreak"),
    join(base, "café folder"),
    join(base, " leading and trailing "),
  ];
  await mkdir(base, { recursive: true });
  for (const path of paths) {
    await git(root, ["worktree", "add", "--detach", path, "HEAD"], GIT);
  }

  assert.deepEqual(
    (await roomCheckouts(root, roomId)).toSorted(),
    paths.toSorted(),
  );
});

test("worktree reconciliation fails closed when git lacks -z", {
  skip: needs("sh"),
}, async (t) => {
  const root = await gitRepo(t);
  const roomId = newRoomId();
  await mkdir(join(stateDirFor(root), "wt", roomId), { recursive: true });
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

  await assert.rejects(roomCheckouts(root, roomId), /Git 2\.36 or newer/);
  const calls = (await readFile(log, "utf8")).split("\n").filter(Boolean);
  assert.ok(calls.includes("worktree list --porcelain -z"));
  assert.ok(!calls.includes("worktree prune"));
});

test("a non-repository does not read as an old-git refusal", async (t) => {
  const root = await tempDir(t);
  const roomId = newRoomId();
  await mkdir(join(stateDirFor(root), "wt", roomId), { recursive: true });

  await assert.rejects(roomCheckouts(root, roomId), (err: unknown) => {
    assert.ok(err instanceof GitError);
    assert.equal(err.exitCode, 128);
    assert.doesNotMatch(err.message, /Git 2\.36/);
    assert.match(err.stderr, /not a git repository/);
    return true;
  });
});

test("git gets core.longpaths first on Windows, and nowhere else (M13-7c)", () => {
  assert.deepEqual(gitArgs(["status"], true), [
    "-c",
    "core.longpaths=true",
    "status",
  ]);
  assert.deepEqual(gitArgs(["status"], false), ["status"]);
});

test("both git callers pass core.longpaths on Windows only (M13-7c)", async (t) => {
  // git names a value given with -c as from the "command line".
  const cwd = await gitRepo(t);
  const args = ["config", "--show-origin", "--get-all", "core.longpaths"];
  const fromAsync = await git(cwd, args, DIFF);
  let fromSync = "";
  try {
    fromSync = gitSync(cwd, args);
  } catch {
    // Exit 1: no value anywhere.
  }
  const flagged = /^command line:\ttrue$/m;
  for (const output of [fromAsync, fromSync]) {
    assert.equal(flagged.test(output), process.platform === "win32", output);
  }
});

test("git and gitSync start in a cwd past 260 characters (M13-7c)", async (t) => {
  const root = await gitRepo(t);
  let cwd = join(root, "a".repeat(40));
  while (cwd.length <= 260) cwd = join(cwd, "a".repeat(40));
  await mkdir(cwd, { recursive: true });
  const args = ["rev-parse", "--is-inside-work-tree"];
  if (process.platform !== "win32") {
    for (const output of [await git(cwd, args, GIT), gitSync(cwd, args)]) {
      assert.equal(output.trim(), "true");
    }
    return;
  }
  // On Windows git starts, thanks to the prefix, then cannot read its working
  // folder: an exit code, not a failed spawn (docs/FINDINGS.md §Windows).
  const started = (err: unknown) =>
    err instanceof GitError && err.exitCode === 128;
  await assert.rejects(git(cwd, args, GIT), started);
  assert.throws(() => gitSync(cwd, args), started);
});

test("gitSync throws a GitError on a failed command, like the async helpers (M13-7c)", async (t) => {
  const root = await gitRepo(t);
  assert.throws(
    () => gitSync(root, ["rev-parse", "--verify", "no-such-ref"]),
    (err: unknown) =>
      err instanceof GitError &&
      err.exitCode === 128 &&
      /Needed a single revision/.test(err.message),
  );
});

test("a failure with no stderr names the git command after leading -c pairs (M13-7c)", async (t) => {
  const root = await gitRepo(t);
  await writeFile(join(root, "README.md"), "changed\n");
  assert.throws(
    () => gitSync(root, ["-c", "core.quotePath=false", "diff", "--quiet"]),
    (err: unknown) =>
      err instanceof GitError && err.message === "git diff exited with code 1",
  );
});

test("gitSync names an output it could not read, not a failed start (M13-7c)", async (t) => {
  const root = await gitRepo(t);
  await writeFile(join(root, "big.txt"), "x".repeat(2 * 1024 * 1024));
  await git(root, ["add", "big.txt"], GIT);
  assert.throws(
    () => gitSync(root, ["show", ":big.txt"]),
    (err: unknown) =>
      err instanceof GitError &&
      /^git show output could not be read: /.test(err.message),
  );
  assert.throws(
    () => gitSync(join(root, "missing"), ["status"]),
    (err: unknown) =>
      err instanceof GitError &&
      /^git status could not start: /.test(err.message),
  );
});

test("a failed git spawn in a long Windows cwd names its length and XDG_STATE_HOME (M13-7c)", {
  skip: windowsOnly(),
}, async (t) => {
  let cwd = join(await tempDir(t), "missing");
  while (cwd.length < 250) cwd = join(cwd, "a".repeat(40));
  const hint =
    /working folder of \d{3,} characters: use a shorter folder; for a kapelle checkout, set XDG_STATE_HOME/;
  await assert.rejects(
    git(cwd, ["status"], GIT),
    (err: unknown) => err instanceof GitError && hint.test(err.message),
  );
  assert.throws(
    () => gitSync(cwd, ["status"]),
    (err: unknown) => err instanceof GitError && hint.test(err.message),
  );
});

test("only core/git.ts starts git", async () => {
  const startsGit = (source: string): boolean =>
    /\b(?:run|execFile|execFileSync|spawn|spawnSync|exec|execSync)\s*\(\s*["']git["']/.test(
      source,
    );
  const core = join(import.meta.dirname, "..");
  for (const entry of await readdir(core, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    if (entry.name === "git.ts") continue;
    assert.equal(
      startsGit(await readFile(join(core, entry.name), "utf8")),
      false,
      `${entry.name} starts git directly`,
    );
  }
  // `kapelle demo` goes through `gitSync`, so it gets the same flag (M13-7c).
  const cli = await readFile(join(core, "..", "cli.ts"), "utf8");
  assert.equal(startsGit(cli), false, "cli.ts starts git directly");
  assert.equal(startsGit('await run("git", [])'), true);
  assert.equal(startsGit('await run("ps", [])'), false);
});
