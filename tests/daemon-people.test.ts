/**
 * People and access keys over a real daemon and CLI (M11-8). A person is
 * added on the daemon's machine, its key is used over HTTP, the daemon
 * restarts, and a cancellation takes effect without another restart. Each
 * message and question answer records whose key sent it (M11-9).
 */

import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type {
  ParticipantDto,
  RoomDto,
  VersionReply,
} from "../client/contract.ts";
import {
  addRepo,
  bootDaemon,
  type Daemon,
  daemonApi,
  gitRepo,
  MOCK_AGENT,
  pendingOne,
  REMEMBER,
  roomLog,
  spawnCli,
  startDaemon,
  tempDir,
  unixOnly,
  until,
} from "../integration/helpers.ts";

async function cli(
  t: Parameters<typeof spawnCli>[0],
  env: Record<string, string>,
  args: string[],
) {
  const r = await spawnCli(t, args, "cli.ts", env).done;
  assert.equal(r.code, 0, r.stderr);
  return r;
}

test("a person key is issued, used, listed, survives restart, and cancels without restart", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: join(state, "config-home"),
  };
  let d: Daemon = await bootDaemon(t, runtime, [], state);

  const person = await cli(t, env, ["daemon", "person", "add", "Alice"]);
  assert.match(person.stdout, /added person Alice/);

  const added = await cli(t, env, [
    "daemon",
    "key",
    "add",
    "Alice",
    "--label",
    "laptop",
  ]);
  const keyId = /^added (k-[0-9a-f]{16}) for Alice \(laptop\)$/m.exec(
    added.stdout,
  )?.[1];
  const clearKey = /^key: ([0-9a-f]{64})$/m.exec(added.stdout)?.[1];
  assert.ok(keyId, added.stdout);
  assert.ok(clearKey, added.stdout);
  assert.equal(
    added.stdout.split(clearKey).length - 1,
    1,
    "the clear key is shown once",
  );
  assert.match(added.stdout, /shown only once/);
  assert.equal(added.stderr.includes(clearKey), false);

  const file = join(state, "kapelle", "people.json");
  const text = readFileSync(file, "utf8");
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.equal(text.includes(clearKey), false);
  assert.match(text, /"sha256": "[0-9a-f]{64}"/);
  assert.match(text, /"label": "laptop"/);

  const used = await daemonApi(d, "GET", "/version", undefined, clearKey);
  assert.equal(used.status, 200);
  const operator = await daemonApi(d, "GET", "/version", undefined, d.token);
  assert.equal(operator.status, 200);

  const listed = await cli(t, env, ["daemon", "key", "list"]);
  assert.ok(listed.stdout.includes(`Alice\n  ${keyId}  laptop`), listed.stdout);
  assert.equal(listed.stdout.includes(clearKey), false);
  assert.equal(listed.stdout.includes(d.token), false);

  for (const [name, value] of [
    ["a clear key", clearKey],
    ["the operator token", d.token],
  ] as const) {
    const refused = await spawnCli(
      t,
      ["daemon", "key", "cancel", value],
      "cli.ts",
      env,
    ).done;
    assert.equal(refused.code, 1, name);
    assert.match(refused.stderr, /key id must be/);
    assert.equal(
      refused.stdout.includes(value),
      false,
      `${name} is absent from stdout`,
    );
    assert.equal(
      refused.stderr.includes(value),
      false,
      `${name} is absent from stderr`,
    );
  }
  assert.equal(
    (await daemonApi(d, "GET", "/version", undefined, clearKey)).status,
    200,
    "a refused cancellation leaves the key working",
  );

  process.kill(d.pid, "SIGTERM");
  assert.equal((await d.done).code, 0);
  d = await bootDaemon(t, runtime, [], state);

  const afterRestart = await daemonApi(
    d,
    "GET",
    "/version",
    undefined,
    clearKey,
  );
  assert.equal(afterRestart.status, 200, "a person key survives a restart");
  assert.equal(
    (await daemonApi(d, "GET", "/version", undefined, d.token)).status,
    200,
    "the new operator token is still accepted",
  );

  const cancelled = await cli(t, env, ["daemon", "key", "cancel", keyId]);
  assert.ok(
    cancelled.stdout.includes(`cancelled ${keyId} for Alice`),
    cancelled.stdout,
  );
  const refused = await daemonApi<{ error: { code: string } }>(
    d,
    "GET",
    "/version",
    undefined,
    clearKey,
  );
  assert.equal(refused.status, 401);
  assert.equal(refused.body.error.code, "unauthorized");
  assert.equal(
    (await daemonApi(d, "GET", "/version", undefined, d.token)).status,
    200,
  );

  const afterCancel = await cli(t, env, ["daemon", "key", "list"]);
  assert.doesNotMatch(afterCancel.stdout, new RegExp(keyId));
});

test("a malformed people file warns at boot without stopping the daemon", {
  skip: unixOnly("SIGTERM"),
}, async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const dir = join(state, "kapelle");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "people.json"), "not JSON\n", { mode: 0o600 });

  const started = startDaemon(t, runtime, [], state);
  const died = started.done.then((r) => {
    throw new Error(`daemon exited ${r.code}: ${r.stderr}`);
  });
  await Promise.race([started.waitFor("listening on "), died]);
  died.catch(() => {});
  assert.match(
    started.output().stderr,
    /warning: .*people\.json/,
    "the warning is printed before the daemon listens",
  );
  assert.ok(started.child.pid !== undefined);
  process.kill(started.child.pid, "SIGTERM");
  const finished = await started.done;
  assert.equal(finished.code, 0);
});

