/**
 * The pop-up's top border — `chat/tui/panel.ts`, story M7-4 (#247) — and
 * the setup race guards (M9-3, #298), and the ctrl+o menu's filter, slash
 * commands and `open` rows (M7-5, #248), and the forms' harness row:
 * ready agents only, and refreshed by each find and install (#367).
 */

import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { parseCommand, type RouteCommand } from "../../client/command.ts";
import type {
  ConfigView,
  HarnessesReply,
  LoopListReply,
  ParticipantDto,
  RoomDto,
} from "../../client/contract.ts";
import type { DaemonAddress } from "../../client/daemon.ts";
import { FOLDER_GONE } from "../../client/folder.ts";
import { questionQueue } from "../../client/questions.ts";
import { newRoomState, type RoomState } from "../../client/room.ts";
import type { Followed } from "../../client/roomset.ts";
import { tempDir, until } from "../../integration/helpers.ts";
import { yellow } from "../common.ts";
import { border, panelParts } from "../tui/panel.ts";
import { type Question, questionParts } from "../tui/question.ts";

test("the top border keeps its corner and the title's start at any width, and the count gives way first (M7-4)", () => {
  const title = "asker wants to edit";
  const plain = (t: string, right: string | undefined, width: number) =>
    stripTerminalSequences(border(t, right, width, yellow));
  assert.equal(
    plain(title, "1 of 2", 40),
    `┏ ${title} ${"━".repeat(8)} 1 of 2 ━┓`,
  );
  assert.equal(plain(title, undefined, 30), `┏ ${title} ${"━".repeat(7)}┓`);
  // Too narrow for both: the count goes, and a cut title says so.
  assert.equal(plain(title, "1 of 2", 15), "┏ asker wan… ━┓");
  assert.equal(plain(title, "1 of 2", 10), "┏ aske… ━┓");
  for (let width = 10; width <= 80; width += 1) {
    for (const right of [undefined, "1 of 2", "10 of 12"]) {
      const line = border(title, right, width, yellow);
      assert.equal(visibleWidth(line), width, `${width} ${right}: ${line}`);
      assert.ok(plain(title, right, width).startsWith("┏ a"), line);
    }
  }
});

test("every popup has a blank row under its top border and before its hint or bottom border (#660)", async (t) => {
  const fake = await fakeDaemon(t, { got: { ...reply(), done: true } });
  const frames: unknown[] = [];
  const box = makeBox(fake.d, {
    rooms: twoRooms(),
    view: { roomId: "r1" },
    frames,
  });
  await box.atStart();
  const blank = (line: string | undefined) => /^┃ +┃$/.test(line ?? "");
  const check = () => {
    const frame = frames.at(-1) as { render(width: number): string[] };
    const lines = frame.render(48).map(stripTerminalSequences);
    assert.match(lines[0] ?? "", /^┏/);
    assert.ok(blank(lines[1]), `top padding: ${lines.join("\n")}`);
    assert.doesNotMatch(lines[2] ?? "", /^┃ *┃$/);
    assert.match(lines.at(-1) ?? "", /^┗/);
    return lines;
  };

  // A form: list, blank line, then the key hint.
  box.addForm();
  let lines = check();
  assert.ok(blank(lines.at(-3)), lines.join("\n"));
  assert.match(lines.at(-2) ?? "", /Enter\/Space to change/);

  // A deeper picker: the same rhythm before its hint.
  pressKey(box, "\r");
  lines = check();
  assert.ok(blank(lines.at(-3)), lines.join("\n"));
  assert.match(lines.at(-2) ?? "", /type to filter/);

  // A text box with a hint: input, blank line, hint.
  type(box, "command\r");
  lines = check();
  assert.ok(blank(lines.at(-3)), lines.join("\n"));
  assert.match(lines.at(-2) ?? "", /e\.g\. pi-acp or node mock-agent\.mjs/);

  // A text box with no hint: the blank line is bottom padding.
  pressKey(box, "\x1b");
  down(box, 1);
  pressKey(box, "\r");
  lines = check();
  assert.ok(blank(lines.at(-2)), lines.join("\n"));
  assert.doesNotMatch(lines.at(-3) ?? "", /^┃ *┃$/);

  // Help has no hint: the blank row is bottom padding.
  box.hidePanel();
  box.showHelp();
  lines = check();
  assert.ok(blank(lines.at(-2)), lines.join("\n"));
  assert.doesNotMatch(lines.at(-3) ?? "", /^┃ *┃$/);

  // A folder field: input, blank line, then its hint.
  box.hidePanel();
  box.chatForm();
  down(box, 4);
  pressKey(box, "\r");
  lines = check();
  assert.ok(blank(lines.at(-3)), lines.join("\n"));
  assert.match(lines.at(-2) ?? "", /Leave empty for a scratch folder/);

  // A row that loads and an empty pick list each end with blank + hint.
  box.hidePanel();
  box.loopForm();
  down(box, 1);
  pressKey(box, "\r");
  lines = check();
  assert.ok(blank(lines.at(-3)), lines.join("\n"));
  assert.match(lines.at(-2) ?? "", /Esc back/);
  await until("no recipes", () =>
    /no recipes/.test(
      (frames.at(-1) as { render(w: number): string[] })
        .render(48)
        .map(stripTerminalSequences)
        .join("\n"),
    ),
  );
  lines = check();
  assert.ok(blank(lines.at(-3)), lines.join("\n"));
  assert.match(lines.at(-2) ?? "", /Enter\/Esc back/);
  box.hidePanel();
});

test("the question box ends with a blank row before its hint, and fits the pop-up's height (#660)", async (t) => {
  // Fix the terminal height so the box's 80% budget is known, without
  // assuming stdout is a TTY (where rows is a getter, not a setter).
  const rows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
  const setRows = (value: number) =>
    Object.defineProperty(process.stdout, "rows", {
      value,
      configurable: true,
    });
  setRows(24);
  t.after(() => {
    if (rows) Object.defineProperty(process.stdout, "rows", rows);
    else Reflect.deleteProperty(process.stdout, "rows");
  });
  const r = followed("r1", "app", ["ann"]);
  const blank = (line: string | undefined) => /^┃ +┃$/.test(line ?? "");
  const open = (q: Question, height = 24) => {
    setRows(height);
    const frames: unknown[] = [];
    const box = makeBox(NO_DAEMON_YET, {
      rooms: new Map([["r1", r]]),
      view: { roomId: "r1" },
      frames,
    });
    const queue = questionQueue<{ r: Followed; q: Question }>((roomId, id) =>
      roomId === "r1" && id === q.id ? { r, q } : undefined,
    );
    queue.add(q.id, "r1");
    const { question } = questionParts({
      d: NO_DAEMON_YET,
      fresh: async () => {},
      queue,
      editor: { getText: () => "" },
      box,
      side: { focus() {}, fill() {} } as unknown as Parameters<
        typeof questionParts
      >[0]["side"],
      setStatus() {},
      say() {},
      done: () => false,
      prefill: () => "",
    });
    question(q.id);
    return (frames.at(-1) as { render(w: number): string[] })
      .render(48)
      .map(stripTerminalSequences);
  };

  // A normal question: top padding, content, a blank row, then its hint.
  const lines = open({
    seq: 1,
    participantId: "p-ann",
    at: "now",
    type: "permission",
    id: "q1",
    title: "edit A.ts",
    kind: "edit",
    input: { path: "A.ts" },
  });
  assert.ok(blank(lines[1]), `top padding: ${lines.join("\n")}`);
  assert.ok(blank(lines.at(-3)), lines.join("\n"));
  assert.match(lines.at(-2) ?? "", /1-2 ↑↓ pick · enter answer · esc later/);
  assert.match(lines.at(-1) ?? "", /^┗/);

  // The box's 80% height budget must include the new blank row: a long
  // question otherwise draws one line too tall, and the overlay clips its
  // bottom border.
  const long = open({
    seq: 1,
    participantId: "p-ann",
    at: "now",
    type: "permission",
    id: "q2",
    title: `Ship it ${"now ".repeat(200)}`,
    kind: "execute",
    input: Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`key${i}`, "x".repeat(200)]),
    ),
  });
  assert.ok(
    long.length <= Math.floor(24 * 0.8),
    `the question box is ${long.length} lines, over the ${Math.floor(24 * 0.8)}-row overlay`,
  );
  assert.match(long.at(-1) ?? "", /^┗/);

  // A long action, nonempty input and a diff must fit short terminals too:
  // the choices, diff control and bottom border stay inside the 80% limit.
  const withDiff = {
    text: "diff --git a/A.ts b/A.ts\n--- a/A.ts\n+++ b/A.ts\n+one\n",
    files: 1,
    added: 1,
    removed: 0,
  };
  const crowded = (id: string, diff: typeof withDiff | undefined) => ({
    seq: 1,
    participantId: "p-ann",
    at: "now",
    type: "permission" as const,
    id,
    title: `Ship it ${"now ".repeat(200)}`,
    kind: "execute" as const,
    input: Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`key${i}`, "x".repeat(200)]),
    ),
    ...(diff && { diff }),
  });
  for (const height of [18, 12]) {
    const box = open(crowded(`q-diff-${height}`, withDiff), height);
    assert.ok(
      box.length <= Math.floor(height * 0.8),
      `the question box is ${box.length} lines at ${height} rows`,
    );
    assert.ok(blank(box[1]), `top padding at ${height} rows`);
    assert.match(box.at(-1) ?? "", /^┗/, `bottom border at ${height} rows`);
    const shown = box.join("\n");
    assert.match(shown, /1 deny/);
    assert.match(shown, /2 allow/);
    assert.match(shown, /3 view diff/);
    assert.match(shown, /± A\.ts/);
  }
  // The sibling without a diff also fits the compact layout at 12 rows.
  const noDiff = open(crowded("q-no-diff-12", undefined), 12);
  assert.ok(
    noDiff.length <= Math.floor(12 * 0.8),
    `the question box is ${noDiff.length} lines at 12 rows without a diff`,
  );
  assert.match(noDiff.at(-1) ?? "", /^┗/);
  assert.match(noDiff.join("\n"), /1 deny[\s\S]*2 allow/);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

const reply = (done = false): HarnessesReply => ({
  checkedAt: "now",
  done,
  harnesses: [
    {
      id: "pi",
      measured: true,
      state: "ready",
      program: "pi",
      version: "1.3.0",
      acpProgram: "pi-acp",
      acpVersion: "0.0.34",
    },
    {
      id: "claude",
      measured: true,
      state: "main_only",
      program: "claude",
      version: "2.1.307",
      acpProgram: "claude-agent-acp",
      install: "npm i -g @agentclientprotocol/claude-agent-acp@0.89.1",
    },
  ],
});

