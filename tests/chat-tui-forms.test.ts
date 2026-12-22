/**
 * The full-screen chat's pop-ups on a real terminal through `script(1)`:
 * the menu, the forms, the typed room commands (M4-5), status-line refreshes,
 * the harness-start note (#591), a fast-forward's preview, a delete seen by a
 * second screen (#511), and the setup list (M9-3) with its install (M9-3b).
 *
 * Each daemon gets its own `XDG_RUNTIME_DIR` **and `XDG_STATE_HOME`**, so no
 * test ever meets another test's `daemon.json` or `repos.json` — or the
 * developer's real ones — even while the other files run at the same time.
 * The helpers more than one of these files needs live in
 * `integration/helpers.ts`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  API_VERSION,
  type ChatDto,
  type HarnessesReply,
  type ParticipantDto,
  type RoomListEntry,
} from "../client/contract.ts";
import { stateDirFor } from "../core/runtime.ts";
import {
  addRepo as added,
  api,
  bootDaemon as boot,
  bootFinding,
  chatOnPty,
  commitAt,
  fakeNpm,
  fakePath,
  gitRepo,
  headAt,
  LEAVE,
  listRooms,
  liveRoomLog,
  MOCK_AGENT,
  noPty,
  only,
  plainText,
  ptyScreen,
  REMEMBER,
  REPO,
  type RoomReply,
  rowOf,
  screenRows,
  scrollback,
  tempDir,
  tuiConfig,
  until,
  withAgent,
} from "../integration/helpers.ts";
import { AGENTS } from "../protocol/registry.ts";

// --- chat rooms (chat MVP) ------------------------------------------------------

/** The pop-up's pick list as it is drawn now, one entry a row. `→` marks
 *  the cursor. */
const pickList = (out: string) =>
  [...screenRows(out).values()].flatMap(
    (row) => row.match(/┃ [→ ] (\S+)\s*┃/)?.[1] ?? [],
  );

/** Two rooms on one screen: `doomed` starts the attached room, `kept` is the
 *  other row. `longStop` keeps a delete from finishing before a test moves
 *  the view. */
async function twoRoomPty(t: TestContext, firstAgent: string) {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const doomed = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    title: "doomed",
    agents: [{ cmd: firstAgent, name: "slow" }],
  });
  assert.equal(doomed.status, 201, doomed.body.error?.message);
  const kept = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    title: "kept",
    agents: [{ cmd: REMEMBER, name: "bob" }],
  });
  assert.equal(kept.status, 201, kept.body.error?.message);
  const screen = await ptyScreen(
    t,
    `stty cols 100 rows 30; node chat.ts attach ${doomed.body.id}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await screen.seen("○ bob");
  return { screen, d, doomed: doomed.body, kept: kept.body };
}

test("chat.ts on a real terminal previews a fast-forward and moves on Enter", {
  skip: noPty,
}, async (t) => {
  const { child, seen, press, exited, out, d } = await chatOnPty(t);
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  assert.ok(room);
  const full = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
  assert.equal(full.status, 200, JSON.stringify(full.body));
  const dev = only(full.body);
  await commitAt(dev.worktree, "dev.txt");

  const addedRev = await api<ParticipantDto>(
    d,
    "POST",
    `/rooms/${room.id}/agents`,
    { cmd: REMEMBER, name: "reviewer", base: dev.branch },
  );
  assert.equal(addedRev.status, 201, JSON.stringify(addedRev.body));
  const reviewer = addedRev.body;
  await commitAt(reviewer.worktree, "review.txt");
  const revHead = headAt(reviewer.worktree);

  await seen("○ reviewer");
  child.stdin.write("@mock-agent /ff --from @reviewer\r");
  await seen("mock-agent ← reviewer · fast-forward");
  await seen("review.txt");
  await press("\r", "moved mock-agent up to reviewer's commit");
  assert.equal(headAt(dev.worktree), revHead);
  child.stdin.write("/leave\r");
  assert.equal(await exited, 0, out());
});

test("the ctrl+o menu previews /delete and Enter confirms it", {
  skip: noPty,
}, async (t) => {
  const { child, seen, press, exited, out, d } = await chatOnPty(t);
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  assert.ok(room);
  const full = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
  const dev = only(full.body);
  await commitAt(dev.worktree, "dev.txt");

  await seen("○ mock-agent");
  await press("\x0f", "delete room …");
  await press(`${DOWN.repeat(7)}\r`, "delete · 1 branch");
  await seen("dev.txt");
  await press("\r", "deleted room-");
  await seen("for all commands.");
  assert.equal((await api(d, "GET", `/rooms/${room.id}`)).status, 410);
  child.stdin.write(LEAVE);
  assert.equal(await exited, 0, out());
});

test("an attached dismissed room stays open for /delete", {
  skip: noPty,
}, async (t) => {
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
  const dev = only(open.body);
  await commitAt(dev.worktree, "dev.txt");
  assert.equal(
    (await api(d, "POST", `/rooms/${open.body.id}/dismiss`)).status,
    200,
  );
  const screen = await ptyScreen(
    t,
    `stty cols 100 rows 30; node chat.ts attach ${open.body.id}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await screen.seen(open.body.id);
  screen.child.stdin.write("/delete\r");
  await screen.seen("delete · 1 branch");
  await screen.seen("1 unmerged commit");
  await screen.seen("dev.txt");
  await screen.press("\r", "deleted room-");
  screen.child.stdin.write(LEAVE);
  await screen.seen("left the chat");
  assert.equal(await screen.exited, 0, screen.out());
});

test("a dismissed room deleted elsewhere drops when /delete finds room_not_found", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    title: "gone",
  });
  assert.equal(open.status, 201, open.body.error?.message);
  assert.equal(
    (await api(d, "POST", `/rooms/${open.body.id}/dismiss`)).status,
    200,
  );
  const screen = await ptyScreen(
    t,
    `stty cols 100 rows 30; node chat.ts attach ${open.body.id}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await screen.seen(open.body.id);
  assert.equal((await api(d, "DELETE", `/rooms/${open.body.id}`)).status, 204);

  await screen.press("/delete\r", "the room was deleted");
  const rows = [...screenRows(screen.out()).values()].join("\n");
  assert.match(rows, /for all commands/);
  assert.doesNotMatch(rows, /\/delete/);
  screen.child.stdin.write(LEAVE);
  assert.equal(await screen.exited, 0, screen.out());
});

test("a room deleted after the delete preview drops when the confirm finds room_not_found", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    title: "gone",
  });
  assert.equal(open.status, 201, open.body.error?.message);
  assert.equal(
    (await api(d, "POST", `/rooms/${open.body.id}/dismiss`)).status,
    200,
  );
  const screen = await ptyScreen(
    t,
    `stty cols 100 rows 30; node chat.ts attach ${open.body.id}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await screen.seen(open.body.id);
  await screen.press("/delete\r", "delete · 0 branches");
  assert.equal((await api(d, "DELETE", `/rooms/${open.body.id}`)).status, 204);

  await screen.press("\r", "the room was deleted");
  const rows = [...screenRows(screen.out()).values()].join("\n");
  assert.match(rows, /for all commands/);
  screen.child.stdin.write(LEAVE);
  assert.equal(await screen.exited, 0, screen.out());
});

test("a refused TUI delete shows the dirty file and allows a retry", {
  skip: noPty,
}, async (t) => {
  const { child, press, exited, out, d } = await chatOnPty(t);
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  assert.ok(room);
  const full = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
  const dev = only(full.body);
  const draft = join(dev.worktree, "draft.txt");
  await writeFile(draft, "uncommitted\n");

  await press("/delete\r", "delete · 1 branch");
  assert.equal(
    (await api<RoomReply>(d, "GET", `/rooms/${room.id}`)).body.status,
    "active",
  );
  await press("\r", "work nobody committed");
  assert.match(plainText(out()).replaceAll(" ", ""), /draft\.txt/);
  assert.match(plainText(out()), /commit or remove them/);
  assert.equal(
    (await api<RoomReply>(d, "GET", `/rooms/${room.id}`)).body.status,
    "dismissed",
  );
  await access(draft);
  await rm(draft);
  await press("/delete\r", "delete · 1 branch");
  await press("\r", "deleted room-");
  child.stdin.write(LEAVE);
  assert.equal(await exited, 0, out());
});

test("a delete on one screen does not leave the room lost on another (#511)", {
  skip: noPty,
  timeout: 90_000,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const open = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    title: "doomed",
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const command = `stty cols 100 rows 30; node chat.ts attach ${open.body.id}`;
  const first = await ptyScreen(t, command, { XDG_RUNTIME_DIR: runtime });
  await first.seen("no agents");
  const second = await ptyScreen(t, command, { XDG_RUNTIME_DIR: runtime });
  await second.seen("no agents");

  first.child.stdin.write("/delete\r");
  await first.seen("delete · 0 branches");
  first.child.stdin.write("\r");
  await first.seen("deleted room-");

  // This active path proves "not lost": the delete starts with a dismiss,
  // so the other screen can reconcile that before the DELETE lands. The
  // paused test below pins the deleted wording.
  await until("the second screen drops the room", () =>
    /doomed was (?:deleted|dismissed)/.test(plainText(second.out())),
  );
  const rows = [...screenRows(second.out()).values()].join("\n");
  assert.match(rows, /for all commands/);
  assert.doesNotMatch(rows, / lost/);

  first.child.stdin.write(LEAVE);
  second.child.stdin.write(LEAVE);
  assert.equal(await first.exited, 0, first.out());
  assert.equal(await second.exited, 0, second.out());
});

