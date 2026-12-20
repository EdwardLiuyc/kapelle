/**
 * M1a-5 acceptance tests — issue #13.
 *
 * The resolver is a pure function, so it is tested as one: a truth table over
 * `task > run > harness > default`, the `maxMode` ceiling, and `safe`'s
 * override of `allowReadOutsideRoot`. Negotiation is tested against a stub
 * agent, because what is under test is *whether we call*, not what the call
 * looks like on the wire — that lives in `protocol/tests/agent.test.ts`.
 */

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { type TestContext, test } from "node:test";

import type { AcpAgent } from "../../protocol/agent.ts";
import type { AgentEntry } from "../../protocol/registry.ts";
import type { ToolKind } from "../../protocol/types.ts";
import {
  makeAskPolicy,
  negotiateMode,
  negotiateSafeMode,
  policyFor,
  READ_ONLY_KINDS,
  resolvePolicy,
  safePolicy,
} from "../policy.ts";

// --- precedence --------------------------------------------------------------

const HARNESS = { name: "h", mode: "safe", maxMode: "auto" } as const;

test("mode resolves task > run > harness > default", () => {
  const cases: [string, Parameters<typeof resolvePolicy>[0], string][] = [
    [
      "task wins over everything",
      { task: { mode: "auto" }, run: { mode: "ask" }, harness: HARNESS },
      "auto",
    ],
    [
      "run wins with no task",
      { run: { mode: "ask" }, harness: HARNESS },
      "ask",
    ],
    ["harness wins with neither", { harness: HARNESS }, "safe"],
    ["default with no layers at all", {}, "ask"],
  ];

  for (const [why, layers, expected] of cases) {
    assert.equal(resolvePolicy(layers).mode, expected, why);
  }
});

test("allowReadOutsideRoot resolves down the same chain", () => {
  const layered = { harness: { ...HARNESS, allowReadOutsideRoot: true } };

  assert.equal(
    resolvePolicy({ ...layered, run: { mode: "auto" } }).allowReadOutsideRoot,
    true,
    "harness value survives when nothing above it asks",
  );
  assert.equal(
    resolvePolicy({
      ...layered,
      run: { mode: "auto", allowReadOutsideRoot: false },
    }).allowReadOutsideRoot,
    false,
    "run overrides the harness",
  );
  assert.equal(
    resolvePolicy({
      ...layered,
      task: { mode: "auto", allowReadOutsideRoot: false },
      run: { allowReadOutsideRoot: true },
    }).allowReadOutsideRoot,
    false,
    "task overrides the run",
  );
  assert.equal(
    resolvePolicy({}).allowReadOutsideRoot,
    false,
    "the default is the contained one",
  );
});

// --- safe's override ---------------------------------------------------------

test("safe forces allowReadOutsideRoot false however it was asked for", () => {
  for (const layers of [
    { task: { mode: "safe" as const, allowReadOutsideRoot: true } },
    { run: { mode: "safe" as const }, task: { allowReadOutsideRoot: true } },
    {
      harness: { ...HARNESS, allowReadOutsideRoot: true },
      run: { mode: "safe" as const },
    },
  ]) {
    const out = resolvePolicy(layers);
    assert.equal(out.mode, "safe");
    assert.equal(out.allowReadOutsideRoot, false);
  }

  // The override is `safe`'s alone — the other modes carry what was asked.
  assert.equal(
    resolvePolicy({ task: { mode: "ask", allowReadOutsideRoot: true } })
      .allowReadOutsideRoot,
    true,
  );
  assert.equal(
    resolvePolicy({ task: { mode: "auto", allowReadOutsideRoot: true } })
      .allowReadOutsideRoot,
    true,
  );
});

// --- the ceiling -------------------------------------------------------------

test("a mode above maxMode is an error naming both values, not a downgrade", () => {
  const harness = { name: "copilot", maxMode: "ask" as const };

  assert.throws(
    () => resolvePolicy({ run: { mode: "auto" }, harness }),
    (err: Error) => {
      assert.match(err.message, /"auto"/, "names what was asked for");
      assert.match(err.message, /"ask"/, "names the ceiling");
      assert.match(err.message, /copilot/, "names the harness");
      return true;
    },
  );

  // At the ceiling and below it, nothing is raised and nothing is rewritten.
  assert.equal(resolvePolicy({ run: { mode: "ask" }, harness }).mode, "ask");
  assert.equal(resolvePolicy({ run: { mode: "safe" }, harness }).mode, "safe");
});

