/**
 * People and access keys over a real daemon and CLI (M11-8). A person is
 * added on the daemon's machine, its key is used over HTTP, the daemon
 * restarts, and a cancellation takes effect without another restart.
 */

import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  bootDaemon,
  type Daemon,
  daemonApi,
  spawnCli,
  startDaemon,
  tempDir,
} from "../integration/helpers.ts";

async function cli(
  t: Parameters<typeof spawnCli>[0],
  env: Record<string, string>,
  args: string[],
) {
  const r = await spawnCli(t, args, "cli.ts", env).done;
  assert.equal(r.code, 0, r.stderr);
  return r;
}

test("a person key is issued, used, listed, survives restart, and cancels without restart", async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: join(state, "config-home"),
  };
  let d: Daemon = await bootDaemon(t, runtime, [], state);

  const person = await cli(t, env, ["daemon", "person", "add", "Alice"]);
  assert.match(person.stdout, /added person Alice/);

  const added = await cli(t, env, [
    "daemon",
    "key",
    "add",
    "Alice",
    "--label",
    "laptop",
  ]);
  const keyId = /^added (k-[0-9a-f]{16}) for Alice \(laptop\)$/m.exec(
    added.stdout,
  )?.[1];
  const clearKey = /^key: ([0-9a-f]{64})$/m.exec(added.stdout)?.[1];
  assert.ok(keyId, added.stdout);
  assert.ok(clearKey, added.stdout);
  assert.equal(
    added.stdout.split(clearKey).length - 1,
    1,
    "the clear key is shown once",
  );
  assert.match(added.stdout, /shown only once/);
  assert.equal(added.stderr.includes(clearKey), false);

  const file = join(state, "kapelle", "people.json");
  const text = readFileSync(file, "utf8");
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.equal(text.includes(clearKey), false);
  assert.match(text, /"sha256": "[0-9a-f]{64}"/);
  assert.match(text, /"label": "laptop"/);

  const used = await daemonApi(d, "GET", "/version", undefined, clearKey);
  assert.equal(used.status, 200);
  const operator = await daemonApi(d, "GET", "/version", undefined, d.token);
  assert.equal(operator.status, 200);

  const listed = await cli(t, env, ["daemon", "key", "list"]);
  assert.ok(listed.stdout.includes(`Alice\n  ${keyId}  laptop`), listed.stdout);
  assert.equal(listed.stdout.includes(clearKey), false);
  assert.equal(listed.stdout.includes(d.token), false);

  for (const [name, value] of [
    ["a clear key", clearKey],
    ["the operator token", d.token],
  ] as const) {
    const refused = await spawnCli(
      t,
      ["daemon", "key", "cancel", value],
      "cli.ts",
      env,
    ).done;
    assert.equal(refused.code, 1, name);
    assert.match(refused.stderr, /key id must be/);
    assert.equal(
      refused.stdout.includes(value),
      false,
      `${name} is absent from stdout`,
    );
    assert.equal(
      refused.stderr.includes(value),
      false,
      `${name} is absent from stderr`,
    );
  }
  assert.equal(
    (await daemonApi(d, "GET", "/version", undefined, clearKey)).status,
    200,
    "a refused cancellation leaves the key working",
  );

  process.kill(d.pid, "SIGTERM");
  assert.equal((await d.done).code, 0);
  d = await bootDaemon(t, runtime, [], state);

  const afterRestart = await daemonApi(
    d,
    "GET",
    "/version",
    undefined,
    clearKey,
  );
  assert.equal(afterRestart.status, 200, "a person key survives a restart");
  assert.equal(
    (await daemonApi(d, "GET", "/version", undefined, d.token)).status,
    200,
    "the new operator token is still accepted",
  );

  const cancelled = await cli(t, env, ["daemon", "key", "cancel", keyId]);
  assert.ok(
    cancelled.stdout.includes(`cancelled ${keyId} for Alice`),
    cancelled.stdout,
  );
  const refused = await daemonApi<{ error: { code: string } }>(
    d,
    "GET",
    "/version",
    undefined,
    clearKey,
  );
  assert.equal(refused.status, 401);
  assert.equal(refused.body.error.code, "unauthorized");
  assert.equal(
    (await daemonApi(d, "GET", "/version", undefined, d.token)).status,
    200,
  );

  const afterCancel = await cli(t, env, ["daemon", "key", "list"]);
  assert.doesNotMatch(afterCancel.stdout, new RegExp(keyId));
});

test("a malformed people file warns at boot without stopping the daemon", async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const dir = join(state, "kapelle");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "people.json"), "not JSON\n", { mode: 0o600 });

  const started = startDaemon(t, runtime, [], state);
  const died = started.done.then((r) => {
    throw new Error(`daemon exited ${r.code}: ${r.stderr}`);
  });
  await Promise.race([started.waitFor("listening on "), died]);
  died.catch(() => {});
  assert.match(
    started.output().stderr,
    /warning: .*people\.json/,
    "the warning is printed before the daemon listens",
  );
  assert.ok(started.child.pid !== undefined);
  process.kill(started.child.pid, "SIGTERM");
  const finished = await started.done;
  assert.equal(finished.code, 0);
});

test("the local key verbs refuse malformed shapes without writing", async (t) => {
  const runtime = await tempDir(t);
  const state = await tempDir(t);
  const env = {
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: join(state, "config-home"),
  };
  for (const args of [
    ["daemon", "person", "add"],
    ["daemon", "key", "add", "Alice"],
    ["daemon", "key", "list", "--label", "laptop"],
    ["daemon", "key", "cancel"],
  ]) {
    const r = await spawnCli(t, args, "cli.ts", env).done;
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, /^usage: kapelle daemon start/m);
  }
  assert.equal(
    existsSync(join(state, "kapelle", "people.json")),
    false,
    "a refused verb wrote no key file",
  );
});
