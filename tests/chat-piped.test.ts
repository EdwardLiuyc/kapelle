/**
 * `chat.ts` with no terminal: one room or one chat as plain lines
 * (`chat/piped.ts`), the `list`, `dismiss`, `scratch` and `archive` verbs,
 * and `kapelle chat`
 * handing over to `chat.ts`. Most tests drive a real `daemon.ts`; a few stand
 * up a fake one to send a reply the real one never sends.
 *
 * Each daemon gets its own `XDG_RUNTIME_DIR` **and `XDG_STATE_HOME`**, so no
 * test ever meets another test's `daemon.json` or `repos.json` — or the
 * developer's real ones — even while the other files run at the same time.
 * The helpers more than one of these files needs live in
 * `integration/helpers.ts`.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import {
  API_VERSION,
  type ArchivedChat,
  type ChatDto,
  type ChatEventLine,
  type HarnessesReply,
  type MessageAccepted,
  type ParticipantDto,
  type RoomDto,
  type RoomListEntry,
} from "../client/contract.ts";
import {
  addRepo as added,
  answersIn,
  api,
  bootDaemon as boot,
  bootFinding,
  commitAt,
  fakePath,
  gitRepo,
  listRooms,
  MOCK_AGENT,
  needs,
  only,
  REMEMBER,
  REPO,
  type RoomReply,
  roomIdle,
  roomLog,
  roomToRestart,
  runCli,
  spawnCli,
  tempDir,
  unixOnly,
  until,
  withAgent,
} from "../integration/helpers.ts";

// --- chat rooms (chat MVP) ------------------------------------------------------

test("chat.ts reports a daemon that went away instead of a dismissal, and exits non-zero", {
  // The screen waits 30 s for the daemon to come back (M6-7d).
  timeout: 60_000,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));

  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  await c.waitFor("type a message");

  // A daemon that goes away ends the SSE stream, the same wire shape a
  // dismissal has. The client must reconcile with `GET /rooms/:id` instead of
  // reporting a dismissal that never happened.
  process.kill(d.pid, "SIGKILL");
  const r = await c.done;

  assert.notEqual(r.code, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /the room was dismissed/);
  assert.match(r.stderr, /lost the daemon|lost the room stream/);
});

test("chat.ts new prints the daemon's refusal message, not an object", async (t) => {
  const runtime = await tempDir(t);
  await boot(t, runtime);
  const unadded = await tempDir(t);

  // The daemon refuses an unadded cwd with `{error:{code,message}}`; the chat
  // front end must show `error.message`, not stringify the object (M5-3,
  // #135).
  const refused = await spawnCli(
    t,
    ["new", "--cmd", REMEMBER, "--cwd", unadded],
    "chat.ts",
    { XDG_RUNTIME_DIR: runtime },
  ).done;
  assert.equal(refused.code, 1, refused.stderr);
  assert.match(refused.stderr, /has not been added to the daemon/);
  assert.doesNotMatch(refused.stderr, /\[object Object\]/);
});

test("chat.ts in a removed folder says so, and still lists rooms", {
  skip: unixOnly("removing the current folder"),
}, async (t) => {
  const runtime = await tempDir(t);
  await boot(t, runtime);
  // A child cannot start in a removed folder, so `sh` goes in, removes it,
  // then runs chat.ts there.
  const run = async (...args: string[]) =>
    spawnSync(
      "sh",
      [
        "-c",
        'cd "$1" && rmdir "$1" && shift && exec "$@"',
        "sh",
        await tempDir(t),
        process.execPath,
        join(REPO, "chat.ts"),
        ...args,
      ],
      { encoding: "utf8", env: { ...process.env, XDG_RUNTIME_DIR: runtime } },
    );

  const made = await run("new", "--cmd", REMEMBER);
  assert.equal(made.status, 1, made.stderr);
  assert.match(made.stderr, /the current folder was removed/);
  assert.doesNotMatch(made.stderr, /uv_cwd/);

  const listed = await run("list");
  assert.equal(listed.status, 0, listed.stderr);
});

test("chat.ts names the status for a refusal with no JSON envelope", async (t) => {
  // Node's own 408 has an empty body, and a body of `null` is JSON with no
  // `error`: both used to print "error: undefined" or "not JSON".
  for (const body of ["", "null"]) {
    // `GET /version` is answered, so the refusal under test is the room's.
    const fake = createServer((req, res) => {
      if (req.url === "/version") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ apiVersion: API_VERSION }));
        return;
      }
      res.writeHead(408, { "content-type": "application/json" });
      res.end(body);
    });
    await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
    t.after(() => fake.close());
    const runtime = await tempDir(t);
    await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
    const { port } = fake.address() as AddressInfo;
    await writeFile(
      join(runtime, "kapelle", "daemon.json"),
      JSON.stringify({ pid: process.pid, port, token: "t" }),
      { mode: 0o600 },
    );
    const r = await spawnCli(t, ["attach", "room-x"], "chat.ts", {
      XDG_RUNTIME_DIR: runtime,
    }).done;
    assert.equal(r.code, 1, r.stderr);
    assert.equal(
      r.stderr.trim(),
      "error: HTTP 408",
      `body ${JSON.stringify(body)}`,
    );
  }
});

test("chat.ts new --name names an agent whose harness label is not a valid name", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const env = { XDG_RUNTIME_DIR: runtime };
  // A full path is the label, and a path breaks R22's name rule.
  const cmd = `${process.execPath} ${MOCK_AGENT}`;

  const unnamed = await spawnCli(
    t,
    ["new", "--cmd", cmd, "--cwd", cwd],
    "chat.ts",
    env,
  ).done;
  assert.equal(unnamed.code, 1);
  assert.match(unnamed.stderr, /give the agent a "name"/);

  const named = spawnCli(
    t,
    ["new", "--cmd", cmd, "--name", "bob", "--cwd", cwd],
    "chat.ts",
    env,
  );
  named.child.stdin.end("/dismiss\n");
  const r = await named.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /· bob \(/);
});

test("chat.ts new opens its agent as a developer (#333)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("/quit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\/help lists the commands; \/exit to exit/);
  assert.doesNotMatch(r.stdout, /\/leave/);
  const [room] = (await listRooms<RoomListEntry>(d)).body;
  assert.deepEqual(
    room?.participants.map((p) => [p.name, p.role]),
    [["mock-agent", "developer"]],
  );
});

test("chat.ts list prints each room's id, status, names and cwd (#431)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const otherCwd = await added(d, await gitRepo(t));
  const empty = await api<RoomDto>(d, "POST", "/rooms", { cwd });
  assert.equal(empty.status, 201, JSON.stringify(empty.body));
  const pair = await api<RoomDto>(d, "POST", "/rooms", {
    cwd: otherCwd,
    agents: [
      { cmd: REMEMBER, name: "alice" },
      { cmd: REMEMBER, name: "bob" },
    ],
  });
  assert.equal(pair.status, 201, JSON.stringify(pair.body));
  const dismissed = await api<RoomDto>(
    d,
    "POST",
    `/rooms/${empty.body.id}/dismiss`,
  );
  assert.equal(dismissed.status, 200, JSON.stringify(dismissed.body));
  const chats: ChatDto[] = [];
  for (const name of ["ann", "bob", "cy"]) {
    const added = await api<ChatDto>(d, "POST", "/chats", {
      cmd: REMEMBER,
      name,
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    chats.push(added.body);
  }
  // A removed chat is in no list (M11-15).
  const cy = chats.pop();
  assert.ok(cy);
  assert.equal((await api(d, "DELETE", `/chats/${cy.id}`)).status, 200);

  const r = await spawnCli(t, ["list"], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  }).done;
  assert.equal(r.code, 0, r.stderr);
  // A room with no participant prints "-" in the names column. The rooms
  // are sorted because `docs/CLIENT-API.md` promises no order for them; the
  // chats come last (M11-1, M11-15).
  const lines = r.stdout.trimEnd().split("\n");
  assert.deepEqual(
    lines.slice(-2),
    chats.map((c) => `@${c.agent.name} (chat)  idle  ${c.agent.worktree}`),
  );
  assert.doesNotMatch(r.stdout, /@cy|hall/);
  assert.deepEqual(
    lines.slice(0, -2).sort(),
    [
      `${empty.body.id}  dismissed  -  ${empty.body.cwd}`,
      `${pair.body.id}  active  alice,bob  ${pair.body.cwd}`,
    ].sort(),
  );
});

test("chat.ts list prints the daemon's refusal and exits non-zero (#431)", async (t) => {
  // The real daemon does not refuse `GET /rooms`, so a fake one does.
  const fake = createServer((req, res) => {
    res.writeHead(req.url === "/version" ? 200 : 503, {
      "content-type": "application/json",
    });
    res.end(
      JSON.stringify(
        req.url === "/version"
          ? { apiVersion: API_VERSION }
          : { error: { code: "shutting_down", message: "going away" } },
      ),
    );
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );

  const r = await spawnCli(t, ["list"], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  }).done;
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.trim(), "error: going away");
});

test("chat.ts dismiss stops a room, and prints the daemon's refusal or the usage (#431)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const room = await api<RoomDto>(d, "POST", "/rooms", {
    cwd,
    agents: [{ cmd: REMEMBER }],
  });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  const id = room.body.id;
  const chat = (...args: string[]) =>
    spawnCli(t, args, "chat.ts", { XDG_RUNTIME_DIR: runtime }).done;

  const ok = await chat("dismiss", id);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout, `dismissed ${id}\n`);
  const gone = await api<RoomDto>(d, "GET", `/rooms/${id}`);
  assert.equal(gone.body.status, "dismissed");

  const again = await chat("dismiss", id);
  assert.equal(again.code, 1);
  assert.equal(again.stderr.trim(), `error: room ${id} is already dismissed`);

  const unknown = await chat("dismiss", "room-x");
  assert.equal(unknown.code, 1);
  assert.equal(unknown.stderr.trim(), "error: no room room-x");

  const bare = await chat("dismiss");
  assert.equal(bare.code, 1);
  assert.equal(bare.stdout, "");
  assert.match(bare.stderr, /^usage:\n/);
  assert.match(bare.stderr, /node chat\.ts dismiss <roomId>/);
  assert.match(bare.stderr, /^ {2}\/exit +exit; the rooms/m);
  assert.match(bare.stderr, /^ {2}\/quit +alias for \/exit$/m);
  assert.doesNotMatch(bare.stderr, /\/leave/);
});

test("chat.ts scratch lists, previews, then removes only stale chat folders (#524, M11-15)", async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const d = await boot(t, runtime, [], state);
  const scratch = join(await realpath(state), "kapelle", "scratch", "chats");
  const chat = async (name: string) => {
    const r = await api<ChatDto>(d, "POST", "/chats", { cmd: REMEMBER, name });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { chat: r.body, body: r.body.agent };
  };
  const ann = await chat("ann");
  const bob = await chat("bob");
  await writeFile(join(ann.body.worktree, "live.txt"), "live\n");
  await writeFile(join(bob.body.worktree, "notes.md"), "notes\n");
  await api(d, "DELETE", `/chats/${bob.chat.id}`);
  assert.ok(existsSync(join(scratch, bob.body.id)), "the used folder is kept");

  const env = { XDG_RUNTIME_DIR: runtime, XDG_STATE_HOME: state };
  const run = (...args: string[]) => spawnCli(t, args, "chat.ts", env).done;

  const listed = await run("scratch");
  assert.equal(listed.code, 0, listed.stderr);
  assert.ok(
    listed.stdout.includes(`${ann.body.id}  in use by @ann (protected)`),
    listed.stdout,
  );
  assert.ok(listed.stdout.includes(`${bob.body.id}  stale`), listed.stdout);
  assert.match(listed.stdout, /live\.txt/);
  assert.match(listed.stdout, /notes\.md/);

  const preview = await run("scratch", "clean");
  assert.equal(preview.code, 0, preview.stderr);
  assert.match(preview.stdout, /nothing was deleted/);
  assert.ok(existsSync(join(scratch, bob.body.id)), "preview deletes nothing");

  const removed = await run("scratch", "clean", "--yes");
  assert.equal(removed.code, 0, removed.stderr);
  assert.match(removed.stdout, /notes\.md[\s\S]*removed /);
  assert.equal(existsSync(join(scratch, bob.body.id)), false);
  assert.ok(existsSync(join(scratch, ann.body.id)), "the live folder stays");
});

test("chat.ts archive lists and shows a removed chat, until retention reaps it (M11-16)", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const first = await boot(t, runtime, [], state);
  const open = async (name: string) => {
    const r = await api<ChatDto>(first, "POST", "/chats", {
      cmd: REMEMBER,
      name,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const annChat = await open("ann");
  const { id: ann } = annChat;
  const { id: bob } = await open("bob");
  await api(first, "POST", `/chats/${ann}/messages`, { text: "hi" });
  await chatIdle(first, ann);
  // Work in its scratch folder keeps it, and the remove names it in a notice.
  await writeFile(join(annChat.agent.worktree, "kept.txt"), "kept\n");
  // A live chat is in no archive.
  assert.equal((await api(first, "DELETE", `/chats/${bob}`)).status, 200);
  assert.equal((await api(first, "DELETE", `/chats/${ann}`)).status, 200);
  const archive = await api<ArchivedChat[]>(first, "GET", "/chats/archive");
  assert.equal(archive.body.length, 2, JSON.stringify(archive.body));

  const env = { XDG_RUNTIME_DIR: runtime, XDG_STATE_HOME: state };
  const run = (...args: string[]) => spawnCli(t, args, "chat.ts", env).done;

  const listed = await run("archive", "list");
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual(
    listed.stdout.trimEnd().split("\n"),
    archive.body.map(
      (a) => `${a.id}  ${a.name}  ${a.harness}  ${a.removedAt}  ${a.folder}`,
    ),
  );

  const a = archive.body.find((x) => x.id === ann);
  assert.ok(a, JSON.stringify(archive.body));
  assert.ok(a.notices.length > 0, "the kept scratch folder left a notice");
  const shown = await run("archive", "show", ann);
  assert.equal(shown.code, 0, shown.stderr);
  // The header, each notice once, then the thread.
  assert.ok(
    shown.stdout.startsWith(
      [
        `ann (${a.harness}) · removed ${a.removedAt}`,
        ...a.notices.map((n) => `! ${n.text}`),
        "you → ann: hi",
        "ann: previous: (none)",
      ].join("\n"),
    ),
    shown.stdout,
  );

  const unknown = "chat-20260101-000000-zzzz";
  for (const args of [["show", unknown], ["show"], ["list", "x"], []]) {
    const r = await run("archive", ...args);
    assert.equal(r.code, 1, r.stdout);
    assert.equal(r.stdout, "");
    if (args[1] === unknown) {
      assert.equal(
        r.stderr.trim(),
        `error: no archived chat ${unknown}; run kapelle chat archive list`,
      );
    } else {
      assert.match(r.stderr, /node chat\.ts archive show <chatId>/);
    }
  }

  // A boot with no retention window reaps both: neither lists nor shows.
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);
  await boot(t, runtime, [], state, { KAPELLE_RETENTION_MS: "0" });
  const empty = await run("archive", "list");
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(empty.stdout, "");
  const reaped = await run("archive", "show", ann);
  assert.equal(reaped.code, 1);
  assert.equal(
    reaped.stderr.trim(),
    `error: no archived chat ${ann}; run kapelle chat archive list`,
  );
});

test("chat.ts archive show treats a cut stream as an error, not a reconnect (M11-16)", async (t) => {
  const archived: ArchivedChat = {
    id: "chat-20261129-000000-abcd",
    name: "ann",
    harness: "mock-agent",
    createdAt: "2026-11-29T00:00:00.000Z",
    // A record an agent edited: a control byte must not reach the terminal.
    removedAt: "2026-11-29T00:01:00.000Z\x1b[2J",
    folder: "/tmp/chat-archive",
    notices: [],
  };
  let opened = 0;
  const fake = createServer((req, res) => {
    const json = { "content-type": "application/json" };
    if (req.url === "/version") {
      res.writeHead(200, json);
      res.end(JSON.stringify({ apiVersion: API_VERSION, capabilities: [] }));
      return;
    }
    if (req.url === "/chats/archive") {
      res.writeHead(200, json);
      res.end(JSON.stringify([archived] satisfies ArchivedChat[]));
      return;
    }
    if (req.url === `/chats/archive/${archived.id}/events`) {
      opened += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (opened === 1) {
        res.write(": ping\n\n");
        setImmediate(() => res.socket?.destroy());
      } else {
        res.end();
      }
      return;
    }
    res.writeHead(404, json);
    res.end(
      JSON.stringify({ error: { code: "not_found", message: "missing" } }),
    );
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );

  const r = await spawnCli(t, ["archive", "show", archived.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  }).done;
  assert.equal(opened, 1, "the archive stream was read once");
  assert.equal(r.code, 1, r.stderr);
  assert.equal(
    r.stdout,
    "ann (mock-agent) · removed 2026-11-29T00:01:00.000Z [2J\n",
  );
  // The error names what cut the stream.
  assert.match(r.stderr, /^error: the archive's stream was cut: \S/);
});

test("chat.ts archive show flushes every notice and a whole large answer (M11-16)", async (t) => {
  const answer = `BEGIN${"z".repeat(200_000)}END`;
  const archived: ArchivedChat = {
    id: "chat-20261129-000000-abcd",
    name: "ann",
    harness: "mock-agent",
    createdAt: "2026-11-29T00:00:00.000Z",
    removedAt: "2026-11-29T00:01:00.000Z",
    folder: "/tmp/chat-archive",
    notices: [{ text: "first notice" }, { text: "second notice" }],
  };
  const events = [
    {
      seq: 1,
      at: "2026-11-29T00:00:00.000Z",
      chatId: archived.id,
      update: {
        sessionUpdate: "_client_participant_added",
        name: "ann",
        harness: "mock-agent",
        mode: "auto",
      },
    },
    {
      seq: 2,
      at: "2026-11-29T00:00:01.000Z",
      chatId: archived.id,
      update: { sessionUpdate: "_client_user_message", text: "hi" },
    },
    {
      seq: 3,
      at: "2026-11-29T00:00:02.000Z",
      chatId: archived.id,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: answer },
      },
    },
    {
      seq: 4,
      at: "2026-11-29T00:00:03.000Z",
      chatId: archived.id,
      update: { sessionUpdate: "_client_turn_ended", stopReason: "end_turn" },
    },
  ] satisfies ChatEventLine[];
  const fake = createServer((req, res) => {
    const json = { "content-type": "application/json" };
    if (req.url === "/version") {
      res.writeHead(200, json);
      res.end(JSON.stringify({ apiVersion: API_VERSION, capabilities: [] }));
      return;
    }
    if (req.url === "/chats/archive") {
      res.writeHead(200, json);
      res.end(JSON.stringify([archived] satisfies ArchivedChat[]));
      return;
    }
    if (req.url === `/chats/archive/${archived.id}/events`) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const line of events) {
        res.write(`data: ${JSON.stringify(line)}\n\n`);
      }
      res.end();
      return;
    }
    res.writeHead(404, json);
    res.end(
      JSON.stringify({ error: { code: "not_found", message: "missing" } }),
    );
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );

  const r = await spawnCli(t, ["archive", "show", archived.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  }).done;
  assert.equal(r.code, 0, r.stderr);
  const thread = `you → ann: hi\nann: ${answer}`;
  assert.ok(
    r.stdout.includes(thread),
    `stdout had ${r.stdout.length} bytes; the answer alone is ${answer.length}`,
  );
  // Each notice once, in order, before the thread.
  assert.ok(
    r.stdout.startsWith(
      `ann (mock-agent) · removed ${archived.removedAt}\n` +
        "! first notice\n! second notice\nyou → ann: hi\n",
    ),
    r.stdout.slice(0, 200),
  );
});

test("chat.ts scratch clean treats a protected folder as success (#524)", async (t) => {
  const fake = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/version") {
      res.end(JSON.stringify({ apiVersion: API_VERSION }));
      return;
    }
    if (req.url === "/chats/scratch" && req.method === "GET") {
      res.end(
        JSON.stringify([
          {
            id: "p-live0000",
            path: "/tmp/p-live0000",
            inUse: false,
            kind: "directory",
            files: 0,
            bytes: 0,
            entries: [],
          },
        ]),
      );
      return;
    }
    if (req.url === "/chats/scratch/clean" && req.method === "POST") {
      req.resume();
      res.end(
        JSON.stringify({
          results: [
            {
              id: "p-live0000",
              path: "/tmp/p-live0000",
              removed: false,
              protected: true,
              error: "the folder is in use by @ann",
            },
          ],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(
      JSON.stringify({ error: { code: "no_route", message: "no route" } }),
    );
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );

  const r = await spawnCli(t, ["scratch", "clean", "--yes"], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  }).done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /kept \/tmp\/p-live0000: the folder is in use by @ann/,
  );
  assert.equal(r.stderr, "");
});

test("chat.ts talks to a room end to end: messages in, answers out, /dismiss stops it", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));

  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("alpha\nbeta\n/dismiss\n");
  const r = await c.done;

  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /you → mock-agent: alpha\nmock-agent: previous: \(none\)\n/,
  );
  assert.match(
    r.stdout,
    /you → mock-agent: beta\nmock-agent: previous: alpha\n/,
  );
  assert.match(r.stdout, /the room was dismissed/);
  const rooms = await listRooms<RoomReply>(d);
  assert.deepEqual(
    rooms.body.map((room) => room.status),
    ["dismissed"],
  );
});

test("piped chat.ts prints an agent's tool calls under its name, and names it once per answer", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  // The default mock turn: text, a tool call, text, a tool call, text.
  const c = spawnCli(
    t,
    ["new", "--cmd", `node ${MOCK_AGENT}`, "--cwd", cwd],
    "chat.ts",
    { XDG_RUNTIME_DIR: runtime },
  );
  c.child.stdin.end("go\n/dismiss\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /you → mock-agent: go\nmock-agent: Reading package\.json via the client… *\n {2}· Read package\.json\ngot \d+ chars\.\n {2}· Write ACP_TEST\.md\nWrote ACP_TEST\.md\./,
  );
  assert.equal(r.stdout.match(/^mock-agent:/gm)?.length, 1, r.stdout);
});

test("chat.ts prints an answer that comes in two chunks once", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));

  const c = spawnCli(
    t,
    ["new", "--cmd", `node ${MOCK_AGENT} --scenario split`, "--cwd", cwd],
    "chat.ts",
    { XDG_RUNTIME_DIR: runtime },
  );
  c.child.stdin.end("alpha\nbeta\n/dismiss\n");
  const r = await c.done;

  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /you → mock-agent: alpha\nmock-agent: previous: \(none\)\n/,
  );
  assert.match(
    r.stdout,
    /you → mock-agent: beta\nmock-agent: previous: alpha\n/,
  );
});

test("chat.ts /exit keeps the room alive, and attach replays the conversation before the next turn", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const env = { XDG_RUNTIME_DIR: runtime };

  const first = spawnCli(
    t,
    ["new", "--cmd", REMEMBER, "--cwd", cwd],
    "chat.ts",
    env,
  );
  first.child.stdin.end("alpha\n/exit\n");
  assert.equal((await first.done).code, 0);

  const rooms = await listRooms<RoomReply>(d);
  assert.deepEqual(
    rooms.body.map((room) => room.status),
    ["active"],
    "leaving kept it",
  );
  const id = rooms.body[0]?.id as string;

  const again = spawnCli(t, ["attach", id], "chat.ts", env);
  again.child.stdin.end("beta\n/dismiss\n");
  const r = await again.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /you → mock-agent: alpha\nmock-agent: previous: \(none\)\n[\s\S]*you → mock-agent: beta\nmock-agent: previous: alpha\n/,
    "history first, then the new turn — on the same harness",
  );
});

test("chat.ts attributes an answer to the roster name, not the harness label", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const c = spawnCli(
    t,
    ["new", "--cmd", REMEMBER, "--name", "alice", "--cwd", cwd],
    "chat.ts",
    { XDG_RUNTIME_DIR: runtime },
  );
  c.child.stdin.end("alpha\n/dismiss\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /alice: previous: \(none\)/);
  assert.doesNotMatch(r.stdout, /mock-agent: previous/);
});

test("piped chat.ts with no orchestrator: no mention reaches the only agent, is refused with two, and @name reaches the participant", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  // Built through the API, so no participant has the orchestrator role.
  const piped = async (
    agents: { cmd: string; name: string }[],
    in_: string,
  ) => {
    const open = await api<RoomReply>(d, "POST", "/rooms", { cwd, agents });
    assert.equal(open.status, 201, open.body.error?.message);
    const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
      XDG_RUNTIME_DIR: runtime,
    });
    c.child.stdin.end(in_);
    const r = await c.done;
    assert.equal(r.code, 0, r.stderr);
    return r;
  };
  const bob = { cmd: REMEMBER, name: "bob" };
  // One agent (#333).
  const one = await piped([bob], "hi\n/dismiss\n");
  assert.doesNotMatch(one.stderr, /no orchestrator/);
  assert.match(one.stdout, /you → bob: hi\nbob: previous: \(none\)/);

  const two = await piped(
    [bob, { cmd: REMEMBER, name: "carol" }],
    "hi\n@Bob, hi\n/dismiss\n",
  );
  assert.match(two.stderr, /no orchestrator: start with @name/);
  assert.match(two.stdout, /you → bob: hi\nbob: previous: \(none\)/);
});

/** Waits until chat `id`'s agent is idle. */
async function chatIdle(d: Parameters<typeof api>[0], id: string) {
  await until(
    `chat ${id} idle`,
    async () =>
      (await api<ChatDto>(d, "GET", `/chats/${id}`)).body.agent?.status ===
      "idle",
  );
}

