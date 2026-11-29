/**
 * `git diff` text, read for a screen (M4-6): where each file starts, the
 * one line a question box shows. `cleanLines` (`client/room.ts`) makes it
 * safe to draw.
 *
 * **Any `git diff` text**, not only the daemon's: a question's edit, an
 * agent's checkout (`GET /rooms/:id/agents/:agentId/diff`, or a chat's
 * `GET /chats/:id/diff`), or a fast-forward's preview (M6-11a). The counts come from the daemon's `Diff`,
 * taken before it cut the text; `changesOf` counts one file at a time for the
 * sidebar, and the file the cut goes through gets none (M7-3).
 *
 * `agentDiff` is the one call; the rest does no I/O.
 */

import { agentPath, type Place } from "./command.ts";
import type { Diff } from "./contract.ts";
import { call, type DaemonAddress } from "./daemon.ts";

/** One file in a diff: its path, the line its header starts on, and
 *  whether git calls it new or deleted. */
export interface DiffFile {
  path: string;
  line: number;
  tag?: "new" | "deleted";
}

/**
 * The path in a `diff --git a/<path> b/<path>` header. Both halves are the
 * same path (renames are off), so its length is known; a header that does
 * not fit is shown from its last ` b/`.
 */
function pathOf(header: string): string {
  const rest = header.slice("diff --git ".length);
  const n = (rest.length - 5) / 2;
  if (Number.isInteger(n) && n > 0 && rest.slice(2, 2 + n) === rest.slice(-n)) {
    return rest.slice(-n);
  }
  const at = rest.lastIndexOf(" b/");
  return at >= 0 ? rest.slice(at + 3) : rest;
}

/** Each file of `lines`, in order. */
export function filesOf(lines: readonly string[]): DiffFile[] {
  const files: DiffFile[] = [];
  let header = false;
  for (const [line, text] of lines.entries()) {
    if (text.startsWith("diff --git ")) {
      files.push({ path: pathOf(text), line });
      header = true;
    } else if (text.startsWith("@@")) header = false;
    else if (header && text.startsWith("new file mode")) {
      (files.at(-1) as DiffFile).tag = "new";
    } else if (header && text.startsWith("deleted file mode")) {
      (files.at(-1) as DiffFile).tag = "deleted";
    }
  }
  return files;
}

/** A file's path with its tag: `notes.md (new)`. */
export const named = (f: DiffFile) => (f.tag ? `${f.path} (${f.tag})` : f.path);

/** One change for the sidebar's changed-files block (M7-3). */
export interface FileChange extends DiffFile {
  /** Git's tag as one letter: `A` new, `D` deleted, else `M`. */
  letter: "A" | "M" | "D";
  /** The `+` and `-` lines inside a hunk. Absent for the file the 512 KB
   *  cut goes through: its counts would be too low. */
  added?: number;
  removed?: number;
}

/** Every file of `lines`, in order, with its letter and its counts (M7-3).
 *  The counts follow `capDiff`: only a `+` or `-` line inside a hunk. The
 *  last file is count-less when the text ends with `capDiff`'s cut line. */
export function changesOf(lines: readonly string[]): FileChange[] {
  const files = filesOf(lines);
  const cut = /^… \d+ more lines$/.test(lines.at(-1) ?? "");
  return files.map((f, i) => {
    const end = files[i + 1]?.line ?? lines.length;
    let hunk = false;
    let added = 0;
    let removed = 0;
    for (const line of lines.slice(f.line, end)) {
      if (line.startsWith("@@")) hunk = true;
      else if (hunk && line.startsWith("+")) added += 1;
      else if (hunk && line.startsWith("-")) removed += 1;
    }
    const letter = f.tag === "new" ? "A" : f.tag === "deleted" ? "D" : "M";
    const change: FileChange = { path: f.path, line: f.line, letter };
    if (f.tag) change.tag = f.tag;
    if (!(cut && i === files.length - 1)) {
      change.added = added;
      change.removed = removed;
    }
    return change;
  });
}

/**
 * The question box's one line (decided 2026-10-05, #204):
 * `± cli.ts +4 −1`, or `± cli.ts and 19 more files +120 −30`.
 */
export function diffLine(d: Diff): string {
  const first = filesOf(d.text.split("\n"))[0];
  const name = first ? named(first) : "?";
  const more = d.files - 1;
  const others = more > 0 ? ` and ${more} more file${more > 1 ? "s" : ""}` : "";
  return `± ${name}${others} +${d.added} −${d.removed}`;
}

/** `GET /rooms/:id/agents/:agentId/diff`, or `GET /chats/:id/diff`: what
 *  an agent changed, against `head` (what is not committed) or `base` (the
 *  whole branch). */
export const agentDiff = (
  d: DaemonAddress,
  place: Place,
  agentId: string,
  against: "head" | "base",
) => call<Diff>(d, `${agentPath(place, agentId)}/diff?against=${against}`);

/** `GET /rooms/:id/agents/:agentId/fast-forward?from=`: the commits a move
 *  from `fromId` would bring, for the TUI's preview (M6-11a, 3b). */
export const agentForwardDiff = (
  d: DaemonAddress,
  roomId: string,
  agentId: string,
  fromId: string,
) =>
  call<Diff>(
    d,
    `/rooms/${roomId}/agents/${agentId}/fast-forward?from=${encodeURIComponent(fromId)}`,
  );
