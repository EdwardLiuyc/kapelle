/**
 * A process's identity and liveness (D13): one copy for every layer.
 *
 * A bare pid can be reused, so a record that names a process also keeps its
 * start time. The daemon's sweep (`core/sweep.ts`), its harness record
 * (`daemon/children.ts`) and the client's daemon lifecycle
 * (`client/lifecycle.ts`) all compare it. Each read must match the other
 * readers byte for byte, or a live process reads as stale; that is why there
 * is one copy. Liveness has the same rule: `EPERM` means the process exists
 * but is not ours, so every caller must read it as alive.
 *
 * Like every file in `shared/`, this one imports only `shared/` and Node's
 * built-in modules, never another folder of the repo.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Is `pid` a live process? `EPERM` means it exists but is not ours. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A process's start time, as `ps` prints it — `null` when it cannot be read
 * (the process is gone, or `ps` is not answering).
 *
 * `ps` rather than `/proc`: one implementation for both supported platforms,
 * and equality is all a caller needs. Both reads are normalized to `C`/UTC,
 * so a locale- or timezone-formatted start time compares equal across
 * processes and a recycled pid does not.
 *
 * **Asynchronous because of one caller.** `daemon/children.ts` records the
 * identity from the `_client_harness_spawned` listener, and a synchronous
 * fork+exec there blocks the event loop for every other run — SSE writes and
 * permission answers included — on the spawn of each task's harness.
 */
export async function processIdentity(pid: number): Promise<string | null> {
  try {
    const { stdout } = await run("ps", ["-p", String(pid), "-o", "lstart="], {
      timeout: 2_000,
      env: { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" },
      windowsHide: true,
    });
    const identity = stdout.trim();
    return identity === "" ? null : identity;
  } catch {
    return null;
  }
}