test("an unknown mode is rejected rather than carried", () => {
  // The value arrives from a CLI flag or a JSON run file, so the compiler
  // never saw it. That is the whole reason for a runtime check — and it must
  // test own properties, or Object.prototype names like "toString" slip
  // through and silently run as safe.
  for (const mode of ["yolo", "toString", "constructor"]) {
    assert.throws(
      () => resolvePolicy({ run: { mode: mode as "safe" } }),
      new RegExp(`unknown mode "${mode}"`),
    );
  }
});

// --- policies ----------------------------------------------------------------

test("safe allows exactly the read-only kinds", async () => {
  for (const kind of READ_ONLY_KINDS) {
    assert.equal(
      await safePolicy({
        agent: "a",
        toolCall: { title: "t", kind },
        options: [],
      }),
      true,
      `${kind} is read-only`,
    );
  }
  for (const kind of ["edit", "delete", "move", "execute", "other"] as const) {
    assert.equal(
      await safePolicy({
        agent: "a",
        toolCall: { title: "t", kind },
        options: [],
      }),
      false,
      `${kind} mutates`,
    );
  }
});

test("ask falls back to safe, since a policy cannot invent a TTY", async () => {
  assert.equal(policyFor("ask"), policyFor("safe"));
});

test("only auto answers for the session; safe and ask answer once (M12-4)", async () => {
  const req = (kind: ToolKind) => ({
    agent: "a",
    toolCall: { title: "t", kind },
    options: [],
  });
  assert.deepEqual(await policyFor("auto")(req("delete")), {
    allow: true,
    scope: "session",
  });
  assert.equal(await policyFor("safe")(req("read")), true);
  const input = new PassThrough();
  const asker = makeAskPolicy({ input, output: new PassThrough() });
  try {
    assert.equal(await asker.policy(req("read")), true);
    const answer = asker.policy(req("edit"));
    input.write("y\n");
    assert.equal(await answer, true);
  } finally {
    asker.close();
  }
});

// --- negotiation -------------------------------------------------------------

/** Only `name` and `setMode` are reachable from `negotiateMode`. */
function stubAgent(setMode: (id: string) => Promise<unknown>): {
  agent: AcpAgent;
  calls: string[];
} {
  const calls: string[] = [];
  const agent = {
    name: "stub",
    setMode: (id: string) => {
      calls.push(id);
      return setMode(id);
    },
  } as unknown as AcpAgent;
  return { agent, calls };
}

const MEASURED = {
  launch: { command: "x" },
  measured: { modeMap: { safe: "plan", ask: "build", auto: "build" } },
} as unknown as AgentEntry;

test("safe negotiates; ask and auto do not", async () => {
  const { agent, calls } = stubAgent(async () => ({}));

  assert.equal(await negotiateSafeMode(agent, MEASURED, "safe"), null);
  assert.deepEqual(calls, ["plan"], "the harness-side id, not our mode name");

  assert.equal(await negotiateSafeMode(agent, MEASURED, "ask"), null);
  assert.equal(await negotiateSafeMode(agent, MEASURED, "auto"), null);
  assert.deepEqual(calls, ["plan"], "no id is sent for the other two modes");
});

test("negotiateMode sends safe's id, or ask's for ask and auto, never auto's", async () => {
  const { agent, calls } = stubAgent(async () => ({}));
  const auto = {
    launch: { command: "x" },
    measured: { modeMap: { safe: "plan", ask: "default", auto: "bypass" } },
  } as unknown as AgentEntry;

  for (const mode of ["safe", "ask", "auto"] as const) {
    assert.equal(await negotiateMode(agent, auto, mode), null);
  }
  assert.deepEqual(calls, ["plan", "default", "default"]);
});

test("an unmeasured harness is skipped, loudly, and the run continues", async () => {
  const { agent, calls } = stubAgent(async () => ({}));
  const unmeasured = { launch: { command: "x" } } as AgentEntry;

  const warning = await negotiateSafeMode(agent, unmeasured, "safe");
  assert.match(String(warning), /not negotiated/);
  assert.deepEqual(calls, [], "nothing is guessed at");
});

test("a measured harness with no modeMap is skipped too", async () => {
  const { agent, calls } = stubAgent(async () => ({}));
  const noSafetyModes = {
    launch: { command: "pi-acp" },
    measured: {
      shell: "internal",
      argvChannel: "notification",
      asksPermission: false,
      usage: "absent",
      measuredOn: { version: "0.0.33", date: "2026-09-09" },
    },
  } as AgentEntry;

  const warning = await negotiateSafeMode(agent, noSafetyModes, "safe");
  assert.match(String(warning), /not negotiated/);
  assert.deepEqual(
    calls,
    [],
    "a thinking-effort mode must not be sent as if it were a safety mode",
  );
});