/** The same find after the fake install put claude-agent-acp in place. */
const installedReply = (): HarnessesReply => ({
  checkedAt: "now",
  done: false,
  harnesses: [
    {
      id: "claude",
      measured: true,
      state: "ready",
      program: "claude",
      version: "2.1.307",
      acpProgram: "claude-agent-acp",
      acpVersion: "0.89.1",
    },
  ],
});

const configReply: ConfigView = {
  root: "/repo",
  path: "/repo/.kapelle/config.json",
  rows: [
    {
      key: "ttlMs",
      value: 60000,
      default: 3600000,
      file: 60000,
      source: "config",
    },
  ],
};

async function fakeDaemon(
  t: TestContext,
  {
    holdGet = false,
    holdDone = false,
    holdPost = false,
    holdFind = false,
    cutFind = false,
    breakFind = false,
    foundChecking = [],
    installOutput = [],
    installFailed = [],
    holdInstall = false,
    holdConfig = false,
    got = reply(),
    found = reply(),
    installed = installedReply(),
    config = configReply,
    loops = () => ({ folders: [], recipes: [] }),
    room,
  }: {
    holdGet?: boolean;
    holdDone?: boolean;
    holdPost?: boolean;
    holdFind?: boolean;
    /** End the stream after its find line: no `done` line. */
    cutFind?: boolean;
    /** Send a line that is not JSON after the find line, then end. */
    breakFind?: boolean;
    /** Lines npm "writes" during the install. */
    installOutput?: string[];
    /** What the install answers as failed. */
    installFailed?: { id: string; command?: string; error: string }[];
    /** Ready agents the find line marks as being checked, with none of
     *  their saved check fields, as the daemon sends them. */
    foundChecking?: string[];
    holdInstall?: boolean;
    holdConfig?: boolean;
    /** What `GET /harnesses` and `POST /harnesses` (a new find) answer. */
    got?: HarnessesReply;
    found?: HarnessesReply;
    /** The find at the end of `POST /harnesses/install`. */
    installed?: HarnessesReply;
    /** What `GET /config` answers. */
    config?: ConfigView;
    /** What `GET /loops` answers for a `cwd`. */
    loops?: (cwd: string) => LoopListReply | Promise<LoopListReply>;
    /** Whose `GET /rooms/r/agents/:id` answers, for `@name /model`
     *  (M9-6). */
    room?: RoomDto;
  } = {},
) {
  const getSeen = deferred();
  const getRelease = deferred();
  const doneSeen = deferred();
  const doneRelease = deferred();
  const postRelease = deferred();
  const findRelease = deferred();
  const installSeen = deferred();
  const installRelease = deferred();
  const configSeen = deferred();
  const configRelease = deferred();
  let installBody: unknown;
  let posts = 0;
  const folderPaths: string[] = [];
  const loopPaths: string[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method === "GET" && url.pathname === "/folders") {
        // A remote daemon's folders (M11-5): none of them is on this disk.
        folderPaths.push(url.searchParams.get("path") ?? "");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            path: "/srv/kapelle-remote-only",
            folders: [".git", "alpha", "alps", "beta"],
          }),
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/loops") {
        const cwd = url.searchParams.get("cwd") ?? "";
        loopPaths.push(cwd);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(await loops(cwd)));
        return;
      }
      const agent = room?.participants.find(
        (p) => req.url === `/rooms/r/agents/${p.id}`,
      );
      if (agent && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(agent));
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/config?cwd=")) {
        configSeen.resolve();
        if (holdConfig) await configRelease.promise;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(config));
        return;
      }
      if (req.method === "GET" && req.url === "/harnesses") {
        getSeen.resolve();
        if (holdGet) await getRelease.promise;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(got));
        return;
      }
      if (req.method === "POST" && url.pathname === "/harnesses") {
        posts++;
        if (holdPost) await postRelease.promise;
        // The streamed find (#646): the find, then the end.
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const first = {
          setup: {
            ...found,
            harnesses: found.harnesses.map((h) =>
              h.state === "ready" && foundChecking.includes(h.id)
                ? {
                    id: h.id,
                    measured: h.measured,
                    state: h.state,
                    program: h.program,
                    acpProgram: h.acpProgram,
                    checking: true,
                  }
                : h,
            ),
          },
        };
        res.write(`${JSON.stringify(first)}\n`);
        if (cutFind) {
          res.end();
          return;
        }
        if (breakFind) {
          res.end("{ not json\n");
          return;
        }
        if (holdFind) await findRelease.promise;
        res.end(`${JSON.stringify({ done: true, setup: found })}\n`);
        return;
      }
      if (req.method === "POST" && req.url === "/harnesses/done") {
        doneSeen.resolve();
        if (holdDone) await doneRelease.promise;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(reply(true)));
        return;
      }
      if (req.method === "POST" && req.url === "/harnesses/install") {
        let text = "";
        for await (const chunk of req) text += chunk;
        installBody = JSON.parse(text);
        installSeen.resolve();
        if (holdInstall) await installRelease.promise;
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.write(
          `${JSON.stringify({ id: "claude", command: "npm i -g x@1" })}\n`,
        );
        for (const output of installOutput) {
          res.write(`${JSON.stringify({ id: "claude", output })}\n`);
        }
        res.end(
          `${JSON.stringify({ failed: installFailed, setup: installed })}\n`,
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "no_route", message: "no" } }));
    })();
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
    token: "test",
    fromClient: false,
  };
  return {
    d,
    getSeen,
    getRelease,
    doneSeen,
    doneRelease,
    postRelease,
    findRelease,
    installSeen,
    installRelease,
    configSeen,
    configRelease,
    installBody: () => installBody,
    posts: () => posts,
    folderPaths,
    loopPaths,
  };
}

function makeBox(
  d: DaemonAddress,
  {
    onSay,
    onStatus,
    rooms = new Map(),
    view = { roomId: "r" },
    open = () => {},
    run = async () => true,
    frames,
    onRender,
  }: {
    onSay?: (text: string) => void;
    onStatus?: () => void;
    rooms?: ReadonlyMap<string, Followed>;
    view?: { roomId: string; participantId?: string };
    open?: (next: { roomId: string; participantId?: string }) => void;
    run?: (c: RouteCommand) => Promise<boolean>;
    /** Receives each overlay component when a pop-up first opens. */
    frames?: unknown[];
    onRender?: () => void;
  } = {},
) {
  return panelParts({
    d,
    fresh: async () => {},
    tui: {
      showOverlay: (component: unknown) => {
        frames?.push(component);
        return { hide() {} };
      },
      setFocus() {},
      requestRender() {
        onRender?.();
      },
    },
    editor: {},
    queue: {
      asking: false,
      show() {},
      away: () => false,
      open: () => [],
    },
    rooms,
    view: () => view,
    gutter: () => 32,
    say: onSay ?? (() => {}),
    setStatus: onStatus ?? (() => {}),
    offer() {},
    question() {},
    changes() {},
    forward() {},
    open,
    run,
    end() {},
    left: () => "",
  } as unknown as Parameters<typeof panelParts>[0]);
}

test("a late config read does not replace a newer pop-up (M10-5)", async (t) => {
  const fake = await fakeDaemon(t, { holdConfig: true });
  const box = makeBox(fake.d);
  const opening = box.configForm();
  await fake.configSeen.promise;

  box.showPanel("replacement", {
    render: () => ["replacement"],
    invalidate() {},
  });
  fake.configRelease.resolve();
  await opening;

  assert.equal(box.panel?.title, "replacement");
});

test("startup still opens setup when the person has not touched it", async (t) => {
  const fake = await fakeDaemon(t);
  const box = makeBox(fake.d);
  await box.atStart();
  assert.equal(box.panel?.title, "agents");
  assert.equal(fake.posts(), 1);
});

test("a late startup reply does not reopen setup after a manual close", async (t) => {
  const fake = await fakeDaemon(t, { holdGet: true });
  const box = makeBox(fake.d);
  const starting = box.atStart();
  await fake.getSeen.promise;

  // The person opens /setup while the startup GET is pending, then closes it.
  await box.showSetup();
  assert.equal(box.panel?.title, "agents");
  box.hidePanel();
  assert.equal(box.panel, undefined);

  fake.getRelease.resolve();
  await starting;
  assert.equal(
    box.panel,
    undefined,
    "the late startup GET must not reopen setup after the person closed it",
  );
  assert.equal(fake.posts(), 1);
});

test("a stale done reply does not close a newer setup panel", async (t) => {
  const fake = await fakeDaemon(t, { holdDone: true });
  const box = makeBox(fake.d);
  await box.showSetup();
  assert.equal(box.panel?.title, "agents");

  const finishing = box.setupDone();
  await fake.doneSeen.promise;
  box.hidePanel();

  await box.showSetup();
  const newer = box.panel?.body;
  assert.ok(newer, "a newer setup panel is open");

  fake.doneRelease.resolve();
  await finishing;
  assert.equal(
    box.panel?.body,
    newer,
    "the earlier markDone answer must not close the newer setup panel",
  );

  // A direct /setup done still closes the current setup panel.
  await box.setupDone();
  assert.equal(box.panel, undefined);

  // A different panel with the same title is not a setup panel.
  const unrelated = { render: () => [], invalidate() {} };
  box.showPanel("agents", unrelated);
  const shown = box.panel;
  assert.ok(shown, "an unrelated panel titled agents is open");
  await box.setupDone();
  assert.equal(
    box.panel,
    shown,
    "an unrelated panel titled agents must not be closed",
  );
});

test("the start draws the reply it holds while the daemon finds again", async (t) => {
  const fake = await fakeDaemon(t, { holdPost: true });
  const box = makeBox(fake.d);
  const starting = box.atStart();
  // The GET's list shows at once, not "looking for agents…".
  for (let i = 0; i < 100 && fake.posts() === 0; i++) {
    await new Promise((ok) => setTimeout(ok, 10));
  }
  assert.equal(fake.posts(), 1);
  const lines = box.panel?.body.render(80).join("\n") ?? "";
  assert.match(lines, /pi\s+✓\s+pi-acp ✓/);
  // Three blank columns on each side.
  assert.match(stripTerminalSequences(lines), /^ {3}harness\b/m);
  assert.doesNotMatch(lines, /looking for agents/);
  fake.postRelease.resolve();
  await starting;
  assert.equal(box.panel?.title, "agents");
});

