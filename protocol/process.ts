/**
 * Stopping a process tree (M13-5).
 *
 * **Unix keeps the group kill.** `killTree(pid)` sends SIGKILL to the process
 * group first, then to the pid itself when the process is not a group leader
 * (for example `AcpAgent`'s child, which is not detached).
 *
 * **Windows runs `taskkill /PID <pid> /T /F` with no shell and
 * `windowsHide`.** The exit code does not decide success: `taskkill` returned
 * 255 ("There is no running instance of the task") when a child exited during
 * a stop (`docs/FINDINGS.md` §Windows), and 255 also covers access denied. A
 * stop is done when the process is gone; `killTree` throws only when the pid
 * is still alive after `taskkill`.
 *
 * **A child left behind after its parent exits is out of reach of
 * `taskkill /T`**, which finds a tree only while its first pid exists. The
 * caller must therefore bound its own read or drain after the stop;
 * `AcpAgent.stop()` does that with `STDIO_DRAIN_MS`. `core/sweep.ts`'s
 * `terminate()` is not ported: on Windows no agent start time is verifiable,
 * so the boot sweep never signals one (D4).
 *
 * **`taskkill` itself is bounded.** If it does not exit within the wait, it
 * is killed and reported as an error, so a stuck `taskkill` cannot wedge a
 * caller that is waiting for the pid to go. The whole Windows stop can take
 * up to 10 s: 5 s for a stuck `taskkill`, then 5 s for the pid to disappear.
 */

import { spawn } from "node:child_process";
import { isAlive } from "../shared/process.ts";

/** What `killTree` reads of the system. A test passes a fake one. */
export interface ProcessSystem {
  win32: boolean;
  taskkill(pid: number): Promise<{
    status: number | null;
    stderr: string;
    error?: Error;
  }>;
  alive(pid: number): boolean;
  kill(pid: number, signal: NodeJS.Signals): void;
  wait(ms: number): Promise<void>;
}

/** How long `taskkill` may run before it is killed. */
const TASKKILL_SPAWN_TIMEOUT_MS = 5_000;
/** How long to wait for the pid after `taskkill`. The test helper
 *  `taskkillTree` keeps its older 10 s `gone()` budget; the two are not
 *  interchangeable. */
const PID_GONE_GRACE_MS = 5_000;
const TASKKILL_POLL_MS = 50;

/** Runs `taskkill` for one pid. `spawnTaskkill` and `timeoutMs` are for a
 *  test that proves the command and the timeout without Windows. */
export function runTaskkill(
  pid: number,
  spawnTaskkill: typeof spawn = spawn,
  timeoutMs = TASKKILL_SPAWN_TIMEOUT_MS,
): Promise<{
  status: number | null;
  stderr: string;
  error?: Error;
}> {
  return new Promise((ok) => {
    let stderr = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (status: number | null, error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      ok({ status, stderr: stderr.trim(), error });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawnTaskkill("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      finish(null, err as Error);
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // It may have exited between the timer firing and this call.
      }
      finish(
        null,
        new Error(`taskkill ${pid} did not exit within ${timeoutMs} ms`),
      );
    }, timeoutMs);
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (text: string) => {
      stderr += text;
    });
    child.once("error", (err) => finish(null, err));
    child.once("close", (status) => finish(status));
  });
}

const SYSTEM: ProcessSystem = {
  win32: process.platform === "win32",
  taskkill: runTaskkill,
  alive: isAlive,
  kill: (pid, signal) => {
    process.kill(pid, signal);
  },
  wait: (ms) => new Promise((ok) => setTimeout(ok, ms)),
};

async function waitGone(pid: number, sys: ProcessSystem): Promise<boolean> {
  if (!sys.alive(pid)) return true;
  for (let waited = 0; waited < PID_GONE_GRACE_MS; waited += TASKKILL_POLL_MS) {
    await sys.wait(TASKKILL_POLL_MS);
    if (!sys.alive(pid)) return true;
  }
  return false;
}

/**
 * Stop `pid` and its process tree. On Windows the taskkill exit code is not a
 * success list: throw only when the pid is still alive afterwards.
 */
export async function killTree(
  pid: number,
  sys: ProcessSystem = SYSTEM,
): Promise<void> {
  if (!sys.win32) {
    try {
      sys.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Not a group leader; fall back to the process itself.
    }
    try {
      sys.kill(pid, "SIGKILL");
    } catch {
      // Already gone: the stop is done.
    }
    return;
  }

  const result = await sys.taskkill(pid);
  if (await waitGone(pid, sys)) return;
  const why =
    result.error?.message ??
    (result.stderr === "" ? "still alive" : result.stderr);
  throw new Error(`taskkill ${pid} exited ${result.status}: ${why}`);
}
