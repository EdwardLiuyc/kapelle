import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { needs } from "../../integration/helpers.ts";
import { isAlive, processIdentity } from "../process.ts";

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
