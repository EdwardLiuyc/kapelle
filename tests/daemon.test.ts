/**
 * The daemon process — `daemon.ts`, M2-1 (#31) — driven as a real subprocess
 * over real HTTP: the token and the Host check, `daemon.json` and its lock,
 * start, stop and add, the config, the repositories, and the agents it finds
 * (M9-3), installs (M9-3b) and checks login for (M9-4). The other subjects
 * have their own files: `daemon-runs`, `daemon-rooms`, `attach` and the
 * `chat-*` files (#340).
 *
 * **None of this needs a harness**, so it runs in CI like `tests/cli.test.ts`:
 * every run points at `mock-agent.mjs`, and every refusal fails before a
 * subprocess starts. Most tests point both directories at one temp dir; the
 * restart and fallback tests keep them apart, the way a reboot does in real
 * life.
 *
 * Each daemon gets its own `XDG_RUNTIME_DIR` **and `XDG_STATE_HOME`**, so no
 * test ever meets another test's `daemon.json` or `repos.json` — or the
 * developer's real ones — even while the other files run at the same time.
 * The helpers more than one of these files needs live in
 * `integration/helpers.ts`.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type {
  ConfigView,
  DaemonStopReply,
  ErrorReply,
  FolderList,
  HarnessesLine,
  HarnessesReply,
  InstallLine,
  InstallResult,
} from "../client/contract.ts";
import { addPerson, addPersonKey } from "../core/people.ts";
import { stateDirFor } from "../core/runtime.ts";
import {
  addRepo as added,
  alive,
  api,
  bootDaemon as boot,
  bootFinding,
  type Daemon,
  useDaemonDirs as dirs,
  exitOf,
  fakeNpm,
  fakePath,
  gitRepo,
  gone,
  MOCK_AGENT,
  mockRun,
  needs,
  REPO,
  type RoomReply,
  spawnCli,
  startDaemon as start,
  tempDir,
  testPipe,
  unixOnly,
  until,
  windowsOnly,
} from "../integration/helpers.ts";
import { AGENTS } from "../protocol/registry.ts";
import { pipeAnswers } from "../shared/process.ts";

// --- the token and daemon.json --------------------------------------------------

test("a request without the right token is refused, and changes nothing", async (t) => {
  const d = await boot(t);
  const cwd = await tempDir(t);
  const run = { cwd, run: mockRun([{ id: "a", prompt: "hi" }]) };

  assert.equal(
    (await api(d, "POST", "/repos", { path: cwd }, null)).status,
    401,
  );
  assert.equal(
    (await api(d, "POST", "/runs", run, "0".repeat(64))).status,
    401,
  );
  assert.equal((await api(d, "GET", "/runs", undefined, "short")).status, 401);

  assert.deepEqual((await api(d, "GET", "/repos")).body, []);
  assert.deepEqual((await api(d, "GET", "/runs")).body, []);
});

/**
 * A raw request with a `Host` of our choosing. `fetch` cannot send one — the
 * spec makes `Host` a forbidden header name — and a browser cannot either,
 * which is the whole reason the check works.
 */
function rawGet(
  d: Daemon,
  host: string | null,
  { auth = true, path = "/runs", second = "" } = {},
): Promise<{ status: number; body: string }> {
  const { port } = new URL(d.url);
  return new Promise((ok, fail) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        setHost: false,
        headers: {
          ...(auth ? { authorization: `Bearer ${d.token}` } : {}),
          ...(host === null ? {} : { host }),
        },
      },
      (res) => {
        let text = "";
        res.on("data", (c) => {
          text += c;
        });
        res.on("end", () => ok({ status: res.statusCode ?? 0, body: text }));
      },
    );
    // Node's options reject an array Host; setHeader is how two lines go out.
    if (second) req.setHeader("host", [host ?? "", second]);
    req.on("error", fail);
    req.end();
  });
}

test("a Host outside loopback is refused, token or no token", async (t) => {
  const d = await boot(t);

  // The rebinding shape: a real token would not help, and this one is real.
  const forged = await rawGet(d, "evil.example");
  assert.equal(forged.status, 403);
  assert.match(forged.body, /host not allowed/);

  // Host refusal precedes authentication, which would otherwise answer 401.
  assert.equal((await rawGet(d, "evil.example", { auth: false })).status, 403);
  assert.equal(
    (await rawGet(d, "evil.example", { path: "/runs/some-id/events" })).status,
    403,
  );

  // A Host-less request reaches the same guard, not Node's default 400 — on
  // HTTP/1.0 too, where `requireHostHeader` has no say at all.
  assert.equal((await rawGet(d, null)).status, 403);

  const { port } = new URL(d.url);

  // Two Host lines: Node reports only the first, so a loopback line in front
  // of a forged one would pass a guard that read `req.headers.host`.
  assert.equal(
    (await rawGet(d, "127.0.0.1", { second: "evil.example" })).status,
    403,
  );

  // An absolute-form target carries the authority that wins over Host, both
  // ways round: the forged one refused, the loopback one served.
  assert.equal(
    (await rawGet(d, `localhost:${port}`, { path: "http://evil.example/runs" }))
      .status,
    403,
  );
  assert.equal(
    (await rawGet(d, "evil.example", { path: `http://127.0.0.1:${port}/runs` }))
      .status,
    200,
  );

  // The names a local client actually sends still pass. `[::1]` is forged by
  // rawGet over an IPv4 socket: the daemon binds 127.0.0.1 only.
  for (const host of [
    `127.0.0.1:${port}`,
    "127.0.0.1",
    `localhost:${port}`,
    "localhost",
    `LOCALHOST:${port}`,
    `localhost.:${port}`,
    `[::1]:${port}`,
    "[::1]",
  ]) {
    assert.equal((await rawGet(d, host)).status, 200, host);
  }
});

test("daemon.json holds port, pid and a random token, and only the owner can read it", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const d = await boot(t);
  const other = await boot(t);

  assert.match(d.token, /^[0-9a-f]{64}$/);
  assert.notEqual(d.token, other.token);
  assert.equal(d.pid, d.childPid);
  assert.equal((await stat(d.file)).mode & 0o777, 0o600);
  assert.equal((await stat(join(d.file, ".."))).mode & 0o777, 0o700);
  const identity = JSON.parse(await readFile(`${d.file}.identity`, "utf8")) as {
    pid?: unknown;
    startedAt?: unknown;
  };
  assert.equal(identity.pid, d.pid);
  assert.equal(typeof identity.startedAt, "string");
  assert.equal((await stat(`${d.file}.identity`)).mode & 0o777, 0o600);
});

test("a second daemon refuses to start, and leaves the first one's token alone", async (t) => {
  const runtime = await tempDir(t);
  const first = await boot(t, runtime);
  const before = await readFile(first.file, "utf8");

  const second = await exitOf(start(t, runtime));
  assert.ok(second, "the second daemon kept running");
  assert.equal(second.code, 1);
  assert.match(second.stderr, new RegExp(`already running: pid ${first.pid}`));

  assert.equal(await readFile(first.file, "utf8"), before);
  assert.equal((await api(first, "GET", "/runs")).status, 200);
});

test("a daemon.json left by a daemon that died is replaced, not obeyed", async (t) => {
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: dead, port: 1, token: "stale" }),
    { mode: 0o600 },
  );

  const d = await boot(t, runtime);
  assert.notEqual(d.token, "stale");
  assert.equal(d.pid, d.childPid);
});

test("a pid 0 record is replaced, not obeyed", async (t) => {
  // `process.kill(0, 0)` targets the process group and answers true, so a
  // 0 pid must be rejected before `alive` or it wedges every start.
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: 0, port: 1, token: "stale" }),
    { mode: 0o600 },
  );

  const d = await boot(t, runtime);
  assert.equal(d.pid, d.childPid);
});

/** A record that names a live pid, this test runner's, with its pipe in the
 *  sidecar, or with no sidecar yet (M13 D11). */
async function pipeRecord(runtime: string, pipe?: string): Promise<string> {
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const file = join(runtime, "kapelle", "daemon.json");
  await writeFile(
    file,
    JSON.stringify({ pid: process.pid, port: 1, token: "old" }),
    { mode: 0o600 },
  );
  if (pipe !== undefined) {
    await writeFile(
      `${file}.identity`,
      JSON.stringify({ pid: process.pid, pipe }),
      { mode: 0o600 },
    );
  }
  return file;
}

test("a record whose pipe answers is refused, though its port is closed as in a shutdown", async (t) => {
  const runtime = await tempDir(t);
  const file = await pipeRecord(runtime, await testPipe(t, true));

  const refused = await exitOf(start(t, runtime));
  assert.ok(refused, "the daemon took over a live record");
  assert.equal(refused.code, 1);
  assert.match(
    refused.stderr,
    new RegExp(`already running: pid ${process.pid}`),
  );
  assert.ok(refused.stderr.includes(file), refused.stderr);
});

test("a sidecar naming another pid counts as no identity, and is refused", async (t) => {
  const runtime = await tempDir(t);
  const file = await pipeRecord(runtime);
  await writeFile(
    `${file}.identity`,
    JSON.stringify({ pid: process.pid + 1, pipe: await testPipe(t, false) }),
    { mode: 0o600 },
  );

  const refused = await exitOf(start(t, runtime));
  assert.ok(refused, "the daemon took over a record with a foreign identity");
  assert.equal(refused.code, 1);
  assert.ok(refused.stderr.includes(file), refused.stderr);
});

test("a record whose pipe is gone is taken over, though its pid is alive", async (t) => {
  const runtime = await tempDir(t);
  await pipeRecord(runtime, await testPipe(t, false));

  const d = await boot(t, runtime);
  assert.notEqual(d.token, "old");
  assert.equal(d.pid, d.childPid);
});

test("a live pid with no identity yet is refused, and the error names the file", async (t) => {
  const runtime = await tempDir(t);
  const file = await pipeRecord(runtime);

  const refused = await exitOf(start(t, runtime));
  assert.ok(refused, "the daemon took over a record mid-claim");
  assert.equal(refused.code, 1);
  assert.ok(refused.stderr.includes(file), refused.stderr);
});

test("a Windows daemon's sidecar holds its pipe, and the pipe answers", {
  skip: windowsOnly(),
}, async (t) => {
  const d = await boot(t);
  const identity = JSON.parse(await readFile(`${d.file}.identity`, "utf8")) as {
    pid?: unknown;
    pipe?: unknown;
    startedAt?: unknown;
  };
  assert.equal(identity.pid, d.pid);
  assert.equal(identity.startedAt, undefined);
  assert.equal(typeof identity.pipe, "string");
  assert.equal(await pipeAnswers(identity.pipe as string), true);
});

test("a runtime directory other users can enter is refused", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const runtime = await tempDir(t);
  const dir = join(runtime, "kapelle");
  await mkdir(dir);
  await chmod(dir, 0o755);

  const r = await exitOf(start(t, runtime));
  assert.ok(r, "the daemon started anyway");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /0700/);
  await assert.rejects(readFile(join(dir, "daemon.json")));
});

test("a missing absolute XDG_RUNTIME_DIR is refused before bind", async (t) => {
  const holder = await tempDir(t);
  const runtime = join(holder, "missing");
  const state = await tempDir(t);

  const r = await exitOf(
    spawnCli(t, ["--port", "0"], "daemon.ts", dirs(runtime, state)),
  );

  assert.ok(r, "the daemon started anyway");
  assert.equal(r.code, 1);
  assert.match(
    r.stderr,
    /XDG_RUNTIME_DIR must name an existing directory: .*missing/,
  );
  assert.equal(r.stderr.trim().split("\n").length, 1, "one clear error line");
  assert.equal(existsSync(runtime), false, "the base was not created");
});

test("a state directory other users can enter is refused", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const dir = join(state, "kapelle");
  await mkdir(dir);
  await chmod(dir, 0o755);

  // Two separate directories on purpose: the runtime one is fine, so the
  // refusal below is the state directory's own guard and not `runtimeDir`'s.
  // `repos.json` names the folders the daemon will start harnesses in.
  const r = await exitOf(
    spawnCli(t, ["--port", "0"], "daemon.ts", dirs(runtime, state)),
  );
  assert.ok(r, "the daemon started anyway");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /0700/);
  await assert.rejects(readFile(join(runtime, "kapelle", "daemon.json")));
});

for (const stale of ["null", "[]", "42"]) {
  test(`a daemon.json holding ${stale} is replaced, like any dead daemon's`, {
    skip: unixOnly("SIGTERM"),
  }, async (t) => {
    const runtime = await tempDir(t);
    const dir = join(runtime, "kapelle");
    await mkdir(dir, { mode: 0o700 });
    await writeFile(join(dir, "daemon.json"), stale, { mode: 0o600 });

    const d = await boot(t, runtime);
    assert.equal(typeof d.pid, "number");
    process.kill(d.pid, "SIGTERM");
    assert.equal((await d.done).code, 0);
  });
}

