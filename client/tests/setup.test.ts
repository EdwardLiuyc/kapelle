/**
 * The setup list — `client/setup.ts`, story M9-3 (#298). No real daemon: a
 * bare server stages the install stream's end and the streamed find (#646),
 * and `tests/chat-piped.test.ts` and `tests/chat-tui-forms.test.ts` show the
 * list from a real one, with a fake `PATH`.
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type TestContext, test } from "node:test";

import type { HarnessEntry, HarnessesReply } from "../contract.ts";
import {
  findAgainStream,
  installAgents,
  needsSetup,
  setupLines,
} from "../setup.ts";

const reply = (done: boolean, ready: boolean): HarnessesReply => ({
  checkedAt: "2026-10-22T00:00:00.000Z",
  done,
  harnesses: [
    {
      id: "kimi",
      measured: true,
      state: "not_installed",
      program: "kimi",
      acpProgram: "kimi",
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
    ...(ready
      ? [
          {
            id: "pi",
            measured: true,
            state: "ready" as const,
            program: "pi",
            version: "1.3.0",
            acpProgram: "pi-acp",
            acpVersion: "0.0.33",
            warning: "pi-acp 0.0.33 is not the build kapelle measured.",
          },
        ]
      : []),
  ],
});

test("the list puts the ready agents first, with each command and warning", () => {
  assert.deepEqual(setupLines(reply(false, true)), [
    { text: "pi      ready (pi 1.3.0, pi-acp 0.0.33)" },
    {
      text: "claude  claude 2.1.307; needs claude-agent-acp: npm i -g @agentclientprotocol/claude-agent-acp@0.89.1",
      install: "claude",
    },
    {
      text: "kimi    not installed: no kimi on the daemon's PATH",
      tone: "dim",
    },
    {
      text: "! pi-acp 0.0.33 is not the build kapelle measured.",
      tone: "warn",
    },
    {
      text: "After an install, run /setup in the chat, or kapelle setup.",
      tone: "dim",
    },
  ]);
  assert.ok(
    setupLines(reply(true, false)).some(
      (l) => l.text === "No agent is ready: install one." && l.tone === "warn",
    ),
  );
});

test("the list opens at start until done, and always with no agent ready", () => {
  assert.equal(needsSetup(reply(false, true)), true);
  assert.equal(needsSetup(reply(true, true)), false);
  assert.equal(needsSetup(reply(true, false)), true);
  // A daemon older than M9-3 sends no state: never.
  assert.equal(
    needsSetup({
      checkedAt: "",
      done: true,
      harnesses: [{ id: "pi", measured: true }],
    }),
    false,
  );
});

test("setup lines make daemon text printable", () => {
  const lines = setupLines({
    checkedAt: "",
    done: false,
    harnesses: [
      {
        id: "pi",
        measured: true,
        state: "ready",
        program: "pi",
        version: "1.3.0\u001b]52;c;stolen\u0007",
        acpProgram: "pi-acp",
        acpVersion: "0.0.34",
        warning: "warning\u001b[31mred",
      },
    ],
  });
  for (const line of lines) {
    assert.doesNotMatch(line.text, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  }
  const text = lines.map((l) => l.text).join(" ");
  assert.match(text, /pi 1\.3\.0/);
  assert.match(text, /warning .*red/);
});

test("a pre-M9-3 bare list has no setup lines", () => {
  assert.deepEqual(
    setupLines({
      checkedAt: "",
      done: true,
      harnesses: [{ id: "pi", measured: true }],
    }),
    [],
  );
});

test("an install stream cut after its headers is not a missing daemon (M9-3b)", async (t) => {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(
      `${JSON.stringify({ id: "claude", command: "npm i -g x@1" })}\n`,
      () => res.destroy(),
    );
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(
    () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  );
  const d = {
    port: (server.address() as AddressInfo).port,
    token: "test",
    fromClient: false,
  };
  await assert.rejects(
    installAgents(d, ["claude"], () => {}),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(
        !(err instanceof TypeError),
        "a cut stream is not a daemon that did not answer",
      );
      assert.match(err.message, /install reply broke/);
      return true;
    },
  );
});

test("a ready agent that is logged out, or may be, gets its login hint (M9-4)", () => {
  const ready = (id: string, login: "ok" | "logged_out" | "unknown") => ({
    id,
    measured: true,
    state: "ready" as const,
    program: id,
    version: "1.0.0",
    acpProgram: id,
    acpVersion: "1.0.0",
    login,
    ...(login !== "ok" && { loginHint: `${id} login` }),
  });
  const lines = setupLines({
    checkedAt: "2026-10-28T00:00:00.000Z",
    done: true,
    harnesses: [
      ready("kimi", "logged_out"),
      ready("copilot", "unknown"),
      ready("opencode", "ok"),
    ],
  });
  assert.deepEqual(lines.slice(3), [
    { text: "! kimi is not logged in: kimi login", tone: "warn" },
    {
      text: "copilot: login not known; to log in: copilot login",
      tone: "dim",
    },
  ]);
});

test("a login line with no hint names no command (M9-4)", () => {
  const lines = setupLines({
    checkedAt: "2026-10-28T00:00:00.000Z",
    done: true,
    harnesses: [
      {
        id: "pi",
        measured: true,
        state: "ready",
        program: "pi",
        acpProgram: "pi-acp",
        login: "logged_out",
      },
    ],
  });
  assert.deepEqual(lines.at(-1), {
    text: "! pi is not logged in",
    tone: "warn",
  });
});

test("a failed check says so, and gives no login advice (M9-4)", () => {
  const lines = setupLines({
    checkedAt: "2026-10-28T00:00:00.000Z",
    done: true,
    harnesses: [
      {
        id: "kimi",
        measured: true,
        state: "ready",
        program: "kimi",
        acpProgram: "kimi",
        login: "unknown",
        checkFailed: "timeout",
      },
      {
        id: "pi",
        measured: true,
        state: "ready",
        program: "pi",
        acpProgram: "pi-acp",
        login: "unknown",
        checkFailed: "error",
      },
    ],
  });
  assert.deepEqual(lines.slice(-2), [
    {
      text: "! kimi: the check timed out; to check again: /setup in the chat, or kapelle setup",
      tone: "warn",
    },
    {
      text: "! pi: the check failed; to check again: /setup in the chat, or kapelle setup",
      tone: "warn",
    },
  ]);
});

/** A bare server that answers `POST /harnesses?stream` with `lines`. */
async function streamServer(t: TestContext, lines: unknown[]) {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    for (const l of lines) res.write(`${JSON.stringify(l)}\n`);
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(
    () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  );
  return {
    port: (server.address() as AddressInfo).port,
    token: "test",
    fromClient: false,
  };
}

