/**
 * Which agents are installed here (M9-3, #298).
 *
 * **The agent first, then its ACP program.** For each registry entry with a
 * `setup`, look on `PATH` for the agent's own program (`pi`), then for the
 * ACP program kapelle starts (`pi-acp`). opencode, copilot and kimi are their
 * own ACP program. Each version comes from `--version`, so no session
 * starts and no token is spent; pi-acp has no such flag, so its version
 * comes from its npm `package.json`.
 *
 * **The daemon's `PATH` is the one that counts** (decided 2026-10-15): the
 * daemon starts the agents. So the daemon runs this, never a client.
 *
 * **The saved file holds facts only**: found or not, and each version. The
 * state, the install command and the version warning are worked out when it
 * is read, from today's registry, so a new `measuredOn` needs no new find.
 * A file that lacks a registry entry reads as missing, and the next ask
 * finds again.
 *
 * `done` is the person's own "I have seen this, stop showing it" (#298). Only
 * `POST /harnesses/done` sets it; a find keeps it.
 *
 * **The install (M9-3b, #335) runs npm, with arguments from the registry
 * only.** The command is the entry's npm package at `measuredOn.version`, so
 * no version warning follows it, and the list shows that same command. It
 * runs without a shell, one agent at a time, with a time limit. kapelle
 * never installs a main program (D6, as amended).
 *
 * **On Windows every program starts through `protocol/launch.ts`** (M13-3):
 * the find, each `--version`, and npm. A find sees a `.cmd` launcher npm
 * wrote, so pi-acp's `package.json` is the one above the launcher's target,
 * not above the launcher. The target is resolved with `realPathSyncOnDisk`
 * (M13-7a), so any Windows spelling reaches the same package. A launcher
 * kapelle refuses counts as not found, so a run never meets an agent setup
 * called ready. npm is the one bundled with the daemon's Node.
 *
 * **Stopping takes the whole tree** (M13-5): the version probe, the npm
 * timeout and `stopNpmInstalls()` await `killTree` (`protocol/process.ts`).
 * On Windows that runs `taskkill /T /F`, which finds a child only while the
 * first pid exists; a child the parent left behind is outside its reach.
 * The timeout and output caps still let callers settle, though awaiting
 * `killTree` can add up to its Windows worst case of about 10 s.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  findOnPath,
  type Launch,
  resolveLaunch,
  type Search,
  type System,
} from "../protocol/launch.ts";
import { killTree } from "../protocol/process.ts";
import { AGENTS, type EnvSpec, resolveEnv } from "../protocol/registry.ts";
import { replaceFileSync } from "../shared/files.ts";
import { realPathSyncOnDisk, stateDir } from "./runtime.ts";

/** What the find saw for one agent. */
interface Found {
  program: boolean;
  version?: string;
  acp: boolean;
  acpVersion?: string;
}

/** `harnesses.json`. */
export interface Setup {
  checkedAt: string;
  done: boolean;
  found: Record<string, Found>;
}

/** One agent, as `GET /harnesses` shows it. */
export interface AgentSetup {
  id: string;
  state: "ready" | "main_only" | "not_installed";
  program: string;
  version?: string;
  acpProgram: string;
  acpVersion?: string;
  /** The command that installs the ACP program; on `main_only` only. */
  install?: string;
  /** The ACP program is not the build kapelle measured. */
  warning?: string;
}

/** How long one `npm i -g` may take. Under undici's 300 s body timeout, so
 *  the chat's reply stream is not cut while npm is quiet. Awaiting `killTree`
 *  can add its Windows worst case of about 10 s before `runNpm` settles. */
const INSTALL_TIMEOUT_MS = 180_000;

/** The npm processes the daemon still runs, so a shutdown can stop them. */
const npmRunning = new Set<ChildProcess>();

/** How long one `--version` may take. Awaiting `killTree` can add its Windows
 *  worst case of about 10 s before the probe settles. */
const VERSION_TIMEOUT_MS = 5000;

