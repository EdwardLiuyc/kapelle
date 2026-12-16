/**
 * `kapelle loop` (M8-5, #269), driven as a real subprocess on a pipe against
 * a daemon with mock agents: the room, its orchestrator and its first
 * message, `--agent`, `--model` (M9-5c), a missing recipe, `list`, and the
 * package's `starter` (M10-4). The
 * lookup order and the message's exact text are in
 * `core/tests/loop.test.ts`; `/loop` in the screens is in
 * `tests/chat-piped.test.ts` and `tests/chat-tui-forms.test.ts`.
 *
 * Each test gets its own `XDG_CONFIG_HOME`, so the developer's own recipes
 * never show.
 */

import assert from "node:assert/strict";
import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { RoomDto, RoomListEntry } from "../client/contract.ts";
import {
  addRepo,
  daemonApi as api,
  bootDaemon,
  gitRepo,
  listRooms,
  MOCK_AGENT,
  REMEMBER,
  roomLog,
  spawnCli,
  tempDir,
  unixOnly,
  until,
} from "../integration/helpers.ts";

/** The package's own recipe folder, last in every lookup (M10-4). */
const SHIPPED = join(import.meta.dirname, "..", "assets", "loops");

/** A daemon, a repository with the `fix` recipe, and an empty config home. */
async function fixture(t: TestContext) {
  const runtime = await tempDir(t);
  const config = await realpath(await tempDir(t));
  // The daemon owns the recipe folders (M11-6), so its environment and the
  // client's XDG_CONFIG_HOME point at the same test folder for local mode.
  const d = await bootDaemon(t, runtime, [], undefined, {
    XDG_CONFIG_HOME: config,
  });
  const repo = await addRepo(
    d,
    // The real path: the lookup walks it (macOS links /var to /private/var).
    await realpath(
      await gitRepo(t, {
        files: { ".kapelle/loops/fix.md": "# fix\n\nsteps\n" },
      }),
    ),
  );
  const loop = (args: string[]) =>
    spawnCli(t, ["loop", ...args, "--cwd", repo], "cli.ts", {
      XDG_RUNTIME_DIR: runtime,
      XDG_CONFIG_HOME: config,
    }).done;
  return { d, repo, config, loop };
}

test("kapelle loop opens <recipe>-<task> with po in auto, and sends it the skill, the recipe, the task and the note", async (t) => {
  const { d, repo, loop } = await fixture(t);
  const r = await loop(["fix", "7", "a note", "--cmd", REMEMBER]);
  assert.equal(r.code, 0, r.stderr);
  const id = /attach with: kapelle chat attach (\S+)/.exec(r.stdout)?.[1];
  assert.ok(id, r.stdout);
  assert.match(r.stdout, /opened room fix-7; po has the start/);

  const room = (await api<RoomDto>(d, "GET", `/rooms/${id}`)).body;
  assert.equal(room.title, "fix-7");
  assert.deepEqual(
    room.participants.map((p) => [p.name, p.role, p.mode]),
    [["po", "orchestrator", "auto"]],
  );

  const readLog = async () => {
    try {
      return await roomLog(repo, id);
    } catch {
      return []; // the room may not have written its log yet
    }
  };
  let text = "";
  for (const until = Date.now() + 20_000; !text; ) {
    assert.ok(Date.now() < until, "the first message never reached the log");
    const lines = await readLog();
    const first = lines.find(
      (l) => l.update.sessionUpdate === "_client_user_message",
    );
    text = (first?.update.text as string | undefined) ?? "";
    if (!text) await new Promise((ok) => setTimeout(ok, 50));
  }
  const skillLabel = "[the orchestrator skill]\n";
  assert.equal(text.slice(0, skillLabel.length), skillLabel);
  const at = [
    "[the recipe: fix]",
    "# fix\n\nsteps",
    "[the task]\n7",
    "[the note]\na note",
  ].map((part) => text.indexOf(part));
  const recipeAt = at[0];
  assert.ok(
    recipeAt !== undefined && recipeAt > skillLabel.length,
    `the skill part is empty: ${JSON.stringify(text.slice(0, 120))}`,
  );
  assert.ok(
    at.every((i, n) => i >= 0 && (n === 0 || i > (at[n - 1] as number))),
    `the parts in order: ${at}`,
  );
});

