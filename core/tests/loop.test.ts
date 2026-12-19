/**
 * Loop recipes — `core/loop.ts`, stories M8-5 (#269) and M11-6 (#480): the
 * daemon-side lookup order, the list, a missing recipe, and the first
 * message's parts. The HTTP routes are in `tests/daemon-loops.test.ts`; the
 * client wrapper is in `client/tests/loop.test.ts`.
 */

import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { userConfigPath } from "../../core/config.ts";
import {
  shortNameOf,
  substDrive,
  unixOnly,
  windowsOnly,
} from "../../integration/helpers.ts";
import { listRecipes, loopFolders, loopMessage } from "../loop.ts";

/** The package's own folder, last in every lookup (M10-4). */
const SHIPPED = join(import.meta.dirname, "..", "..", "assets", "loops");
const STARTER = {
  name: "starter",
  path: join(SHIPPED, "starter.md"),
  wins: true,
};

/** A repository folder (a `.git` is enough) with a subfolder, and a config
 *  home, each with the recipes given. */
async function folders(
  t: TestContext,
  repo: Record<string, string>,
  user: Record<string, string>,
) {
  // The real path: the lookup walks it (macOS links /var to /private/var).
  const root = await realpath(await mkdtemp(join(tmpdir(), "kapelle-loop-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const top = join(root, "repo");
  const sub = join(top, "src");
  const home = join(root, "config");
  await mkdir(join(top, ".git"), { recursive: true });
  await mkdir(sub);
  const write = async (dir: string, files: Record<string, string>) => {
    await mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      await writeFile(join(dir, name), text);
    }
  };
  await write(join(top, ".kapelle", "loops"), repo);
  await write(join(home, "kapelle", "loops"), user);
  return { root, top, sub, env: { XDG_CONFIG_HOME: home } };
}

test("the user folder follows core/config.ts's XDG_CONFIG_HOME rule", () => {
  for (const env of [
    // `resolve`, so the value has a drive on Windows (D2).
    { XDG_CONFIG_HOME: resolve("/x/config") },
    { XDG_CONFIG_HOME: "" },
    { XDG_CONFIG_HOME: "relative" },
    {},
  ]) {
    const user = loopFolders("/", env).at(-2);
    assert.equal(
      user,
      join(dirname(userConfigPath(env)), "loops"),
      env.XDG_CONFIG_HOME,
    );
  }
});

test("the repository's folder comes first, found from a subfolder or a link to one, by the real path; outside one, only the user's and the package's", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const f = await folders(t, { "fix.md": "repo fix" }, {});
  const user = join(f.env.XDG_CONFIG_HOME, "kapelle", "loops");
  assert.deepEqual(loopFolders(f.sub, f.env), [
    join(f.top, ".kapelle", "loops"),
    user,
    SHIPPED,
  ]);
  assert.deepEqual(loopFolders(f.root, f.env), [user, SHIPPED]);

  // A --cwd through a symlink to a subfolder is still inside the repository.
  const link = join(f.root, "src-link");
  await symlink(f.sub, link);
  assert.deepEqual(loopFolders(link, f.env), [
    join(f.top, ".kapelle", "loops"),
    user,
    SHIPPED,
  ]);
  const start = await loopMessage({ recipe: "fix", task: "7" }, link, f.env);
  assert.ok("text" in start && start.text.includes("repo fix"));
  // A link from another repository into this one names this one, as git
  // and the daemon do, not the repository the link sits in.
  const other = join(f.root, "other");
  await mkdir(join(other, ".git"), { recursive: true });
  await symlink(f.sub, join(other, "in"));
  assert.deepEqual(loopFolders(join(other, "in"), f.env), [
    join(f.top, ".kapelle", "loops"),
    user,
    SHIPPED,
  ]);
});

test("Windows: loopFolders returns one repository folder for every spelling (issue #647)", {
  skip: windowsOnly(),
}, async (t) => {
  const f = await folders(t, { "fix.md": "repo fix" }, {});
  const expected = [
    join(f.top, ".kapelle", "loops"),
    join(f.env.XDG_CONFIG_HOME, "kapelle", "loops"),
    SHIPPED,
  ];
  assert.deepEqual(loopFolders(f.top, f.env), expected);
  assert.deepEqual(loopFolders(f.top.toUpperCase(), f.env), expected);
  assert.deepEqual(loopFolders(`\\\\?\\${f.top}`, f.env), expected);

  await t.test("8.3 short name", (st) => {
    const shortRoot = shortNameOf(f.root);
    if (shortRoot === undefined) {
      st.skip("no distinct 8.3 name for this folder");
      return;
    }
    assert.deepEqual(loopFolders(join(shortRoot, "repo"), f.env), expected);
  });

  await t.test("mapped/subst drive", (st) => {
    const mapped = substDrive(st, f.top);
    if ("reason" in mapped) {
      st.skip(mapped.reason);
      return;
    }
    assert.deepEqual(loopFolders(`${mapped.drive}\\`, f.env), expected);
  });
});

test("the list names each recipe and its folder; for one name the repository's wins", async (t) => {
  const f = await folders(
    t,
    { "fix.md": "repo fix", "notes.txt": "not a recipe" },
    { "fix.md": "user fix", "mine.md": "mine" },
  );
  await mkdir(join(f.top, ".kapelle", "loops", "dir.md"));
  const repo = join(f.top, ".kapelle", "loops");
  const user = join(f.env.XDG_CONFIG_HOME, "kapelle", "loops");
  assert.deepEqual(await listRecipes(f.sub, f.env), [
    { name: "fix", path: join(repo, "fix.md"), wins: true },
    { name: "fix", path: join(user, "fix.md"), wins: false },
    { name: "mine", path: join(user, "mine.md"), wins: true },
    STARTER,
  ]);
  // The start reads the one that wins.
  const start = await loopMessage({ recipe: "fix", task: "7" }, f.sub, f.env);
  assert.ok("text" in start && start.text.includes("repo fix"));
  assert.ok(!start.text.includes("user fix"));
  const mine = await loopMessage({ recipe: "mine", task: "7" }, f.sub, f.env);
  assert.ok("text" in mine && mine.text.includes("\nmine\n"));
});

test("a directory named like a recipe neither wins nor hides the user's file", async (t) => {
  const f = await folders(t, {}, { "fix.md": "user fix" });
  const repo = join(f.top, ".kapelle", "loops");
  const user = join(f.env.XDG_CONFIG_HOME, "kapelle", "loops");
  await mkdir(join(repo, "fix.md"));

  assert.deepEqual(await listRecipes(f.sub, f.env), [
    { name: "fix", path: join(user, "fix.md"), wins: true },
    STARTER,
  ]);
  const start = await loopMessage({ recipe: "fix", task: "7" }, f.sub, f.env);
  assert.ok("text" in start && start.text.includes("user fix"));
});

test("a link to a recipe file counts by what it points to, and a broken one is skipped", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const f = await folders(t, {}, { "fix.md": "user fix" });
  const repo = join(f.top, ".kapelle", "loops");
  const user = join(f.env.XDG_CONFIG_HOME, "kapelle", "loops");
  const target = join(f.root, "linked.md");
  await writeFile(target, "linked fix\n");
  await symlink(target, join(repo, "fix.md"));
  assert.deepEqual(await listRecipes(f.sub, f.env), [
    { name: "fix", path: join(repo, "fix.md"), wins: true },
    { name: "fix", path: join(user, "fix.md"), wins: false },
    STARTER,
  ]);
  const start = await loopMessage({ recipe: "fix", task: "7" }, f.sub, f.env);
  assert.ok("text" in start && start.text.includes("linked fix"));

  await rm(target);
  assert.deepEqual(await listRecipes(f.sub, f.env), [
    { name: "fix", path: join(user, "fix.md"), wins: true },
    STARTER,
  ]);
  const fallback = await loopMessage(
    { recipe: "fix", task: "7" },
    f.sub,
    f.env,
  );
  assert.ok("text" in fallback && fallback.text.includes("user fix"));
});