test("piped chat.ts opens a chat by @name, with the chat's own commands (M11-1, M11-15)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const open = async (name: string) => {
    const r = await api<ChatDto>(d, "POST", "/chats", { cmd: REMEMBER, name });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  await open("ann");
  const bob = await open("bob");
  // A line from another chat must not appear in ann's.
  const sent = await api<MessageAccepted>(
    d,
    "POST",
    `/chats/${bob.id}/messages`,
    { text: "bob only" },
  );
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  await chatIdle(d, bob.id);

  const c = spawnCli(t, ["attach", "@ann"], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end(
    "hi\n@bob hi\n/mode auto\n/add mock\n/title changed\n/cap 41\n/config\n/dismiss\n/delete\n/exit\n",
  );
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^ann \(mock-agent\) · /);
  assert.doesNotMatch(r.stdout, /bob only/);
  assert.match(r.stdout, /\/help lists the commands; \/exit to exit/);
  assert.doesNotMatch(r.stdout, /\/leave/);
  assert.match(r.stdout, /you → ann: hi\nann: previous: \(none\)/);
  assert.match(r.stdout, /ann is now in auto mode/);
  assert.match(r.stderr, /this chat is with @ann/);
  assert.match(r.stderr, /a chat is no room: use \/chat for a new agent/);
  assert.match(r.stderr, /a chat is no room: \/title needs a room/);
  assert.match(r.stderr, /a chat is no room: \/cap needs a room/);
  assert.match(r.stderr, /\/config edits a room's project config/);
  assert.equal(
    r.stderr.split("a chat is no room: /remove removes the chat").length,
    3,
    r.stderr,
  );
  assert.equal(r.stdout.split("you → ann: hi").length, 2, r.stdout);

  // `/remove` removes the chat, and its stream ends as removed.
  const rm = spawnCli(t, ["attach", "@BOB"], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  rm.child.stdin.end("/remove\n");
  const removed = await rm.done;
  assert.equal(removed.code, 0, removed.stderr);
  assert.match(removed.stdout, /removed bob/);
  assert.match(removed.stdout, /the chat with bob was removed/);

  // A removed chat never opens again; the old hall is no room either.
  for (const [arg, why] of [
    ["@bob", /no chat named @bob/],
    ["@nobody", /no chat named @nobody/],
    ["hall", /no room hall/],
  ] as const) {
    const gone = await spawnCli(t, ["attach", arg], "chat.ts", {
      XDG_RUNTIME_DIR: runtime,
    }).done;
    assert.equal(gone.code, 1, gone.stderr);
    assert.match(gone.stderr, why);
    assert.equal(gone.stdout, "");
  }
});

test("piped chat.ts exits an M11-15 chat on /quit", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const open = await api<ChatDto>(d, "POST", "/chats", {
    cmd: REMEMBER,
    name: "solo",
  });
  assert.equal(open.status, 201, JSON.stringify(open.body));

  const c = spawnCli(t, ["attach", "@solo"], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("/quit\nnever sent\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /you → solo/);
  assert.doesNotMatch(r.stdout, /never sent/);
});

test("a piped chat that loses its stream names its agent and how to attach it (M11-15)", async (t) => {
  const ann = {
    id: "p-ann",
    name: "ann",
    harness: "mock-agent",
    mode: "auto",
    settings: { allowReadOutsideRoot: false },
    worktree: "/tmp/ann",
    sessionId: "s-ann",
    status: "idle",
    notices: [],
  } satisfies ParticipantDto;
  const chat: ChatDto = {
    id: "chat-20261129-000000-abcd",
    createdAt: "",
    updatedAt: "",
    seq: 0,
    agent: ann,
  };
  const run = async (events: Record<string, unknown>[], removed = false) => {
    const fake = createServer((req, res) => {
      const json = { "content-type": "application/json" };
      if (req.url === "/version") {
        res.writeHead(200, json);
        res.end(JSON.stringify({ apiVersion: API_VERSION, capabilities: [] }));
        return;
      }
      if (req.url === "/chats") {
        res.writeHead(200, json);
        res.end(JSON.stringify([chat]));
        return;
      }
      if (req.url === `/chats/${chat.id}/events`) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        events.forEach((update, i) => {
          res.write(
            `id: ${i + 1}\ndata: ${JSON.stringify({
              seq: i + 1,
              at: "2026-11-20T00:00:00Z",
              chatId: chat.id,
              update,
            })}\n\n`,
          );
        });
        res.end();
        return;
      }
      if (req.url === `/chats/${chat.id}`) {
        res.writeHead(removed ? 410 : 200, json);
        res.end(
          JSON.stringify(
            removed
              ? { error: { code: "chat_removed", message: "removed" } }
              : chat,
          ),
        );
        return;
      }
      res.writeHead(404, json);
      res.end(
        JSON.stringify({ error: { code: "not_found", message: "missing" } }),
      );
    });
    await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
    t.after(() => fake.close());
    const runtime = await tempDir(t);
    await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
    const { port } = fake.address() as AddressInfo;
    await writeFile(
      join(runtime, "kapelle", "daemon.json"),
      JSON.stringify({ pid: process.pid, port, token: "t" }),
      { mode: 0o600 },
    );
    return spawnCli(t, ["attach", "@ann"], "chat.ts", {
      XDG_RUNTIME_DIR: runtime,
    }).done;
  };

  const renamed = await run([
    {
      sessionUpdate: "_client_participant_added",
      name: "ann",
      harness: "mock-agent",
      mode: "auto",
    },
    { sessionUpdate: "_client_participant_changed", name: "annie" },
  ]);
  assert.equal(renamed.code, 1, renamed.stderr);
  assert.match(
    renamed.stderr,
    /lost the chat's stream; annie is still there — rejoin with: kapelle chat attach @annie/,
  );

  const empty = await run([]);
  assert.equal(empty.code, 1, empty.stderr);
  assert.match(
    empty.stderr,
    /lost the chat's stream; ann is still there — rejoin with: kapelle chat attach @ann/,
  );
  assert.doesNotMatch(empty.stderr, /@p-ann|hall/);

  const gone = await run([], true);
  assert.equal(gone.code, 0, gone.stderr);
  assert.match(gone.stdout, /the chat with ann was removed/);
});

test("piped chat.ts sends a message with no mention to the orchestrator, and @name to that participant", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    agents: [
      { cmd: REMEMBER, name: "alice", role: "orchestrator" },
      { cmd: REMEMBER, name: "bob" },
    ],
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("one\n@bob two\nthree\n@alice @bob four\n@bob\n/dismiss\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  // Each answers with its own previous prompt: two memories, one room.
  assert.match(r.stdout, /you → alice: one\nalice: previous: \(none\)/);
  assert.match(r.stdout, /you → bob: two\nbob: previous: \(none\)/);
  // Alice never ordered bob, so his answer sent her no copy (#333).
  assert.doesNotMatch(r.stdout, /\[copy\]/);
  assert.match(r.stdout, /you → alice: three\nalice: previous: one/);
  assert.match(r.stderr, /name one participant/);
  assert.match(r.stderr, /nothing to send/);
});

test("kapelle chat runs chat.ts", async (t) => {
  const r = await runCli(t, ["chat", "--help"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /node chat\.ts new --agent/);
});

test("kapelle chat takes a flag whose value is also a verb", async (t) => {
  // The dispatcher must remove the verb's own argv word, not the first
  // literal "chat", which here is `--name`'s value.
  const r = await runCli(t, [
    "--name",
    "chat",
    "--cwd",
    "/tmp",
    "chat",
    "--help",
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /node chat\.ts new --agent/);
});

test("piped chat.ts sends /leave as a message, and takes /exit after an @name", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("@mock-agent /leave\n@mock-agent /exit\nnever sent\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /you → mock-agent: \/leave\nmock-agent: previous: \(none\)/,
  );
  assert.doesNotMatch(r.stdout, /never sent/);
});

test("chat.ts new and /new send a local folder or the daemon's home path (M11-5)", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const runtime = await tempDir(t);
  const home = await realpath(await tempDir(t));
  const repo = await realpath(await gitRepo(t));
  await symlink(repo, join(home, "app"));
  const d = await boot(t, runtime, [], undefined, { HOME: home });
  await added(d, repo);

  const open = async (
    env: Record<string, string>,
    cwd: string,
    name: string,
    extra: string[] = [],
  ) => {
    const c = spawnCli(
      t,
      ["new", "--cmd", REMEMBER, "--name", name, ...extra],
      "chat.ts",
      env,
      cwd,
    );
    c.child.stdin.end("/exit\n");
    return c.done;
  };

  // Local: no --cwd is the folder `kapelle chat new` was typed in.
  const local = await open(
    {
      XDG_RUNTIME_DIR: runtime,
      XDG_CONFIG_HOME: await tempDir(t),
    },
    repo,
    "local",
  );
  assert.equal(local.code, 0, local.stderr);

  // Remote: `~/app` is on the daemon's disk; `elsewhere` is not.
  const configHome = await tempDir(t);
  await mkdir(join(configHome, "kapelle"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(configHome, "kapelle", "client.json"),
    JSON.stringify({ daemonAddress: d.url, accessKey: d.token }),
    { mode: 0o600 },
  );
  const elsewhere = await tempDir(t);
  const remoteEnv = {
    XDG_RUNTIME_DIR: await tempDir(t),
    XDG_CONFIG_HOME: configHome,
    HOME: await tempDir(t),
  };
  const remote = await open(remoteEnv, elsewhere, "remote", ["--cwd", "~/app"]);
  assert.equal(remote.code, 0, remote.stderr);

  // The same path in a piped `/new`, through `chat/piped.ts`'s remote flag.
  const listed = await api<RoomListEntry[]>(d, "GET", "/rooms");
  const initial = listed.body.find((r) =>
    r.participants.some((p) => p.name === "local"),
  );
  assert.ok(initial);
  const c = spawnCli(
    t,
    ["attach", initial.id],
    "chat.ts",
    remoteEnv,
    elsewhere,
  );
  c.child.stdin.end(
    `/new --cmd "${REMEMBER}" --name remote-slash --cwd app\n/exit\n`,
  );
  const slash = await c.done;
  assert.equal(slash.code, 0, slash.stderr);
  assert.match(slash.stdout, /opened room/);
  assert.match(slash.stdout, /attach with: kapelle chat attach/);

  const rooms = await api<RoomListEntry[]>(d, "GET", "/rooms");
  assert.equal(rooms.status, 200);
  for (const [name, cwd] of [
    ["local", repo],
    ["remote", repo],
    ["remote-slash", repo],
  ] as const) {
    const room = rooms.body.find((r) =>
      r.participants.some((p) => p.name === name),
    );
    assert.ok(room, name);
    assert.equal(room.cwd, cwd, name);
  }
});

test("kapelle chat takes the global --quiet and --verbose", async (t) => {
  const r = await runCli(t, ["chat", "--quiet", "--verbose", "--help"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /node chat\.ts new --agent/);
});

// --- room commands (M4-5) -----------------------------------------------------

test("the piped chat prints the setup list on /setup, and /setup done says done (M9-3)", {
  skip: needs("sh"),
}, async (t) => {
  // The fake agents, and only the tools the room needs: node for the mock
  // harness, git for the repository.
  const bin = await fakePath(t);
  await symlink(process.execPath, join(bin, "node"));
  await symlink(
    execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(),
    join(bin, "git"),
  );
  const { d, runtime } = await bootFinding(t, bin);
  const cwd = await added(d, await gitRepo(t));
  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  await c.waitFor("type a message");
  c.child.stdin.write("/setup\n");
  await c.waitFor("After an install");
  c.child.stdin.write("/setup done\n");
  await c.waitFor("setup done");
  c.child.stdin.end("/exit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stdout,
    /^claude +claude 2\.1\.307; needs claude-agent-acp: npm i -g @agentclientprotocol\/claude-agent-acp@0\.89\.1$/m,
  );
  assert.match(r.stdout, /^opencode +ready \(opencode 2\.0\.18\)$/m);
  const after = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(after.body.done, true);
});

test("piped chat.ts says how to add a folder that /new is refused for", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const other = await gitRepo(t);
  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end(`/new --cmd "${REMEMBER}" --cwd ${other}\n/exit\n`);
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /has not been added to the daemon/);
  assert.ok(
    r.stderr.includes(`add it first: kapelle daemon add ${other}`),
    r.stderr,
  );
});

test("piped chat.ts refuses a bare /new, /add or /loop, /term and /logo", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("/new\n/add\n/loop\n/term\n/logo ocean\n/exit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /! a form needs a terminal: \/new/);
  assert.match(r.stderr, /! a form needs a terminal: \/add </);
  assert.match(r.stderr, /! a form needs a terminal: \/loop </);
  assert.doesNotMatch(r.stderr, /form needs a terminal: usage: \/loop/);
  assert.match(
    r.stderr,
    process.platform === "win32"
      ? /! \/term is not available on Windows/
      : /! a shell needs the full-screen chat/,
  );
  assert.match(r.stderr, /! the logo is in the sidebar: run kapelle chat/);
});

test("piped /delete waits for the next line, then keeps a dismissed room open after 409", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(
    d,
    "POST",
    "/rooms",
    withAgent(cwd, REMEMBER),
  );
  assert.equal(open.status, 201, open.body.error?.message);
  const room = open.body;
  const dev = only(room);
  await commitAt(dev.worktree, "dev.txt");
  await writeFile(join(dev.worktree, "draft.txt"), "half a thought\n");

  const c = spawnCli(t, ["attach", room.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  let stderr = "";
  c.child.stderr.setEncoding("utf8").on("data", (text) => {
    stderr += text;
  });
  c.child.stdin.write("/delete\n/delete\n");
  // The refusal is two writes to stderr: wait for the last, then check both.
  await until("the delete refusal", () =>
    stderr.includes("then type /delete again"),
  );
  assert.match(stderr, /draft\.txt/);
  assert.match(stderr, /commit or remove them, then type \/delete again/);
  const held = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
  assert.equal(held.status, 200);
  assert.equal(held.body.status, "dismissed");
  assert.ok(
    existsSync(join(dev.worktree, "draft.txt")),
    "the refused delete kept the file",
  );
  assert.equal(c.child.exitCode, null, stderr);

  await rm(join(dev.worktree, "draft.txt"));
  c.child.stdin.write("/delete\n/delete\n");
  c.child.stdin.end();
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /delete room-[^:]+: 1 branch/);
  assert.match(r.stdout, /1 unmerged commit/);
  assert.match(r.stdout, /dev\.txt/);
  assert.match(r.stdout, /the room is dismissed; \/delete to remove it/);
  assert.match(r.stdout, /deleted room-/);
  assert.equal((await api(d, "GET", `/rooms/${room.id}`)).status, 410);
});

test("piped attach exits 0 when another client deletes its paused room", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const { first, id, again, runtime } = await roomToRestart(t, REMEMBER);
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);
  const d = await again();
  const c = spawnCli(t, ["attach", id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  await c.waitFor("type a message");
  const deleted = await api(d, "DELETE", `/rooms/${id}`);
  assert.equal(deleted.status, 204, JSON.stringify(deleted.body));
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /the room was deleted/);
  assert.doesNotMatch(r.stdout, /lost|may have restarted/);
});