test("the streamed find draws the agents first, then each one as its check ends (#646)", async (t) => {
  const ready = reply(true, true);
  const pi = ready.harnesses.find((h) => h.id === "pi") as HarnessEntry;
  const checked = { ...pi, login: "ok" as const };
  const withPi = (h: HarnessEntry) =>
    h.id === "pi" ? { ...h, ...checked } : h;
  const d = await streamServer(t, [
    {
      setup: {
        ...ready,
        harnesses: ready.harnesses.map((h) =>
          h.id === "pi" ? { ...h, checking: true } : h,
        ),
      },
    },
    { id: "pi", harness: checked },
    { done: true, setup: { ...ready, harnesses: ready.harnesses.map(withPi) } },
  ]);

  const drawn: HarnessesReply[] = [];
  const r = await findAgainStream(d, (each) => drawn.push(each));
  assert.equal(drawn.length, 3);
  assert.equal(drawn[0]?.harnesses.find((h) => h.id === "pi")?.checking, true);
  assert.equal(
    drawn[0]?.harnesses.find((h) => h.id === "pi")?.login,
    undefined,
  );
  assert.equal(drawn[1]?.harnesses.find((h) => h.id === "pi")?.login, "ok");
  assert.equal(
    drawn[2]?.harnesses.find((h) => h.id === "pi")?.checking,
    undefined,
  );
  if ("cut" in r) assert.fail("a stream with its done line is not a cut");
  assert.ok(r.ok);
  assert.equal(r.body.harnesses.find((h) => h.id === "pi")?.login, "ok");
});

test("a find stream that ends without its done line is a cut, not a find (#646)", async (t) => {
  const ready = reply(true, true);
  const drawn: HarnessesReply[] = [];
  const d = await streamServer(t, [{ setup: ready }]);
  const r = await findAgainStream(d, (each) => drawn.push(each));
  if (!("cut" in r)) assert.fail("a stream without a done line is not a find");
  assert.deepEqual(r.drawn, ready);
  assert.deepEqual(drawn, [ready]);
});

test("a daemon before 2.6 ignores the stream flag and answers one JSON reply (#646)", async (t) => {
  const old = reply(true, true);
  const server = createServer((req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/harnesses?stream");
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(old));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(
    () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  );
  const drawn: HarnessesReply[] = [];
  const r = await findAgainStream(
    {
      port: (server.address() as AddressInfo).port,
      token: "test",
      fromClient: false,
    },
    (each) => drawn.push(each),
  );
  if ("cut" in r) assert.fail("an old daemon's single reply is not a cut");
  assert.ok(r.ok);
  assert.deepEqual(r.body, old);
  assert.deepEqual(drawn, [old]);
});
