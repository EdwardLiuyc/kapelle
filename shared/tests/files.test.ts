import assert from "node:assert/strict";
import { test } from "node:test";
import { replaceFile, replaceFileSync } from "../files.ts";

const refusing = (times: number, code = "EPERM") => {
  const calls: string[] = [];
  const rename = (from: string, to: string) => {
    calls.push(`${from}>${to}`);
    if (calls.length <= times) {
      throw Object.assign(new Error(`${code}: refused`), { code });
    }
  };
  return { calls, rename };
};

test("on Windows a rename refused while the file is open is tried again (#658)", () => {
  const { calls, rename } = refusing(2);
  replaceFileSync("a.tmp", "a", true, rename);
  assert.equal(calls.length, 3);
});

test("elsewhere, or for another error, a refused rename throws at once", () => {
  const unix = refusing(1);
  assert.throws(() => replaceFileSync("a.tmp", "a", false, unix.rename), {
    code: "EPERM",
  });
  assert.equal(unix.calls.length, 1);

  const gone = refusing(1, "ENOENT");
  assert.throws(() => replaceFileSync("a.tmp", "a", true, gone.rename), {
    code: "ENOENT",
  });
  assert.equal(gone.calls.length, 1);
});

test("on Windows a rename that stays refused throws once the wait is over", () => {
  const { calls, rename } = refusing(Number.POSITIVE_INFINITY, "EBUSY");
  assert.throws(() => replaceFileSync("a.tmp", "a", true, rename, 50), {
    code: "EBUSY",
  });
  assert.ok(calls.length > 1);
});

test("the async replace waits without stopping other work (#658)", async () => {
  const { calls, rename } = refusing(2);
  let ran = false;
  setImmediate(() => {
    ran = true;
  });
  await replaceFile("a.tmp", "a", true, async (from, to) => {
    rename(from, to);
  });
  assert.equal(calls.length, 3);
  assert.equal(ran, true, "other work ran during the wait");

  const unix = refusing(1);
  await assert.rejects(
    replaceFile("a.tmp", "a", false, async (from, to) => unix.rename(from, to)),
    { code: "EPERM" },
  );
  assert.equal(unix.calls.length, 1);
});
