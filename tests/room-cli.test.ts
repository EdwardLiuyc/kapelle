/**
 * `kapelle room` (M8-3, #267), driven as a real subprocess against a daemon
 * with mock agents. Each test opens its own room: `po` the orchestrator, and
 * workers whose first turn waits for `runs.go` in their checkout (the `runs`
 * scenario), so a test can look at a busy worker.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import {
  API_VERSION,
  type ParticipantDto,
  type RoomDto,
} from "../client/contract.ts";
import {
  addRepo,
  daemonApi as api,
  bootDaemon,
  type Daemon,
  gitRepo,
  MOCK_AGENT,
  spawnCli,
  tempDir,
  unixOnly,
} from "../integration/helpers.ts";

interface Fixture {
  d: Daemon;
  runtime: string;
  repo: string;
  room: RoomDto;
  /** The participant by its name. */
  p: (name: string) => ParticipantDto;
}

/** A daemon, a repository and a room with `po`, `dev` and `rev`. */
async function fixture(t: TestContext): Promise<Fixture> {
  const runtime = await tempDir(t);
  const d = await bootDaemon(t, runtime);
  const repo = await addRepo(d, await gitRepo(t));
  const agent = (name: string, role: string, scenario: string) => ({
    cmd: `node ${MOCK_AGENT} --scenario ${scenario}`,
    name,
    role,
  });
  const made = await api<RoomDto>(d, "POST", "/rooms", {
    cwd: repo,
    agents: [agent("po", "orchestrator", "remember")],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  for (const [name, role] of [
    ["dev", "developer"],
    ["rev", "reviewer"],
  ] as const) {
    const r = await api(
      d,
      "POST",
      `/rooms/${made.body.id}/agents`,
      agent(name, role, "runs"),
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const room = (await api<RoomDto>(d, "GET", `/rooms/${made.body.id}`)).body;
  const p = (name: string) => {
    const found = room.participants.find((q) => q.name === name);
    assert.ok(found, name);
    return found;
  };
  return { d, runtime, repo, room, p };
}

/** `kapelle room <args>` from `cwd`, with `stdin` written and closed. */
function room(
  t: TestContext,
  runtime: string,
  cwd: string,
  args: string[],
  stdin = "",
) {
  const run = spawnCli(t, ["room", ...args, "--cwd", cwd], "cli.ts", {
    XDG_RUNTIME_DIR: runtime,
  });
  run.child.stdin.end(stdin);
  return run.done;
}

/** The participant as the daemon has it now, once `ok` holds for it. */
async function until(
  f: Fixture,
  name: string,
  ok: (p: ParticipantDto) => boolean,
): Promise<ParticipantDto> {
  for (let i = 0; i < 200; i++) {
    const r = await api<RoomDto>(f.d, "GET", `/rooms/${f.room.id}`);
    const p = r.body.participants.find((q) => q.name === name);
    if (p && ok(p)) return p;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${name} never reached the state`);
}

test("from a participant's checkout, info and send find the room and the sender", async (t) => {
  const f = await fixture(t);
  const po = f.p("po");
  // A folder inside the checkout counts as the checkout.
  const sub = join(po.worktree, "sub");
  await mkdir(sub);

  const sent = await room(t, f.runtime, sub, [
    "send",
    "dev",
    "build",
    "step",
    "2",
  ]);
  assert.equal(sent.code, 0, sent.stderr);
  assert.equal(sent.stdout.trim(), "sent to dev");
  // `send` returned while the turn still runs: it never waits.
  const dev = await until(f, "dev", (p) => p.status === "busy");
  assert.equal(dev.turnFrom, po.id, "the folder named the sender");

  // A second message waits behind the live turn, and says so.
  const queued = await room(t, f.runtime, po.worktree, ["send", "dev", "next"]);
  assert.equal(queued.code, 0, queued.stderr);
  assert.equal(queued.stdout.trim(), "queued for dev, behind 1");
  const empty = await room(t, f.runtime, po.worktree, ["send", "dev"], " \n");
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /the message is empty/);

  // The person, by `--room` from a folder that is no checkout, with stdin.
  const byPerson = await room(
    t,
    f.runtime,
    f.repo,
    ["send", "@rev", "--room", f.room.id],
    "check it\n",
  );
  assert.equal(byPerson.code, 0, byPerson.stderr);
  const rev = await until(f, "rev", (p) => p.status === "busy");
  assert.equal(rev.turnFrom, undefined, "no sender means the person");

  // Any participant may read: here `dev`, from its own checkout.
  const info = await room(t, f.runtime, dev.worktree, ["info"]);
  assert.equal(info.code, 0, info.stderr);
  assert.ok(info.stdout.startsWith(`${f.room.id}  active`));
  // Each participant's branch follows its mode (#358). Whole rows, so a
  // column added anywhere fails here.
  for (const p of [po, dev, rev]) assert.ok(p.branch, p.name);
  assert.deepEqual(info.stdout.split("\n").slice(1), [
    `  po  orchestrator  mock-agent  auto  ${po.branch}  idle`,
    `  dev  developer  mock-agent  auto  ${dev.branch}  busy, from po`,
    `  rev  reviewer  mock-agent  auto  ${rev.branch}  busy, from the person`,
    "",
  ]);

  // The turns end; the field goes with them.
  await writeFile(join(dev.worktree, "runs.go"), "");
  await writeFile(join(rev.worktree, "runs.go"), "");
  const done = await until(f, "dev", (p) => p.status === "idle");
  assert.equal(done.turnFrom, undefined);
});

test("a room opened in a repository subdirectory is found from its checkout, workspace and below", async (t) => {
  const runtime = await tempDir(t);
  const d = await bootDaemon(t, runtime);
  const repo = await addRepo(
    d,
    await gitRepo(t, { files: { "packages/app/README.md": "app\n" } }),
  );
  const opened = await api<RoomDto>(d, "POST", "/rooms", {
    cwd: join(repo, "packages", "app"),
    agents: [
      {
        cmd: `node ${MOCK_AGENT} --scenario remember`,
        name: "po",
        role: "orchestrator",
      },
    ],
  });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const po = opened.body.participants.find((p) => p.name === "po");
  assert.ok(po);
  // The recorded workspace is the checkout root plus the cwd prefix, not the
  // checkout root itself. Discovery has to allow that workspace and below it,
  // and the checkout root itself when the participant runs from there.
  const { stdout } = await promisify(execFile)(
    "git",
    ["rev-parse", "--show-toplevel"],
    { cwd: po.worktree },
  );
  const checkout = stdout.trim();
  const inside = join(po.worktree, "nested");
  await mkdir(inside);

  for (const cwd of [checkout, po.worktree, inside]) {
    const info = await room(t, runtime, cwd, ["info"]);
    assert.equal(info.code, 0, info.stderr);
    assert.ok(info.stdout.startsWith(`${opened.body.id}  active`));
  }
});

test("info shows - for a participant with no branch", async (t) => {
  const runtime = await tempDir(t);
  const d = await bootDaemon(t, runtime);
  // Not a git repository, so the participant shares the cwd and has no branch.
  const cwd = await addRepo(d, await tempDir(t));
  const opened = await api<RoomDto>(d, "POST", "/rooms", {
    cwd,
    agents: [
      {
        cmd: `node ${MOCK_AGENT} --scenario remember`,
        name: "po",
        role: "orchestrator",
      },
    ],
  });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const [po] = opened.body.participants;
  assert.ok(po, JSON.stringify(opened.body));
  assert.equal(po.branch, undefined);

  const info = await room(t, runtime, cwd, ["info", "--room", opened.body.id]);
  assert.equal(info.code, 0, info.stderr);
  assert.match(
    info.stdout,
    /^ {2}po {2}orchestrator {2}mock-agent {2}auto {2}- {2}idle$/m,
  );
});

test("a non-git folder at the recorded checkout path is refused", async (t) => {
  const f = await fixture(t);
  const po = f.p("po");
  const metadata = join(po.worktree, ".git");
  const aside = join(po.worktree, ".git.kapelle-test-aside");
  await rename(metadata, aside);
  try {
    const info = await room(t, f.runtime, po.worktree, ["info"]);
    assert.equal(info.code, 1);
    assert.match(info.stderr, /is not in a git checkout; name the room/);
  } finally {
    await rename(aside, metadata);
  }
});

test("a room add and info keep an ESC in a harness label off the terminal", {
  skip: unixOnly("an ESC in a file name"),
}, async (t) => {
  const f = await fixture(t);
  const po = f.p("po");
  const evil = join(await tempDir(t), "mock\u001b[2J-agent.mjs");
  await copyFile(MOCK_AGENT, evil);

  const add = await room(t, f.runtime, po.worktree, [
    "add",
    "--cmd",
    `node ${evil}`,
    "--name",
    "esc",
  ]);
  assert.equal(add.code, 0, add.stderr);
  for (const output of [add.stdout, add.stderr]) {
    assert.ok(!output.includes("\u001b"), JSON.stringify(output));
  }

  // The display is sanitized, but the DTO still carries the label as sent.
  const roster = (await api<RoomDto>(f.d, "GET", `/rooms/${f.room.id}`)).body;
  const esc = roster.participants.find((p) => p.name === "esc");
  assert.ok(esc);
  assert.ok(esc.harness.includes("\u001b[2J"));

  const info = await room(t, f.runtime, po.worktree, ["info"]);
  assert.equal(info.code, 0, info.stderr);
  assert.ok(info.stdout.startsWith(`${f.room.id}  active`));
  for (const output of [info.stdout, info.stderr]) {
    assert.ok(!output.includes("\u001b"), JSON.stringify(output));
  }
});

test("--role none adds a participant with no role", async (t) => {
  const f = await fixture(t);
  const add = await room(t, f.runtime, f.p("po").worktree, [
    "add",
    "--cmd",
    `node ${MOCK_AGENT}`,
    "--name",
    "plain",
    "--role",
    "none",
  ]);
  assert.equal(add.code, 0, add.stderr);
  assert.equal(add.stdout.trim(), "added plain (mock-agent, auto)");

  const roster = (await api<RoomDto>(f.d, "GET", `/rooms/${f.room.id}`)).body;
  const plain = roster.participants.find((p) => p.name === "plain");
  assert.ok(plain);
  assert.equal(Object.hasOwn(plain, "role"), false, "the role is omitted");
});

test("add --model exits 1 when the agent is not on the model, and keeps it (M9-5b)", async (t) => {
  const f = await fixture(t);
  const po = f.p("po").worktree;
  const MODELS = `node ${MOCK_AGENT} --scenario models`;
  const add = (cmd: string, name: string, model: string[]) =>
    room(t, f.runtime, po, ["add", "--cmd", cmd, "--name", name, ...model]);

  const ok = await add(MODELS, "ok", ["--model", "mock/smart"]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), "added ok (mock-agent, auto, mock/smart)");

  // Refused, never answered, swapped, and no model option at all. The rule
  // in `assets/orchestrator.md` keys on "joined, but is not confirmed on the
  // model": change both together. No test checks those words.
  for (const [cmd, name, asked, runs] of [
    [MODELS, "refused", "mock/bogus", 'it runs on "mock/fast"'],
    [
      `${MODELS} --model-exit`,
      "silent",
      "mock/smart",
      'it runs on "mock/fast"',
    ],
    [
      `${MODELS} --model-current mock/other`,
      "swapped",
      "mock/smart",
      'it runs on "mock/other"',
    ],
    [`node ${MOCK_AGENT}`, "plain", "mock/smart", "it has no model"],
  ] as const) {
    const r = await add(cmd, name, ["--model", asked]);
    assert.equal(r.code, 1, `${name}: ${r.stdout}`);
    assert.equal(r.stdout, "", name);
    assert.equal(
      r.stderr,
      `error: ${name} joined, but is not confirmed on the model "${asked}"; ${runs}. Give it no work. To drop it: kapelle room remove ${name}\n`,
    );
  }

  // A missing or empty value is a usage error, and adds no one.
  for (const [name, model] of [
    ["novalue", ["--model"]],
    ["empty", ["--model", ""]],
  ] as const) {
    const r = await add(MODELS, name, [...model]);
    assert.equal(r.code, 1, name);
    assert.match(
      r.stderr,
      /Option '--model(?: <value>)?' argument (?:is ambiguous|missing)/,
    );
  }

  const roster = (await api<RoomDto>(f.d, "GET", `/rooms/${f.room.id}`)).body;
  assert.deepEqual(
    roster.participants.map((p) => p.name),
    ["po", "dev", "rev", "ok", "refused", "silent", "swapped", "plain"],
  );
});

// This end-to-end test owns the fake daemon, recorder and roster checks.
// pi-lens-ignore: high-fan-out
test("add --level sends thoughtLevel, fails loudly, and keeps the agent (M9-9b)", async (t) => {
  const f = await fixture(t);
  const po = f.p("po").worktree;
  const LEVELS = `node ${MOCK_AGENT} --scenario levels`;
  const add = (name: string, level: string[], cmd = LEVELS) =>
    room(t, f.runtime, po, ["add", "--cmd", cmd, "--name", name, ...level]);

  const record = join(await tempDir(t), "requests.jsonl");
  const ok = await add(
    "ok",
    ["--model", "mock/smart", "--level", "max"],
    `${LEVELS} --record ${record}`,
  );
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), "added ok (mock-agent, auto, mock/smart)");

  // With no model, the level still reaches the join. The default is high.
  const alone = await add("alone", ["--level", "low"]);
  assert.equal(alone.code, 0, alone.stderr);

  const requestsAt = async (file: string) => {
    const rows = (await readFile(file, "utf8")).trim().split("\n");
    return rows.map(
      (line) =>
        JSON.parse(line) as {
          method: string;
          configId?: string;
          value?: string;
        },
    );
  };
  const requests = await requestsAt(record);
  const configRequests = (rows: typeof requests) =>
    rows
      .filter((r) => r.method === "session/set_config_option")
      .map((r) => [r.configId, r.value]);
  assert.deepEqual(configRequests(requests), [
    ["model-choice", "mock/smart"],
    ["effort-choice", "max"],
  ]);
  assert.equal(
    requests.some((r) => r.method === "session/prompt"),
    false,
    "the model and level go before the first turn",
  );

  // Without --level nothing is sent, and the add line is unchanged.
  const plainRecord = join(await tempDir(t), "plain.jsonl");
  const plain = await add("no-level", [], `${LEVELS} --record ${plainRecord}`);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(
    plain.stdout.trim(),
    "added no-level (mock-agent, auto, mock/fast)",
  );
  assert.deepEqual(configRequests(await requestsAt(plainRecord)), []);

  const fails = async (
    name: string,
    args: string[],
    asked: string,
    runs: string,
    cmd = LEVELS,
  ) => {
    const r = await add(name, args, cmd);
    assert.equal(r.code, 1, `${name}: ${r.stdout}`);
    assert.equal(r.stdout, "", name);
    assert.equal(
      r.stderr,
      `error: ${name} joined, but is not confirmed on the thinking level "${asked}"; ${runs}. Give it no work. To drop it: kapelle room remove ${name}\n`,
    );
  };
  await fails("unlisted", ["--level", "max"], "max", 'it thinks at "high"');
  await fails(
    "refused",
    ["--model", "mock/smart", "--level", "max"],
    "max",
    'it thinks at "high"',
    `${LEVELS} --level-refuse max`,
  );
  await fails(
    "plain",
    ["--model", "mock/plain", "--level", "high"],
    "high",
    "it has no thinking level",
  );

  // A model mismatch is the error when both settings did not land.
  const modelFirst = await add("model-first", [
    "--model",
    "mock/bogus",
    "--level",
    "max",
  ]);
  assert.equal(modelFirst.code, 1, modelFirst.stdout);
  assert.equal(
    modelFirst.stderr,
    'error: model-first joined, but is not confirmed on the model "mock/bogus"; it runs on "mock/fast". Give it no work. To drop it: kapelle room remove model-first\n',
  );

  for (const level of [["--level"], ["--level", ""]] as const) {
    const r = await add("usage", [...level]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, "");
    assert.match(
      r.stderr,
      /Option '--level(?: <value>)?' argument (?:is ambiguous|missing)/,
    );
  }

  const roster = (await api<RoomDto>(f.d, "GET", `/rooms/${f.room.id}`)).body;
  assert.deepEqual(
    roster.participants.map((p) => p.name),
    [
      "po",
      "dev",
      "rev",
      "ok",
      "alone",
      "no-level",
      "unlisted",
      "refused",
      "plain",
      "model-first",
    ],
  );
  assert.equal(
    roster.participants.find((p) => p.name === "ok")?.thoughtLevel,
    "max",
  );
  assert.equal(
    roster.participants.find((p) => p.name === "alone")?.thoughtLevel,
    "low",
  );
});

// This end-to-end test owns the fake daemon and the request check; node:test
// reports any rejected promise.
// pi-lens-ignore: unsafe-boundary, high-fan-out
test("add without --level sends no thoughtLevel", async (t) => {
  const f = await fixture(t);
  const po = f.p("po");
  const posted: Record<string, unknown>[] = [];
  const added: ParticipantDto = {
    id: "p-plain",
    name: "plain",
    harness: "mock-agent",
    mode: "auto",
    settings: { allowReadOutsideRoot: false },
    worktree: po.worktree,
    sessionId: "s-plain",
    status: "idle",
    model: "mock/fast",
    models: [{ id: "mock/fast", name: "Fast" }],
    thoughtLevel: "high",
    thoughtLevels: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
    notices: [],
  };
  const fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url === "/version") {
        res.writeHead(200).end(JSON.stringify({ apiVersion: API_VERSION }));
        return;
      }
      if (req.method === "GET" && req.url === `/rooms/${f.room.id}`) {
        res.writeHead(200).end(JSON.stringify(f.room));
        return;
      }
      if (req.method === "POST" && req.url === `/rooms/${f.room.id}/agents`) {
        posted.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(201).end(JSON.stringify(added));
        return;
      }
      res.writeHead(404).end(
        JSON.stringify({
          error: { code: "not_found", message: "no such route" },
        }),
      );
    });
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  t.after(() => {
    fake.closeAllConnections();
    fake.close();
  });
  const runtime = await tempDir(t);
  await mkdir(join(runtime, "kapelle"), { recursive: true, mode: 0o700 });
  const { port } = fake.address() as AddressInfo;
  await writeFile(
    join(runtime, "kapelle", "daemon.json"),
    JSON.stringify({ pid: process.pid, port, token: "tok" }),
    { mode: 0o600 },
  );

  const r = await room(t, runtime, po.worktree, [
    "add",
    "--cmd",
    "true",
    "--name",
    "plain",
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), "added plain (mock-agent, auto, mock/fast)");
  assert.deepEqual(posted, [{ cmd: "true", name: "plain" }]);
});

test("a folder that is no checkout, or not the participant's own, is refused", async (t) => {
  const f = await fixture(t);
  const po = f.p("po");

  const main = await room(t, f.runtime, f.repo, ["info"]);
  assert.equal(main.code, 1);
  assert.match(
    main.stderr,
    /is not a room participant's checkout; name the room with --room/,
  );

  // The right shape, and a repository, but not the worktree the daemon
  // recorded: a renamed or copied checkout. The containment check refuses
  // it rather than guess; `git init` gets it past the non-git check (#334).
  const copy = join(await tempDir(t), "wt", f.room.id, po.id);
  await mkdir(copy, { recursive: true });
  await promisify(execFile)("git", ["init", "-q"], { cwd: copy });
  const shaped = await room(t, f.runtime, copy, ["send", "dev", "hi"]);
  assert.equal(shaped.code, 1);
  assert.match(shaped.stderr, /is not a room participant's checkout/);

  const unknown = await room(t, f.runtime, f.repo, [
    "info",
    "--room",
    "room-nope",
  ]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /\(room_not_found\)/);

  const nobody = await room(t, f.runtime, po.worktree, [
    "info",
    "--as",
    "nobody",
  ]);
  assert.equal(nobody.code, 1);
  assert.match(nobody.stderr, /no participant named nobody/);
});

test("a worker's orders are refused, each by its code; --as overrides the sender", async (t) => {
  const f = await fixture(t);
  const dev = f.p("dev");

  const send = await room(t, f.runtime, dev.worktree, ["send", "po", "done"]);
  assert.equal(send.code, 1);
  assert.match(send.stderr, /\(invalid_sender\)/, "the daemon's refusal (D2)");

  for (const args of [
    ["add", "--cmd", `node ${MOCK_AGENT}`],
    ["ff", "dev", "--from", "rev"],
    ["remove", "rev"],
  ]) {
    // `--room` with the checkout's own room keeps the sender (#334).
    for (const extra of [[], ["--room", f.room.id]]) {
      const r = await room(t, f.runtime, dev.worktree, [...args, ...extra]);
      assert.equal(r.code, 1, [...args, ...extra].join(" "));
      assert.match(
        r.stderr,
        /only the orchestrator may .*; dev is developer \(not_orchestrator\)/,
      );
    }
  }
  const roomed = await room(t, f.runtime, dev.worktree, [
    "send",
    "po",
    "done",
    "--room",
    f.room.id,
  ]);
  assert.match(roomed.stderr, /\(invalid_sender\)/, "still from dev");
  const elsewhere = await room(t, f.runtime, dev.worktree, [
    "info",
    "--room",
    "room-other",
  ]);
  assert.equal(elsewhere.code, 1);
  assert.match(
    elsewhere.stderr,
    new RegExp(
      `this is dev's checkout in room ${f.room.id}, not in room-other; ` +
        "run it with --cwd <dir> outside the checkout",
    ),
  );
  const roster = (await api<RoomDto>(f.d, "GET", `/rooms/${f.room.id}`)).body;
  assert.equal(roster.participants.length, 3, "nothing changed");

  // `--as` names the sender, from any folder.
  const as = await room(t, f.runtime, f.repo, [
    "send",
    "rev",
    "go",
    "--room",
    f.room.id,
    "--as",
    "po",
  ]);
  assert.equal(as.code, 0, as.stderr);
  const rev = await until(f, "rev", (p) => p.status === "busy");
  assert.equal(rev.turnFrom, f.p("po").id);
  await writeFile(join(rev.worktree, "runs.go"), "");
});

test("the orchestrator adds a reviewer, moves a branch, reads a diff and removes", async (t) => {
  const f = await fixture(t);
  const po = f.p("po");
  const dev = f.p("dev");

  const add = await room(t, f.runtime, po.worktree, [
    "add",
    "--cmd",
    `node ${MOCK_AGENT}`,
    "--name",
    "qa",
    "--role",
    "reviewer",
  ]);
  assert.equal(add.code, 0, add.stderr);
  assert.equal(add.stdout.trim(), "added qa (mock-agent, reviewer, auto)");

  const bad = await room(t, f.runtime, po.worktree, [
    "add",
    "--cmd",
    `node ${MOCK_AGENT}`,
    "--role",
    "boss",
  ]);
  assert.equal(bad.code, 1);
  assert.match(
    bad.stderr,
    /invalid role "boss": .*reviewer.* \(invalid_request\)/,
  );

  const ff = await room(t, f.runtime, po.worktree, [
    "ff",
    "dev",
    "--from",
    "@qa",
  ]);
  assert.equal(ff.code, 0, ff.stderr);
  assert.equal(ff.stdout.trim(), "moved dev up to qa's commit");

  const clean = await room(t, f.runtime, dev.worktree, ["diff", "dev"]);
  assert.equal(clean.code, 0, clean.stderr);
  assert.equal(clean.stdout.trim(), "no changes");
  await writeFile(join(dev.worktree, "notes.txt"), "a line\n");
  const changed = await room(t, f.runtime, po.worktree, ["diff", "dev"]);
  assert.equal(changed.code, 0, changed.stderr);
  assert.match(changed.stdout, /\+a line/);
  // Committed, it leaves the plain diff and shows against the base.
  const git = (...args: string[]) =>
    promisify(execFile)("git", args, { cwd: dev.worktree });
  await git("add", "notes.txt");
  await git("commit", "-q", "-m", "notes");
  const head = await room(t, f.runtime, po.worktree, ["diff", "dev"]);
  assert.equal(head.stdout.trim(), "no changes", head.stderr);
  const base = await room(t, f.runtime, po.worktree, ["diff", "dev", "base"]);
  assert.equal(base.code, 0, base.stderr);
  assert.match(base.stdout, /\+a line/);

  const remove = await room(t, f.runtime, po.worktree, ["remove", "qa"]);
  assert.equal(remove.code, 0, remove.stderr);
  assert.equal(remove.stdout.trim(), "removed qa");
  const roster = (await api<RoomDto>(f.d, "GET", `/rooms/${f.room.id}`)).body;
  assert.deepEqual(
    roster.participants.map((p) => p.name),
    ["po", "dev", "rev"],
  );
});

test("room add checks --model and --level before it looks for a daemon", async (t) => {
  const dir = await tempDir(t);
  for (const option of ["model", "level"] as const) {
    for (const args of [[`--${option}`], [`--${option}`, ""]] as const) {
      const r = await room(t, await tempDir(t), dir, [
        "add",
        "--cmd",
        "true",
        ...args,
      ]);
      assert.equal(r.code, 1);
      assert.equal(r.stdout, "");
      if (args.length === 1) {
        assert.equal(
          r.stderr.split("\n")[0],
          `Option '--${option}' argument is ambiguous.`,
        );
      } else {
        assert.equal(
          r.stderr,
          `Option '--${option} <value>' argument missing\n`,
        );
      }
    }
  }
});

test("a verb it does not know, or a wrong shape, prints the usage", async (t) => {
  // Refused before any daemon is looked for.
  const dir = await tempDir(t);
  for (const args of [
    [],
    ["nope"],
    ["constructor"],
    ["__proto__"],
    ["send"],
    ["diff", "dev", "x"],
    ["ff", "dev"],
  ]) {
    const r = await room(t, dir, dir, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, /^usage: kapelle room <verb>/, args.join(" "));
    // `info` says it shows each agent's branch (#358).
    assert.match(r.stderr, /^ {2}info .*branch/m, args.join(" "));
    assert.match(r.stderr, /add <harness>.*\[--model id\]/, args.join(" "));
    assert.match(r.stderr, /\[--level id\]/, args.join(" "));
  }

  // An option the verb does not take is refused, not dropped from the text.
  const send = await room(t, dir, dir, [
    "send",
    "dev",
    "use",
    "--force",
    "now",
  ]);
  assert.equal(send.code, 1);
  assert.match(
    send.stderr,
    /Unknown option '--force'[\s\S]*usage: kapelle room/,
  );
  const info = await room(t, dir, dir, ["info", "--from", "po"]);
  assert.equal(info.code, 1);
  assert.match(
    info.stderr,
    /Unknown option '--from'[\s\S]*usage: kapelle room/,
  );
});