test("the package's starter is found in an empty repository, and a person's recipe of the same name wins (M10-4)", async (t) => {
  const empty = await folders(t, {}, {});
  assert.deepEqual(await listRecipes(empty.sub, empty.env), [STARTER]);
  const start = await loopMessage(
    { recipe: "starter", task: "add a --version flag" },
    empty.sub,
    empty.env,
  );
  assert.ok("text" in start, JSON.stringify(start));
  assert.match(start.text, /\n\[the recipe: starter\]\n# starter\n/);

  const f = await folders(t, { "starter.md": "repo starter" }, {});
  const repo = join(f.top, ".kapelle", "loops");
  assert.deepEqual(await listRecipes(f.sub, f.env), [
    { name: "starter", path: join(repo, "starter.md"), wins: true },
    { ...STARTER, wins: false },
  ]);
  const mine = await loopMessage(
    { recipe: "starter", task: "7" },
    f.sub,
    f.env,
  );
  assert.ok("text" in mine && mine.text.includes("repo starter"));
  assert.ok(!mine.text.includes("# starter\n"));
});

test("a missing recipe is refused by name, with every folder it looked in", async (t) => {
  const f = await folders(t, {}, {});
  const r = await loopMessage({ recipe: "nope", task: "7" }, f.sub, f.env);
  assert.deepEqual(r, {
    kind: "no_recipe",
    error: `no recipe named nope: looked in ${join(f.top, ".kapelle", "loops")} and ${join(f.env.XDG_CONFIG_HOME, "kapelle", "loops")} and ${SHIPPED}`,
  });
  // A name is a file name: no path out of the folder.
  const out = await loopMessage({ recipe: "../x", task: "7" }, f.sub, f.env);
  assert.ok(
    "error" in out &&
      out.kind === "invalid_recipe" &&
      out.error.includes('no "/"'),
    JSON.stringify(out),
  );
});

test("the first message holds the skill, the recipe, the task and the note, in that order", async (t) => {
  const f = await folders(t, { "fix.md": "# fix\n\nthe steps\n" }, {});
  const r = await loopMessage(
    { recipe: "fix", task: "269", note: "skip the bot" },
    f.top,
    f.env,
  );
  assert.ok("text" in r);
  const skillLabel = "[the orchestrator skill]\n";
  const recipeAt = r.text.indexOf("\n\n[the recipe: fix]\n");
  assert.equal(r.text.slice(0, skillLabel.length), skillLabel);
  assert.ok(
    recipeAt > skillLabel.length,
    `the skill part is empty: ${JSON.stringify(r.text.slice(0, 120))}`,
  );
  assert.equal(
    r.text.slice(recipeAt + 2),
    [
      "[the recipe: fix]",
      "# fix\n\nthe steps",
      "",
      "[the task]",
      "269",
      "",
      "[the note]",
      "skip the bot",
    ].join("\n"),
  );
  // No note: no note part.
  const bare = await loopMessage({ recipe: "fix", task: "269" }, f.top, f.env);
  assert.ok("text" in bare && bare.text.endsWith("[the task]\n269"));
});

test("an unreadable skill is a refusal, not a throw (#368 review)", async (t) => {
  // A throw escapes `runCommand`, and the full screen reads any throw there
  // as "the daemon is not reachable".
  const f = await folders(t, { "fix.md": "steps\n" }, {});
  const missing = join(f.root, "no-skill.md");
  const r = await loopMessage(
    { recipe: "fix", task: "7" },
    f.top,
    f.env,
    missing,
  );
  assert.ok("error" in r && r.kind === "read_failed", JSON.stringify(r));
  assert.ok(r.error.startsWith(`cannot read ${missing}: `), r.error);
});
