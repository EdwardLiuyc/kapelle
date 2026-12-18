/**
 * The shared transport — `client/daemon.ts`, story M5-10a (#142).
 *
 * The daemon is faked with a bare HTTP server, so each reply is one line to
 * stage: an old version, a new one, an envelope, a refusal Node sent itself.
 * `tests/cli.test.ts` proves the same checks through the real verbs.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { userConfigPath } from "../../core/config.ts";
import { unixOnly, windowsOnly } from "../../integration/helpers.ts";
import { API_VERSION } from "../contract.ts";
import {
  call,
  checkVersion,
  clientConfigPath,
  type DaemonAddress,
  readClientDaemon,
  readDaemonFile,
  request,
  VersionRefused,
} from "../daemon.ts";
import { type Connect, followEvents, StreamClosed } from "../stream.ts";

/** A daemon that answers every request with `reply`, and records the
 *  headers it saw. */
async function fake(
  t: TestContext,
  reply: (res: ServerResponse, path: string) => void,
): Promise<DaemonAddress & { seen: IncomingHttpHeaders[] }> {
  const seen: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    reply(res, req.url ?? "/");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  return {
    port: (server.address() as AddressInfo).port,
    token: "tok",
    fromClient: false,
    seen,
  };
}

const json = (res: ServerResponse, status: number, body: unknown) =>
  res
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify(body));

const version = (major: number, minor: number) => (res: ServerResponse) =>
  json(res, 200, { apiVersion: { major, minor }, capabilities: [] });

test("client.json follows core/config.ts's XDG_CONFIG_HOME rule", () => {
  for (const env of [
    // `resolve`, so the value has a drive on Windows (D2).
    { XDG_CONFIG_HOME: resolve("/x/config") },
    { XDG_CONFIG_HOME: "" },
    { XDG_CONFIG_HOME: "relative" },
    {},
  ]) {
    assert.equal(
      dirname(clientConfigPath(env)),
      dirname(userConfigPath(env)),
      env.XDG_CONFIG_HOME,
    );
  }
});

test("on Windows, both config files refuse a drive-less XDG_CONFIG_HOME", {
  skip: windowsOnly(),
}, () => {
  const env = { XDG_CONFIG_HOME: "/c/Users/me/config" };
  assert.throws(() => clientConfigPath(env), /^Error: XDG_CONFIG_HOME must/);
  assert.throws(() => userConfigPath(env), /^Error: XDG_CONFIG_HOME must/);
});

test("client.json is strict, private and a full loopback origin", {
  skip: unixOnly("a Unix mode"),
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kapelle-client-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "kapelle", "client.json");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, "{}", { mode: 0o600 });

  assert.equal(await readClientDaemon(file), undefined);
  for (const [daemonAddress, port] of [
    ["http://127.0.0.1:4719", 4719],
    ["http://127.0.0.1:80", 80],
    ["http://127.0.0.1:65535", 65535],
  ] as const) {
    await writeFile(file, JSON.stringify({ daemonAddress, accessKey: "key" }), {
      mode: 0o600,
    });
    assert.deepEqual(await readClientDaemon(file), {
      port,
      token: "key",
      fromClient: true,
    });
  }

  const bad: [unknown, RegExp][] = [
    [{ daemonAddress: "http://127.0.0.1:4719" }, /must be set together/],
    [{ accessKey: "key" }, /must be set together/],
    [
      {
        daemonAddress: "http://127.0.0.1:4719",
        accessKey: "key",
        extra: true,
      },
      /unknown key "extra"/,
    ],
    [
      {
        daemonAddress: "https://127.0.0.1:4719",
        accessKey: "key",
      },
      /must be exactly/,
    ],
    [
      { daemonAddress: "http://localhost:4719", accessKey: "key" },
      /must be exactly/,
    ],
    [
      { daemonAddress: "http://127.0.0.1:0", accessKey: "key" },
      /must be exactly/,
    ],
    [
      { daemonAddress: "http://127.0.0.1:65536", accessKey: "key" },
      /must be exactly/,
    ],
    [
      { daemonAddress: "http://127.1:4719", accessKey: "key" },
      /must be exactly/,
    ],
    [
      { daemonAddress: "http://127.0.0.1:4719/", accessKey: "key" },
      /must be exactly/,
    ],
    [
      { daemonAddress: "http://127.0.0.1:4719/path", accessKey: "key" },
      /must be exactly/,
    ],
    [
      {
        daemonAddress: "http://SECRET@127.0.0.1:4719",
        accessKey: "key",
      },
      /must be exactly/,
    ],
    [{ daemonAddress: "http://127.0.0.1:4719", accessKey: "" }, /accessKey/],
    [
      {
        daemonAddress: "http://127.0.0.1:4719",
        accessKey: "SECRET\nTOKEN",
      },
      /accessKey/,
    ],
  ];
  for (const [body, expected] of bad) {
    await writeFile(file, JSON.stringify(body), { mode: 0o600 });
    await assert.rejects(readClientDaemon(file), (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, expected);
      assert.doesNotMatch(err.message, /SECRET/);
      return true;
    });
  }

  await writeFile(
    file,
    '{"daemonAddress":"http://127.0.0.1:4719","accessKey": SECRET-TOKEN}',
    { mode: 0o600 },
  );
  await assert.rejects(readClientDaemon(file), (err) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /not valid JSON/);
    assert.doesNotMatch(err.message, /SECRET/);
    return true;
  });
  await writeFile(
    file,
    JSON.stringify({
      daemonAddress: "http://127.0.0.1:4719",
      accessKey: "key",
    }),
  );
  await chmod(file, 0o400);
  await assert.rejects(readClientDaemon(file), /mode 0600/);
  await chmod(file, 0o644);
  await assert.rejects(readClientDaemon(file), /mode 0600/);
});