test("kapelle loop --agent names the orchestrator's harness", async (t) => {
  const { d, loop } = await fixture(t);
  const r = await loop(["fix", "7", "--agent", "nosuch"]);
  assert.equal(r.code, 1);
  // The daemon's refusal: the value reached it as typed.
  assert.match(r.stderr, /unknown agent "nosuch".*\(invalid_request\)/);
  const rooms = await listRooms<RoomListEntry>(d);
  assert.deepEqual(rooms.body, [], "no room");
});

test("kapelle loop refuses an empty task and opens no room", async (t) => {
  const { d, loop } = await fixture(t);
  const r = await loop(["fix", "   ", "--cmd", REMEMBER]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /usage: kapelle loop/);
  // The usage line names every option this command takes (M9-5c).
  assert.match(r.stderr, /\[--model <id>\]/);
  const rooms = await listRooms<RoomListEntry>(d);
  assert.deepEqual(rooms.body, [], "no room");
});

test("a missing recipe exits 1, names every folder, and opens no room", async (t) => {
  const { d, repo, config, loop } = await fixture(t);
  const r = await loop(["nope", "7", "--cmd", REMEMBER]);
  assert.equal(r.code, 1);
  assert.equal(
    r.stderr.trim(),
    `error: no recipe named nope: looked in ${join(repo, ".kapelle", "loops")} and ${join(config, "kapelle", "loops")} and ${SHIPPED} (no_recipe)`,
  );
  const rooms = await listRooms<RoomListEntry>(d);
  assert.deepEqual(rooms.body, [], "no room");
});

test("kapelle loop list names each recipe, its folder, and which one wins", async (t) => {
  const { repo, config, loop } = await fixture(t);
  const user = join(config, "kapelle", "loops");
  await mkdir(user, { recursive: true });
  await writeFile(join(user, "fix.md"), "mine\n");
  await writeFile(join(user, "solo.md"), "solo\n");
  const r = await loop(["list"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), [
    `fix  ${join(repo, ".kapelle", "loops", "fix.md")}`,
    `fix  ${join(user, "fix.md")}  (hidden: the one above wins)`,
    `solo  ${join(user, "solo.md")}`,
    `starter  ${join(SHIPPED, "starter.md")}`,
  ]);
  const usage = await loop(["list", "one", "two", "three"]);
  assert.equal(usage.code, 1);
  assert.match(usage.stderr, /usage: kapelle loop/);
});

test("kapelle loop starter starts the package's recipe in a repository with none of that name (M10-4)", async (t) => {
  const { d, loop } = await fixture(t);
  const r = await loop(["starter", "add a --version flag", "--cmd", REMEMBER]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /opened room starter-add a --version flag; po has/);
  const rooms = await listRooms<RoomListEntry>(d);
  assert.ok(
    rooms.body.some((room) => room.title === "starter-add a --version flag"),
    JSON.stringify(rooms.body),
  );
});