test("a paused room deleted on one screen says deleted on another (#511)", {
  skip: noPty,
  timeout: 90_000,
}, async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const first = await boot(t, runtime, [], state);
  const cwd = await added(first, await gitRepo(t));
  const open = await api<RoomReply>(first, "POST", "/rooms", {
    cwd,
    title: "kept",
  });
  assert.equal(open.status, 201, open.body.error?.message);
  const id = open.body.id;
  process.kill(first.pid, "SIGTERM");
  assert.equal((await first.done).code, 0);
  const d = await boot(t, runtime, [], state);
  const command = `stty cols 100 rows 30; node chat.ts attach ${id}`;
  const one = await ptyScreen(t, command, { XDG_RUNTIME_DIR: runtime });
  await one.seen("kept");
  const two = await ptyScreen(t, command, { XDG_RUNTIME_DIR: runtime });
  await two.seen("kept");

  one.child.stdin.write("/delete\r");
  await one.seen("delete · 0 branches");
  one.child.stdin.write("\r");
  await one.seen("deleted room-");

  await two.seen("kept was deleted");
  const rows = [...screenRows(two.out()).values()].join("\n");
  assert.doesNotMatch(rows, / lost/);
  assert.equal((await api(d, "GET", `/rooms/${id}`)).status, 410);

  one.child.stdin.write(LEAVE);
  two.child.stdin.write(LEAVE);
  assert.equal(await one.exited, 0, one.out());
  assert.equal(await two.exited, 0, two.out());
});

test("a delete drops the room it started on after the view moves", {
  skip: noPty,
}, async (t) => {
  const wrapper = join(await tempDir(t), "slow-agent.sh");
  await writeFile(
    wrapper,
    `#!/bin/sh\nnode ${MOCK_AGENT} --scenario remember\nsleep 2\n`,
    { mode: 0o755 },
  );
  const { screen, d, doomed, kept } = await twoRoomPty(t, wrapper);
  screen.child.stdin.write("/delete\r");
  await screen.seen("delete · 1 branch");
  screen.child.stdin.write("\r");
  // The delete is still waiting for the slow harness to stop. Move past
  // doomed's participant row to the kept room's timeline.
  await new Promise((ok) => setTimeout(ok, 100));
  await screen.press("\x1d", "ctrl+] view");
  await screen.press("\x1b[1;3B\x1b[1;3B", "→ bob");
  await screen.seen("deleted room-");
  await new Promise((ok) => setTimeout(ok, 200));

  const rows = [...screenRows(screen.out()).values()].join("\n");
  assert.match(rows, /○ bob/);
  assert.doesNotMatch(rows, /doomed/);
  screen.child.stdin.write(LEAVE);
  await screen.seen("left room");
  assert.equal(await screen.exited, 0, screen.out());
  assert.equal((await api(d, "GET", `/rooms/${doomed.id}`)).status, 410);
  assert.equal((await api(d, "GET", `/rooms/${kept.id}`)).status, 200);
});

test("a delete confirms the room its preview showed, not the current view", {
  skip: noPty,
}, async (t) => {
  const { screen, d, doomed, kept } = await twoRoomPty(t, REMEMBER);
  screen.child.stdin.write("/delete\r");
  await screen.seen("delete · 1 branch");
  // Move past doomed's participant row to kept, then return the keys to the
  // stale preview and confirm.
  await screen.press("\x1d", "ctrl+] view");
  await screen.press("\x1b[1;3B\x1b[1;3B", "→ bob");
  await screen.press("\x1d", "ctrl+] type");
  await screen.press("\r", "deleted room-");

  assert.equal((await api(d, "GET", `/rooms/${doomed.id}`)).status, 410);
  assert.equal((await api(d, "GET", `/rooms/${kept.id}`)).status, 200);
  screen.child.stdin.write(LEAVE);
  await screen.seen("left room");
  assert.equal(await screen.exited, 0, screen.out());
});

test("the target's ctrl+o menu previews a fast-forward from another participant", {
  skip: noPty,
}, async (t) => {
  const { child, seen, press, exited, out, d } = await chatOnPty(t);
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  assert.ok(room);
  const full = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
  assert.equal(full.status, 200, JSON.stringify(full.body));
  const dev = only(full.body);
  await commitAt(dev.worktree, "dev.txt");

  const addedRev = await api<ParticipantDto>(
    d,
    "POST",
    `/rooms/${room.id}/agents`,
    { cmd: REMEMBER, name: "reviewer", base: dev.branch },
  );
  assert.equal(addedRev.status, 201, JSON.stringify(addedRev.body));
  await commitAt(addedRev.body.worktree, "review.txt");
  const revHead = headAt(addedRev.body.worktree);
  await seen("○ reviewer");

  // Room menu → mock-agent → its menu → fast-forward from … → reviewer.
  await press("\x0f", "agent …");
  await press("\r", "pick an agent");
  await press("\r", "mock-agent · mock-agent");
  await press(`${DOWN.repeat(6)}\r`, "fast-forward mock-agent from");
  await press("\r", "mock-agent ← reviewer · fast-forward");
  await press("\r", "moved mock-agent up to reviewer's commit");
  assert.equal(headAt(dev.worktree), revHead);
  child.stdin.write("/leave\r");
  assert.equal(await exited, 0, out());
});

test("kapelle chat with no rooms opens the screen, and says how to open one", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  await boot(t, runtime);
  const screen = await ptyScreen(
    t,
    "stty cols 100 rows 30; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  screen.child.stdin.write(LEAVE);
  await screen.seen("left the chat");
  assert.equal(await screen.exited, 0, screen.out());
});

test("kapelle chat with no rooms refuses /add on the status line, and leave in the menu ends the chat", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  await boot(t, runtime);
  const screen = await ptyScreen(
    t,
    "stty cols 100 rows 30; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await screen.press("/add\r", "no room: open one first");
  // The menu's last row is leave; up from the first one wraps to it. The
  // keys reach the screen in order, so Enter picks the row up moved to.
  await screen.press("\x0f", "leave");
  await screen.press("\x1b[A", "leave");
  screen.child.stdin.write("\r");
  await screen.seen("left the chat");
  assert.equal(await screen.exited, 0, screen.out());
});

// --- chats (M11-1, M11-15) ----------------------------------------------------

test("the sidebar shows rooms, then live chats; a removed chat never shows; a chat takes a bare message and refuses /add, /title, /cap and /config (M11-15)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const work = await api<RoomReply>(d, "POST", "/rooms", {
    cwd,
    title: "work",
  });
  assert.equal(work.status, 201, work.body.error?.message);
  for (const name of ["ann", "zed"]) {
    const r = await api<ChatDto>(d, "POST", "/chats", { cmd: REMEMBER, name });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    if (name !== "zed") continue;
    // zed says something, then goes: its log must never load.
    await api(d, "POST", `/chats/${r.body.id}/messages`, { text: "zzz" });
    await until("zed idle", async () => {
      const got = await api<ChatDto>(d, "GET", `/chats/${r.body.id}`);
      return got.body.agent.status === "idle";
    });
    assert.equal((await api(d, "DELETE", `/chats/${r.body.id}`)).status, 200);
  }
  const screen = await ptyScreen(
    t,
    "stty cols 100 rows 30; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "○ ann",
  );
  // The first room is the landing view.
  await screen.seen(`room ${work.body.id}`);
  const side = [...screenRows(screen.out()).values()].map((row) =>
    row.slice(0, 32),
  );
  const at = (label: RegExp) => side.findIndex((row) => label.test(row));
  const order = [/── rooms/, / work /, /── chats/, /○ ann/].map(at);
  assert.ok(
    order.every((i) => i >= 0),
    side.join("\n"),
  );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    side.join("\n"),
  );
  assert.equal(at(/ hall /), -1, side.join("\n"));

  // alt+down opens ann's chat, with @ann filled in. Since M11-2 ann works in
  // a scratch folder of its own, so no shared-folder notice.
  await screen.press("\x1b[1;3B", "@ann");
  // Remove the prefill but leave a space, so the editor does not put it
  // back on empty: a chat's one agent needs no @name (M11-15).
  await screen.press(
    "\x01\x1b[3~\x1b[3~\x1b[3~\x1b[3~hi\r",
    "previous: (none)",
  );
  await screen.press(
    "\x15/add\r",
    "a chat is no room: use /chat for a new agent",
  );
  await screen.press(
    "\x15/title changed\r",
    "a chat is no room: /title needs a room",
  );
  await screen.press("\x15/cap 41\r", "a chat is no room: /cap needs a room");
  await screen.press(
    "\x15/config\r",
    "/config edits a room's project config: open a room first",
  );
  screen.child.stdin.write(LEAVE);
  await screen.seen("left the chat; rejoin with: kapelle chat attach @ann");
  assert.equal(await screen.exited, 0, screen.out());
  assert.doesNotMatch(screen.out(), /zed|zzz/);
});

