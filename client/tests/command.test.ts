/**
 * The typed room commands — `client/command.ts`, story M4-5 (#181).
 *
 * The parser and route helpers that can run without a full daemon.
 * `tests/daemon-rooms.test.ts` sends each command to its real HTTP route, and
 * shows each refusal's message, against `mock-agent.mjs`.
 */

import assert from "node:assert/strict";
import { mkdtemp, rmdir } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { unixOnly } from "../../integration/helpers.ts";
import { resolveAgent } from "../../protocol/registry.ts";
import {
  CHAT_NO_CONFIG,
  deletePreviewLines,
  HELP,
  levelLines,
  loopCommand,
  modelLines,
  parseChatCommand,
  parseCommand,
  participantNow,
  runChatCommand,
  runCommand,
  USAGE,
} from "../command.ts";
import type {
  ArchivedChat,
  ChatDto,
  Diff,
  ParticipantDto,
} from "../contract.ts";
import type { DaemonAddress } from "../daemon.ts";
import { agentDiff } from "../diff.ts";
import { FOLDER_GONE } from "../folder.ts";

const roster = [
  { id: "p-a", name: "alice", role: "orchestrator" },
  { id: "p-b", name: "Bob" },
];
const parse = (s: string) => parseCommand(s, roster);

function sendJson(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
  } else {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }
}

test("a line that is not a known command is a message", () => {
  for (const s of [
    "hello",
    "@bob hi",
    "/usr/bin is slow",
    "/dismiss the old plan",
    "/leave",
    "@bob /leave",
    "@bob /leave now",
    "/term now",
  ]) {
    assert.equal(parse(s), undefined, s);
  }
});

test("room commands ignore a leading mention", () => {
  assert.deepEqual(parse("/exit"), { verb: "exit" });
  assert.deepEqual(parse("/quit"), { verb: "exit" });
  assert.deepEqual(parse("@bob /exit"), { verb: "exit" });
  assert.deepEqual(parse("@bob /quit"), { verb: "exit" });
  assert.deepEqual(parse("/dismiss"), { verb: "dismiss" });
  assert.deepEqual(parse("@bob /help"), { verb: "help" });
  assert.deepEqual(parse("@bob /term"), { verb: "term" });
  assert.deepEqual(parse("@bob /add"), { verb: "form", form: "add" });
  assert.deepEqual(parse("/new"), { verb: "form", form: "new" });
  assert.deepEqual(parse("/loop"), { verb: "form", form: "loop" });
});

test("/help lists /exit and /quit, not /leave", () => {
  const text = HELP.join("\n");
  assert.match(text, /\/exit/);
  assert.match(text, /\/quit/);
  assert.doesNotMatch(text, /\/leave/);
});

test("/add takes a harness or --cmd, and quotes keep spaces", () => {
  assert.deepEqual(
    parse(
      `/add --cmd "node x.mjs --scenario remember" --name carol --role tester --mode ask --base @alice`,
    ),
    {
      verb: "add",
      agent: {
        agent: undefined,
        cmd: "node x.mjs --scenario remember",
        name: "carol",
        role: "tester",
        mode: "ask",
        model: undefined,
        base: "@alice",
      },
    },
  );
  // `none` is no role, as in `@name /role none`.
  assert.deepEqual(parse("/add pi --role none"), {
    verb: "add",
    agent: {
      agent: "pi",
      cmd: undefined,
      name: undefined,
      role: undefined,
      mode: undefined,
      model: undefined,
      base: undefined,
    },
  });
  // M9-5: sent as typed; the harness checks it.
  const model = parse("/add claude --model opus");
  assert.ok(model && "agent" in model);
  assert.equal(model.agent.model, "opus");
  const bad = parse("/add claude --colour red");
  assert.ok(bad && "error" in bad && /colour/.test(bad.error), String(bad));
  const two = parse("/add claude pi");
  assert.ok(two && "error" in two && /one harness/.test(two.error));
});

