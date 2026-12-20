/**
 * Shared subprocess cleanup (#428): graceful exits flush V8 coverage, and a
 * stuck process still meets the bounded SIGKILL fallback. Also the wait
 * helpers' budgets (#442): a spent budget still checks once. `roomLog` ignores
 * an unterminated last line (#572), `liveRoomLog` treats only a missing file
 * as empty, and `countedGit`'s log (#322) keeps every new call after a
 * snapshot. And the Windows skip reasons of `needs` and `unixOnly` (M13 D15).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  type rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stateDirFor } from "../core/runtime.ts";
import {
  addRepo,
  alive,
  bootDaemon,
  countedGit,
  daemonApi,
  gitRepo,
  gone,
  liveRoomLog,
  MOCK_AGENT,
  needs,
  removeOrDefer,
  roomLog,
  spawnCli,
  stopProcess,
  taskkillTree,
  tempDir,
  unixOnly,
  until,
  windowsOnly,
} from "../integration/helpers.ts";

const sigterm = { skip: unixOnly("SIGTERM") };

test("needs, unixOnly and windowsOnly name the system a test skips (M13 D15)", () => {
  assert.equal(needs("sh", "win32"), "Unix only: sh, found with sh");
  // A harness test skips on Windows too, and the reason does not call the
  // harness a Unix program (#625 review).
  assert.equal(
    needs("opencode", "win32"),
    "Unix only: opencode, found with sh",
  );
  assert.equal(needs("sh", "linux"), false);
  assert.equal(unixOnly("a FIFO", "win32"), "Unix only: a FIFO");
  assert.equal(unixOnly("a FIFO", "linux"), false);
  assert.equal(unixOnly("a FIFO", "darwin"), false);
  assert.equal(windowsOnly("win32"), false);
  assert.equal(windowsOnly("linux"), "Windows only");
  assert.equal(windowsOnly("darwin"), "Windows only");
});

test("the Windows stop runs taskkill /T /F and decides by liveness, not exit code (M13 D15, M13-5)", async () => {
  const calls: {
    command: string;
    args: string[];
    options: { encoding: string; windowsHide?: boolean; shell?: unknown };
  }[] = [];
  const fake =
    (status: number | null, stderr: string | null = "", error?: Error) =>
    (
      command: string,
      args: string[],
      options: { encoding: string; windowsHide?: boolean; shell?: unknown },
    ) => {
      calls.push({ command, args, options });
      return { status, stderr, error };
    };
  const gone = () => false;
  const live = () => true;
  const noWait = async () => {};

  assert.equal(await taskkillTree(4242, fake(0), gone), 0);
  assert.equal(
    await taskkillTree(4242, fake(128), gone),
    128,
    "not found is already gone",
  );
  assert.equal(
    await taskkillTree(4242, fake(255, "no running instance"), gone),
    255,
    "255 with the pid gone is done",
  );
  assert.equal(
    await taskkillTree(4242, fake(1, "access denied"), gone),
    1,
    "the exit code alone does not fail a stop",
  );
  // 255 and 1 still fail when the process survived taskkill.
  await assert.rejects(
    taskkillTree(4242, fake(255, "access denied"), live, noWait, 100),
    /taskkill 4242 exited 255: access denied/,
  );
  await assert.rejects(
    taskkillTree(4242, fake(1, "access denied"), live, noWait, 100),
    /taskkill 4242 exited 1: access denied/,
  );
  // A taskkill that cannot start names its cause, not "null" (#625 review).
  await assert.rejects(
    taskkillTree(
      4242,
      fake(null, null, new Error("spawn ENOENT")),
      live,
      noWait,
      100,
    ),
    /taskkill 4242 exited null: spawn ENOENT$/,
  );
  // Exact options: no `shell` key at all.
  assert.deepEqual(calls[0], {
    command: "taskkill",
    args: ["/PID", "4242", "/T", "/F"],
    options: { encoding: "utf8", windowsHide: true },
  });
});

test("taskkillTree waits for the pid to finish exiting before throwing (M13-5)", async () => {
  let checks = 0;
  const status = await taskkillTree(
    4242,
    () => ({ status: 0, stderr: "" }),
    () => ++checks < 3,
    async () => {},
    100,
  );
  assert.equal(status, 0);
  assert.equal(checks, 3, "the liveness check is retried through the grace");
});

test("alive and taskkillTree treat EPERM as still alive (M13-5)", async (t) => {
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error("operation not permitted"), {
      code: "EPERM",
    });
  });
  assert.equal(alive(4242), true);
  await assert.rejects(
    taskkillTree(
      4242,
      () => ({
        status: 255,
        stderr: "Access is denied.",
      }),
      alive,
      async () => {},
      100,
    ),
    /taskkill 4242 exited 255: Access is denied\./,
  );
});

test("gone waits while process.kill reports EPERM (M13-5)", async (t) => {
  let calls = 0;
  t.mock.method(process, "kill", () => {
    calls++;
    throw Object.assign(new Error("not permitted"), {
      code: calls < 3 ? "EPERM" : "ESRCH",
    });
  });
  assert.equal(await gone(4242), true);
  assert.equal(calls, 3, "EPERM is alive, so gone polls until it is gone");
});

test(
  "stopProcess treats EPERM from SIGTERM as already stopped (M13-5)",
  sigterm,
  async (t) => {
    t.mock.method(process, "kill", () => {
      throw Object.assign(new Error("operation not permitted"), {
        code: "EPERM",
      });
    });
    await stopProcess(4242);
  },
);

test(
  "stopProcess decides a SIGKILL EPERM result by liveness (M13-5)",
  sigterm,
  async (t) => {
    // Move the clock past the 5 s SIGTERM grace instead of sleeping.
    let clock = 0;
    t.mock.method(Date, "now", () => (clock += 10_000));
    let killed = false;
    t.mock.method(process, "kill", (_pid: number, signal?: string | number) => {
      if (signal === "SIGKILL") {
        killed = true;
        throw Object.assign(new Error("operation not permitted"), {
          code: "EPERM",
        });
      }
      if (signal === 0 && killed) {
        throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      }
      return true;
    });
    await stopProcess(4242);
    assert.equal(killed, true, "the SIGKILL guard was reached");
  },
);

test("a failed removal throws on Unix and waits for the exit on Windows (#625 review)", async () => {
  // rm refuses a NUL byte in a path on every system, for any user.
  const bad = join(tmpdir(), "kapelle-no\0such");
  await assert.rejects(removeOrDefer(bad, "linux"), {
    code: "ERR_INVALID_ARG_VALUE",
  });
  assert.equal(
    await removeOrDefer(bad, "win32"),
    false,
    "deferred, not thrown",
  );
  const dir = await mkdtemp(join(tmpdir(), "kapelle-remove-"));
  assert.equal(await removeOrDefer(dir, "win32"), true);
  assert.equal(existsSync(dir), false);
});

test("a busy folder is retried 5 times in 1.5 s, never by rm's own retries, then deferred on Windows (#657)", async () => {
  // Absolute and under tmpdir: on Windows the path is queued for the exit
  // hook, which removes every queued path from wherever the test runs.
  const dir = join(tmpdir(), `kapelle-busy-${process.pid}-${Date.now()}`);
  const calls: unknown[] = [];
  const waits: number[] = [];
  const busy = (async (_path: unknown, options: unknown) => {
    calls.push(options);
    throw Object.assign(new Error("resource busy"), { code: "EBUSY" });
  }) as typeof rm;
  const wait = async (ms: number) => {
    waits.push(ms);
  };
  assert.equal(await removeOrDefer(dir, "win32", busy, wait), false);
  assert.equal(calls.length, 6, "one try and 5 retries");
  for (const options of calls) {
    assert.deepEqual(options, { recursive: true, force: true });
  }
  assert.deepEqual(waits, [100, 200, 300, 400, 500]);
  await assert.rejects(removeOrDefer(dir, "linux", busy, wait), {
    code: "EBUSY",
  });
});

test("every code rm retries is retried, and an error it does not retry waits for nothing (#657)", async () => {
  const dir = join(tmpdir(), `kapelle-remove-${process.pid}-${Date.now()}`);
  for (const code of ["EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM"]) {
    const waits: number[] = [];
    const fail = (async () => {
      throw Object.assign(new Error(code), { code });
    }) as typeof rm;
    const wait = async (ms: number) => {
      waits.push(ms);
    };
    assert.equal(await removeOrDefer(dir, "win32", fail, wait), false, code);
    assert.deepEqual(waits, [100, 200, 300, 400, 500], code);
  }
  const waits: number[] = [];
  const denied = (async () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  }) as typeof rm;
  const wait = async (ms: number) => {
    waits.push(ms);
  };
  assert.equal(await removeOrDefer(dir, "win32", denied, wait), false);
  assert.deepEqual(waits, [], "a code rm does not retry is deferred at once");
  await assert.rejects(removeOrDefer(dir, "linux", denied, wait), {
    code: "EACCES",
  });
});

test("spawnCli cleanup stops a daemon gracefully", sigterm, async (t) => {
  const runtime = await tempDir(t);
  let d: Awaited<ReturnType<typeof bootDaemon>> | undefined;
  await t.test("the daemon is running", async (t) => {
    d = await bootDaemon(t, runtime);
    assert.equal(alive(d.pid), true);
  });

  assert.ok(d);
  const exit = await d.done;
  assert.equal(exit.code, 0);
  assert.match(exit.stdout, /SIGTERM: cancelling/);
  assert.equal(await gone(d.pid), true);
  await assert.rejects(
    readFile(d.file),
    "graceful shutdown removes the record",
  );
});

test("spawnCli cleanup ends a room harness waiting for its test file", async (t) => {
  const runtime = await tempDir(t);
  let harness = 0;

  await t.test("the harness is waiting", async (t) => {
    const d = await bootDaemon(t, runtime);
    const cwd = await addRepo(d, await gitRepo(t));
    const open = await daemonApi<{ id: string; error?: { message: string } }>(
      d,
      "POST",
      "/rooms",
      {
        cwd,
        agents: [
          { cmd: `node ${MOCK_AGENT} --scenario runs`, role: "orchestrator" },
        ],
      },
    );
    assert.equal(open.status, 201, open.body.error?.message);
    const sent = await daemonApi<{ error?: { message: string } }>(
      d,
      "POST",
      `/rooms/${open.body.id}/messages`,
      { text: "go" },
    );
    assert.equal(sent.status, 202, sent.body.error?.message);

    await until("the runs harness to wait", async () => {
      const lines = await roomLog(cwd, open.body.id);
      const pid = lines.find(
        (line) => line.update.sessionUpdate === "_client_harness_spawned",
      )?.update.pid;
      if (typeof pid === "number") harness = pid;
      return lines.some((line) => {
        if (line.update.sessionUpdate !== "agent_message_chunk") return false;
        const content = line.update.content as { text?: unknown } | undefined;
        return (
          typeof content?.text === "string" && content.text.includes("Looking.")
        );
      });
    });
    assert.ok(harness > 0, "the runs harness pid is on the log");
  });

  assert.equal(await gone(harness), true, "the harness outlived its daemon");
});

test(
  "spawnCli cleanup bounds a descendant's inherited stdio drain",
  sigterm,
  async (t) => {
    const dir = await tempDir(t);
    const script = join(dir, "pipe-holder.mjs");
    const pidFile = join(dir, "descendant.pid");
    await writeFile(
      script,
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });
writeFileSync(process.argv[2], String(child.pid));
console.log("ready");
setInterval(() => {}, 1000);
`,
    );
    let descendant = 0;
    let spawned: ReturnType<typeof spawnCli> | undefined;
    t.after(async () => {
      if (descendant > 0) await stopProcess(descendant);
    });

    await t.test(
      "a descendant keeps both output pipes open",
      { timeout: 5_000 },
      async (t) => {
        spawned = spawnCli(t, [pidFile], script);
        await spawned.waitFor("ready");
        descendant = Number(await readFile(pidFile, "utf8"));
        assert.ok(descendant > 0);
      },
    );

    assert.ok(spawned);
    assert.equal(spawned.child.signalCode, "SIGTERM");
    assert.equal(
      alive(descendant),
      true,
      "the descendant outlived its parent with the inherited pipes",
    );
  },
);

test(
  "spawnCli cleanup SIGKILLs a child that ignores SIGTERM",
  sigterm,
  async (t) => {
    const dir = await tempDir(t);
    const script = join(dir, "ignore-term.mjs");
    await writeFile(
      script,
      'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);\n',
    );
    let spawned: ReturnType<typeof spawnCli> | undefined;
    await t.test("the child is running", async (t) => {
      spawned = spawnCli(t, [], script);
      await spawned.waitFor("ready");
    });

    assert.ok(spawned);
    assert.equal((await spawned.done).code, null);
    assert.equal(spawned.child.signalCode, "SIGKILL");
    assert.ok(spawned.child.pid);
    assert.equal(alive(spawned.child.pid), false);
  },
);

test("until checks once even when its budget is already spent (#442)", async () => {
  let checks = 0;
  await until("a true check", () => ++checks > 0, 0);
  assert.equal(checks, 1);
  await assert.rejects(
    until("a false check", () => ++checks < 0, -1),
    /timed out waiting for a false check/,
  );
  assert.equal(checks, 2);
});

test("roomLog ignores an unterminated last line (#572)", async (t) => {
  const root = await tempDir(t);
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = await tempDir(t);
  t.after(() => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
  });
  const state = stateDirFor(root);
  const id = "room-partial";
  const dir = join(state, "rooms", id);
  const file = join(dir, "events.jsonl");
  await mkdir(dir, { recursive: true });

  const first = {
    seq: 1,
    at: "2026-11-26T00:00:00.000Z",
    roomId: id,
    participantId: "p-12345678",
    update: { sessionUpdate: "_client_user_message", text: "one" },
  };
  const second = { ...first, seq: 2, update: { ...first.update, text: "two" } };
  const firstLine = JSON.stringify(first);
  const secondLine = JSON.stringify(second);
  await writeFile(file, firstLine);
  assert.deepEqual(
    await roomLog(root, id),
    [],
    "a JSON object is not an event until its newline is on disk",
  );

  await appendFile(file, `\n${secondLine.slice(0, -1)}`);
  assert.deepEqual(
    await roomLog(root, id),
    [first],
    "the complete first line is an event, and the partial second line is not",
  );

  await appendFile(file, `${secondLine.slice(-1)}\n`);
  assert.deepEqual(
    await roomLog(root, id),
    [first, second],
    "the completed line appears on the next read",
  );
});

test("liveRoomLog treats only a missing log as empty (#572)", async (t) => {
  const root = await tempDir(t);
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = await tempDir(t);
  t.after(() => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
  });
  const state = stateDirFor(root);
  const id = "room-live-log";
  const dir = join(state, "rooms", id);
  const file = join(dir, "events.jsonl");
  await mkdir(dir, { recursive: true });

  assert.deepEqual(
    await liveRoomLog(root, id),
    [],
    "a log not written yet is empty",
  );

  await writeFile(file, "{ not JSON }\n");
  await assert.rejects(
    liveRoomLog(root, id),
    SyntaxError,
    "a malformed complete line is still a failure",
  );
});

test("countedGit keeps the first call after a snapshot (#322)", {
  skip: needs("sh"),
}, async (t) => {
  const git = await countedGit(t);
  const cwd = await gitRepo(t);
  const env = { ...process.env, PATH: git.path };
  execFileSync("git", ["rev-parse", "HEAD"], { cwd, env });
  const before = (await git.calls()).length;
  execFileSync("git", ["status", "--porcelain"], { cwd, env });
  assert.deepEqual((await git.calls()).slice(before), ["status --porcelain"]);
});