// --- lifecycle (M2-4) --------------------------------------------------------------

for (const loss of [
  "removed",
  "covered",
  "replaced with another pid",
  "replaced with another token",
] as const) {
  // node:test reports a rejected test promise as a failure.
  // pi-lens-ignore: unsafe-boundary
  test(`a daemon.json ${loss} shuts down cleanly and frees the port`, async (t) => {
    const holder = await tempDir(t);
    const runtime = join(holder, "runtime");
    const state = join(holder, "state");
    await mkdir(runtime, { mode: 0o700 });
    const d = await boot(t, runtime, [], state);
    const port = Number(new URL(d.url).port);
    let replacement: string | undefined;

    switch (loss) {
      case "removed":
        await rm(d.file);
        break;
      case "covered":
        await rename(runtime, `${runtime}.hidden`);
        await mkdir(runtime, { mode: 0o700 });
        break;
      case "replaced with another pid":
        // A live pid outside the daemon makes this unmistakably not its record.
        replacement = JSON.stringify({
          pid: process.pid,
          port,
          token: "replacement",
        });
        await writeFile(d.file, replacement, { mode: 0o600 });
        break;
      case "replaced with another token":
        replacement = JSON.stringify({
          pid: d.pid,
          port,
          token: "replacement",
        });
        await writeFile(d.file, replacement, { mode: 0o600 });
        break;
    }

    const started = Date.now();
    const exit = await d.done;
    assert.equal(exit.code, 0, exit.stderr);
    assert.ok(Date.now() - started < 10_000, "record loss was not bounded");
    assert.match(exit.stdout, /daemon\.json lost: cancelling/);
    await assert.rejects(
      readFile(`${d.file}.identity`),
      "shutdown left this daemon's identity behind",
    );
    if (replacement !== undefined) {
      assert.equal(
        await readFile(d.file, "utf8"),
        replacement,
        "shutdown did not delete the replacement record",
      );
    }

    const probe = createServer();
    await new Promise<void>((ok, fail) => {
      probe.once("error", fail);
      probe.listen(port, "127.0.0.1", ok);
    });
    await new Promise<void>((ok) => probe.close(() => ok()));
  });
}

test("an unreadable daemon.json is not record loss", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root reads any mode"),
}, async (t) => {
  const d = await boot(t);

  await chmod(d.file, 0o000);
  // Cross more than one record-watch tick. The file is still present, but a
  // non-root daemon cannot read it until its mode is restored.
  await new Promise((ok) => setTimeout(ok, 2_500));
  assert.equal(alive(d.pid), true, "a read error cancelled the daemon");
  assert.equal((await api(d, "GET", "/runs")).status, 200);

  await chmod(d.file, 0o600);
  process.kill(d.pid, "SIGTERM");
  assert.equal((await d.done).code, 0);
});

test("shutdown does not delete an unreadable daemon.json", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root reads any mode"),
}, async (t) => {
  const d = await boot(t);
  const before = await readFile(d.file, "utf8");
  await chmod(d.file, 0o000);

  process.kill(d.pid, "SIGTERM");
  const exit = await d.done;
  assert.equal(exit.code, 0, exit.stderr);

  await chmod(d.file, 0o600);
  assert.equal(
    await readFile(d.file, "utf8"),
    before,
    "shutdown removed a record whose ownership was unknown",
  );
  await assert.rejects(
    readFile(`${d.file}.identity`),
    "a readable identity owned by this daemon was not removed",
  );
});

test("shutdown does not delete an unreadable identity", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root reads any mode"),
}, async (t) => {
  const d = await boot(t);
  const identity = `${d.file}.identity`;
  const before = await readFile(identity, "utf8");
  await chmod(identity, 0o000);

  process.kill(d.pid, "SIGTERM");
  const exit = await d.done;
  assert.equal(exit.code, 0, exit.stderr);

  await chmod(identity, 0o600);
  assert.equal(
    await readFile(identity, "utf8"),
    before,
    "shutdown removed an identity whose ownership was unknown",
  );
});

test("a lost daemon.json runs the clean shutdown for a live harness", async (t) => {
  const holder = await tempDir(t);
  const runtime = join(holder, "runtime");
  const state = join(holder, "state");
  await mkdir(runtime, { mode: 0o700 });
  const d = await boot(t, runtime, [], state);
  const harness = await stalledHarness(t, d);

  await rm(d.file);
  const exit = await d.done;
  assert.equal(exit.code, 0, exit.stderr);
  assert.match(exit.stdout, /daemon\.json lost: cancelling 1 run\(s\)/);
  assert.equal(await gone(harness), true, "the harness outlived the daemon");
  await assert.rejects(
    readFile(join(d.file, "..", "children.json")),
    "children.json is removed once the shut-down run has no live harness",
  );
});

// D4: the wait is for the harness's start time, which Windows does not record.
test("a lost daemon.json keeps a replacement daemon's children record", {
  skip: unixOnly("a ps start time"),
}, async (t) => {
  const holder = await tempDir(t);
  const runtime = join(holder, "runtime");
  const state = join(holder, "state");
  await mkdir(runtime, { mode: 0o700 });
  const d = await boot(t, runtime, [], state);
  const harness = await stalledHarness(t, d);
  const childrenFile = join(d.file, "..", "children.json");
  await until("the harness identity is recorded", async () => {
    let record: { children?: { startedAt?: unknown }[] };
    try {
      record = JSON.parse(await readFile(childrenFile, "utf8")) as {
        children?: { startedAt?: unknown }[];
      };
    } catch {
      return false;
    }
    return typeof record.children?.[0]?.startedAt === "string";
  });

  // Another daemon can claim the runtime while this one stops. Its harness
  // record must survive this daemon's exit, or a later crash loses the pids.
  const replacement = `${JSON.stringify({ pid: process.pid, children: [] })}\n`;
  await writeFile(childrenFile, replacement, { mode: 0o600 });
  await rm(d.file);

  const exit = await d.done;
  assert.equal(exit.code, 0, exit.stderr);
  assert.equal(await gone(harness), true, "the harness outlived the daemon");
  assert.equal(
    await readFile(childrenFile, "utf8"),
    replacement,
    "shutdown deleted the replacement daemon's children record",
  );
});

test("an unrecorded Kapelle listener gets a manual-stop diagnostic", {
  skip: needs("sh"),
}, async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const ready = join(state, "listener-ready.json");
  const script = join(state, "unrecorded-listener.mjs");
  await writeFile(
    script,
    `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const [ready] = process.argv.slice(2);
const server = createServer((_req, res) => {
  res.writeHead(401, { "content-type": "application/json" });
  res.end(JSON.stringify({
    error: { code: "unauthorized", message: "token required" },
  }));
});
server.listen(0, "127.0.0.1", () => {
  writeFileSync(ready, JSON.stringify({ port: server.address().port }));
  console.log("ready");
});
`,
    { mode: 0o600 },
  );
  const listener = spawnCli(t, [ready], script);
  await listener.waitFor("ready");
  const { port } = JSON.parse(await readFile(ready, "utf8")) as {
    port: number;
  };
  assert.ok(listener.child.pid !== undefined);
  const listenerPid = listener.child.pid;
  const bin = join(state, "bin");
  await mkdir(bin);
  // An unscoped query gets another address's pid first. A correctly scoped
  // query gets only the loopback listener that answered the 401 probe.
  await writeFile(
    join(bin, "ss"),
    `#!/bin/sh
case "$*" in
  *"src 127.0.0.1:${port}"*)
    printf 'LISTEN 0 511 127.0.0.1:${port} 0.0.0.0:* users:((listener,pid=${listenerPid},fd=1))\\n'
    ;;
  *)
    printf 'LISTEN 0 511 0.0.0.0:${port} 0.0.0.0:* users:((other,pid=${process.pid},fd=2))\\nLISTEN 0 511 127.0.0.1:${port} 0.0.0.0:* users:((listener,pid=${listenerPid},fd=1))\\n'
    ;;
esac
`,
    { mode: 0o755 },
  );

  const attempted = await exitOf(
    spawnCli(t, ["--port", String(port)], "daemon.ts", {
      ...dirs(runtime, state),
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    }),
  );

  assert.ok(attempted, "the second daemon kept running");
  assert.equal(attempted.code, 1);
  assert.ok(
    attempted.stderr.includes(
      `unrecorded Kapelle daemon (pid ${listener.child.pid})`,
    ),
    attempted.stderr,
  );
  assert.ok(
    attempted.stderr.includes(`kill -TERM ${listener.child.pid}`),
    attempted.stderr,
  );
  assert.equal(
    attempted.stderr.includes(`(pid ${process.pid})`),
    false,
    "an unscoped ss result named the non-loopback listener",
  );
  assert.doesNotMatch(attempted.stderr, /no daemon/i);
  assert.equal(
    alive(listener.child.pid),
    true,
    "the failed start signalled the listener",
  );
});

test("a real daemon's unauthorized reply needs no host pid tools", {
  skip: needs("sh"),
}, async (t) => {
  const first = await boot(t);
  const port = Number(new URL(first.url).port);
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const bin = join(state, "bin");
  await mkdir(bin);
  for (const tool of ["ss", "lsof"]) {
    await writeFile(join(bin, tool), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  }

  const attempted = await exitOf(
    spawnCli(t, ["--port", String(port)], "daemon.ts", {
      ...dirs(runtime, state),
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    }),
  );

  assert.ok(attempted, "the second daemon kept running");
  assert.equal(attempted.code, 1);
  assert.ok(
    attempted.stderr.includes(
      "the port is owned by an unrecorded Kapelle daemon",
    ),
    attempted.stderr,
  );
  assert.ok(
    attempted.stderr.includes("pid could not be identified"),
    attempted.stderr,
  );
  assert.doesNotMatch(attempted.stderr, /kill -TERM/);
  assert.equal(alive(first.pid), true, "the failed start killed the listener");
  assert.equal((await api(first, "GET", "/runs")).status, 200);
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);
});

/** Starts a run whose harness never ends its turn, and returns the pid the
 *  daemon recorded for it in `children.json`. */
async function stalledHarness(t: TestContext, d: Daemon): Promise<number> {
  const cwd = await added(d, await tempDir(t));
  const posted = await api(d, "POST", "/runs", {
    cwd,
    run: mockRun([
      { id: "stuck", prompt: "hi", cmd: `node ${MOCK_AGENT} --scenario stall` },
    ]),
  });
  assert.equal(posted.status, 202, posted.body.error?.message);
  const children = join(d.file, "..", "children.json");
  for (const until = Date.now() + 10_000; Date.now() < until; ) {
    const record = await readFile(children, "utf8").catch(() => null);
    if (record) {
      const [child] = JSON.parse(record).children;
      // Registered before the assertions: a failing assertion must not skip
      // the reap and leave the harness behind.
      t.after(() => {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          // Already gone: nothing left to kill.
        }
      });
      // S14's shape: one file for runs and rooms, told apart by `kind`.
      assert.equal(child.kind, "run");
      assert.equal(child.ownerId, posted.body.id);
      assert.equal(child.unitId, "stuck");
      return child.pid;
    }
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error("children.json never named the harness");
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} cancels every run, stops its harness, removes daemon.json and exits 0`, {
    skip: unixOnly(signal),
  }, async (t) => {
    const d = await boot(t);
    const harness = await stalledHarness(t, d);

    process.kill(d.pid, signal);
    const exit = await d.done;
    assert.equal(exit.code, 0, exit.stderr);
    assert.equal(await gone(harness), true, "the harness outlived the daemon");
    await assert.rejects(readFile(d.file), "daemon.json is removed");
    await assert.rejects(
      readFile(`${d.file}.identity`),
      "the identity is removed with daemon.json",
    );
    await assert.rejects(
      readFile(join(d.file, "..", "children.json")),
      "children.json is removed once no harness is live",
    );
  });
}

test("kill -9 of the daemon mid-turn leaves no harness alive, and the pid on record", async (t) => {
  const d = await boot(t);
  const harness = await stalledHarness(t, d);

  process.kill(d.pid, "SIGKILL");
  await d.done;
  // Nothing in the daemon ran: the harness saw its stdin close and exited.
  assert.equal(await gone(harness), true, "the harness outlived the daemon");
  const record = await readFile(join(d.file, "..", "children.json"), "utf8");
  assert.equal(JSON.parse(record).children[0].pid, harness);
});

test("daemons started together on a stale daemon.json: exactly one listens", async (t) => {
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: dead, port: 1, token: "stale" }),
    { mode: 0o600 },
  );

  const daemons = Array.from({ length: 6 }, () => start(t, runtime));
  const outcomes = await Promise.all(
    daemons.map((d) =>
      Promise.race([
        d.waitFor("listening on ").then(() => "listening"),
        d.done.then((r) => `exited ${r.code}`),
      ]),
    ),
  );
  assert.equal(
    outcomes.filter((o) => o === "listening").length,
    1,
    outcomes.join(", "),
  );
  assert.deepEqual(
    outcomes.filter((o) => o !== "listening"),
    Array(5).fill("exited 1"),
  );
});

test("the strict lock refuses a start while held, and is gone once a start succeeds", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const dir = join(runtime, "kapelle");
  await mkdir(dir, { mode: 0o700 });
  // A stale daemon.json makes a newcomer take the lock path at all; the held
  // lock is another starter mid-replace, so this one must refuse rather than
  // wait (M2-4).
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  await writeFile(
    join(dir, "daemon.json"),
    JSON.stringify({ pid: dead, port: 1, token: "stale" }),
    { mode: 0o600 },
  );
  const lock = join(dir, "daemon.json.lock");
  await mkdir(lock);

  const refused = await exitOf(start(t, runtime));
  assert.ok(refused, "a held lock refuses, it does not listen");
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /another daemon is starting/);
  await stat(lock); // the loser does not remove a lock it did not take
  await rm(lock, { recursive: true, force: true });
  // A start that takes the lock releases it again, so the next one works.
  const first = await boot(t, runtime);
  await assert.rejects(stat(lock), "the winner removed its own lock");
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);

  const second = await boot(t, runtime);
  assert.equal(typeof second.pid, "number");
  process.kill(second.pid, "SIGTERM");
  assert.equal((await second.done).code, 0);
});

test("kapelle daemon start listens, and kapelle daemon add registers a repository", async (t) => {
  const runtime = await tempDir(t);
  const env = dirs(runtime);
  const repo = await tempDir(t);

  const none = await spawnCli(t, ["daemon", "add", repo], "cli.ts", env).done;
  assert.equal(none.code, 1);
  assert.match(none.stderr, /no daemon is listening/);

  const daemon = spawnCli(t, ["daemon", "start", "--port", "0"], "cli.ts", env);
  const died = daemon.done.then((r) => {
    throw new Error(`daemon exited ${r.code}: ${r.stderr}`);
  });
  await Promise.race([daemon.waitFor("listening on "), died]);
  died.catch(() => {});

  const add = await spawnCli(t, ["daemon", "add", repo], "cli.ts", env).done;
  assert.equal(add.code, 0, add.stderr);
  assert.equal(add.stdout.trim(), `added ${await realpath(repo)}`);

  const file = join(runtime, "kapelle", "daemon.json");
  const { port, token, pid } = JSON.parse(await readFile(file, "utf8"));
  const d = { url: `http://127.0.0.1:${port}`, token, pid } as Daemon;
  assert.deepEqual((await api<string[]>(d, "GET", "/repos")).body, [
    await realpath(repo),
  ]);
});