test("/add --cmd keeps nested quotes so the daemon splits a path with spaces", () => {
  const parsed = parse(
    String.raw`/add --cmd "'C:\Program Files\nodejs\node.exe'" --name bob`,
  );
  assert.ok(parsed && "agent" in parsed);
  assert.equal(
    parsed.agent.cmd,
    String.raw`'C:\Program Files\nodejs\node.exe'`,
  );
  const spec = resolveAgent("", parsed.agent.cmd);
  assert.equal(
    spec.launch.command,
    String.raw`C:\Program Files\nodejs\node.exe`,
  );
  assert.deepEqual(spec.launch.args, []);

  // The client must not re-quote a normal two-word command.
  const plain = parse(`/add --cmd "node x.mjs"`);
  assert.ok(plain && "agent" in plain);
  const plainSpec = resolveAgent("", plain.agent.cmd);
  assert.equal(plainSpec.launch.command, "node");
  assert.deepEqual(plainSpec.launch.args, ["x.mjs"]);
});

test("/chat starts a chat; alone it opens its form; /add in a chat refuses (M11-1, M11-15)", () => {
  assert.deepEqual(
    parse(`/chat pi --cmd "node x.mjs" --name ann --mode ask --model m`),
    {
      verb: "chat",
      agent: {
        agent: "pi",
        cmd: "node x.mjs",
        name: "ann",
        mode: "ask",
        model: "m",
      },
    },
  );
  assert.deepEqual(parse("/chat"), { verb: "form", form: "chat" });
  // A chat has no roles.
  assert.match(
    (parse("/chat pi --role tester") as { error: string }).error,
    /role/,
  );
  const bob = { id: "p-b", name: "bob" };
  assert.deepEqual(parseChatCommand("/add pi", bob), {
    error: "a chat is no room: use /chat for a new agent",
  });
  assert.deepEqual(parseChatCommand("/add", bob), {
    error: "a chat is no room: use /chat for a new agent",
  });
  assert.equal(
    USAGE.chat,
    "/chat <harness> [--cmd c] [--name n] [--mode m] [--model id] [--cwd dir]",
  );
});

test("/chat and /add take an agent's own --cwd, made absolute; without it none is sent (M11-2)", () => {
  const agentOf = (line: string) => {
    const c = parse(line);
    assert.ok(c && "agent" in c, line);
    return c.agent;
  };
  // `resolve`, as Windows puts the drive on a rooted path.
  assert.equal(agentOf("/chat pi --cwd /srv/app").cwd, resolve("/srv/app"));
  assert.equal(
    agentOf("/chat pi --cwd app").cwd,
    resolve(process.cwd(), "app"),
  );
  assert.equal(
    agentOf("/add pi --name ann --cwd /srv/app").cwd,
    resolve("/srv/app"),
  );
  // No `cwd` key at all: the room's folder, or a chat's scratch folder.
  assert.equal("cwd" in agentOf("/chat pi"), false);
  assert.equal("cwd" in agentOf("/add pi"), false);
});

test("with a daemon address set, a typed --cwd goes as typed and none is ~ (M11-5)", () => {
  const remote = (line: string) => parseCommand(line, roster, undefined, true);
  const folderOf = (line: string) => {
    const c = remote(line);
    assert.ok(c && "verb" in c, line);
    if (c.verb === "new" || c.verb === "loop") return c.body.cwd;
    assert.ok("agent" in c, line);
    return c.agent.cwd;
  };
  assert.equal(folderOf("/new pi --cwd src/app"), "src/app");
  assert.equal(folderOf("/new pi --cwd ~/app"), "~/app");
  assert.equal(folderOf("/new pi"), "~");
  assert.equal(folderOf("@bob /loop fix 269 --cwd app"), "app");
  assert.equal(folderOf("@bob /loop fix 269"), "~");
  assert.equal(folderOf("/chat pi --cwd ~/app"), "~/app");
  // A chat with no folder still gets a scratch folder (M11-2).
  assert.equal(folderOf("/chat pi"), undefined);
});

