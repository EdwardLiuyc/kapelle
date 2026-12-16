import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { needs } from "../../integration/helpers.ts";
import { processIdentity } from "../process.ts";

test("processIdentity is normalized across TZ changes", {
  skip: needs("ps"),
}, async (t) => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGKILL"));
  const pid = child.pid as number;
  const originalTz = process.env.TZ;
  try {
    process.env.TZ = "UTC";
    const utc = await processIdentity(pid);
    assert.ok(utc, "ps could not read the child's start time");
    process.env.TZ = "America/New_York";
    assert.equal(await processIdentity(pid), utc);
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
