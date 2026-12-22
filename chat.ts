#!/usr/bin/env node
/**
 * `chat.ts` — a terminal chat over the daemon's rooms and chats (chat MVP).
 *
 * The room API is stable since contract 1.8 (M6-7a, `docs/CLIENT-API.md`).
 * This screen is not an API: its keys and lines may change. `kapelle chat`
 * runs this file (S7a).
 *
 * **The entry only** (M4-7): the arguments, the `new`, `attach`, `list`,
 * `dismiss`, `scratch` and `archive` verbs, and which screen to open. The
 * screens are in `chat/`: `chat/tui.ts` on a terminal, `chat/piped.ts` on
 * a pipe, and what both use in `chat/common.ts`.
 *
 * **A front end, not part of the daemon.** It speaks HTTP to `daemon.ts` and
 * nothing else, so anything it can do, a bridge to another chat app can do
 * too. From this repository it and `chat/` import `client/`, which is the
 * transport and the contract's types, and `core/runtime.ts`, which says
 * where `daemon.json` lives (M4-1, S8). `tests/imports.test.ts` holds
 * that line. `chat/` must never import this entry: loading it runs `main()`.
 *
 * **It parses no event itself.** Each line goes through the room reducer
 * (`client/room.ts`, M6-10), and both screens draw the entry it returns. The
 * names come from the reducer too, so a rename shows on the lines after it.
 * A line already drawn keeps the name it had.
 *
 * **The composer names the target** (R43): a leading `@name` goes to that
 * participant, and no mention goes to the orchestrator, or to the only agent
 * when the room has none, as in a chat. Both screens resolve it with
 * `client/mention.ts`, so they cannot differ. Room commands (`/add`,
 * `@name /mode ask`, …) go through `client/command.ts` the same way (M4-5),
 * and never reach an agent.
 *
 * A room keeps its harnesses alive between messages, until `/dismiss` or
 * `/delete`. Exiting (`/exit`, `/quit`, end of input, ^C) keeps every room, and
 * `attach` replays a room's whole conversation from its event log.
 *
 * **Rooms and chats** (M11-15). A chat is one agent outside every room,
 * from `/chats`; `list`, `attach @name` and `scratch` read it there. Only
 * live chats are listed, so a removed one never opens. `archive` reads a
 * removed one, read only (M11-16).
 *
 * **Two screens.** On a TTY it is a full-screen `pi-tui` app over every
 * room and chat the daemon holds (M4-2, M11-1). Piped, it is one room or
 * one chat as plain lines.
 */

import { parseArgs } from "node:util";
import { address } from "./chat/common.ts";
import { chatPiped, showArchive } from "./chat/piped.ts";
import { chatTui } from "./chat/tui.ts";
import { HELP } from "./client/command.ts";
import type {
  ArchivedChat,
  ChatDto,
  RoomDto,
  RoomListEntry,
  ScratchCleanReply,
  ScratchFolder,
} from "./client/contract.ts";
import {
  call,
  checkVersion,
  type DaemonAddress,
  type Reply,
} from "./client/daemon.ts";
import { FOLDER_GONE, folderToSend } from "./client/folder.ts";
import { fold } from "./client/mention.ts";
import { printable } from "./client/room.ts";
import { readLogo, readScrollback } from "./client/tui.ts";

const USAGE = `usage:
  node chat.ts                                              every room and chat, on a terminal
  node chat.ts new --agent <id> [--name n] [--cwd dir]      open a room and chat in it
  node chat.ts new --cmd "<command>" [--name n] [--cwd dir]
  node chat.ts attach <roomId|@name> [--no-setup]           rejoin a room, or a chat by its agent's name
  node chat.ts list                                         every room, then every chat
  node chat.ts dismiss <roomId>                             stop a room's harness
  node chat.ts scratch [clean [--yes]]                      kept chat scratch folders;
                                                             clean previews, --yes removes
  node chat.ts archive list                                 every removed chat, read only
  node chat.ts archive show <chatId>                        a removed chat's messages

--no-setup keeps the setup list closed at start; kapelle demo uses it.

--name is the agent's name; the harness name by default. Give one when that
is not a valid name, as for --cmd "/opt/bin/my-agent".

kapelle chat takes the same verbs.

in a room, type a message and press enter. It goes to the orchestrator, or to
the only agent when the room has none; start it with @name to send it to that
agent instead. In a chat, every message goes to its one agent.
  /exit      exit; the rooms and their harnesses stay alive
  /quit      alias for /exit
  /dismiss   stop the room's harnesses; uncommitted work stays in each
             checkout, because the supervisor never commits for it (R37)
  /delete    show the branches and unmerged commits, then confirm; removes
             the room and every branch it owns
  /help      the commands below, on the screen
  /setup     the agents the daemon found, and what to install; it opens at
             the start until "done" (/setup done), or while no agent is ready
  ${HELP.slice(0, 9).join("\n  ")}
a command never reaches an agent. Room commands work after a thread's
@name too; in a chat, a participant command with no @name goes to its agent.

on a terminal: alt+up/down or ctrl+p/n (or a click) picks a room's timeline,
one agent's thread or a chat; ctrl+t (or a click on « ») hides the sidebar;
ctrl+o opens the menu over the conversation, and /new, /add or /chat alone
opens its form`;