test("/title and /cap need a room in a chat; both still work in a room (#517)", () => {
  const bob = { id: "p-b", name: "bob" };
  for (const line of ["/title login bug", "@bob /title login bug", "/title"]) {
    assert.deepEqual(parseChatCommand(line, bob), {
      error: "a chat is no room: /title needs a room",
    });
  }
  for (const line of ["/cap 41", "@bob /cap 12"]) {
    assert.deepEqual(parseChatCommand(line, bob), {
      error: "a chat is no room: /cap needs a room",
    });
  }
  assert.deepEqual(parseCommand("/title login bug", roster), {
    verb: "title",
    title: "login bug",
  });
  assert.deepEqual(parseCommand("/cap 41", roster), {
    verb: "cap",
    turnCap: 41,
  });
});

test("a chat's own commands: no @name, and no room verb (M11-15)", () => {
  const bob = { id: "p-b", name: "bob" };
  assert.deepEqual(parseChatCommand("/cancel", bob), {
    verb: "cancel",
    id: "p-b",
    name: "bob",
  });
  assert.deepEqual(parseChatCommand("@bob /mode safe", bob), {
    verb: "patch",
    id: "p-b",
    name: "bob",
    change: { mode: "safe" },
  });
  assert.deepEqual(parseChatCommand("/remove", bob), {
    verb: "remove",
    id: "p-b",
    name: "bob",
  });
  for (const verb of ["dismiss", "delete"]) {
    assert.deepEqual(parseChatCommand(`/${verb}`, bob), {
      error: "a chat is no room: /remove removes the chat",
    });
  }
  assert.match(
    (parseChatCommand("/role tester", bob) as { error: string }).error,
    /no roles/,
  );
  assert.match(
    (parseChatCommand("/ff --from @bob", bob) as { error: string }).error,
    /one agent/,
  );
  assert.deepEqual(parseChatCommand("/config", bob), {
    error: "/config edits a room's project config: open a room first",
  });
  // What works from any view still works in a chat.
  assert.deepEqual(parseChatCommand("/chat", bob), {
    verb: "form",
    form: "chat",
  });
  assert.equal(parseChatCommand("hello", bob), undefined);
});

test("runChatCommand refuses /config and /ff before any request in a chat (M11-15)", async () => {
  const d: DaemonAddress = { port: 1, token: "t", fromClient: false };
  assert.deepEqual(
    await runChatCommand(d, "chat-20260101-000000-aaaa", {
      verb: "config",
      cwd: "/tmp",
      patch: {},
    }),
    { ok: false, code: "invalid_request", message: CHAT_NO_CONFIG },
  );
  // `/ff` builds `forward`; the refusal keeps the typed verb's words.
  assert.deepEqual(
    await runChatCommand(d, "chat-20260101-000000-aaaa", {
      verb: "forward",
      id: "p-b",
      name: "bob",
      fromId: "p-a",
      fromName: "ann",
    }),
    {
      ok: false,
      code: "invalid_request",
      message: "a chat has one agent: /ff needs a room",
    },
  );
});

