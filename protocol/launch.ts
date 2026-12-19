/**
 * What to spawn for a command (M13-3, D6 in `docs/stories/M13.md`).
 *
 * **Linux and macOS: the command as it is.** `spawn` searches `PATH` itself,
 * and `findOnPath` keeps the shell's rule: the first executable file.
 *
 * **Windows: no shell, ever.** Node finds no `.cmd` file on `PATH`, and it
 * starts one only through `cmd.exe`, which expands `%NAME%` even in quotes.
 * So kapelle finds the file itself and starts what it points at:
 *
 * - The search walks the `PATH` folders in order. In each folder it tries the
 *   name with `.exe`, `.cmd` and `.bat`, in `PATHEXT` order, as Windows does.
 *   So a `.cmd` in an early folder wins over an `.exe` in a later one. It
 *   never tries the bare name: npm writes an extensionless shell script there
 *   for Git Bash.
 * - An `.exe` starts as it is.
 * - A `.cmd` in npm's `cmd-shim` format starts its target: a Node script with
 *   `process.execPath`, an `.exe` directly. The `node` on `PATH` can be
 *   another Node, or none. The rule is the format, so a `cmd-shim` launcher
 *   works whoever wrote it.
 * - `npm` is the npm bundled with the running Node: `npm-cli.js` beside
 *   `process.execPath`. `npm.cmd` is not in the `cmd-shim` format
 *   (`docs/FINDINGS.md` §Windows), so a user-updated global npm is ignored.
 * - Any other `.cmd`, a `cmd-shim` one whose program is not `node`, and any
 *   other file, such as a `.bat` or a command named with `.js`, are a
 *   `LaunchError` that names `--cmd`.
 *
 * A name found nowhere goes on unchanged, so its spawn fails with `ENOENT`,
 * as on Linux.
 *
 * **Windows: a long working folder gets a `\\?\` prefix** (M13-7c, D9). A
 * spawn whose `cwd` is past 260 characters fails with `ENOENT`, even with
 * `LongPathsEnabled` on. With the prefix it works only where the folders
 * have 8.3 short names, and the child then sees the short name; where they
 * are off it fails with `ENOENT` too (`docs/FINDINGS.md` §Windows).
 * `spawnCwd` adds the prefix from 248 characters, Windows' own limit for a
 * folder, so a short folder starts as it is. `longCwdHint` names the length
 * after a failed spawn. git cannot work past 260 characters even when it
 * starts, so `core/worktree.ts` refuses such a checkout.
 *
 * The Windows rules read the system only through `System`, so a test on any
 * system runs them with a fake one (D15).
 */

import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";

/** What to pass to `spawn`. */
export interface Launch {
  file: string;
  args: string[];
  /** The program that runs: the script or `.exe` a launcher points at, else
   *  `file`. Its npm `package.json` is the one to read. */
  target: string;
}

/** A launcher kapelle cannot start without a shell. */
export class LaunchError extends Error {}

/** What a launch reads of the system. A test passes a fake one. */
export interface System {
  win32: boolean;
  execPath: string;
  isFile(file: string): boolean;
  readText(file: string): string;
}

const SYSTEM: System = {
  win32: process.platform === "win32",
  execPath: process.execPath,
  isFile: (file) => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  },
  readText: (file) => readFileSync(file, "utf8"),
};

/** Windows' own default, for an environment without `PATHEXT`. */
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** The forms the search tries. The rest of `PATHEXT` starts nothing here. */
const LAUNCHABLE = new Set([".exe", ".cmd", ".bat"]);

/** Where `findOnPath` looks. */
export interface Search {
  path: string;
  /** Windows only. */
  pathext?: string;
  /** Windows only: the folder a relative command is under. */
  cwd?: string;
}

/** The file a shell would start for `name`, or nothing. */
export function findOnPath(
  name: string,
  search: Search,
  sys: System = SYSTEM,
): string | undefined {
  if (!sys.win32) {
    for (const dir of search.path.split(posix.delimiter)) {
      if (!dir) continue;
      const file = posix.join(dir, name);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        // Not here; the next folder.
      }
    }
    return undefined;
  }
  const pathext = (search.pathext || DEFAULT_PATHEXT)
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const base = win32.basename(name);
  // A name that already has one of the extensions is tried as it is.
  const tries = pathext.includes(win32.extname(base).toLowerCase())
    ? [""]
    : pathext.filter((e) => LAUNCHABLE.has(e));
  // A command with a folder in it is not searched for on `PATH`.
  const dirs =
    base === name
      ? search.path
          .split(win32.delimiter)
          .map((d) => d.replace(/^"(.*)"$/, "$1"))
          .filter(Boolean)
      : [win32.resolve(search.cwd ?? "", win32.dirname(name))];
  for (const dir of dirs) {
    for (const ext of tries) {
      const file = win32.join(dir, base + ext);
      if (sys.isFile(file)) return file;
    }
  }
  return undefined;
}

