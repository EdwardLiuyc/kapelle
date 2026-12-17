/**
 * `kapelle demo` (#463), driven as a real subprocess on a pipe against a
 * daemon: the demo agent answers, asks one question, writes once it is
 * allowed, and the diff shows the write. Later runs clean the old checkouts,
 * whether their participant is still on the roster or was removed. A rejected
 * question writes nothing. A write after a revive keeps the notes made
 * before it, and a notes.md that is there but cannot be read gets no write.
 * That the packed package ships the agent is in
 * `tests/package.test.ts`.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  access,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  symlink,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import type { RoomDto, RoomListEntry } from "../client/contract.ts";
import {
  daemonApi as api,
  bootDaemon,
  listRooms,
  pendingOne,
  REPO,
  roomIdle,
  spawnCli,
  tempDir,
  unixOnly,
} from "../integration/helpers.ts";
import { AGENTS } from "../protocol/registry.ts";

/** A copy of this checkout whose path has a space, for demo's agent path. */
async function repoInFolderWithSpace(t: TestContext): Promise<string> {
  const holder = await realpath(await tempDir(t));
  const copy = join(holder, "kapelle with space");
  await cp(REPO, copy, {
    recursive: true,
    // `dist` too: tests/package.test.ts rebuilds it at the same time.
    filter: (source) =>
      ![".git", "node_modules", "dist"].includes(relative(REPO, source)),
  });
  await symlink(
    join(REPO, "node_modules"),
    join(copy, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  return copy;
}

/** Wait until the demo room is open, or fail with why its process stopped. */
async function openDemo(c: ReturnType<typeof spawnCli>): Promise<void> {
  const opened = await Promise.race([
    c.waitFor("Now type a message").then(
      () => true,
      () => false,
    ),
    c.done,
  ]);
  if (opened !== true) {
    assert.fail(
      typeof opened === "boolean"
        ? "kapelle demo did not open a room"
        : `kapelle demo exited ${opened.code}: ${opened.stderr}`,
    );
  }
}

test("kapelle demo: a reply, one question, the write and its diff; a second run leaves one room", {
  timeout: 90_000,
}, async (t) => {
  const runtime = await realpath(await tempDir(t));
  const d = await bootDaemon(t, runtime);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: runtime,
    XDG_CONFIG_HOME: join(runtime, "config-home"),
  };
  const folder = join(runtime, "kapelle", "demo");

  const c = spawnCli(t, ["demo"], "cli.ts", env);
  await openDemo(c);
  c.child.stdin.write("hello\n");
  await c.waitFor('You said: "hello"');
  const asked = await pendingOne(d);
  assert.equal(asked.title, "Write notes.md");
  assert.equal(
    (await api(d, "POST", `/permissions/${asked.id}`, { allow: true })).status,
    200,
  );
  await c.waitFor("Wrote notes.md");
  c.child.stdin.write("@demo /diff\n");
  await c.waitFor("+- hello");
  c.child.stdin.write("/leave\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /demo-agent: no measured labels/);
  assert.match(
    r.stdout,
    /The notice that says "no measured labels" is about me/,
  );

  const first = (await listRooms<RoomListEntry>(d)).body;
  assert.deepEqual(
    first.map((room) => [room.cwd, room.participants.map((p) => p.name)]),
    [[folder, ["demo"]]],
  );
  assert.notEqual(folder, REPO, "never the person's checkout");

  const again = spawnCli(t, ["demo"], "cli.ts", env);
  await openDemo(again);
  again.child.stdin.write("/leave\n");
  const r2 = await again.done;
  assert.equal(r2.code, 0, r2.stderr);
  // The run says what it removes, before it acts.
  assert.match(
    r2.stdout,
    new RegExp(`removing the previous demo room ${first[0]?.id}`),
  );
  const second = (await listRooms<RoomListEntry>(d)).body;
  assert.equal(second.length, 1, JSON.stringify(second));
  assert.notEqual(second[0]?.id, first[0]?.id);
  const repos = await readdir(join(runtime, "kapelle", "repos"));
  assert.equal(
    repos.filter((n) => n.startsWith("demo-")).length,
    1,
    `${repos}`,
  );

  // The setup list and --agent read the registry, which never names it.
  assert.ok(!Object.keys(AGENTS).some((id) => id.includes("demo")));
});

test("kapelle demo starts from a folder with a space by quoting the agent path", {
  timeout: 90_000,
}, async (t) => {
  const runtime = await realpath(await tempDir(t));
  const d = await bootDaemon(t, runtime);
  const copy = await repoInFolderWithSpace(t);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: runtime,
    XDG_CONFIG_HOME: join(runtime, "config-home"),
  };
  const c = spawnCli(t, ["demo"], join(copy, "cli.ts"), env, copy);
  await openDemo(c);
  c.child.stdin.write("hello\n");
  await c.waitFor('You said: "hello"');
  const asked = await pendingOne(d);
  await api(d, "POST", `/permissions/${asked.id}`, { allow: false });
  await c.waitFor("Nothing changed");
  c.child.stdin.write("/leave\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  const rooms = (await listRooms<RoomListEntry>(d)).body;
  assert.equal(rooms.length, 1, JSON.stringify(rooms));
});

test("kapelle demo cleans a removed participant's dirty checkout before the next run", {
  timeout: 90_000,
}, async (t) => {
  const runtime = await realpath(await tempDir(t));
  const d = await bootDaemon(t, runtime);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: runtime,
    XDG_CONFIG_HOME: join(runtime, "config-home"),
  };

  const c = spawnCli(t, ["demo"], "cli.ts", env);
  await openDemo(c);
  c.child.stdin.write("hello\n");
  const asked = await pendingOne(d);
  assert.equal(
    (await api(d, "POST", `/permissions/${asked.id}`, { allow: true })).status,
    200,
  );
  await c.waitFor("Wrote notes.md");
  const [old] = (await listRooms<RoomListEntry>(d)).body;
  assert.ok(old, "the demo room is listed");
  const room = (await api<RoomDto>(d, "GET", `/rooms/${old.id}`)).body;
  const worktree = room.participants[0]?.worktree;
  assert.ok(worktree, JSON.stringify(room));
  // The checkout is dirty: this is the state that used to block the delete.
  await access(join(worktree, "notes.md"));
  c.child.stdin.write("@demo /remove\n");
  await c.waitFor("removed demo");
  c.child.stdin.write("/leave\n");
  const left = await c.done;
  assert.equal(left.code, 0, left.stderr);

  const again = spawnCli(t, ["demo"], "cli.ts", env);
  await openDemo(again);
  again.child.stdin.write("/leave\n");
  const r2 = await again.done;
  assert.equal(r2.code, 0, r2.stderr);
  const rooms = (await listRooms<RoomListEntry>(d)).body;
  assert.equal(rooms.length, 1, JSON.stringify(rooms));
  assert.notEqual(rooms[0]?.id, old.id);
  const repos = await readdir(join(runtime, "kapelle", "repos"));
  assert.equal(
    repos.filter((n) => n.startsWith("demo-")).length,
    1,
    `${repos}`,
  );
  await assert.rejects(access(worktree), "the old checkout is gone");
});

test("kapelle demo writes nothing when its permission question is rejected", {
  timeout: 90_000,
}, async (t) => {
  const runtime = await realpath(await tempDir(t));
  const d = await bootDaemon(t, runtime);
  const c = spawnCli(t, ["demo"], "cli.ts", {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: runtime,
    XDG_CONFIG_HOME: join(runtime, "config-home"),
  });
  await openDemo(c);
  c.child.stdin.write("do not write this\n");
  const asked = await pendingOne(d);
  assert.equal(asked.title, "Write notes.md");
  assert.equal(
    (await api(d, "POST", `/permissions/${asked.id}`, { allow: false })).status,
    200,
  );
  const answer = await Promise.race([
    c.waitFor("Nothing changed").then(
      () => "denied" as const,
      () => undefined,
    ),
    c.waitFor("Wrote notes.md").then(
      () => "wrote" as const,
      () => undefined,
    ),
    c.done.then((result) => {
      assert.equal(result.code, 0, result.stderr);
      return "exited" as const;
    }),
  ]);
  assert.equal(answer, "denied");
  const [listed] = (await listRooms<RoomListEntry>(d)).body;
  assert.ok(listed, "the demo room is listed");
  const room = (await api<RoomDto>(d, "GET", `/rooms/${listed.id}`)).body;
  const worktree = room.participants[0]?.worktree;
  assert.ok(worktree, JSON.stringify(room));
  await access(worktree);
  await assert.rejects(access(join(worktree, "notes.md")));
  c.child.stdin.write("/leave\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Wrote notes\.md/);
});

test("kapelle demo refuses an extra command word before it starts a daemon", async (t) => {
  const runtime = await realpath(await tempDir(t));
  const r = await spawnCli(t, ["demo", "demo"], "cli.ts", {
    XDG_RUNTIME_DIR: join(runtime, "missing-runtime"),
    XDG_STATE_HOME: runtime,
  }).done;
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^usage: kapelle demo$/m);
  assert.doesNotMatch(r.stderr, /XDG_RUNTIME_DIR/);
});

test("kapelle demo keeps the notes made before a revive: the write after it reads notes.md first", {
  skip: unixOnly("SIGTERM"),
  timeout: 90_000,
}, async (t) => {
  const runtime = await realpath(await tempDir(t));
  const first = await bootDaemon(t, runtime);
  const c = spawnCli(t, ["demo"], "cli.ts", {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: runtime,
    XDG_CONFIG_HOME: join(runtime, "config-home"),
  });
  await openDemo(c);
  c.child.stdin.write("one\n");
  const asked = await pendingOne(first);
  await api(first, "POST", `/permissions/${asked.id}`, { allow: true });
  await c.waitFor("Wrote notes.md");
  c.child.stdin.write("/leave\n");
  assert.equal((await c.done).code, 0);
  const [listed] = (await listRooms<RoomListEntry>(first)).body;
  assert.ok(listed, "the demo room is listed");
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);

  // A new daemon revives the agent with a fresh session: it has no memory
  // of the first note, and the file on disk still has it.
  const d = await bootDaemon(t, runtime);
  const room = (await api<RoomDto>(d, "GET", `/rooms/${listed.id}`)).body;
  const p = room.participants[0];
  assert.ok(p, JSON.stringify(room));
  const send = (text: string) =>
    api(d, "POST", `/rooms/${room.id}/agents/${p.id}/messages`, { text });
  await send("back again"); // the fresh session's first turn is the welcome
  await roomIdle(d, room.id);
  await send("two");
  const next = await pendingOne(d);
  await api(d, "POST", `/permissions/${next.id}`, { allow: true });
  await roomIdle(d, room.id);
  assert.equal(
    await readFile(join(p.worktree, "notes.md"), "utf8"),
    "- one\n- two\n",
  );
});

