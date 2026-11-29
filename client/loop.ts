/**
 * Loop recipes (M8-5, M11-6): the daemon's recipe list and first message.
 *
 * **Only the daemon reads the disk.** The repository's recipe folder, the
 * person's `$XDG_CONFIG_HOME/kapelle/loops/`, the package's `assets/loops/`
 * and `assets/orchestrator.md` all live on the daemon's machine. This file
 * sends a folder as typed and returns the daemon's typed reply; it reads no
 * recipe or skill itself. A local client's callers send absolute paths, so
 * they see the same folders as before (M11-5).
 *
 * `GET /loops?cwd=…` lists the recipes and every folder searched.
 * `POST /loops/message` builds the orchestrator's whole first message from
 * one recipe, task and optional note. The daemon owns the lookup order and
 * the message's byte-for-byte format (M11-6).
 */

import type { LoopListReply, LoopMessageReply } from "./contract.ts";
import { call, type DaemonAddress, type Reply } from "./daemon.ts";

/** A loop start's inputs, after the caller has trimmed the task and note. */
export interface LoopStart {
  recipe: string;
  task: string;
  note?: string;
}

/** The recipes on the daemon's disk for `cwd`, and the folders it searched. */
export const listRecipes = (
  d: DaemonAddress,
  cwd: string,
): Promise<Reply<LoopListReply>> =>
  call<LoopListReply>(d, `/loops?cwd=${encodeURIComponent(cwd)}`);

/** The orchestrator's whole first message, built on the daemon. */
export const loopMessage = (
  d: DaemonAddress,
  cwd: string,
  l: LoopStart,
): Promise<Reply<LoopMessageReply>> =>
  call<LoopMessageReply>(d, "/loops/message", {
    method: "POST",
    body: {
      cwd,
      recipe: l.recipe,
      task: l.task,
      ...(l.note && { note: l.note }),
    },
  });
