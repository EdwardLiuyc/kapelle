/**
 * M1a-3 acceptance tests — issue #11.
 *
 * Everything here is driven by a real subprocess over real stdio rather than
 * by poking at internals, because every decision under test is about what does
 * or does not reach the wire.
 *
 * Covered so far: the per-request timeout (#62 B1), the in-flight prompt guard
 * (#62 R5), the whole `PromptResponse` (#62 B3), the cancel-intent event
 * (#62 R4), stderr capture on death, `#guardPath` containment, `#guardWrite`'s
 * no-ask refusal and its reuse of an approved edit decision bound to that
 * decision's shown text (#310), the toolCall-id lookup's parity with the
 * pre-port client, a finished call that keeps its title and kind but not its
 * input (#163), the handshake's version/auth handling, and exact read ranges.
 * A finished call's kept title is also cut at `KEPT_TITLE` (M12-11).
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";

import {
  MOCK_AGENT,
  removeAfter,
  unixOnly,
  until,
  windowsOnly,
} from "../../integration/helpers.ts";
import type { Policy } from "../agent.ts";
import { AcpAgent, KEPT_TITLE, SpawnError } from "../agent.ts";

/**
 * The structural shape a test needs from an emitted event. Declared here
 * rather than imported, so the client is not forced to export a name whose
 * only consumer is this file.
 */
type CapturedEvent = {
  agent: string;
  update: { sessionUpdate: string; sessionId?: string };
};

/** Every event except the harness's own spawn and exit (M2-4), which bracket
 *  every run and are covered by their own test. */
const turnEvents = (events: CapturedEvent[]) =>
  events.filter((e) => !e.update.sessionUpdate.startsWith("_client_harness_"));

/** What the policy is handed, structurally. Same reasoning as above. */
type CapturedToolCall = { title: string; kind: string };

/**
 * Announces a `tool_call` that omits `toolCallId`, then asks permission with a
 * `toolCall` that also omits it.
 *
 * Malformed against the schema, which requires the field — but `toolCallId` is
 * a cast off the wire and never validated, so this is reachable from a
 * non-conformant harness. The pre-port client stored under key `undefined` and
 * found it again; the port briefly keyed on `""` and missed.
 */
const PERMISSION_WITHOUT_ID = [
  'let buf = "";',
  "let nextId = 2000;",
  "const pending = new Map();",
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
  '    else if (msg.method === "session/new")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } });',
  '    else if (msg.method === "debug/permission") {',
  "      write({",
  '        jsonrpc: "2.0",',
  '        method: "session/update",',
  "        params: {",
  '          sessionId: "s1",',
  "          update: {",
  '            sessionUpdate: "tool_call",',
  '            title: "Read foo",',
  '            kind: "read",',
  "          },",
  "        },",
  "      });",
  "      const rid = nextId++;",
  "      pending.set(rid, msg.id);",
  "      write({",
  '        jsonrpc: "2.0",',
  "        id: rid,",
  '        method: "session/request_permission",',
  "        params: {",
  '          sessionId: "s1",',
  "          toolCall: {},",
  '          options: [{ optionId: "ok", name: "Allow", kind: "allow_once" }],',
  "        },",
  "      });",
  "    } else if (msg.id !== undefined && pending.has(msg.id)) {",
  "      const probeId = pending.get(msg.id);",
  "      pending.delete(msg.id);",
  '      write({ jsonrpc: "2.0", id: probeId, result: { answered: true } });',
  "    }",
  "  }",
  "});",
].join("\n");

/** Accepts the pipe, reads stdin, and answers nothing, ever. */
const HANGS_FOREVER = "process.stdin.resume();";

/**
 * Records the `initialize` params, answers the handshake, and returns the
 * recorded params on request. Exists so the package identity on the wire is
 * pinned without reaching into `AcpAgent`'s private outbound queue.
 */
const INITIALIZE_PROBE = [
  'let buf = "";',
  "let initParams = null;",
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize") {',
  "      initParams = msg.params;",
  '      write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
  '    } else if (msg.method === "debug/init_client_info") {',
  '      write({ jsonrpc: "2.0", id: msg.id, result: initParams ?? {} });',
  "    }",
  "  }",
  "});",
].join("\n");

/** Answers only `initialize`, with the JSON result supplied in argv[1]. */
const HANDSHAKE_REPLY = [
  'let buf = "";',
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: JSON.parse(process.argv[1]) });',
  "  }",
  "});",
].join("\n");

/**
 * Accepts the pipe, explains itself on stderr, then dies during the handshake.
 *
 * The shape is copied from the real measurement in issue #11: node's
 * MODULE_NOT_FOUND banner puts the actionable line near the head and leaves
 * frames after it, which is why a tail-only window would have lost it.
 */
const DIES_MID_HANDSHAKE = [
  "process.stdin.resume();",
  "setTimeout(() => {",
  '  console.error("node:internal/modules/cjs/loader:1568");',
  "  console.error(\"Error: Cannot find module '/nonexistent/preload.js'\");",
  '  console.error("    at Module._resolveFilename (node:internal/modules/cjs/loader:1564:15)");',
  '  console.error("Node.js v24.20.0");',
  "  process.exit(1);",
  "}, 60);",
].join("\n");

/**
 * A minimal scripted harness: answers the handshake immediately, delays the
 * turn by `promptDelayMs`, and counts every `session/prompt` it actually
 * received so a test can prove a refused prompt never reached the wire.
 *
 * Written without imports so it behaves the same whether node treats `--eval`
 * input as CommonJS or ESM.
 */
function scriptedAgent(promptDelayMs: number): string {
  return [
    'let buf = "";',
    "let promptCount = 0;",
    "let cancelCount = 0;",
    "const send = (id, result) =>",
    "  process.stdout.write(",
    '    JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n",',
    "  );",
    'process.stdin.on("data", (chunk) => {',
    "  buf += chunk;",
    "  let nl;",
    '  while ((nl = buf.indexOf("\\n")) >= 0) {',
    "    const line = buf.slice(0, nl);",
    "    buf = buf.slice(nl + 1);",
    "    if (!line.trim()) continue;",
    "    const msg = JSON.parse(line);",
    '    if (msg.method === "initialize") send(msg.id, { protocolVersion: 1 });',
    '    else if (msg.method === "session/new") send(msg.id, { sessionId: "s1" });',
    '    else if (msg.method === "debug/prompt_count")',
    "      send(msg.id, { count: promptCount });",
    '    else if (msg.method === "session/cancel") cancelCount += 1;',
    '    else if (msg.method === "debug/cancel_count")',
    "      send(msg.id, { count: cancelCount });",
    '    else if (msg.method === "session/prompt") {',
    "      promptCount += 1;",
    "      const reply = {",
    '        stopReason: "end_turn",',
    "        usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33 },",
    '        _meta: { "_claude/rateLimit": "ok" },',
    "      };",
    `      setTimeout(() => send(msg.id, reply), ${promptDelayMs});`,
    "    }",
    "  }",
    "});",
  ].join("\n");
}

/**
 * A harness that turns `debug/fs` into a real `fs/*` request aimed back at us,
 * then reports what the client answered. `#guardPath` is private, so this
 * exercises it through the entry point that actually reaches it in production.
 */
const FS_PROBE = [
  'let buf = "";',
  "let nextId = 1000;",
  "const pending = new Map();",
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
  '    else if (msg.method === "debug/fs") {',
  "      const rid = nextId++;",
  "      pending.set(rid, msg.id);",
  "      const params = {",
  '        sessionId: "s1",',
  "        path: msg.params.path,",
  "        line: msg.params.line,",
  "        limit: msg.params.limit,",
  "      };",
  '      if (msg.params.write) params.content = "written by the agent";',
  "      write({",
  '        jsonrpc: "2.0",',
  "        id: rid,",
  '        method: msg.params.write ? "fs/write_text_file" : "fs/read_text_file",',
  "        params,",
  "      });",
  "    } else if (msg.id !== undefined && pending.has(msg.id)) {",
  "      const probeId = pending.get(msg.id);",
  "      pending.delete(msg.id);",
  "      write({",
  '        jsonrpc: "2.0",',
  "        id: probeId,",
  "        result: {",
  "          refused: msg.error !== undefined,",
  "          message: msg.error ? msg.error.message : null,",
  "          content: msg.result ? msg.result.content : null,",
  "        },",
  "      });",
  "    }",
  "  }",
  "});",
].join("\n");

type FsProbe = {
  refused: boolean;
  message: string | null;
  content: string | null;
};

async function guardAgent(
  t: TestContext,
  root: string,
  allowReadOutsideRoot = false,
): Promise<AcpAgent> {
  const agent = new AcpAgent({
    name: "fs-probe",
    command: process.execPath,
    args: ["-e", FS_PROBE],
    cwd: root,
    allowReadOutsideRoot,
    requestTimeoutMs: 5_000,
    // Allow-all, so this suite tests the path guard alone. Since M1b-6 a write
    // also passes the policy, and the default is DENY_ALL — without this every
    // case below would pass for the wrong reason. The policy half has its own
    // suite in `protocol/tests/hostile.test.ts`.
    policy: () => true,
  });
  t.after(() => agent.stop());
  await agent.start();
  return agent;
}

function probe(
  agent: AcpAgent,
  path: string,
  write = false,
  range: { line?: number; limit?: number } = {},
): Promise<FsProbe> {
  return agent.request<FsProbe>("debug/fs", { path, write, ...range });
}

/**
 * A temp directory that removes itself when the test ends, however it ends.
 * Without this the guard suite leaves `acp-guard-*` / `acp-outside-*` behind on
 * every run.
 */