test("kapelle daemon add prints the daemon's refusal message, not an object", async (t) => {
  const runtime = await tempDir(t);
  const env = dirs(runtime);

  const daemon = spawnCli(t, ["daemon", "start", "--port", "0"], "cli.ts", env);
  const died = daemon.done.then((r) => {
    throw new Error(`daemon exited ${r.code}: ${r.stderr}`);
  });
  await Promise.race([daemon.waitFor("listening on "), died]);
  died.catch(() => {});

  // A missing path is refused by the daemon with a `{error:{code,message}}`
  // envelope; the CLI must print `error.message`, not stringify `error`
  // (M5-3, #135).
  const missing = join(await tempDir(t), "typo");
  const refused = await spawnCli(t, ["daemon", "add", missing], "cli.ts", env)
    .done;
  assert.equal(refused.code, 1, refused.stderr);
  assert.match(refused.stderr, /does not exist/);
  assert.doesNotMatch(refused.stderr, /\[object Object\]/);
});

test("kapelle --quiet daemon start starts the daemon, global flags included", async (t) => {
  const runtime = await tempDir(t);
  const daemon = spawnCli(
    t,
    ["--quiet", "daemon", "start", "--port", "0"],
    "cli.ts",
    dirs(runtime),
  );
  const died = daemon.done.then((r) => {
    throw new Error(`daemon exited ${r.code}: ${r.stderr}`);
  });
  await Promise.race([daemon.waitFor("listening on "), died]);
  died.catch(() => {});

  const file = join(runtime, "kapelle", "daemon.json");
  assert.equal(typeof JSON.parse(await readFile(file, "utf8")).pid, "number");
});

test("kapelle daemon add treats a non-object daemon.json as no daemon", async (t) => {
  const runtime = await tempDir(t);
  const dir = join(runtime, "kapelle");
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, "daemon.json"), "null", { mode: 0o600 });

  const r = await spawnCli(
    t,
    ["daemon", "add", "/tmp"],
    "cli.ts",
    dirs(runtime),
  ).done;
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no daemon is listening/);
});

test("kapelle daemon stop sends SIGTERM, waits, and removes the record", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);

  const stop = await spawnCli(t, ["daemon", "stop"], "cli.ts", dirs(runtime))
    .done;
  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(stop.stdout.trim(), `stopped the daemon (pid ${d.pid})`);
  assert.equal((await d.done).code, 0);
  await assert.rejects(readFile(d.file), "daemon.json is removed");
});

test("kapelle daemon stop with no daemon says so and exits 0", async (t) => {
  const runtime = await tempDir(t);

  const stop = await spawnCli(t, ["daemon", "stop"], "cli.ts", dirs(runtime))
    .done;

  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(stop.stdout.trim(), "no daemon is running");
});

test("kapelle daemon stop clears a stale record without claiming a stop", async (t) => {
  const runtime = await tempDir(t);
  const dir = join(runtime, "kapelle");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  assert.ok(dead !== undefined);
  const file = join(dir, "daemon.json");
  await writeFile(
    file,
    JSON.stringify({ pid: dead, port: 1, token: "stale" }),
    { mode: 0o600 },
  );

  const stop = await spawnCli(t, ["daemon", "stop"], "cli.ts", dirs(runtime))
    .done;

  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(stop.stdout.trim(), "no daemon is running");
  await assert.rejects(readFile(file), "the stale record is removed");
});

test("POST /daemon/stop takes the operator key only, then runs the full shutdown (M13-6b)", async (t) => {
  const d = await boot(t);
  const people = join(dirname(d.file), "people.json");
  addPerson("Alice", people);
  const { clearKey } = addPersonKey("alice", "laptop", people);

  const anonymous = await api(d, "POST", "/daemon/stop", undefined, null);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error.code, "unauthorized");
  const person = await api(d, "POST", "/daemon/stop", undefined, clearKey);
  assert.equal(person.status, 403);
  assert.equal(person.body.error.code, "operator_only");
  assert.equal(
    (await api(d, "GET", "/version")).status,
    200,
    "a refused stop stops nothing",
  );

  const operator = await api<DaemonStopReply>(d, "POST", "/daemon/stop");
  assert.equal(operator.status, 202);
  assert.deepEqual(operator.body, { stopping: true });
  const done = await d.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /POST \/daemon\/stop: cancelling .* then exiting/);
  await assert.rejects(readFile(d.file), "daemon.json is removed");
  await assert.rejects(fetch(`${d.url}/version`), "the port is closed");
});

test("a second POST /daemon/stop in flight gets 202 too, and shutdown runs once", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await realpath(await gitRepo(t)));
  const open = await api<RoomReply>(d, "POST", "/rooms", { cwd });
  assert.equal(open.status, 201, open.body.error?.message);

  const { port } = new URL(d.url);
  const socket = connect(Number(port), "127.0.0.1");
  let replies = "";
  try {
    await new Promise<void>((ok, fail) => {
      socket.once("connect", ok);
      socket.once("error", fail);
    });
    await new Promise<void>((ok, fail) => {
      const timeout = setTimeout(
        () => fail(new Error(`only got: ${replies}`)),
        5_000,
      );
      socket.on("data", (chunk) => {
        replies += chunk;
        if ((replies.match(/HTTP\/1\.1 202 /g) ?? []).length === 2) {
          clearTimeout(timeout);
          ok();
        }
      });
      socket.once("error", fail);
      const request =
        "POST /daemon/stop HTTP/1.1\r\n" +
        `Host: 127.0.0.1:${port}\r\n` +
        `Authorization: Bearer ${d.token}\r\n` +
        "Content-Length: 0\r\n\r\n";
      socket.write(request + request);
    });
  } finally {
    socket.destroy();
  }
  assert.equal((replies.match(/HTTP\/1\.1 202 /g) ?? []).length, 2);
  const done = await d.done;
  assert.equal(done.code, 0, done.stderr);
  assert.equal(
    (done.stdout.match(/POST \/daemon\/stop: cancelling/g) ?? []).length,
    1,
  );
  await assert.rejects(readFile(d.file), "daemon.json is removed");
  const record = JSON.parse(
    await readFile(
      join(stateDirFor(cwd), "rooms", open.body.id, "room.json"),
      "utf8",
    ),
  ) as { status: string };
  assert.equal(record.status, "paused");
});

test("kapelle daemon stop on Windows uses the route: the rooms are paused and the record is gone", {
  skip: windowsOnly(),
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await realpath(await gitRepo(t)));
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    agents: [{ cmd: `node ${MOCK_AGENT}`, name: "alice" }],
  });
  assert.equal(open.status, 201, open.body.error?.message);
  assert.equal(open.body.status, "active");

  const stop = await spawnCli(t, ["daemon", "stop"], "cli.ts", dirs(runtime))
    .done;
  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(stop.stdout.trim(), `stopped the daemon (pid ${d.pid})`);
  const done = await d.done;
  assert.equal(done.code, 0);
  // The full shutdown ran, not SIGTERM's instant end.
  assert.match(done.stdout, /POST \/daemon\/stop: cancelling .* then exiting/);
  await assert.rejects(readFile(d.file), "daemon.json is removed");
  const record = JSON.parse(
    await readFile(
      join(stateDirFor(cwd), "rooms", open.body.id, "room.json"),
      "utf8",
    ),
  ) as { status: string };
  assert.equal(record.status, "paused");
});

// --- repos ----------------------------------------------------------------------

test("POST /repos registers the repository root, once, and GET /repos lists it", async (t) => {
  const root = await gitRepo(t, { files: { "pkg/file.txt": "x\n" } });
  const d = await boot(t);

  const sub = await api(d, "POST", "/repos", { path: join(root, "pkg") });
  assert.equal(sub.status, 200);
  assert.equal(sub.body.root, await realpath(root));
  assert.equal((await api(d, "POST", "/repos", { path: root })).status, 200);

  assert.deepEqual((await api(d, "GET", "/repos")).body, [
    await realpath(root),
  ]);
});

test("a folder path starts from the daemon user's home, and GET /folders lists one (M11-5)", async (t) => {
  const home = await realpath(await tempDir(t));
  await rename(await gitRepo(t), join(home, "app"));
  const repo = await realpath(join(home, "app"));
  await mkdir(join(home, "src"));
  await mkdir(join(home, ".hidden"));
  await writeFile(join(home, "notes.md"), "");
  // `os.homedir()` reads `USERPROFILE` on Windows and `HOME` elsewhere.
  const d = await boot(t, undefined, [], undefined, {
    HOME: home,
    USERPROFILE: home,
  });

  // `~/…` and a relative path both start from the daemon's home.
  for (const path of ["~/app", "app"]) {
    const added = await api(d, "POST", "/repos", { path });
    assert.equal(added.status, 200, path);
    assert.equal(added.body.root, repo);
  }

  // Folders and hidden ones; no file.
  for (const path of ["~", ".", home]) {
    const listed = await api(
      d,
      "GET",
      `/folders?path=${encodeURIComponent(path)}`,
    );
    assert.equal(listed.status, 200, path);
    assert.deepEqual(listed.body, {
      path: home,
      folders: [".hidden", "app", "src"],
    });
  }
  const missing = await api(d, "GET", "/folders?path=nope");
  assert.equal(missing.status, 400);
  assert.match(missing.body.error.message, /nope does not exist/);
  assert.equal((await api(d, "GET", "/folders")).status, 400);
});

test("a link to a folder is a folder, and a broken link is left out (M11-5)", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const home = await realpath(await tempDir(t));
  const repo = await realpath(await gitRepo(t));
  await symlink(repo, join(home, "app"));
  await symlink(join(home, "gone"), join(home, "broken"));
  const d = await boot(t, undefined, [], undefined, { HOME: home });

  const added = await api(d, "POST", "/repos", { path: "~/app" });
  assert.equal(added.status, 200);
  assert.equal(added.body.root, repo);
  const listed = await api(d, "GET", "/folders?path=~");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body, { path: home, folders: ["app"] });
});

test("a typed home path with the platform separator resolves under the daemon user's home (#640)", async (t) => {
  const home = await realpath(await tempDir(t));
  const app = join(home, "src", "app");
  await mkdir(join(app, "child"), { recursive: true });
  // `os.homedir()` reads `USERPROFILE` on Windows and `HOME` elsewhere.
  const d = await boot(t, undefined, [], undefined, {
    HOME: home,
    USERPROFILE: home,
  });
  // The platform separator gives `~\src\app` on Windows, `~/src/app` elsewhere.
  const typed = join("~", "src", "app");
  const listed = await api<FolderList>(
    d,
    "GET",
    `/folders?path=${encodeURIComponent(typed)}`,
  );
  assert.equal(listed.status, 200, typed);
  assert.deepEqual(listed.body, { path: app, folders: ["child"] }, typed);
});