const isTty = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** A terminal gets every room and chat, with `selected` open; a pipe gets
 *  the room or the chat alone. A dismissed room is listed only when it is
 *  the one asked for, so `attach` still replays it. */
async function chat(
  d: DaemonAddress,
  at?: { room: RoomDto } | { chat: ChatDto },
  setup = true,
): Promise<number> {
  // `main` prints the usage for a pipe with no verb, so a pipe has one.
  if (!isTty() && at) return chatPiped(d, at);
  const [r, chats] = await Promise.all([
    call<RoomListEntry[]>(d, "/rooms"),
    call<ChatDto[]>(d, "/chats"),
  ]);
  if (!r.ok || !chats.ok) {
    console.error(`error: ${refusalOf(r, chats)}`);
    return 1;
  }
  const selected = at && ("room" in at ? at.room.id : at.chat.id);
  const list = r.body.filter(
    (x) => x.status !== "dismissed" || x.id === selected,
  );
  // With no room, the screen still opens: ctrl+o or /new opens one (M4-5).
  const [logo, scrollback] = await Promise.all([readLogo(), readScrollback()]);
  return chatTui(d, list, chats.body, selected, setup, logo, scrollback);
}

/** The room `attach` asks for, or the chat its `@name` names (M11-15). */
async function attachTarget(
  d: DaemonAddress,
  arg: string,
): Promise<{ room: RoomDto } | { chat: ChatDto } | { error: string }> {
  if (arg.startsWith("@")) {
    const chats = await call<ChatDto[]>(d, "/chats");
    if (!chats.ok) return { error: chats.error.message };
    const name = fold(arg.slice(1));
    const found = chats.body.find((c) => fold(c.agent.name) === name);
    return found
      ? { chat: found }
      : { error: `no chat named ${arg}; run kapelle chat list` };
  }
  const r = await call<RoomDto>(d, `/rooms/${encodeURIComponent(arg)}`);
  return r.ok ? { room: r.body } : { error: r.error.message };
}

/** The message of the first of two replies that was refused. */
const refusalOf = (...replies: Reply<unknown>[]) =>
  replies.map((x) => (x.ok ? "" : x.error.message)).find(Boolean) ?? "";

/** A folder's size for the scratch list, short enough for one line. */
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Print one scratch folder. `entries` is what the operator is deciding on. */
function printScratch(folder: ScratchFolder): void {
  let state: string;
  if (folder.inUse) {
    state = `in use by @${printable(folder.participant ?? folder.id)} (protected)`;
  } else if (folder.kind === "directory") {
    state = "stale";
  } else if (folder.kind === "symlink") {
    state = "symbolic link (not removable)";
  } else {
    state = "not a folder (not removable)";
  }
  console.log(`${printable(folder.id)}  ${state}  ${printable(folder.path)}`);
  if (folder.kind === "directory") {
    const entries = folder.entries.length
      ? folder.entries.map(printable).join(", ")
      : "empty";
    console.log(`  ${folder.files} file(s), ${size(folder.bytes)}: ${entries}`);
  }
  if (folder.problem !== undefined) {
    console.log(`  ! ${printable(folder.problem)}`);
  }
}

/** `kapelle chat scratch [clean [--yes]]` — list, preview, or remove stale
 *  chat scratch folders. The daemon's live chats decide which are stale. */
async function runScratch(
  d: DaemonAddress,
  clean: boolean,
  yes: boolean,
): Promise<number> {
  const r = await call<ScratchFolder[]>(d, "/chats/scratch");
  if (!r.ok) {
    console.error(`error: ${r.error.message}`);
    return 1;
  }
  for (const folder of r.body) printScratch(folder);
  if (!clean) return 0;

  const stale = r.body.filter(
    (folder) => !folder.inUse && folder.kind === "directory",
  );
  if (!yes) {
    console.log(
      stale.length
        ? `nothing was deleted; run kapelle chat scratch clean --yes to remove ${stale.length} stale folder(s)`
        : "nothing to remove",
    );
    return 0;
  }
  if (stale.length === 0) {
    console.log("nothing to remove");
    return 0;
  }

  const cleaned = await call<ScratchCleanReply>(d, "/chats/scratch/clean", {
    method: "POST",
    body: { ids: stale.map((folder) => folder.id) },
  });
  if (!cleaned.ok) {
    console.error(`error: ${cleaned.error.message}`);
    return 1;
  }
  let failed = 0;
  for (const result of cleaned.body.results) {
    if (result.removed) {
      console.log(`removed ${printable(result.path)}`);
    } else if (result.protected) {
      console.log(
        `kept ${printable(result.path)}: ${printable(result.error ?? "in use")}`,
      );
    } else {
      failed++;
      console.error(
        `! could not remove ${printable(result.path)}: ${printable(result.error ?? "unknown error")}`,
      );
    }
  }
  return failed > 0 ? 1 : 0;
}