async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  removeAfter(t, dir);
  return dir;
}

// --- toolCall lookup parity with the pre-port client --------------------------

test("a tool_call that omits its id is still found when permission is asked", async (t) => {
  const seen: CapturedToolCall[] = [];
  const agent = new AcpAgent({
    name: "no-id",
    command: process.execPath,
    args: ["-e", PERMISSION_WITHOUT_ID],
    requestTimeoutMs: 5_000,
    policy: (req) => {
      seen.push(req.toolCall);
      return true;
    },
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();
  await agent.request("debug/permission", {});

  assert.equal(seen.length, 1, "the policy must be consulted exactly once");
  // Keying the map on "" instead of undefined made these fall back to
  // "(untitled tool call)" and "other", so the policy judged a call it could
  // not see. That is the divergence this pins.
  assert.equal(seen[0].title, "Read foo");
  assert.equal(seen[0].kind, "read");
});

// --- a finished call keeps no input (#163) -----------------------------------

/**
 * Sends `debug/update`'s params as a `session/update`, and turns `debug/ask`
 * into a permission request that carries only a `toolCallId`. The update line
 * goes out before the reply, so it is handled before the call returns. A
 * `session/prompt` is answered only on `debug/end`, so a test decides when
 * its turn ends.
 */
const TOOL_CALL_PROBE = [
  'let buf = "";',
  "let nextId = 3000;",
  "let turn;",
  "const pending = new Map();",
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
  '    else if (msg.method === "session/new")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } });',
  '    else if (msg.method === "session/prompt") turn = msg.id;',
  '    else if (msg.method === "debug/end") {',
  '      process.env.PROBE_FAIL_PROMPT === "1"',
  "        ? write({",
  '            jsonrpc: "2.0",',
  "            id: turn,",
  '            error: { code: -32000, message: "turn failed" },',
  "          })",
  '        : write({ jsonrpc: "2.0", id: turn, result: { stopReason: "end_turn" } });',
  '      write({ jsonrpc: "2.0", id: msg.id, result: {} });',
  '    } else if (msg.method === "debug/update") {',
  "      write({",
  '        jsonrpc: "2.0",',
  '        method: "session/update",',
  '        params: { sessionId: "s1", update: msg.params },',
  "      });",
  '      write({ jsonrpc: "2.0", id: msg.id, result: {} });',
  '    } else if (msg.method === "debug/ask") {',
  "      const rid = nextId++;",
  "      pending.set(rid, msg.id);",
  "      write({",
  '        jsonrpc: "2.0",',
  "        id: rid,",
  '        method: "session/request_permission",',
  "        params: {",
  '          sessionId: "s1",',
  "          toolCall: { toolCallId: msg.params.id, title: msg.params.title },",
  '          options: [{ optionId: "ok", name: "Allow", kind: "allow_once" }],',
  "        },",
  "      });",
  "    } else if (msg.id !== undefined && pending.has(msg.id)) {",
  "      const probeId = pending.get(msg.id);",
  "      pending.delete(msg.id);",
  '      write({ jsonrpc: "2.0", id: probeId, result: {} });',
  "    }",
  "  }",
  "});",
].join("\n");

type JudgedToolCall = CapturedToolCall & {
  rawInput?: unknown;
  edits?: unknown[];
};

/** A started probe with a turn open, a function that asks about one call and
 *  returns what the policy was handed, and one that ends the turn. */
async function toolCallProbe(
  t: TestContext,
  { failPrompt = false }: { failPrompt?: boolean } = {},
) {
  const seen: JudgedToolCall[] = [];
  const events: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "tool-calls",
    command: process.execPath,
    args: ["-e", TOOL_CALL_PROBE],
    cwd: await tempDir(t, "acp-calls-"),
    env: failPrompt ? { ...process.env, PROBE_FAIL_PROMPT: "1" } : process.env,
    requestTimeoutMs: 5_000,
    onEvent: (e) => events.push(e),
    policy: (req) => {
      seen.push(req.toolCall);
      return true;
    },
  });
  t.after(() => agent.stop());
  await agent.start();
  await agent.newSession();
  // Tool calls are live only inside a turn. A failed turn is checked by
  // `end`'s caller; this keeps it from reading as unhandled before then.
  const turn = agent.prompt("go");
  turn.catch(() => {});
  const send = (update: object) => agent.request("debug/update", update);
  /** `title`, when given, rides on the permission request itself. */
  const ask = async (id: string, title?: unknown) => {
    await agent.request("debug/ask", { id, title });
    return seen[seen.length - 1];
  };
  const end = async () => {
    await agent.request("debug/end");
    return turn;
  };
  return { agent, send, ask, end, events };
}

const INPUT = { path: "a.txt", file_text: "new text\n" };

for (const status of ["completed", "failed"]) {
  test(`a ${status} call is judged on its title and kind, without its input`, async (t) => {
    const { send, ask } = await toolCallProbe(t);
    const announce = { toolCallId: "c1", title: "Write a.txt", kind: "edit" };
    // claude's way: an empty input first, the whole one on an update.
    await send({ sessionUpdate: "tool_call", ...announce, rawInput: {} });
    await send({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "in_progress",
      rawInput: INPUT,
    });

    const live = await ask("c1");
    assert.deepEqual(live.rawInput, INPUT, "a live call keeps its input");
    assert.equal(live.edits?.length, 1, "and its diff");

    await send({ sessionUpdate: "tool_call_update", toolCallId: "c1", status });
    // A late update brings no input back to a finished call.
    await send({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      rawInput: INPUT,
    });

    const done = await ask("c1");
    assert.equal(done.title, "Write a.txt");
    assert.equal(done.kind, "edit");
    assert.equal(done.rawInput, undefined);
    assert.equal(done.edits, undefined);
  });
}

test("a call announced as completed keeps no input", async (t) => {
  const { send, ask } = await toolCallProbe(t);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Read a.txt",
    kind: "read",
    status: "completed",
    rawInput: INPUT,
  });

  const done = await ask("c1");
  assert.equal(done.title, "Read a.txt");
  assert.equal(done.kind, "read");
  assert.equal(done.rawInput, undefined);
});

test("a turn's end settles a call it left pending", async (t) => {
  const { send, ask, end } = await toolCallProbe(t);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Write a.txt",
    kind: "edit",
    status: "pending",
    rawInput: INPUT,
  });
  await end();

  const done = await ask("c1");
  assert.equal(done.title, "Write a.txt");
  assert.equal(done.kind, "edit");
  assert.equal(done.rawInput, undefined);
  assert.equal(done.edits, undefined);
});

test("a turn that fails settles a call it left open", async (t) => {
  const { send, ask, end } = await toolCallProbe(t, { failPrompt: true });
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Write a.txt",
    kind: "edit",
    status: "in_progress",
    rawInput: INPUT,
  });
  await assert.rejects(end(), /turn failed/);

  const done = await ask("c1");
  assert.equal(done.title, "Write a.txt");
  assert.equal(done.kind, "edit");
  assert.equal(done.rawInput, undefined);
  assert.equal(done.edits, undefined);
});

test("a refused second prompt leaves the live turn's calls whole", async (t) => {
  const { agent, send, ask } = await toolCallProbe(t);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Write a.txt",
    kind: "edit",
    status: "pending",
    rawInput: INPUT,
  });
  // The guard throws before `try`, so the `finally` that settles a turn's
  // calls does not run for a prompt that never started.
  await assert.rejects(agent.prompt("again"), /already running a turn/);

  const live = await ask("c1");
  assert.deepEqual(live.rawInput, INPUT);
  assert.equal(live.edits?.length, 1);
});

test("a call announced after its turn ended keeps no input", async (t) => {
  const { send, ask, end } = await toolCallProbe(t);
  await end();
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Write a.txt",
    kind: "edit",
    status: "pending",
    rawInput: INPUT,
  });

  const late = await ask("c1");
  assert.equal(late.title, "Write a.txt");
  assert.equal(late.kind, "edit");
  assert.equal(late.rawInput, undefined);
  assert.equal(late.edits, undefined);
});

// --- a settled call keeps a cut title (M12-11) ---------------------------------

/** A whole shell command as the title, as claude sends one (#545). */
const LONG_TITLE = `python3 - <<'EOF'\n${"x".repeat(5_000)}\nEOF`;
const CUT_TITLE = `${LONG_TITLE.slice(0, KEPT_TITLE - 1)}…`;

test("a live call's question has its whole title, a late one the cut title, and the event keeps it whole", async (t) => {
  const { send, ask, events } = await toolCallProbe(t);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: LONG_TITLE,
    kind: "execute",
    status: "in_progress",
    rawInput: { command: "python3" },
  });
  assert.equal((await ask("c1")).title, LONG_TITLE, "a live call: whole");

  await send({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "completed",
  });
  const late = await ask("c1");
  assert.equal(late.title, CUT_TITLE, "a settled call: cut");
  assert.equal(late.title.length, KEPT_TITLE);
  assert.equal(late.kind, "execute");

  // What goes to the event log is the harness's line, never the kept entry.
  const announced = events.find((e) => e.update.sessionUpdate === "tool_call")
    ?.update as { title?: string } | undefined;
  assert.equal(announced?.title, LONG_TITLE);
});

test("a settled call keeps KEPT_TITLE characters whole and cuts one more", async (t) => {
  const { send, ask } = await toolCallProbe(t);
  const title = "y".repeat(KEPT_TITLE);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title,
    kind: "execute",
    status: "completed",
  });
  assert.equal((await ask("c1")).title, title);

  const over = "z".repeat(KEPT_TITLE + 1);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c2",
    title: over,
    kind: "execute",
    status: "completed",
  });
  assert.equal((await ask("c2")).title, `${"z".repeat(KEPT_TITLE - 1)}…`);
});