test("a failed set_mode warns rather than killing the run", async () => {
  const { agent } = stubAgent(async () => {
    throw new Error("-32602 invalid modeId\x1b]52;c;aGFja2Vk\x07\nfake line");
  });

  const warning = await negotiateSafeMode(agent, MEASURED, "safe");
  assert.match(String(warning), /-32602/, "the harness's own reason survives");
  assert.match(String(warning), /filtering only/);
  // ...but cleaned, and on one line (#229).
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape is the subject.
  assert.doesNotMatch(String(warning), /[\x1b\x07\n]/);
});

// --- the ask prompt ------------------------------------------------------------

/** Streams readline treats as a terminal, so ^C is a key it reports as SIGINT. */
function fakeTerminal(): { input: PassThrough; output: PassThrough } {
  return {
    input: Object.assign(new PassThrough(), { isTTY: true }),
    output: Object.assign(new PassThrough(), { isTTY: true }),
  };
}

/** Records SIGINT calls, and lets other process.kill calls reach the real kill. */
function captureSigintKills(
  t: TestContext,
  onSigint?: () => void,
): unknown[][] {
  const sent: unknown[][] = [];
  const realKill = process.kill.bind(process);
  t.mock.method(process, "kill", (pid: number, signal?: string | number) => {
    if (signal === "SIGINT") {
      sent.push([pid, signal]);
      onSigint?.();
      return true;
    }
    return realKill(pid, signal);
  });
  return sent;
}

/**
 * Leaves `listener` as the only SIGINT listener, or none, until the test ends.
 * The test runner can have its own: with `--test-isolation=none` it ends the run.
 */
function onlySigint(t: TestContext, listener?: () => void): void {
  const saved = process.rawListeners("SIGINT") as NodeJS.SignalsListener[];
  process.removeAllListeners("SIGINT");
  if (listener) process.on("SIGINT", listener);
  t.after(() => {
    process.removeAllListeners("SIGINT");
    for (const l of saved) process.on("SIGINT", l);
  });
}

function askOnce(asker: ReturnType<typeof makeAskPolicy>): void {
  // Ctrl+C never answers the question; `close` ends it unanswered.
  void asker.policy({
    agent: "h",
    toolCall: { title: "t", kind: "edit" },
    options: [],
  });
}

test("the SIGINT kill capture delegates other process.kill calls (D17)", (t) => {
  captureSigintKills(t);
  assert.throws(() => process.kill(process.pid, "NOT_A_SIGNAL"), {
    code: "ERR_UNKNOWN_SIGNAL",
  });
});

test("ask hands Ctrl+C to the installed SIGINT handler and sends no signal (D17)", {
  // The wait ends only once the handler runs, so a regression that never emits
  // SIGINT would hang this file rather than fail it. Bound it.
  timeout: 5_000,
}, async (t) => {
  let markHandled = () => {};
  const signalHandled = new Promise<void>((resolve) => {
    markHandled = () => resolve();
  });
  onlySigint(t, markHandled);
  const sent = captureSigintKills(t);

  const { input, output } = fakeTerminal();
  const asker = makeAskPolicy({ input, output });
  t.after(() => asker.close());
  askOnce(asker);
  input.write("\x03");
  await signalHandled;

  assert.deepEqual(sent, [], "no signal was sent");
});

test("ask sends SIGINT to itself when no SIGINT handler is installed (D17)", {
  // Same bound: the wait ends only when the self-signal is recorded.
  timeout: 5_000,
}, async (t) => {
  onlySigint(t);
  assert.equal(process.listenerCount("SIGINT"), 0);
  let markKilled = () => {};
  const signalSent = new Promise<void>((resolve) => {
    markKilled = () => resolve();
  });
  const sent = captureSigintKills(t, markKilled);

  const { input, output } = fakeTerminal();
  const asker = makeAskPolicy({ input, output });
  t.after(() => asker.close());
  askOnce(asker);
  input.write("\x03");
  await signalSent;

  assert.deepEqual(sent, [[process.pid, "SIGINT"]]);
});

test("the ask prompt draws the harness's title and kind with no escape sequence and on one line (#229)", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let shown = "";
  output.on("data", (b) => {
    shown += String(b);
  });
  const asker = makeAskPolicy({ input, output });
  const bad = "safe.txt\x1b[2K\r\x1b]52;c;aGFja2Vk\x07\n  allow? [y/N] ";
  const answered = asker.policy({
    agent: "h",
    toolCall: { title: bad, kind: "edit\x1b[2J" as "edit" },
    options: [],
  });
  input.write("n\n");
  assert.equal(await answered, false);
  asker.close();

  // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape is the subject.
  assert.doesNotMatch(shown, /[\x1b\x07\r]/);
  assert.equal(
    shown.match(/allow\? \[y\/N\]/g)?.length,
    2,
    "one real, one inline",
  );
  assert.equal(shown.split("\n").length, 3, "the title added no line");
});