test("a chat's cancel, live agent read, diff and remove use /chats routes (M11-15)", async (t) => {
  const chat: ChatDto = {
    id: "chat-20260101-000000-aaaa",
    createdAt: "",
    updatedAt: "",
    seq: 0,
    agent: {
      id: "p-bob00000",
      name: "bob",
      harness: "mock",
      mode: "auto",
      settings: { allowReadOutsideRoot: false },
      worktree: "/tmp/bob",
      sessionId: "s1",
      status: "idle",
      notices: [],
    },
  };
  const diff: Diff = {
    text: "diff --git a/a b/a",
    files: 1,
    added: 1,
    removed: 0,
  };
  const archived: ArchivedChat = {
    id: chat.id,
    name: "bob",
    harness: "mock",
    createdAt: "",
    removedAt: "",
    folder: "/tmp/archive/chat",
    notices: [],
  };
  const calls: string[] = [];
  const server = createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    calls.push(key);
    if (key === `POST /chats/${chat.id}/turns/current/cancel`) {
      return sendJson(res, 202, chat);
    }
    if (key === `GET /chats/${chat.id}`) return sendJson(res, 200, chat);
    if (key === `GET /chats/${chat.id}/diff?against=head`) {
      return sendJson(res, 200, diff);
    }
    if (key === `DELETE /chats/${chat.id}`) {
      return sendJson(res, 200, archived);
    }
    sendJson(res, 500, { error: { code: "unexpected", message: key } });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(
    () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  );
  const d: DaemonAddress = {
    port: (server.address() as AddressInfo).port,
    token: "tok",
    fromClient: false,
  };
  const who = { id: chat.agent.id, name: chat.agent.name };

  assert.deepEqual(
    await runChatCommand(d, chat.id, { verb: "cancel", ...who }),
    { ok: true, line: "cancelling bob's turn" },
  );
  const now = await participantNow(d, { chatId: chat.id }, who.id);
  assert.equal(now.ok && now.p.id, chat.agent.id);
  const changes = await agentDiff(d, { chatId: chat.id }, who.id, "head");
  assert.equal(changes.ok && changes.body.files, 1);
  assert.deepEqual(
    await runChatCommand(d, chat.id, { verb: "remove", ...who }),
    { ok: true, line: "removed bob" },
  );
  assert.deepEqual(calls, [
    `POST /chats/${chat.id}/turns/current/cancel`,
    `GET /chats/${chat.id}`,
    `GET /chats/${chat.id}/diff?against=head`,
    `DELETE /chats/${chat.id}`,
  ]);
});

test("/new makes its harness a developer, and resolves --cwd", () => {
  assert.deepEqual(parse("/new pi --name ann --cwd sub --title fix"), {
    verb: "new",
    body: {
      cwd: resolve("sub"),
      title: "fix",
      agents: [
        {
          agent: "pi",
          cmd: undefined,
          name: "ann",
          model: undefined,
          role: "developer",
        },
      ],
    },
  });
  const model = parse("/new pi --model deepseek/chat");
  assert.ok(model && "body" in model);
  assert.equal(model.body.agents?.[0]?.model, "deepseek/chat");
  const alone = parse("/new --model x");
  assert.ok(alone && "error" in alone && /--model needs/.test(alone.error));
  const empty = parse("/new --title x");
  assert.ok(empty && "body" in empty);
  assert.deepEqual(empty.body.agents, []);
  const named = parse("/new --name ann");
  assert.ok(named && "error" in named && /--name needs/.test(named.error));
});

test("/new and /add reject an empty --model before any request (#466)", () => {
  assert.deepEqual(parse('/new pi --model ""'), { error: USAGE.new });
  assert.deepEqual(parse('/add pi --model ""'), { error: USAGE.add });
});

test("an agent command needs @name, and never falls back to the orchestrator", () => {
  assert.deepEqual(parse("/remove"), {
    error: "name the agent: @name /remove",
  });
  assert.deepEqual(parse("@nobody /cancel"), {
    error: "no participant named @nobody",
  });
  assert.deepEqual(parse("@bob /remove"), {
    verb: "remove",
    id: "p-b",
    name: "Bob",
  });
  assert.deepEqual(parse("@BOB: /cancel"), {
    verb: "cancel",
    id: "p-b",
    name: "Bob",
  });
});

test("rename, role and mode are one PATCH each; role none clears it", () => {
  const patch = (change: object) => ({
    verb: "patch",
    id: "p-b",
    name: "Bob",
    change,
  });
  assert.deepEqual(parse("@bob /rename carol"), patch({ name: "carol" }));
  assert.deepEqual(parse("@bob /role tester"), patch({ role: "tester" }));
  assert.deepEqual(parse("@bob /role none"), patch({ role: null }));
  assert.deepEqual(parse("@bob /mode ask"), patch({ mode: "ask" }));
  // The daemon checks the value; the screen never guesses.
  assert.deepEqual(parse("@bob /mode loud"), patch({ mode: "loud" }));
  for (const s of ["@bob /rename", "@bob /mode ask safe", "@bob /cancel now"]) {
    const r = parse(s);
    assert.ok(r && "error" in r && /^usage:/.test(r.error), s);
  }
});

