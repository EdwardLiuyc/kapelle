/**
 * The setup pop-up's table — `chat/tui/setup.ts` (#646): the columns, what
 * a ready agent's login cell shows while its check runs and when it ends,
 * the lines under a row, and what a narrow pop-up drops.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { HarnessEntry, HarnessesReply } from "../../client/contract.ts";
import { setupRows } from "../tui/setup.ts";

const find = (...harnesses: HarnessEntry[]): HarnessesReply => ({
  checkedAt: "now",
  done: false,
  harnesses,
});

const ready = (id: string, acpProgram: string): HarnessEntry => ({
  id,
  measured: true,
  state: "ready",
  program: id,
  version: "1.3.0",
  acpProgram,
  acpVersion: "0.0.34",
});

test("the table shows who is installed, the wrapper's name and the login, with no versions", () => {
  const lines = setupRows(
    find(
      { ...ready("pi", "pi-acp"), login: "ok" },
      {
        id: "claude",
        measured: true,
        state: "main_only",
        program: "claude",
        version: "2.1.307",
        acpProgram: "claude-agent-acp",
        install: "npm i -g @agentclientprotocol/claude-agent-acp@0.89.1",
      },
      {
        id: "kimi",
        measured: true,
        state: "not_installed",
        program: "kimi",
        acpProgram: "kimi",
      },
    ),
    80,
  );
  const texts = lines.map((l) => l.text);
  assert.match(texts[0] ?? "", /^harness\s+installed\s+acp wrapper\s+login$/);
  const pi = lines.find((l) => l.text.startsWith("pi "));
  assert.match(pi?.text ?? "", /^pi\s+✓\s+pi-acp ✓\s+✓$/);
  assert.doesNotMatch(texts.join("\n"), /1\.3\.0|2\.1\.307|0\.0\.34/);
  // The main-only agent keeps its row clean; the command under it carries
  // the check box.
  const claude = lines.find((l) => l.text.startsWith("claude "));
  assert.match(claude?.text ?? "", /^claude\s+✓\s+claude-agent-acp ✗$/);
  assert.equal(claude?.install, undefined);
  const command = lines[lines.indexOf(claude as (typeof lines)[number]) + 1];
  assert.equal(
    command?.text,
    "npm i -g @agentclientprotocol/claude-agent-acp@0.89.1",
  );
  assert.equal(command?.install, "claude");
  // Nothing is known about a wrapper when the agent's own program is missing.
  const kimi = lines.find((l) => l.text.startsWith("kimi "));
  assert.equal(kimi?.text, "kimi     ✗");
  assert.equal(kimi?.tone, "dim");
  assert.match(
    lines.at(-1)?.text ?? "",
    /◐ checking · ✓ logged in · ✗ logged out · \? not known · ! check failed/,
  );
  assert.equal(lines.at(-1)?.tone, "dim");
});

test("an agent being checked shows the spinner, and no saved answer", () => {
  const lines = setupRows(
    find({ ...ready("pi", "pi-acp"), login: "logged_out", checking: true }),
    80,
  );
  assert.match(lines[1]?.text ?? "", /^pi\s+✓\s+pi-acp ✓\s+[◐◓◑◒]$/);
  assert.equal(
    lines.length,
    3,
    "only the row, under the header and the legend",
  );
});

test("each login state has its cell, and its own line under the agent", () => {
  const lines = setupRows(
    find(
      {
        ...ready("kimi", "kimi"),
        login: "logged_out",
        loginHint: "kimi login",
      },
      {
        ...ready("copilot", "copilot"),
        login: "unknown",
        loginHint: "copilot login",
      },
      {
        ...ready("claude", "claude-agent-acp"),
        login: "unknown",
        checkFailed: "timeout",
      },
      {
        ...ready("codex", "codex-acp"),
        login: "unknown",
        checkFailed: "error",
      },
      { ...ready("opencode", "opencode"), login: "ok" },
    ),
    80,
  );
  const texts = lines.map((l) => l.text);
  const under = (id: string) =>
    texts.slice(
      texts.findIndex((t) => t.startsWith(`${id} `)) + 1,
      texts.findIndex((t) => t.startsWith(`${id} `)) + 2,
    );
  assert.match(texts.join("\n"), /^kimi\s+✓\s+kimi ✓\s+✗$/m);
  assert.deepEqual(under("kimi"), ["! not logged in: kimi login"]);
  assert.match(texts.join("\n"), /^copilot\s+✓\s+copilot ✓\s+\?$/m);
  assert.deepEqual(under("copilot"), [
    "login not known; to log in: copilot login",
  ]);
  assert.match(texts.join("\n"), /^claude\s+✓\s+claude-agent-acp ✓\s+!$/m);
  assert.deepEqual(under("claude"), [
    "! the check timed out; to check again: /setup in the chat, or kapelle setup",
  ]);
  assert.deepEqual(under("codex"), [
    "! the check failed; to check again: /setup in the chat, or kapelle setup",
  ]);
  assert.match(texts.join("\n"), /^opencode\s+✓\s+opencode ✓\s+✓$/m);
  const kimi = lines.find((l) => l.text.startsWith("kimi "));
  const next = lines[lines.indexOf(kimi as (typeof lines)[number]) + 1];
  assert.equal(next?.tone, "warn");
  // A logged-in agent needs no line under it, and no hint is drawn as a `?`.
  assert.equal(texts.filter((t) => t.startsWith("to log in")).length, 0);
});

test("an agent with no state and no agent that is ready keep their own lines", () => {
  assert.deepEqual(setupRows(find({ id: "pi", measured: true }), 80), []);
  const lines = setupRows(
    find(
      {
        id: "pi",
        measured: true,
        state: "ready",
        program: "pi",
        acpProgram: "pi-acp",
        warning: "pi-acp 0.0.35 is not the build kapelle measured: 0.0.34.",
      },
      {
        id: "kimi",
        measured: true,
        state: "not_installed",
        program: "kimi",
        acpProgram: "kimi",
      },
    ),
    80,
  );
  const texts = lines.map((l) => l.text);
  assert.ok(
    texts.includes(
      "! pi-acp 0.0.35 is not the build kapelle measured: 0.0.34.",
    ),
  );
  assert.equal(
    lines[
      texts.indexOf(
        "! pi-acp 0.0.35 is not the build kapelle measured: 0.0.34.",
      )
    ]?.tone,
    "warn",
  );
  assert.ok(
    texts.includes(
      "After an install, run /setup in the chat, or kapelle setup.",
    ),
  );
  // The warnings are one block under the whole table: after the legend, with
  // a blank row above them.
  const at = texts.indexOf(
    "! pi-acp 0.0.35 is not the build kapelle measured: 0.0.34.",
  );
  assert.ok(texts.findIndex((t) => t.startsWith("◐ checking")) < at);
  assert.equal(texts[at - 1], "");
  assert.equal(
    setupRows(
      find({ id: "kimi", measured: true, state: "not_installed" }),
      80,
    ).some(
      (l) => l.text === "No agent is ready: install one." && l.tone === "warn",
    ),
    true,
  );
});

test("a pop-up too narrow drops the header first, then the legend", () => {
  // One long wrapper name: the header is the widest line of them all.
  const r = find({
    id: "claude",
    measured: true,
    state: "main_only",
    program: "claude",
    acpProgram: "x".repeat(60),
    install: "npm i -g x@1",
  });
  const all = setupRows(r, 200);
  const head = all[0]?.text ?? "";
  const legend = all.at(-1)?.text ?? "";
  const rest = Math.max(...all.slice(1).map((l) => l.text.length));
  assert.ok(head.length > rest, `${head.length} > ${rest}`);
  assert.ok(all.some((l) => l.text === legend));

  // Everything but the header fits.
  const withoutHead = setupRows(r, rest);
  assert.ok(!withoutHead.some((l) => l.text === head));
  assert.ok(withoutHead.some((l) => l.text === legend));
  // The legend does not fit either.
  const withoutBoth = setupRows(r, Math.min(rest, legend.length) - 1);
  assert.ok(!withoutBoth.some((l) => l.text === head));
  assert.ok(!withoutBoth.some((l) => l.text === legend));
});