test("the setup table keeps its header and legend, and wraps an install command under its start", async (t) => {
  const fake = await fakeDaemon(t);
  const box = makeBox(fake.d);
  await box.showSetup();
  const lines = (box.panel?.body.render(42) ?? []).map(stripTerminalSequences);
  const shown = lines.join("\n");
  // The header and legend wrap rather than go away.
  for (const text of [
    "harness",
    "acp wrapper",
    "login",
    "checking",
    "logged in",
    "check failed",
  ]) {
    assert.ok(shown.includes(text), `${text} is missing:\n${shown}`);
  }
  // A wrapped install command continues under the command, not two columns
  // past it.
  const start = lines.findIndex((l) => l.includes("[ ] npm i -g"));
  assert.ok(start >= 0, shown);
  const column = lines[start]?.indexOf("npm") ?? -1;
  assert.equal(lines[start]?.slice(0, column), " › [ ] ");
  const continued = lines
    .slice(start + 1)
    .find((l) => l.includes("@agentclientprotocol"));
  assert.ok(continued, shown);
  assert.equal(continued.indexOf("@agentclientprotocol"), column, shown);
});

test("the setup spinner redraw timer draws an open pop-up, and stops when it closes", async (t) => {
  const fake = await fakeDaemon(t, { holdFind: true, foundChecking: ["pi"] });
  let renders = 0;
  const box = makeBox(fake.d, { onRender: () => renders++ });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const opening = box.showSetup();
  // pi's row spinner, not the legend's glyph: one line's own cell.
  await until("pi's row to show the spinner", () =>
    /^ {3}pi\s+✓\s+pi-acp ✓\s+[◐◓◑◒]$/m.test(
      stripTerminalSequences(box.panel?.body.render(80).join("\n") ?? ""),
    ),
  );
  const open = renders;
  t.mock.timers.tick(1000);
  assert.ok(renders > open, "an open pop-up is redrawn by a tick");
  box.hidePanel();
  const atClose = renders;
  t.mock.timers.tick(1000);
  assert.equal(renders, atClose, "a closed setup panel is not redrawn");
  fake.findRelease.resolve();
  await opening;
});

test("a find stream that ends early keeps its rows, clears the checking marks and leaves the models alone (#646)", async (t) => {
  const withModels = (id: string): HarnessesReply["harnesses"][number] => ({
    id: "pi",
    measured: true,
    state: "ready",
    program: "pi",
    acpProgram: "pi-acp",
    models: [{ id, name: id }],
  });
  const claudeMain = reply().harnesses[1];
  assert.ok(claudeMain);
  const fake = await fakeDaemon(t, {
    got: { ...reply(true), harnesses: [withModels("m-start"), claudeMain] },
    found: { ...reply(true), harnesses: [withModels("m-found"), claudeMain] },
    foundChecking: ["pi"],
    cutFind: true,
  });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  /** The add form's model row once `agent` is the harness. Closes it. */
  const modelPicks = (agent: string) => {
    box.addForm();
    box.panel?.body.handleInput?.("\r");
    type(box, `${agent}\r`);
    for (let i = 0; i < 4; i++) box.panel?.body.handleInput?.("\x1b[B");
    box.panel?.body.handleInput?.("\r");
    const rows = shownOf(box);
    box.hidePanel();
    return rows;
  };
  await box.atStart();
  assert.match(modelPicks("pi"), /m-start/);

  await box.showSetup();
  // The stream ended without its done line. pi is still on screen, and no
  // longer marked as being checked.
  const shown = stripTerminalSequences(
    box.panel?.body.render(80).join("\n") ?? "",
  );
  assert.match(shown, /^ {3}pi\s+✓\s+pi-acp ✓$/m);
  assert.doesNotMatch(shown, /^ {3}pi.*[◐◓◑◒]/m);
  // A find that never finished is not learned: the forms keep the models
  // the start knew.
  const after = modelPicks("pi");
  assert.match(after, /m-start/);
  assert.doesNotMatch(after, /m-found/);
});

test("a tall setup table keeps its header, legend and key hint in the pop-up, with the selected command in view (#646)", async (t) => {
  // Eight agents that each need a login line, then two with a command: far
  // more lines than a 24-row terminal's pop-up has.
  const many: HarnessesReply = {
    checkedAt: "now",
    done: false,
    harnesses: [
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `agent-${i}`,
        measured: true,
        state: "ready" as const,
        program: `agent-${i}`,
        acpProgram: `agent-${i}-acp`,
        login: "logged_out" as const,
        loginHint: `agent-${i} login`,
      })),
      {
        id: "claude",
        measured: true,
        state: "main_only" as const,
        program: "claude",
        acpProgram: "claude-agent-acp",
        install: "npm i -g @agentclientprotocol/claude-agent-acp@0.89.1",
      },
      {
        id: "codex",
        measured: true,
        state: "main_only" as const,
        program: "codex",
        acpProgram: "codex-acp",
        install: "npm i -g @agentclientprotocol/codex-acp@2.2.2",
      },
    ],
  };
  const fake = await fakeDaemon(t, { got: many, found: many });
  const frames: unknown[] = [];
  const box = makeBox(fake.d, { frames });
  await box.showSetup();
  const frame = frames.at(-1) as { render(width: number): string[] };
  const lines = frame.render(80).map(stripTerminalSequences);
  // pi-tui keeps the first 80% of a pop-up's lines (19 of 24 rows here), so
  // anything under that line count is what the person never sees.
  assert.ok(
    lines.length <= Math.floor((24 * 80) / 100),
    `${lines.length} lines:\n${lines.join("\n")}`,
  );
  const shown = lines.join("\n");
  assert.match(shown, /harness\s+installed\s+acp wrapper/);
  assert.match(shown, /◐ checking/);
  assert.match(shown, /Space check · Enter done · Esc later/);
  // The cursor's own command stays in view.
  assert.match(
    shown,
    /› \[ \] npm i -g @agentclientprotocol\/claude-agent-acp/,
  );
});

test("a find read that breaks keeps the rows, clears the checking marks and says so (#646)", async (t) => {
  const withModels = (id: string): HarnessesReply["harnesses"][number] => ({
    id: "pi",
    measured: true,
    state: "ready",
    program: "pi",
    acpProgram: "pi-acp",
    models: [{ id, name: id }],
  });
  const claudeMain = reply().harnesses[1];
  assert.ok(claudeMain);
  const fake = await fakeDaemon(t, {
    got: { ...reply(true), harnesses: [withModels("m-start"), claudeMain] },
    found: { ...reply(true), harnesses: [withModels("m-found"), claudeMain] },
    foundChecking: ["pi"],
    breakFind: true,
  });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  const modelPicks = (agent: string) => {
    box.addForm();
    box.panel?.body.handleInput?.("\r");
    type(box, `${agent}\r`);
    for (let i = 0; i < 4; i++) box.panel?.body.handleInput?.("\x1b[B");
    box.panel?.body.handleInput?.("\r");
    const rows = shownOf(box);
    box.hidePanel();
    return rows;
  };
  await box.atStart();
  assert.match(modelPicks("pi"), /m-start/);

  await box.showSetup();
  // The read broke after the find line. pi stays, no longer marked as being
  // checked, and the break is said.
  const shown = stripTerminalSequences(
    box.panel?.body.render(80).join("\n") ?? "",
  );
  assert.match(shown, /^ {3}pi\s+✓\s+pi-acp ✓$/m);
  assert.doesNotMatch(shown, /^ {3}pi.*[◐◓◑◒]/m);
  assert.match(box.panel?.error ?? "", /find reply broke/);
  // A find that never finished is not learned.
  const after = modelPicks("pi");
  assert.match(after, /m-start/);
  assert.doesNotMatch(after, /m-found/);
});

test("a failed install's output never pushes the legend and key hint off a short pop-up (#646)", async (t) => {
  const rows = process.stdout.rows;
  Object.defineProperty(process.stdout, "rows", {
    value: 20,
    configurable: true,
  });
  t.after(() => {
    if (rows === undefined) {
      delete (process.stdout as { rows?: number }).rows;
    } else {
      Object.defineProperty(process.stdout, "rows", {
        value: rows,
        configurable: true,
      });
    }
  });
  const fake = await fakeDaemon(t, {
    installOutput: Array.from({ length: 9 }, (_, i) => `npm line ${i}`),
    installFailed: [
      {
        id: "claude",
        command: "npm i -g x@1",
        error: "npm exited with code 243",
      },
    ],
  });
  const frames: unknown[] = [];
  const box = makeBox(fake.d, { frames });
  await box.showSetup();
  box.panel?.body.handleInput?.(" ");
  box.panel?.body.handleInput?.("\r");
  await until("the install's result", () =>
    /Run it yourself/.test(shownOf(box)),
  );
  const frame = frames.at(-1) as { render(width: number): string[] };
  const lines = frame.render(80).map(stripTerminalSequences);
  assert.ok(
    lines.length <= Math.floor((20 * 80) / 100),
    `${lines.length} lines:\n${lines.join("\n")}`,
  );
  const shown = lines.join("\n");
  // The result and its command stay; the legend and the key hint stay.
  assert.match(shown, /Run it yourself/);
  assert.match(shown, /npm i -g x@1/);
  assert.match(shown, /◐ checking/);
  assert.match(shown, /Esc later/);
});

test("an install that ends after Esc says so on the status line", async (t) => {
  const fake = await fakeDaemon(t, { holdInstall: true });
  const said: string[] = [];
  let statusCalls = 0;
  const box = makeBox(fake.d, {
    onSay: (text) => said.push(text),
    onStatus: () => {
      statusCalls++;
    },
  });
  await box.showSetup();
  const list = box.panel?.body;
  assert.ok(list, "the setup list is open");
  // The box is on the install command, hung in the padding.
  const shown = () => stripTerminalSequences(list.render(80).join("\n"));
  assert.match(shown(), /^ › \[ \] npm i -g/m);
  list.handleInput?.(" ");
  assert.match(shown(), /^ › \[x\] npm i -g/m);
  list.handleInput?.("\r");
  await fake.installSeen.promise;
  assert.deepEqual(fake.installBody(), { ids: ["claude"] });

  // The person hides the output; npm goes on, and the result must reach the
  // status line, not only a `say` the next status refresh may drop.
  box.hidePanel();
  const atHide = statusCalls;
  fake.installRelease.resolve();
  await until("the install's result", () =>
    said.some((s) => s.includes("setup: installed claude")),
  );
  assert.ok(
    statusCalls > atHide,
    "the status line is told the install ended after the panel is gone",
  );
});