test("client.json refuses a symlink even when its target is private", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kapelle-client-symlink-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "real.json");
  const file = join(dir, "client.json");
  await writeFile(
    target,
    JSON.stringify({
      daemonAddress: "http://127.0.0.1:4719",
      accessKey: "key",
    }),
    { mode: 0o600 },
  );
  await symlink(target, file);

  await assert.rejects(readClientDaemon(file), /plain file owned by you/);
});

test("an unreachable daemon error names its origin, never the access key", async () => {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((ok, fail) =>
    server.close((err) => (err ? fail(err) : ok())),
  );
  await assert.rejects(
    checkVersion({ port, token: "SECRET-TOKEN", fromClient: false }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(
        err.message.includes(
          `the daemon at http://127.0.0.1:${port} did not answer`,
        ),
      );
      assert.doesNotMatch(err.message, /SECRET-TOKEN/);
      assert.ok(err.cause instanceof Error);
      return true;
    },
  );
});

test("an invalid access key is refused by version check without echoing it", async () => {
  await assert.rejects(
    checkVersion({ port: 1, token: "SECRET\nTOKEN", fromClient: false }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /access key from daemon\.json/);
      assert.match(err.message, /http:\/\/127\.0\.0\.1:1/);
      assert.match(err.message, /not a valid bearer token/);
      assert.doesNotMatch(err.message, /SECRET/);
      assert.doesNotMatch(err.message, /did not answer/);
      return true;
    },
  );
});

test("remote version refusals name the remote stop location on every path", async (t) => {
  const cases: [string, (res: ServerResponse) => void][] = [
    [
      "unreadable reply",
      (res) => res.writeHead(200, { "content-type": "text/plain" }).end("no"),
    ],
    [
      "no version route",
      (res) =>
        json(res, 404, {
          error: { code: "no_route", message: "no such route" },
        }),
    ],
    [
      "refused request",
      (res) =>
        json(res, 401, {
          error: { code: "unauthorized", message: "wrong token" },
        }),
    ],
    [
      "unreadable api version",
      (res) => json(res, 200, { apiVersion: { major: 1 } }),
    ],
    [
      "major mismatch",
      (res) =>
        json(res, 200, {
          apiVersion: { major: API_VERSION.major + 1, minor: 0 },
        }),
    ],
  ];
  for (const [name, reply] of cases) {
    const d = await fake(t, reply);
    await assert.rejects(checkVersion({ ...d, fromClient: true }), (err) => {
      assert.ok(err instanceof Error, name);
      assert.match(err.message, /machine that runs it/, name);
      assert.ok(err.message.includes(`http://127.0.0.1:${d.port}`), name);
      assert.doesNotMatch(err.message, /kapelle daemon stop/, name);
      return true;
    });
  }
});

test("the same version passes silently, with the token sent", async (t) => {
  const d = await fake(t, version(API_VERSION.major, API_VERSION.minor));
  assert.equal(await checkVersion(d), undefined);
  assert.deepEqual(
    d.seen.map((h) => h.authorization),
    ["Bearer tok"],
  );
});

