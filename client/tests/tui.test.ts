/**
 * The chat screen's own file — `client/tui.ts` (#652): `tui.json` sits beside
 * `client.json`, a bad or unsafe file gives the default logo, and a save
 * makes the folder and a 0600 file.
 */

import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unixOnly } from "../../integration/helpers.ts";
import { clientConfigPath } from "../daemon.ts";
import {
  DEFAULT_LOGO,
  DEFAULT_SCROLLBACK,
  readLogo,
  readScrollback,
  saveLogo,
  tuiConfigPath,
} from "../tui.ts";

const folder = async (t: test.TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "kapelle-tui-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test("tui.json sits beside client.json", () => {
  const env = { XDG_CONFIG_HOME: join(tmpdir(), "cfg") };
  assert.equal(
    tuiConfigPath(env),
    join(clientConfigPath(env), "..", "tui.json"),
  );
});

test("a save makes the folder, and the logo reads back", async (t) => {
  const file = join(await folder(t), "kapelle", "tui.json");
  assert.equal(await readLogo(file), DEFAULT_LOGO);
  assert.equal(DEFAULT_LOGO, "score");
  await saveLogo("ocean", file);
  assert.equal(await readLogo(file), "ocean");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { logo: "ocean" });
  await saveLogo("k", file);
  assert.equal(await readLogo(file), "k");
});

test("a save writes mode 0600", {
  skip: unixOnly("a file mode"),
}, async (t) => {
  const file = join(await folder(t), "tui.json");
  await saveLogo("code", file);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("a broken file or an unknown name gives the default", async (t) => {
  const file = join(await folder(t), "tui.json");
  for (const text of [
    '{"logo":"disco"}',
    '{"logo":7}',
    "{logo",
    "null",
    "[]",
    "{}",
  ]) {
    await writeFile(file, text, { mode: 0o600 });
    assert.equal(await readLogo(file), DEFAULT_LOGO, text);
  }
});

test("the saved scrollback reads back, and a wrong one is the hint (#670)", async (t) => {
  const file = join(await folder(t), "tui.json");
  assert.equal(DEFAULT_SCROLLBACK, "hint");
  assert.equal(await readScrollback(file), "hint");
  await writeFile(file, '{"scrollback":"full"}', { mode: 0o600 });
  assert.equal(await readScrollback(file), "full");
  for (const text of [
    '{"scrollback":"all"}',
    '{"scrollback":7}',
    '{"logo":"k"}',
    "{scrollback",
    "null",
    "[]",
  ]) {
    await writeFile(file, text, { mode: 0o600 });
    assert.equal(await readScrollback(file), DEFAULT_SCROLLBACK, text);
  }
  // Each key takes its own default, as `docs/CONFIG.md` says.
  await writeFile(file, '{"logo":"ocean","scrollback":"all"}', { mode: 0o600 });
  assert.equal(await readLogo(file), "ocean");
  assert.equal(await readScrollback(file), DEFAULT_SCROLLBACK);
});

test("a logo save keeps the scrollback already in the file (#670)", async (t) => {
  const file = join(await folder(t), "tui.json");
  await writeFile(file, '{"scrollback":"full","logo":"k"}', { mode: 0o600 });
  await saveLogo("ocean", file);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    logo: "ocean",
    scrollback: "full",
  });
  // A value the chat cannot read is kept as written; `/logo` edits the logo.
  await writeFile(file, '{"scrollback":7}', { mode: 0o600 });
  await saveLogo("k", file);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    logo: "k",
    scrollback: 7,
  });
});

test("a save leaves a file it cannot read as it is, and says why (#670 review)", {
  skip: unixOnly("a file mode"),
}, async (t) => {
  const file = join(await folder(t), "tui.json");
  const text = '{"logo":"ocean","scrollback":"full"}';
  await writeFile(file, text, { mode: 0o600 });
  await chmod(file, 0o644);
  await assert.rejects(saveLogo("k", file), /left as it is/);
  assert.equal(await readFile(file, "utf8"), text);
});

test("a save writes only over a file it read, and keeps every other key (#670 review)", async (t) => {
  const file = join(await folder(t), "tui.json");
  // Broken JSON, or a value that holds no object, has not been read.
  for (const text of ["{logo", "7", "[]", "null"]) {
    await writeFile(file, text, { mode: 0o600 });
    await assert.rejects(saveLogo("k", file), /left as it is/, text);
    assert.equal(await readFile(file, "utf8"), text, text);
  }
  // Where a file stands where the folder should be, `lstat` answers ENOTDIR
  // on Unix and ENOENT on Windows; either way the save writes nothing.
  await assert.rejects(saveLogo("k", join(file, "tui.json")));
  assert.equal(await readFile(file, "utf8"), "null");
  // Keys the chat does not know are kept as written.
  await writeFile(file, '{"logo":"k","scrollback":"full","other":1}', {
    mode: 0o600,
  });
  await saveLogo("ocean", file);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    logo: "ocean",
    scrollback: "full",
    other: 1,
  });
});

test("a file others can read is not read", {
  skip: unixOnly("a file mode"),
}, async (t) => {
  const file = join(await folder(t), "tui.json");
  await writeFile(file, '{"logo":"ocean"}', { mode: 0o600 });
  await chmod(file, 0o644);
  assert.equal(await readLogo(file), DEFAULT_LOGO);
  assert.equal(await readScrollback(file), DEFAULT_SCROLLBACK);
});

test("a link to a private file is not read", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const dir = await folder(t);
  const real = join(dir, "real.json");
  const file = join(dir, "tui.json");
  await writeFile(real, '{"logo":"ocean"}', { mode: 0o600 });
  await symlink(real, file);
  assert.equal(await readLogo(file), DEFAULT_LOGO);
  assert.equal(await readScrollback(file), DEFAULT_SCROLLBACK);
  // A save leaves the link, and what it points at, as they are.
  await assert.rejects(saveLogo("k", file), /left as it is/);
  assert.equal(await readFile(real, "utf8"), '{"logo":"ocean"}');
});