test("GET /folders refuses a folder it cannot read (M11-5)", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root reads any mode"),
}, async (t) => {
  const home = await realpath(await tempDir(t));
  const locked = join(home, "locked");
  await mkdir(locked);
  const d = await boot(t, undefined, [], undefined, { HOME: home });
  await chmod(locked, 0o000);
  try {
    const denied = await api<ErrorReply>(
      d,
      "GET",
      `/folders?path=${encodeURIComponent(locked)}`,
    );
    assert.equal(denied.status, 400);
    assert.equal(denied.body.error.code, "invalid_request");
  } finally {
    await chmod(locked, 0o700);
  }
});

test("POST /repos refuses an empty or missing path, and registers none", async (t) => {
  const d = await boot(t);

  const empty = await api(d, "POST", "/repos", { path: "" });
  assert.equal(empty.status, 400);
  assert.match(empty.body.error.message, /must be a folder path/);

  const missing = await api(d, "POST", "/repos", {
    path: join(await tempDir(t), "typo"),
  });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error.message, /does not exist/);

  assert.deepEqual((await api(d, "GET", "/repos")).body, []);
});

// #129: `.kapelle/` used to have to be gitignored, on pain of a 409. It no
// longer holds any state the daemon writes, so both an untracked and a
// tracked `.kapelle/` are accepted.
test("POST /repos accepts a repository whose .kapelle/ is untracked", async (t) => {
  const d = await boot(t);
  const root = await gitRepo(t);
  await mkdir(join(root, ".kapelle"), { recursive: true });
  // A file inside, so git can actually see the directory: an empty one is
  // invisible and would make this test's name a proxy.
  await writeFile(join(root, ".kapelle", "notes.txt"), "untracked\n");

  const res = await api(d, "POST", "/repos", { path: root });

  assert.equal(res.status, 200);
  assert.deepEqual((await api(d, "GET", "/repos")).body, [
    await realpath(root),
  ]);
});

test("POST /repos accepts a repository with a tracked .kapelle/config.json", async (t) => {
  const d = await boot(t);
  const root = await gitRepo(t, { files: { ".kapelle/config.json": "{}\n" } });

  const res = await api(d, "POST", "/repos", { path: root });

  assert.equal(res.status, 200);
  assert.deepEqual((await api(d, "GET", "/repos")).body, [
    await realpath(root),
  ]);
});

test("GET and PATCH /config show and save an added repository's project config (M10-5)", async (t) => {
  const d = await boot(t, undefined, [], undefined, {
    KAPELLE_TTL_MS: "5000",
  });
  const root = await realpath(
    await gitRepo(t, {
      files: {
        ".kapelle/config.json": '{"ttlMs": 60000, "stallIdleMs": 1000}',
      },
    }),
  );
  const q = `/config?cwd=${encodeURIComponent(root)}`;

  const unadded = await api(d, "GET", q);
  assert.equal(unadded.status, 403);
  assert.equal(unadded.body.error.code, "repo_not_added");
  const unaddedSave = await api(d, "PATCH", q, { maxConcurrency: 2 });
  assert.equal(unaddedSave.body.error.code, "repo_not_added");

  await added(d, root);
  const view = await api<ConfigView>(d, "GET", q);
  assert.equal(view.status, 200);
  assert.equal(view.body.root, root);
  assert.equal(view.body.path, join(root, ".kapelle", "config.json"));
  const source = (v: ConfigView) =>
    Object.fromEntries(v.rows.map((r) => [r.key, r.source]));
  assert.deepEqual(source(view.body), {
    stallIdleMs: "config",
    stallRepeatCount: "default",
    ttlMs: "env",
    maxConcurrency: "default",
    retentionMs: "default",
    orchestratorTurnCap: "default",
    linkPaths: "default",
  });

  const saved = await api<ConfigView>(d, "PATCH", q, {
    maxConcurrency: 2,
    stallIdleMs: null,
    linkPaths: ["node_modules"],
  });
  assert.equal(saved.status, 200);
  assert.equal(source(saved.body).maxConcurrency, "config");
  assert.equal(source(saved.body).stallIdleMs, "default");
  assert.deepEqual(
    JSON.parse(await readFile(join(root, ".kapelle", "config.json"), "utf8")),
    { ttlMs: 60000, maxConcurrency: 2, linkPaths: ["node_modules"] },
  );

  // D1: a tracked path is refused at once, as POST /repos refuses it.
  const before = await readFile(join(root, ".kapelle", "config.json"), "utf8");
  const tracked = await api(d, "PATCH", q, { linkPaths: ["README.md"] });
  assert.equal(tracked.status, 400);
  assert.equal(tracked.body.error.code, "invalid_config");
  const daemonWide = await api(d, "PATCH", q, { port: 1 });
  assert.equal(daemonWide.body.error.code, "invalid_request");
  assert.equal(
    await readFile(join(root, ".kapelle", "config.json"), "utf8"),
    before,
  );
});

test("GET /config shows a safe invalid file, and PUT replaces it (#504)", async (t) => {
  const d = await boot(t, undefined, [], undefined, {
    KAPELLE_TTL_MS: "5000",
  });
  const root = await realpath(await gitRepo(t));
  await added(d, root);
  await mkdir(join(root, ".kapelle"));
  const path = join(root, ".kapelle", "config.json");
  await writeFile(path, '{"ttlMs": "soon"}', { mode: 0o644 });
  const q = `/config?cwd=${encodeURIComponent(root)}`;

  const view = await api<ConfigView>(d, "GET", q);
  assert.equal(view.status, 200);
  assert.match(view.body.invalid ?? "", /"ttlMs"/);
  assert.deepEqual(
    view.body.rows.map((r) => [r.key, r.source]),
    [
      ["stallIdleMs", "default"],
      ["stallRepeatCount", "default"],
      ["ttlMs", "env"],
      ["maxConcurrency", "default"],
      ["retentionMs", "default"],
      ["orchestratorTurnCap", "default"],
      ["linkPaths", "default"],
    ],
  );

  // PATCH still only merges a valid file; a replacement is explicit.
  const merge = await api(d, "PATCH", q, { maxConcurrency: 2 });
  assert.equal(merge.status, 400);
  assert.equal(merge.body.error.code, "invalid_config");
  assert.equal(await readFile(path, "utf8"), '{"ttlMs": "soon"}');

  const saved = await api<ConfigView>(d, "PUT", q, { maxConcurrency: 2 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.invalid, undefined);
  assert.equal(
    await readFile(path, "utf8"),
    `${JSON.stringify({ maxConcurrency: 2 }, null, 2)}\n`,
  );
});

test("PUT /config refuses bad content, links and unsafe paths, and writes nothing (#504)", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const d = await boot(t);
  const root = await realpath(await gitRepo(t));
  await added(d, root);
  await mkdir(join(root, ".kapelle"));
  const path = join(root, ".kapelle", "config.json");
  const q = `/config?cwd=${encodeURIComponent(root)}`;
  const writeInvalid = () =>
    writeFile(path, '{"ttlMs": "soon"}', { mode: 0o644 });

  await writeInvalid();
  const badValue = await api(d, "PUT", q, { maxConcurrency: 0 });
  assert.equal(badValue.status, 400);
  assert.equal(badValue.body.error.code, "invalid_config");
  assert.equal(await readFile(path, "utf8"), '{"ttlMs": "soon"}');

  const tracked = await api(d, "PUT", q, { linkPaths: ["README.md"] });
  assert.equal(tracked.status, 400);
  assert.equal(tracked.body.error.code, "invalid_config");
  assert.equal(await readFile(path, "utf8"), '{"ttlMs": "soon"}');

  const elsewhere = await tempDir(t);
  const planted = join(elsewhere, "planted.json");
  await writeFile(planted, '{"ttlMs": "soon"}', { mode: 0o644 });
  await rm(path);
  await symlink(planted, path);
  const linkedFile = await api(d, "PUT", q, { maxConcurrency: 2 });
  assert.equal(linkedFile.status, 400);
  assert.equal(linkedFile.body.error.code, "invalid_config");
  assert.equal((await lstat(path)).isSymbolicLink(), true);
  assert.equal(await readFile(planted, "utf8"), '{"ttlMs": "soon"}');

  await rm(path);
  await writeInvalid();
  await chmod(path, 0o666);
  const unsafeMode = await api(d, "PUT", q, { maxConcurrency: 2 });
  assert.equal(unsafeMode.status, 400);
  assert.equal(unsafeMode.body.error.code, "invalid_config");
  assert.equal(await readFile(path, "utf8"), '{"ttlMs": "soon"}');

  await rm(join(root, ".kapelle"), { recursive: true });
  const linkedConfig = await tempDir(t);
  const linkedTarget = join(linkedConfig, "config.json");
  await writeFile(linkedTarget, '{"ttlMs": "soon"}', { mode: 0o644 });
  await symlink(linkedConfig, join(root, ".kapelle"));
  const linkedFolderRead = await api(d, "GET", q);
  assert.equal(linkedFolderRead.status, 400);
  assert.equal(linkedFolderRead.body.error.code, "invalid_config");
  const linkedFolder = await api(d, "PUT", q, { maxConcurrency: 2 });
  assert.equal(linkedFolder.status, 400);
  assert.equal(linkedFolder.body.error.code, "invalid_config");
  assert.equal(await readFile(linkedTarget, "utf8"), '{"ttlMs": "soon"}');
});

test("PUT /config refuses a file it cannot read before writing (#504)", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root reads any mode"),
}, async (t) => {
  const d = await boot(t);
  const root = await realpath(await gitRepo(t));
  await added(d, root);
  await mkdir(join(root, ".kapelle"));
  const path = join(root, ".kapelle", "config.json");
  await writeFile(path, '{"ttlMs": "soon"}', { mode: 0o644 });
  await chmod(path, 0o200);
  const q = `/config?cwd=${encodeURIComponent(root)}`;

  // GET /config cannot show it, so a replacement would be written and then
  // refused while answering the view. PUT must refuse it before writing.
  const res = await api(d, "PUT", q, { maxConcurrency: 2 });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "invalid_config");
  await chmod(path, 0o644);
  assert.equal(await readFile(path, "utf8"), '{"ttlMs": "soon"}');
});

test("POST /runs in a folder never added is 403, and starts nothing", async (t) => {
  const d = await boot(t);
  const r = await api(d, "POST", "/runs", {
    cwd: await tempDir(t),
    run: mockRun([{ id: "one", prompt: "hi" }]),
  });

  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "repo_not_added");
  assert.match(r.body.error.message, /POST \/repos/);
  assert.deepEqual((await api(d, "GET", "/runs")).body, []);
});

// Membership before validation: a never-added folder must not leak whether
// its run body would have passed the validator (#129 scoping — "both
// handlers' remaining refusal order is asserted").
test("POST /runs checks membership before the run body: 403, not 400", async (t) => {
  const d = await boot(t);
  const r = await api(d, "POST", "/runs", {
    cwd: await tempDir(t),
    run: { tasks: [] },
  });

  assert.equal(r.status, 403);
  assert.match(r.body.error.message, /POST \/repos/);
  assert.deepEqual((await api(d, "GET", "/runs")).body, []);
});

// --- across a restart (M2-6, #36) -------------------------------------------

test("a relative XDG_RUNTIME_DIR falls back to the temp dir, never the cwd", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const tmp = await tempDir(t);
  const state = await tempDir(t);
  // `TMPDIR` so the fallback lands here and not in the developer's real
  // per-user directory, where it would meet their running daemon's lock.
  // A relative value used to be taken at face value, which put the **token**
  // under the daemon's cwd — this repository, for `kapelle daemon start`,
  // where a checkout could commit a stray `rel/`.
  const d = start(t, "rel/rt", [], state, { TMPDIR: tmp });
  const died = d.done.then((r) => {
    throw new Error(`daemon exited ${r.code}: ${r.stderr}`);
  });
  await Promise.race([d.waitFor("listening on "), died]);
  died.catch(() => {});

  const fallback = join(tmp, `kapelle-${userInfo().uid}`, "daemon.json");
  assert.equal((await stat(fallback)).mode & 0o777, 0o600);
  assert.equal(
    existsSync(join(REPO, "rel")),
    false,
    "a relative runtime dir must not be taken at face value",
  );
});