test("/chat in a room's view starts a chat and opens it; the menu has new chat, and a chat's menu no room rows (M11-1)", {
  skip: noPty,
}, async (t) => {
  const { press, seen, exited, out, d } = await chatOnPty(t);
  await seen("○ mock-agent");
  const ownRepo = await added(d, await gitRepo(t));
  await press(
    `/chat --cmd "${REMEMBER}" --name bob\r`,
    "started a chat with bob",
  );
  // The new chat is open: its @name is in the composer.
  await seen("@bob");
  const names = async () =>
    (await api<ChatDto[]>(d, "GET", "/chats")).body.map((c) => c.agent.name);
  assert.deepEqual(await names(), ["bob"]);
  await press("\x0f", "new chat …");
  const menu = [...screenRows(out()).values()].join("\n");
  assert.doesNotMatch(
    menu,
    /add agent|rename room|dismiss room|delete room|role ·|config …/,
  );
  // The menu form starts another chat, and opens it.
  await press("new chat\r", "start");
  await press("\r", "command…");
  await press("command\r", "> ");
  await press(`${REMEMBER}\r`, "Enter/Space");
  await press(`${DOWN}\rcarol\r`, "carol");
  // Mode, model and folder (M11-2), then `start`.
  await press(`${DOWN.repeat(3)}\r`, "> ");
  await press(`\x15${ownRepo}\r`, ownRepo);
  await press(`${DOWN}\r`, "started a chat with carol");
  await seen("@carol");
  assert.deepEqual(await names(), ["bob", "carol"]);
  const chats = await api<ChatDto[]>(d, "GET", "/chats");
  const carol = chats.body.find((c) => c.agent.name === "carol");
  assert.ok(carol);
  assert.equal(
    carol.agent.worktree,
    join(stateDirFor(ownRepo), "wt", carol.id, carol.agent.id),
    "the chat form sent its own folder",
  );
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

// --- room commands (M4-5) -----------------------------------------------------

const DOWN = "\x1b[B";

test("ctrl+o in a thread opens that agent's menu over the timeline, and a mode pick reaches its route", {
  skip: noPty,
}, async (t) => {
  const { child, press, seen, exited, out, d } = await chatOnPty(t, undefined, {
    XDG_CONFIG_HOME: await tuiConfig(t, '{"scrollback":"full"}'),
  });
  await seen("○ mock-agent");
  await press("\x1b[1;3B", "@mock-agent");
  await press("\x0f", "cancel turn");
  // cancel turn, mode: Enter opens the pick list, on the current mode.
  await press(`${DOWN}\r`, "mock-agent · mode");
  await press(`${DOWN}\r`, "mock-agent is now in ask mode");
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  const full = await api<RoomReply>(d, "GET", `/rooms/${room?.id}`);
  assert.equal(only(full.body).mode, "ask");
  // The menu names the new mode, and Esc closes it.
  // Esc alone, or it and the next key read as alt+key.
  await press("\x0f", "mode · ask");
  child.stdin.write("\x1b");
  await new Promise((ok) => setTimeout(ok, 300));
  await press("x", "@mock-agent x");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
  // The status line said it; the transcript never did.
  assert.doesNotMatch(scrollback(out()), /is now in ask mode/);
});

test("Esc in a second-level pop-up goes back to the menu", {
  skip: noPty,
}, async (t) => {
  const { child, press, seen, exited, out } = await chatOnPty(t);
  await seen("○ mock-agent");
  // Room menu → agent list → agent menu.
  await press("\x0f", "agent …");
  await press("\r", "pick an agent");
  await press("\r", "mock-agent · mock-agent");
  // Each second-level list returns to the agent's menu on Esc.
  await press(`${DOWN}\r`, "mock-agent · mode");
  await press("\x1b", "role · developer");
  await press(`${DOWN.repeat(3)}\r`, "mock-agent · role");
  await press("\x1b", "rename …");
  await press(`${DOWN.repeat(4)}\r`, "rename mock-agent");
  await press("\x1b", "mode · auto");
  // The agent's menu came from `pick an agent`, so Esc returns to the room menu.
  await press("\x1b", "add agent …");
  // Enter proves it is the room menu: its first row opens `pick an agent`.
  await press("\r", "pick an agent");
  // That list's Esc comes back to the room menu.
  await press("\x1b", "add agent …");
  // The room's menu is first-level: Esc closes the pop-up.
  await press("\x1b", "enter to send");
  // The add-agent form returns to the room's menu too.
  await press("\x0f", "agent …");
  await press(`${DOWN}\r`, "harness");
  await press("\x1b", "agent …");
  await press("\x1b", "enter to send");
  child.stdin.write(LEAVE);
  await seen("rejoin with");
  assert.equal(await exited, 0, out());
});

test("/add alone opens its form; a refusal stays in the form, and a fix adds the agent", {
  skip: noPty,
}, async (t) => {
  const { press, seen, exited, out, d } = await chatOnPty(t);
  await seen("○ mock-agent");
  await press("/add\r", "add agent");
  // command, then name: each Enter opens a text box, and Enter keeps it.
  await press("\r", "command…");
  await press("command\r", "> ");
  await press(`${REMEMBER}\r`, "Enter/Space");
  await press(`${DOWN}\rmock-agent\r`, "mock-agent");
  // Down to the last row, `add`, past the folder (M11-2): the name is taken.
  await press(`${DOWN.repeat(6)}\r`, "is taken");
  // Up to the name, clear it, and send again.
  await press(`${"\x1b[A".repeat(6)}\r\x15bob\r`, "bob");
  await press(`${DOWN.repeat(6)}\r`, "added bob (mock-agent, auto)");
  await seen("○ bob");
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  assert.deepEqual(
    room?.participants.map((p) => p.name),
    ["mock-agent", "bob"],
  );
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("a held add shows the working note, then its refusal, success and NO_DAEMON (#591)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const roomId = "room-held-add";
  const cwd = process.cwd();
  const room = {
    id: roomId,
    cwd,
    title: "held add",
    status: "active",
    createdAt: "",
    updatedAt: "",
    seq: 1,
    participants: [
      {
        id: "p-alice",
        name: "alice",
        harness: "lab-bare",
        mode: "auto",
        settings: { allowReadOutsideRoot: false },
        worktree: cwd,
        sessionId: "s1",
        status: "idle",
        notices: [],
      },
    ],
  };
  const held: ServerResponse[] = [];
  const posted: Record<string, unknown>[] = [];
  const fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      if (req.method === "POST" && req.url === `/rooms/${roomId}/agents`) {
        posted.push(JSON.parse(raw));
        held.push(res);
        return;
      }
      if (req.url === "/version") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ apiVersion: API_VERSION }));
        return;
      }
      if (req.url === "/chats") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("[]");
        return;
      }
      if (req.url === "/rooms") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              id: roomId,
              cwd,
              title: room.title,
              status: room.status,
              updatedAt: room.updatedAt,
              participants: [{ id: "p-alice", name: "alice", status: "idle" }],
            },
          ]),
        );
        return;
      }
      if (req.url === `/rooms/${roomId}`) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(room));
        return;
      }
      if (req.url === `/rooms/${roomId}/events`) {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        const line = {
          seq: 1,
          at: "",
          roomId,
          participantId: "p-alice",
          update: {
            sessionUpdate: "_client_participant_added",
            name: "alice",
            harness: "lab-bare",
            mode: "auto",
          },
        };
        res.write(`id: 1\ndata: ${JSON.stringify(line)}\n\n`);
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "no_route", message: `no ${req.url}` },
        }),
      );
    });
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );
  const { press, seen, exited, out } = await ptyScreen(
    t,
    `stty cols 120 rows 40; node chat.ts attach --no-setup ${roomId}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await seen("○ alice");

  // The harness list has no answer, so its form row is a text box.
  await press("/add\r", "add agent");
  await press("\r", "> ");
  await press("lab-bare\r", "lab-bare");
  await press(`${DOWN}\r`, "> ");
  await press("ann\r", "ann");
  await press(`${DOWN.repeat(6)}\r`, "adding ann: starting its harness…");
  await until("the held add request", () => held.length === 1);
  let rows = [...screenRows(out()).values()].join("\n");
  assert.match(rows, /add agent/);
  assert.match(rows, /adding ann: starting its harness…/);
  await until("the working note's timer", () =>
    [...screenRows(out()).values()].some((row) =>
      /[◐◓◑◒] adding ann: starting its harness… [1-9]\d*s/.test(row),
    ),
  );

  // The ctrl+c tip is visible while the note waits, then the note returns.
  await press("\x03", "press ctrl+c again to leave");
  rows = [...screenRows(out()).values()].join("\n");
  assert.match(rows, /press ctrl\+c again to leave/);
  assert.doesNotMatch(rows, /adding ann: starting its harness…/);
  await until("the note after the ctrl+c tip", () =>
    [...screenRows(out()).values()].some((row) =>
      row.includes("adding ann: starting its harness…"),
    ),
  );

  // A refusal clears the working note and stays in the open form.
  const refused = held.shift();
  assert.ok(refused);
  refused.writeHead(409, { "content-type": "application/json" });
  refused.end(
    JSON.stringify({
      error: { code: "name_taken", message: "ann is taken" },
    }),
  );
  await seen("ann is taken");
  rows = [...screenRows(out()).values()].join("\n");
  assert.match(rows, /add agent/);
  assert.doesNotMatch(rows, /adding ann: starting its harness…/);

  // The form kept its values: Enter on `add` sends it again.
  await press("\r", "adding ann: starting its harness…");
  await until("the second held add request", () => held.length === 1);
  const added = held.shift();
  assert.ok(added);
  added.writeHead(201, { "content-type": "application/json" });
  added.end(
    JSON.stringify({
      id: "p-ann",
      name: "ann",
      harness: "lab-bare",
      mode: "auto",
      settings: { allowReadOutsideRoot: false },
      worktree: cwd,
      sessionId: "s2",
      status: "idle",
      notices: [],
    }),
  );
  await seen("added ann (lab-bare, auto)");
  await until("the success line on the status row", () =>
    [...screenRows(out()).values()].some((row) =>
      row.includes("added ann (lab-bare, auto)"),
    ),
  );
  rows = [...screenRows(out()).values()].join("\n");
  assert.doesNotMatch(rows, /adding ann: starting its harness…/);

  // A typed add is held too; cutting its request leaves NO_DAEMON.
  await press(
    "/add lab-bare --name lost\r",
    "adding lost: starting its harness…",
  );
  await until("the typed held add request", () => held.length === 1);
  const lost = held.shift();
  assert.ok(lost);
  lost.destroy();
  await seen("the daemon did not answer; it may be restarting");
  await until("NO_DAEMON on the status row", () =>
    [...screenRows(out()).values()].some((row) =>
      row.includes("the daemon did not answer; it may be restarting"),
    ),
  );
  rows = [...screenRows(out()).values()].join("\n");
  assert.doesNotMatch(rows, /adding lost: starting its harness…/);
  assert.deepEqual(posted, [
    { agent: "lab-bare", name: "ann", mode: "auto" },
    { agent: "lab-bare", name: "ann", mode: "auto" },
    { agent: "lab-bare", name: "lost" },
  ]);

  await press(LEAVE, "left room");
  assert.equal(await exited, 0, out());
});

test("a double Enter on the new-room form opens one room", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await press("\x0f", "new room …");
  await press("\r", "folder");
  await press(`\r\x15${cwd}\r`, cwd);
  // Down to `open`, and Enter twice before the first answer.
  await press(`${DOWN.repeat(5)}\r\r`, "opened room");
  // No event says a second request was not sent: give it time to land.
  await new Promise((ok) => setTimeout(ok, 1500));
  const rooms = await listRooms<RoomReply>(d);
  assert.equal(rooms.body.length, 1, JSON.stringify(rooms.body));
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("kapelle chat with no rooms opens one with /new, and shows its timeline", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const screen = await ptyScreen(
    t,
    "stty cols 100 rows 30; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await screen.press(
    `/new --cmd "${REMEMBER}" --title fix --cwd ${cwd}\r`,
    "opened room fix",
  );
  await screen.press("hello\r", "previous: (none)");
  await screen.press(LEAVE, "rejoin with");
  assert.equal(await screen.exited, 0, screen.out());
});

test("/loop on the full screen opens <recipe>-<task>, and kapelle loop on a terminal opens the chat on its room (M8-5)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(
    d,
    await gitRepo(t, { files: { ".kapelle/loops/fix.md": "steps\n" } }),
  );
  const screen = await ptyScreen(
    t,
    "stty cols 100 rows 30; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await screen.press(
    `/loop fix 9 --cmd "${REMEMBER}" --cwd ${cwd}\r`,
    "opened room fix-9",
  );
  await screen.press(LEAVE, "rejoin with");
  assert.equal(await screen.exited, 0, screen.out());

  const cli = await ptyScreen(
    t,
    `stty cols 100 rows 30; node cli.ts loop fix 10 --cmd '${REMEMBER}' --cwd '${cwd}'`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await cli.seen("fix-10");
  const listed = await listRooms<RoomReply>(d);
  const fix10 = listed.body.find((room) => room.title === "fix-10");
  assert.ok(fix10, JSON.stringify(listed.body));
  await cli.seen(`room ${fix10.id} ·`);
  await cli.press(LEAVE, "rejoin with");
  assert.equal(await cli.exited, 0, cli.out());
  const rooms = await listRooms<RoomReply>(d);
  assert.deepEqual(rooms.body.map((r) => r.title).sort(), ["fix-10", "fix-9"]);
});

test("bare /loop opens its form from the composer (M9-5d, #458)", {
  skip: noPty,
}, async (t) => {
  const { press, exited, out } = await chatOnPty(t);
  await press("/loop\r", "recipe");
  await press("\x1b", "enter to send");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("the ctrl+o loop form posts po's model, and a model refusal keeps its values (M9-5d, #458)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(
    d,
    await gitRepo(t, { files: { ".kapelle/loops/fix.md": "steps\n" } }),
  );
  const screen = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    {
      XDG_RUNTIME_DIR: runtime,
      XDG_CONFIG_HOME: join(runtime, "config-home"),
    },
    "for all commands.",
  );
  await screen.press("\x0f", "loop …");
  await screen.press("loop\r", "folder");
  await screen.press("\r", "> ");
  await screen.press(`\x15${cwd}\r`, "recipe");
  await screen.press(`${DOWN}\r`, "fix");
  await screen.press("\r", "task");
  await screen.press(`${DOWN}\r`, "> ");
  await screen.press("form refusal\r", "form refusal");
  // From task: note, harness. The picker's command entry leaves the model as text.
  await screen.press(`${DOWN.repeat(2)}\r`, "command…");
  await screen.press("command\r", "> ");
  await screen.press(`node ${MOCK_AGENT} --scenario models\r`, "model");
  await screen.press(`${DOWN}\r`, "> ");
  await screen.press("mock/bogus\r", "mock/bogus");
  await screen.press(`${DOWN}\r`, "The room has no start");

  const drawn = [...screenRows(screen.out()).values()].join("\n");
  assert.match(drawn, /task\s+form refusal/);
  assert.match(drawn, /model\s+mock\/bogus/);
  assert.match(drawn, /not confirmed on the model/);
  assert.match(drawn, /"mock\/bogus"; it runs on "mock\/fast"/);
  const listed = await listRooms<RoomReply>(d);
  assert.equal(listed.body.length, 1, JSON.stringify(listed.body));
  const room = listed.body[0];
  assert.ok(room);
  assert.equal(room.title, "fix-form refusal");
  const full = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.equal(full.body.participants.length, 1);
  assert.equal(full.body.participants[0]?.model, "mock/fast");

  await screen.press("\x1b", "new room …");
  await screen.press("\x1b", "enter to send");
  await screen.press(LEAVE, "left the chat");
  assert.equal(await screen.exited, 0, screen.out());
});

test("the menu opens over the timeline with the sidebar hidden; a typed agent command with no @name is refused on the status line", {
  skip: noPty,
}, async (t) => {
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
  const screen = await ptyScreen(t, "stty cols 60 rows 30; node cli.ts chat", {
    XDG_RUNTIME_DIR: runtime,
  });
  await screen.seen(`room ${open.body.id}`);
  assert.ok(!screen.out().includes("«"), "the sidebar starts hidden");
  // The timeline's menu: the agent list first, then the room's commands.
  // It opens over the timeline, so the sidebar stays hidden.
  await screen.press("\x0f", "agent …");
  assert.ok(!screen.out().includes("«"), "the sidebar stays hidden");
  // ctrl+o again closes it, and the composer has the keys again.
  screen.child.stdin.write("\x0f");
  await new Promise((ok) => setTimeout(ok, 300));
  await screen.press("/remove\r", "! name the agent: @name /remove");
  // Refused before any request: the agent is still there.
  const room = await api<RoomReply>(d, "GET", `/rooms/${open.body.id}`);
  assert.equal(room.body.participants.length, 1);
  await screen.press(LEAVE, "rejoin with");
  assert.equal(await screen.exited, 0, screen.out());
});

test("the menu's open row opens another room while the sidebar is hidden (M7-5)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const first = await api<RoomReply>(d, "POST", "/rooms", {
    ...withAgent(cwd, REMEMBER),
    title: "start",
  });
  assert.equal(first.status, 201, first.body.error?.message);
  const second = await api<RoomReply>(d, "POST", "/rooms", {
    ...withAgent(cwd, REMEMBER),
    title: "kept",
  });
  assert.equal(second.status, 201, second.body.error?.message);
  const screen = await ptyScreen(
    t,
    `stty cols 60 rows 30; node chat.ts attach ${first.body.id}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await screen.seen(`room ${first.body.id}`);
  assert.ok(screen.out().includes("»"), "the sidebar starts hidden");
  assert.ok(!screen.out().includes("«"), "the sidebar header is hidden");
  // The filter brings the other room's open row into view; Enter runs it.
  await screen.press("\x0f", "type to filter");
  await screen.press("open kept\r", `room ${second.body.id}`);
  const rows = [...screenRows(screen.out()).values()].join("\n");
  assert.match(rows, /»/);
  assert.doesNotMatch(rows, /«/);
  screen.child.stdin.write(LEAVE);
  await screen.seen("left room");
  assert.equal(await screen.exited, 0, screen.out());
});