test("@name /model <id> is a PATCH, and @name /model alone asks for the list (M9-6)", () => {
  assert.deepEqual(parse("@bob /model mock/smart"), {
    verb: "patch",
    id: "p-b",
    name: "Bob",
    change: { model: "mock/smart" },
  });
  assert.deepEqual(parse("@bob /model"), {
    verb: "models",
    id: "p-b",
    name: "Bob",
  });
  const r = parse("@bob /model a b");
  assert.ok(r && "error" in r && r.error === "usage: @name /model [id]");
  const bare = parse("/model x");
  assert.ok(bare && "error" in bare && /@name \/model/.test(bare.error));
});

test("the model list marks the one in use, and says why there is none (M9-6)", () => {
  const p = (over: Partial<ParticipantDto>): ParticipantDto => ({
    id: "p-b",
    name: "bob",
    harness: "mock-agent",
    mode: "auto",
    settings: { allowReadOutsideRoot: false },
    worktree: "/w",
    sessionId: "s",
    status: "idle",
    notices: [],
    ...over,
  });
  assert.deepEqual(
    modelLines(
      p({
        model: "mock/fast",
        models: [
          { id: "mock/fast", name: "Fast" },
          { id: "x", name: "x" },
        ],
      }),
    ),
    [
      'bob runs on "mock/fast"',
      "* mock/fast  Fast",
      "  x",
      "@bob /model <id> picks one",
    ],
  );
  assert.deepEqual(modelLines(p({})), ["bob lists no models"]);
  assert.deepEqual(modelLines(p({ status: "paused", model: "m" })), [
    "bob has no harness running; its list shows after its next start",
  ]);
});

test("@name /level <id> is a PATCH, and @name /level alone asks for the list (M9-9)", () => {
  assert.deepEqual(parse("@bob /level max"), {
    verb: "patch",
    id: "p-b",
    name: "Bob",
    change: { thoughtLevel: "max" },
  });
  assert.deepEqual(parse("@bob /level"), {
    verb: "levels",
    id: "p-b",
    name: "Bob",
  });
  const r = parse("@bob /level a b");
  assert.ok(r && "error" in r && r.error === "usage: @name /level [id]");
  // No --level on /new or /add: the level is picked in the chat (#501).
  for (const line of ["/new mock --level max", "/add mock --level max"]) {
    const typed = parse(line);
    assert.ok(typed && "error" in typed, JSON.stringify(typed));
  }
});

test("the level list marks the one in use, and says why there is none (M9-9)", () => {
  const p = (over: Partial<ParticipantDto>): ParticipantDto => ({
    id: "p-b",
    name: "bob",
    harness: "mock-agent",
    mode: "auto",
    settings: { allowReadOutsideRoot: false },
    worktree: "/w",
    sessionId: "s",
    status: "idle",
    notices: [],
    ...over,
  });
  assert.deepEqual(
    levelLines(
      p({
        thoughtLevel: "high",
        thoughtLevels: [
          { id: "low", name: "Low" },
          { id: "high", name: "high" },
        ],
      }),
    ),
    [
      'bob thinks at "high"',
      "  low  Low",
      "* high",
      "@bob /level <id> picks one",
    ],
  );
  assert.deepEqual(levelLines(p({ model: "m" })), [
    'bob has no thinking level on the model "m"',
  ]);
  assert.deepEqual(levelLines(p({ status: "paused" })), [
    "bob has no harness running; its levels show after its next start",
  ]);
});

test("/cap takes one number and ignores a mention", () => {
  assert.deepEqual(parse("/cap 41"), { verb: "cap", turnCap: 41 });
  assert.deepEqual(parse("@bob /cap 12"), { verb: "cap", turnCap: 12 });
  // The daemon checks the range and that the value raises the room's cap.
  assert.deepEqual(parse("/cap 1.5"), { verb: "cap", turnCap: 1.5 });
  for (const line of ["/cap", "/cap nope", "/cap 1 2"]) {
    assert.deepEqual(parse(line), { error: "usage: /cap <n>" });
  }
});