test("the start does not open setup over a busy side view", async (t) => {
  const fake = await fakeDaemon(t);
  const box = makeBox(fake.d);
  await box.atStart(() => true);
  assert.equal(box.panel, undefined);
  assert.equal(fake.posts(), 0);
});

/** A followed room `id`, titled `title`, whose roster is these names, each
 *  id `p-<name>`. */
const followed = (
  id: string,
  title: string,
  names: string[],
  cwd = `/w/${id}`,
): Followed => {
  const state: RoomState = newRoomState();
  for (const name of names) {
    state.participants.set(`p-${name}`, {
      id: `p-${name}`,
      name,
      harness: "mock",
      mode: "safe",
      status: "idle",
      removed: false,
      turns: [],
      queue: [],
      unread: 0,
    });
  }
  return { entry: { id, title, cwd }, state } as unknown as Followed;
};
const NO_DAEMON_YET: DaemonAddress = {
  port: 0,
  token: "test",
  fromClient: false,
};
const twoRooms = () =>
  new Map([
    ["r1", followed("r1", "app", ["ann", "bob"])],
    ["r2", followed("r2", "docs", ["cid"])],
  ]);
/** The open pop-up's lines, without their SGR codes. */
const shownOf = (box: ReturnType<typeof makeBox>) =>
  stripTerminalSequences(box.panel?.body.render(70).join("\n") ?? "");
const type = (box: ReturnType<typeof makeBox>, keys: string) => {
  for (const k of keys) box.panel?.body.handleInput?.(k);
};
const pressKey = (box: ReturnType<typeof makeBox>, key: string) =>
  box.panel?.body.handleInput?.(key);
const down = (box: ReturnType<typeof makeBox>, count: number) => {
  for (let i = 0; i < count; i++) pressKey(box, "\x1b[B");
};
/** An add form over a room at `roomCwd`, collecting each command it runs. */
const addBox = (roomCwd: string, ran: RouteCommand[]) =>
  makeBox(NO_DAEMON_YET, {
    rooms: new Map([["r1", followed("r1", "app", [], roomCwd)]]),
    view: { roomId: "r1" },
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
const lastAdd = (ran: RouteCommand[]) => {
  const c = ran.at(-1);
  assert.ok(c && c.verb === "add");
  return c.agent;
};
const folderRow = (box: ReturnType<typeof makeBox>) =>
  shownOf(box)
    .split("\n")
    .find((line) => line.includes("folder"));
/** Assert that `command` is on `label`'s row, after a gap of spaces. */
const assertCommandRight = (rows: string, label: string, command: string) => {
  const labelAt = rows.indexOf(label);
  assert.notEqual(labelAt, -1, `${label} is shown`);
  const commandAt = rows.indexOf(command, labelAt + label.length);
  assert.notEqual(commandAt, -1, `${label} shows ${command}`);
  assert.match(rows.slice(labelAt + label.length, commandAt), /^ +$/, label);
};

test("each menu row shows its slash command on the right (M7-5)", () => {
  const room = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1" },
  });
  room.menu();
  const roomRows = shownOf(room);
  for (const [label, command] of [
    ["add agent …", "/add"],
    ["rename room …", "/title"],
    ["new room …", "/new"],
    ["new chat …", "/chat"],
    ["loop …", "/loop"],
    ["dismiss room", "/dismiss"],
    ["delete room …", "/delete"],
  ]) {
    assertCommandRight(roomRows, label, command);
  }

  // The loop and chat rows make the room menu taller than its viewport.
  type(room, "help");
  assert.match(shownOf(room), /→ help +\/help/);
  type(room, "\x15leave");
  assert.match(shownOf(room), /→ leave +\/leave/);
  type(room, "\x15config");
  assert.match(shownOf(room), /→ config … +\/config/);
  type(room, "\x15loop\r");
  assert.equal(room.panel?.title, "loop", "the menu opens the loop form");

  const thread = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1", participantId: "p-ann" },
  });
  thread.menu();
  const agentRows = shownOf(thread);
  for (const [label, command] of [
    ["cancel turn", "/cancel"],
    ["mode · safe", "/mode"],
    ["model …", "/model"],
    ["role · none", "/role"],
    ["rename …", "/rename"],
    ["view changes", "/diff"],
    ["fast-forward from …", "/ff"],
    ["remove ann", "/remove"],
  ]) {
    assertCommandRight(agentRows, label, command);
  }
});

test("a chat's menu says /remove removes the chat, and has no room rows (M11-15)", () => {
  const ann = followed("chat-a", "", ["ann"]);
  const chat = {
    chat: { id: "chat-a", agent: { id: "p-ann", name: "ann" } },
    state: ann.state,
  } as unknown as Followed;
  const box = makeBox(NO_DAEMON_YET, {
    rooms: new Map([["chat-a", chat]]),
    view: { roomId: "chat-a", participantId: "p-ann" },
  });
  box.menu();
  const rows = shownOf(box);
  assertCommandRight(rows, "remove chat", "/remove");
  assert.doesNotMatch(rows, /remove ann|role ·|fast-forward/);
  type(box, "config");
  assert.doesNotMatch(shownOf(box), /config …/);
});

test("typed letters narrow the menu, Backspace widens it, and Enter runs the top row (M7-5)", () => {
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1", participantId: "p-ann" },
  });
  box.menu();
  const all = shownOf(box);
  assert.match(all, /cancel turn/);
  type(box, "ff");
  const narrowed = shownOf(box);
  assert.match(narrowed, /> ff/);
  assert.match(narrowed, /fast-forward from …/);
  assert.doesNotMatch(narrowed, /cancel turn|remove ann|leave/);
  type(box, "\x7f\x7f");
  assert.equal(shownOf(box), all);
  type(box, "/ff");
  const byCommand = shownOf(box);
  assert.match(byCommand, /fast-forward from …/);
  assert.doesNotMatch(byCommand, /cancel turn|remove ann|leave/);
  type(box, "\r");
  assert.equal(box.panel?.title, "fast-forward ann from");
});

test("a slash-only query searches commands, and Enter runs the best row (M7-5)", () => {
  const ran: RouteCommand[] = [];
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1", participantId: "p-ann" },
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  box.menu();
  // Move off the top, so Enter can only pass when the filter selects its
  // best row afresh.
  for (let i = 0; i < 5; i++) box.panel?.body.handleInput?.("\x1b[B");
  type(box, "/di");
  const narrowed = shownOf(box);
  // `view changes` holds `diff` only in its right-hand slash command.
  assert.match(narrowed, /view changes +\/diff/);
  assert.match(narrowed, /→ dismiss room +\/dismiss/);
  type(box, "\r");
  assert.deepEqual(ran, [{ verb: "dismiss" }]);
});

test("Esc first clears the filter, then goes back (M7-5)", () => {
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1" },
  });
  box.menu();
  const all = shownOf(box);
  type(box, "zzz");
  assert.notEqual(shownOf(box), all);
  type(box, "\x1b");
  assert.equal(box.panel?.title, "app", "the menu stays open");
  assert.equal(shownOf(box), all);
  type(box, "\x1b");
  assert.equal(box.panel, undefined);
});

test("the menu has an open row for each room and agent but the open view, and it opens that view (M7-5)", () => {
  const opened: unknown[] = [];
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1", participantId: "p-ann" },
    open: (next) => opened.push(next),
  });
  box.menu();
  // The menu is longer than the box: the filter brings the rows in view.
  type(box, "open");
  const shown = shownOf(box);
  assert.match(shown, /open app\b/);
  assert.match(shown, /open @bob +app/);
  assert.match(shown, /open docs\b/);
  assert.match(shown, /open @cid +docs/);
  assert.doesNotMatch(shown, /open @ann/, "the open view is left out");
  type(box, " cid\r");
  assert.deepEqual(opened, [{ roomId: "r2", participantId: "p-cid" }]);
});

test("every pick list in a form filters: the role list narrows (M7-5)", () => {
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1" },
  });
  box.addForm();
  const form = box.panel?.body;
  assert.ok(form, "the add form is open");
  for (let i = 0; i < 2; i++) form.handleInput?.("\x1b[B");
  form.handleInput?.("\r");
  assert.match(shownOf(box), /none/);
  assert.match(shownOf(box), /reviewer/);
  type(box, "dev");
  const narrowed = shownOf(box);
  assert.match(narrowed, /developer/);
  assert.doesNotMatch(narrowed, /orchestrator|tester|architect|reviewer/);
  type(box, "\r");
  assert.match(shownOf(box), /role\s+developer/);
});

test("/chat keeps the folder row as – and hints at a scratch folder while empty (#650)", () => {
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1" },
  });
  box.chatForm();
  assert.match(shownOf(box), /folder\s+–/);
  down(box, 4);
  pressKey(box, "\r");
  assert.equal(box.panel?.title, "new chat › folder");
  assert.match(shownOf(box), /Leave empty for a scratch folder/);
  type(box, " ");
  assert.match(shownOf(box), /Leave empty for a scratch folder/);
  type(box, "x");
  assert.doesNotMatch(shownOf(box), /Leave empty for a scratch folder/);
  type(box, "\x15");
  assert.match(shownOf(box), /Leave empty for a scratch folder/);
});