test("the demo agent answers a turn that throws with an error, and stays up", async (t) => {
  const agent = spawn(process.execPath, [join(REPO, "demo-agent.mjs")]);
  t.after(() => agent.kill());
  const lines = createInterface({ input: agent.stdout });
  const next = () =>
    new Promise<Record<string, unknown>>((ok) =>
      lines.once("line", (l) => ok(JSON.parse(l))),
    );
  const ask = (id: number, method: string, params: unknown) => {
    agent.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
    );
    return next();
  };
  // No session/new: the turn throws on the missing session.
  const failed = await ask(1, "session/prompt", {
    sessionId: "nope",
    prompt: [{ type: "text", text: "hi" }],
  });
  assert.equal(failed.id, 1);
  assert.ok(failed.error, JSON.stringify(failed));
  const alive = await ask(2, "initialize", { protocolVersion: 1 });
  assert.equal(alive.id, 2);
  assert.ok(alive.result, JSON.stringify(alive));
});

const unreadableNotes: [string, (path: string) => Promise<unknown>][] = [
  // A folder fails a read even when the tests run as root.
  ["a folder", (path) => mkdir(path)],
  // existsSync follows the link, so this entry reads as missing unless it is lstat'ed.
  ["a dangling symlink", (path) => symlink("missing-target", path)],
];