test("the local key verbs refuse malformed shapes without writing", async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: join(state, "config-home"),
  };
  for (const args of [
    ["daemon", "person", "add"],
    ["daemon", "key", "add", "Alice"],
    ["daemon", "key", "list", "--label", "laptop"],
    ["daemon", "key", "cancel"],
  ]) {
    const r = await spawnCli(t, args, "cli.ts", env).done;
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, /^usage: kapelle daemon start/m);
  }
  assert.equal(
    existsSync(join(state, "kapelle", "people.json")),
    false,
    "a refused verb wrote no key file",
  );
});

/** A new person with one key; returns the clear key. */
async function personKey(
  t: Parameters<typeof spawnCli>[0],
  env: Record<string, string>,
  name: string,
) {
  await cli(t, env, ["daemon", "person", "add", name]);
  const added = await cli(t, env, [
    "daemon",
    "key",
    "add",
    name,
    "--label",
    "laptop",
  ]);
  const key = /^key: ([0-9a-f]{64})$/m.exec(added.stdout)?.[1];
  assert.ok(key, added.stdout);
  return key;
}

test("each message and question answer records whose key sent it (M11-9)", async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: join(state, "config-home"),
  };
  const d = await bootDaemon(t, runtime, [], state);
  const alice = await personKey(t, env, "Alice");
  const bob = await personKey(t, env, "Bob");
  const as = <T>(key: string, method: string, path: string, body?: unknown) =>
    daemonApi<T & { error?: { code: string; message: string } }>(
      d,
      method,
      path,
      body,
      key,
    );

  for (const [key, person] of [
    [d.token, "operator"],
    [alice, "Alice"],
    [bob, "Bob"],
  ] as const) {
    const v = await as<VersionReply>(key, "GET", "/version");
    assert.equal(v.body.person, person);
  }

  const root = await gitRepo(t);
  const cwd = await addRepo(d, root);
  const room = await as<RoomDto>(alice, "POST", "/rooms", {
    cwd,
    agents: [
      { cmd: REMEMBER, name: "po", role: "orchestrator" },
      { cmd: `node ${MOCK_AGENT}`, name: "dev", mode: "ask" },
    ],
  });
  assert.equal(room.status, 201, room.body.error?.message);
  const id = room.body.id;
  const [po, dev] = room.body.participants as [ParticipantDto, ParticipantDto];
  const toDev = `/rooms/${id}/agents/${dev.id}/messages`;

  // Alice's message starts dev's turn, which then waits on a question.
  assert.equal((await as(alice, "POST", toDev, { text: "one" })).status, 202);
  const first = await pendingOne(d);

  // A body cannot name a person: the field is unknown, and nothing is sent.
  const forged = await as(bob, "POST", toDev, { text: "x", person: "Alice" });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error?.code, "invalid_request");

  // Bob sends as the orchestrator: the line keeps both senders.
  const ordered = await as(bob, "POST", toDev, { text: "two", from: po.id });
  assert.equal(ordered.status, 202, ordered.body.error?.message);
  // M8-1's check is unchanged by the key: dev is not the orchestrator.
  const notPo = await as(bob, "POST", `/rooms/${id}/agents/${po.id}/messages`, {
    text: "x",
    from: dev.id,
  });
  assert.equal(notPo.body.error?.code, "invalid_sender");

  assert.equal(
    (await as(bob, "POST", `/permissions/${first.id}`, { allow: true })).status,
    200,
  );
  // The mock asks twice in a turn; Alice answers the second.
  let second = first;
  await until("dev's second question", async () => {
    second = await pendingOne(d);
    return second.id !== first.id;
  });
  assert.equal(
    (await as(alice, "POST", `/permissions/${second.id}`, { allow: false }))
      .status,
    200,
  );

  const lines = async () => (await roomLog(root, id)).map((e) => e.update);
  await until(
    "Bob's queued message to start its turn",
    async () =>
      (await lines()).filter((u) => u.sessionUpdate === "_client_user_message")
        .length >= 2,
    20_000,
  );
  const log = await lines();
  const pick = (kind: string) =>
    log
      .filter((u) => u.sessionUpdate === kind)
      .map((u) => [u.text, u.from, u.person]);
  assert.deepEqual(pick("_client_user_message"), [
    ["one", undefined, "Alice"],
    ["two", po.id, "Bob"],
  ]);
  assert.deepEqual(pick("_client_message_queued"), [["two", po.id, "Bob"]]);
  assert.equal(
    log.some((u) => u.text === "x"),
    false,
    "a refused message is not on the log",
  );
  assert.deepEqual(
    log
      .filter((u) => u.sessionUpdate === "_client_permission_answered")
      .slice(0, 2)
      .map((u) => [u.id, u.reason, u.person]),
    [
      [first.id, "client", "Bob"],
      [second.id, "client", "Alice"],
    ],
  );

  // A chat records the person the same way.
  const chat = await as<{ id: string }>(bob, "POST", "/chats", {
    cmd: REMEMBER,
    name: "ann",
  });
  assert.equal(chat.status, 201, chat.body.error?.message);
  assert.equal(
    (await as(bob, "POST", `/chats/${chat.body.id}/messages`, { text: "hi" }))
      .status,
    202,
  );
  const chatLog = join(state, "kapelle", "chats", chat.body.id, "events.jsonl");
  await until(
    "the chat's message line",
    async () =>
      (await readFile(chatLog, "utf8").catch(() => "")).includes(
        '"_client_user_message"',
      ),
    10_000,
  );
  const said = (await readFile(chatLog, "utf8"))
    .split("\n")
    .filter((l) => l.includes('"_client_user_message"'))
    .map((l) => JSON.parse(l).update.person);
  assert.deepEqual(said, ["Bob"]);
});