test("/add shows the room's folder, hints when cleared, and restores it (#650)", () => {
  const roomCwd = resolve("/w/room");
  const box = addBox(roomCwd, []);

  box.addForm();
  assert.ok(folderRow(box)?.includes(roomCwd));
  down(box, 6);
  pressKey(box, "\r");
  assert.equal(box.panel?.title, "add agent › folder");
  assert.ok(shownOf(box).includes(roomCwd));
  assert.doesNotMatch(shownOf(box), /Empty = room's folder/);
  type(box, "\x15");
  assert.match(shownOf(box), /Empty = room's folder/);
  pressKey(box, "\r");
  assert.ok(folderRow(box)?.includes(roomCwd));
  assert.doesNotMatch(shownOf(box), /Empty = room's folder/);
  pressKey(box, "\r");
  assert.equal(box.panel?.title, "add agent › folder");
  assert.ok(shownOf(box).includes(roomCwd));
  assert.doesNotMatch(shownOf(box), /Empty = room's folder/);
});

test("/add omits cwd when the folder is untouched (#650)", () => {
  const ran: RouteCommand[] = [];
  const box = addBox(resolve("/w/room"), ran);
  box.addForm();
  down(box, 7);
  pressKey(box, "\r");
  assert.equal(lastAdd(ran).cwd, undefined);
});

test("/add omits cwd when the cleared folder is left with Enter (#650)", () => {
  const ran: RouteCommand[] = [];
  const box = addBox(resolve("/w/room"), ran);
  box.addForm();
  down(box, 6);
  pressKey(box, "\r");
  type(box, "\x15\r");
  down(box, 1);
  pressKey(box, "\r");
  assert.equal(lastAdd(ran).cwd, undefined);
});

test("/add omits cwd when the folder is changed back to the room's (#650)", () => {
  const roomCwd = resolve("/w/room");
  const otherCwd = resolve("/w/other");
  const ran: RouteCommand[] = [];
  const box = addBox(roomCwd, ran);
  box.addForm();
  down(box, 6);
  pressKey(box, "\r");
  type(box, `\x15${otherCwd}\r`);
  pressKey(box, "\r");
  // A trailing slash: the check compares resolved folders, not typed text.
  type(box, `\x15${roomCwd}/\r`);
  down(box, 1);
  pressKey(box, "\r");
  assert.equal(lastAdd(ran).cwd, undefined);
});

test("/add sends a different folder as cwd (#650)", () => {
  const otherCwd = resolve("/w/other");
  const ran: RouteCommand[] = [];
  const box = addBox(resolve("/w/room"), ran);
  box.addForm();
  down(box, 6);
  pressKey(box, "\r");
  type(box, `\x15${otherCwd}\r`);
  assert.ok(folderRow(box)?.includes(otherCwd));
  down(box, 1);
  pressKey(box, "\r");
  assert.equal(lastAdd(ran).cwd, otherCwd);
});

test("command rows keep their slash command at the default 80-column panel width (M7-5)", () => {
  const rooms = new Map([
    ["r1", followed("r1", "app", ["ann"])],
    ["r2", followed("r2", "a room title long enough to fill the label", [])],
  ]);
  const box = makeBox(NO_DAEMON_YET, {
    rooms,
    view: { roomId: "r1" },
  });
  box.menu();
  // At 80 columns with the sidebar shown, the pop-up is 44 wide and its
  // body gets 40; the menu is what the person sees at the default size.
  const shown = stripTerminalSequences(
    box.panel?.body.render(40).join("\n") ?? "",
  );
  // Anchored: the whole row is the label, the command and padding, so a
  // crop that cut the command or added a stray `…` fails here.
  assert.match(shown, /^ {2}new room … +\/new *$/m);
  assert.match(shown, /^ {2}help +\/help *$/m);

  // A label cut to fit says so: a long name must not read as another name.
  const thread = makeBox(NO_DAEMON_YET, {
    rooms: new Map([["r1", followed("r1", "app", ["reviewer-backend"])]]),
    view: { roomId: "r1", participantId: "p-reviewer-backend" },
  });
  thread.menu();
  const cut = stripTerminalSequences(
    thread.panel?.body.render(40).join("\n") ?? "",
  );
  assert.match(cut, /remove reviewer-bac… +\/remove/);
  assert.match(cut, /cancel turn +\/cancel/);
});

test("clearing the filter puts the cursor back on the current value (M7-5)", () => {
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1", participantId: "p-ann" },
  });
  box.menu();
  type(box, "/mode\r");
  assert.equal(box.panel?.title, "ann · mode");
  assert.match(shownOf(box), /→ safe/);
  type(box, "a\x7f");
  assert.match(shownOf(box), /→ safe/, "Backspace to empty");
  type(box, "a\x1b");
  assert.equal(box.panel?.title, "ann · mode", "Esc clears, the list stays");
  assert.match(shownOf(box), /→ safe/, "Esc to empty");
});

test("Enter on a filter that matches nothing runs nothing and keeps the box (M7-5)", () => {
  const ran: RouteCommand[] = [];
  const opened: unknown[] = [];
  const box = makeBox(NO_DAEMON_YET, {
    rooms: twoRooms(),
    view: { roomId: "r1" },
    open: (next) => opened.push(next),
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  box.menu();
  type(box, "zzz");
  assert.match(shownOf(box), /No matching/);
  type(box, "\r");
  assert.equal(box.panel?.title, "app");
  assert.deepEqual(ran, []);
  assert.deepEqual(opened, []);
});

/** Room `r` with ann on `model`, her live list `models`. */
const annRoom = (
  models: ParticipantDto["models"],
  model?: string,
): RoomDto => ({
  id: "r",
  cwd: "/w",
  createdAt: "now",
  updatedAt: "now",
  status: "active",
  seq: 0,
  participants: [
    {
      id: "p-ann",
      name: "ann",
      harness: "mock-agent",
      mode: "auto",
      settings: { allowReadOutsideRoot: false },
      worktree: "/w",
      sessionId: "s",
      status: "idle",
      notices: [],
      ...(model && { model }),
      ...(models && { models }),
    },
  ],
});

test("@name /model lists the live models on the one in use, and a pick sends it (M9-6)", async (t) => {
  const fake = await fakeDaemon(t, {
    room: annRoom(
      [
        { id: "mock/fast", name: "Fast" },
        { id: "mock/smart", name: "Smart" },
      ],
      "mock/fast",
    ),
  });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.pickModel({ id: "p-ann", name: "ann" });
  assert.equal(box.panel?.title, "ann · model");
  const shown = shownOf(box);
  assert.match(shown, /→ mock\/fast/, "the cursor on the model in use");
  assert.match(shown, /mock\/smart/);
  assert.match(shown, /other model…/);
  type(box, "smart\r");
  assert.deepEqual(ran, [
    {
      verb: "patch",
      id: "p-ann",
      name: "ann",
      change: { model: "mock/smart" },
    },
  ]);
});

test("@name /model types an id when the list has none, or after other model… (M9-6)", async (t) => {
  for (const models of [undefined, [{ id: "a/b", name: "B" }]]) {
    const fake = await fakeDaemon(t, { room: annRoom(models) });
    const ran: RouteCommand[] = [];
    const box = makeBox(fake.d, {
      run: async (c) => {
        ran.push(c);
        return true;
      },
    });
    await box.pickModel({ id: "p-ann", name: "ann" });
    if (models) type(box, "other\r");
    assert.equal(box.panel?.title, "ann · model");
    type(box, " x/y \r");
    assert.deepEqual(
      ran.map((c) => c.verb === "patch" && c.change),
      [{ model: "x/y" }],
    );
  }
});

test("Enter on an empty model id goes back like Esc, and posts nothing (M9-6, #398 review)", async (t) => {
  const fake = await fakeDaemon(t, {
    room: annRoom([{ id: "a/b", name: "B" }], "a/b"),
  });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.pickModel({ id: "p-ann", name: "ann" });
  type(box, "other\r");
  assert.equal(box.panel?.title, "ann · model");
  type(box, "  \r");
  assert.deepEqual(ran, []);
  assert.equal(box.panel, undefined, "closed, as Esc closes it");
});

test("@name /level lists the model's levels on the one in use, and a pick sends it; none says why (M9-9)", async (t) => {
  const room = annRoom(undefined, "mock/fast");
  const ann = room.participants[0] as ParticipantDto;
  ann.thoughtLevel = "high";
  ann.thoughtLevels = [
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ];
  const fake = await fakeDaemon(t, { room });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.pickLevel({ id: "p-ann", name: "ann" });
  assert.equal(box.panel?.title, "ann · thinking level");
  const shown = shownOf(box);
  assert.match(shown, /→ high/, "the cursor on the level in use");
  assert.match(shown, /low/);
  // No other… row: the daemon refuses a level the list does not hold.
  assert.doesNotMatch(shown, /other/);
  type(box, "low\r");
  assert.deepEqual(ran, [
    {
      verb: "patch",
      id: "p-ann",
      name: "ann",
      change: { thoughtLevel: "low" },
    },
  ]);

  const plain = await fakeDaemon(t, { room: annRoom(undefined, "m/plain") });
  const said: string[] = [];
  const none = makeBox(plain.d, { onSay: (text) => said.push(text) });
  await none.pickLevel({ id: "p-ann", name: "ann" });
  assert.equal(none.panel, undefined);
  assert.deepEqual(said, ['ann has no thinking level on the model "m/plain"']);
});

/** The harness row's pick list in `form` (the add or new form), one name
 *  per row, after `down` presses to reach it. Closes the form. */
const harnessPicks = (
  box: ReturnType<typeof makeBox>,
  form: () => void,
  down: number,
) => {
  form();
  for (let i = 0; i < down; i++) box.panel?.body.handleInput?.("\x1b[B");
  box.panel?.body.handleInput?.("\r");
  const rows = shownOf(box);
  box.hidePanel();
  return rows;
};

test("both forms offer only the measured agents found ready, then command… (#367)", async (t) => {
  const fake = await fakeDaemon(t, {
    got: {
      checkedAt: "now",
      done: true,
      harnesses: [
        { id: "pi", measured: true, state: "ready" },
        { id: "claude", measured: true, state: "main_only" },
        { id: "codex", measured: true, state: "not_installed" },
        { id: "kimi", measured: true },
        { id: "lab", measured: false, state: "ready" },
      ],
    },
  });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  await box.atStart();
  for (const rows of [
    harnessPicks(box, () => box.addForm(), 0),
    harnessPicks(box, () => box.newForm(), 2),
  ]) {
    assert.match(rows, /–[\s\S]*pi[\s\S]*command…/);
    assert.doesNotMatch(rows, /claude|codex|kimi|lab/);
  }
});

test("both forms still offer command… when no harness is ready (#367)", async (t) => {
  const noneReady: HarnessesReply = {
    checkedAt: "now",
    done: true,
    harnesses: [
      { id: "claude", measured: true, state: "main_only" },
      { id: "codex", measured: true, state: "not_installed" },
      { id: "old", measured: true },
    ],
  };
  const fake = await fakeDaemon(t, { got: noneReady, found: noneReady });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  await box.atStart();
  for (const rows of [
    harnessPicks(box, () => box.addForm(), 0),
    harnessPicks(box, () => box.newForm(), 2),
  ]) {
    assert.match(rows, /–[\s\S]*command…/);
    assert.doesNotMatch(rows, /claude|codex|old/);
  }
});

test("a new find and an install refresh the harness row, with no restart (#367)", async (t) => {
  const piReady = reply();
  const fake = await fakeDaemon(t, {
    got: { ...piReady, done: true },
    found: {
      ...piReady,
      harnesses: [
        ...piReady.harnesses,
        { id: "kimi", measured: true, state: "ready" },
      ],
    },
  });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  const picks = () => harnessPicks(box, () => box.addForm(), 0);
  await box.atStart();
  assert.doesNotMatch(picks(), /kimi|claude/);

  // /setup finds again: kimi is ready now.
  await box.showSetup();
  assert.match(picks(), /kimi/);

  // The setup button installs claude; the install's find has it ready.
  await box.showSetup();
  box.panel?.body.handleInput?.(" ");
  box.panel?.body.handleInput?.("\r");
  await until("the install's find", () =>
    /claude\s+✓\s+claude-agent-acp ✓/.test(shownOf(box)),
  );
  // The fake's install find lists claude alone, so pi and kimi go: each
  // reply replaces the row, and is never merged with the one before.
  const rows = picks();
  assert.match(rows, /claude/);
  assert.doesNotMatch(rows, /kimi|pi\b/);
});

test("a new find and an install refresh the model row too (#367)", async (t) => {
  const withModels = (id: string): HarnessesReply["harnesses"][number] => ({
    id: "pi",
    measured: true,
    state: "ready",
    models: [{ id, name: id }],
  });
  const claudeMain = reply().harnesses[1];
  assert.ok(claudeMain);
  const fake = await fakeDaemon(t, {
    got: { ...reply(true), harnesses: [withModels("m-start"), claudeMain] },
    found: { ...reply(true), harnesses: [withModels("m-found"), claudeMain] },
    installed: {
      ...installedReply(),
      harnesses: installedReply().harnesses.map((h) => ({
        ...h,
        models: [{ id: "m-installed", name: "Installed" }],
      })),
    },
  });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  /** The add form's model row once `agent` is the harness. Closes it. */
  const modelPicks = (agent: string) => {
    box.addForm();
    box.panel?.body.handleInput?.("\r");
    type(box, `${agent}\r`);
    for (let i = 0; i < 4; i++) box.panel?.body.handleInput?.("\x1b[B");
    box.panel?.body.handleInput?.("\r");
    const rows = shownOf(box);
    box.hidePanel();
    return rows;
  };
  await box.atStart();
  assert.match(modelPicks("pi"), /m-start/);

  await box.showSetup();
  const found = modelPicks("pi");
  assert.match(found, /m-found/);
  assert.doesNotMatch(found, /m-start/);

  // The daemon checks a new agent before its install reply, so claude's
  // models come with it.
  await box.showSetup();
  box.panel?.body.handleInput?.(" ");
  box.panel?.body.handleInput?.("\r");
  await until("the install's find", () =>
    /claude\s+✓\s+claude-agent-acp ✓/.test(shownOf(box)),
  );
  assert.match(modelPicks("claude"), /m-installed/);
});

test("a late startup reply does not undo a newer find's harnesses (#367)", async (t) => {
  const before = reply();
  const after = {
    ...before,
    harnesses: [
      ...before.harnesses,
      { id: "kimi", measured: true, state: "ready" as const },
    ],
  };
  const fake = await fakeDaemon(t, {
    holdGet: true,
    got: { ...before, done: true },
    found: { ...after, done: true },
  });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  const starting = box.atStart();
  await fake.getSeen.promise;

  // The person finds again while the startup GET is still held.
  await box.showSetup();
  box.hidePanel();
  assert.match(
    harnessPicks(box, () => box.addForm(), 0),
    /kimi/,
  );

  // Its older reply must not put the harness row back.
  fake.getRelease.resolve();
  await starting;
  assert.match(
    harnessPicks(box, () => box.addForm(), 0),
    /kimi/,
    "a late startup GET must not undo a newer find",
  );
});

test("a form opened before the harness reply shows its pick list when it lands (#367)", async (t) => {
  const fake = await fakeDaemon(t, { holdGet: true });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  const starting = box.atStart();
  await fake.getSeen.promise;

  box.addForm();
  box.panel?.body.handleInput?.("\r");
  assert.match(
    shownOf(box),
    /e\.g\. pi, claude, opencode/,
    "a typed-agent text box with examples while the reply is pending",
  );
  assert.doesNotMatch(shownOf(box), /command…/);
  fake.getRelease.resolve();
  await starting;

  // Back from the text box to the form, then open the harness row again.
  box.panel?.body.handleInput?.("\x1b");
  box.panel?.body.handleInput?.("\r");
  assert.match(shownOf(box), /–[\s\S]*pi[\s\S]*command…/);
  // command… opens one text box, and the title still names the row (#641).
  type(box, "command\r");
  assert.doesNotMatch(shownOf(box), /command…/);
  assert.match(shownOf(box), /e\.g\. pi-acp or node mock-agent\.mjs/);
  assert.equal(box.panel?.title, "add agent › harness");
  type(box, "x");
  assert.doesNotMatch(shownOf(box), /e\.g\. pi-acp or node mock-agent\.mjs/);
  pressKey(box, "\x1b");
  assert.equal(box.panel?.title, "add agent");
  box.hidePanel();
});

test("the four agent forms share one harness picker and no command row (#660)", async (t) => {
  const fake = await fakeDaemon(t, { got: { ...reply(), done: true } });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  await box.atStart();
  const check = (open: () => void, downToHarness: number) => {
    box.hidePanel();
    open();
    assert.doesNotMatch(shownOf(box), /^\s*command\b/m);
    down(box, downToHarness);
    pressKey(box, "\r");
    const rows = shownOf(box);
    assert.match(rows, /→ –/);
    assert.match(rows, /pi/);
    assert.match(rows, /command…/);
    assert.doesNotMatch(rows, /other…/);
  };
  check(() => box.addForm(), 0);
  check(() => box.chatForm(), 0);
  check(() => box.newForm(), 2);
  check(() => box.loopForm(), 4);
  box.hidePanel();
});

test("an old daemon's bare harness list keeps the typed-agent fallback with hints (#660)", async (t) => {
  const bare: HarnessesReply = {
    checkedAt: "now",
    done: true,
    harnesses: [{ id: "claude", measured: true }],
  };
  const fake = await fakeDaemon(t, { got: bare });
  const box = makeBox(fake.d, { rooms: twoRooms(), view: { roomId: "r1" } });
  await box.atStart();
  box.addForm();
  pressKey(box, "\r");
  assert.match(shownOf(box), /e\.g\. pi, claude, opencode/);
  assert.doesNotMatch(shownOf(box), /command…/);
  type(box, "claude\r");
  assert.match(shownOf(box), /harness\s+claude/);
});

/** Keep a developer's own recipes out of a panel test. Top-level tests in
 *  one node:test file run sequentially, so the environment is restored before
 *  another test or fixture reads it. */
const isolatedRecipeConfig = async (t: TestContext) => {
  const config = join(await tempDir(t), "config");
  await mkdir(config);
  const before = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = config;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = before;
  });
  return config;
};

const recipeRepo = async (t: TestContext, name: string, recipes: string[]) => {
  const repo = join(await tempDir(t), name);
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(join(repo, ".kapelle", "loops"), { recursive: true });
  for (const recipe of recipes) {
    await writeFile(join(repo, ".kapelle", "loops", `${recipe}.md`), recipe);
  }
  return repo;
};

const SHIPPED_LOOPS = join(import.meta.dirname, "..", "..", "assets", "loops");

/** What the fake daemon lists for a test repository. It reads the fixture
 *  folder itself, as the real daemon would, so a later recipe appears. */
async function loopList(cwd: string): Promise<LoopListReply> {
  let names: string[] = [];
  try {
    names = (await readdir(join(cwd, ".kapelle", "loops")))
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3))
      .sort();
  } catch {
    // No repository recipe folder.
  }
  const recipes = names.map((name) => ({
    name,
    path: join(cwd, ".kapelle", "loops", `${name}.md`),
    wins: true,
  }));
  if (!names.includes("starter")) {
    recipes.push({
      name: "starter",
      path: join(SHIPPED_LOOPS, "starter.md"),
      wins: true,
    });
  }
  return {
    folders: [
      join(cwd, ".kapelle", "loops"),
      "/test/config/kapelle/loops",
      SHIPPED_LOOPS,
    ],
    recipes,
  };
}