test("a turn's end cuts the title of a live call with no input", async (t) => {
  const { send, ask, end } = await toolCallProbe(t);
  // No input and no content: the turn-end loop skips such a call unless its
  // title is too long.
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: LONG_TITLE,
    kind: "execute",
    status: "pending",
  });
  await end();
  assert.equal((await ask("c1")).title, CUT_TITLE);
});

test("a non-string title from the wire is ignored, not cut", async (t) => {
  const { send, ask, end } = await toolCallProbe(t);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    // The wire is unchecked: a broken harness can put any JSON here, and
    // `cutTitle` would throw on an object with a numeric `length`.
    title: { length: 5_000 },
    kind: "execute",
    status: "completed",
  });
  assert.equal((await ask("c1")).title, "(untitled tool call)");
  await end();
});

test("a permission request's non-string title falls back to the kept one", async (t) => {
  const { send, ask } = await toolCallProbe(t);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Run tests",
    kind: "execute",
  });
  // The policy must get text: the queue cuts it when the decision settles.
  assert.equal((await ask("c1", { length: 5_000 })).title, "Run tests");
  assert.equal((await ask("c1", "Run all tests")).title, "Run all tests");
});

test("an update changes only the fields it carries", async (t) => {
  const { send, ask } = await toolCallProbe(t);
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Write a.txt",
    kind: "edit",
    rawInput: {},
  });
  await send({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "in_progress",
    rawInput: INPUT,
  });
  // A status-only update must not drop what the earlier one carried.
  await send({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "in_progress",
  });

  const live = await ask("c1");
  assert.deepEqual(live.rawInput, INPUT, "the earlier rawInput survives");
  assert.equal(live.edits?.length, 1, "and still names its diff");

  // The same for a diff block: claude sends it first, then a status-only update.
  await send({
    sessionUpdate: "tool_call",
    toolCallId: "c2",
    title: "Write b.txt",
    kind: "edit",
    rawInput: {},
    content: [{ type: "diff", path: "b.txt", newText: "b\n" }],
  });
  await send({
    sessionUpdate: "tool_call_update",
    toolCallId: "c2",
    status: "in_progress",
  });

  const withDiff = await ask("c2");
  assert.deepEqual(withDiff.rawInput, {}, "the empty input names no file");
  assert.equal(withDiff.edits?.length, 1, "the diff block survives");
});

// --- #guardPath containment --------------------------------------------------

test("in-root paths are allowed, for both read and write", async (t) => {
  const root = await tempDir(t, "acp-guard-");
  await writeFile(join(root, "inside.txt"), "in-root content", "utf8");
  const agent = await guardAgent(t, root);

  const read = await probe(agent, "inside.txt");
  assert.equal(read.refused, false);
  assert.equal(read.content, "in-root content");

  const written = await probe(agent, "nested/new.txt", true);
  assert.equal(written.refused, false, "writing inside the root is allowed");
});

test("an escaping ../ path is refused", async (t) => {
  const root = await tempDir(t, "acp-guard-");
  const agent = await guardAgent(t, root);

  const read = await probe(agent, "../../etc/passwd");
  assert.equal(read.refused, true);
  assert.match(String(read.message), /path outside workspace root refused/);

  const write = await probe(agent, "../escaped.txt", true);
  assert.equal(write.refused, true);
});

test("an absolute path outside the root is refused", async (t) => {
  const root = await tempDir(t, "acp-guard-");
  const outside = await tempDir(t, "acp-outside-");
  await writeFile(join(outside, "secret.txt"), "outside content", "utf8");
  const agent = await guardAgent(t, root);

  const read = await probe(agent, join(outside, "secret.txt"));
  assert.equal(read.refused, true);
  assert.match(String(read.message), /path outside workspace root refused/);
});

test("allowReadOutsideRoot lifts reads but never writes", async (t) => {
  const root = await tempDir(t, "acp-guard-");
  const outside = await tempDir(t, "acp-outside-");
  await writeFile(join(outside, "secret.txt"), "outside content", "utf8");
  const agent = await guardAgent(t, root, true);

  const read = await probe(agent, join(outside, "secret.txt"));
  assert.equal(read.refused, false, "reads outside the root are permitted");
  assert.equal(read.content, "outside content");

  // The asymmetry is the whole point of the flag: it must not lift writes.
  const write = await probe(agent, join(outside, "planted.txt"), true);
  assert.equal(write.refused, true, "writes outside the root stay refused");
  assert.match(String(write.message), /path outside workspace root refused/);
});

test("a symlink out of the root is refused (closed by M1b-6)", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const root = await tempDir(t, "acp-guard-");
  const outside = await tempDir(t, "acp-outside-");
  await writeFile(join(outside, "secret.txt"), "outside content", "utf8");
  await symlink(join(outside, "secret.txt"), join(root, "link.txt"));
  const agent = await guardAgent(t, root);

  // Until issue #22 this case read the outside file and the test recorded that
  // as a documented gap: `path.resolve` is string arithmetic and never touches
  // the filesystem, so `link.txt` looked in-root. `#guardPath` now compares
  // realpaths, and the message names the resolved target rather than the link.
  const read = await probe(agent, "link.txt");
  assert.equal(read.refused, true, "the link is resolved before the check");
  assert.match(String(read.message), /path outside workspace root refused/);
});

test("a write through a dangling symlink cannot create its outside target", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const root = await tempDir(t, "acp-guard-");
  const outside = await tempDir(t, "acp-outside-");
  const target = join(outside, "owned.txt");
  await symlink(target, join(root, "escape.txt"));
  const agent = await guardAgent(t, root);

  const write = await probe(agent, "escape.txt", true);
  assert.equal(write.refused, true);
  assert.match(String(write.message), /unresolved symlink refused/);
  await assert.rejects(readFile(target, "utf8"), { code: "ENOENT" });
});

test("an intermediate dangling symlink is refused by the guard", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const root = await tempDir(t, "acp-guard-");
  const outside = await tempDir(t, "acp-outside-");
  const target = join(outside, "missing");
  await symlink(target, join(root, "linkdir"));
  const agent = await guardAgent(t, root);

  const write = await probe(agent, "linkdir/file.txt", true);
  assert.equal(write.refused, true);
  assert.match(String(write.message), /unresolved symlink refused/);
  await assert.rejects(readFile(join(target, "file.txt"), "utf8"), {
    code: "ENOENT",
  });
});

test("a dangling symlink is refused even when its target stays in-root", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  // The review decision for #309: only links realpath resolves are followed.
  // A missing target is refused even when its lexical destination is in-root.
  const root = await tempDir(t, "acp-guard-");
  const target = join(root, "new.txt");
  await symlink(target, join(root, "alias.txt"));
  const agent = await guardAgent(t, root);

  const write = await probe(agent, "alias.txt", true);
  assert.equal(write.refused, true);
  assert.match(String(write.message), /unresolved symlink refused/);
  await assert.rejects(readFile(target, "utf8"), { code: "ENOENT" });
});

test("a symlink that stays inside the root is still followed", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  // The other side of the same edit. Realpathing everything would be easy to
  // over-tighten into refusing ordinary in-root links, which no story asked
  // for and which would break a workspace that uses one.
  const root = await tempDir(t, "acp-guard-");
  await writeFile(join(root, "real.txt"), "in-root content", "utf8");
  await symlink(join(root, "real.txt"), join(root, "alias.txt"));
  const agent = await guardAgent(t, root);

  const read = await probe(agent, "alias.txt");
  assert.equal(read.refused, false);
  assert.equal(read.content, "in-root content");
});

test("read ranges return exact lines, including empty and truncated ranges", async (t) => {
  const root = await tempDir(t, "acp-guard-");
  await writeFile(join(root, "lines.txt"), "one\ntwo\nthree\nfour", "utf8");
  const agent = await guardAgent(t, root);

  for (const { range, expected } of [
    { range: { line: 2 }, expected: "two\nthree\nfour" },
    { range: { limit: 2 }, expected: "one\ntwo" },
    { range: { line: 2, limit: 2 }, expected: "two\nthree" },
    { range: { limit: 0 }, expected: "" },
    { range: { line: 8 }, expected: "" },
    { range: { line: 3, limit: 10 }, expected: "three\nfour" },
  ]) {
    const read = await probe(agent, "lines.txt", false, range);
    assert.equal(read.refused, false);
    assert.equal(read.content, expected, `range ${JSON.stringify(range)}`);
  }
});

// --- a second turn after end_turn ------------------------------------------

test("a second prompt after end_turn runs on the same live session", async (t) => {
  // #62 R5 guards a prompt *during* a live turn. The multi-turn probe
  // (`docs/FINDINGS.md` §Multi-turn, 2026-09-15) measured a follow-up prompt
  // completing on all four harnesses once the first turn had ended. This pins
  // the client half: after `end_turn` the guard is clear,
  // the session id is unchanged, no second harness is spawned, and the session
  // still holds the first turn's context.
  const root = await tempDir(t, "acp-two-turns-");
  const seen: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "mock-remember",
    command: process.execPath,
    args: [MOCK_AGENT, "--scenario", "remember"],
    cwd: root,
    requestTimeoutMs: 10_000,
    onEvent: (e) => seen.push(e),
  });
  t.after(() => agent.stop());

  await agent.start();
  const sid = await agent.newSession();

  const first = await agent.prompt("alpha");
  assert.equal(first.stopReason, "end_turn");

  const second = await agent.prompt("beta");
  assert.equal(second.stopReason, "end_turn");
  assert.equal(agent.sessionId, sid, "no new session was opened");

  const text = seen
    .map(
      (e) => e.update as { sessionUpdate: string; content?: { text?: string } },
    )
    .filter((u) => u.sessionUpdate === "agent_message_chunk")
    .map((u) => u.content?.text);
  assert.deepEqual(text, ["previous: (none)", "previous: alpha"]);

  const spawned = seen.filter(
    (e) => e.update.sessionUpdate === "_client_harness_spawned",
  );
  assert.equal(spawned.length, 1, "one harness served both turns");
});

