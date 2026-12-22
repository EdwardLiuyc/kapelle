/**
 * The login check and the saved models (M9-4, #299): a check session against
 * `mock-agent.mjs`, each login signal, the time-out, the delete, which agents
 * are due, and a real session's update. `tests/daemon.test.ts` drives the
 * routes and a room with a fake `PATH`.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";

import {
  MOCK_AGENT,
  tempDir,
  unixOnly,
  until,
} from "../../integration/helpers.ts";
import { AGENTS, type SetupSpec } from "../../protocol/registry.ts";
import {
  type AgentCheck,
  checkAgent,
  checkFields,
  dueForCheck,
  entryForReply,
  noteSession,
  readChecks,
  runChecks,
  sessionSeen,
  stopChecks,
} from "../check.ts";
import type { Setup } from "../harnesses.ts";

const mock = (...args: string[]) => ({
  command: process.execPath,
  args: [MOCK_AGENT, ...args],
});
const setup = (loginSignal?: SetupSpec["loginSignal"]): SetupSpec => ({
  program: "mock",
  login: "mock login",
  ...(loginSignal && { loginSignal }),
});

test("a check reads the models, flat, and an open session is logged in", async () => {
  assert.deepEqual(await checkAgent(mock("--scenario", "models"), setup()), {
    models: [
      { id: "mock/fast", name: "Fast" },
      { id: "mock/smart", name: "Smart" },
    ],
    model: "mock/fast",
    login: "ok",
  });
});

test("-32000 on session/new is logged out", async () => {
  assert.deepEqual(
    await checkAgent(mock("--scenario", "auth-required"), setup()),
    { login: "logged_out" },
  );
});

test("claude's notice gives its state, and copilot's is unknown", async () => {
  assert.equal(
    (await checkAgent(mock("--scenario", "auth-none"), setup("notice"))).login,
    "logged_out",
  );
  assert.equal(
    (await checkAgent(mock("--scenario", "auth-account"), setup("notice")))
      .login,
    "ok",
  );
  // A notice that never comes is no answer, but the session opened: the
  // check did not fail, and its models count.
  assert.deepEqual(
    await checkAgent(mock("--scenario", "models"), setup("notice"), 500),
    {
      models: [
        { id: "mock/fast", name: "Fast" },
        { id: "mock/smart", name: "Smart" },
      ],
      model: "mock/fast",
      login: "unknown",
    },
  );
  assert.equal((await checkAgent(mock(), setup("none"))).login, "unknown");
});

test("a check that runs out of time, or cannot start, failed, and its login is unknown", async () => {
  const started = Date.now();
  assert.deepEqual(
    await checkAgent(mock("--scenario", "silent-session"), setup(), 300),
    { login: "unknown", failed: "timeout" },
  );
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(
    await checkAgent({ command: "/no/such/agent-acp", args: [] }, setup()),
    { login: "unknown", failed: "error" },
  );
});

test("a check deletes its session when the agent can", async (t) => {
  const store = await mkdtemp(join(tmpdir(), "check-store-"));
  t.after(() => rm(store, { recursive: true, force: true }));
  await checkAgent(mock("--scenario", "models", "--store", store), setup());
  assert.deepEqual(await readdir(store), []);
});

/** A find where every agent is ready at its measured version. */
const allReady = (): Setup => ({
  checkedAt: "2026-10-28T00:00:00.000Z",
  done: true,
  found: Object.fromEntries(
    Object.entries(AGENTS).map(([id, a]) => {
      const v = a.measured?.measuredOn.version;
      return [id, { program: true, version: v, acp: true, acpVersion: v }];
    }),
  ),
});

const fresh = (s: Setup): Record<string, AgentCheck> =>
  Object.fromEntries(
    Object.keys(AGENTS).map((id) => [
      id,
      {
        checkedAt: "2026-10-28T00:00:00.000Z",
        version: s.found[id]?.acpVersion,
        login: "ok",
        models: [],
      },
    ]),
  );