/**
 * The target of a `.cmd` launcher in the `cmd-shim` format, relative to the
 * launcher's folder, or nothing for any other text. `node` says that the
 * target is a script for Node, not an `.exe`. A launcher that passes its
 * program arguments of its own, or names a program other than `node`, is not
 * one kapelle can start the same way.
 */
export function readCmdShim(
  text: string,
): { target: string; node: boolean } | undefined {
  if (!/^SET dp0=%~dp0\r?$/m.test(text)) return undefined;
  const last = text.trimEnd().split(/\r?\n/).at(-1) ?? "";
  const exe = /^"%dp0%\\([^"%]+\.exe)"\s+%\*$/i.exec(last);
  if (exe) return { target: exe[1], node: false };
  const script = /& "%_prog%"\s+"%dp0%\\([^"%]+)"\s+%\*$/.exec(last);
  if (script && /^\s*SET "_prog=node"\r?$/m.test(text)) {
    return { target: script[1], node: true };
  }
  return undefined;
}

/** `env[name]`, in any case on Windows, where `PATH` is spelled `Path`. */
function envValue(
  env: NodeJS.ProcessEnv,
  name: string,
  sys: System,
): string | undefined {
  if (!sys.win32) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

const refuse = (file: string, what: string) =>
  new LaunchError(
    `${file} is ${what}, and kapelle starts no shell. ` +
      "Name the program it runs with --cmd.",
  );

/** What to spawn for `command args`, with `env`'s `PATH`. Throws a
 *  `LaunchError` for a launcher it cannot start. */
export function resolveLaunch(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd?: string,
  sys: System = SYSTEM,
): Launch {
  const same = { file: command, args, target: command };
  if (!sys.win32) return same;
  if (command.toLowerCase() === "npm") {
    const cli = win32.join(
      win32.dirname(sys.execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );
    if (!sys.isFile(cli)) {
      throw new LaunchError(`no npm beside ${sys.execPath}: ${cli} is missing`);
    }
    return { file: sys.execPath, args: [cli, ...args], target: cli };
  }
  const file = findOnPath(
    command,
    {
      path: envValue(env, "PATH", sys) ?? "",
      pathext: envValue(env, "PATHEXT", sys),
      cwd,
    },
    sys,
  );
  if (file === undefined) return same;
  const ext = win32.extname(file).toLowerCase();
  if (ext === ".exe") return { file, args, target: file };
  if (ext !== ".cmd") throw refuse(file, `a ${ext} file`);
  const shim = readCmdShim(sys.readText(file));
  if (!shim) throw refuse(file, "a .cmd file not in npm's cmd-shim format");
  const target = win32.join(win32.dirname(file), shim.target);
  return shim.node
    ? { file: sys.execPath, args: [target, ...args], target }
    : { file: target, args, target };
}

/** From this length a Windows `cwd` gets the `\\?\` prefix, and
 *  `core/worktree.ts` refuses a new checkout. */
export const LONG_CWD = 248;

/** The `cwd` to pass to `spawn`: on Windows a long one gets the `\\?\`
 *  prefix, or `\\?\UNC\` for a share. Any other path is returned as it is. */
export function spawnCwd(cwd: string, onWindows = SYSTEM.win32): string {
  return onWindows && cwd.length >= LONG_CWD
    ? win32.toNamespacedPath(cwd)
    : cwd;
}

/** What a failed spawn adds when its long Windows `cwd` can be the cause,
 *  else "". */
export function longCwdHint(cwd: string, onWindows = SYSTEM.win32): string {
  return onWindows && cwd.length >= LONG_CWD
    ? ` (Windows can refuse a working folder of ${cwd.length} characters: ` +
        "use a shorter folder; for a kapelle checkout, set XDG_STATE_HOME to " +
        "a shorter folder, for example XDG_STATE_HOME=C:\\k)"
    : "";
}