test("with a daemon address set, kapelle loop starts in the daemon user's home, and quotes its add hint (M11-5)", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const repo = await realpath(await gitRepo(t));
  const home = await realpath(await tempDir(t));
  await symlink(repo, join(home, "app"));
  const d = await bootDaemon(t, await tempDir(t), [], undefined, {
    HOME: home,
  });
  await addRepo(d, repo);
  const config = await realpath(await tempDir(t));
  await mkdir(join(config, "kapelle"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(config, "kapelle", "client.json"),
    JSON.stringify({ daemonAddress: d.url, accessKey: d.token }),
    { mode: 0o600 },
  );
  // Typed from a folder the daemon does not know, under another home.
  const elsewhere = await tempDir(t);
  const env = {
    XDG_CONFIG_HOME: config,
    XDG_RUNTIME_DIR: await tempDir(t),
    HOME: await tempDir(t),
  };
  const loop = (args: string[]) =>
    spawnCli(t, ["loop", "starter", ...args], "cli.ts", env, elsewhere).done;

  const r = await loop(["remote start", "--cmd", REMEMBER, "--cwd", "app"]);
  assert.equal(r.code, 0, r.stderr);
  const id = /attach with: kapelle chat attach (\S+)/.exec(r.stdout)?.[1];
  assert.ok(id, r.stdout);
  const room = (await api<RoomDto>(d, "GET", `/rooms/${id}`)).body;
  assert.equal(room.cwd, repo);

  // No --cwd is the daemon's home, which is not added. The hint is
  // single-quoted, so a shell here cannot expand its `~`.
  const none = await loop(["no folder", "--cmd", REMEMBER]);
  assert.equal(none.code, 1);
  assert.ok(none.stderr.includes(`${home} has not been added`), none.stderr);
  assert.match(
    none.stderr,
    /^add the repository first: kapelle daemon add '~'$/m,
  );
});

test("kapelle loop list and start read the daemon's folders, with no repository on the client (M11-6)", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const daemonHome = await realpath(await tempDir(t));
  const daemonConfig = await realpath(await tempDir(t));
  const repo = await realpath(
    await gitRepo(t, {
      files: {
        ".kapelle/loops/remote.md": "# daemon recipe\n",
      },
    }),
  );
  const userLoops = join(daemonConfig, "kapelle", "loops");
  await mkdir(userLoops, { recursive: true });
  await writeFile(join(userLoops, "only.md"), "# only\n");
  await writeFile(join(userLoops, "remote.md"), "# user remote\n");
  await symlink(repo, join(daemonHome, "app"));
  const d = await bootDaemon(t, await tempDir(t), [], undefined, {
    HOME: daemonHome,
    XDG_CONFIG_HOME: daemonConfig,
  });
  await addRepo(d, repo);

  // The client has another home and config folder, and its current folder
  // is not a repository. Its own recipe must never appear.
  const clientConfig = await realpath(await tempDir(t));
  const clientHome = await realpath(await tempDir(t));
  const elsewhere = await tempDir(t);
  await mkdir(join(clientConfig, "kapelle", "loops"), {
    recursive: true,
    mode: 0o700,
  });
  await writeFile(
    join(clientConfig, "kapelle", "loops", "remote.md"),
    "# client recipe\n",
  );
  await writeFile(
    join(clientConfig, "kapelle", "client.json"),
    JSON.stringify({ daemonAddress: d.url, accessKey: d.token }),
    { mode: 0o600 },
  );
  const env = {
    HOME: clientHome,
    XDG_CONFIG_HOME: clientConfig,
    XDG_RUNTIME_DIR: await tempDir(t),
  };

  const listed = await spawnCli(
    t,
    ["loop", "list", "--cwd", "app"],
    "cli.ts",
    env,
    elsewhere,
  ).done;
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual(listed.stdout.trim().split("\n"), [
    `only  ${join(userLoops, "only.md")}`,
    `remote  ${join(repo, ".kapelle", "loops", "remote.md")}`,
    `remote  ${join(userLoops, "remote.md")}  (hidden: the one above wins)`,
    `starter  ${join(SHIPPED, "starter.md")}`,
  ]);
  assert.ok(!listed.stdout.includes(clientConfig), listed.stdout);

  const started = await spawnCli(
    t,
    ["loop", "remote", "remote task", "--cmd", REMEMBER, "--cwd", "app"],
    "cli.ts",
    env,
    elsewhere,
  ).done;
  assert.equal(started.code, 0, started.stderr);
  const id = /attach with: kapelle chat attach (\S+)/.exec(started.stdout)?.[1];
  assert.ok(id, started.stdout);
  await until("the daemon recipe's first message", async () =>
    (await roomLog(repo, id)).some(
      (line) =>
        line.update.sessionUpdate === "_client_user_message" &&
        String(line.update.text).includes(
          "[the recipe: remote]\n# daemon recipe",
        ),
    ),
  );
  const first = (await roomLog(repo, id)).find(
    (line) => line.update.sessionUpdate === "_client_user_message",
  );
  assert.ok(first);
  assert.ok(!String(first.update.text).includes("client recipe"));
});