/** `kapelle chat archive list`, or `show <id>` when `id` is given (M11-16).
 *  The daemon keeps nothing of an archive retention reaped, so it is as
 *  unknown as an id that never was. */
async function runArchive(d: DaemonAddress, id?: string): Promise<number> {
  const r = await call<ArchivedChat[]>(d, "/chats/archive");
  if (!r.ok) {
    console.error(`error: ${r.error.message}`);
    return 1;
  }
  if (id === undefined) {
    for (const a of r.body) {
      console.log(
        printable(
          `${a.id}  ${a.name}  ${a.harness}  ${a.removedAt}  ${a.folder}`,
        ),
      );
    }
    return 0;
  }
  const found = r.body.find((a) => a.id === id);
  if (!found) {
    console.error(
      `error: no archived chat ${printable(id)}; run kapelle chat archive list`,
    );
    return 1;
  }
  await showArchive(d, found);
  return 0;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      agent: { type: "string" },
      cmd: { type: "string" },
      name: { type: "string" },
      cwd: { type: "string" },
      "no-setup": { type: "boolean" },
      yes: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [verb, arg] = positionals;
  if (values.help || (!verb && !isTty())) {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }
  const d = await address();
  // B5: a different `major` throws `VersionRefused`, which `main`'s caller
  // prints; a different `minor` is a warning.
  const warning = await checkVersion(d);
  if (warning) console.error(`! ${warning}`);

  // The screen and `new` need the current folder, and `process.cwd()`
  // throws when it was removed. Say so before the screen opens; the screen
  // handles a folder removed after that. `list`, `attach` and `dismiss`
  // need no folder, and a remote daemon needs none of ours (M11-5).
  const cwd = folderToSend(values.cwd, d.fromClient);
  if (!cwd && (!verb || verb === "new")) {
    console.error(`error: ${FOLDER_GONE}`);
    return 1;
  }

  if (!verb) return chat(d);

  if (verb === "new" && cwd) {
    const r = await call<RoomDto>(d, "/rooms", {
      method: "POST",
      body: {
        cwd,
        agents: [
          {
            agent: values.agent,
            cmd: values.cmd,
            name: values.name,
            role: "developer",
          },
        ],
      },
    });
    if (!r.ok) {
      console.error(`error: ${r.error.message}`);
      if (r.error.code === "repo_not_added") {
        console.error("add the repository first: kapelle daemon add <path>");
      }
      return 1;
    }
    return chat(d, { room: r.body });
  }

  if (verb === "attach" && arg) {
    const found = await attachTarget(d, arg);
    if ("error" in found) {
      console.error(`error: ${found.error}`);
      return 1;
    }
    return chat(d, found, !values["no-setup"]);
  }

  if (verb === "scratch") {
    if (
      positionals.length > 2 ||
      (arg !== undefined && arg !== "clean") ||
      (values.yes && arg !== "clean")
    ) {
      console.error(USAGE);
      return 1;
    }
    return runScratch(d, arg === "clean", values.yes === true);
  }

  if (verb === "archive") {
    const id = positionals[2];
    const list = arg === "list" && positionals.length === 2;
    if (!list && !(arg === "show" && id && positionals.length === 3)) {
      console.error(USAGE);
      return 1;
    }
    return runArchive(d, id);
  }

  if (verb === "list") {
    const [r, chats] = await Promise.all([
      call<RoomListEntry[]>(d, "/rooms"),
      call<ChatDto[]>(d, "/chats"),
    ]);
    if (!r.ok || !chats.ok) {
      console.error(`error: ${refusalOf(r, chats)}`);
      return 1;
    }
    // The rooms, then the chats (M11-1, M11-15).
    for (const room of r.body) {
      const names = room.participants.map((p) => p.name).join(",") || "-";
      console.log(`${room.id}  ${room.status}  ${names}  ${room.cwd}`);
    }
    for (const { agent } of chats.body) {
      console.log(`@${agent.name} (chat)  ${agent.status}  ${agent.worktree}`);
    }
    return 0;
  }

  if (verb === "dismiss" && arg) {
    const r = await call<RoomDto>(d, `/rooms/${arg}/dismiss`, {
      method: "POST",
    });
    if (!r.ok) {
      console.error(`error: ${r.error.message}`);
      return 1;
    }
    console.log(`dismissed ${arg}`);
    return 0;
  }

  console.error(USAGE);
  return 1;
}

/** Exit after both output pipes take what they hold. A forced exit can cut a
 *  large one-shot archive at the pipe buffer. */
function exitAfterFlush(code: number): void {
  let waiting = 2;
  const done = () => {
    waiting -= 1;
    if (waiting === 0) process.exit(code);
  };
  process.stdout.write("", done);
  process.stderr.write("", done);
}

main().then(exitAfterFlush, (err) => {
  console.error(`error: ${err instanceof Error ? err.message : err}`);
  exitAfterFlush(1);
});
