/**
 * Tab completion for a folder path (M4-5): the new-room form's folder field.
 *
 * pi-tui's own path completion reads a line that starts with `/` as a slash
 * command, and every absolute path starts with `/`, so the form uses this.
 * It lists folders only, never files.
 *
 * **Which disk counts** (M11-5). With no daemon address in `client.json`
 * (M11-4), the daemon runs on this machine as this user, so the screen reads
 * its own disk. It turns a typed folder into a full path, from its own home
 * and current folder, because the daemon's current folder is not the
 * person's. When the current folder was removed, `process.cwd()` throws, so
 * `absoluteFolder` gives no path instead.
 * With an address set (`DaemonAddress.fromClient`), the daemon's machine is
 * another disk. The client reads no folder from its own disk and resolves
 * nothing against its own home or current folder: it sends a folder as
 * typed, `~` for none, and the daemon resolves it from its user's home
 * (`existingDir`). Completion asks `GET /folders`.
 *
 * **Windows** (M13-7b). The rules follow the disk's system, as a path
 * module: `path.win32` or `path.posix`. On Windows a path splits at `\` as
 * well as `/`, `~\` is the home folder too, and a typed name matches a folder
 * name in any case; the completion keeps the spelling on disk. On Linux and
 * macOS `\` is a name character, so nothing there changes. The pure parts take
 * the module, so a test with `path.win32` runs the Windows rules on any
 * system. This disk uses this system's rules. The daemon's disk uses the
 * `platform` that `GET /version` named (since 2.5); a daemon older than 2.5
 * names none, and this system's rules stand in. A bare `~` always asks for
 * `~/`, which every daemon reads, so that fallback never sends a bare `~` as
 * the `~\` a daemon before 2.5 refuses.
 */