test("/title takes the rest of the line, and ignores a mention", () => {
  const title = (t: string) => ({ verb: "title", title: t });
  assert.deepEqual(parse("/title login bug"), title("login bug"));
  assert.deepEqual(parse('@bob /title "login bug"'), title("login bug"));
  assert.deepEqual(parse('/title Review "v2"'), title('Review "v2"'));
  assert.deepEqual(parse("/title a  b"), title("a  b"));
  // Two quoted words are not one quoted title.
  assert.deepEqual(parse('/title "a" and "b"'), title('"a" and "b"'));
  const r = parse("/title");
  assert.ok(r && "error" in r && /^usage:/.test(r.error));
});

test("/new in a removed folder is refused, unless --cwd is a full path", {
  skip: unixOnly("removing the current folder"),
}, async (t) => {
  const gone = await mkdtemp(join(tmpdir(), "command-gone-"));
  const back = process.cwd();
  t.after(() => process.chdir(back));
  process.chdir(gone);
  await rmdir(gone);

  assert.deepEqual(parse("/new pi"), { error: FOLDER_GONE });
  assert.deepEqual(parse("/new pi --cwd sub"), { error: FOLDER_GONE });
  assert.deepEqual(parse("/loop fix 1"), { error: FOLDER_GONE });
  const full = parse("/new pi --cwd /tmp");
  assert.ok(full && "body" in full, JSON.stringify(full));
  assert.equal(full.body.cwd, "/tmp");
});

test("@name /diff asks for what is not committed, and /diff base for the whole branch", () => {
  assert.deepEqual(parse("@bob /diff"), {
    verb: "diff",
    id: "p-b",
    name: "Bob",
    against: "head",
  });
  assert.deepEqual(parse("@alice /diff base"), {
    verb: "diff",
    id: "p-a",
    name: "alice",
    against: "base",
  });
  assert.deepEqual(parse("/diff"), { error: "name the agent: @name /diff" });
  assert.deepEqual(parse("@bob /diff main"), {
    error: "usage: @name /diff [base]",
  });
});

test("@name /ff --from @name names the target and the source", () => {
  assert.deepEqual(parse("@bob /ff --from @alice"), {
    verb: "ff",
    id: "p-b",
    name: "Bob",
    from: { id: "p-a", name: "alice" },
  });
  assert.deepEqual(parse("@BOB /ff --from @ALICE"), {
    verb: "ff",
    id: "p-b",
    name: "Bob",
    from: { id: "p-a", name: "alice" },
  });
  for (const line of [
    "@bob /ff",
    "@bob /ff @alice",
    "@bob /ff --from @nobody",
    "/ff --from @alice",
  ]) {
    const r = parse(line);
    assert.ok(r && "error" in r, line);
  }
});

test("/delete is a room command, exact, and works after a mention", () => {
  assert.deepEqual(parse("/delete"), { verb: "delete" });
  assert.deepEqual(parse("@bob /delete"), { verb: "delete" });
  assert.equal(parse("/delete now"), undefined);
});

test("the delete preview names every branch and only its unmerged commits", () => {
  assert.deepEqual(
    deletePreviewLines({
      branches: [
        {
          branch: "kapelle/room-1/p-a",
          participant: "alice",
          commits: [{ sha: "1234567890", subject: "fix it" }],
          total: 3,
        },
        {
          branch: "kapelle/room-1/p-old",
          commits: [],
          total: 0,
        },
      ],
    }),
    [
      "3 unmerged commits · alice",
      "  kapelle/room-1/p-a",
      "  12345678 fix it",
      "  … and 2 more commits",
      "all merged · no current participant",
      "  kapelle/room-1/p-old",
    ],
  );
  assert.deepEqual(deletePreviewLines({ branches: [] }), [
    "no room-owned branches would be removed",
  ]);
});

