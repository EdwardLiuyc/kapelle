/**
 * The loop routes — `daemon/routes/loops.ts`, story M11-6 (#480): the list
 * and the whole first message, both read from the daemon's disk. The lookup
 * rules are in `core/tests/loop.test.ts`, and `tests/loop-cli.test.ts` starts
 * a loop from a remote client.
 */

import assert from "node:assert/strict";
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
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
  unixOnly,
} from "../integration/helpers.ts";

const SHIPPED = join(REPO, "assets", "loops");

async function fixture(t: TestContext, add = true) {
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
  if (add) await addRepo(d, repo);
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

test("an invalid recipe name is invalid_request, not no_recipe (M11-6)", async (t) => {
  const { d, repo } = await fixture(t);
  for (const recipe of ["../fix", "bad\0name"]) {
    const invalid = await api<ErrorReply>(d, "POST", "/loops/message", {
      cwd: repo,
      recipe,
      task: "480",
    });
    assert.equal(invalid.status, 400, JSON.stringify(recipe));
    assert.equal(invalid.body.error.code, "invalid_request");
    assert.match(invalid.body.error.message, /file name/i);
  }
});

test("the loop routes accept a folder outside every added repository (M11-6)", async (t) => {
  const { d, repo } = await fixture(t, false);
  const encoded = encodeURIComponent(repo);
  const listed = await api<LoopListReply>(d, "GET", `/loops?cwd=${encoded}`);
  assert.equal(listed.status, 200);
  assert.ok(
    listed.body.recipes.some(
      (recipe) =>
        recipe.name === "fix" &&
        recipe.path === join(repo, ".kapelle", "loops", "fix.md"),
    ),
    JSON.stringify(listed.body.recipes),
  );

  const built = await api<LoopMessageReply>(d, "POST", "/loops/message", {
    cwd: repo,
    recipe: "fix",
    task: "480",
  });
  assert.equal(built.status, 200);
  assert.match(built.body.text, /\[the recipe: fix\]\n# repo fix/);
});

test("an unreadable recipe or its folder is internal, not no_recipe (M11-6)", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root reads any mode"),
}, async (t) => {
  const { d, repo } = await fixture(t);
  const loops = join(repo, ".kapelle", "loops");
  const recipe = join(loops, "fix.md");
  for (const [path, mode] of [
    [recipe, 0o000],
    [loops, 0o000],
  ] as const) {
    await chmod(path, mode);
    try {
      const unreadable = await api<ErrorReply>(d, "POST", "/loops/message", {
        cwd: repo,
        recipe: "fix",
        task: "480",
      });
      assert.equal(unreadable.status, 500, path);
      assert.equal(unreadable.body.error.code, "internal", path);
      assert.ok(
        unreadable.body.error.message.startsWith(`cannot read ${recipe}: `),
        unreadable.body.error.message,
      );
    } finally {
      await chmod(path, path === loops ? 0o755 : 0o644);
    }
  }
});

test("POST /loops/message refuses malformed recipe, task and note fields (M11-6)", async (t) => {
  const { d, repo } = await fixture(t);
  const cases = [
    {
      name: "empty recipe",
      body: { recipe: "" },
      message: '"recipe" must be a non-empty string',
    },
    {
      name: "recipe is not a string",
      body: { recipe: 7 },
      message: '"recipe" must be a non-empty string',
    },
    {
      name: "task is not a string",
      body: { task: 7 },
      message: '"task" must be a non-empty string',
    },
    {
      name: "note is not a string",
      body: { note: 7 },
      message: '"note" must be a string',
    },
  ];
  for (const c of cases) {
    const r = await api<ErrorReply>(d, "POST", "/loops/message", {
      cwd: repo,
      recipe: "fix",
      task: "480",
      ...c.body,
    });
    assert.equal(r.status, 400, c.name);
    assert.deepEqual(
      r.body.error,
      { code: "invalid_request", message: c.message },
      c.name,
    );
  }
});

test("POST /loops/message treats an empty note as no note (M11-6)", async (t) => {
  const { d, repo } = await fixture(t);
  const bare = await api<LoopMessageReply>(d, "POST", "/loops/message", {
    cwd: repo,
    recipe: "fix",
    task: "480",
  });
  const empty = await api<LoopMessageReply>(d, "POST", "/loops/message", {
    cwd: repo,
    recipe: "fix",
    task: "480",
    note: "",
  });
  assert.equal(bare.status, 200);
  assert.equal(empty.status, 200);
  assert.equal(empty.body.text, bare.body.text);
  assert.ok(!empty.body.text.includes("[the note]"));
});

test("GET /loops reports a recipe folder it cannot read (M11-6)", {
  skip:
    unixOnly("a Unix mode") ||
    (process.getuid?.() === 0 && "root reads any mode"),
}, async (t) => {
  const { d, repo } = await fixture(t);
  const loops = join(repo, ".kapelle", "loops");
  for (const mode of [0o000, 0o400]) {
    await chmod(loops, mode);
    try {
      const r = await api<ErrorReply>(
        d,
        "GET",
        `/loops?cwd=${encodeURIComponent(repo)}`,
      );
      assert.equal(r.status, 500, `mode ${mode.toString(8)}`);
      assert.equal(r.body.error.code, "internal", `mode ${mode.toString(8)}`);
      assert.match(r.body.error.message, /EACCES|permission denied/);
    } finally {
      await chmod(loops, 0o755);
    }
  }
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