import { type Dirent, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path, {
  isAbsolute,
  join,
  type PlatformPath,
  posix,
  resolve,
  win32,
} from "node:path";
import type { FolderList } from "./contract.ts";
import { call, type DaemonAddress } from "./daemon.ts";

/** The path rules of a system, by its `process.platform` name. */
const rulesOf = (platform: string): PlatformPath =>
  platform === "win32" ? win32 : posix;

/** Where `typed` splits into a folder and a name: after its last separator,
 *  `/` everywhere and `\` on Windows too. */
const nameStart = (typed: string, p: PlatformPath) =>
  Math.max(typed.lastIndexOf("/"), typed.lastIndexOf(p.sep)) + 1;

/** Whether `c` is a separator: `/` everywhere and `\` on Windows too. */
const isSep = (c: string | undefined, p: PlatformPath) =>
  c === "/" || c === p.sep;

/** `~`, `~/…` and on Windows `~\…` as the home folder: no shell expands
 *  them in a form. */
export const expandHome = (typed: string, p: PlatformPath = path) =>
  typed === "~" || (typed[0] === "~" && isSep(typed[1], p))
    ? homedir() + typed.slice(1)
    : typed;

/** Said when a path needs the current folder and that folder was removed. */
export const FOLDER_GONE =
  "the current folder was removed: give a full path, or cd to a folder that exists";

/** `typed` as an absolute path: `~` expanded, relative to the current
 *  folder. `undefined` when it needs the current folder and that folder was
 *  removed: `process.cwd()` throws then. */
export function absoluteFolder(typed = "."): string | undefined {
  const full = expandHome(typed);
  if (isAbsolute(full)) return resolve(full);
  try {
    return resolve(process.cwd(), full);
  } catch {
    return undefined;
  }
}

/** The `cwd` to send for a typed folder: as typed, `~` for none, when the
 *  daemon is `remote`; else `absoluteFolder`'s full path on this disk. */
export const folderToSend = (typed: string | undefined, remote: boolean) =>
  remote ? typed || "~" : absoluteFolder(typed);

/** Whether a folder entry is one, following a link; a broken link is not. */
function isFolder(e: Dirent, where: string): boolean {
  if (e.isDirectory()) return true;
  if (!e.isSymbolicLink()) return false;
  try {
    return statSync(join(where, e.name)).isDirectory();
  } catch {
    return false; // a broken link
  }
}

type Completion = { value: string; options: string[] };

/** The typed path cut at its last separator: the folder to list, and the
 *  start of the name. A bare `~` is the home folder itself, not a name under
 *  some parent: it completes to `~/`, or Tab would leave it and the next name
 *  would join the `~`. `~/` on Windows too: a daemon before 2.5 reads no
 *  `~\`, and a Windows client falls back to the Windows rules with it. */
function splitTyped(
  typed: string,
  p: PlatformPath,
): { dir: string; prefix: string } {
  const full = typed === "~" ? "~/" : typed;
  const cut = nameStart(full, p);
  return { dir: full.slice(0, cut), prefix: full.slice(cut) };
}

/** Whether `name` starts with `prefix`: in any case on Windows. */
const startsAs = (name: string, prefix: string, p: PlatformPath) =>
  p === win32
    ? name.toLowerCase().startsWith(prefix.toLowerCase())
    : name.startsWith(prefix);

/** The typed path, completed as far as `names` (the folders in `dir`)
 *  allow, and the names that still match when there is more than one.
 *  Hidden folders match only when the typed name starts with `.`. One match
 *  ends with the separator `dir` ends with, else the disk's. The part
 *  every match shares keeps the first match's spelling on disk. */
function narrow(
  typed: string,
  names: readonly string[],
  p: PlatformPath,
): Completion {
  const { dir, prefix } = splitTyped(typed, p);
  const hidden = prefix.startsWith(".");
  const found = names.filter(
    (n) => startsAs(n, prefix, p) && (hidden || !n.startsWith(".")),
  );
  const [first] = found;
  if (first === undefined) return { value: typed, options: [] };
  if (found.length === 1) {
    return { value: dir + first + (dir.slice(-1) || p.sep), options: [] };
  }
  let common = first;
  for (const n of found) {
    while (!startsAs(n, common, p)) common = common.slice(0, -1);
  }
  return { value: dir + common, options: found };
}

/** `typed` completed from this disk, with this system's rules; a relative
 *  path from `cwd`. */
export function completeFolder(
  typed: string,
  cwd: string | undefined,
): Completion {
  const { dir, prefix } = splitTyped(typed, path);
  const real = expandHome(dir, path);
  const where = isAbsolute(real) ? real : cwd && join(cwd, real);
  // A relative path with the current folder removed: nothing to list.
  if (!where) return { value: typed, options: [] };
  const names: string[] = [];
  try {
    for (const e of readdirSync(where, { withFileTypes: true })) {
      // `narrow` drops these too; skipping them first saves a link's stat.
      if (startsAs(e.name, prefix, path) && isFolder(e, where)) {
        names.push(e.name);
      }
    }
  } catch {
    return { value: typed, options: [] }; // no such folder, or no access
  }
  return narrow(
    typed,
    names.sort((a, b) => a.localeCompare(b)),
    path,
  );
}

/** `typed` completed from the daemon's disk (M11-5), through
 *  `GET /folders`. A relative path starts from the daemon user's home.
 *  A refusal or a lost daemon completes nothing. So does a daemon older
 *  than 1.33, with no `folders` capability: its `404` leaves Tab doing
 *  nothing, on purpose, and `checkVersion` has already warned. The rules
 *  are the daemon's `platform`; with none, from a daemon older than 2.5,
 *  this system's. */
export async function completeDaemonFolder(
  d: DaemonAddress,
  typed: string,
): Promise<Completion> {
  const p = rulesOf(d.platform ?? process.platform);
  const dir = splitTyped(typed, p).dir || ".";
  const r = await call<FolderList>(
    d,
    `/folders?path=${encodeURIComponent(dir)}`,
  ).catch(() => undefined);
  return r?.ok
    ? narrow(typed, r.body.folders, p)
    : { value: typed, options: [] };
}