test("which ready agents are due: first start, a new version, no list, or a forced check", () => {
  const s = allReady();
  const ids = Object.keys(AGENTS);
  // The first start: nothing saved.
  assert.deepEqual(dueForCheck(s, {}, false), ids);
  const checks = fresh(s);
  assert.deepEqual(dueForCheck(s, checks, false), []);
  assert.deepEqual(dueForCheck(s, checks, true), ids);

  const pi = s.found.pi;
  assert.ok(pi);
  pi.acpVersion = "0.0.35";
  delete checks.opencode?.models;
  assert.deepEqual(dueForCheck(s, checks, false), ["opencode", "pi"]);

  // Never an agent that is not ready.
  pi.acp = false;
  assert.deepEqual(
    dueForCheck(s, {}, true),
    ids.filter((id) => id !== "pi"),
  );
});

/** Points the user state folder at a new temp folder for this test. */
async function stateHome(t: TestContext) {
  const home = await tempDir(t);
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = before;
  });
  return home;
}

test("a real session replaces the models and the login, and keeps the version", async (t) => {
  await stateHome(t);
  assert.deepEqual(readChecks(), {});
  noteSession("pi", { login: "logged_out" });
  assert.equal(readChecks().pi?.login, "logged_out");

  noteSession("pi", {
    login: "ok",
    models: [{ id: "a", name: "A" }],
    model: "a",
  });
  noteSession("pi", { models: [{ id: "b", name: "B" }], model: "b" });
  const pi = readChecks().pi;
  assert.equal(pi?.login, "ok");
  assert.deepEqual(pi?.models, [{ id: "b", name: "B" }]);
  assert.equal(pi?.version, undefined);

  // A `--cmd` harness is not saved.
  noteSession("mock-agent", { login: "ok" });
  assert.equal(readChecks()["mock-agent"], undefined);
});

test("the route shows the hint only when the person may need it", () => {
  const c = (login: AgentCheck["login"]): AgentCheck => ({
    checkedAt: "2026-10-28T00:00:00.000Z",
    login,
  });
  assert.equal(checkFields("kimi", c("logged_out")).loginHint, "kimi login");
  assert.equal(checkFields("copilot", c("unknown")).loginHint, "copilot login");
  assert.equal(checkFields("kimi", c("ok")).loginHint, undefined);
  assert.deepEqual(checkFields("kimi", undefined), {});
});