test("the loop form has the decided rows, refuses a blank task, and matches typed /loop (M9-5d, #458)", async (t) => {
  await isolatedRecipeConfig(t);
  const cwd = await recipeRepo(t, "command", ["fix"]);
  const ran: RouteCommand[] = [];
  const fake = await fakeDaemon(t, { loops: loopList });
  const box = makeBox(fake.d, {
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  box.loopForm();
  assert.match(
    shownOf(box),
    /folder[\s\S]*recipe[\s\S]*task[\s\S]*note[\s\S]*harness[\s\S]*model[\s\S]*start/,
  );
  assert.doesNotMatch(shownOf(box), /^\s*command\b/m);

  // Up from folder wraps to start. The blank task is refused before `run`.
  pressKey(box, "\x1b[A");
  pressKey(box, "\r");
  assert.equal(box.panel?.error, "a task is required");
  assert.deepEqual(ran, []);
  pressKey(box, "\x1b[B");

  pressKey(box, "\r");
  type(box, `\x15${cwd}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("the loop's recipes", () => /fix/.test(shownOf(box)));
  pressKey(box, "\r");
  down(box, 1);
  pressKey(box, "\r");
  type(box, "  build issue 458  \r");
  down(box, 1);
  pressKey(box, "\r");
  type(box, "  a note  \r");
  down(box, 1);
  pressKey(box, "\r");
  type(box, "pi\r");
  // Without a harness list, the model row is a text box.
  down(box, 1);
  pressKey(box, "\r");
  type(box, "mock/smart\r");
  down(box, 1);
  pressKey(box, "\r");

  const typed = parseCommand(
    `/loop fix "build issue 458" "a note" --agent pi --model mock/smart --cwd ${cwd}`,
    [],
  );
  assert.ok(typed && "verb" in typed);
  assert.deepEqual(ran, [typed]);

  // Clearing a verbatim note stores empty and restores the display marker.
  for (let i = 0; i < 3; i++) pressKey(box, "\x1b[A");
  pressKey(box, "\r");
  type(box, "\x15\r");
  assert.match(shownOf(box), /note\s+–/);
  down(box, 3);
  pressKey(box, "\r");
  const cleared = ran[1] as Extract<RouteCommand, { verb: "loop" }> | undefined;
  assert.ok(cleared);
  assert.equal(cleared.verb, "loop");
  assert.equal(cleared.note, undefined, "a cleared note is not sent");
});

test("the loop form lists recipes on a remote daemon's disk (M11-6)", async (t) => {
  await isolatedRecipeConfig(t);
  // A folder the client does not have: only the fake daemon can answer for it.
  const daemonOnly = join(await tempDir(t), "only-on-the-daemon");
  const fake = await fakeDaemon(t, {
    loops: (cwd) => ({
      folders: [
        join(cwd, ".kapelle", "loops"),
        "/srv/config/kapelle/loops",
        SHIPPED_LOOPS,
      ],
      recipes: [
        {
          name: "remote",
          path: join(cwd, ".kapelle", "loops", "remote.md"),
          wins: true,
        },
        {
          name: "starter",
          path: join(SHIPPED_LOOPS, "starter.md"),
          wins: true,
        },
      ],
    }),
  });
  const box = makeBox({ ...fake.d, fromClient: true });
  box.loopForm();

  pressKey(box, "\r");
  type(box, `\x15${daemonOnly}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("a recipe from the daemon's disk", () =>
    /remote/.test(shownOf(box)),
  );

  assert.deepEqual(fake.loopPaths, [daemonOnly]);
  assert.doesNotMatch(shownOf(box), /no recipes/);
});

test("the loop form's harness and model rows use the ready agents' saved lists (#458)", async (t) => {
  await isolatedRecipeConfig(t);
  const cwd = await recipeRepo(t, "saved-models", ["fix"]);
  const fake = await fakeDaemon(t, {
    loops: loopList,
    got: {
      checkedAt: "now",
      done: true,
      harnesses: [
        {
          id: "pi",
          measured: true,
          state: "ready",
          models: [{ id: "m-start", name: "Start" }],
        },
      ],
    },
  });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.atStart();
  box.loopForm();

  // Folder, recipe and task.
  pressKey(box, "\r");
  type(box, `\x15${cwd}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("the recipe", () => /fix/.test(shownOf(box)));
  pressKey(box, "\r");
  down(box, 1);
  pressKey(box, "\r");
  type(box, "use the saved model\r");

  // The harness row is the ready-agent picker, not a text box.
  down(box, 2);
  pressKey(box, "\r");
  assert.match(shownOf(box), /–[\s\S]*pi[\s\S]*command…/);
  type(box, "pi\r");

  // With no command, the model row is pi's saved-model picker.
  down(box, 1);
  pressKey(box, "\r");
  assert.match(shownOf(box), /–[\s\S]*m-start[\s\S]*other model…/);
  type(box, "m-start\r");

  down(box, 1);
  pressKey(box, "\r");
  assert.equal(ran.length, 1);
  const c = ran[0];
  assert.ok(c && c.verb === "loop");
  assert.deepEqual(c.body.agents?.[0], {
    agent: "pi",
    model: "m-start",
    name: "po",
    role: "orchestrator",
    mode: "auto",
  });
});

test("the four agent forms set only agent or only cmd through the picker (#660)", async (t) => {
  await isolatedRecipeConfig(t);
  const cwd = await recipeRepo(t, "exclusive", ["fix"]);
  const fake = await fakeDaemon(t, {
    got: { ...reply(), done: true },
    loops: loopList,
  });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    rooms: new Map([["r1", followed("r1", "app", [], resolve("/w/room"))]]),
    view: { roomId: "r1" },
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.atStart();
  const choose = (downToHarness: number, option: "agent" | "cmd") => {
    down(box, downToHarness);
    pressKey(box, "\r");
    if (option === "agent") {
      type(box, "pi\r");
    } else {
      type(box, "command\r");
      assert.match(shownOf(box), /e\.g\. pi-acp or node mock-agent\.mjs/);
      type(box, "node mock-agent.mjs\r");
    }
  };
  const last = () => {
    const c = ran.at(-1);
    assert.ok(c);
    return c;
  };
  const checkAgent = (
    agent: { agent?: string; cmd?: string } | undefined,
    option: "agent" | "cmd",
  ) => {
    assert.ok(agent);
    assert.equal(agent.agent ?? "", option === "agent" ? "pi" : "");
    assert.equal(
      agent.cmd ?? "",
      option === "cmd" ? "node mock-agent.mjs" : "",
    );
  };

  for (const option of ["agent", "cmd"] as const) {
    box.addForm();
    choose(0, option);
    down(box, 7);
    pressKey(box, "\r");
    const c = last();
    assert.equal(c.verb, "add");
    if (c.verb === "add") checkAgent(c.agent, option);
  }

  for (const option of ["agent", "cmd"] as const) {
    box.chatForm();
    choose(0, option);
    down(box, 5);
    pressKey(box, "\r");
    const c = last();
    assert.equal(c.verb, "chat");
    if (c.verb === "chat") checkAgent(c.agent, option);
  }

  for (const option of ["agent", "cmd"] as const) {
    box.newForm();
    choose(2, option);
    down(box, 3);
    pressKey(box, "\r");
    const c = last();
    assert.equal(c.verb, "new");
    if (c.verb === "new") checkAgent(c.body.agents?.[0], option);
  }

  for (const option of ["agent", "cmd"] as const) {
    box.loopForm();
    pressKey(box, "\r");
    type(box, `\x15${cwd}\r`);
    down(box, 1);
    pressKey(box, "\r");
    await until("the loop recipe", () => /fix/.test(shownOf(box)));
    pressKey(box, "\r");
    down(box, 1);
    pressKey(box, "\r");
    type(box, "task\r");
    choose(2, option);
    down(box, 2);
    pressKey(box, "\r");
    const c = last();
    assert.equal(c.verb, "loop");
    if (c.verb === "loop") checkAgent(c.body.agents?.[0], option);
  }
});

test("switching between harness and command in one form keeps only the latest choice (#660)", async (t) => {
  const fake = await fakeDaemon(t, { got: { ...reply(), done: true } });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    rooms: new Map([["r1", followed("r1", "app", [], resolve("/w/room"))]]),
    view: { roomId: "r1" },
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.atStart();

  box.addForm();
  pressKey(box, "\r");
  type(box, "pi\r");
  pressKey(box, "\r");
  type(box, "command\r");
  type(box, "node mock-agent.mjs\r");
  down(box, 7);
  pressKey(box, "\r");
  let c = ran.at(-1);
  assert.ok(c && c.verb === "add");
  assert.equal(c.agent.agent, "");
  assert.equal(c.agent.cmd, "node mock-agent.mjs");

  box.addForm();
  pressKey(box, "\r");
  type(box, "command\r");
  type(box, "node mock-agent.mjs\r");
  pressKey(box, "\r");
  type(box, "pi\r");
  down(box, 7);
  pressKey(box, "\r");
  c = ran.at(-1);
  assert.ok(c && c.verb === "add");
  assert.equal(c.agent.agent, "pi");
  assert.equal(c.agent.cmd, "");
});

test("Esc in the command box keeps the form's previous harness or command (#660)", async (t) => {
  const fake = await fakeDaemon(t, { got: { ...reply(), done: true } });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    rooms: new Map([["r1", followed("r1", "app", [], resolve("/w/room"))]]),
    view: { roomId: "r1" },
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.atStart();

  // Pick a harness, reopen the picker, choose command…, then press Esc.
  box.addForm();
  pressKey(box, "\r");
  type(box, "pi\r");
  assert.match(shownOf(box), /harness\s+pi/);
  pressKey(box, "\r");
  type(box, "command\r");
  assert.match(shownOf(box), /e\.g\. pi-acp or node mock-agent\.mjs/);
  pressKey(box, "\x1b");
  assert.match(shownOf(box), /harness\s+pi/, "the harness stays");

  // Pick a command, reopen its text box, then press Esc.
  pressKey(box, "\r");
  type(box, "command\r");
  type(box, "node mock-agent.mjs\r");
  assert.match(shownOf(box), /harness\s+command: node mock-agent\.mjs/);
  pressKey(box, "\r");
  pressKey(box, "\r");
  assert.match(shownOf(box), /node mock-agent\.mjs/);
  pressKey(box, "\x1b");
  assert.match(
    shownOf(box),
    /harness\s+command: node mock-agent\.mjs/,
    "the command stays",
  );

  down(box, 7);
  pressKey(box, "\r");
  const c = ran.at(-1);
  assert.ok(c && c.verb === "add");
  assert.equal(c.agent.agent, "");
  assert.equal(c.agent.cmd, "node mock-agent.mjs");
});

test("an empty command box leaves cmd empty, not the – marker (#660)", async (t) => {
  const fake = await fakeDaemon(t, { got: { ...reply(), done: true } });
  const ran: RouteCommand[] = [];
  const box = makeBox(fake.d, {
    rooms: new Map([["r1", followed("r1", "app", [], resolve("/w/room"))]]),
    view: { roomId: "r1" },
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  await box.atStart();
  box.addForm();
  pressKey(box, "\r");
  type(box, "command\r");
  // An empty command box is not the `–` display sentinel.
  pressKey(box, "\r");
  assert.match(shownOf(box), /harness\s+–/);
  down(box, 7);
  pressKey(box, "\r");
  const c = ran.at(-1);
  assert.ok(c && c.verb === "add");
  assert.equal(c.agent.agent, "");
  assert.equal(c.agent.cmd, "");
});

test("the loop recipe row follows its folder, and a folder with no recipe of its own lists the package's starter (M9-5d, #458, M10-4)", async (t) => {
  await isolatedRecipeConfig(t);
  const first = await recipeRepo(t, "first", ["one"]);
  const second = await recipeRepo(t, "second", ["two"]);
  const empty = await recipeRepo(t, "empty", []);
  const ran: RouteCommand[] = [];
  const fake = await fakeDaemon(t, { loops: loopList });
  const box = makeBox(fake.d, {
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  box.loopForm();

  pressKey(box, "\r");
  type(box, `\x15${first}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("the first folder's recipe", () => /one/.test(shownOf(box)));
  assert.doesNotMatch(shownOf(box), /two/);
  pressKey(box, "\x1b");

  pressKey(box, "\x1b[A");
  pressKey(box, "\r");
  type(box, `\x15${second}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("the changed folder's recipe", () => /two/.test(shownOf(box)));
  assert.doesNotMatch(shownOf(box), /one/);
  pressKey(box, "\x1b");

  pressKey(box, "\x1b[A");
  pressKey(box, "\r");
  type(box, `\x15${empty}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("the package's starter", () => /starter/.test(shownOf(box)));
  assert.doesNotMatch(shownOf(box), /no recipes|\btwo\b/);
  pressKey(box, "\r");
  down(box, 1);
  pressKey(box, "\r");
  type(box, "a task\r");
  down(box, 4);
  pressKey(box, "\r");

  assert.equal(ran.length, 1, box.panel?.error);
  assert.equal(ran[0]?.verb, "loop");
  assert.equal(ran[0]?.verb === "loop" && ran[0].recipe, "starter");
});

test("the loop recipe row reports a removed current folder, and accepts a full path (#458)", async (t) => {
  await isolatedRecipeConfig(t);
  const cwd = await recipeRepo(t, "still-there", ["fix"]);
  t.mock.method(process, "cwd", () => {
    throw new Error("gone");
  });
  const fake = await fakeDaemon(t, { loops: loopList });
  const box = makeBox(fake.d);
  box.loopForm();
  down(box, 1);
  pressKey(box, "\r");
  assert.equal(box.panel?.title, "loop › recipe", "named while it loads");
  await new Promise((ok) => setImmediate(ok));
  assert.equal(box.panel?.error, `cannot load recipe: ${FOLDER_GONE}`);
  assert.doesNotMatch(shownOf(box), /no recipes/);
  assert.equal(box.panel?.title, "loop", "a load error closes the row");

  // A full path needs no current folder, so it recovers after the refusal.
  pressKey(box, "\x1b[A");
  pressKey(box, "\r");
  type(box, `\x15${cwd}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("recipes through a full path", () => /fix/.test(shownOf(box)));
});

test("the loop recipe title names the row while its empty pick list is open (#641)", async (t) => {
  const fake = await fakeDaemon(t, {
    loops: () => ({ folders: [], recipes: [] }),
  });
  const box = makeBox(fake.d);
  box.loopForm();
  down(box, 1);
  pressKey(box, "\r");
  assert.equal(box.panel?.title, "loop › recipe", "named while it loads");
  await until("the empty recipe list", () => /no recipes/.test(shownOf(box)));
  assert.equal(box.panel?.title, "loop › recipe");
  pressKey(box, "\r");
  assert.equal(box.panel?.title, "loop");
});

test("a recipe load failure does not write into a replacement pop-up (#468)", async (t) => {
  await isolatedRecipeConfig(t);
  t.mock.method(process, "cwd", () => {
    throw new Error("gone");
  });
  const box = makeBox(NO_DAEMON_YET);
  box.loopForm();
  down(box, 1);
  pressKey(box, "\r");
  box.showPanel("replacement", {
    render: () => ["replacement"],
    invalidate() {},
  });
  await new Promise((ok) => setImmediate(ok));
  assert.equal(box.panel?.title, "replacement");
  assert.equal(box.panel?.error, undefined);
});

test("a recipe load lands when askToAdd puts the same form back (#468 review)", async (t) => {
  await isolatedRecipeConfig(t);
  const cwd = await recipeRepo(t, "restored", ["fix"]);
  const fake = await fakeDaemon(t, { loops: loopList });
  const box = makeBox(fake.d);
  box.loopForm();

  pressKey(box, "\r");
  type(box, `\x15${cwd}\r`);
  down(box, 1);
  pressKey(box, "\r");
  assert.match(shownOf(box), /loading/);

  // An earlier command's repo_not_added reply lands while this row loads.
  box.askToAdd("/not-added", async () => {});
  assert.equal(box.panel?.title, "folder not added");
  down(box, 1);
  pressKey(box, "\r");
  // The recipe row is still open, so the title still names it (#641).
  assert.equal(box.panel?.title, "loop › recipe", "back returns to the form");

  await until("the recipe load in the restored form", () =>
    /fix/.test(shownOf(box)),
  );
  assert.doesNotMatch(shownOf(box), /loading/);
  pressKey(box, "\r");
  assert.equal(box.panel?.title, "loop");
});

test("the loop recipe row reads the same folder again when it opens again (#458)", async (t) => {
  await isolatedRecipeConfig(t);
  const cwd = await recipeRepo(t, "same-folder", ["one"]);
  const fake = await fakeDaemon(t, { loops: loopList });
  const box = makeBox(fake.d);
  box.loopForm();

  pressKey(box, "\r");
  type(box, `\x15${cwd}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("the first recipe", () => /one/.test(shownOf(box)));
  pressKey(box, "\x1b");

  await writeFile(join(cwd, ".kapelle", "loops", "later.md"), "later");
  pressKey(box, "\r");
  await until("a new recipe in the same folder", () =>
    /later/.test(shownOf(box)),
  );
});

test("the loop form refuses a recipe from a previous folder until the row is opened again (#458)", async (t) => {
  await isolatedRecipeConfig(t);
  const first = await recipeRepo(t, "first-folder", ["fix"]);
  const second = await recipeRepo(t, "second-folder", ["fix"]);
  const ran: RouteCommand[] = [];
  const fake = await fakeDaemon(t, { loops: loopList });
  const box = makeBox(fake.d, {
    run: async (c) => {
      ran.push(c);
      return true;
    },
  });
  box.loopForm();

  // Choose fix in the first folder.
  pressKey(box, "\r");
  type(box, `\x15${first}\r`);
  down(box, 1);
  pressKey(box, "\r");
  await until("the first folder's recipe", () => /fix/.test(shownOf(box)));
  pressKey(box, "\r");

  // Enter a task, then change the folder without opening the recipe row.
  down(box, 1);
  pressKey(box, "\r");
  type(box, "same recipe name\r");
  pressKey(box, "\x1b[A");
  pressKey(box, "\x1b[A");
  pressKey(box, "\r");
  type(box, `\x15${second}\r`);

  // The old recipe name exists in the new folder too. It still needs a new
  // look at the list before the form may start.
  pressKey(box, "\x1b[A");
  pressKey(box, "\r");

  assert.deepEqual(ran, [], "no room request is sent");
  assert.equal(box.panel?.title, "loop");
  assert.equal(
    box.panel?.error,
    "open the recipe row and choose one for this folder",
  );
  assert.match(shownOf(box), /recipe\s+fix/, "the old recipe stays shown");
  assert.match(shownOf(box), /task\s+same recipe name/);
});

test("the loop form's folder row completes with Tab (M9-5d, #458)", async (t) => {
  const parent = await tempDir(t);
  await mkdir(join(parent, "alpha-1"));
  await mkdir(join(parent, "alpha-2"));
  const box = makeBox(NO_DAEMON_YET);
  box.loopForm();

  pressKey(box, "\r");
  type(box, `\x15${parent}/al\t`);
  assert.match(shownOf(box), /alpha-1\/ {2}alpha-2\//);
});

test("with a daemon address set, the folder row starts at ~ and Tab asks the daemon (M11-5)", async (t) => {
  const fake = await fakeDaemon(t);
  const box = makeBox({ ...fake.d, fromClient: true });
  box.newForm();
  assert.match(shownOf(box), /folder\s+~$/m);

  pressKey(box, "\r");
  type(box, "\x15~/al\t");
  await until("the daemon's folders", () =>
    /alpha\/ {2}alps\//.test(shownOf(box)),
  );
  assert.match(shownOf(box), /~\/alp/);
  // The typed folder goes as typed: this disk has no `/srv/...`.
  assert.deepEqual(fake.folderPaths, ["~/"]);
});

test("the loop form keeps recipe, task, note and command values that look like form sentinels (#458)", async (t) => {
  await isolatedRecipeConfig(t);
  for (const recipe of ["–", "other…"]) {
    const cwd = await recipeRepo(t, recipe === "–" ? "dash" : "other", [
      recipe,
    ]);
    const ran: RouteCommand[] = [];
    const fake = await fakeDaemon(t, {
      got: { ...reply(), done: true },
      loops: loopList,
    });
    const box = makeBox(fake.d, {
      run: async (c) => {
        ran.push(c);
        return true;
      },
    });
    await box.atStart();
    box.loopForm();

    pressKey(box, "\r");
    type(box, `\x15${cwd}\r`);
    down(box, 1);
    pressKey(box, "\r");
    await until("the literal recipe", () => shownOf(box).includes(recipe));
    // Pick it by name: the list also holds the package's recipes (M10-4).
    type(box, recipe);
    pressKey(box, "\r");
    assert.ok(shownOf(box).includes(recipe), `${recipe} stays selected`);

    down(box, 1);
    pressKey(box, "\r");
    type(box, `\x15${recipe}\r`);
    down(box, 1);
    pressKey(box, "\r");
    type(box, `\x15${recipe}\r`);
    down(box, 1);
    pressKey(box, "\r");
    // The picker's command entry opens one text box; the literal reaches
    // --cmd unchanged instead of falling back to an agent id.
    type(box, "command\r");
    assert.match(shownOf(box), /e\.g\. pi-acp or node mock-agent\.mjs/);
    type(box, `\x15${recipe}\r`);
    down(box, 2);
    pressKey(box, "\r");

    const typed = parseCommand(
      `/loop "${recipe}" "${recipe}" "${recipe}" --cmd "${recipe}" --cwd ${cwd}`,
      [],
    );
    assert.ok(typed && "verb" in typed);
    assert.deepEqual(ran, [typed]);
  }
});

test("no level row on the join forms or the agent menu: @name /level shows the model's true list (#501, decided 2026-11-18)", async (t) => {
  const fake = await fakeDaemon(t);
  const box = makeBox(fake.d, {
    rooms: twoRooms(),
    view: { roomId: "r1" },
  });
  const allFormRows = (open: () => void) => {
    box.hidePanel();
    open();
    let rows = "";
    for (let i = 0; i < 12; i++) {
      rows += `\n${shownOf(box)}`;
      down(box, 1);
    }
    return rows;
  };
  const levelRow =
    /^(?:▸ |→ | {2})(?:(?:thinking|thought) )?level(?:\s+.*)?$/im;
  for (const rows of [
    allFormRows(() => box.newForm()),
    allFormRows(() => box.addForm()),
  ]) {
    assert.doesNotMatch(rows, levelRow);
  }

  box.hidePanel();
  box.menu();
  type(box, "level");
  assert.doesNotMatch(shownOf(box), levelRow);
});

test("/logo previews the style under the cursor, Enter picks it, and Esc picks none (#652)", () => {
  const picked: string[] = [];
  const box = makeBox(NO_DAEMON_YET);
  box.pickLogo("score", (logo) => picked.push(logo));
  assert.equal(box.panel?.title, "logo");
  // The cursor starts on the saved logo, drawn above the list.
  assert.match(shownOf(box), /♪/);
  assert.match(shownOf(box), /→ score/);
  down(box, 1);
  assert.match(shownOf(box), /^██╗ {2}██╗/);
  assert.doesNotMatch(shownOf(box), /♪/);
  assert.match(shownOf(box), /→ k/);
  pressKey(box, "\x1b");
  assert.equal(box.panel, undefined);
  assert.equal(picked.length, 0);
  box.pickLogo("score", (logo) => picked.push(logo));
  down(box, 1);
  pressKey(box, "\r");
  assert.equal(box.panel, undefined);
  assert.deepEqual(picked, ["k"]);
});
