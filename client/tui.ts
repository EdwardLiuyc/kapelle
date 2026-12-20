/**
 * The chat screen's own choices (#652): `$XDG_CONFIG_HOME/kapelle/tui.json`,
 * beside `client.json`. Today it holds one key, the sidebar's `logo`.
 *
 * **It is not `client.json`.** That file holds the daemon's address and the
 * access key, and every command reads it, so it stays strict. A screen
 * choice must never stop a connection. So this file is lenient: a missing,
 * unsafe or broken file, or a name the chat does not know, gives the default
 * logo, and the chat starts as before.
 *
 * It has the same file check as `client.json` (`shared/folders.ts`): on
 * Linux and macOS a plain file owned by you with mode 0600, on Windows a
 * plain file and not a link. A file that fails the check is not read. The
 * save writes a new file with mode 0600, then renames it over the old one,
 * so a crash never leaves half a file. The rename replaces a link; it never
 * writes through one.
 */

import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { replaceFileSync } from "../shared/files.ts";
import { notOwned } from "../shared/folders.ts";
import { clientConfigPath } from "./daemon.ts";

/** The logo styles, in the pick list's order. */
export const LOGOS = ["sunset", "ocean", "code", "score", "k"] as const;
export type Logo = (typeof LOGOS)[number];
/** "Kapelle" means a band (decided 2026-12-19, #652). */
export const DEFAULT_LOGO: Logo = "score";

export const isLogo = (name: unknown): name is Logo =>
  LOGOS.includes(name as Logo);

/** The screen file: `$XDG_CONFIG_HOME/kapelle/tui.json`. */
export function tuiConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(clientConfigPath(env)), "tui.json");
}

/** The saved logo, or the default. It never throws. */
export async function readLogo(file?: string): Promise<Logo> {
  try {
    const path = file ?? tuiConfigPath();
    const st = await lstat(path);
    const unsafe = notOwned(path, st, {
      kind: "file",
      unix: { mode: (m) => m === 0o600, refusal: "unsafe" },
    });
    if (unsafe) return DEFAULT_LOGO;
    const { logo } = JSON.parse(await readFile(path, "utf8")) ?? {};
    return isLogo(logo) ? logo : DEFAULT_LOGO;
  } catch {
    return DEFAULT_LOGO;
  }
}

/** Saves `logo`, making the folder when it is missing. It throws when the
 *  write fails; the screen says so and keeps the logo for this run. */
export async function saveLogo(logo: Logo, file?: string): Promise<void> {
  const path = file ?? tuiConfigPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify({ logo }, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await chmod(tmp, 0o600);
    replaceFileSync(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