test("an empty XDG_STATE_HOME falls back to ~/.local/state", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const runtime = await tempDir(t);
  const home = await tempDir(t);
  // `XDG_STATE_HOME=""` is unset per the XDG spec. A nullish check would
  // instead resolve to a relative `./kapelle` beside the daemon's cwd.
  const d = await boot(t, runtime, [], runtime, {
    XDG_STATE_HOME: "",
    HOME: home,
  });
  const root = await realpath(await added(d, await gitRepo(t)));
  assert.deepEqual((await api<string[]>(d, "GET", "/repos")).body, [root]);

  const fallback = join(home, ".local", "state", "kapelle", "repos.json");
  assert.equal(
    (await stat(fallback)).mode & 0o777,
    0o600,
    "the repo list should land under $HOME/.local/state",
  );
  process.kill(d.pid, "SIGTERM");
  assert.equal((await d.done).code, 0);
});

test("a user-level config supplies the port when no flag does", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const config = await tempDir(t);
  await mkdir(join(config, "kapelle"), { recursive: true });
  await writeFile(
    join(config, "kapelle", "config.json"),
    JSON.stringify({ port: 0 }),
    { mode: 0o644 },
  );

  const d = spawnCli(t, [], "daemon.ts", {
    ...dirs(runtime),
    XDG_CONFIG_HOME: config,
  });
  await d.waitFor("listening on ");
  const { port } = JSON.parse(
    await readFile(join(runtime, "kapelle", "daemon.json"), "utf8"),
  );
  assert.ok(port > 0, "port 0 from the config should have bound an ephemeral");
  // daemon.ts's DEFAULT_PORT is 4719; a different port proves the file, not
  // the built-in default, supplied the value.
  assert.notEqual(port, 4719, "the config's port 0 must beat the 4719 default");
  d.child.kill("SIGTERM");
  assert.equal((await d.done).code, 0);
});

test("a --port flag still wins over the user config", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const config = await tempDir(t);
  await mkdir(join(config, "kapelle"), { recursive: true });
  // Port 1 would fail for a non-root process and succeed for root, so the
  // assertion is `not 1`: the flag's ephemeral bind is the only way either
  // process reaches a listening state without landing on the config's port.
  await writeFile(
    join(config, "kapelle", "config.json"),
    JSON.stringify({ port: 1 }),
    { mode: 0o644 },
  );
  const d = spawnCli(t, ["--port", "0"], "daemon.ts", {
    ...dirs(runtime),
    XDG_CONFIG_HOME: config,
  });
  await d.waitFor("listening on ");
  const { port } = JSON.parse(
    await readFile(join(runtime, "kapelle", "daemon.json"), "utf8"),
  );
  assert.notEqual(port, 1);
  d.child.kill("SIGTERM");
  assert.equal((await d.done).code, 0);
});

test("KAPELLE_PORT wins over the user config", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const config = await tempDir(t);
  await mkdir(join(config, "kapelle"), { recursive: true });
  // Port 1 fails for a non-root process; `not 1` also catches a root process
  // actually binding the user file's value instead of the env's ephemeral 0.
  await writeFile(
    join(config, "kapelle", "config.json"),
    JSON.stringify({ port: 1 }),
    { mode: 0o644 },
  );
  const d = spawnCli(t, [], "daemon.ts", {
    ...dirs(runtime),
    XDG_CONFIG_HOME: config,
    KAPELLE_PORT: "0",
  });
  await d.waitFor("listening on ");
  const { port } = JSON.parse(
    await readFile(join(runtime, "kapelle", "daemon.json"), "utf8"),
  );
  assert.notEqual(port, 1, "the env's port 0 must beat the user file's 1");
  d.child.kill("SIGTERM");
  assert.equal((await d.done).code, 0);
});

test("a --port flag wins over KAPELLE_PORT", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const d = spawnCli(t, ["--port", "0"], "daemon.ts", {
    ...dirs(runtime),
    KAPELLE_PORT: "1",
  });
  await d.waitFor("listening on ");
  const { port } = JSON.parse(
    await readFile(join(runtime, "kapelle", "daemon.json"), "utf8"),
  );
  assert.notEqual(port, 1, "the flag's port 0 must beat the env's 1");
  d.child.kill("SIGTERM");
  assert.equal((await d.done).code, 0);
});

test("a bad user config refuses the start, naming the key", async (t) => {
  const runtime = await tempDir(t);
  const config = await tempDir(t);
  await mkdir(join(config, "kapelle"), { recursive: true });
  await writeFile(
    join(config, "kapelle", "config.json"),
    JSON.stringify({ port: "soon" }),
    { mode: 0o644 },
  );
  const d = spawnCli(t, [], "daemon.ts", {
    ...dirs(runtime),
    XDG_CONFIG_HOME: config,
  });
  const exit = await exitOf(d);
  assert.ok(exit, "the daemon should have refused to start");
  assert.equal(exit.code, 1);
  assert.match(exit.stderr, /"port" must be a whole number/);
});

test("a bad KAPELLE_* value refuses the start", async (t) => {
  const runtime = await tempDir(t);
  const d = spawnCli(t, ["--port", "0"], "daemon.ts", {
    ...dirs(runtime),
    KAPELLE_TTL_MS: "soon",
  });
  const exit = await exitOf(d);
  assert.ok(exit, "the daemon should have refused to start");
  assert.equal(exit.code, 1);
  assert.match(exit.stderr, /KAPELLE_TTL_MS must be a number/);
});

test("an unknown KAPELLE_* name warns but does not stop the start", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const d = spawnCli(t, ["--port", "0"], "daemon.ts", {
    ...dirs(runtime),
    KAPELLE_NOT_A_KNOB: "1",
  });
  await d.waitFor("listening on ");
  d.child.kill("SIGTERM");
  const result = await d.done;
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /KAPELLE_NOT_A_KNOB/);
});

test("a bad project config is refused at add, and the daemon keeps serving", async (t) => {
  const d = await boot(t);
  const root = await gitRepo(t);
  await mkdir(join(root, ".kapelle"), { recursive: true });
  await writeFile(
    join(root, ".kapelle", "config.json"),
    JSON.stringify({ stallIdle: 1 }),
    { mode: 0o644 },
  );

  const refused = await api(d, "POST", "/repos", { path: root });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "invalid_config");
  assert.match(refused.body.error.message, /unknown key "stallIdle"/);

  const list = await api<unknown[]>(d, "GET", "/repos");
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body));
});

test("a project config is re-read per run, and its error is the run's 400", async (t) => {
  const d = await boot(t);
  const root = await added(d, await gitRepo(t));
  await mkdir(join(root, ".kapelle"), { recursive: true });
  await writeFile(
    join(root, ".kapelle", "config.json"),
    JSON.stringify({ ttlMs: "soon" }),
    { mode: 0o644 },
  );

  const refused = await api(d, "POST", "/runs", {
    cwd: root,
    run: mockRun([{ id: "one", prompt: "hi" }]),
  });
  assert.equal(refused.status, 400);
  // The config's code, not the run file's: the fix is in the repository.
  assert.equal(refused.body.error.code, "invalid_config");
  assert.match(refused.body.error.message, /"ttlMs" must be a whole number/);
});

test("a tracked linkPaths entry is refused at add, naming the entry", async (t) => {
  const d = await boot(t);
  const root = await gitRepo(t, {
    files: {
      ".kapelle/config.json": `${JSON.stringify({ linkPaths: ["README.md"] })}\n`,
    },
  });

  const refused = await api(d, "POST", "/repos", { path: root });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "invalid_config");
  assert.match(
    refused.body.error.message,
    /"linkPaths\[0\]" is tracked by git/,
  );
  // Not a `RegExp`: a Windows path is full of `\`.
  assert.ok(
    refused.body.error.message.includes(
      join(await realpath(root), ".kapelle", "config.json"),
    ),
    refused.body.error.message,
  );
});

test("a linkPaths entry tracked after add refuses the run's 400", async (t) => {
  const d = await boot(t);
  const root = await added(d, await gitRepo(t));
  await mkdir(join(root, ".kapelle"), { recursive: true });
  await writeFile(
    join(root, ".kapelle", "config.json"),
    JSON.stringify({ linkPaths: ["README.md"] }),
    { mode: 0o644 },
  );

  const refused = await api(d, "POST", "/runs", {
    cwd: root,
    run: mockRun([{ id: "one", prompt: "hi" }]),
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "invalid_config");
  assert.match(refused.body.error.message, /tracked by git/);
});

test("a bad run body is invalid_run before a bad linkPaths is invalid_config", async (t) => {
  const d = await boot(t);
  const root = await added(d, await gitRepo(t));
  await mkdir(join(root, ".kapelle"), { recursive: true });
  await writeFile(
    join(root, ".kapelle", "config.json"),
    JSON.stringify({ linkPaths: ["README.md"] }),
    { mode: 0o644 },
  );

  const refused = await api(d, "POST", "/runs", { cwd: root, run: {} });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "invalid_run");
});

test("a linkPaths entry tracked after add refuses a room's open", async (t) => {
  const d = await boot(t);
  const root = await added(d, await gitRepo(t));
  await mkdir(join(root, ".kapelle"), { recursive: true });
  await writeFile(
    join(root, ".kapelle", "config.json"),
    JSON.stringify({ linkPaths: ["README.md"] }),
    { mode: 0o644 },
  );

  const refused = await api(d, "POST", "/rooms", { cwd: root });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "invalid_config");
  assert.match(refused.body.error.message, /tracked by git/);
});

test("an escaping link entry refuses add, run and room as invalid_config (#311)", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const d = await boot(t);
  const outside = await tempDir(t);
  const config = `${JSON.stringify({ linkPaths: ["node_modules"] })}\n`;
  const withLinks = async () => {
    const root = await gitRepo(t, {
      ignore: "node_modules/\n",
      files: { ".kapelle/config.json": config },
    });
    await mkdir(join(root, "node_modules"), { recursive: true });
    return root;
  };

  // Bad before the repository is added.
  const bad = await withLinks();
  await symlink(outside, join(bad, "node_modules", "ssh"));
  const add = await api(d, "POST", "/repos", { path: bad });
  assert.equal(add.status, 400);
  assert.equal(add.body.error.code, "invalid_config");
  assert.match(
    add.body.error.message,
    /"linkPaths\[0\]" entry "ssh" resolves outside/,
  );

  // Added clean, then a link is planted: a run and a room refuse before either starts.
  const root = await added(d, await withLinks());
  await symlink(outside, join(root, "node_modules", "ssh"));

  const run = await api(d, "POST", "/runs", {
    cwd: root,
    run: mockRun([{ id: "one", prompt: "hi" }]),
  });
  assert.equal(run.status, 400);
  assert.equal(run.body.error.code, "invalid_config");
  assert.match(run.body.error.message, /entry "ssh" resolves outside/);

  const room = await api(d, "POST", "/rooms", { cwd: root });
  assert.equal(room.status, 400);
  assert.equal(room.body.error.code, "invalid_config");
  assert.match(room.body.error.message, /entry "ssh" resolves outside/);
});

test("a room opened over HTTP gets the configured links", async (t) => {
  const d = await boot(t);
  const root = await added(
    d,
    await gitRepo(t, {
      ignore: "node_modules/\n",
      files: {
        ".kapelle/config.json": `${JSON.stringify({ linkPaths: ["node_modules"] })}\n`,
      },
    }),
  );
  await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(root, "node_modules", "pkg", "index.js"), "module\n");

  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd: root,
    agents: [{ cmd: `node ${MOCK_AGENT}`, name: "alice" }],
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const alice = open.body.participants[0];
  assert.ok(alice);
  assert.equal(
    (await lstat(join(alice.worktree, "node_modules"))).isDirectory(),
    true,
  );
  assert.equal(
    (await lstat(join(alice.worktree, "node_modules", "pkg"))).isSymbolicLink(),
    true,
  );
});

// --- room commands (M4-5) -----------------------------------------------------

test("GET /harnesses lists every harness the daemon can launch, and which were measured", async (t) => {
  const d = await boot(t);
  const r = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.harnesses.map(({ id, measured }) => ({ id, measured })),
    Object.entries(AGENTS).map(([id, a]) => ({
      id,
      measured: a.measured !== undefined,
    })),
  );
  // M9 D2: the registry keeps only measured harnesses.
  assert.ok(r.body.harnesses.every((h) => h.measured));
});

const stateOf = (r: HarnessesReply, id: string) =>
  r.harnesses.find((h) => h.id === id)?.state;

