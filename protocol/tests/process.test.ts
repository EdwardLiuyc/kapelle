/**
 * The process-tree stop (M13-5): the Unix group-kill fallback and the Windows
 * liveness rule, on every system with a fake `ProcessSystem` (D15).
 */

import assert from "node:assert/strict";
import type { spawn } from "node:child_process";
import { test } from "node:test";

import { killTree, type ProcessSystem, runTaskkill } from "../process.ts";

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

type SpawnCall = {
  command: string;
  args: string[];
  options: unknown;
};

test("runTaskkill runs taskkill directly with /T /F and windowsHide (M13-5)", async () => {
  const calls: SpawnCall[] = [];
  const spawnTaskkill = ((
    command: string,
    args: string[],
    options: unknown,
  ) => {
    calls.push({ command, args, options });
    return {
      stderr: null,
      once(event: string, listener: (value: unknown) => void) {
        if (event === "close") queueMicrotask(() => listener(255));
        return this;
      },
      kill() {
        return true;
      },
    };
  }) as unknown as typeof spawn;

  const result = await runTaskkill(4242, spawnTaskkill, 100);

  assert.equal(result.status, 255);
  assert.deepEqual(calls, [
    {
      command: "taskkill",
      args: ["/PID", "4242", "/T", "/F"],
      options: {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      },
    },
  ]);
});

test("runTaskkill kills a taskkill that does not exit and reports the timeout (M13-5)", async () => {
  let killed = false;
  const spawnTaskkill = (() => ({
    stderr: null,
    once() {
      return this;
    },
    kill() {
      killed = true;
      return true;
    },
  })) as unknown as typeof spawn;

  const result = await runTaskkill(4242, spawnTaskkill, 20);

  assert.equal(killed, true, "the hung taskkill is killed");
  assert.equal(result.status, null);
  assert.match(result.error?.message ?? "", /did not exit within 20 ms/);
});

test("runTaskkill collects stderr from the taskkill child (M13-5)", async () => {
  let data: ((text: string) => void) | undefined;
  let close: ((status: number | null) => void) | undefined;
  const spawnTaskkill = (() => ({
    stderr: {
      setEncoding() {},
      on(event: string, listener: (text: string) => void) {
        if (event === "data") data = listener;
        return this;
      },
    },
    once(event: string, listener: (value: unknown) => void) {
      if (event === "close")
        close = listener as (status: number | null) => void;
      return this;
    },
    kill() {
      return true;
    },
  })) as unknown as typeof spawn;

  const resultPromise = runTaskkill(4242, spawnTaskkill, 100);
  data?.("Access is denied.\n");
  close?.(255);

  const result = await resultPromise;
  assert.equal(result.status, 255);
  assert.equal(result.stderr, "Access is denied.");
});

test("runTaskkill reports a spawn error from the taskkill child (M13-5)", async () => {
  let fail: ((err: Error) => void) | undefined;
  const spawnTaskkill = (() => ({
    stderr: null,
    once(event: string, listener: (value: unknown) => void) {
      if (event === "error") fail = listener as (err: Error) => void;
      return this;
    },
    kill() {
      return true;
    },
  })) as unknown as typeof spawn;

  const resultPromise = runTaskkill(4242, spawnTaskkill, 100);
  fail?.(Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));

  const result = await resultPromise;
  assert.equal(result.status, null);
  assert.match(result.error?.message ?? "", /spawn ENOENT/);
});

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