test("a check uses a temporary folder, sends no prompt, and deletes its session (M9-4)", async (t) => {
  const dir = await tempDir(t);
  const record = join(dir, "requests.jsonl");
  assert.deepEqual(
    await checkAgent(mock("--scenario", "models", "--record", record), setup()),
    {
      models: [
        { id: "mock/fast", name: "Fast" },
        { id: "mock/smart", name: "Smart" },
      ],
      model: "mock/fast",
      login: "ok",
    },
  );

  const requests = (await readFile(record, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { method: string; cwd: string });
  assert.deepEqual(
    requests.map(({ method }) => method),
    ["initialize", "session/new", "session/delete"],
  );
  const cwd = requests[0]?.cwd;
  assert.ok(cwd);
  assert.match(basename(cwd), /^kapelle-check-/);
  assert.ok(requests.every((request) => request.cwd === cwd));
  await assert.rejects(readdir(cwd));
});

test("a real session during a check is not overwritten by the older check result (M9-4)", async (t) => {
  await stateHome(t);
  const launch = AGENTS.opencode.launch;
  AGENTS.opencode.launch = mock("--scenario", "silent-session");
  t.after(() => {
    AGENTS.opencode.launch = launch;
  });

  const checking = runChecks(
    ["opencode"],
    { opencode: { program: true, acp: true, acpVersion: "2.0.18" } },
    300,
  );
  noteSession("opencode", {
    login: "ok",
    models: [{ id: "fresh", name: "Fresh" }],
    model: "fresh",
  });
  await checking;

  const saved = readChecks().opencode;
  assert.equal(saved?.login, "ok");
  assert.deepEqual(saved?.models, [{ id: "fresh", name: "Fresh" }]);
  assert.equal(saved?.model, "fresh");
  // The version the check ran on is kept, so the agent is not due again.
  assert.equal(saved?.version, "2.0.18");
});

test("checks start all at once (M9-4)", async (t) => {
  await stateHome(t);
  const barrier = await tempDir(t);
  const launch = () =>
    mock("--scenario", "models", "--barrier", barrier, "--barrier-count", "2");
  const opencode = AGENTS.opencode.launch;
  const kimi = AGENTS.kimi.launch;
  AGENTS.opencode.launch = launch();
  AGENTS.kimi.launch = launch();
  t.after(() => {
    AGENTS.opencode.launch = opencode;
    AGENTS.kimi.launch = kimi;
  });

  await runChecks(
    ["opencode", "kimi"],
    {
      opencode: { program: true, acp: true, acpVersion: "2.0.18" },
      kimi: { program: true, acp: true, acpVersion: "2.3.0" },
    },
    10_000,
  );
  const checks = readChecks();
  assert.equal(checks.opencode?.login, "ok");
  assert.equal(checks.opencode?.version, "2.0.18");
  assert.equal(checks.kimi?.login, "ok");
  assert.equal(checks.kimi?.version, "2.3.0");
});

test("a check leaves a session the agent cannot delete (M9-4)", async (t) => {
  const dir = await tempDir(t);
  const record = join(dir, "requests.jsonl");
  assert.deepEqual(await checkAgent(mock("--record", record), setup()), {
    login: "ok",
  });
  const methods = (await readFile(record, "utf8"))
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { method: string }).method);
  assert.deepEqual(methods, ["initialize", "session/new"]);
});