test("the daemon finds the agents on its own PATH, saves the find, and keeps done (M9-3)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  const { d, runtime } = await bootFinding(t, bin);
  const r = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(r.status, 200);
  assert.equal(r.body.done, false);
  assert.deepEqual(
    Object.fromEntries(r.body.harnesses.map((h) => [h.id, h.state])),
    {
      opencode: "ready",
      pi: "ready",
      claude: "main_only",
      copilot: "not_installed",
      codex: "not_installed",
      kimi: "ready",
    },
  );
  assert.match(
    r.body.harnesses.find((h) => h.id === "pi")?.warning ?? "",
    /pi-acp 0\.0\.33/,
  );
  assert.ok(existsSync(join(runtime, "kapelle", "harnesses.json")));

  const done = await api<HarnessesReply>(d, "POST", "/harnesses/done");
  assert.equal(done.status, 200);
  assert.equal(done.body.done, true);

  // The person installs claude's ACP program. A GET reads the saved find;
  // a POST finds again, and keeps "done".
  await writeFile(join(bin, "claude-agent-acp"), "#!/bin/sh\necho 0.89.1\n", {
    mode: 0o755,
  });
  const saved = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(stateOf(saved.body, "claude"), "main_only");
  const again = await api<HarnessesReply>(d, "POST", "/harnesses");
  assert.equal(again.status, 200);
  assert.equal(stateOf(again.body, "claude"), "ready");
  assert.equal(again.body.done, true);
  assert.notEqual(again.body.checkedAt, r.body.checkedAt);

  // `kapelle setup` finds again and prints the list; it does not say done.
  await rm(join(bin, "claude-agent-acp"));
  const cli = await spawnCli(t, ["setup"], "cli.ts", {
    XDG_RUNTIME_DIR: runtime,
  }).done;
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(
    cli.stdout,
    /^claude +claude 2\.1\.307; needs claude-agent-acp: npm i -g @agentclientprotocol\/claude-agent-acp@0\.89\.1$/m,
  );
  assert.match(
    cli.stdout,
    /^codex +not installed: no codex on the daemon's PATH$/m,
  );
  assert.match(cli.stdout, /^! pi-acp 0\.0\.33 is not the build/m);
  const after = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(stateOf(after.body, "claude"), "main_only");
  assert.equal(after.body.done, true);
});

test("a find keeps done when an incomplete saved file forces it (M9-3)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  const { d, runtime } = await bootFinding(t, bin);
  const first = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(first.status, 200);
  assert.equal(first.body.done, false);
  assert.equal(
    (await api<HarnessesReply>(d, "POST", "/harnesses/done")).body.done,
    true,
  );

  // A later registry has an agent the saved file does not: readSetup calls
  // the file incomplete and the next GET finds again. That must not reset
  // the person's "done".
  const file = join(runtime, "kapelle", "harnesses.json");
  const saved = JSON.parse(await readFile(file, "utf8")) as HarnessesReply & {
    found: Record<string, unknown>;
  };
  delete saved.found.kimi;
  await writeFile(file, JSON.stringify(saved));

  const again = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(again.status, 200);
  assert.equal(again.body.done, true);
  assert.equal(stateOf(again.body, "kimi"), "ready");
  const rewritten = JSON.parse(await readFile(file, "utf8")) as {
    done: unknown;
  };
  assert.equal(rewritten.done, true);
});

/** `POST /harnesses/install` with `body`, every NDJSON line read. */
async function install(d: Daemon, body: unknown) {
  const res = await fetch(`${d.url}/harnesses/install`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${d.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    return {
      status: res.status,
      error: (JSON.parse(text) as ErrorReply).error,
    };
  }
  assert.equal(res.headers.get("content-type"), "application/x-ndjson");
  const lines = text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as InstallLine);
  const last = lines.at(-1) as InstallResult;
  const output = lines.map((l) => ("output" in l ? l.output : "")).join("");
  return { status: res.status, lines, last, output };
}

/** Where `cmd` is: a fake program on a bare `PATH` names its tools in full. */
const absolute = (cmd: string) =>
  spawnSync("sh", ["-c", `command -v ${cmd}`], {
    encoding: "utf8",
  }).stdout.trim();

const CLAUDE_PIN = "npm i -g @agentclientprotocol/claude-agent-acp@0.89.1";

test("POST /harnesses/install runs the pinned npm command, streams its output, and finds again (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin);
  const { d } = await bootFinding(t, bin);
  const before = await api<HarnessesReply>(d, "GET", "/harnesses");
  const claude = before.body.harnesses.find((h) => h.id === "claude");
  assert.equal(claude?.state, "main_only");
  // The list shows the very command the install runs.
  assert.equal(claude?.install, CLAUDE_PIN);

  const r = await install(d, { ids: ["claude", "claude"] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.lines?.[0], { id: "claude", command: CLAUDE_PIN });
  assert.match(r.output ?? "", /added 1 package/);
  assert.deepEqual(r.last?.failed, []);
  assert.equal(stateOf(r.last?.setup as HarnessesReply, "claude"), "ready");
  assert.equal(
    r.last?.setup.harnesses.find((h) => h.id === "claude")?.warning,
    undefined,
  );
  // One npm, with the pin from the registry, and the duplicate id dropped.
  assert.equal(
    await readFile(join(bin, "npm.argv"), "utf8"),
    "i -g @agentclientprotocol/claude-agent-acp@0.89.1\n",
  );
});

test("POST /harnesses/install runs the checked agents one after the other (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await writeFile(join(bin, "codex"), "#!/bin/sh\necho 1.0.0\n", {
    mode: 0o755,
  });
  await rm(join(bin, "codex-acp"));
  const log = join(bin, "npm.log");
  const claudeAcp = join(bin, "claude-agent-acp");
  const codexAcp = join(bin, "codex-acp");
  const claude = "i -g @agentclientprotocol/claude-agent-acp@0.89.1";
  const codex = "i -g @agentclientprotocol/codex-acp@2.2.2";
  const installProgram = (file: string, version: string) =>
    `printf '#!/bin/sh\\necho ${version}\\n' > "${file}"\n` +
    `${absolute("chmod")} 755 "${file}"`;
  await writeFile(
    join(bin, "npm"),
    '#!/bin/sh\nargs="$*"\n' +
      `echo "start $args" >> "${log}"\n${absolute("sleep")} 0.1\n` +
      `if [ "$args" = "${claude}" ]; then\n${installProgram(claudeAcp, "0.89.1")}\n` +
      `elif [ "$args" = "${codex}" ]; then\n${installProgram(codexAcp, "2.2.2")}\nfi\n` +
      `echo "end $args" >> "${log}"\n`,
    { mode: 0o755 },
  );
  const { d } = await bootFinding(t, bin);
  const before = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(stateOf(before.body, "claude"), "main_only");
  assert.equal(stateOf(before.body, "codex"), "main_only");

  const r = await install(d, { ids: ["claude", "codex"] });
  assert.deepEqual(r.last?.failed, []);
  assert.equal(stateOf(r.last?.setup as HarnessesReply, "claude"), "ready");
  assert.equal(stateOf(r.last?.setup as HarnessesReply, "codex"), "ready");
  assert.equal(
    await readFile(log, "utf8"),
    `start ${claude}\nend ${claude}\nstart ${codex}\nend ${codex}\n`,
  );
});

test("the install's find starts after npm, not with one already in flight (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin, { hold: true });
  // The last setup entry's probe can start only after every onPath lookup.
  // Holding it open keeps the stale find in flight while npm installs.
  const started = join(bin, "version-started");
  const hold = join(bin, "version-hold");
  const lastSetup = Object.entries(AGENTS).findLast(([, a]) => a.setup);
  assert.ok(lastSetup?.[1].setup);
  await writeFile(
    join(bin, lastSetup[1].setup.program),
    `#!/bin/sh\n${absolute("touch")} "${started}"\n` +
      `while [ -e "${hold}" ]; do ${absolute("sleep")} 0.05; done\n` +
      'echo "2.10.2"\n',
    { mode: 0o755 },
  );
  const { d } = await bootFinding(t, bin);
  const installing = install(d, { ids: ["claude"] });
  await until("npm to start", () => existsSync(join(bin, "npm.argv")));
  // The install's own find has ended. Hold the stale probe open, so the
  // stale find is still in flight when npm writes claude-agent-acp.
  await writeFile(hold, "");
  await rm(started, { force: true });
  // This find snapshots PATH before npm writes claude-agent-acp.
  const before = api<HarnessesReply>(d, "POST", "/harnesses");
  await until("the stale find to start", () => existsSync(started));
  await writeFile(join(bin, "go"), "");
  await until("npm to write the acp program", () =>
    existsSync(join(bin, "claude-agent-acp")),
  );
  await rm(hold);
  const [r, stale] = await Promise.all([installing, before]);
  assert.equal(stale.status, 200);
  assert.equal(stateOf(stale.body, "claude"), "main_only");
  assert.equal(stateOf(r.last?.setup as HarnessesReply, "claude"), "ready");
});

test("the install stream reaches a chat before npm ends, and a chat that leaves does not stop npm (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin, { hold: true });
  const { d } = await bootFinding(t, bin);
  const res = await fetch(`${d.url}/harnesses/install`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${d.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ ids: ["claude"] }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/x-ndjson");
  const reader = res.body?.getReader();
  assert.ok(reader);
  const decoder = new TextDecoder();
  let buffered = "";
  const readLine = async () => {
    for (;;) {
      const at = buffered.indexOf("\n");
      if (at >= 0) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        return line;
      }
      const { done, value } = await reader.read();
      assert.equal(done, false);
      buffered += decoder.decode(value, { stream: true });
    }
  };
  assert.deepEqual(JSON.parse(await readLine()), {
    id: "claude",
    command: CLAUDE_PIN,
  });
  const output = JSON.parse(await readLine()) as { output?: string };
  assert.match(output.output ?? "", /npm http fetch GET 200/);
  assert.equal(existsSync(join(bin, "go")), false, "npm still runs");

  // The chat leaves before npm exits. Its response body is cancelled, but
  // the daemon's install keeps going and writes the new find.
  await reader.cancel();
  await writeFile(join(bin, "go"), "");
  let found: HarnessesReply | undefined;
  await until("the find after the install", async () => {
    found = (await api<HarnessesReply>(d, "GET", "/harnesses")).body;
    return stateOf(found, "claude") === "ready";
  });
  assert.equal(stateOf(found as HarnessesReply, "claude"), "ready");
});

test("an install error after its headers cuts the stream and leaves the daemon up (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin, { hold: true });
  const { d, runtime } = await bootFinding(t, bin);
  const dir = join(runtime, "kapelle");
  const res = await fetch(`${d.url}/harnesses/install`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${d.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ ids: ["claude"] }),
  });
  assert.equal(res.status, 200);
  const reader = res.body?.getReader();
  assert.ok(reader);
  await reader.read();
  // Let the stream start, then make the final find's write fail.
  await chmod(dir, 0o555);
  try {
    await writeFile(join(bin, "go"), "");
    try {
      for (;;) if ((await reader.read()).done) break;
    } catch {
      // The daemon cuts a stream whose headers are already sent.
    }
    const after = await api<unknown>(d, "GET", "/version");
    assert.equal(after.status, 200);
  } finally {
    await chmod(dir, 0o755);
  }
});

test("an npm that exits 0 but leaves the ACP program off the daemon's PATH is a failure (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  // npm's global bin folder is not on the daemon's PATH: npm says it added
  // the package, and the find still sees no claude-agent-acp.
  await writeFile(join(bin, "npm"), '#!/bin/sh\necho "added 1 package"\n', {
    mode: 0o755,
  });
  const { d } = await bootFinding(t, bin);
  const r = await install(d, { ids: ["claude"] });
  assert.equal(r.status, 200);
  // No `command`: running it by hand would land in the same folder (#374).
  assert.deepEqual(r.last?.failed, [
    {
      id: "claude",
      error:
        "npm finished, but claude-agent-acp is still not on the daemon's " +
        "PATH: put npm's global bin folder on it, then restart the daemon",
    },
  ]);
  assert.equal(stateOf(r.last?.setup as HarnessesReply, "claude"), "main_only");
});

test("an agent the find calls ready is not a failure, whatever npm said (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  // npm links the program, then fails, as one its time limit kills late does.
  await writeFile(
    join(bin, "npm"),
    `#!/bin/sh\nprintf '#!/bin/sh\\necho 0.89.1\\n' > "${join(bin, "claude-agent-acp")}"\n` +
      `${absolute("chmod")} 755 "${join(bin, "claude-agent-acp")}"\nexit 1\n`,
    { mode: 0o755 },
  );
  const { d } = await bootFinding(t, bin);
  const r = await install(d, { ids: ["claude"] });
  assert.deepEqual(r.last?.failed, []);
  assert.equal(stateOf(r.last?.setup as HarnessesReply, "claude"), "ready");
});

test("a ready agent with a warning keeps npm's error when npm failed (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  // npm links a program whose version cannot be read, then dies: the find
  // calls it ready with "version unknown", and npm's error must not be lost.
  const acp = join(bin, "claude-agent-acp");
  await writeFile(
    join(bin, "npm"),
    `#!/bin/sh\nprintf '#!/bin/sh\\nexit 1\\n' > "${acp}"\n` +
      `${absolute("chmod")} 755 "${acp}"\nexit 1\n`,
    { mode: 0o755 },
  );
  const { d } = await bootFinding(t, bin);
  const r = await install(d, { ids: ["claude"] });
  const claude = r.last?.setup.harnesses.find((h) => h.id === "claude");
  assert.equal(claude?.state, "ready");
  assert.match(claude?.warning ?? "", /version unknown/);
  assert.deepEqual(r.last?.failed, [
    { id: "claude", command: CLAUDE_PIN, error: "npm exited with code 1" },
  ]);
});