test("loadSession brings a session into a new process and drops its replay (M6-7b)", async (t) => {
  const root = await tempDir(t, "acp-load-");
  const store = await tempDir(t, "acp-load-store-");
  const harness = (seen: CapturedEvent[]) => {
    const agent = new AcpAgent({
      name: "mock-load",
      command: process.execPath,
      args: [MOCK_AGENT, "--scenario", "remember", "--store", store],
      cwd: root,
      requestTimeoutMs: 10_000,
      onEvent: (e) => seen.push(e),
    });
    t.after(() => agent.stop());
    return agent;
  };

  const first = harness([]);
  await first.start();
  const sid = await first.newSession();
  await first.prompt("alpha");
  await first.stop();

  const seen: CapturedEvent[] = [];
  const second = harness(seen);
  const init = await second.start();
  assert.equal(init.agentCapabilities?.loadSession, true);
  assert.equal(await second.loadSession(sid), sid);
  assert.equal(second.sessionId, sid);
  const kinds = () =>
    seen
      .map((e) => e.update.sessionUpdate)
      .filter((k) => !k.startsWith("_client_"));
  assert.deepEqual(kinds(), [], "the replay never reaches onEvent");

  await second.prompt("beta");
  const text = seen
    .map(
      (e) => e.update as { sessionUpdate: string; content?: { text?: string } },
    )
    .filter((u) => u.sessionUpdate === "agent_message_chunk")
    .map((u) => u.content?.text);
  assert.deepEqual(text, ["previous: alpha"], "it remembers turn 1");
});

test("a failed loadSession leaves no session and passes later updates on", async (t) => {
  const root = await tempDir(t, "acp-load-miss-");
  const store = await tempDir(t, "acp-load-miss-store-");
  const seen: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "mock-load",
    command: process.execPath,
    args: [MOCK_AGENT, "--scenario", "remember", "--store", store],
    cwd: root,
    requestTimeoutMs: 10_000,
    onEvent: (e) => seen.push(e),
  });
  t.after(() => agent.stop());
  await agent.start();
  await assert.rejects(agent.loadSession("sess_mock_unknown"));
  assert.equal(agent.sessionId, null);
  await agent.newSession();
  await agent.prompt("alpha");
  assert.ok(
    seen.some((e) => e.update.sessionUpdate === "agent_message_chunk"),
    "updates flow again after the failed load",
  );
});

test("a load that missed its deadline still drops the replay that comes late", async (t) => {
  const root = await tempDir(t, "acp-load-late-");
  const store = await tempDir(t, "acp-load-late-store-");
  const harness = (scenario: string, seen: CapturedEvent[]) => {
    const agent = new AcpAgent({
      name: "mock-load",
      command: process.execPath,
      args: [MOCK_AGENT, "--scenario", scenario, "--store", store],
      cwd: root,
      // Under the mock's 1000 ms slow load, so the load still misses it,
      // with room for a cold start on a busy runner (CI on #374).
      requestTimeoutMs: 500,
      onEvent: (e) => seen.push(e),
    });
    t.after(() => agent.stop());
    return agent;
  };
  const first = harness("remember", []);
  await first.start();
  const sid = await first.newSession();
  await first.prompt("alpha");
  await first.stop();

  // `slow` loads after its deadline, then answers the prompt after that, so
  // the prompt's end comes after the late replay.
  const seen: CapturedEvent[] = [];
  const second = harness("slow", seen);
  await second.start();
  await assert.rejects(second.loadSession(sid), /did not answer/);
  await second.newSession();
  await second.prompt("beta");
  assert.deepEqual(
    seen
      .map((e) => e.update.sessionUpdate)
      .filter((k) => !k.startsWith("_client_")),
    ["agent_message_chunk"],
    "only the new answer",
  );
});

// --- #guardWrite · mutation without asking -----------------------------------

// The default path names only a path, so its grant holds any bytes (#310, D1).
// The others carry the text, and the write sends those same bytes.
for (const scenario of [undefined, "diff-first", "diff-only", "file-text"]) {
  test(`an allowed permission is not re-decided when the same write crosses the wire: ${scenario ?? "path only"}`, async (t) => {
    // A well-behaved harness announces an edit, asks permission, and only then
    // performs the write through `fs/write_text_file`. M1b-6 made the file
    // service consult the policy; that must apply to a write that skipped the
    // permission request, not turn one approved edit into two decisions (and two
    // `ask` prompts). A diff with no `rawInput.path` names its file too (#310).
    const root = await tempDir(t, "acp-write-once-");
    const decisions: string[] = [];
    const agent = new AcpAgent({
      name: "mock-write",
      command: process.execPath,
      args: scenario ? [MOCK_AGENT, "--scenario", scenario] : [MOCK_AGENT],
      cwd: root,
      requestTimeoutMs: 10_000,
      policy: ({ toolCall }) => {
        decisions.push(`${toolCall.kind}:${toolCall.title}`);
        return true;
      },
    });
    t.after(() => agent.stop());

    await agent.start();
    await agent.newSession();
    await agent.prompt("self test");

    const editDecisions = decisions.filter((d) => d.startsWith("edit:"));
    assert.equal(
      editDecisions.length,
      1,
      "the follow-up fs write is the same approved edit, not a second decision",
    );
    assert.match(editDecisions[0] ?? "", /Write ACP_TEST\.md/);
  });
}

for (const [scenario, edit] of [
  [undefined, undefined],
  ["diff-first", { oldText: null }],
  ["file-text", {}],
  // Not text: the old side is read from disk, not the whole diff dropped
  // (#225 review 3a).
  ["diff-bad-old", { oldText: undefined }],
] as const) {
  test(`an edit names its file for a diff when the harness says it before the ask: ${scenario ?? "neither"}`, async (t) => {
    // M4-6: a `diff` block (claude) or `file_text` (copilot) before the ask
    // names the file, after the path guard. With neither, there is no diff.
    const root = await tempDir(t, "acp-edits-");
    const named: unknown[] = [];
    const agent = new AcpAgent({
      name: "mock-edits",
      command: process.execPath,
      args: scenario ? [MOCK_AGENT, "--scenario", scenario] : [MOCK_AGENT],
      cwd: root,
      requestTimeoutMs: 10_000,
      policy: ({ toolCall }) => {
        if (toolCall.title === "Write ACP_TEST.md") named.push(toolCall.edits);
        return true;
      },
    });
    t.after(() => agent.stop());
    await agent.start();
    await agent.newSession();
    await agent.prompt("self test");
    const want = edit && [
      {
        ...edit,
        abs: join(root, "ACP_TEST.md"),
        path: "ACP_TEST.md",
        newText: "written by the mock agent through the client\n",
      },
    ];
    assert.deepEqual(named, [want]);
  });
}

test("a guardWrite emits the pending event before its policy is consulted", async (t) => {
  // M1c-4, issue #28. `#requestPermission` is already covered above; this
  // closes the other policy-await path, where a harness writes through
  // `fs/write_text_file` without asking first.
  const root = await tempDir(t, "acp-guard-pending-");
  const seen: CapturedEvent[] = [];
  let seenWhenAsked: string[] = [];
  const agent = new AcpAgent({
    name: "fs-probe",
    command: process.execPath,
    args: ["-e", FS_PROBE],
    cwd: root,
    requestTimeoutMs: 5_000,
    onEvent: (e) => seen.push(e),
    policy: () => {
      seenWhenAsked = turnEvents(seen).map((e) => e.update.sessionUpdate);
      return true;
    },
  });
  t.after(() => agent.stop());

  await agent.start();
  const result = await probe(agent, "new.txt", true);
  assert.equal(result.refused, false);
  assert.deepEqual(
    seenWhenAsked,
    ["_client_permission_pending"],
    "the pending event, and only it, is out before a direct write is decided",
  );
  const pending = turnEvents(seen)[0]?.update as {
    title?: string;
    kind?: string;
  };
  assert.equal(pending.kind, "edit", "it carries the kind a filter needs");
  assert.ok(pending.title, "and the title a human needs to answer");
});

// --- M2-4 · stop() closes stdin first ------------------------------------------

/**
 * Starts `sleep 300` in a session of its own, the way every measured harness
 * runs a shell command, and writes its pid to `argv[1]`. On end of file it
 * kills that command and exits; on SIGTERM it dies with the command still
 * running — opencode's measured shape (2026-09-15).
 */
const REAPS_ON_EOF = [
  'const { spawn } = require("node:child_process");',
  'const { writeFileSync } = require("node:fs");',
  'const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });',
  "writeFileSync(process.argv[1], String(child.pid));",
  "process.stdin.resume();",
  'process.stdin.on("end", () => {',
  '  process.kill(child.pid, "SIGKILL");',
  "  process.exit(0);",
  "});",
].join("\n");

