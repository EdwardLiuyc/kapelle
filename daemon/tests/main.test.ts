/**
 * The boot's pure choices — `daemon/main.ts`: which host tools may name an
 * unrecorded daemon's pid, and the line that tells the person how to stop it
 * (M13-6a, D4). The boot itself runs as a subprocess in `tests/daemon.test.ts`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { pidTools, unrecordedLine } from "../main.ts";

test("Windows starts no ss or lsof; Linux and macOS keep theirs", () => {
  assert.deepEqual(pidTools("win32"), []);
  assert.deepEqual(pidTools("linux"), ["ss", "lsof"]);
  assert.deepEqual(pidTools("darwin"), ["lsof"]);
});

test("the stop line names taskkill on Windows and kill -TERM elsewhere", () => {
  const windows = unrecordedLine(4719, undefined, "win32");
  assert.match(windows, /netstat -ano \| findstr :4719/);
  assert.match(windows, /taskkill \/PID <pid> \/T \/F/);
  assert.match(
    unrecordedLine(4719, 12, "linux"),
    /\(pid 12\); stop it manually with: kill -TERM 12$/,
  );
  assert.match(
    unrecordedLine(4719, undefined, "darwin"),
    /its pid could not be identified$/,
  );
});