test("a temporary folder that cannot be made is unknown, not a throw", async (t) => {
  // Windows reads TEMP and TMP, Unix reads TMPDIR.
  const names = ["TMPDIR", "TEMP", "TMP"] as const;
  const before = names.map((name) => process.env[name]);
  const missing = join(await tempDir(t), "missing");
  for (const name of names) process.env[name] = missing;
  t.after(() => {
    names.forEach((name, i) => {
      const value = before[i];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  });

  assert.deepEqual(await checkAgent(mock(), setup(), 100), {
    login: "unknown",
    failed: "error",
  });
});

// `chmod` does not stop root, so as root the folder is removed after all.
test("a temporary folder that cannot be removed does not fail the check", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root can remove any folder"),
}, async (t) => {
  const dir = await tempDir(t);
  const record = join(dir, "requests.jsonl");
  assert.deepEqual(
    await checkAgent(
      mock("--scenario", "models", "--record", record, "--lock-cwd"),
      setup(),
    ),
    {
      models: [
        { id: "mock/fast", name: "Fast" },
        { id: "mock/smart", name: "Smart" },
      ],
      model: "mock/fast",
      login: "ok",
    },
  );

  const requests = (await readFile(record, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { cwd: string });
  const cwd = requests[0]?.cwd;
  assert.ok(cwd);
  // Best effort means the check still answers, even when cleanup could not.
  assert.equal(existsSync(cwd), true);
  for (const path of [join(cwd, "locked"), cwd]) {
    try {
      await chmod(path, 0o700);
    } catch {
      // The locked folder or the check folder may already be gone.
    }
  }
  await rm(cwd, { recursive: true, force: true });
});

test("stopping checks cancels them without saving an unknown result", async (t) => {
  await stateHome(t);
  noteSession("opencode", {
    login: "ok",
    models: [{ id: "kept", name: "Kept" }],
    model: "kept",
  });
  const dir = await tempDir(t);
  const record = join(dir, "requests.jsonl");
  const launch = AGENTS.opencode.launch;
  AGENTS.opencode.launch = mock(
    "--scenario",
    "silent-session",
    "--record",
    record,
  );
  t.after(() => {
    AGENTS.opencode.launch = launch;
  });

  const checking = runChecks(
    ["opencode"],
    { opencode: { program: true, acp: true, acpVersion: "2.0.18" } },
    10_000,
  );
  await until("the check to start", () => existsSync(record));
  await stopChecks();
  await checking;

  const saved = readChecks().opencode;
  assert.equal(saved?.login, "ok");
  assert.deepEqual(saved?.models, [{ id: "kept", name: "Kept" }]);
  assert.equal(saved?.model, "kept");
});

test("a load gives a login state only where a load needs a login (M9-4b)", () => {
  const needs = { ...setup(), loadNeedsLogin: true as const };
  assert.deepEqual(sessionSeen(needs, [], true), { login: "ok" });
  // A load that needed a login is the proof where the agent says nothing
  // else. An agent with a notice is believed instead: the notice comes
  // during the load, and an `ok` here would land after it and overwrite it.
  assert.deepEqual(sessionSeen({ ...needs, loginSignal: "none" }, [], true), {
    login: "ok",
  });
  assert.deepEqual(
    sessionSeen({ ...needs, loginSignal: "notice" }, [], true),
    {},
  );
  assert.deepEqual(sessionSeen(setup(), [], true), {});
  assert.deepEqual(sessionSeen(setup(), [], false), { login: "ok" });
  // The registry marks the two agents measured to refuse a logged-out load.
  const marked = Object.entries(AGENTS).filter(
    ([, a]) => a.setup?.loadNeedsLogin,
  );
  assert.deepEqual(marked.map(([id]) => id).sort(), ["codex", "kimi"]);
  for (const [id, a] of marked) {
    assert.ok(a.setup, id);
    assert.deepEqual(sessionSeen(a.setup, [], true), { login: "ok" }, id);
  }
});

test("a logged-out or unknown agent with no model list settles; one logged in is due (M9-4)", () => {
  const s = allReady();
  const checks = fresh(s);
  for (const id of ["pi", "kimi", "copilot"]) delete checks[id]?.models;
  const kimi = checks.kimi;
  const copilot = checks.copilot;
  assert.ok(kimi && copilot);
  kimi.login = "logged_out";
  copilot.login = "unknown";
  // pi says ok with no list: its list is what is missing.
  assert.deepEqual(dueForCheck(s, checks, false), ["pi"]);
});

test("a checks.json that cannot be written never fails a check or a session (M9-4)", async (t) => {
  const home = await stateHome(t);
  // The write goes through `checks.json.tmp`: a folder there makes it fail,
  // for root too.
  await mkdir(join(home, "kapelle"), { mode: 0o700 });
  await mkdir(join(home, "kapelle", "checks.json.tmp"));
  const launch = AGENTS.opencode.launch;
  AGENTS.opencode.launch = mock("--scenario", "models");
  t.after(() => {
    AGENTS.opencode.launch = launch;
  });
  await runChecks(
    ["opencode"],
    { opencode: { program: true, acp: true, acpVersion: "2.0.18" } },
    10_000,
  );
  noteSession("opencode", { login: "ok" });
  assert.deepEqual(readChecks(), {});
});

test("a models-only session during a check keeps the login the check measured (M9-4)", async (t) => {
  await stateHome(t);
  noteSession("opencode", { login: "logged_out" });
  // The check's agent waits at `initialize` until a second file is in
  // `barrier`, so the session report below lands while it runs.
  const barrier = await tempDir(t);
  const launch = AGENTS.opencode.launch;
  AGENTS.opencode.launch = mock(
    "--scenario",
    "models",
    "--barrier",
    barrier,
    "--barrier-count",
    "2",
  );
  t.after(() => {
    AGENTS.opencode.launch = launch;
  });

  const checking = runChecks(
    ["opencode"],
    { opencode: { program: true, acp: true, acpVersion: "2.0.18" } },
    10_000,
  );
  await until(
    "the check to start",
    async () => (await readdir(barrier)).length > 0,
  );
  // A revive's `session/load`: models, and no login state.
  noteSession("opencode", {
    models: [{ id: "loaded", name: "Loaded" }],
    model: "loaded",
  });
  await writeFile(join(barrier, "go"), "");
  await checking;

  const saved = readChecks().opencode;
  // The session wins the fields it gave; the check wins the login.
  assert.equal(saved?.login, "ok");
  assert.deepEqual(saved?.models, [{ id: "loaded", name: "Loaded" }]);
  assert.equal(saved?.model, "loaded");
  assert.equal(saved?.version, "2.0.18");
});

test("a failed check keeps the saved models, and a later session clears the failure (M9-4)", async (t) => {
  await stateHome(t);
  noteSession("opencode", {
    login: "ok",
    models: [{ id: "kept", name: "Kept" }],
    model: "kept",
  });
  const launch = AGENTS.opencode.launch;
  AGENTS.opencode.launch = mock("--scenario", "silent-session");
  t.after(() => {
    AGENTS.opencode.launch = launch;
  });
  await runChecks(
    ["opencode"],
    { opencode: { program: true, acp: true, acpVersion: "2.0.18" } },
    300,
  );
  // The failure is shown, not hidden: the login is unknown. The models stay:
  // a check that failed did not disprove them.
  const failed = readChecks().opencode;
  assert.equal(failed?.login, "unknown");
  assert.equal(failed?.failed, "timeout");
  assert.deepEqual(failed?.models, [{ id: "kept", name: "Kept" }]);
  assert.equal(failed?.model, "kept");
  assert.deepEqual(checkFields("opencode", failed).loginHint, undefined);
  assert.equal(checkFields("opencode", failed).checkFailed, "timeout");

  // A models-only report (a revive's load) says nothing about the login,
  // so the mark that explains the `unknown` stays.
  noteSession("opencode", { models: [{ id: "new", name: "New" }] });
  assert.equal(readChecks().opencode?.failed, "timeout");

  // A real session that reports a login says the agent works again.
  noteSession("opencode", { login: "ok" });
  assert.equal(readChecks().opencode?.failed, undefined);
});

test("a models-only session during a failed check keeps the failed mark (M9-4)", async (t) => {
  await stateHome(t);
  noteSession("opencode", { login: "logged_out" });
  const launch = AGENTS.opencode.launch;
  AGENTS.opencode.launch = mock("--scenario", "silent-session");
  t.after(() => {
    AGENTS.opencode.launch = launch;
  });
  const checking = runChecks(
    ["opencode"],
    { opencode: { program: true, acp: true, acpVersion: "2.0.18" } },
    300,
  );
  noteSession("opencode", { models: [{ id: "loaded", name: "Loaded" }] });
  await checking;
  const saved = readChecks().opencode;
  // The session wins the models; the failure still explains the login.
  assert.equal(saved?.login, "unknown");
  assert.equal(saved?.failed, "timeout");
  assert.deepEqual(saved?.models, [{ id: "loaded", name: "Loaded" }]);
});

test("each result is saved when its own check ends, and a timed-out one is still a failed check (#646)", async (t) => {
  await stateHome(t);
  const opencode = AGENTS.opencode.launch;
  const kimi = AGENTS.kimi.launch;
  AGENTS.opencode.launch = mock("--scenario", "models");
  // kimi never answers `session/new`, so it runs to its limit.
  AGENTS.kimi.launch = mock("--scenario", "silent-session");
  t.after(() => {
    AGENTS.opencode.launch = opencode;
    AGENTS.kimi.launch = kimi;
  });

  const heard: string[] = [];
  const checking = runChecks(
    ["opencode", "kimi"],
    {
      opencode: { program: true, acp: true, acpVersion: "2.0.18" },
      kimi: { program: true, acp: true, acpVersion: "2.3.0" },
    },
    2000,
    (id) => heard.push(id),
  );
  // opencode's check ends first, and its result is saved while kimi's runs.
  await until("opencode's result", () => heard.includes("opencode"));
  assert.equal(readChecks().opencode?.login, "ok");
  assert.deepEqual(readChecks().opencode?.models, [
    { id: "mock/fast", name: "Fast" },
    { id: "mock/smart", name: "Smart" },
  ]);
  assert.equal(readChecks().kimi, undefined);

  await checking;
  assert.deepEqual(heard, ["opencode", "kimi"]);
  const failed = readChecks().kimi;
  assert.equal(failed?.login, "unknown");
  assert.equal(failed?.failed, "timeout");
  assert.equal(checkFields("kimi", failed).checkFailed, "timeout");
});

test("a reply merges only what a room reported over a check's own result (#646)", async (t) => {
  await stateHome(t);
  t.mock.timers.enable({ apis: ["Date"] });
  const at = (seconds: number) =>
    Date.parse("2026-06-01T00:00:00.000Z") + seconds * 1000;
  const iso = (seconds: number) => new Date(at(seconds)).toISOString();
  const mine: AgentCheck = {
    checkedAt: iso(10),
    version: "2.0.18",
    login: "ok",
  };
  // The file is older: the check's own conclusion.
  const stale: AgentCheck = {
    checkedAt: iso(0),
    login: "logged_out",
  };
  assert.equal(entryForReply(mine, stale, "opencode")?.login, "ok");
  assert.equal(entryForReply(undefined, stale, "opencode"), stale);
  assert.equal(entryForReply(mine, undefined, "opencode"), mine);
  // A file entry a later check wrote is newer all through.
  const laterCheck: AgentCheck = {
    checkedAt: iso(20),
    login: "logged_out",
    failed: "timeout",
  };
  assert.equal(entryForReply(mine, laterCheck, "opencode"), laterCheck);
  // A room's report before the check does not hide a later check's entry.
  t.mock.timers.setTime(at(11));
  noteSession("kimi", { login: "logged_out" });
  assert.equal(entryForReply(mine, laterCheck, "kimi"), laterCheck);

  // A room's login report before the check, then a models-only report after
  // it: only the models are newer, and the stale login must not come back.
  t.mock.timers.setTime(at(9));
  noteSession("pi", { login: "logged_out" });
  const models = [{ id: "live", name: "Live" }];
  t.mock.timers.setTime(at(12));
  noteSession("pi", { models, model: "live" });
  const merged = entryForReply(mine, readChecks().pi, "pi");
  assert.equal(merged?.login, "ok");
  assert.equal(merged?.failed, undefined);
  assert.deepEqual(merged?.models, models);
  assert.equal(merged?.model, "live");
  assert.equal(merged?.version, "2.0.18");
  assert.equal(merged?.checkedAt, iso(12));

  // A room that reported its login and then its models, both after the
  // check, wins both: the models report does not forget the login.
  t.mock.timers.setTime(at(13));
  noteSession("claude", { login: "logged_out" });
  t.mock.timers.setTime(at(14));
  noteSession("claude", { models, model: "live" });
  const said = entryForReply(mine, readChecks().claude, "claude");
  assert.equal(said?.login, "logged_out");
  assert.deepEqual(said?.models, models);
  assert.equal(said?.model, "live");
  assert.equal(said?.version, "2.0.18");
  assert.equal(said?.checkedAt, iso(14));

  // The same with the models report first and the login report after it.
  t.mock.timers.setTime(at(15));
  noteSession("codex", { models, model: "live" });
  t.mock.timers.setTime(at(16));
  noteSession("codex", { login: "logged_out" });
  const reverse = entryForReply(mine, readChecks().codex, "codex");
  assert.equal(reverse?.login, "logged_out");
  assert.deepEqual(reverse?.models, models);
  assert.equal(reverse?.checkedAt, iso(16));
});
