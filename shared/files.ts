/**
 * A record file replaced by a rename (#658): one copy for every writer.
 *
 * Each record is written to a `.tmp` file and renamed over the old one, so a
 * reader never sees half a file. Windows refuses that rename with `EPERM`,
 * `EACCES` or `EBUSY` while another process has the old file open, such as a
 * client that reads `daemon.json` while it waits for the daemon. A reader
 * holds the file for a moment only, so on Windows the rename is tried again
 * for up to 2 s. Elsewhere a rename over an open file works, and an error is
 * thrown at once. A caller that writes with `await` uses `replaceFile`, so
 * the wait does not stop the daemon's other work.
 *
 * Like every file in `shared/`, this one imports only `shared/` and Node's
 * built-in modules, never another folder of the repo.
 */

import { renameSync } from "node:fs";
import { rename as renameAsync } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Whether a refused rename is tried again. */
const busy = (err: unknown, onWindows: boolean, until: number) =>
  onWindows &&
  BUSY.has((err as NodeJS.ErrnoException).code ?? "") &&
  Date.now() < until;

export function replaceFileSync(
  from: string,
  to: string,
  onWindows = process.platform === "win32",
  rename: (from: string, to: string) => void = renameSync,
  waitMs = 2_000,
): void {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      if (!busy(err, onWindows, until)) throw err;
      // A short synchronous sleep: the callers write synchronously.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

/** `replaceFileSync` for a caller that writes with `await`. */
export async function replaceFile(
  from: string,
  to: string,
  onWindows = process.platform === "win32",
  rename: (from: string, to: string) => Promise<void> = renameAsync,
  waitMs = 2_000,
): Promise<void> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      if (!busy(err, onWindows, until)) throw err;
      await sleep(10);
    }
  }
}
