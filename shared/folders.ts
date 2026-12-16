/**
 * The user's own folders and files (D2, D3, D13): one copy for every layer.
 *
 * `core/runtime.ts`, `core/config.ts`, `core/people.ts` and `client/daemon.ts`
 * each guard a folder or a file that holds a token, a key or a setting. On
 * Linux and macOS the guard is "the right kind, owned by you, with a closed
 * mode". Windows has no user number and no Unix mode: Node reports uid `-1`
 * and a mode such as `0666`, so that guard would refuse everything. There the
 * guard keeps "a real folder or a plain file, not a link" and skips the owner
 * and the mode. The default Windows folders are inside the user's own profile,
 * which other normal users cannot write, so the attack the owner check stops
 * on Linux (another user makes the folder first in a shared `/tmp`) cannot
 * happen there. The project config, `<repo>/.kapelle/config.json`, is in the
 * checkout and not in the profile. There the checkout's own permissions are
 * the guard: whoever can write the checkout can already write the code the
 * harness runs. Reading the Windows ACL was rejected: `icacls` prints in the
 * computer's language, and PowerShell is slow (D3).
 *
 * An `lstat` result is never a link when it is a folder or a file, so the kind
 * check also refuses a link. Node reports a Windows junction as a link too. A
 * hard link is a plain file to `lstat`, so it passes on Windows; making one
 * in the profile needs the same write access as the profile reason above.
 *
 * Both rules take a `win32` flag or the path module, so a test on Linux can
 * check the Windows rules (D15).
 *
 * Like every file in `shared/`, this one imports only `shared/` and Node's
 * built-in modules, never another folder of the repo.
 */

import { userInfo } from "node:os";
import path, { type PlatformPath } from "node:path";

const onWindows = process.platform === "win32";

/** The parts of an `lstat` result the guard reads. */
export interface OwnStat {
  isDirectory(): boolean;
  isFile(): boolean;
  uid: number;
  mode: number;
}

/** What one guarded path must be. */
export interface Want {
  kind: "folder" | "file";
  /** Linux and macOS only; Windows skips both. */
  unix: {
    /** The mode rule, given `mode & 0o777`. */
    mode: (mode: number) => boolean;
    /** The refusal. Each caller keeps its own wording. */
    refusal: string;
  };
}

/**
 * Why `st`, read with `lstat` at `where`, is not ours; `undefined` when it is.
 */
export function notOwned(
  where: string,
  st: OwnStat,
  want: Want,
  win32 = onWindows,
): string | undefined {
  const kindOk = want.kind === "folder" ? st.isDirectory() : st.isFile();
  if (win32) {
    if (kindOk) return undefined;
    const [kind, other] =
      want.kind === "folder"
        ? ["a real folder", "file"]
        : ["a plain file", "folder"];
    return `${where} must be ${kind}, not a link or a ${other}. Fix or remove it, then try again.`;
  }
  if (kindOk && st.uid === userInfo().uid && want.unix.mode(st.mode & 0o777)) {
    return undefined;
  }
  return want.unix.refusal;
}

/**
 * `env[name]` when it names an absolute folder; `undefined` when it is unset,
 * empty or relative, which XDG says all mean unset.
 *
 * On Windows a value that starts at a root with no drive letter, such as
 * `/c/Users/me/state`, throws (D2). Node reads it as a path on the current
 * drive, so it would name a wrong folder with no message. A drive path
 * (`C:\...`) and a network path (`\\server\share`) pass.
 */
export function envFolder(
  env: NodeJS.ProcessEnv,
  name: string,
  p: PlatformPath = path,
): string | undefined {
  const value = env[name];
  if (!value || !p.isAbsolute(value)) return undefined;
  if (p.sep === "\\" && /^[\\/]$/.test(p.parse(value).root)) {
    throw new Error(
      `${name} must be a full Windows path, such as C:\\Users\\me\\folder ` +
        `or \\\\server\\share\\folder; it is ${value}`,
    );
  }
  return value;
}