test("delete retries after room_active, and falls back to GET after room_dismissed", async (t) => {
  const calls: string[] = [];
  const room = (id: string) => ({
    id,
    cwd: "/r",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    status: "dismissed",
    seq: 0,
    participants: [],
  });
  const active = { error: { code: "room_active", message: "active" } };
  const replies = new Map<string, [number, unknown?][]>([
    ["DELETE /rooms/room-ok", [[409, active], [204]]],
    ["POST /rooms/room-ok/dismiss", [[200, room("room-ok")]]],
    [
      "DELETE /rooms/room-fallback",
      [
        [409, active],
        [500, { error: { code: "delete_failed", message: "still busy" } }],
      ],
    ],
    [
      "POST /rooms/room-fallback/dismiss",
      [
        [
          409,
          {
            error: {
              code: "room_dismissed",
              message: "room room-fallback is already dismissed",
            },
          },
        ],
      ],
    ],
    ["GET /rooms/room-fallback", [[200, room("room-fallback")]]],
    ["DELETE /rooms/room-refused", [[409, active]]],
    [
      "POST /rooms/room-refused/dismiss",
      [[409, { error: { code: "room_busy", message: "room is busy" } }]],
    ],
    ["DELETE /rooms/room-no-get", [[409, active], [204]]],
    [
      "POST /rooms/room-no-get/dismiss",
      [
        [
          409,
          {
            error: {
              code: "room_dismissed",
              message: "room room-no-get is already dismissed",
            },
          },
        ],
      ],
    ],
    [
      "GET /rooms/room-no-get",
      [[500, { error: { code: "get_failed", message: "cannot read room" } }]],
    ],
  ]);
  const used = new Map<string, number>();
  const server = createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    calls.push(key);
    const n = used.get(key) ?? 0;
    used.set(key, n + 1);
    const reply = replies.get(key)?.[n];
    if (reply) {
      sendJson(res, ...reply);
      return;
    }
    sendJson(res, 500, { error: { code: "unexpected", message: key } });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(
    () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  );
  const d: DaemonAddress = {
    port: (server.address() as AddressInfo).port,
    token: "tok",
    fromClient: false,
  };

  const direct = await runCommand(d, "room-ok", { verb: "delete" });
  assert.deepEqual(direct, { ok: true, line: "deleted room-ok" });

  const fallback = await runCommand(d, "room-fallback", { verb: "delete" });
  assert.equal(fallback.ok, false);
  if (!fallback.ok) {
    assert.equal(fallback.code, "delete_failed");
    assert.equal(fallback.message, "still busy");
    assert.equal(fallback.room?.id, "room-fallback");
  }

  const refused = await runCommand(d, "room-refused", { verb: "delete" });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.code, "room_busy");
    assert.match(refused.message, /busy/);
  }

  const noGet = await runCommand(d, "room-no-get", { verb: "delete" });
  assert.deepEqual(noGet, { ok: true, line: "deleted room-no-get" });

  assert.deepEqual(calls, [
    "DELETE /rooms/room-ok",
    "POST /rooms/room-ok/dismiss",
    "DELETE /rooms/room-ok",
    "DELETE /rooms/room-fallback",
    "POST /rooms/room-fallback/dismiss",
    "GET /rooms/room-fallback",
    "DELETE /rooms/room-fallback",
    "DELETE /rooms/room-refused",
    "POST /rooms/room-refused/dismiss",
    "DELETE /rooms/room-no-get",
    "POST /rooms/room-no-get/dismiss",
    "GET /rooms/room-no-get",
    "DELETE /rooms/room-no-get",
  ]);
});

test("/setup opens the agent list, and /setup done says done (M9-3)", () => {
  assert.deepEqual(parse("/setup"), { verb: "setup", done: false });
  assert.deepEqual(parse("@bob /setup done"), { verb: "setup", done: true });
  assert.deepEqual(parse("/setup now"), { error: "usage: /setup [done]" });
  assert.deepEqual(parse("/setup done now"), {
    error: "usage: /setup [done]",
  });
});

test("/logo opens the pick list, switches by name, and refuses an unknown name (#652)", () => {
  const usage = { error: "usage: /logo [sunset|ocean|code|score|k]" };
  assert.deepEqual(parse("/logo"), { verb: "logo" });
  assert.deepEqual(parse("@bob /logo ocean"), { verb: "logo", name: "ocean" });
  assert.deepEqual(parseChatCommand("/logo k", { id: "p-b", name: "bob" }), {
    verb: "logo",
    name: "k",
  });
  assert.deepEqual(parse("/logo disco"), usage);
  assert.deepEqual(parse("/logo k score"), usage);
});