/** The most stdout+stderr a version probe may collect. Ordinary version
 *  lines are tiny; a program that floods its output is not one we can read. */
const VERSION_OUTPUT_LIMIT = 64 * 1024;

/** The first `x.y.z` in a version line: `opencode v2.0.18`, `GitHub
 *  Copilot CLI 1.0.91.`, `@agentclientprotocol/codex-acp 2.2.2`. */
const VERSION = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]*[0-9A-Za-z])?/;

/** What `file --version` says, or nothing. stdin is closed, so a program
 *  that ignores the flag reads its end and stops. A probe gets the
 *  environment its harness would get: no `KAPELLE_*`, and the entry's own
 *  `env` (claude drops its parent session's variables). The timeout or output limit
 *  stops its whole process tree with `killTree` (M13-5): a child can ignore
 *  SIGTERM, and one that leaves a descendant holding stdout open must not hold
 *  the find forever. A launcher kapelle cannot start has no version. */
function versionOf(
  file: string,
  env: EnvSpec | undefined,
  search: Search,
  sys?: System,
): Promise<string | undefined> {
  return new Promise((ok) => {
    let settled = false;
    let stopping = false;
    let timer: NodeJS.Timeout | undefined;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    const childEnv = resolveEnv(env);
    let launch: Launch;
    try {
      launch = resolveLaunch(
        file,
        ["--version"],
        launchEnv(search),
        undefined,
        sys,
      );
    } catch {
      ok(undefined);
      return;
    }
    const child = spawn(launch.file, launch.args, {
      env: childEnv,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      const out = Buffer.concat(stdout).toString("utf8");
      const err = Buffer.concat(stderr).toString("utf8");
      ok(VERSION.exec(`${out}\n${err}`)?.[0]);
    };
    const stop = () => {
      if (settled || stopping) return;
      stopping = true;
      const pid = child.pid;
      const killed =
        pid === undefined
          ? Promise.resolve()
          : killTree(pid).catch(() => {
              // The probe's caps still settle it if the tree survives.
            });
      void killed.finally(finish);
    };
    const collect = (stream: "stdout" | "stderr", data: Buffer) => {
      if (settled || stopping) return;
      const room = VERSION_OUTPUT_LIMIT - outputBytes;
      const kept = data.subarray(0, room);
      (stream === "stdout" ? stdout : stderr).push(kept);
      outputBytes += kept.length;
      if (kept.length === data.length) return;
      // Keep what fits so a version line at the start is still readable,
      // then stop the tree and settle: a flood is already not a version.
      stop();
    };
    child.stdout.on("data", (data: Buffer) => {
      collect("stdout", data);
    });
    child.stderr.on("data", (data: Buffer) => {
      collect("stderr", data);
    });
    child.once("error", () => {
      if (!stopping) finish();
    });
    child.once("close", () => {
      if (!stopping) finish();
    });
    child.stdin?.end();
    // Stop the whole tree, then settle here regardless: descendants can
    // hold the pipes open after the direct child is gone.
    timer = setTimeout(stop, VERSION_TIMEOUT_MS);
  });
}

/** The `version` of the npm package `file` is in: the nearest
 *  `package.json` above the file a bin link points at. On Windows `file` is
 *  a launcher outside the package, so the search starts at its target. A
 *  broken one is the answer too, and gives none: the folder above is another
 *  package. */
function packageVersion(
  file: string,
  search: Search,
  sys?: System,
): string | undefined {
  let dir: string;
  try {
    dir = dirname(
      realPathSyncOnDisk(
        resolveLaunch(file, [], launchEnv(search), undefined, sys).target,
      ),
    );
  } catch {
    return undefined;
  }
  for (;;) {
    let text: string | undefined;
    try {
      text = readFileSync(join(dir, "package.json"), "utf8");
    } catch {
      // No package here; one folder up.
    }
    if (text !== undefined) {
      try {
        const v = (JSON.parse(text) as { version?: unknown } | null)?.version;
        // Validate and extract, as `--version` does: package text is not
        // ours to print unchecked.
        return typeof v === "string" ? VERSION.exec(v)?.[0] : undefined;
      } catch {
        return undefined;
      }
    }
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** The environment a launch reads: only `PATH` and `PATHEXT`, from the
 *  find's own search. */
const launchEnv = (search: Search) => ({
  PATH: search.path,
  PATHEXT: search.pathext,
});

/** The file a run would start for `name`, or nothing. On Windows a
 *  launcher kapelle refuses (a `.bat`, a `.cmd` not in npm's format) counts
 *  as not there, so setup offers the install, which writes npm's own. */
function startable(
  name: string,
  search: Search,
  sys?: System,
): string | undefined {
  const file = findOnPath(name, search, sys);
  if (file === undefined) return undefined;
  try {
    resolveLaunch(file, [], launchEnv(search), undefined, sys);
    return file;
  } catch {
    return undefined;
  }
}

/** Looks for every registry agent on `path`, all at once. `sys` and
 *  `pathext` are for a test, so it reads nothing of the machine it runs on. */
export async function findAgents(
  path: string,
  sys?: System,
  pathext = process.env.PATHEXT,
): Promise<Setup["found"]> {
  const entries = Object.entries(AGENTS).flatMap(([id, a]) =>
    a.setup
      ? [{ id, command: a.launch.command, env: a.launch.env, ...a.setup }]
      : [],
  );
  const found = await Promise.all(
    entries.map(async (e): Promise<[string, Found]> => {
      const search = { path, pathext };
      const program = startable(e.program, search, sys);
      const acp =
        e.command === e.program ? program : startable(e.command, search, sys);
      const [version, acpVersion] = await Promise.all([
        program ? versionOf(program, e.env, search, sys) : undefined,
        !acp || acp === program
          ? undefined
          : e.versionFromPackage
            ? packageVersion(acp, search, sys)
            : versionOf(acp, e.env, search, sys),
      ]);
      return [
        e.id,
        {
          program: program !== undefined,
          version,
          acp: acp !== undefined,
          acpVersion: acp === program ? version : acpVersion,
        },
      ];
    }),
  );
  return Object.fromEntries(found);
}

function setupFile(): string {
  return join(stateDir(), "harnesses.json");
}

/** The saved find, or nothing when it is missing, unreadable, or lacks an
 *  agent the registry has now. */
export function readSetup(): Setup | undefined {
  const file = setupFile();
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as Setup;
    if (typeof s.checkedAt !== "string" || typeof s.found !== "object") {
      return undefined;
    }
    for (const [id, a] of Object.entries(AGENTS)) {
      if (a.setup && !s.found[id]) return undefined;
    }
    return { ...s, done: s.done === true };
  } catch {
    return undefined;
  }
}

/** The person's saved `done`, even when the rest of the file is incomplete
 *  and a new find will replace it. */
export function readSavedDone(): boolean {
  try {
    const s: unknown = JSON.parse(readFileSync(setupFile(), "utf8"));
    return (
      typeof s === "object" &&
      s !== null &&
      (s as { done?: unknown }).done === true
    );
  } catch {
    return false;
  }
}

/** Replaces the saved find, atomically. */
export function writeSetup(s: Setup): void {
  const file = setupFile();
  const tmp = `${file}.tmp`;
  // The tmp+rename below is the atomic write; the repo has no JSON-store seam.
  // pi-lens-ignore: no-raw-json-store-write
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  replaceFileSync(tmp, file);
}

/** Each agent's state, from the saved facts and today's registry. */
export function describe(s: Setup): AgentSetup[] {
  return Object.entries(AGENTS).flatMap(([id, a]) => {
    const f = s.found[id];
    if (!a.setup || !f) return [];
    const state =
      f.program && f.acp ? "ready" : f.program ? "main_only" : "not_installed";
    const m = a.measured?.measuredOn;
    const acpProgram = a.launch.command;
    // Only a ready agent: a warning about a build next to "not installed"
    // reads as a contradiction.
    const warning =
      state === "ready" && m && f.acpVersion !== m.version
        ? `${acpProgram} ${f.acpVersion ?? "(version unknown)"} is not the ` +
          `build kapelle measured: ${m.version} (${m.date}).`
        : undefined;
    const args = state === "main_only" ? installArgs(id) : undefined;
    const install = args && installCommand(args);
    return [
      {
        id,
        state,
        program: a.setup.program,
        ...(f.version && { version: f.version }),
        acpProgram,
        ...(f.acpVersion && { acpVersion: f.acpVersion }),
        ...(install && { install }),
        ...(warning && { warning }),
      },
    ];
  });
}

/** The npm arguments that install `id`'s ACP program at the build kapelle
 *  measured, or nothing when it has no npm package or no measured build. */
export function installArgs(id: string): string[] | undefined {
  const a = Object.hasOwn(AGENTS, id) ? AGENTS[id] : undefined;
  const pkg = a?.setup?.npm;
  const version = a?.measured?.measuredOn.version;
  return pkg && version ? ["i", "-g", `${pkg}@${version}`] : undefined;
}

/** `args` as the person would type them. */
export const installCommand = (args: string[]) => `npm ${args.join(" ")}`;

/** Runs `npm args` on the daemon's `PATH` (on Windows, the npm bundled with
 *  the daemon's Node), with no shell and no `KAPELLE_*` variable, and passes
 *  its output on as it comes. Answers why it failed, or nothing when npm
 *  exits 0. The time limit stops its whole process tree with `killTree`
 *  (M13-5), as the version probe does. */
export function runNpm(
  args: string[],
  out: (text: string) => void,
  timeoutMs = INSTALL_TIMEOUT_MS,
): Promise<string | undefined> {
  return new Promise((ok) => {
    let settled = false;
    let stopping = false;
    let timer: NodeJS.Timeout | undefined;
    const env = resolveEnv(undefined);
    let npm: Launch;
    try {
      npm = resolveLaunch("npm", args, env);
    } catch (err) {
      ok((err as Error).message);
      return;
    }
    const child = spawn(npm.file, npm.args, {
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    npmRunning.add(child);
    // The first answer wins. Close the pipes too: a descendant can hold them
    // after the tree kill, and its output must not reach the next install.
    const finish = (error: string | undefined) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      npmRunning.delete(child);
      child.stdout?.destroy();
      child.stderr?.destroy();
      ok(error);
    };
    timer = setTimeout(() => {
      if (settled || stopping) return;
      stopping = true;
      const message = `npm took longer than ${timeoutMs / 1000} s`;
      const pid = child.pid;
      const killed =
        pid === undefined
          ? Promise.resolve()
          : killTree(pid).catch(() => {
              // The timeout still settles npm's caller if the tree survives.
            });
      void killed.finally(() => finish(message));
    }, timeoutMs);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (text) => {
        if (!settled && !stopping) out(text);
      });
    }
    child.once("error", (err: NodeJS.ErrnoException) => {
      if (stopping) return;
      finish(
        err.code === "ENOENT" ? "no npm on the daemon's PATH" : err.message,
      );
    });
    child.once("close", (code, signal) => {
      if (stopping) return;
      finish(
        code === 0
          ? undefined
          : code === null
            ? `npm stopped on ${signal}`
            : `npm exited with code ${code}`,
      );
    });
  });
}

/** Stops every install npm still runs and resolves once each `killTree` has
 *  settled. The daemon's shutdown awaits it, so a stopped daemon leaves no
 *  install running in the background (M13-5). */
export async function stopNpmInstalls(): Promise<void> {
  await Promise.all(
    [...npmRunning].map(async (child) => {
      if (child.pid === undefined) return;
      await killTree(child.pid).catch(() => {
        // The daemon is exiting; an unkillable child must not block it.
      });
    }),
  );
}
