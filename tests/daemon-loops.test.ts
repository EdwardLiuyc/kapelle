/**
 * The loop routes — `daemon/routes/loops.ts`, story M11-6 (#480): the list
 * and the whole first message, both read from the daemon's disk. The lookup
 * rules are in `core/tests/loop.test.ts`, and `tests/loop-cli.test.ts` starts
 * a loop from a remote client.
 */

import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type {
  ErrorReply,
  LoopListReply,
  LoopMessageReply,
} from "../client/contract.ts";
import {
  addRepo,
  daemonApi as api,
  bootDaemon as boot,
  gitRepo,
  REPO,
  tempDir,
} from "../integration/helpers.ts";

const SHIPPED = join(REPO, "assets", "loops");

async function fixture(t: TestContext) {
  const home = await realpath(await tempDir(t));
  const config = await realpath(await tempDir(t));
  const user = join(config, "kapelle", "loops");
  await mkdir(user, { recursive: true });
  await writeFile(join(user, "fix.md"), "# user fix\n");
  await writeFile(join(user, "mine.md"), "# mine\n");
  const repo = await realpath(
    await gitRepo(t, {
      files: {
        ".kapelle/loops/fix.md": "# repo fix\n\nsteps\n",
      },
    }),
  );
  const d = await boot(t, await tempDir(t), [], undefined, {
    HOME: home,
    XDG_CONFIG_HOME: config,
  });
  await addRepo(d, repo);
  return { d, repo, user };
}

test("GET /loops lists every recipe and winning folder from the daemon's disk (M11-6)", async (t) => {
  const { d, repo, user } = await fixture(t);
  const r = await api<LoopListReply>(
    d,
    "GET",
    `/loops?cwd=${encodeURIComponent(repo)}`,
  );
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.folders, [
    join(repo, ".kapelle", "loops"),
    user,
    SHIPPED,
  ]);
  assert.deepEqual(r.body.recipes, [
    {
      name: "fix",
      path: join(repo, ".kapelle", "loops", "fix.md"),
      wins: true,
    },
    {
      name: "fix",
      path: join(user, "fix.md"),
      wins: false,
    },
    { name: "mine", path: join(user, "mine.md"), wins: true },
    { name: "starter", path: join(SHIPPED, "starter.md"), wins: true },
  ]);
});

test("POST /loops/message builds today's exact first message, and a missing recipe is no_recipe (M11-6)", async (t) => {
  const { d, repo, user } = await fixture(t);
  const built = await api<LoopMessageReply>(d, "POST", "/loops/message", {
    cwd: repo,
    recipe: "fix",
    task: "480",
    note: "keep it small",
  });
  assert.equal(built.status, 200);
  const skill = (
    await readFile(join(REPO, "assets", "orchestrator.md"), "utf8")
  ).trim();
  assert.equal(
    built.body.text,
    [
      "[the orchestrator skill]",
      skill,
      "",
      "[the recipe: fix]",
      "# repo fix\n\nsteps",
      "",
      "[the task]",
      "480",
      "",
      "[the note]",
      "keep it small",
    ].join("\n"),
  );

  const missing = await api<ErrorReply>(d, "POST", "/loops/message", {
    cwd: repo,
    recipe: "nope",
    task: "480",
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "no_recipe");
  assert.match(missing.body.error.message, /^no recipe named nope: looked in /);
  assert.ok(
    missing.body.error.message.includes(user),
    missing.body.error.message,
  );
});

test("the loop routes refuse a bad folder and body before reading a recipe (M11-6)", async (t) => {
  const { d, repo } = await fixture(t);
  const badFolder = await api<ErrorReply>(d, "GET", "/loops?cwd=nope");
  assert.equal(badFolder.status, 400);
  assert.equal(badFolder.body.error.code, "invalid_request");

  const body = await api<ErrorReply>(d, "POST", "/loops/message", {
    cwd: repo,
    recipe: "fix",
    task: " ",
  });
  assert.equal(body.status, 400);
  assert.equal(body.body.error.code, "invalid_request");

  const extra = await api<ErrorReply>(d, "POST", "/loops/message", {
    cwd: repo,
    recipe: "fix",
    task: "480",
    extra: true,
  });
  assert.equal(extra.status, 400);
  assert.match(extra.body.error.message, /unknown field "extra"/);
});
