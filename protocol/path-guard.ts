/**
 * The workspace path guard. It reads the disk to compare realpaths.
 *
 * **The path guard is not the policy.** It applies in every mode, `auto`
 * included. Reads may leave the root only with `allowReadOutsideRoot`; writes
 * never may. A missing tail is resolved through its nearest existing ancestor;
 * an unresolved symlink is refused rather than followed at write time.
 *
 * **Windows path comparison (M13-7a).** Containment goes through
 * `isPathInside`, which uses the path module's `relative()` and `isAbsolute()`
 * and strips a `\\?\` prefix. The guard's `realpath` from `node:fs/promises`
 * makes the same system call as `realpathSync.native`, so on Windows case,
 * drive-letter case and 8.3 names get the disk's spelling. `relativePathKey`
 * makes a relative git path comparable under the path module's rules: one
 * separator, no empty or `.` parts, and on Windows `\` splits too and case is
 * folded. `keysOverlap` compares two such keys; `relativePathsOverlap` applies
 * it to two raw paths.
 */

import { lstat, realpath } from "node:fs/promises";
import path, {
  basename,
  dirname,
  join,
  type PlatformPath,
  resolve,
} from "node:path";

/** A Windows extended-length path without its `\\?\` prefix. Other device
 *  prefixes such as `\\.\` stay as typed: this compares workspace spellings,
 *  not device namespaces. */
function stripLongPrefix(value: string, p: PlatformPath): string {
  if (p.sep !== "\\" || !value.startsWith("\\\\?\\")) return value;
  const rest = value.slice(4);
  return /^UNC\\/i.test(rest) ? `\\\\${rest.slice(4)}` : rest;
}

/** Whether `child` is `root` or below it, under `p`'s path rules. */
export function isPathInside(
  root: string,
  child: string,
  p: PlatformPath = path,
): boolean {
  if (!p.isAbsolute(root) || !p.isAbsolute(child)) return false;
  const rel = p.relative(stripLongPrefix(root, p), stripLongPrefix(child, p));
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel))
  );
}

/** A relative git path made comparable under `p`'s rules: `/` separators,
 *  no empty or `.` parts, and one case on Windows. On POSIX `\` is a name
 *  character, not a separator. */
export function relativePathKey(value: string, p: PlatformPath = path): string {
  const windows = p.sep === "\\";
  const key = value
    .split(windows ? /[\\/]+/ : /\//)
    .filter((part) => part !== "" && part !== ".")
    .join("/");
  return windows ? key.toLowerCase() : key;
}

/** Whether two normalized relative-path keys name the same tree position:
 *  equal, or one below the other. */
export function keysOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** Whether two relative git paths name the same tree position under `p`. */
export function relativePathsOverlap(
  a: string,
  b: string,
  p: PlatformPath = path,
): boolean {
  return keysOverlap(relativePathKey(a, p), relativePathKey(b, p));
}

/**
 * The absolute path to use, or a throw naming the root it left.
 *
 * The prefix check is on **realpaths** (M1b-6, issue #22). `resolve` is
 * string arithmetic and never touches the filesystem, so before this a
 * symlink sitting inside the root and pointing outside it read as in-root
 * and was followed — the hole `protocol/tests/agent.test.ts` recorded as a
 * documented gap rather than a pass.
 *
 * What is returned is still the resolved-but-not-realpathed path, so a write
 * lands where the harness asked and `_client_wrote_file` reports that name.
 * Following the link at write time is safe because it is the same link this
 * check just resolved.
 */
export async function guardPathOnDisk(
  cwd: string,
  p: string,
  {
    write,
    allowReadOutsideRoot = false,
  }: { write: boolean; allowReadOutsideRoot?: boolean },
): Promise<string> {
  const abs = resolve(cwd, p);
  const root = await realPathOrNearest(cwd);
  const real = await realPathOrNearest(abs);
  const inRoot = isPathInside(root, real);
  if (!inRoot && (write || !allowReadOutsideRoot)) {
    throw new Error(
      `path outside workspace root refused: ${real} (root: ${root})`,
    );
  }
  return abs;
}

/**
 * The real path of `p`, following symlinks as far as the filesystem goes.
 *
 * `realpath` throws on a path that does not exist, which every write to a new
 * file is, so a plain missing tail is resolved against the nearest ancestor
 * that does exist and re-appended. An unresolved symlink is refused instead:
 * rejoining its name would hide its target from the guard, and a later write
 * would follow it (#309). Links that resolve normally return above. The
 * blanket refusal is intentional: it includes in-root targets and cycles,
 * without growing a second resolver for links no caller needs to follow.
 */
async function realPathOrNearest(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    const parent = dirname(p);
    if (parent === p) return p;
    let isSymlink = false;
    try {
      const stats = await lstat(p);
      isSymlink = stats.isSymbolicLink();
    } catch {
      // A plain missing tail is resolved through its parent below.
    }
    if (isSymlink) throw new Error(`unresolved symlink refused: ${p}`);
    return join(await realPathOrNearest(parent), basename(p));
  }
}
