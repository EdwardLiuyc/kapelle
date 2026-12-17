/**
 * The process-tree stop (M13-5): the Unix group-kill fallback and the Windows
 * liveness rule, on every system with a fake `ProcessSystem` (D15).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { killTree, type ProcessSystem } from "../process.ts";

function system(overrides: Partial<ProcessSystem> = {}): ProcessSystem {
  return {
    win32: true,
    taskkill: async () => ({ status: 0, stderr: "" }),
    alive: () => false,
    kill: () => {},
    wait: async () => {},
    ...overrides,
  };
}

test("Windows killTree treats 255 as done when the pid is gone", async () => {
  let called = 0;
  await killTree(
    4242,
    system({
      taskkill: async (pid) => {
        called = pid;
        return { status: 255, stderr: "no running instance" };
      },
    }),
  );
  assert.equal(called, 4242);
});

test("Windows killTree still throws when a 255 leaves the pid alive", async () => {
  await assert.rejects(
    killTree(
      4242,
      system({
        taskkill: async () => ({ status: 255, stderr: "access denied" }),
        alive: () => true,
      }),
    ),
    /taskkill 4242 exited 255: access denied/,
  );
});

test("Windows killTree does not fail on an exit code alone when the pid is gone", async () => {
  await killTree(
    4242,
    system({
      taskkill: async () => ({ status: 1, stderr: "access denied" }),
      alive: () => false,
    }),
  );
});

test("Windows killTree waits for a pid that is still ending after taskkill", async () => {
  let checks = 0;
  await killTree(4242, system({ alive: () => ++checks < 3 }));
  assert.equal(checks, 3, "it polled until the pid was gone");
});

test("Unix killTree kills the group, then the pid when it is not a group leader", async () => {
  const calls: [number, NodeJS.Signals][] = [];
  await killTree(
    123,
    system({
      win32: false,
      kill: (pid, signal) => {
        calls.push([pid, signal]);
        if (pid < 0)
          throw Object.assign(new Error("not a group"), { code: "ESRCH" });
      },
    }),
  );
  assert.deepEqual(calls, [
    [-123, "SIGKILL"],
    [123, "SIGKILL"],
  ]);
});

test("Unix killTree leaves the pid alone once the group kill succeeds", async () => {
  const calls: number[] = [];
  await killTree(
    123,
    system({
      win32: false,
      kill: (pid) => {
        calls.push(pid);
      },
    }),
  );
  assert.deepEqual(calls, [-123]);
});

test("Unix killTree resolves when the process is already gone", async () => {
  await killTree(
    123,
    system({
      win32: false,
      kill: () => {
        throw Object.assign(new Error("gone"), { code: "ESRCH" });
      },
    }),
  );
});