test("kapelle loop starts a recipe named list when a task follows", async (t) => {
  const { d, repo, loop } = await fixture(t);
  await writeFile(
    join(repo, ".kapelle", "loops", "list.md"),
    "the list recipe\n",
  );
  const r = await loop(["list", "7", "--cmd", REMEMBER]);
  assert.equal(r.code, 0, r.stderr);
  const rooms = await listRooms<RoomListEntry>(d);
  assert.ok(
    rooms.body.some((room) => room.title === "list-7"),
    JSON.stringify(rooms.body),
  );
});

test("kapelle loop --model sends the start only when po is on that model, and keeps the room when not (M9-5c)", async (t) => {
  const { d, repo, loop } = await fixture(t);
  const MODELS = `node ${MOCK_AGENT} --scenario models`;

  const ok = await loop(["fix", "1", "--cmd", MODELS, "--model", "mock/smart"]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /opened room fix-1; po has the start/);
  const okId = /kapelle chat attach (\S+)/.exec(ok.stdout)?.[1];
  assert.ok(okId, ok.stdout);
  const okRoom = (await api<RoomDto>(d, "GET", `/rooms/${okId}`)).body;
  assert.equal(okRoom.participants[0]?.model, "mock/smart");
  await until("the accepted model's start message", async () =>
    (await roomLog(repo, okId)).some(
      (line) => line.update.sessionUpdate === "_client_user_message",
    ),
  );

  // Refused, never answered, swapped, and no model option at all.
  for (const [task, cmd, asked, runs] of [
    ["2", MODELS, "mock/bogus", 'it runs on "mock/fast"'],
    ["3", `${MODELS} --model-exit`, "mock/smart", 'it runs on "mock/fast"'],
    [
      "4",
      `${MODELS} --model-current mock/other`,
      "mock/smart",
      'it runs on "mock/other"',
    ],
    ["5", `node ${MOCK_AGENT}`, "mock/smart", "it has no model"],
  ] as const) {
    const r = await loop(["fix", task, "--cmd", cmd, "--model", asked]);
    assert.equal(r.code, 1, `${task}: ${r.stdout}`);
    assert.equal(r.stdout, "", task);
    const id = /kapelle chat dismiss (\S+) \(/.exec(r.stderr)?.[1];
    assert.ok(id, r.stderr);
    assert.equal(
      r.stderr,
      `error: opened room fix-${task}, but po is not confirmed on the model "${asked}"; ${runs}. The room has no start. To drop the room: kapelle chat dismiss ${id} (model_not_confirmed)\n`,
    );
    const room = (await api<RoomDto>(d, "GET", `/rooms/${id}`)).body;
    assert.equal(room.title, `fix-${task}`, "the room stays");
    const log = await roomLog(repo, id);
    assert.ok(
      !log.some((l) => l.update.sessionUpdate === "_client_user_message"),
      `${task}: no start message`,
    );
  }

  // A missing or empty value is a usage error, and opens no room.
  const before = (await listRooms<RoomListEntry>(d)).body.length;
  for (const model of [["--model"], ["--model", ""]]) {
    const r = await loop(["fix", "6", "--cmd", MODELS, ...model]);
    assert.equal(r.code, 1, model.join(" "));
    assert.match(
      r.stderr,
      /Option '--model(?: <value>)?' argument (?:is ambiguous|missing)/,
    );
  }
  const rooms = await listRooms<RoomListEntry>(d);
  assert.equal(rooms.body.length, before, "no new room");
});