test("POST /harnesses/install takes agent ids only, and only main-only ones (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin);
  const { d } = await bootFinding(t, bin);
  for (const body of [
    { command: "npm i -g evil" },
    { ids: ["claude"], command: "npm i -g evil" },
    { ids: "claude" },
    { ids: [] },
    { ids: [1] },
    { ids: ["npm i -g evil"] },
    { ids: ["nope"] },
    { ids: ["__proto__"] },
    // Ready: no box (1A). opencode is its own ACP program; codex has no main.
    { ids: ["pi"] },
    { ids: ["opencode"] },
    { ids: ["codex"] },
    // One bad id refuses the whole list, before npm runs.
    { ids: ["claude", "nope"] },
  ]) {
    const r = await install(d, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.error?.code, "invalid_request", JSON.stringify(body));
  }
  assert.equal(existsSync(join(bin, "npm.argv")), false);
});

test("a failed install names the error and the command, and the agent stays main-only (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin, { fail: true });
  const { d } = await bootFinding(t, bin);
  const r = await install(d, { ids: ["claude"] });
  assert.equal(r.status, 200);
  assert.match(r.output ?? "", /EACCES/);
  assert.deepEqual(r.last?.failed, [
    { id: "claude", command: CLAUDE_PIN, error: "npm exited with code 243" },
  ]);
  assert.equal(stateOf(r.last?.setup as HarnessesReply, "claude"), "main_only");
});

test("a second install while one runs is refused (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin, { hold: true });
  const { d } = await bootFinding(t, bin);
  const first = install(d, { ids: ["claude"] });
  // The first one holds npm until bin/go exists.
  await until("the first npm to start", () =>
    existsSync(join(bin, "npm.argv")),
  );
  const second = await install(d, { ids: ["claude"] });
  assert.equal(second.status, 409);
  assert.equal(second.error?.code, "install_running");
  await writeFile(join(bin, "go"), "");
  const r = await first;
  assert.deepEqual(r.last?.failed, []);
  // The guard is released: the next one runs (claude is ready now, so 400).
  assert.equal((await install(d, { ids: ["claude"] })).status, 400);
});

test("a daemon stop kills an npm that is still installing (M9-3b)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  const pidFile = join(bin, "npm.pid");
  const go = join(bin, "go");
  await writeFile(
    join(bin, "npm"),
    `#!/bin/sh\necho $$ > "${pidFile}"\n` +
      `while [ ! -e "${go}" ]; do ${absolute("sleep")} 0.05; done\n`,
    { mode: 0o755 },
  );
  t.after(async () => {
    await writeFile(go, "").catch(() => {});
  });
  const { d } = await bootFinding(t, bin);
  const installing = install(d, { ids: ["claude"] }).catch(() => undefined);
  await until("npm to start", () => existsSync(pidFile));
  const pid = Number(await readFile(pidFile, "utf8"));
  assert.ok(pid > 0);
  process.kill(d.pid, "SIGTERM");
  await d.done;
  assert.ok(await gone(pid), "the install's npm is gone with the daemon");
  await installing;
});

// --- the login check (M9-4) ---------------------------------------------------

/** `bin/<name>` answers `--version` with `version`, as the find asks, and
 *  else runs the mock agent in `scenario`. */
const mockOnPath = (
  bin: string,
  name: string,
  version: string,
  scenario: string,
  extra = "",
) =>
  writeFile(
    join(bin, name),
    [
      "#!/bin/sh",
      `if [ "$1" = "--version" ]; then echo ${version}; exit 0; fi`,
      `exec "${process.execPath}" "${MOCK_AGENT}" --scenario ${scenario}${extra ? ` ${extra}` : ""}`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

const entryOf = (r: HarnessesReply, id: string) =>
  r.harnesses.find((h) => h.id === id);

test("the check saves each ready agent's models and login, and POST checks again (M9-4)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await mockOnPath(bin, "opencode", "2.6.7", "models");
  await mockOnPath(bin, "kimi", "2.10.2", "auth-required");
  await mockOnPath(bin, "claude-agent-acp", "0.89.1", "auth-account");
  const { d, runtime } = await bootFinding(t, bin);
  // The first start: no saved check either.
  const file = join(runtime, "kapelle", "checks.json");
  await rm(file);

  const r = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(r.status, 200);
  const opencode = entryOf(r.body, "opencode");
  assert.equal(opencode?.login, "ok");
  assert.equal(opencode?.loginHint, undefined);
  assert.deepEqual(opencode?.models, [
    { id: "mock/fast", name: "Fast" },
    { id: "mock/smart", name: "Smart" },
  ]);
  assert.equal(opencode?.model, "mock/fast");
  assert.equal(entryOf(r.body, "kimi")?.login, "logged_out");
  assert.equal(entryOf(r.body, "kimi")?.loginHint, "kimi login");
  assert.equal(entryOf(r.body, "claude")?.login, "ok");
  // The fake pi-acp is no ACP agent: the check fails, and the list says so
  // rather than give login advice that would not help.
  assert.equal(entryOf(r.body, "pi")?.login, "unknown");
  assert.equal(entryOf(r.body, "pi")?.checkFailed, "error");
  assert.equal(entryOf(r.body, "pi")?.loginHint, undefined);
  // Not ready: never checked.
  assert.equal(entryOf(r.body, "copilot")?.login, undefined);
  // Only the state is kept, never claude's account.
  const saved = await readFile(file, "utf8");
  assert.doesNotMatch(saved, /person@example\.com|Example Org|Claude Max/);

  // A GET reads what is saved; every POST checks again.
  const again = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(
    entryOf(again.body, "opencode")?.loginCheckedAt,
    opencode?.loginCheckedAt,
  );
  // A logged-out agent settles too: no list, yet no new check (M9-4).
  assert.equal(
    entryOf(again.body, "kimi")?.loginCheckedAt,
    entryOf(r.body, "kimi")?.loginCheckedAt,
  );
  const forced = await api<HarnessesReply>(d, "POST", "/harnesses");
  assert.equal(forced.status, 200);
  assert.notEqual(
    entryOf(forced.body, "opencode")?.loginCheckedAt,
    opencode?.loginCheckedAt,
  );

  // The setup list says who is logged out, and how to log in.
  const cli = await spawnCli(t, ["setup"], "cli.ts", {
    XDG_RUNTIME_DIR: runtime,
  }).done;
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(cli.stdout, /^! kimi is not logged in: kimi login$/m);
});

test("a real room session updates the saved models and login (M9-4)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await tempDir(t);
  await mockOnPath(bin, "opencode", "2.6.7", "models");
  await mockOnPath(bin, "kimi", "2.10.2", "auth-required");
  const runtime = await tempDir(t);
  // Every agent is saved as checked, so no GET below starts a check: what
  // changes is the room's own doing.
  const d = await boot(t, runtime, [], runtime, {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
  });
  const root = await added(d, await gitRepo(t));
  const before = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.deepEqual(entryOf(before.body, "opencode")?.models, []);

  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd: root,
    agents: [{ agent: "opencode", name: "alice" }],
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const after = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.deepEqual(
    entryOf(after.body, "opencode")?.models?.map((m) => m.id),
    ["mock/fast", "mock/smart"],
  );
  assert.equal(entryOf(after.body, "opencode")?.login, "ok");

  const refused = await api<RoomReply>(d, "POST", "/rooms", {
    cwd: root,
    agents: [{ agent: "kimi", name: "bob" }],
  });
  assert.notEqual(refused.status, 201);
  // M10-2: the room's error names the login step.
  assert.match(
    refused.body.error?.message ?? "",
    /\nlog in first: kimi login$/,
  );
  const out = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(entryOf(out.body, "kimi")?.login, "logged_out");
  assert.equal(entryOf(out.body, "kimi")?.loginHint, "kimi login");
});

