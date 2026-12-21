/**
 * The chat screen's own choices (#652): `$XDG_CONFIG_HOME/kapelle/tui.json`,
 * beside `client.json`. It holds the sidebar's `logo` and, since #670, the
 * `scrollback` the chat leaves on exit.
 *
 * **It is not `client.json`.** That file holds the daemon's address and the
 * access key, and every command reads it, so it stays strict. A screen
 * choice must never stop a connection. So this file is lenient: a missing,
 * unsafe or broken file, or a name the chat does not know, gives the default,
 * and the chat starts as before.
 *
 * It has the same file check as `client.json` (`shared/folders.ts`): on
 * Linux and macOS a plain file owned by you with mode 0600, on Windows a
 * plain file and not a link. A file that fails the check is not read, and a
 * save does not write over it either: a file the reader will not read holds
 * keys nobody has seen, so `/logo` leaves it and says it was not saved
 * (#670 review). A save writes a new file with mode 0600, then renames it
 * over the old one, so a crash never leaves half a file.
 */

import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { replaceFile } from "../shared/files.ts";
import { notOwned } from "../shared/folders.ts";
import { clientConfigPath } from "./daemon.ts";

/** The logo styles, in the pick list's order. */
export const LOGOS = ["sunset", "ocean", "code", "score", "k"] as const;
export type Logo = (typeof LOGOS)[number];
/** "Kapelle" means a band (decided 2026-12-19, #652). */
export const DEFAULT_LOGO: Logo = "score";

export const isLogo = (name: unknown): name is Logo =>
  LOGOS.includes(name as Logo);

/** What leaving the chat leaves on the terminal (#670). */
export type Scrollback = "hint" | "full";
/** The hint alone: a long room would dump thousands of lines. */
export const DEFAULT_SCROLLBACK: Scrollback = "hint";
const isScrollback = (name: unknown): name is Scrollback =>
  name === "hint" || name === "full";

/** The screen file: `$XDG_CONFIG_HOME/kapelle/tui.json`. */
export function tuiConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(clientConfigPath(env)), "tui.json");
}

/** The screen file's keys, as written; any value. */
type Screen = { logo?: unknown; scrollback?: unknown };

/** The file is there and fails the check above, so it is neither read nor
 *  written over. `false` when it is absent, so a save may make it. */
const unsafeFile = async (path: string): Promise<boolean> => {
  try {
    return Boolean(
      notOwned(path, await lstat(path), {
        kind: "file",
        unix: { mode: (m) => m === 0o600, refusal: "unsafe" },
      }),
    );
  } catch {
    return false;
  }
};

/** The screen file, or none. It never throws. */
const readScreen = async (file?: string): Promise<Screen> => {
  const path = file ?? tuiConfigPath();
  if (await unsafeFile(path)) return {};
  try {
    return (JSON.parse(await readFile(path, "utf8")) ?? {}) as Screen;
  } catch {
    return {};
  }
};

/** The saved logo, or the default. It never throws. */
export async function readLogo(file?: string): Promise<Logo> {
  const { logo } = await readScreen(file);
  return isLogo(logo) ? logo : DEFAULT_LOGO;
}

/** What leaving the chat prints: the hint alone, or the transcript too
 *  (#670). It never throws. */
export async function readScrollback(file?: string): Promise<Scrollback> {
  const { scrollback } = await readScreen(file);
  return isScrollback(scrollback) ? scrollback : DEFAULT_SCROLLBACK;
}

/** Saves `logo`, making the folder when it is missing, and keeps a
 *  `scrollback` already in the file as it is written. It throws when a file
 *  it cannot read is in the way, or the write fails; the screen says so and
 *  keeps the logo for this run. */
export async function saveLogo(logo: Logo, file?: string): Promise<void> {
  const path = file ?? tuiConfigPath();
  if (await unsafeFile(path)) {
    throw new Error(
      `${path} is not a private plain file, so it was left as it is`,
    );
  }
  const { scrollback } = await readScreen(path);
  const next: Screen =
    scrollback === undefined ? { logo } : { logo, scrollback };
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await chmod(tmp, 0o600);
    await replaceFile(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