test("the version check keeps whose key the daemon named, and clears it (M11-9)", async (t) => {
  const d = await fake(t, (res) =>
    json(res, 200, {
      apiVersion: API_VERSION,
      capabilities: [],
      person: "Alice",
    }),
  );
  await checkVersion(d);
  assert.equal(d.person, "Alice");
  const old = await fake(t, version(API_VERSION.major, API_VERSION.minor));
  Object.assign(old, { person: "Alice" });
  await checkVersion(old);
  assert.equal(old.person, undefined, "a daemon that names nobody");
});

test("the version check keeps the daemon's platform, and clears it for an old daemon (M13-7b)", async (t) => {
  const d = await fake(t, (res) =>
    json(res, 200, {
      apiVersion: API_VERSION,
      capabilities: [],
      platform: "win32",
    }),
  );
  await checkVersion(d);
  assert.equal(d.platform, "win32");
  // A daemon before 2.5 sends no platform: none is kept from the last one.
  const old = await fake(t, version(API_VERSION.major, 4));
  Object.assign(old, { platform: "win32" });
  await checkVersion(old);
  assert.equal(old.platform, undefined);
});

test("request keeps the caller's headers in every form fetch takes", async (t) => {
  const d = await fake(t, (res) => res.end());
  for (const headers of [
    { "last-event-id": "3" },
    new Headers({ "last-event-id": "3" }),
    [["last-event-id", "3"]] as [string, string][],
  ]) {
    await (await request(d, "/x", { headers })).text();
  }
  for (const h of d.seen) {
    assert.equal(h["last-event-id"], "3");
    assert.equal(h.authorization, "Bearer tok");
  }
  assert.equal(d.seen.length, 3);
});

test("a different minor is a warning that names both versions and the address", async (t) => {
  const d = await fake(t, version(API_VERSION.major, API_VERSION.minor + 1));
  const warning = await checkVersion(d);
  assert.ok(
    (warning ?? "").includes(
      `speaks API ${API_VERSION.major}.${API_VERSION.minor + 1} and this client ${API_VERSION.major}.${API_VERSION.minor}`,
    ),
  );
  assert.ok(
    (warning ?? "").includes(`the daemon at http://127.0.0.1:${d.port}`),
  );
});

test("a different major is refused, and the refusal ends a stream", async (t) => {
  const d = await fake(t, version(API_VERSION.major + 1, 0));
  await assert.rejects(checkVersion(d), (err) => {
    assert.ok(err instanceof VersionRefused);
    assert.match(err.message, /update the client or the daemon/);
    assert.match(err.message, /kapelle daemon stop/);
    return true;
  });
});

test("a daemon with no GET /version is refused, and names the stop verb", async (t) => {
  const d = await fake(t, (res) =>
    json(res, 404, { error: { code: "no_route", message: "no such route" } }),
  );
  await assert.rejects(checkVersion(d), (err) => {
    assert.ok(err instanceof VersionRefused);
    assert.match(err.message, /kapelle daemon stop/);
    return true;
  });
});

test("a 2xx non-JSON /version is a fatal refusal, not a retry", async (t) => {
  const d = await fake(t, (res) =>
    res.writeHead(200, { "content-type": "text/plain" }).end("not json"),
  );
  await assert.rejects(checkVersion(d), (err) => {
    assert.ok(err instanceof VersionRefused);
    assert.ok(err instanceof StreamClosed);
    assert.match(err.message, /no readable API version/);
    assert.match(err.message, /non-JSON/);
    assert.match(err.message, /kapelle daemon stop/);
    assert.doesNotMatch(err.message, /undefined/);
    return true;
  });

  // The same refusal out of `connect` must end the stream, not retry it.
  let tries = 0;
  const connect: Connect = async () => {
    tries += 1;
    if (tries === 1) await checkVersion(d);
    return undefined;
  };
  const events: unknown[] = [];
  await assert.rejects(
    (async () => {
      for await (const event of followEvents(connect)) events.push(event);
    })(),
    VersionRefused,
  );
  assert.equal(tries, 1, "a non-JSON /version must not be retried");
  assert.deepEqual(events, []);
});

