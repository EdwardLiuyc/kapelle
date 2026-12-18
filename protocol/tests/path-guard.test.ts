/** Direct tests for the disk-reading workspace path guard. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join, type PlatformPath, posix, win32 } from "node:path";
import { test } from "node:test";

import { tempDir, unixOnly, windowsOnly } from "../../integration/helpers.ts";
import {
  guardPathOnDisk,
  isPathInside,
  relativePathKey,
} from "../path-guard.ts";

/** The comparison `linkPaths` and `pathsConflict` make on the key. */
const overlaps = (a: string, b: string, p: PlatformPath): boolean => {
  const ka = relativePathKey(a, p);
  const kb = relativePathKey(b, p);
  return ka === kb || ka.startsWith(`${kb}/`) || kb.startsWith(`${ka}/`);
};

/** The 8.3 name of an existing folder, or `undefined` when 8.3 is off. */
function shortNameOf(path: string): string | undefined {
  const result = spawnSync(
    process.env.ComSpec ?? "cmd.exe",
    ["/d", "/c", `for %I in ("${path}") do @echo %~sI`],
    { encoding: "utf8", windowsVerbatimArguments: true },
  );
  const short = (result.stdout ?? "").trim();
  return !result.error && result.status === 0 && short && short !== path
    ? short
    : undefined;
}

/** `path.win32` gives the Windows rules on every system (M13 D15). */
test("containment follows the path module's case, drive and separator rules", () => {
  assert.equal(isPathInside("/root", "/root", posix), true);
  assert.equal(isPathInside("/root", "/root/file", posix), true);
  assert.equal(isPathInside("/root", "/root/..file", posix), true);
  assert.equal(isPathInside("/root", "/root/../outside", posix), false);
  assert.equal(isPathInside("/root", "/root-sibling/file", posix), false);
  assert.equal(isPathInside("/Root", "/root/file", posix), false);
  assert.equal(isPathInside("root", "root/file", posix), false);

  assert.equal(isPathInside("C:\\Root", "c:\\root\\file", win32), true);
  assert.equal(isPathInside("C:\\Root", "C:\\Root\\..file", win32), true);
  assert.equal(isPathInside("C:\\Root", "C:\\Root\\..\\outside", win32), false);
  assert.equal(isPathInside("C:\\Root", "C:\\RootSibling\\file", win32), false);
  assert.equal(isPathInside("C:\\Root", "D:\\Root\\file", win32), false);
  assert.equal(isPathInside("C:\\Root", "C:relative", win32), false);
  assert.equal(isPathInside("C:\\Root", "c:/root/mix\\file", win32), true);
  assert.equal(isPathInside("\\\\?\\C:\\Root", "C:\\Root\\file", win32), true);
  assert.equal(
    isPathInside(
      "\\\\?\\UNC\\server\\share\\Root",
      "\\\\server\\share\\Root\\file",
      win32,
    ),
    true,
  );
});

test("overlaps and conflicts differ only in case on Windows", () => {
  assert.equal(
    relativePathKey("Folder\\Sub/./File.ts", win32),
    "folder/sub/file.ts",
  );
  assert.equal(
    relativePathKey("./Folder\\Sub/File.ts", posix),
    "Folder/Sub/File.ts",
  );

  assert.equal(overlaps("Src/App.ts", "src", win32), true);
  assert.equal(overlaps("Src/App.ts", "src", posix), false);
  assert.equal(overlaps("A/B\\C", "a/b/c", win32), true);
  assert.equal(overlaps("A/B", "a/C", win32), false);
});

test("the root and a missing in-root tail are allowed", async (t) => {
  const root = await realpath(await tempDir(t));
  assert.equal(await guardPathOnDisk(root, ".", { write: false }), root);
  assert.equal(
    await guardPathOnDisk(root, "new/nested/file.txt", { write: true }),
    join(root, "new/nested/file.txt"),
  );
});

test("an outside read needs its explicit allowance", async (t) => {
  const root = await realpath(await tempDir(t));
  const outside = await realpath(await tempDir(t));
  const path = join(outside, "missing.txt");

  await assert.rejects(
    guardPathOnDisk(root, path, { write: false }),
    /path outside workspace root refused/,
  );
  assert.equal(
    await guardPathOnDisk(root, path, {
      write: false,
      allowReadOutsideRoot: true,
    }),
    path,
  );
});

test("a write outside the root is refused even when outside reads are allowed", async (t) => {
  const root = await realpath(await tempDir(t));
  const outside = await realpath(await tempDir(t));

  await assert.rejects(
    guardPathOnDisk(root, join(outside, "file.txt"), {
      write: true,
      allowReadOutsideRoot: true,
    }),
    /path outside workspace root refused/,
  );
});

test("a root-name prefix does not make a sibling path part of the root", async (t) => {
  const root = await realpath(await tempDir(t));
  await mkdir(`${root}-sibling`);
  t.after(() => rm(`${root}-sibling`, { recursive: true, force: true }));

  await assert.rejects(
    guardPathOnDisk(root, `${root}-sibling/file.txt`, { write: false }),
    /path outside workspace root refused/,
  );
});

test("a symlink escape is refused, while an in-root link keeps its requested name", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const root = await realpath(await tempDir(t));
  const outside = await realpath(await tempDir(t));
  await symlink(outside, join(root, "escape"), "dir");
  await mkdir(join(root, "target"));
  await symlink(join(root, "target"), join(root, "inside"), "dir");

  await assert.rejects(
    guardPathOnDisk(root, "escape/file.txt", { write: true }),
    /path outside workspace root refused/,
  );
  assert.equal(
    await guardPathOnDisk(root, "inside/file.txt", { write: true }),
    join(root, "inside/file.txt"),
  );
});

test("an unresolved symlink is refused even when its target would be in-root", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const root = await realpath(await tempDir(t));
  await symlink(join(root, "missing-target"), join(root, "dangling"), "file");

  await assert.rejects(
    guardPathOnDisk(root, "dangling", { write: true }),
    /unresolved symlink refused/,
  );
});

test("Windows native realpath normalizes case, 8.3 names and \\\\?\\ paths", {
  skip: windowsOnly(),
}, async (t) => {
  const root = realpathSync.native(await tempDir(t));
  await mkdir(join(root, "Folder"));
  await writeFile(join(root, "Folder", "File.txt"), "x\n");
  const file = join(root, "Folder", "File.txt");

  const differentCase = join(root.toUpperCase(), "folder", "file.txt");
  assert.equal(
    await guardPathOnDisk(root.toLowerCase(), differentCase, { write: false }),
    differentCase,
  );

  const short = shortNameOf(root);
  if (short === undefined) {
    t.diagnostic("8.3 names are off for this folder");
  } else {
    assert.equal(await guardPathOnDisk(short, file, { write: false }), file);
  }

  const prefixedRoot = `\\\\?\\${root}`;
  const prefixedFile = `\\\\?\\${file}`;
  assert.equal(
    await guardPathOnDisk(prefixedRoot, prefixedFile, { write: false }),
    prefixedFile,
  );
});