test("daemon stop cancels a check and removes its temporary folder (M9-4)", {
  skip: unixOnly("a shebang script"),
}, async (t) => {
  const bin = await tempDir(t);
  const pidFile = join(bin, "check.pid");
  const cwdFile = join(bin, "check.cwd");
  await writeFile(
    join(bin, "opencode"),
    [
      `#!${process.execPath}`,
      'const { writeFileSync } = require("node:fs");',
      'if (process.argv[2] === "--version") {',
      '  console.log("opencode v2.6.7");',
      "  process.exit(0);",
      "}",
      `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      `writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());`,
      'for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {',
      "  process.on(signal, () => {});",
      "}",
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const { d, runtime } = await bootFinding(t, bin);
  // No saved checks, so the first GET starts one.
  await rm(join(runtime, "kapelle", "checks.json"));

  let childPid = 0;
  let checkCwd: string | undefined;
  t.after(async () => {
    if (childPid) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    if (checkCwd) {
      try {
        await chmod(checkCwd, 0o700);
      } catch {
        // Already gone, or not ours to chmod.
      }
      try {
        await rm(checkCwd, { recursive: true, force: true });
      } catch {
        // Already gone, or still held by the process killed above.
      }
    }
  });

  const listing = (async () => {
    try {
      await api<HarnessesReply>(d, "GET", "/harnesses");
    } catch {
      // The daemon closes the request when it exits.
    }
  })();
  await until("the check harness to start", () => existsSync(pidFile));
  childPid = Number(await readFile(pidFile, "utf8"));
  checkCwd = (await readFile(cwdFile, "utf8")).trim();
  assert.ok(childPid > 0);
  assert.ok(checkCwd);

  process.kill(d.pid, "SIGTERM");
  const exit = await d.done;
  assert.equal(exit.code, 0, exit.stderr);
  assert.equal(
    await gone(childPid),
    true,
    "the check harness outlived the daemon",
  );
  assert.equal(
    existsSync(checkCwd),
    false,
    "the check's temporary folder remains",
  );
  await listing;
});

test("a room does not wait for claude's auth notice, and saves it when it comes (M9-4)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await tempDir(t);
  const gate = join(bin, "auth.go");
  await mockOnPath(bin, "claude", "2.1.307", "auth-account");
  await mockOnPath(
    bin,
    "claude-agent-acp",
    "0.89.1",
    "auth-account",
    `--auth-hold ${JSON.stringify(gate)}`,
  );
  const runtime = await tempDir(t);
  const d = await boot(t, runtime, [], runtime, {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
  });
  const root = await added(d, await gitRepo(t));

  // The saved check says unknown, so the notice's later update is visible.
  const file = join(runtime, "kapelle", "checks.json");
  const checks = JSON.parse(await readFile(file, "utf8")) as Record<
    string,
    { login?: string; models?: unknown[] }
  >;
  assert.ok(checks.claude);
  checks.claude.login = "unknown";
  checks.claude.models = [];
  await writeFile(file, JSON.stringify(checks));

  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<undefined>((ok) => {
    timer = setTimeout(() => ok(undefined), 10_000);
  });
  let result: Awaited<ReturnType<typeof api<RoomReply>>> | undefined;
  try {
    result = await Promise.race([
      api<RoomReply>(d, "POST", "/rooms", {
        cwd: root,
        agents: [{ agent: "claude", name: "alice" }],
      }),
      tooLong,
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (!result) {
    await writeFile(gate, "go");
    assert.fail("the room waited for claude's auth notice");
  }
  assert.equal(result.status, 201, result.body.error?.message);
  const before = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(entryOf(before.body, "claude")?.login, "unknown");

  await writeFile(gate, "go");
  await until("claude's auth notice", async () => {
    const after = await api<HarnessesReply>(d, "GET", "/harnesses");
    return entryOf(after.body, "claude")?.login === "ok";
  });
});

/** `POST /harnesses?stream`, each NDJSON line kept as it comes. */
function streamed(d: Daemon) {
  const lines: HarnessesLine[] = [];
  const ended = (async () => {
    const res = await fetch(`${d.url}/harnesses?stream`, {
      method: "POST",
      headers: { authorization: `Bearer ${d.token}` },
    });
    assert.equal(res.headers.get("content-type"), "application/x-ndjson");
    let rest = "";
    for await (const chunk of res.body?.pipeThrough(new TextDecoderStream()) ??
      []) {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop() ?? "";
      for (const part of parts) {
        if (part) lines.push(JSON.parse(part) as HarnessesLine);
      }
    }
  })();
  // Failure is the test's, at the `await ended` below.
  ended.catch(() => {});
  return { lines, ended };
}

test("POST /harnesses?stream sends the find, each agent as its own check ends, then the end (#646)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  const hold = await tempDir(t);
  await mockOnPath(bin, "opencode", "2.6.7", "models");
  // kimi's check waits at `initialize` until a second file is in `hold`.
  await mockOnPath(
    bin,
    "kimi",
    "2.10.2",
    "models",
    `--barrier ${hold} --barrier-count 2`,
  );
  const { d } = await bootFinding(t, bin);

  const { lines, ended } = streamed(d);
  await until("the find line", () => lines.length > 0);
  // The find comes first, with every ready agent marked and no stale answer.
  const find = lines[0] as { setup: HarnessesReply };
  const ready = find.setup.harnesses.filter((h) => h.state === "ready");
  assert.deepEqual(ready.map((h) => h.id).sort(), ["kimi", "opencode", "pi"]);
  for (const h of ready) {
    assert.equal(h.checking, true, h.id);
    assert.equal(h.login, undefined, h.id);
    assert.equal(h.checkFailed, undefined, h.id);
  }

  // The fast checks end while kimi's waits: their lines come without it.
  const perAgent = () =>
    lines.filter((l): l is Extract<HarnessesLine, { id: string }> => "id" in l);
  await until("the fast agents' lines", () => perAgent().length >= 2);
  assert.deepEqual(
    perAgent()
      .map((l) => l.id)
      .sort(),
    ["opencode", "pi"],
  );
  await writeFile(join(hold, "go"), "");
  await ended;

  // One line per agent as its own check ended, kimi's last, each with the
  // result that check reached.
  assert.deepEqual(
    perAgent()
      .map((l) => l.id)
      .sort(),
    ["kimi", "opencode", "pi"],
  );
  assert.equal(perAgent().at(-1)?.id, "kimi");
  const opencode = perAgent().find((l) => l.id === "opencode")?.harness;
  assert.equal(opencode?.login, "ok");
  assert.deepEqual(opencode?.models, [
    { id: "mock/fast", name: "Fast" },
    { id: "mock/smart", name: "Smart" },
  ]);
  // The fake pi-acp is no ACP agent, so its own line says the check failed.
  assert.equal(
    perAgent().find((l) => l.id === "pi")?.harness.checkFailed,
    "error",
  );

  // The end is the whole find, with no marks left.
  const last = lines.at(-1);
  assert.ok(last && "done" in last);
  assert.equal(entryOf(last.setup, "kimi")?.login, "ok");
  assert.ok(last.setup.harnesses.every((h) => h.checking === undefined));

  // Without the flag the reply is today's single JSON, with no marks.
  const plain = await api<HarnessesReply>(d, "POST", "/harnesses");
  assert.equal(plain.status, 200);
  assert.ok(plain.body.harnesses.every((h) => h.checking === undefined));
  assert.equal(entryOf(plain.body, "kimi")?.login, "ok");
});

test("a stream cut halfway leaves every finished check saved and lets the rest finish (#646)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  const hold = await tempDir(t);
  await mockOnPath(bin, "opencode", "2.6.7", "models");
  // kimi's check waits at `initialize` until a second file is in `hold`.
  await mockOnPath(
    bin,
    "kimi",
    "2.10.2",
    "models",
    `--barrier ${hold} --barrier-count 2`,
  );
  const { d, runtime } = await bootFinding(t, bin);
  // Drop the helper's saved checks, so each result here is this run's.
  await rm(join(runtime, "kapelle", "checks.json"));

  const res = await fetch(`${d.url}/harnesses?stream`, {
    method: "POST",
    headers: { authorization: `Bearer ${d.token}` },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/x-ndjson");
  const reader = res.body?.getReader();
  assert.ok(reader);
  const decoder = new TextDecoder();
  let buffered = "";
  const readLine = async () => {
    for (;;) {
      const at = buffered.indexOf("\n");
      if (at >= 0) {
        const one = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        return one;
      }
      const { done, value } = await reader.read();
      assert.equal(done, false);
      buffered += decoder.decode(value, { stream: true });
    }
  };
  const ids: string[] = [];
  while (ids.length < 2) {
    const l = JSON.parse(await readLine()) as HarnessesLine;
    if ("id" in l) ids.push(l.id);
  }
  assert.deepEqual(ids.sort(), ["opencode", "pi"]);

  // The finished checks are already saved while kimi still runs.
  const file = join(runtime, "kapelle", "checks.json");
  const saved = JSON.parse(await readFile(file, "utf8")) as Record<
    string,
    { login?: string; failed?: string }
  >;
  assert.equal(saved.opencode?.login, "ok");
  assert.equal(saved.pi?.failed, "error");
  assert.equal(saved.kimi, undefined);

  // The client leaves; the daemon still finishes kimi's check and saves it.
  await reader.cancel();
  await writeFile(join(hold, "go"), "");
  await until("kimi's finished and saved check", async () => {
    try {
      const now = JSON.parse(await readFile(file, "utf8")) as Record<
        string,
        { login?: string }
      >;
      return now.kimi?.login === "ok";
    } catch {
      return false;
    }
  });
});

test("a streamed ask that meets a check in flight hears it, then its own (#646)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await rm(join(bin, "pi"));
  await rm(join(bin, "pi-acp"));
  const hold = await tempDir(t);
  // Both ready agents wait in `initialize` for a third file in `hold`.
  for (const [name, version] of [
    ["opencode", "2.6.7"],
    ["kimi", "2.10.2"],
  ] as const) {
    await mockOnPath(
      bin,
      name,
      version,
      "models",
      `--barrier ${hold} --barrier-count 3`,
    );
  }
  const { d } = await bootFinding(t, bin);

  // The first ask starts a check; both ready agents wait for `go`.
  const first = api<HarnessesReply>(d, "POST", "/harnesses");
  await until("the first check's agents", async () => {
    try {
      return (await readdir(hold)).length >= 2;
    } catch {
      return false;
    }
  });

  // A streamed ask meets that check in flight.
  const { lines, ended } = streamed(d);
  await until("the streamed find line", () => lines.length > 0);
  const find = lines[0] as { setup: HarnessesReply };
  const ready = find.setup.harnesses.filter((h) => h.state === "ready");
  assert.deepEqual(ready.map((h) => h.id).sort(), ["kimi", "opencode"]);
  assert.ok(ready.every((h) => h.checking === true));

  // Release the first check. The stream hears its results, then the check
  // it started itself.
  await writeFile(join(hold, "go"), "");
  await ended;
  assert.equal((await first).status, 200);
  const perAgent = lines.filter(
    (l): l is Extract<HarnessesLine, { id: string }> => "id" in l,
  );
  assert.deepEqual(perAgent.map((l) => l.id).sort(), [
    "kimi",
    "kimi",
    "opencode",
    "opencode",
  ]);
  assert.deepEqual(
    perAgent
      .slice(0, 2)
      .map((l) => l.id)
      .sort(),
    ["kimi", "opencode"],
  );
  assert.deepEqual(
    perAgent
      .slice(2)
      .map((l) => l.id)
      .sort(),
    ["kimi", "opencode"],
  );
  assert.ok(perAgent.every((l) => l.harness.login === "ok"));
  const last = lines.at(-1);
  assert.ok(last && "done" in last);
});

test("a stream answers with what its check concluded, not with a file that was not written (#646)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await mockOnPath(bin, "opencode", "2.6.7", "models");
  await mockOnPath(bin, "kimi", "2.10.2", "auth-required");
  const { d, runtime } = await bootFinding(t, bin);
  const dir = join(runtime, "kapelle");
  // Every write of the check file is dropped, and the file holds an older
  // answer for opencode than the check will reach.
  await mkdir(join(dir, "checks.json.tmp"));
  await writeFile(
    join(dir, "checks.json"),
    JSON.stringify({
      opencode: { checkedAt: "old", version: "2.6.7", login: "logged_out" },
    }),
  );

  const { lines, ended } = streamed(d);
  await ended;
  const perAgent = lines.filter(
    (l): l is Extract<HarnessesLine, { id: string }> => "id" in l,
  );
  assert.equal(perAgent.find((l) => l.id === "opencode")?.harness.login, "ok");
  const last = lines.at(-1);
  assert.ok(last && "done" in last);
  assert.equal(entryOf(last.setup, "opencode")?.login, "ok");
  // The write really was dropped: the file still says what it said.
  const saved = JSON.parse(
    await readFile(join(dir, "checks.json"), "utf8"),
  ) as {
    opencode?: { login?: string };
  };
  assert.equal(saved.opencode?.login, "logged_out");
});

test("a streamed ask hears the batch it met and its own, not one another ask starts (#646)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await rm(join(bin, "pi"));
  await rm(join(bin, "pi-acp"));
  const hold = await tempDir(t);
  // Both ready agents wait in `initialize` for a third file in `hold`.
  for (const [name, version] of [
    ["opencode", "2.6.7"],
    ["kimi", "2.10.2"],
  ] as const) {
    await mockOnPath(
      bin,
      name,
      version,
      "models",
      `--barrier ${hold} --barrier-count 3`,
    );
  }
  const { d } = await bootFinding(t, bin);
  const first = api<HarnessesReply>(d, "POST", "/harnesses");
  await until("the first check's agents", async () => {
    try {
      return (await readdir(hold)).length >= 2;
    } catch {
      return false;
    }
  });

  // Two streamed asks meet that one batch.
  const b = streamed(d);
  const c = streamed(d);
  await until(
    "both find lines",
    () => b.lines.length > 0 && c.lines.length > 0,
  );
  await writeFile(join(hold, "go"), "");
  await Promise.all([b.ended, c.ended]);
  assert.equal((await first).status, 200);
  const ids = (s: { lines: HarnessesLine[] }) =>
    s.lines.flatMap((l) => ("id" in l ? [l.id] : []));
  // Each stream carries the met batch (2) and the one it starts itself (2).
  // With one listener set, the second stream would also get the first
  // stream's batch, and six lines.
  assert.deepEqual(ids(b).sort(), ["kimi", "kimi", "opencode", "opencode"]);
  assert.deepEqual(ids(c).sort(), ["kimi", "kimi", "opencode", "opencode"]);
});

test("a stream that joins a batch late is told what that batch already concluded (#646)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await rm(join(bin, "pi"));
  await rm(join(bin, "pi-acp"));
  const hold = await tempDir(t);
  // opencode's check ends at once; kimi's waits in `initialize` for a
  // second file in `hold`.
  await mockOnPath(bin, "opencode", "2.6.7", "models");
  await mockOnPath(
    bin,
    "kimi",
    "2.10.2",
    "models",
    `--barrier ${hold} --barrier-count 2`,
  );
  const { d, runtime } = await bootFinding(t, bin);
  await rm(join(runtime, "kapelle", "checks.json"));

  const first = api<HarnessesReply>(d, "POST", "/harnesses");
  // opencode is done before the stream joins; kimi still waits.
  await until("opencode's saved result", async () => {
    try {
      const saved = JSON.parse(
        await readFile(join(runtime, "kapelle", "checks.json"), "utf8"),
      ) as Record<string, { login?: string }>;
      return saved.opencode?.login === "ok";
    } catch {
      return false;
    }
  });

  const { lines, ended } = streamed(d);
  await until("opencode's replayed line", () =>
    lines.some((l) => "id" in l && l.id === "opencode"),
  );
  assert.ok(
    !lines.some((l) => "id" in l && l.id === "kimi"),
    "kimi's check is still held",
  );
  await writeFile(join(hold, "go"), "");
  await ended;
  assert.equal((await first).status, 200);
  // The met batch's two results, then the batch the stream started itself.
  assert.deepEqual(lines.flatMap((l) => ("id" in l ? [l.id] : [])).sort(), [
    "kimi",
    "kimi",
    "opencode",
    "opencode",
  ]);
});

test("a stream sends no update for a harness its own find is not checking (#646)", {
  skip: needs("sh"),
}, async (t) => {
  const bin = await fakePath(t);
  await rm(join(bin, "pi"));
  await rm(join(bin, "pi-acp"));
  const hold = await tempDir(t);
  // opencode answers with no version at all, so the version filter passes
  // for any result, and its check waits in `initialize` for a second file.
  await mockOnPath(
    bin,
    "opencode",
    "",
    "models",
    `--barrier ${hold} --barrier-count 2`,
  );
  const { d } = await bootFinding(t, bin);
  const first = api<HarnessesReply>(d, "POST", "/harnesses");
  await until("opencode's check to start", async () => {
    try {
      return (await readdir(hold)).length >= 1;
    } catch {
      return false;
    }
  });
  // The stream's own find no longer sees opencode.
  await rm(join(bin, "opencode"));

  const { lines, ended } = streamed(d);
  await until("the find line", () => lines.length > 0);
  const find = lines[0] as { setup: HarnessesReply };
  assert.equal(entryOf(find.setup, "opencode")?.state, "not_installed");
  assert.deepEqual(
    find.setup.harnesses.filter((h) => h.checking).map((h) => h.id),
    ["kimi"],
  );
  await writeFile(join(hold, "go"), "");
  await ended;
  assert.equal((await first).status, 200);
  assert.ok(
    !lines.some((l) => "id" in l && l.id === "opencode"),
    "the joined batch holds a result for a harness this find is not checking",
  );
  assert.ok(lines.some((l) => "id" in l && l.id === "kimi"));
});