test("after the last agent is removed, the status line names no one and a message is refused before any request", {
  skip: noPty,
}, async (t) => {
  const { press, seen, exited, out, d } = await chatOnPty(t);
  // The roster the daemon sent at the start named mock-agent; it must not
  // stand in for the empty one now. The reply's status line and the
  // stream's roster line race, so wait for each, in either order.
  await press("@mock-agent /remove\r", "removed mock-agent");
  await seen("! no agents: ctrl+o → add agent");
  const from = out().length;
  await press("hi\r", "! no agents: ctrl+o → add agent");
  assert.doesNotMatch(out().slice(from), /→ mock-agent|you → /);
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  assert.deepEqual(room?.participants, []);
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("the chat opens the setup list at start until done, and /setup opens it again (M9-3)", {
  skip: noPty,
}, async (t) => {
  const { d, runtime } = await bootFinding(t, await fakePath(t));
  const { child, press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    // The last row of the list: a frame comes in pieces, top to bottom.
    "Enter done · Esc later",
  );
  assert.match(out(), /claude-agent-acp ✗/);
  // Enter is "done": the list closes, and the daemon keeps it.
  await press("\r", "setup done");
  const r = await api<HarnessesReply>(d, "GET", "/harnesses");
  assert.equal(r.body.done, true);
  // `/setup` opens it again, with a new find. Esc closes it.
  await press("/setup\r", "claude-agent-acp ✗");
  child.stdin.write("\x1b");
  await new Promise((ok) => setTimeout(ok, 300));
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());

  // The next start: done, and an agent is ready, so no list.
  const next = await ptyScreen(t, "stty cols 120 rows 40; node cli.ts chat", {
    XDG_RUNTIME_DIR: runtime,
  });
  await new Promise((ok) => setTimeout(ok, 1000));
  assert.doesNotMatch(next.out(), /Enter done · Esc later/);
  await next.press(LEAVE, "left the chat");
  assert.equal(await next.exited, 0, next.out());
});

test("the chat opens the setup list at every start while no agent is ready, done or not (M9-3)", {
  skip: noPty,
}, async (t) => {
  const { d, runtime } = await bootFinding(t, await tempDir(t));
  assert.equal(
    (await api<HarnessesReply>(d, "POST", "/harnesses/done")).body.done,
    true,
  );
  const { child, press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "No agent is ready",
  );
  child.stdin.write("\x1b");
  await new Promise((ok) => setTimeout(ok, 300));
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("kapelle demo opens its room with no setup list, even with no agent ready, and /setup still opens it (#463)", {
  skip: noPty,
}, async (t) => {
  // A PATH with no agent: only the node and git the demo room needs.
  const bin = await tempDir(t);
  await symlink(process.execPath, join(bin, "node"));
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  await symlink(git, join(bin, "git"));
  const { runtime } = await bootFinding(t, bin);
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts demo",
    { XDG_RUNTIME_DIR: runtime, XDG_STATE_HOME: runtime },
    "Now type a message",
  );
  assert.doesNotMatch(out(), /No agent is ready/);
  await press("/setup\r", "No agent is ready");
  await press("\x1b", "Now type a message");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("the setup list checks a main-only agent, and Enter installs it with the pinned command (M9-3b)", {
  skip: noPty,
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin, { hold: true });
  const { runtime } = await bootFinding(t, bin);
  const { press, seen, exited, out } = await ptyScreen(
    t,
    "stty cols 160 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "Space check · Enter done · Esc later",
  );
  // claude is the one main-only agent: the cursor is on its box.
  // The cursor and the box are on the command that installs it.
  assert.match(
    plainText(out()),
    /› \[ \] npm i -g @agentclientprotocol\/claude-agent-acp/,
  );
  // Space checks it, checks it off, and checks it again.
  await press(" ", "[x] npm i -g @agentclientprotocol/claude-agent-acp");
  await press(" ", "[ ] npm i -g @agentclientprotocol/claude-agent-acp");
  await press(" ", "[x] npm i -g @agentclientprotocol/claude-agent-acp");
  // npm's first line reaches the list before npm exits.
  await press("\r", "npm http fetch GET 200");
  await writeFile(join(bin, "go"), "");
  await seen("claude-agent-acp ✓");
  assert.equal(
    await readFile(join(bin, "npm.argv"), "utf8"),
    "i -g @agentclientprotocol/claude-agent-acp@0.89.1\n",
  );
  // Ready now, so no box is left, and Enter is "done" again.
  await press("\r", "setup done");
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("the setup list checks several main-only agents and sends both ids (M9-3b)", {
  skip: noPty,
}, async (t) => {
  const bin = await fakePath(t);
  await writeFile(join(bin, "codex"), "#!/bin/sh\necho 1.0.0\n", {
    mode: 0o755,
  });
  await rm(join(bin, "codex-acp"));
  await fakeNpm(bin);
  // The second find is held open, so the keys arrive before its reply. That
  // reply must keep the cursor on codex, not put it back on the first box.
  const first = join(bin, "opencode-first");
  const second = join(bin, "opencode-second");
  const go = join(bin, "opencode-go");
  // A check (`opencode acp`) never answers ACP, so it fails. The second
  // one waits to be released, so the reply's spinner stays on opencode's
  // row long enough to see.
  const checks = join(bin, "opencode-checks");
  const checkGo = join(bin, "opencode-check-go");
  await writeFile(
    join(bin, "opencode"),
    `#!${process.execPath}\nconst fs = require("node:fs");\n` +
      `if (process.argv[2] === "acp") {\n` +
      `  const seen = fs.existsSync(${JSON.stringify(checks)})\n` +
      `    ? Number(fs.readFileSync(${JSON.stringify(checks)}, "utf8")) : 0;\n` +
      `  fs.writeFileSync(${JSON.stringify(checks)}, String(seen + 1));\n` +
      `  if (seen === 0) process.exit(0);\n` +
      `  const wait = setInterval(() => {\n` +
      `    if (!fs.existsSync(${JSON.stringify(checkGo)})) return;\n` +
      "    clearInterval(wait);\n    process.exit(0);\n  }, 10);\n}\n" +
      `if (!fs.existsSync(${JSON.stringify(first)})) {\n` +
      `  fs.writeFileSync(${JSON.stringify(first)}, "");\n` +
      `  console.log("opencode v2.0.18");\n} else {\n` +
      `  fs.writeFileSync(${JSON.stringify(second)}, "");\n` +
      `  const timer = setInterval(() => {\n` +
      `    if (!fs.existsSync(${JSON.stringify(go)})) return;\n` +
      "    clearInterval(timer);\n" +
      `    console.log("opencode v2.0.19");\n  }, 10);\n}\n`,
    { mode: 0o755 },
  );
  const { runtime } = await bootFinding(t, bin);
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 160 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "Space check · Enter done · Esc later",
  );
  await until("the setup's second find to start", async () => {
    try {
      await access(second);
      return true;
    } catch {
      return false;
    }
  });
  assert.match(
    plainText(out()),
    /› \[ \] npm i -g @agentclientprotocol\/claude-agent-acp/,
  );
  await press(" ", "[x] npm i -g @agentclientprotocol/claude-agent-acp");
  // The cursor itself is coloured, so the raw stream has an escape in it:
  // wait for the box and the command.
  await press(DOWN, "[ ] npm i -g @agentclientprotocol/codex-acp");
  await writeFile(go, "");
  // The reply marks every ready agent as being checked, and the pop-up
  // shows no version and no warning. Wait for opencode's own row to spin,
  // in what was drawn after `go`: the legend's glyph is not the reply.
  const from = out().length;
  await until("the reply's spinner on opencode's row", () =>
    /opencode\s+✓\s+—\s+[◐◓◑◒]/.test(out().slice(from)),
  );
  await press(" ", "[x] npm i -g @agentclientprotocol/codex-acp");
  await writeFile(checkGo, "");
  await press("\r", "claude-agent-acp ✓");
  assert.equal(
    await readFile(join(bin, "npm.argv"), "utf8"),
    "i -g @agentclientprotocol/claude-agent-acp@0.89.1\n" +
      "i -g @agentclientprotocol/codex-acp@2.2.2\n",
  );
  await press("\r", "setup done");
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("an install npm put off the daemon's PATH says so, with no command to run by hand (M9-3b)", {
  skip: noPty,
}, async (t) => {
  const bin = await fakePath(t);
  await writeFile(join(bin, "npm"), '#!/bin/sh\necho "added 1 package"\n', {
    mode: 0o755,
  });
  const { runtime } = await bootFinding(t, bin);
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 200 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "Space check · Enter done · Esc later",
  );
  await press(" ", "[x] npm i -g @agentclientprotocol/claude-agent-acp");
  // The error is one wrapped sentence now that the pop-up has padding, so
  // wait for its start.
  await press("\r", "npm finished, but");
  const from = plainText(out()).lastIndexOf("npm finished");
  assert.ok(from >= 0, out());
  // The command's own line, indented under the error; npm's output tail
  // shows the command too, but as "$ npm …".
  assert.doesNotMatch(plainText(out()).slice(from), /┃ {6}npm i -g /);
  await press("\x1b", "enter to send");
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("a failed install shows npm's error and the command to run by hand (M9-3b)", {
  skip: noPty,
}, async (t) => {
  const bin = await fakePath(t);
  await fakeNpm(bin, { fail: true });
  const { runtime } = await bootFinding(t, bin);
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 200 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "Space check · Enter done · Esc later",
  );
  await press(" ", "[x] npm i -g @agentclientprotocol/claude-agent-acp");
  await press("\r", "Run it yourself");
  const shown = plainText(out());
  assert.match(shown, /! claude: npm exited with code 243\. Run it yourself:/);
  // The command has a line of its own: whole, so it can be copied.
  assert.match(
    shown,
    /┃ {6}npm i -g @agentclientprotocol\/claude-agent-acp@0\.89\.1 +┃/,
  );
  assert.match(shown, /npm error code EACCES/);
  // Esc hides the output. The normal key hint is back on screen.
  await press("\x1b", "enter to send");
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("the new-room form completes a folder with Tab, lists the measured harnesses, and adds an unadded folder on yes", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const repo = await gitRepo(t); // never added
  const tmp = await tempDir(t);
  await mkdir(join(tmp, "alpha-1"));
  await mkdir(join(tmp, "alpha-2"));
  const { child, press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await press("\x0f", "new room …");
  await press("\r", "folder");
  // folder: Tab lists the two folders that match.
  await press(`\r\x15${tmp}/al\t`, "alpha-1/  alpha-2/");
  await press(`\x15${repo}\r`, "Enter/Space");
  // harness: a pick list of the measured ones. Esc keeps the row as it was.
  await press(`${DOWN}${DOWN}\r`, "claude");
  // Every registry entry is measured (M9 D2), so each one is offered.
  assert.deepEqual(pickList(out()), [
    "–",
    ...Object.keys(AGENTS).sort((a, b) => a.localeCompare(b)),
    "command…",
  ]);
  child.stdin.write("\x1b");
  await new Promise((ok) => setTimeout(ok, 300));
  // command, then open: the folder is not added, so the form asks.
  // Only the rows that change are drawn again, so wait for the value. The
  // row cuts a long one, so wait for its start: a checkout with a long path
  // never shows `mock-agent.mjs`.
  await press("\r", "command…");
  await press("command\r", "> ");
  await press(`${REMEMBER}\r`, REMEMBER.slice(0, 40));
  await press(
    `${DOWN.repeat(3)}\r`,
    "is not added to the daemon. Add its repository?",
  );
  await press("\r", "opened room");
  const [room] = (await listRooms<RoomListEntry>(d)).body;
  assert.deepEqual(
    room?.participants.map((p) => [p.name, p.role]),
    [["mock-agent", "developer"]],
  );
  const repos = await api<string[]>(d, "GET", "/repos");
  assert.deepEqual(repos.body, [await realpath(repo)]);
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("/config asks to add the start folder, then edits, resets and saves only the changed keys (M10-5)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const repo = await gitRepo(t, {
    files: { ".kapelle/config.json": '{"ttlMs": 60000, "stallIdleMs": 1000}' },
  }); // never added
  const { press, exited, out } = await ptyScreen(
    t,
    `stty cols 120 rows 40; cd ${repo} && node ${join(REPO, "cli.ts")} chat`,
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  // D2: no room is open and the folder is not added, so the chat asks first.
  await press("/config\r", "is not added to the daemon. Add its repository?");
  await press("\r", "60000 (config)");
  assert.match(out(), /– \(default 8\)/);
  // maxConcurrency (the fourth row): set 2.
  await press(`${DOWN.repeat(3)}\r2\r`, "2 (unsaved)");
  // ttlMs, one up: blank resets it to the default.
  await press("\x1b[A\r\x15\r", "– (unsaved: default 3600000)");
  // The save row says what a saved value reaches, then saves.
  await press(DOWN.repeat(5), "Saves only the changed keys");
  await press("\r", "saved ttlMs, maxConcurrency");
  assert.deepEqual(
    JSON.parse(await readFile(join(repo, ".kapelle", "config.json"), "utf8")),
    { stallIdleMs: 1000, maxConcurrency: 2 },
  );
  assert.deepEqual((await api<string[]>(d, "GET", "/repos")).body, [
    await realpath(repo),
  ]);
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("an open form row names itself in the title, and closing it puts the form's title back (#641)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const repo = await added(d, await gitRepo(t));
  const { press, exited, out } = await ptyScreen(
    t,
    `stty cols 120 rows 40; cd ${repo} && node ${join(REPO, "cli.ts")} chat`,
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  /** The pop-up's top border as it is drawn now, from one snapshot. */
  const title = () => {
    const now = out();
    return screenRows(now).get(rowOf(now, /┏ /)) ?? "";
  };
  // name is the fourth row.
  await press("/new\r", "folder");
  await press(`${DOWN.repeat(3)}\r`, "new room › name");
  await press("\x1b", "Enter/Space to change");
  assert.match(title(), /┏ new room ━/, out());
  await press("\x1b", "enter to send");
  // The config title drops the root while a row is open.
  await press("/config\r", "ttlMs");
  assert.match(title(), /┏ config · /, out());
  // ttlMs is the third row.
  await press(`${DOWN.repeat(2)}\r`, "config › ttlMs");
  assert.doesNotMatch(title(), /config · /, out());
  await press("\x1b", "maxConcurrency");
  assert.match(title(), /┏ config · /, out());
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("/config opens an invalid file with its error above the rows, then replaces it (#504)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const repo = await added(d, await gitRepo(t));
  await mkdir(join(repo, ".kapelle"));
  const path = join(repo, ".kapelle", "config.json");
  await writeFile(path, '{"ttlMs": "soon"}', { mode: 0o644 });
  const { press, exited, out } = await ptyScreen(
    t,
    `stty cols 120 rows 40; cd ${repo} && node ${join(REPO, "cli.ts")} chat`,
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );

  await press("/config\r", '"ttlMs"');
  const noticeRow = rowOf(out(), /! .*"ttlMs".*must be a whole number/);
  const rowsRow = rowOf(out(), /stallIdleMs/);
  assert.ok(noticeRow > 0 && noticeRow < rowsRow, out());

  // An empty replacement is refused, not a silent truncation.
  await press(DOWN.repeat(7), "any key you do not enter is removed");
  await press("\r", "nothing entered");
  assert.equal(await readFile(path, "utf8"), '{"ttlMs": "soon"}');

  // A still-invalid save keeps the form and the file.
  await press("\x1b", "for all commands.");
  await press("/config\r", '"ttlMs"');
  await press(`${DOWN.repeat(3)}\r0\r`, "0 (unsaved)");
  await press(DOWN.repeat(4), "any key you do not enter is removed");
  await press("\r", '"maxConcurrency" must be a whole');
  assert.equal(await readFile(path, "utf8"), '{"ttlMs": "soon"}');

  // Reopen and save a valid replacement.
  await press("\x1b", "for all commands.");
  await press("/config\r", '"ttlMs"');
  await press(`${DOWN.repeat(3)}\r2\r`, "2 (unsaved)");
  await press(DOWN.repeat(4), "any key you do not enter is removed");
  await press("\r", "with maxConcurrency");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    maxConcurrency: 2,
  });
  assert.match(out(), /replaced .*config\.json with maxConcurrency/);

  // An unsafe path is a status-line refusal, not a replaceable form.
  const elsewhere = await tempDir(t);
  const planted = join(elsewhere, "planted.json");
  await writeFile(planted, "{}", { mode: 0o644 });
  await rm(path);
  await symlink(planted, path);
  await press("/config\r", "must be a plain file");
  assert.equal(await readFile(planted, "utf8"), "{}");

  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("the new-room form lists only the measured harnesses the daemon found ready (#367)", {
  skip: noPty,
}, async (t) => {
  // The registry has no unmeasured entry today (M9 D2), so a fake daemon
  // sends one: the filter is the only thing that keeps it out. An agent
  // that is not ready, or has no state, cannot run, so it is left out too.
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const fake = createServer((req, res) => {
    const body =
      req.url === "/version"
        ? { apiVersion: API_VERSION }
        : req.url === "/harnesses"
          ? [
              { id: "lab-ok", measured: true, state: "ready" },
              { id: "lab-none", measured: false, state: "ready" },
              { id: "lab-main", measured: true, state: "main_only" },
              { id: "lab-gone", measured: true, state: "not_installed" },
              { id: "lab-old", measured: true },
            ]
          : req.url === "/rooms" || req.url === "/chats"
            ? []
            : undefined;
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? { error: { code: "no_route" } }));
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node chat.ts",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await press("\x0f", "new room …");
  await press("\r", "folder");
  // folder, title, harness: the harness row's pick list.
  await press(`${DOWN}${DOWN}\r`, "command…");
  assert.deepEqual(pickList(out()), ["–", "lab-ok", "command…"]);
  await press(`\x1b\x1b${LEAVE}`, "left the chat");
  assert.equal(await exited, 0, out());
});

test("the new-room form's model row lists the harness's saved models, or is a text box with none (M9-5)", {
  skip: noPty,
}, async (t) => {
  // A fake daemon: two harnesses, one with saved models. It keeps each
  // POST /rooms body and refuses it, so the form stays open.
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const posted: { agents?: { agent?: string; model?: string }[] }[] = [];
  const fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/rooms") {
        posted.push(JSON.parse(raw));
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { code: "invalid_request", message: `no ${posted.length}` },
          }),
        );
        return;
      }
      const body =
        req.url === "/version"
          ? { apiVersion: API_VERSION }
          : req.url === "/harnesses"
            ? [
                { id: "lab-bare", measured: true, state: "ready" },
                {
                  id: "lab-ok",
                  measured: true,
                  state: "ready",
                  models: [
                    { id: "m-1", name: "One" },
                    { id: "m-2", name: "Two" },
                  ],
                },
              ]
            : req.url === "/rooms" || req.url === "/chats"
              ? []
              : undefined;
      res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(body ?? { error: { code: "no_route" } }));
    });
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node chat.ts",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  const UP = "\x1b[A";
  await press("\x0f", "new room …");
  await press("\r", "folder");
  // No harness yet: the model row is a text box, and open refuses it, as
  // `/new --model` alone is refused. Nothing is posted.
  await press(`${DOWN.repeat(4)}\r`, "> ");
  await press("x/y\r", "x/y");
  await press(`${DOWN}\r`, "a model needs a harness or a command");
  assert.equal(posted.length, 0);
  await press(UP.repeat(5), "folder");
  // harness: –, lab-bare, lab-ok, command…; down twice is lab-ok.
  await press(`${DOWN}${DOWN}\r`, "command…");
  await press(`${DOWN}${DOWN}\r`, "lab-ok");
  // name, model: lab-ok's saved models.
  await press(`${DOWN.repeat(2)}\r`, "other model…");
  assert.deepEqual(pickList(out()), ["–", "m-1", "m-2"]);
  await press(`${DOWN}${DOWN}\r`, "m-2");
  // A model picked from the saved list reaches the request, not only the row.
  await press(`${DOWN}\r`, "no 1");
  assert.deepEqual(posted[0]?.agents?.[0], {
    agent: "lab-ok",
    model: "m-2",
    role: "developer",
  });
  // Harness again: up from the send row is lab-ok, then lab-bare has no models.
  await press(`${UP.repeat(3)}\r`, "command…");
  await press(`${UP}\r`, "lab-bare");
  // The model row is a text box now: type one.
  await press(`${DOWN.repeat(2)}\r`, "> ");
  await press("\x15typed/x\r", "typed/x");
  await press(`${DOWN}\r`, "no 2");
  assert.deepEqual(
    posted.map((b) => b.agents?.[0]),
    [
      { agent: "lab-ok", model: "m-2", role: "developer" },
      { agent: "lab-bare", model: "typed/x", role: "developer" },
    ],
  );
  await press(`\x1b\x1b${LEAVE}`, "left the chat");
  assert.equal(await exited, 0, out());
});

test("the add-agent form lists the harness's models, or uses a text box when it has none (M9-5)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const roomId = "room-model-form";
  const room = {
    id: roomId,
    cwd: process.cwd(),
    status: "active",
    title: "model form",
    createdAt: "",
    updatedAt: "",
    seq: 1,
    participants: [
      {
        id: "p1",
        name: "alice",
        harness: "lab-bare",
        mode: "auto",
        settings: { allowReadOutsideRoot: false },
        worktree: process.cwd(),
        sessionId: "s1",
        status: "idle",
        notices: [],
      },
    ],
  };
  const posted: { agent?: string; model?: string; cwd?: string }[] = [];
  const ownRepo = "/tmp";
  const fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      if (req.method === "POST" && req.url === `/rooms/${roomId}/agents`) {
        posted.push(JSON.parse(raw));
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { code: "invalid_request", message: `no ${posted.length}` },
          }),
        );
        return;
      }
      if (req.url === "/version") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ apiVersion: API_VERSION }));
        return;
      }
      if (req.url === "/chats") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("[]");
        return;
      }
      if (req.url === "/harnesses") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            checkedAt: "",
            done: true,
            harnesses: [
              {
                id: "lab-bare",
                measured: true,
                state: "ready",
                program: "lab-bare",
                version: "1",
              },
              {
                id: "lab-ok",
                measured: true,
                state: "ready",
                program: "lab-ok",
                version: "1",
                models: [
                  { id: "m-1", name: "One" },
                  { id: "m-2", name: "Two" },
                ],
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/rooms") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              id: roomId,
              cwd: room.cwd,
              title: room.title,
              status: room.status,
              updatedAt: room.updatedAt,
              participants: [{ id: "p1", name: "alice", status: "idle" }],
            },
          ]),
        );
        return;
      }
      if (req.url === `/rooms/${roomId}`) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(room));
        return;
      }
      if (req.url === `/rooms/${roomId}/events`) {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        const line = {
          seq: 1,
          at: "",
          roomId,
          participantId: "p1",
          update: {
            sessionUpdate: "_client_participant_added",
            name: "alice",
            harness: "lab-bare",
            mode: "auto",
          },
        };
        res.write(`id: 1\ndata: ${JSON.stringify(line)}\n\n`);
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "no_route", message: `no ${req.url}` },
        }),
      );
    });
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => fake.close());
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );
  const { press, seen, exited, out } = await ptyScreen(
    t,
    `stty cols 120 rows 40; node chat.ts attach ${roomId}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await seen("○ alice");
  const UP = "\x1b[A";
  await press("/add\r", "add agent");
  // Harness: –, lab-bare, lab-ok, command…; lab-ok has a saved model list.
  await press("\r", "command…");
  await press(`${DOWN}${DOWN}\r`, "lab-ok");
  await press(`${DOWN.repeat(4)}\r`, "other model…");
  assert.deepEqual(pickList(out()), ["–", "m-1", "m-2"]);
  await press(`${DOWN}${DOWN}\r`, "m-2");
  // Base, then the agent's own folder (M11-2), then `add`.
  await press(`${DOWN.repeat(2)}\r`, "> ");
  await press(`\x15${ownRepo}\r`, ownRepo);
  await press(`${DOWN}\r`, "no 1");
  assert.deepEqual(posted[0], {
    agent: "lab-ok",
    mode: "auto",
    model: "m-2",
    cwd: ownRepo,
  });
  // Back to the harness row; lab-bare has no models, so its model row is text.
  await press(`${UP.repeat(7)}\r`, "command…");
  await press(`${UP}\r`, "lab-bare");
  await press(`${DOWN.repeat(4)}\r`, "> ");
  await press("\x15typed/x\r", "typed/x");
  await press(`${DOWN.repeat(3)}\r`, "no 2");
  assert.deepEqual(posted[1], {
    agent: "lab-bare",
    mode: "auto",
    model: "typed/x",
    cwd: ownRepo,
  });
  await press(`\x1b\x1b${LEAVE}`, "left room");
  assert.equal(await exited, 0, out());
});

test("the status line shows the model the agent runs on (M9-5)", {
  skip: noPty,
}, async (t) => {
  const MODELS = `node ${MOCK_AGENT} --scenario models`;
  const { press, seen, exited, out } = await chatOnPty(t, MODELS);
  await seen("auto · mock/fast");
  await press(
    `/add --cmd "${MODELS}" --name bob --model mock/smart\r`,
    "added bob (mock-agent, auto, mock/smart)",
  );
  await press("@bob ", "auto · mock/smart");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("@name /model lists, takes a pick and a typed id, and changes the status line (M9-6)", {
  skip: noPty,
}, async (t) => {
  const MODELS = `node ${MOCK_AGENT} --scenario models`;
  const { press, seen, exited, out } = await chatOnPty(t, MODELS);
  await seen("auto · mock/fast");
  await press("@mock-agent /model\r", "mock-agent · model");
  await seen("other model…");
  await press("smart\r", 'mock-agent now runs on the model "mock/smart"');
  // The reply's line and the status line's model come from one redraw.
  await seen("auto · mock/smart");
  await press(
    "@mock-agent /model mock/fast\r",
    'mock-agent now runs on the model "mock/fast"',
  );
  await seen("auto · mock/fast");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("a model change on a harness with no models draws its notice (M9-6, #398 review)", {
  skip: noPty,
}, async (t) => {
  const { press, seen, exited, out } = await chatOnPty(t);
  await seen("○ mock-agent");
  await press(
    "@mock-agent /model x/y\r",
    '! mock-agent is not confirmed on the model "x/y"',
  );
  await seen("mock-agent lists no models");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("a refused model change draws the room's notice (M9-6)", {
  skip: noPty,
}, async (t) => {
  const MODELS = `node ${MOCK_AGENT} --scenario models`;
  const { press, seen, exited, out } = await chatOnPty(t, MODELS, {
    XDG_CONFIG_HOME: await tuiConfig(t, '{"scrollback":"full"}'),
  });
  await seen("auto · mock/fast");
  await press(
    "@mock-agent /model mock/bogus\r",
    '! mock-agent is not confirmed on the model "mock/bogus"',
  );
  // The room notice carries the harness's reason; it is drawn as a warning.
  await seen('mock-agent refused the model "mock/bogus"');
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
  assert.match(scrollback(out()), /mock-agent refused the model "mock\/bogus"/);
});

test("@name /level lists and takes a pick, and a model change that moves the level draws its notice (M9-9)", {
  skip: noPty,
}, async (t) => {
  const LEVELS = `node ${MOCK_AGENT} --scenario levels`;
  const { press, seen, exited, out } = await chatOnPty(t, LEVELS);
  await seen("auto · mock/fast · high");
  await press("@mock-agent /level\r", "mock-agent · thinking level");
  await press("low\r", 'mock-agent now thinks at the level "low"');
  await seen("auto · mock/fast · low");
  await press(
    "@mock-agent /model mock/plain\r",
    'mock-agent now runs on the model "mock/plain"',
  );
  await seen('mock-agent has no thinking level with the model "mock/plain"');
  await seen("auto · mock/plain");
  const status = [...screenRows(out()).values()].find((row) =>
    row.includes("auto · mock/plain"),
  );
  assert.ok(status);
  assert.doesNotMatch(status, /\b(?:high|low)\b/, "no stale level");
  assert.doesNotMatch(status, /mock\/plain ·\s+·/, "no doubled separator");
  assert.doesNotMatch(status, /mock\/plain ·\s*$/, "no trailing separator");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("the status line shows the level after a revive (#510)", {
  skip: noPty,
}, async (t) => {
  const LEVELS = `node ${MOCK_AGENT} --scenario levels`;
  const { press, seen, exited, out, d, cwd } = await chatOnPty(t, LEVELS);
  await seen("auto · mock/fast · high");
  await press(
    "@mock-agent /level low\r",
    'mock-agent now thinks at the level "low"',
  );
  await seen("auto · mock/fast · low");

  const rooms = await listRooms<RoomReply>(d);
  const [room] = rooms.body;
  assert.ok(room);
  const full = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
  const participant = only(full.body);
  let pid: number | undefined;
  await until("the harness pid on the room log", async () => {
    const lines = await liveRoomLog(cwd, room.id);
    const spawned = lines.find(
      (line) => line.update.sessionUpdate === "_client_harness_spawned",
    );
    if (typeof spawned?.update.pid === "number") pid = spawned.update.pid;
    return pid !== undefined;
  });
  assert.ok(pid);
  process.kill(pid, "SIGKILL");
  await seen("mock-agent's harness exited");
  await until("the exited participant", async () => {
    const now = await api<RoomReply>(d, "GET", `/rooms/${room.id}`);
    return now.body.participants[0]?.status === "exited";
  });

  // Queue high while stopped. The mock starts high on load, but without this
  // the room would send the earlier low again; high must survive the revive.
  const changed = await api<ParticipantDto>(
    d,
    "PATCH",
    `/rooms/${room.id}/agents/${participant.id}`,
    { thoughtLevel: "high" },
  );
  assert.equal(changed.status, 200);
  // "revive" is ordinary message text; sending it restarts the harness.
  await press("@mock-agent revive\r", "auto · mock/fast · high");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("the status line shows a revived level before the first turn ends (#510)", {
  skip: noPty,
  // This end-to-end test owns the fake daemon and the pty; node:test reports
  // any rejected promise, and its call count is the test itself.
  // pi-lens-ignore: unsafe-boundary, high-fan-out
}, async (t) => {
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { mode: 0o700 });
  const roomId = "room-revive-status";
  const cwd = process.cwd();
  let level = "low";
  let events: ServerResponse | undefined;
  const room = () => ({
    id: roomId,
    cwd,
    title: "revive",
    createdAt: "",
    updatedAt: "",
    status: "active",
    // The stream's revive is seq 2; the re-read reports the same mark.
    seq: level === "high" ? 2 : 1,
    participants: [
      {
        id: "p1",
        name: "mock-agent",
        harness: "mock",
        mode: "auto",
        settings: { allowReadOutsideRoot: false },
        worktree: cwd,
        sessionId: "s1",
        status: "idle",
        model: "mock/fast",
        thoughtLevel: level,
        notices: [],
      },
    ],
  });
  const fake = createServer((req, res) => {
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/version") return json({ apiVersion: API_VERSION });
    if (req.url === "/chats") return json([]);
    if (req.url === "/rooms") {
      return json([
        {
          id: roomId,
          cwd,
          title: "revive",
          status: "active",
          updatedAt: "",
          participants: [{ id: "p1", name: "mock-agent", status: "idle" }],
        },
      ]);
    }
    if (req.url === `/rooms/${roomId}`) return json(room());
    if (req.url === `/rooms/${roomId}/events`) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      res.flushHeaders();
      events = res;
      const line = {
        seq: 1,
        at: "",
        roomId,
        participantId: "p1",
        update: {
          sessionUpdate: "_client_participant_added",
          name: "mock-agent",
          harness: "mock",
          mode: "auto",
        },
      };
      res.write(`id: 1\ndata: ${JSON.stringify(line)}\n\n`);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "no_route" } }));
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => {
    events?.end();
    fake.close();
  });
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "t" }),
    { mode: 0o600 },
  );
  const screen = await ptyScreen(
    t,
    `stty cols 100 rows 30; node chat.ts attach ${roomId}`,
    { XDG_RUNTIME_DIR: runtime },
  );
  await screen.seen("auto · mock/fast · low");
  assert.ok(events);
  level = "high";
  events.write(
    `id: 2\ndata: ${JSON.stringify({
      seq: 2,
      at: "",
      roomId,
      participantId: "p1",
      update: {
        sessionUpdate: "_client_participant_revived",
        resumed: "loaded",
        sessionId: "s2",
      },
    })}\n\n`,
  );
  // No turn event follows: only the revived line and its room read can update
  // the status.
  await screen.seen("auto · mock/fast · high");
  const status = [...screenRows(screen.out()).values()].find((row) =>
    row.includes("auto · mock/fast"),
  );
  assert.ok(status);
  assert.match(status, /auto · mock\/fast · high/);
  assert.doesNotMatch(status, /\blow\b/);
  screen.child.stdin.write(LEAVE);
  await screen.seen("rejoin with");
  assert.equal(await screen.exited, 0, screen.out());
});

test("chat in a removed folder: bare stops, attach opens and its /new form survives", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const room = await api<RoomReply>(
    d,
    "POST",
    "/rooms",
    withAgent(cwd, REMEMBER),
  );
  assert.equal(room.status, 201, room.body.error?.message);
  const inGone = async (verb: string, until?: string) => {
    const gone = await tempDir(t);
    const cmd =
      `stty cols 120 rows 40; cd '${gone}' && rmdir '${gone}' && ` +
      `exec node '${join(REPO, "chat.ts")}'${verb}`;
    return ptyScreen(t, cmd, { XDG_RUNTIME_DIR: runtime }, until);
  };

  // Bare `kapelle chat` stops before the screen opens.
  const bare = await inGone("", "the current folder was removed");
  assert.equal(await bare.exited, 1, bare.out());

  // `attach` needs no folder, so the screen opens.
  const { child, seen, exited, out } = await inGone(
    ` attach '${room.body.id}'`,
  );
  child.stdin.write("/new\r");
  await seen("new room");
  // A relative folder in a removed cwd is refused in the form, not a crash.
  child.stdin.write(`\rsub\r${DOWN.repeat(5)}\r`);
  await seen("the current folder was removed");
  // Esc closes the form, so /leave still reaches the composer.
  child.stdin.write("\x1b");
  await new Promise((ok) => setTimeout(ok, 300));
  child.stdin.write("/leave\r");
  await seen("rejoin with");
  assert.equal(await exited, 0, out());
});

test("the room view's menu picks an agent, and a rename reaches its route", {
  skip: noPty,
}, async (t) => {
  const { press, seen, exited, out, d } = await chatOnPty(t);
  await seen("○ mock-agent");
  // The room's menu lists the agents first; the agent's menu then holds its
  // own commands. Rename is the fifth: cancel, mode, model, role, rename.
  await press("\x0f", "agent …");
  await press("\r", "pick an agent");
  await press("\r", "mock-agent · mock-agent");
  await press(`${DOWN.repeat(4)}\r`, "rename mock-agent");
  await press("\x15bob\r", "renamed mock-agent to bob");
  await seen("○ bob");
  const [room] = await listRooms<RoomReply>(d).then((r) => r.body);
  assert.deepEqual(
    room?.participants.map((p) => p.name),
    ["bob"],
  );
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("the row keys do nothing while a pop-up is open, so a form keeps what was typed", {
  skip: noPty,
}, async (t) => {
  const { child, press, seen, exited, out } = await chatOnPty(t);
  await seen("○ mock-agent");
  await press("/add\r", "add agent");
  // The command text box: type, press both row-key sets, type on.
  await press("\r", "command…");
  await press("command\r", "> ");
  await press("abc", "abc");
  // Nothing changes, so nothing is drawn: wait, then prove the box is there.
  child.stdin.write("\x0e\x10\x1b[1;3B\x1b[1;3A");
  await new Promise((ok) => setTimeout(ok, 300));
  await press("d\r", "abcd");
  await press(LEAVE, "rejoin with");
  assert.equal(await exited, 0, out());
});

test("the status line swaps its key hint while a pop-up is open", {
  skip: noPty,
}, async (t) => {
  const { child, press, seen, exited, out } = await chatOnPty(t);
  // The box's own footer is `↑↓ Enter · Esc back`; the status line must not
  // still promise the row keys the pop-up took.
  await press("\x0f", "esc back · ctrl+o close");
  // Closing it puts the composer's hint back.
  await press(
    "\x0f",
    "enter to send · ctrl+o menu · alt+↑↓ rows · ctrl+t rooms",
  );
  child.stdin.write(LEAVE);
  await seen("rejoin with");
  assert.equal(await exited, 0, out());
});

test("the menu's help row shows the commands", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  await boot(t, runtime);
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  // With no room, the menu is: new room …, new chat …, loop …, help, leave.
  await press("\x0f", "new room …");
  await press(`${DOWN.repeat(3)}\r`, "@name /mode <ask|safe|auto>");
  // Help is a second-level pop-up: Esc returns to the menu.
  await press("\x1b", "new room …");
  await press("\x1b", "enter to send");
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("Esc in a form opened from the menu goes back to the menu", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  await boot(t, runtime);
  const { press, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await press("\x0f", "new room …");
  await press("\r", "folder");
  // Esc returns to the menu; a second Esc still closes it.
  await press("\x1b", "new room …");
  await press("\x1b", "enter to send");
  await press(LEAVE, "left the chat");
  assert.equal(await exited, 0, out());
});

test("Esc in the folder-not-added prompt goes back to the new-room form", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  await boot(t, runtime);
  const repo = await gitRepo(t); // never added
  const { child, press, seen, exited, out } = await ptyScreen(
    t,
    "stty cols 120 rows 40; node cli.ts chat",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  await press("\x0f", "new room …");
  await press("\r", "folder");
  await press(`\r\x15${repo}`, repo);
  await press("\r", "Enter/Space");
  // Open on an unadded folder: the daemon asks to add the repo.
  await press(
    `${DOWN.repeat(5)}\r`,
    "is not added to the daemon. Add its repository?",
  );
  // Esc returns to the form, with the folder still there.
  const from = out().length;
  await press("\x1b", "Enter/Space to change");
  assert.ok(
    plainText(out().slice(from)).includes(repo),
    plainText(out().slice(from)),
  );
  child.stdin.write(LEAVE);
  await seen("left the chat");
  assert.equal(await exited, 0, out());
});

// --- a room across a restart (M6-7a, #151) ----------------------------------

test("adding a folder's repository while the daemon is away says so, and the screen stays", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const d = await boot(t, runtime);
  const repo = await gitRepo(t); // never added
  const screen = await ptyScreen(
    t,
    "stty cols 130 rows 30; node chat.ts",
    { XDG_RUNTIME_DIR: runtime },
    "for all commands.",
  );
  // The add fails before any harness starts, so the command is never run.
  await screen.press(
    `/new --cmd mock --cwd ${repo}\r`,
    "is not added to the daemon",
  );
  process.kill(d.pid, "SIGKILL");
  await d.done;
  // Enter picks "add and open", the first row (M6-7d: the screen waits).
  await screen.press("\r", "the daemon did not answer");
  const r = await Promise.race([
    screen.exited,
    new Promise((ok) => setTimeout(() => ok("open"), 500)),
  ]);
  assert.equal(r, "open", plainText(screen.out()));
});

test("chat.ts on a real terminal switches the sidebar logo by /logo <name> and saves it in tui.json (#652, #670)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  // A `scrollback` already in the file must survive a `/logo` save.
  const config = await tuiConfig(t, '{"scrollback":"full"}');
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const screen = await ptyScreen(
    t,
    `stty cols 100 rows 30; node chat.ts new --cmd '${REMEMBER}' --cwd '${cwd}'`,
    { XDG_RUNTIME_DIR: runtime, XDG_CONFIG_HOME: config },
  );
  await screen.seen("enter to send");
  // The default logo is `score`, whose background is a music score.
  await screen.seen("♪");
  screen.child.stdin.write("/logo k\r");
  await screen.seen("logo: k");
  // The sidebar now draws the big K with its tag line.
  await screen.seen("many agents,");
  const file = join(config, "kapelle", "tui.json");
  await until("tui.json names k", async () => {
    try {
      return JSON.parse(await readFile(file, "utf8")).logo === "k";
    } catch {
      return false;
    }
  });
  // `/logo` alone opens the pick list with a preview; Esc closes it and
  // saves nothing, so the file still names k.
  await screen.press("/logo\r", "sunset");
  await screen.press("\x1b[A", "→ score");
  await screen.press("\x1b", "enter to send");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    logo: "k",
    scrollback: "full",
  });
  // A save that cannot land keeps the new logo for this run and says so.
  await rm(join(config, "kapelle"), { recursive: true, force: true });
  await writeFile(join(config, "kapelle"), "not a folder");
  screen.child.stdin.write("/logo ocean\r");
  await screen.seen("! logo ocean not saved:");
  const rows = [...screenRows(screen.out()).values()].join("\n");
  assert.doesNotMatch(rows, /many agents,/);
  screen.child.stdin.write(LEAVE);
  await screen.seen("left room");
  assert.equal(await screen.exited, 0, screen.out());
});

test("chat.ts on a real terminal starts with the logo saved in tui.json (#652)", {
  skip: noPty,
}, async (t) => {
  const runtime = await tempDir(t);
  const config = join(runtime, "config-home");
  await mkdir(join(config, "kapelle"), { recursive: true, mode: 0o700 });
  await writeFile(join(config, "kapelle", "tui.json"), '{"logo":"k"}\n', {
    mode: 0o600,
  });
  const d = await boot(t, runtime);
  const cwd = await added(d, await gitRepo(t));
  const screen = await ptyScreen(
    t,
    `stty cols 100 rows 30; node chat.ts new --cmd '${REMEMBER}' --cwd '${cwd}'`,
    { XDG_RUNTIME_DIR: runtime, XDG_CONFIG_HOME: config },
  );
  await screen.seen("many agents,");
  const rows = [...screenRows(screen.out()).values()].join("\n");
  assert.doesNotMatch(rows, /♪/);
  screen.child.stdin.write(LEAVE);
  await screen.seen("left room");
  assert.equal(await screen.exited, 0, screen.out());
});