for (const [what, make] of unreadableNotes) {
  test(`kapelle demo writes nothing, and asks nothing, when notes.md is ${what}`, {
    skip: what === "a dangling symlink" && unixOnly("a symlink"),
    timeout: 90_000,
  }, async (t) => {
    const runtime = await realpath(await tempDir(t));
    const d = await bootDaemon(t, runtime);
    const c = spawnCli(t, ["demo"], "cli.ts", {
      XDG_RUNTIME_DIR: runtime,
      XDG_STATE_HOME: runtime,
      XDG_CONFIG_HOME: join(runtime, "config-home"),
    });
    await openDemo(c);
    const [listed] = (await listRooms<RoomListEntry>(d)).body;
    assert.ok(listed, "the demo room is listed");
    const room = (await api<RoomDto>(d, "GET", `/rooms/${listed.id}`)).body;
    const worktree = room.participants[0]?.worktree;
    assert.ok(worktree, JSON.stringify(room));
    const notes = join(worktree, "notes.md");
    await make(notes);
    c.child.stdin.write("hello\n");
    await c.waitFor("could not read notes.md");
    await roomIdle(d, room.id);
    const kept = await lstat(notes);
    assert.equal(kept.isDirectory(), what === "a folder");
    assert.equal(kept.isSymbolicLink(), what === "a dangling symlink");
    assert.deepEqual((await api(d, "GET", "/permissions")).body, []);
    c.child.stdin.write("/leave\n");
    const r = await c.done;
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /asks: Write notes\.md/);
  });
}