test("piped attach exits when a held dismissed room is deleted", async (t) => {
  let deleted = false;
  let stream: ServerResponse | undefined;
  const room: RoomDto = {
    id: "room-x",
    cwd: "/tmp/room-x",
    status: "dismissed",
    createdAt: "",
    updatedAt: "",
    seq: 0,
    participants: [],
  };
  const fake = createServer((req, res) => {
    const type = { "content-type": "application/json" };
    if (req.url === "/version") {
      res.writeHead(200, type);
      res.end(JSON.stringify({ apiVersion: API_VERSION, capabilities: [] }));
      return;
    }
    if (req.url === "/rooms/room-x/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      stream = res;
      return;
    }
    if (req.url === "/rooms/room-x" && !deleted) {
      res.writeHead(200, type);
      res.end(JSON.stringify(room));
      return;
    }
    res.writeHead(410, type);
    res.end(
      JSON.stringify({
        error: { code: "room_deleted", message: "room room-x was deleted" },
      }),
    );
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );

  const c = spawnCli(t, ["attach", "room-x"], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  let out = "";
  c.child.stdout.setEncoding("utf8").on("data", (text: string) => {
    out += text;
  });
  await c.waitFor("type a message");
  await until("the room event stream", () => stream !== undefined);
  deleted = true;
  stream?.end();
  await until("the room to settle", () =>
    /the room is dismissed; \/delete|the room was deleted/.test(out),
  );
  // The chat can exit between the check and the write: on Windows that is an
  // EPIPE on its stdin (#658).
  c.child.stdin.on("error", () => {});
  if (c.child.exitCode === null) c.child.stdin.end("/exit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /the room was deleted/);
  assert.doesNotMatch(r.stdout, /the room is dismissed; \/delete/);
});

test("piped attach of a dismissed room waits in read-only mode", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(
    d,
    "POST",
    "/rooms",
    withAgent(cwd, REMEMBER),
  );
  assert.equal(open.status, 201, open.body.error?.message);
  assert.equal(
    (await api(d, "POST", `/rooms/${open.body.id}/dismiss`)).status,
    200,
  );

  const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  await c.waitFor("the room is dismissed; /delete to remove it, /exit to exit");
  c.child.stdin.end("hello\n/exit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /the room is dismissed; \/delete to remove it/);
  assert.equal(
    r.stderr.trim(),
    "! the room is dismissed; /delete, /help or /exit",
    "one refusal for the message, then /exit ends the chat",
  );
});

test("piped /delete changes nothing unless the next line is /delete", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(
    d,
    "POST",
    "/rooms",
    withAgent(cwd, REMEMBER),
  );
  assert.equal(open.status, 201, open.body.error?.message);
  const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("/delete\n/help\n/exit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /type \/delete again to confirm/);
  assert.match(r.stdout, /\/setup \[done\]/);
  assert.match(r.stdout, /\/exit +\/quit/);
  assert.doesNotMatch(r.stdout, /\/leave/);
  const still = await api<RoomReply>(d, "GET", `/rooms/${open.body.id}`);
  assert.equal(still.status, 200);
  assert.equal(still.body.status, "active");
});

test("piped chat.ts takes the room commands, and names the room /new or /loop opened", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(
    d,
    await gitRepo(t, { files: { ".kapelle/loops/fix.md": "steps\n" } }),
  );
  // Both participants are in the room the pipe reads at the start, so each
  // `@name` resolves without waiting for the stream to replay.
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    agents: [
      { cmd: REMEMBER, name: "alice", role: "orchestrator" },
      { cmd: REMEMBER, name: "bob" },
    ],
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end(
    `/add --cmd "${REMEMBER}" --name carol\n` +
      "@bob /role tester\n" +
      "@bob /mode safe\n" +
      "@bob /remove\n" +
      `/new --cmd "${REMEMBER}" --title second --cwd ${cwd}\n` +
      `/loop fix 9 --cmd "${REMEMBER}" --cwd ${cwd}\n` +
      "/dismiss\n",
  );
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  for (const line of [
    "added carol (mock-agent, auto)",
    "bob is now tester",
    "bob is now in safe mode",
    "removed bob",
    "opened room second",
    "opened room fix-9; po has the start",
    "the room was dismissed",
  ]) {
    assert.ok(
      `${r.stdout}${r.stderr}`.includes(line),
      `${line} not in:\n${r.stdout}\n${r.stderr}`,
    );
  }
  // The pipe stays in the room it read; the new room is reached by attach.
  const rooms = await listRooms<RoomReply>(d);
  const second = rooms.body.find((room) => room.title === "second");
  assert.ok(second, JSON.stringify(rooms.body));
  assert.ok(
    r.stdout.includes(`attach with: kapelle chat attach ${second.id}`),
    r.stdout,
  );
  const loop = rooms.body.find((room) => room.title === "fix-9");
  assert.ok(loop, JSON.stringify(rooms.body));
  assert.ok(
    r.stdout.includes(`attach with: kapelle chat attach ${loop.id}`),
    r.stdout,
  );
});

test("piped chat.ts prints the room's project config on /config (M10-5)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(
    d,
    await gitRepo(t, { files: { ".kapelle/config.json": '{"ttlMs": 60000}' } }),
  );
  const c = spawnCli(t, ["new", "--cmd", REMEMBER, "--cwd", cwd], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("/config\n/exit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^config for .+\.kapelle[\\/]config\.json\)$/m);
  assert.match(r.stdout, /^ttlMs = 60000 \(config\)$/m);
  assert.match(r.stdout, /^stallIdleMs = 300000 \(default\)$/m);
  assert.match(r.stdout, /^linkPaths = \[\] \(default\)$/m);
});

test("piped /config prints an invalid file's refusal and hint, not rows (#504)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(
    d,
    "POST",
    "/rooms",
    withAgent(cwd, REMEMBER),
  );
  assert.equal(open.status, 201, open.body.error?.message);
  await mkdir(join(cwd, ".kapelle"), { recursive: true });
  await writeFile(join(cwd, ".kapelle", "config.json"), '{"ttlMs": "soon"}', {
    mode: 0o644,
  });

  const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end("/config\n/exit\n");
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /^! .*"ttlMs".*must be a whole number/m);
  assert.match(
    r.stderr,
    /^fix the file by hand, or run \/config in the chat on a terminal to replace it$/m,
  );
  assert.doesNotMatch(r.stdout, /^config for /m);
});