test("a non-404 /version refusal keeps the daemon's message", async (t) => {
  const d = await fake(t, (res) =>
    json(res, 401, {
      error: { code: "unauthorized", message: "missing or wrong token" },
    }),
  );
  await assert.rejects(checkVersion(d), (err) => {
    assert.ok(err instanceof VersionRefused);
    assert.ok(err instanceof StreamClosed);
    assert.equal(
      err.message,
      `the daemon at http://127.0.0.1:${d.port} refused GET /version: ` +
        "missing or wrong token; stop it with: kapelle daemon stop",
    );
    return true;
  });
});

test("a /version with no readable major/minor is refused without undefined", async (t) => {
  for (const apiVersion of [
    { major: 1 },
    { minor: 4 },
    {},
    { major: "1", minor: 4 },
    { major: 1, minor: 4.5 },
    "1.4",
    null,
  ]) {
    const d = await fake(t, (res) =>
      json(res, 200, { apiVersion, capabilities: [] }),
    );
    await assert.rejects(checkVersion(d), (err) => {
      assert.ok(err instanceof VersionRefused);
      assert.match(err.message, /no readable API version/);
      assert.match(err.message, /kapelle daemon stop/);
      assert.doesNotMatch(err.message, /undefined/);
      return true;
    });
  }
});

test("a refusal answers the envelope; one with no envelope answers the status", async (t) => {
  const d = await fake(t, (res, path) => {
    if (path === "/envelope") {
      json(res, 409, { error: { code: "run_ended", message: "ended" } });
    } else if (path === "/no-message") {
      json(res, 409, { error: { code: "x" } });
    } else if (path === "/empty-message") {
      json(res, 409, { error: { code: "x", message: "" } });
    } else if (path === "/bad-code") {
      json(res, 409, { error: { code: 42 } });
    } else {
      res.writeHead(408).end();
    }
  });
  assert.deepEqual(await call(d, "/envelope"), {
    ok: false,
    status: 409,
    error: { code: "run_ended", message: "ended" },
  });
  assert.deepEqual(await call(d, "/bare"), {
    ok: false,
    status: 408,
    error: { code: "", message: "HTTP 408" },
  });
  // An envelope whose `message` is missing or empty is unusable: the status
  // stands in, and a string `code` is kept when there is one.
  assert.deepEqual(await call(d, "/no-message"), {
    ok: false,
    status: 409,
    error: { code: "x", message: "HTTP 409" },
  });
  assert.deepEqual(await call(d, "/empty-message"), {
    ok: false,
    status: 409,
    error: { code: "x", message: "HTTP 409" },
  });
  assert.deepEqual(await call(d, "/bad-code"), {
    ok: false,
    status: 409,
    error: { code: "", message: "HTTP 409" },
  });
});

test("daemon.json: missing, unready or an address", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kapelle-client-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "daemon.json");
  assert.equal(await readDaemonFile(file), "missing");
  for (const text of [
    "null",
    "{",
    '{"port":1}',
    '{"port":0,"token":"x"}',
    '{"port":-1,"token":"x"}',
    '{"port":1.5,"token":"x"}',
    '{"port":65536,"token":"x"}',
  ]) {
    await writeFile(file, text);
    assert.equal(await readDaemonFile(file), "unready", text);
  }
  await writeFile(file, '{"port":1,"token":"x","pid":2}');
  assert.deepEqual(await readDaemonFile(file), {
    port: 1,
    token: "x",
    fromClient: false,
  });
});

test("client/ loads nothing under core/ or protocol/ at runtime", async () => {
  // A child process, so the hook sees every module load from a cold start.
  // `import type` is erased, so contract.ts's types from protocol/ load nothing.
  const root = join(import.meta.dirname, "..", "..");
  // Enumerate top-level `client/*.ts` so a new module cannot escape the
  // import. `client/tests/` is a subdirectory, not a top-level file.
  const files = (await readdir(join(root, "client"), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => entry.name)
    .sort();
  const script = `
    import { registerHooks } from "node:module";
    const seen = [];
    registerHooks({
      resolve(spec, ctx, next) {
        const r = next(spec, ctx);
        seen.push(r.url);
        return r;
      },
    });
    for (const f of ${JSON.stringify(files)}) {
      await import(new URL("client/" + f, ${JSON.stringify(`file://${root}/`)}));
    }
    console.log(JSON.stringify(seen));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--input-type=module",
    "-e",
    script,
  ]);
  const seen: string[] = JSON.parse(stdout);
  assert.ok(seen.some((u) => u.endsWith("/client/daemon.ts")));
  assert.deepEqual(
    seen.filter((u) => /\/(core|protocol)\//.test(u)),
    [],
  );
});
