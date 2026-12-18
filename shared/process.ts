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
 * **On Windows the identity is a named pipe** (D4, D11). kapelle does not call
 * `ps` there: Git for Windows can put a `ps.exe` on the `PATH` that does not
 * take these flags. So a process that writes a record opens a pipe with a
 * random name instead, and keeps it open until it exits. Windows deletes the
 * pipe when the process ends, for any reason. A checker that connects knows
 * the process is alive; a missing pipe means the record is old, whatever its
 * pid. The pipe carries no message and no key. The name is not a secret; it
 * is random, so nothing can make it before its owner does.
 *
 * Like every file in `shared/`, this one imports only `shared/` and Node's
 * built-in modules, never another folder of the repo.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import { promisify } from "node:util";

const run = promisify(execFile);

/** How long a pipe may take to answer. A live one answers in 1 ms
 *  (`docs/FINDINGS.md` §Windows), even while its process is busy. */
const PIPE_WAIT_MS = 2_000;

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
 * The command that reads a start time, or `null` where kapelle does not call
 * `ps`: on Windows (D4). A function of its own so the choice is tested on
 * every system.
 */
export function identityCommand(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } | null {
  if (platform === "win32") return null;
  return { command: "ps", args: ["-p", String(pid), "-o", "lstart="] };
}

/**
 * A process's start time, as `ps` prints it — `null` when it cannot be read
 * (the process is gone, or `ps` is not answering), and always on Windows.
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
  const cmd = identityCommand(pid);
  if (cmd === null) return null;
  try {
    const { stdout } = await run(cmd.command, cmd.args, {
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

/** A new Windows pipe name: `\\.\pipe\kapelle-` and 32 random hex digits. */
export function pipeName(): string {
  return `\\\\.\\pipe\\kapelle-${randomBytes(16).toString("hex")}`;
}

let ownPipeName: Promise<string> | undefined;

/**
 * This process's pipe, on Windows only: opened at the first call and reused
 * after it. It is `unref`ed, so it never keeps the process alive, and nothing
 * closes it, so it lasts until the process exits. A connection is closed at
 * once: the pipe answers "alive" and nothing more. Elsewhere it refuses:
 * there the name would make a file in the current folder.
 */
export function ownPipe(): Promise<string> {
  if (process.platform !== "win32") {
    return Promise.reject(new Error("ownPipe is for Windows only"));
  }
  ownPipeName ??= new Promise<string>((ok, fail) => {
    const name = pipeName();
    const server = createServer((socket) => socket.destroy());
    server.once("error", fail);
    server.listen(name, () => {
      server.unref();
      ok(name);
    });
  }).catch((err: unknown) => {
    ownPipeName = undefined;
    throw err;
  });
  return ownPipeName;
}

/**
 * Does the process that opened `name` still run? `ENOENT` is the one answer
 * that means gone. Any other error, or no answer in time, counts as alive:
 * the safe side, where a record is refused rather than taken over.
 */
export function pipeAnswers(name: string): Promise<boolean> {
  return new Promise((ok) => {
    let socket: ReturnType<typeof connect>;
    try {
      socket = connect(name);
    } catch {
      // A name `connect` cannot take at all, such as "", is not "gone".
      ok(true);
      return;
    }
    const done = (alive: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      ok(alive);
    };
    const timer = setTimeout(() => done(true), PIPE_WAIT_MS);
    socket.once("connect", () => done(true));
    socket.once("error", (err: NodeJS.ErrnoException) =>
      done(err.code !== "ENOENT"),
    );
  });
}