test("piped chat.ts lists an agent's live models, and changes its model (M9-6)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    agents: [{ cmd: `node ${MOCK_AGENT} --scenario models`, name: "alice" }],
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end(
    "@alice /model\n@alice /model mock/smart\n@alice /model\n/exit\n",
  );
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  const out = r.stdout;
  const at = (line: string, from = 0) => {
    const i = out.indexOf(line, from);
    assert.notEqual(i, -1, `${line} not after ${from} in:\n${out}`);
    return i;
  };
  const first = at('alice runs on "mock/fast"');
  at("* mock/fast  Fast", first);
  at("  mock/smart  Smart", first);
  const set = at('alice now runs on the model "mock/smart"', first);
  const again = at('alice runs on "mock/smart"', set);
  at("* mock/smart  Smart", again);
});

test("piped chat.ts lists an agent's thinking levels, and changes its level (M9-9)", async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    agents: [{ cmd: `node ${MOCK_AGENT} --scenario levels`, name: "alice" }],
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const c = spawnCli(t, ["attach", open.body.id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  c.child.stdin.end(
    "@alice /level\n@alice /level max\n@alice /level low\n@alice /level\n/exit\n",
  );
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  const out = r.stdout;
  const at = (line: string, from = 0) => {
    const i = out.indexOf(line, from);
    assert.notEqual(i, -1, `${line} not after ${from} in:\n${out}`);
    return i;
  };
  const first = at('alice thinks at "high"');
  at("  low  LOW", first);
  at("* high  HIGH", first);
  // The daemon's refusal: mock/fast does not list max.
  assert.match(r.stderr, /"max" is not a thinking level of mock-agent/);
  const set = at('alice now thinks at the level "low"', first);
  const again = at('alice thinks at "low"', set);
  at("* low  LOW", again);
});

// --- a room across a restart (M6-7a, #151) ----------------------------------

test("chat.ts on a pipe rides out a restart: the participant reads paused, and a message is answered", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const { first, cwd, id, again, runtime } = await roomToRestart(t, REMEMBER);
  const c = spawnCli(t, ["attach", id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  await c.waitFor("type a message");
  c.child.stdin.write("alpha\n");
  await c.waitFor("previous: (none)");

  // A clean stop pauses the room, ends its stream and removes `daemon.json`
  // (M6-7d): the screen waits for the next daemon instead of ending.
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);
  const second = await again();
  await c.waitFor("is paused; a message revives it");

  c.child.stdin.write("beta\n");
  await c.waitFor("is back with a fresh session");
  await roomIdle(second, id);
  c.child.stdin.end();
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /the daemon restarted/);
  assert.equal(r.stdout.match(/previous: \(none\)/g)?.length, 2, r.stdout);
  assert.deepEqual(answersIn(await roomLog(cwd, id)), [
    "previous: (none)",
    "previous: (none)",
  ]);
});

test("chat.ts on a pipe: a diff while the daemon is away says so, and the screen stays", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const { first, id, again, runtime, alice } = await roomToRestart(t, REMEMBER);
  const c = spawnCli(t, ["attach", id], "chat.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  await c.waitFor("type a message");
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);
  // A screen that ends fails here at once, not on the test's timeout.
  const ended = c.done.then((r) => {
    throw new Error(`the screen ended with ${r.code}: ${r.stderr}`);
  });
  ended.catch(() => {});
  c.child.stdin.write(`@${alice.name} /diff\n`);
  await again();
  await Promise.race([c.waitFor("is paused; a message revives it"), ended]);
  c.child.stdin.end();
  const r = await c.done;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /the daemon did not answer/);
});