test("/config is always the config form (M10-5)", () => {
  assert.deepEqual(parse("/config"), { verb: "form", form: "config" });
  assert.deepEqual(parse("@bob /config"), { verb: "form", form: "config" });
  assert.deepEqual(parse("/config daemon"), { error: "usage: /config" });
});

test("/loop opens <recipe>-<task> with po in auto, on claude unless --agent or --cmd names another (M8-5)", () => {
  const po = { name: "po", role: "orchestrator", mode: "auto" };
  assert.deepEqual(parse(`@bob /loop fix 269 "only the CLI" --cwd sub`), {
    verb: "loop",
    recipe: "fix",
    task: "269",
    note: "only the CLI",
    body: {
      cwd: resolve("sub"),
      title: "fix-269",
      agents: [{ agent: "claude", ...po }],
    },
  });
  const pi = parse("/loop fix 269 --agent pi");
  assert.ok(pi && "body" in pi);
  assert.deepEqual(pi.body.agents, [{ agent: "pi", ...po }]);
  assert.ok(!("note" in pi), "no note");
  const cmd = parse(`/loop fix 269 --cmd "node x.mjs"`);
  assert.ok(cmd && "body" in cmd);
  assert.deepEqual(cmd.body.agents, [{ cmd: "node x.mjs", ...po }]);
  const usage = {
    error:
      'usage: /loop <recipe> <task> ["note"] [--agent h] [--cmd c] [--model id] [--cwd dir]',
  };
  assert.equal(
    USAGE.loop,
    '/loop <recipe> <task> ["note"] [--agent h] [--cmd c] [--model id] [--cwd dir]',
  );
  for (const s of ["/loop fix", '/loop fix "   "', "/loop fix 1 note more"]) {
    assert.deepEqual(parse(s), usage, s);
  }
  const bad = parse("/loop fix 1 --mode ask");
  assert.ok(bad && "error" in bad && /--mode/.test(bad.error));
});

test("/loop --model puts the model on the orchestrator's entry; an empty one is a usage error (M9-5c)", () => {
  const po = { name: "po", role: "orchestrator", mode: "auto" };
  const plain = parse("/loop fix 432 --model mock/smart");
  assert.ok(plain && "body" in plain);
  assert.deepEqual(plain.body.agents, [
    { agent: "claude", model: "mock/smart", ...po },
  ]);
  const m = parse("/loop fix 432 --agent pi --model mock/smart");
  assert.ok(m && "body" in m);
  assert.deepEqual(m.body.agents, [
    { agent: "pi", model: "mock/smart", ...po },
  ]);
  const cmd = parse(`/loop fix 432 --cmd "node x.mjs" --model mock/smart`);
  assert.ok(cmd && "body" in cmd);
  assert.deepEqual(cmd.body.agents, [
    { cmd: "node x.mjs", model: "mock/smart", ...po },
  ]);
  assert.deepEqual(parse('/loop fix 432 --model ""'), {
    error: `usage: ${USAGE.loop}`,
  });
  const none = parse("/loop fix 432 --model");
  assert.ok(none && "error" in none && /--model/.test(none.error));
});

test("/loop and loopCommand trim the task and the note, so the CLI and the screens agree (#368 review)", () => {
  const typed = parse(`/loop fix "  7  " "  a note  "`);
  assert.ok(typed && "verb" in typed && typed.verb === "loop");
  assert.equal(typed.task, "7");
  assert.equal(typed.note, "a note");
  assert.equal(typed.body.title, "fix-7");
  // The CLI's path: `loopCommand` itself.
  const cli = loopCommand({ recipe: "fix", task: " 7\n", note: " ", cwd: "/" });
  assert.equal(cli.task, "7");
  assert.equal(cli.body.title, "fix-7");
  assert.ok(!("note" in cli), "a blank note is no note");
});