/**
 * Ignores end of file and leaks a grandchild that inherits stdout/stderr —
 * the shape whose pipes stay open after SIGKILL, so Node's `close` event
 * would never arrive and `stop()` would hang (M2-4, #34). Writes the
 * grandchild's pid to `argv[1]`.
 */
const LEAKS_A_PIPE_HOLDER = [
  'const { spawn } = require("node:child_process");',
  'const { writeFileSync } = require("node:fs");',
  'const child = spawn("sleep", ["300"], { stdio: ["ignore", "inherit", "inherit"] });',
  "writeFileSync(process.argv[1], String(child.pid));",
  "process.stdin.resume();",
  "setInterval(() => {}, 1000);",
].join("\n");

/** Resolves true once `pid` is gone, false if it is still alive after 5s. */
async function gone(pid: number): Promise<boolean> {
  for (const until = Date.now() + 5_000; Date.now() < until; ) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((ok) => setTimeout(ok, 50));
  }
  return false;
}

test("stop() closes stdin before any signal, so the harness reaps its own shell command", async (t) => {
  const dir = await tempDir(t, "acp-stop-");
  const pidFile = join(dir, "child.pid");
  const events: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "reaps",
    command: process.execPath,
    args: ["-e", REAPS_ON_EOF, pidFile],
    onEvent: (e) => events.push(e),
  });
  t.after(() => agent.stop());
  // Never answers `initialize`: the rejection on close is expected.
  const started = agent.start().catch(() => {});

  let child = 0;
  for (const until = Date.now() + 5_000; !child && Date.now() < until; ) {
    child = Number(await readFile(pidFile, "utf8").catch(() => 0));
    if (!child) await new Promise((ok) => setTimeout(ok, 20));
  }
  assert.ok(child, "the fake harness started its command");
  t.after(() => {
    try {
      process.kill(child, "SIGKILL");
    } catch {
      // Already gone: nothing left to kill.
    }
  });

  agent.stop();
  await started;

  // A signal first kills the harness before it reads end of file, and the
  // command it started in its own session outlives it.
  assert.equal(await gone(child), true, "the harness's command is gone");
  assert.deepEqual(
    events.map((e) => e.update.sessionUpdate),
    ["_client_harness_spawned", "_client_harness_exited"],
  );
});

test("a harness that ignores end of file is killed after the grace", async (t) => {
  const agent = new AcpAgent({
    name: "deaf",
    command: process.execPath,
    args: ["-e", "process.stdin.resume(); setInterval(() => {}, 1000);"],
    stopGraceMs: 200,
  });
  t.after(() => agent.stop());
  const started = agent.start().catch((err: Error) => err.message);

  agent.stop();
  const at = Date.now();
  // `null`: ended by a signal, not an exit of its own. Windows has no signal:
  // `taskkill /F` ends it with code 1.
  assert.match(
    String(await started),
    process.platform === "win32"
      ? /exited with code 1/
      : /exited with code null/,
  );
  assert.ok(Date.now() - at >= 150, "it waited for the grace first");
});

test("stop() settles once the harness is killed, though a leaked grandchild holds its pipes", async (t) => {
  const dir = await tempDir(t, "acp-leak-");
  const pidFile = join(dir, "grandchild.pid");
  const agent = new AcpAgent({
    name: "leaks",
    command: process.execPath,
    args: ["-e", LEAKS_A_PIPE_HOLDER, pidFile],
    stopGraceMs: 200,
  });
  t.after(() => agent.stop());
  const started = agent.start().catch(() => {});

  let grandchild = 0;
  for (const until = Date.now() + 5_000; !grandchild && Date.now() < until; ) {
    grandchild = Number(await readFile(pidFile, "utf8").catch(() => 0));
    if (!grandchild) await new Promise((ok) => setTimeout(ok, 20));
  }
  assert.ok(grandchild, "the fake harness leaked its command");
  t.after(() => {
    try {
      process.kill(grandchild, "SIGKILL");
    } catch {
      // Already gone: nothing left to kill.
    }
  });

  const at = Date.now();
  await agent.stop();
  assert.ok(
    Date.now() - at < 3_000,
    "stop() resolved though the grandchild holds the pipes",
  );
  await started;
});

test("stop() still settles on close when killTree fails (M13-5)", async (t) => {
  const dir = await tempDir(t, "acp-stop-err-");
  const log = join(dir, "stderr.log");
  // Only Windows' killTree can fail, so a child process mocks it here.
  const script = `
    import { mock } from "node:test";
    mock.module(${JSON.stringify(new URL("../process.ts", import.meta.url).href)}, {
      exports: {
        killTree: async (pid) => {
          process.kill(pid, "SIGKILL");
          throw new Error("taskkill failed");
        },
      },
    });
    const { AcpAgent } = await import(${JSON.stringify(new URL("../agent.ts", import.meta.url).href)});
    const agent = new AcpAgent({
      command: process.execPath,
      args: ["-e", "process.stdin.resume(); setInterval(() => {}, 1000);"],
      stopGraceMs: 50,
      stderrLog: ${JSON.stringify(log)},
    });
    const started = agent.start().catch(() => {});
    await agent.stop();
    await started;
  `;
  const r = spawnSync(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--no-warnings",
      "--input-type=module",
      "-e",
      script,
    ],
    { encoding: "utf8", timeout: 20_000 },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    await readFile(log, "utf8"),
    /failed to stop ".*": taskkill failed/,
  );
});

test("stop() settles when killTree fails and the harness stays alive (M13-5)", async (t) => {
  const dir = await tempDir(t, "acp-stop-live-");
  const pidFile = join(dir, "harness.pid");
  // killTree throws only while the pid is still alive; stop() must not wait
  // for a close event that may never come.
  const script = `
    import { mock } from "node:test";
    import { writeFileSync } from "node:fs";
    mock.module(${JSON.stringify(new URL("../process.ts", import.meta.url).href)}, {
      exports: {
        killTree: async () => {
          throw new Error("access denied");
        },
      },
    });
    const { AcpAgent } = await import(${JSON.stringify(new URL("../agent.ts", import.meta.url).href)});
    let pid = 0;
    const agent = new AcpAgent({
      command: process.execPath,
      args: ["-e", "process.stdin.resume(); setInterval(() => {}, 1000);"],
      stopGraceMs: 30,
      onEvent: (e) => {
        if (e.update.sessionUpdate === "_client_harness_spawned") {
          pid = e.update.pid;
          writeFileSync(${JSON.stringify(pidFile)}, String(pid));
        }
      },
    });
    const started = agent.start().catch(() => {});
    const watchdog = setTimeout(() => {
      console.log("hung");
      process.exit(2);
    }, 1_000);
    await agent.stop();
    clearTimeout(watchdog);
    try { process.kill(pid, "SIGKILL"); } catch {}
    await started;
    console.log("settled");
  `;
  const r = spawnSync(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--no-warnings",
      "--input-type=module",
      "-e",
      script,
    ],
    { encoding: "utf8", timeout: 20_000 },
  );
  const pid = Number(await readFile(pidFile, "utf8").catch(() => 0));
  t.after(() => {
    if (pid <= 0) return;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /settled/);
});

test("stop() waits for an in-flight killTree before it settles (M13-5)", async (t) => {
  const dir = await tempDir(t, "acp-stop-wait-");
  const pidFile = join(dir, "harness.pid");
  const killingFile = join(dir, "killing");
  const releaseFile = join(dir, "release");
  const exitedFile = join(dir, "exited");
  const stoppedFile = join(dir, "stopped");
  const script = `
    import { mock } from "node:test";
    import { existsSync, writeFileSync } from "node:fs";
    const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));
    mock.module(${JSON.stringify(new URL("../process.ts", import.meta.url).href)}, {
      exports: {
        killTree: async (pid) => {
          process.kill(pid, "SIGKILL");
          writeFileSync(${JSON.stringify(killingFile)}, "");
          while (!existsSync(${JSON.stringify(releaseFile)})) await delay(10);
        },
      },
    });
    const { AcpAgent } = await import(${JSON.stringify(new URL("../agent.ts", import.meta.url).href)});
    const agent = new AcpAgent({
      command: process.execPath,
      args: ["-e", "process.stdin.resume(); setInterval(() => {}, 1000);"],
      stopGraceMs: 30,
      onEvent: (e) => {
        if (e.update.sessionUpdate === "_client_harness_spawned")
          writeFileSync(${JSON.stringify(pidFile)}, String(e.update.pid));
        if (e.update.sessionUpdate === "_client_harness_exited")
          writeFileSync(${JSON.stringify(exitedFile)}, "");
      },
    });
    agent.start().catch(() => {});
    await agent.stop();
    writeFileSync(${JSON.stringify(stoppedFile)}, "");
  `;
  const child = spawn(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--no-warnings",
      "--input-type=module",
      "-e",
      script,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (text: string) => {
    stderr += text;
  });
  const done = new Promise<number | null>((ok) =>
    child.once("close", (code) => ok(code)),
  );
  t.after(async () => {
    child.kill("SIGKILL");
    const pid = Number(await readFile(pidFile, "utf8").catch(() => 0));
    if (pid <= 0) return;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  });

  await until("the harness to be killed", () => existsSync(killingFile));
  await until("the harness to close", () => existsSync(exitedFile));
  assert.equal(
    existsSync(stoppedFile),
    false,
    "stop() must wait for killTree before it resolves",
  );
  await writeFile(releaseFile, "");
  assert.equal(await done, 0, stderr);
  assert.equal(existsSync(stoppedFile), true);
});

// --- #62 B1 · per-request timeout --------------------------------------------

