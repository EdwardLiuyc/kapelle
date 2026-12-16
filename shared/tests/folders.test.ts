import assert from "node:assert/strict";
import { userInfo } from "node:os";
import path from "node:path";
import test from "node:test";
import { envFolder, notOwned, type OwnStat, type Want } from "../folders.ts";

const file = (uid: number, mode: number): OwnStat => ({
  isDirectory: () => false,
  isFile: () => true,
  uid,
  mode,
});
/** What `lstat` reports for a symlink or a Windows junction. */
const link: OwnStat = {
  isDirectory: () => false,
  isFile: () => false,
  uid: -1,
  mode: 0o666,
};
const want: Want = {
  kind: "file",
  unix: { mode: (m) => m === 0o600, refusal: "unix refusal" },
};

test("on Unix, the owner and the mode decide, with the caller's message", () => {
  const { uid } = userInfo();
  assert.equal(notOwned("f", file(uid, 0o600), want, false), undefined);
  assert.equal(notOwned("f", file(uid, 0o644), want, false), "unix refusal");
  assert.equal(
    notOwned("f", file(uid + 1, 0o600), want, false),
    "unix refusal",
  );
  assert.equal(notOwned("f", link, want, false), "unix refusal");
});

test("on Windows, uid -1 and mode 0666 pass, and a link is refused", () => {
  assert.equal(notOwned("f", file(-1, 0o666), want, true), undefined);
  assert.match(
    notOwned("f", link, want, true) ?? "",
    /f must be a plain file, not a link or a folder\./,
  );
  const folder = { ...want, kind: "folder" as const };
  assert.match(
    notOwned("d", link, folder, true) ?? "",
    /d must be a real folder, not a link or a file\./,
  );
  assert.match(
    notOwned("d", file(-1, 0o666), folder, true) ?? "",
    /d must be a real folder, not a link or a file\./,
  );
});

const names = ["XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME"];
for (const name of [...names, "LOCALAPPDATA"]) {
  test(`on Windows, a drive-less rooted ${name} is refused by name`, () => {
    for (const value of ["/c/Users/me", "\\Users\\me", "\\\\server"]) {
      assert.throws(
        () => envFolder({ [name]: value }, name, path.win32),
        (err: Error) =>
          err.message.startsWith(`${name} must be a full Windows path`) &&
          err.message.endsWith(value),
      );
    }
    for (const value of [
      "C:\\Users\\me",
      "c:/Users/me",
      "\\\\server\\share",
      "//server/share",
    ]) {
      assert.equal(envFolder({ [name]: value }, name, path.win32), value);
    }
  });
}

test("empty or relative means unset; Unix keeps a rooted value", () => {
  for (const value of [undefined, "", "rel", "C:rel"]) {
    assert.equal(envFolder({ X: value }, "X", path.win32), undefined);
  }
  assert.equal(envFolder({ X: "/c/x" }, "X", path.posix), "/c/x");
  assert.equal(envFolder({ X: "rel" }, "X", path.posix), undefined);
});
