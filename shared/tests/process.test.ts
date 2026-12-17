import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { needs, testPipe } from "../../integration/helpers.ts";
import {
  identityCommand,
  isAlive,
  ownPipe,
  pipeAnswers,
  pipeName,
  processIdentity,
} from "../process.ts";

const windowsOnly = process.platform !== "win32" && "Windows only";

test("processIdentity is normalized across TZ changes", {
  skip: needs("ps"),
}, async () => {
  const originalTz = process.env.TZ;
  try {
    process.env.TZ = "UTC";
    const utc = await processIdentity(process.pid);
    assert.ok(utc, "ps could not read this process's start time");
    process.env.TZ = "America/New_York";
    assert.equal(await processIdentity(process.pid), utc);
  } finally {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  }
});

test("processIdentity is null for a process that is gone", {
  skip: needs("ps"),
}, async () => {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((ok) => child.once("exit", ok));
  assert.equal(await processIdentity(child.pid as number), null);
});

test("isAlive treats EPERM as alive and ESRCH as gone", (t) => {
  let code = "EPERM";
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error(code), { code });
  });
  assert.equal(isAlive(4242), true);
  code = "ESRCH";
  assert.equal(isAlive(4242), false);
});

test("the identity command is ps, and none on Windows (D4)", () => {
  for (const platform of ["linux", "darwin"] as const) {
    assert.deepEqual(identityCommand(42, platform), {
      command: "ps",
      args: ["-p", "42", "-o", "lstart="],
    });
  }
  assert.equal(identityCommand(42, "win32"), null);
});

test("processIdentity starts no process on Windows", {
  skip: windowsOnly,
}, async () => {
  assert.equal(await processIdentity(process.pid), null);
});

test("a pipe name is a Windows pipe with a random part (D11)", () => {
  const name = pipeName();
  assert.match(name, /^\\\\\.\\pipe\\kapelle-[0-9a-f]{32}$/);
  assert.notEqual(pipeName(), name);
});

test("a pipe answers while it is open, and not once it is gone", async (t) => {
  assert.equal(await pipeAnswers(await testPipe(t, true)), true);
  assert.equal(await pipeAnswers(await testPipe(t, false)), false);
});

test("a pipe that does not answer in time counts as alive", async (t) => {
  const name = await testPipe(t, false);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = pipeAnswers(name);
  t.mock.timers.tick(2_000);
  assert.equal(await pending, true);
});

test("a name connect cannot take at all counts as alive", async () => {
  assert.equal(await pipeAnswers(""), true);
});

test("this process's pipe is refused off Windows", {
  skip: process.platform === "win32" && "Windows: ownPipe opens a pipe there",
}, async () => {
  await assert.rejects(ownPipe(), /Windows only/);
});

test("this process's pipe is opened once and answers", {
  skip: windowsOnly,
}, async () => {
  const name = await ownPipe();
  assert.equal(await ownPipe(), name);
  assert.equal(await pipeAnswers(name), true);
});