test("the default deadline is the story's 30s", () => {
  const agent = new AcpAgent({ command: "true" });
  assert.equal(agent.requestTimeoutMs, 30_000);
});

test("the default stop grace is the measured 5s safety net", () => {
  const agent = new AcpAgent({ command: "true" });
  assert.equal(agent.stopGraceMs, 5_000);
});

test("initialize carries the kapelle clientInfo, not the old package name", async (t) => {
  const agent = new AcpAgent({
    name: "init-info",
    command: process.execPath,
    args: ["-e", INITIALIZE_PROBE],
    requestTimeoutMs: 5_000,
    policy: () => true,
  });
  t.after(() => agent.stop());

  await agent.start();
  const info = await agent.request<{
    clientInfo?: { name?: string; title?: string };
  }>("debug/init_client_info");

  assert.equal(info.clientInfo?.name, "kapelle");
  assert.equal(info.clientInfo?.title, "Kapelle");
});

test("a protocol mismatch rejects start and stop reaps the harness", async (t) => {
  const events: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "wrong-version",
    command: process.execPath,
    args: ["-e", HANDSHAKE_REPLY, JSON.stringify({ protocolVersion: 2 })],
    onEvent: (event) => events.push(event),
  });
  t.after(() => agent.stop());

  await assert.rejects(agent.start(), {
    message: 'protocol mismatch: we speak v1, "wrong-version" answered v2',
  });
  await agent.stop();
  assert.deepEqual(
    events.map((event) => event.update.sessionUpdate),
    ["_client_harness_spawned", "_client_harness_exited"],
  );
});

test("a failed spawn in a long Windows cwd names its length and XDG_STATE_HOME (M13-7c)", {
  skip: windowsOnly(),
}, async (t) => {
  let cwd = await tempDir(t, "acp-long-");
  while (cwd.length < 250) cwd = join(cwd, "a".repeat(40));
  await mkdir(cwd, { recursive: true });
  const agent = new AcpAgent({
    name: "missing",
    command: "kapelle-no-such-program",
    cwd,
    requestTimeoutMs: 5_000,
  });
  t.after(() => agent.stop());
  await assert.rejects(
    agent.start(),
    (err: unknown) =>
      err instanceof SpawnError &&
      /working folder of \d{3,} characters: use a shorter folder; for a kapelle checkout, set XDG_STATE_HOME/.test(
        err.message,
      ),
  );
});

test("a spawn in a missing long Windows cwd fails start and does not crash (M13-7c)", {
  skip: windowsOnly(),
}, async (t) => {
  let cwd = join(await tempDir(t, "acp-gone-"), "missing");
  while (cwd.length < 250) cwd = join(cwd, "a".repeat(40));
  const agent = new AcpAgent({
    name: "gone",
    command: process.execPath,
    args: [MOCK_AGENT],
    cwd,
    requestTimeoutMs: 5_000,
  });
  t.after(() => agent.stop());
  await assert.rejects(agent.start(), SpawnError);
});

test("authentication methods produce the existing one-line login hint", async (t) => {
  const stderr = t.mock.method(process.stderr, "write", () => true);
  const agent = new AcpAgent({
    name: "auth-hint",
    command: process.execPath,
    args: [
      "-e",
      HANDSHAKE_REPLY,
      JSON.stringify({
        protocolVersion: 1,
        authMethods: [{ id: "oauth" }, { name: "legacy" }],
      }),
    ],
    verbose: true,
  });
  t.after(() => agent.stop());

  await agent.start();
  assert.equal(stderr.mock.callCount(), 1);
  assert.equal(
    stderr.mock.calls[0]?.arguments[0],
    "[auth-hint] note: agent offers auth methods [oauth, legacy]. If prompts fail, log in via the agent's own CLI first.\n",
  );
});

test("a harness that never answers initialize fails on the deadline", async (t) => {
  const agent = new AcpAgent({
    name: "hangs",
    command: process.execPath,
    args: ["-e", HANGS_FOREVER],
    requestTimeoutMs: 150,
  });
  // Registered before the first await: a failing assertion must still reap the
  // subprocess, or a red test leaves an orphan behind.
  t.after(() => agent.stop());

  const startedAt = Date.now();
  await assert.rejects(
    () => agent.start(),
    /did not answer "initialize" within 150ms/,
  );
  // The point of the story: it fails on a deadline rather than hanging.
  assert.ok(
    Date.now() - startedAt < 5_000,
    "start() must reject on the deadline, not hang",
  );
});

test("session-management calls are bounded too, not just the handshake", async (t) => {
  // `session/new` is the slowest handshake step M0-1 measured (copilot, 3.0s),
  // so it is the call most likely to hang a task — and without this fixture
  // the allowlist could be narrowed to `["initialize"]` with the suite still
  // green. The fixture is `mock-agent.mjs`'s, so the same silence is
  // reachable from the CLI (M1b-5); the budget here is what keeps the test
  // off the 30s default.
  const agent = new AcpAgent({
    name: "stalls-on-new",
    command: process.execPath,
    args: [MOCK_AGENT, "--scenario", "silent-session"],
    // Generous enough to cover process spawn and node boot, so only the
    // deliberate stall can trip it.
    requestTimeoutMs: 2_000,
  });
  t.after(() => agent.stop());

  // The handshake answers, so this must not be what rejects.
  await agent.start();

  await assert.rejects(
    () => agent.newSession(),
    /did not answer "session\/new" within 2000ms/,
    "session/new carries a deadline, not only initialize",
  );
});

test("session/prompt is never bounded by the request deadline", async (t) => {
  const agent = new AcpAgent({
    name: "slow-turn",
    command: process.execPath,
    args: ["-e", scriptedAgent(3_000)],
    // Both numbers are well clear of process spawn: the invariant under test
    // is only that the turn outlasts the budget, so give the handshake room
    // rather than making a loaded CI runner the thing that fails.
    requestTimeoutMs: 2_000,
  });
  t.after(() => agent.stop());

  // Both of these are timed methods and must answer inside the budget.
  await agent.start();
  await agent.newSession();

  // This turn takes 3000ms against a 2000ms budget. If the deadline applied to
  // session/prompt, this would reject instead of resolving.
  const res = await agent.prompt("take your time");
  assert.equal(res.stopReason, "end_turn");
});

// --- #62 R5 · in-flight prompt guard -----------------------------------------

test("a second prompt during a live turn throws without reaching the wire", async (t) => {
  const agent = new AcpAgent({
    name: "guarded",
    command: process.execPath,
    args: ["-e", scriptedAgent(300)],
    requestTimeoutMs: 2_000,
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();

  const firstTurn = agent.prompt("first");
  await assert.rejects(
    () => agent.prompt("second"),
    /already running a turn/,
    "a second prompt must be refused, not sent",
  );
  assert.equal((await firstTurn).stopReason, "end_turn");

  // The harness counts every session/prompt it actually received. A guard that
  // sent first and failed afterwards would leave this at 2.
  const seen = await agent.request<{ count: number }>("debug/prompt_count");
  assert.equal(seen.count, 1, "the refused prompt must not reach the wire");
});

// --- #62 B3 · the whole PromptResponse ---------------------------------------

test("prompt() returns the whole response, usage and _meta intact", async (t) => {
  const agent = new AcpAgent({
    name: "counts-tokens",
    command: process.execPath,
    args: ["-e", scriptedAgent(10)],
    requestTimeoutMs: 2_000,
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();
  const res = await agent.prompt("how many tokens was that");

  assert.equal(res.stopReason, "end_turn");
  // M0-5: usage is the only per-task token count present on all three
  // harnesses. Dropping it must fail here rather than pass silently.
  assert.deepEqual(res.usage, {
    inputTokens: 11,
    outputTokens: 22,
    totalTokens: 33,
  });
  // The fleet's only exhaustion warning rides on _meta (M0-5), and M1a-2 put
  // _meta on the base of every message type precisely so it survives.
  assert.deepEqual(res._meta, { "_claude/rateLimit": "ok" });
});

// --- stderr capture on death -------------------------------------------------

test("a harness that dies mid-handshake fails with its own stderr", async (t) => {
  const agent = new AcpAgent({
    name: "dying",
    command: process.execPath,
    args: ["-e", DIES_MID_HANDSHAKE],
    requestTimeoutMs: 5_000,
  });
  t.after(() => agent.stop());

  let err: Error | null = null;
  try {
    await agent.start();
  } catch (caught) {
    err = caught as Error;
  }

  assert.ok(err, "start() must reject when the harness dies");
  // The bare exit code is what this replaces, so it must still be present.
  assert.match(err.message, /exited with code 1/);
  // ...and now the harness's own explanation comes with it.
  assert.match(err.message, /Cannot find module '\/nonexistent\/preload\.js'/);
  // That line sits near the head of the output; a tail-only window drops it.
  assert.match(err.message, /node:internal\/modules\/cjs\/loader:1568/);
});

test("an existing log is kept whole, never appended to or truncated", async (t) => {
  // A `runId` is minted per run, so a second harness writing an existing log
  // needs a caller that supplied one — M2's daemon can. Neither mixing the two
  // executions nor overwriting the first is acceptable, so the open is
  // exclusive: the run continues, one line says the log was refused, and what
  // is on disk stays as it was.
  const dir = await tempDir(t, "acp-log-");
  const log = join(dir, "taken.stderr.log");
  await writeFile(log, "an earlier run\n", "utf8");

  const agent = new AcpAgent({
    name: "second",
    command: process.execPath,
    args: ["-e", DIES_MID_HANDSHAKE],
    stderrLog: log,
    requestTimeoutMs: 5_000,
  });
  t.after(() => agent.stop());

  await assert.rejects(agent.start());

  assert.equal(
    await readFile(log, "utf8"),
    "an earlier run\n",
    "the first run's record is the one thing that must not be lost",
  );
});

test("a fresh log holds the harness's stderr, with no flag asked for", async (t) => {
  const dir = await tempDir(t, "acp-log-");
  const log = join(dir, "fresh.stderr.log");

  const agent = new AcpAgent({
    name: "dying",
    command: process.execPath,
    args: ["-e", DIES_MID_HANDSHAKE],
    stderrLog: log,
    requestTimeoutMs: 5_000,
  });
  t.after(() => agent.stop());

  await assert.rejects(agent.start());

  // Polled, not read once: `start()` rejects when the harness dies, and the
  // last stderr lines are still travelling up the pipe and through the log's
  // write stream. A single read was green locally and flaked on CI (#112).
  const wanted = /Cannot find module '\/nonexistent\/preload\.js'/;
  let text = "";
  for (const end = Date.now() + 5_000; Date.now() < end; ) {
    text = await readFile(log, "utf8");
    if (wanted.test(text)) break;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  assert.match(text, wanted);
});

test("after stop the stderr log is shut, so its folder can move (#658)", async (t) => {
  // Windows does not rename a folder while a file in it is open. A chat whose
  // harness failed moves its folder, log and all, to the archive.
  const dir = await tempDir(t, "acp-log-");
  const folder = join(dir, "chat");
  await mkdir(folder);
  const log = join(folder, "dying.stderr.log");

  const agent = new AcpAgent({
    name: "dying",
    command: "definitely-not-a-command",
    stderrLog: log,
    requestTimeoutMs: 5_000,
  });
  await assert.rejects(agent.start());
  await agent.stop();

  // Moved at once, as the chat does: no wait for the file to close.
  const moved = join(dir, "archived");
  renameSync(folder, moved);
  assert.match(
    readFileSync(join(moved, "dying.stderr.log"), "utf8"),
    /failed to spawn "definitely-not-a-command"/,
  );
});

test("a silent harness produces no stderr section at all", async (t) => {
  const agent = new AcpAgent({
    name: "silent",
    command: process.execPath,
    args: ["-e", "process.exit(7);"],
    requestTimeoutMs: 5_000,
  });
  t.after(() => agent.stop());

  let err: Error | null = null;
  try {
    await agent.start();
  } catch (caught) {
    err = caught as Error;
  }

  assert.ok(err);
  // Exact, not a pattern: dropping #exitMessage's empty-buffer early return
  // yields a trailing newline that a /exited with code 7/ match would still
  // accept, so the assertion has to pin the whole string to be load-bearing.
  assert.equal(err.message, 'agent "silent" exited with code 7');
});

// --- #62 R4 · cancel-intent event --------------------------------------------

test("cancel() emits _client_cancel_requested and still sends the notify", async (t) => {
  const events: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "cancels",
    command: process.execPath,
    args: ["-e", scriptedAgent(10)],
    requestTimeoutMs: 2_000,
    onEvent: (event) => {
      events.push(event);
    },
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();
  agent.cancel();

  const emitted = events.filter(
    (e) => e.update.sessionUpdate === "_client_cancel_requested",
  );
  assert.equal(emitted.length, 1, "exactly one cancel-intent event");
  assert.equal(emitted[0].agent, "cancels");
  assert.equal(emitted[0].update.sessionId, "s1");

  // The event must accompany the notification, not replace it: M1b-2 reads our
  // record of having asked, but the agent still has to be told.
  const seen = await agent.request<{ count: number }>("debug/cancel_count");
  assert.equal(seen.count, 1, "session/cancel must still reach the harness");
});

test("cancel() before a session exists sends nothing and emits nothing", async (t) => {
  const events: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "idle",
    command: process.execPath,
    args: ["-e", scriptedAgent(10)],
    requestTimeoutMs: 2_000,
    onEvent: (event) => {
      events.push(event);
    },
  });
  t.after(() => agent.stop());

  await agent.start();
  agent.cancel(); // no session yet

  assert.equal(turnEvents(events).length, 0, "no event without a session");
  const seen = await agent.request<{ count: number }>("debug/cancel_count");
  assert.equal(seen.count, 0, "no session/cancel on the wire either");
});

/**
 * Answers the handshake, then exits only when told. The deterministic exit is
 * what lets the after-death test know death has happened without sleeping.
 */
const ANSWERS_THEN_EXITS = [
  'let buf = "";',
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
  '    else if (msg.method === "session/new")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } });',
  '    else if (msg.method === "debug/exit") process.exit(0);',
  "  }",
  "});",
].join("\n");

test("cancel() after the harness has died records nothing", async (t) => {
  const events: CapturedEvent[] = [];
  const agent = new AcpAgent({
    name: "late-cancel",
    command: process.execPath,
    args: ["-e", ANSWERS_THEN_EXITS],
    requestTimeoutMs: 2_000,
    onEvent: (event) => {
      events.push(event);
    },
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();

  // A request the fixture will never answer: #failAll rejects it when the
  // process closes, which is how the test knows death has happened rather
  // than guessing with a sleep.
  const never = agent.request("debug/never");
  agent.notify("debug/exit");
  await assert.rejects(never, /exited with code 0/);

  agent.cancel();

  // Nothing was sent, so an authoritative cancel record here would be the
  // false entry M1b-2 keys on.
  assert.equal(
    turnEvents(events).length,
    0,
    "no cancel-intent event for a cancel that reached nothing",
  );
});

test("the guard clears once a turn ends, so later prompts still work", async (t) => {
  const agent = new AcpAgent({
    name: "sequential",
    command: process.execPath,
    args: ["-e", scriptedAgent(50)],
    requestTimeoutMs: 2_000,
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();

  assert.equal((await agent.prompt("first")).stopReason, "end_turn");
  assert.equal((await agent.prompt("second")).stopReason, "end_turn");

  const seen = await agent.request<{ count: number }>("debug/prompt_count");
  assert.equal(seen.count, 2, "sequential turns must both reach the harness");
});

// --- permission outcomes (M1a-5, issue #13) ----------------------------------

/**
 * Asks permission on demand with either a normal option list or an allow-only
 * one, and reports back what the client answered.
 *
 * `debug/ask` exists so the outcome is observable: the response to
 * `session/request_permission` is the thing under test, and nothing else on
 * the wire carries it. Also records `session/set_mode`, which is the only
 * other new surface this story puts on the wire.
 */
const REPORTS_PERMISSION_OUTCOME = [
  'let buf = "";',
  "let nextId = 3000;",
  "let mode = null;",
  "const pending = new Map();",
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
  '    else if (msg.method === "session/new")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } });',
  '    else if (msg.method === "session/set_mode") {',
  "      mode = msg.params;",
  '      write({ jsonrpc: "2.0", id: msg.id, result: {} });',
  '    } else if (msg.method === "debug/ask") {',
  "      const rid = nextId++;",
  "      pending.set(rid, msg.id);",
  "      write({",
  '        jsonrpc: "2.0",',
  "        id: rid,",
  '        method: "session/request_permission",',
  "        params: {",
  '          sessionId: "s1",',
  '          toolCall: { toolCallId: "t1", title: "Write it", kind: "edit" },',
  "          options: msg.params.allowOnly",
  "            ? [",
  '                { optionId: "always", name: "Always", kind: "allow_always" },',
  '                { optionId: "once", name: "Allow", kind: "allow_once" },',
  "              ]",
  "            : [",
  '                { optionId: "once", name: "Allow", kind: "allow_once" },',
  '                { optionId: "no", name: "Reject", kind: "reject_once" },',
  "              ],",
  "        },",
  "      });",
  "    } else if (msg.id !== undefined && pending.has(msg.id)) {",
  "      const debugId = pending.get(msg.id);",
  "      pending.delete(msg.id);",
  "      write({",
  '        jsonrpc: "2.0",',
  "        id: debugId,",
  "        result: { mode, outcome: msg.result.outcome },",
  "      });",
  "    }",
  "  }",
  "});",
].join("\n");

type AskResult = {
  mode: { sessionId: string; modeId: string } | null;
  outcome: { outcome: string; optionId?: string };
};

async function permissionAgent(
  t: TestContext,
  policy: Policy,
  onEvent?: (e: CapturedEvent) => void,
): Promise<AcpAgent> {
  const agent = new AcpAgent({
    name: "perm",
    command: process.execPath,
    args: ["-e", REPORTS_PERMISSION_OUTCOME],
    requestTimeoutMs: 5_000,
    policy,
    onEvent,
  });
  t.after(() => agent.stop());
  await agent.start();
  await agent.newSession();
  return agent;
}

test("a denial with no reject option answers cancelled, not a guessed allow", async (t) => {
  const seen: CapturedEvent[] = [];
  const agent = await permissionAgent(
    t,
    () => false,
    (e) => seen.push(e),
  );

  const res = await agent.request<AskResult>("debug/ask", { allowOnly: true });

  // The pre-M1a-5 tail would have sent `always` here — claude orders
  // allow_always first, so the denial would have become a persisted grant.
  assert.deepEqual(res.outcome, { outcome: "cancelled" });
  const record = seen.find(
    (e) => e.update.sessionUpdate === "_client_permission",
  );
  assert.ok(record, "the decision is still recorded");
  const decision = record.update as { allow?: boolean; optionId?: string };
  assert.equal(decision.allow, false, "the event still records the denial");
  assert.equal(
    decision.optionId,
    undefined,
    "and records that no option carried it",
  );
});

test("the pending event is emitted before the policy is consulted", async (t) => {
  // M1c-4, issue #28. The whole point of a separate event is the *moment*: a
  // record written after the decision cannot ring a bell for the human the
  // decision is waiting on. So the policy itself is the observer — whatever it
  // can already see is what left the client before it blocked.
  const seen: CapturedEvent[] = [];
  let seenWhenAsked: string[] = [];
  const agent = await permissionAgent(
    t,
    () => {
      seenWhenAsked = turnEvents(seen).map((e) => e.update.sessionUpdate);
      return true;
    },
    (e) => seen.push(e),
  );

  await agent.request<AskResult>("debug/ask", { allowOnly: false });

  assert.deepEqual(
    seenWhenAsked,
    ["_client_permission_pending"],
    "the pending event, and only it, is out before the decision is taken",
  );
  const pending = turnEvents(seen)[0]?.update as {
    title?: string;
    kind?: string;
  };
  assert.equal(pending.kind, "edit", "it carries the kind a filter needs");
  assert.ok(pending.title, "and the title a human needs to answer");
});

test("a matching reject option is preferred over cancelling", async (t) => {
  const agent = await permissionAgent(t, () => false);
  const res = await agent.request<AskResult>("debug/ask", { allowOnly: false });
  assert.deepEqual(res.outcome, { outcome: "selected", optionId: "no" });
});

test("an approval takes allow_once even when allow_always is listed first", async (t) => {
  const agent = await permissionAgent(t, () => true);
  const res = await agent.request<AskResult>("debug/ask", { allowOnly: true });
  assert.deepEqual(res.outcome, { outcome: "selected", optionId: "once" });
});

test("a session approval still takes allow_once when both options are offered", async (t) => {
  // M12-4: only a `session` yes may reach allow_always, and it still prefers
  // the narrower option whenever the harness offers one.
  const agent = await permissionAgent(t, () => ({
    allow: true,
    scope: "session",
  }));
  const res = await agent.request<AskResult>("debug/ask", { allowOnly: true });
  assert.deepEqual(res.outcome, { outcome: "selected", optionId: "once" });
});

test("setMode sends the session id and the harness's own mode id", async (t) => {
  const agent = await permissionAgent(t, () => false);
  await agent.setMode("plan");
  const res = await agent.request<AskResult>("debug/ask", { allowOnly: false });
  assert.deepEqual(res.mode, { sessionId: "s1", modeId: "plan" });
});

test("every session gets a fresh id, and a forged one is refused", async (t) => {
  // The mock used to answer `sess_mock_1` to anything, so a client that sent a
  // stale or invented id would have been answered as if it were valid (M1b-5).
  // Nothing in the client can send one today — this is the fixture that stays
  // honest if that ever changes.
  const agent = new AcpAgent({
    name: "mock",
    command: process.execPath,
    args: [MOCK_AGENT],
  });
  t.after(() => agent.stop());

  await agent.start();
  const first = await agent.newSession();
  const second = await agent.newSession();
  assert.notEqual(first, second, "one process, two sessions, two ids");

  agent.sessionId = "sess_never_issued" as typeof second;
  await assert.rejects(() => agent.prompt("hi"), /unknown session/);
});

// --- M9-4: the login signal, the models and the delete ----------------------

/**
 * Answers `initialize` and `session/new`, then checks every field of the next
 * `session/set_config_option` before answering it. `CONFIG_OPTION_HANG=1`
 * leaves that call unanswered, so the request deadline is observable.
 */
const CONFIG_OPTION_PROBE = [
  'let buf = "";',
  'const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
  'process.stdin.on("data", (chunk) => {',
  "  buf += chunk;",
  "  let nl;",
  '  while ((nl = buf.indexOf("\\n")) >= 0) {',
  "    const line = buf.slice(0, nl);",
  "    buf = buf.slice(nl + 1);",
  "    if (!line.trim()) continue;",
  "    const msg = JSON.parse(line);",
  '    if (msg.method === "initialize")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
  '    else if (msg.method === "session/new")',
  '      write({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } });',
  '    else if (msg.method === "session/set_config_option") {',
  '      if (process.env.CONFIG_OPTION_HANG === "1") continue;',
  "      const p = msg.params;",
  "      if (",
  '        p.sessionId !== "s1" ||',
  '        p.configId !== "model" ||',
  '        p.value !== "mock/smart"',
  "      ) {",
  '        write({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "wrong params" } });',
  "      } else {",
  "        write({",
  '          jsonrpc: "2.0",',
  "          id: msg.id,",
  "          result: {",
  "            configOptions: [{",
  '              id: "model",',
  '              name: "Model",',
  '              category: "model",',
  '              type: "select",',
  "              currentValue: p.value,",
  "              options: [],",
  "            }],",
  "          },",
  "        });",
  "      }",
  "    }",
  "  }",
  "});",
].join("\n");

/** A mock agent in `scenario`, with what reached `onEvent` and
 *  `onAuthStatus`. */
async function signalAgent(t: TestContext, scenario: string, store?: string) {
  const events: CapturedEvent[] = [];
  const kinds: string[] = [];
  const agent = new AcpAgent({
    name: "mock",
    command: process.execPath,
    args: [
      MOCK_AGENT,
      "--scenario",
      scenario,
      ...(store ? ["--store", store] : []),
    ],
    onEvent: (e) => events.push(e as CapturedEvent),
    onAuthStatus: (kind) => kinds.push(kind),
  });
  t.after(() => agent.stop());
  return { agent, events, kinds };
}

test("claude's auth status reaches onAuthStatus as its kind only, and never onEvent", async (t) => {
  const { agent, events, kinds } = await signalAgent(t, "auth-none");
  await agent.start();
  await agent.newSession();
  assert.deepEqual(kinds, ["none"]);
  assert.deepEqual(turnEvents(events), []);

  const logged = await signalAgent(t, "auth-account");
  await logged.agent.start();
  await logged.agent.newSession();
  // A string, not the object: the e-mail and the organisation stay behind.
  assert.deepEqual(logged.kinds, ["subscription"]);
});

test("a malformed auth status is ignored", async (t) => {
  const { agent, events, kinds } = await signalAgent(t, "auth-malformed");
  await agent.start();
  await agent.newSession();
  // The kind is wire data. A number must not become a login state or an event.
  assert.deepEqual(kinds, []);
  assert.deepEqual(turnEvents(events), []);
});

test("session/new keeps its configOptions, and an error keeps its code", async (t) => {
  const { agent } = await signalAgent(t, "models");
  await agent.start();
  assert.equal(agent.configOptions.length, 0);
  await agent.newSession();
  assert.equal(agent.configOptions[0]?.category, "model");

  const out = await signalAgent(t, "auth-required");
  await out.agent.start();
  await assert.rejects(
    () => out.agent.newSession(),
    (err: Error & { code?: number }) =>
      err.code === -32000 &&
      /Authentication required \(code -32000\)/.test(err.message),
  );
});

test("deleteSession removes the session from the harness", async (t) => {
  const store = await mkdtemp(join(tmpdir(), "acp-delete-"));
  removeAfter(t, store);
  const { agent } = await signalAgent(t, "models", store);
  const init = await agent.start();
  assert.ok(init.agentCapabilities?.sessionCapabilities?.delete);
  const sid = await agent.newSession();
  await readFile(join(store, `${sid}.json`), "utf8");
  await agent.deleteSession();
  await assert.rejects(() => readFile(join(store, `${sid}.json`), "utf8"));
});

test("deleteSession forgets the session, so nothing more is sent to it (M9-4)", async (t) => {
  const store = await mkdtemp(join(tmpdir(), "acp-delete-"));
  removeAfter(t, store);
  const { agent } = await signalAgent(t, "models", store);
  await agent.start();
  await agent.newSession();
  await agent.deleteSession();
  assert.equal(agent.sessionId, null);
  assert.equal(agent.configOptions.length, 0);
  await assert.rejects(() => agent.prompt("hi"), /no session/);
});

test("setConfigOption sends the session id, config id and value (M9-5)", async (t) => {
  const agent = new AcpAgent({
    name: "config-probe",
    command: process.execPath,
    args: ["-e", CONFIG_OPTION_PROBE],
    requestTimeoutMs: 1_000,
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();
  const res = await agent.setConfigOption("model", "mock/smart");
  assert.equal(res.configOptions?.[0]?.currentValue, "mock/smart");
});

test("setConfigOption carries the request deadline (M9-5)", async (t) => {
  const agent = new AcpAgent({
    name: "config-hangs",
    command: process.execPath,
    args: ["-e", CONFIG_OPTION_PROBE],
    env: { ...process.env, CONFIG_OPTION_HANG: "1" },
  });
  t.after(() => agent.stop());

  await agent.start();
  await agent.newSession();
  // Short only now: a slow machine's start must not meet it (#387).
  agent.requestTimeoutMs = 150;
  await assert.rejects(
    () => agent.setConfigOption("model", "mock/smart"),
    /did not answer "session\/set_config_option" within 150ms/,
  );
});

test("session/load keeps its configOptions, as session/new does (M9-4)", async (t) => {
  const store = await mkdtemp(join(tmpdir(), "acp-load-"));
  removeAfter(t, store);
  const first = await signalAgent(t, "models", store);
  await first.agent.start();
  const sid = await first.agent.newSession();
  await first.agent.stop();

  const second = await signalAgent(t, "models", store);
  await second.agent.start();
  await second.agent.loadSession(sid);
  assert.equal(second.agent.configOptions[0]?.category, "model");
});
