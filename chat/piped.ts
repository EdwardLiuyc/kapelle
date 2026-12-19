/**
 * `chat/piped.ts` — the chat screen for a pipe (M4-7).
 *
 * Piped, `chat.ts` is one room, or one chat (M11-15), as plain lines, which
 * is what a script or a test reads. It reads a line through
 * `client/submit.ts`, as the TUI does. A question is not answered here: the
 * piped screen only prints the question and how it closed (M4-3). `/delete`
 * prints its preview, and the next non-empty line must be `/delete` again to
 * confirm. A dismissed room stays read-only so a `409` can be fixed and
 * retried (#352). A chat reads its lines through `parseChatLine` and sends
 * its commands with `runChatCommand`, so its one agent needs no `@name`.
 * An archived chat prints with the same printer, read only (M11-16).
 */

import { createInterface } from "node:readline";

import {
  agentPath,
  USAGE as COMMAND_USAGE,
  commandFolder,
  deletePreview,
  deletePreviewLines,
  HELP,
  levelLines,
  modelLines,
  type Place,
  participantNow,
  runChatCommand,
  runCommand,
} from "../client/command.ts";
import {
  CONFIG_INVALID_HINT,
  configInvalidRefusal,
  configLines,
  readConfig,
} from "../client/config.ts";
import type {
  ArchivedChat,
  ChatDto,
  ChatEventLine,
  MessageAccepted,
  RoomDto,
} from "../client/contract.ts";
import { call, type DaemonAddress, request } from "../client/daemon.ts";
import { agentDiff } from "../client/diff.ts";
import {
  applyLine,
  applyStatus,
  cleanLines,
  type Entry,
  nameOf,
  newChatState,
  newRoomState,
  otherSender,
  printable,
  type RoomState,
  senderOf,
} from "../client/room.ts";
import {
  codeOf,
  type Ended,
  followDaemon,
  readChat,
  readRoom,
  reconcile,
  reconcileChat,
} from "../client/roomset.ts";
import { findAgain, markDone, setupLines } from "../client/setup.ts";
import { type Connect, followEvents, StreamClosed } from "../client/stream.ts";
import { parseChatLine, parseLine } from "../client/submit.ts";
import {
  address,
  chatEndedLine,
  endedLine,
  NO_DAEMON,
  revivedLine,
  rosterOf,
  shellRefusal,
  stoppedLine,
} from "./common.ts";

/** Prints the reducer's entries as a conversation, for a piped stdin. An
 *  answer that grows prints only its new text. A participant's name comes
 *  before its first line, tool calls included, since someone else's, as on
 *  the screen. `me` is whose key this screen uses (M11-9), read at each
 *  line, as a restart can change it. */
function makePrinter(state: RoomState, me: () => string | undefined) {
  let atLineStart = true;
  let last: Entry | undefined;
  /** The participant whose name was printed last; unset after the
   *  person's own message. */
  let speaker: string | undefined;
  const printed = new WeakMap<Entry, number>();
  /** What each tool call printed last. */
  const shown = new WeakMap<Entry, string>();
  const write = (s: string) => {
    if (!s) return;
    process.stdout.write(s);
    atLineStart = s.endsWith("\n");
  };
  const line = (s: string) => {
    if (!atLineStart) write("\n");
    write(`${s}\n`);
  };
  return {
    show(e: Entry) {
      switch (e.type) {
        case "user":
          speaker = undefined;
          line(
            `${senderOf(state, e, me())} → ${nameOf(state, e.participantId)}: ${e.text}`,
          );
          break;
        case "queued": {
          const who = otherSender(state, e, me());
          line(
            `  (queued for ${nameOf(state, e.participantId)}` +
              `${who ? `, from ${who}` : ""}) ${e.text}`,
          );
          break;
        }
        case "queue_cleared":
          line(`! ${e.count} queued message(s) dropped, unsent`);
          break;
        case "answer":
          if (last !== e) {
            if (!atLineStart) write("\n");
            if (speaker !== e.participantId) {
              write(`${nameOf(state, e.participantId)}: `);
            }
          }
          speaker = e.participantId;
          write(e.text.slice(printed.get(e) ?? 0));
          printed.set(e, e.text.length);
          break;
        case "tool": {
          // A pipe cannot change a line: the call prints again only when
          // what it shows changed (#240).
          const failed = e.status === "failed" ? " — failed" : "";
          // A title or a detail can be several lines (#351): the rest of
          // them line up under the first.
          const under = (lines: string[]) => lines.map((l) => `    ${l}`);
          const [head = "", ...rest] = e.title.split("\n");
          const text = [
            `  · ${head}${failed}`,
            ...under(rest),
            ...(e.detail ? under(e.detail.split("\n")) : []),
          ].join("\n");
          if (shown.get(e) === text) return;
          shown.set(e, text);
          if (speaker !== e.participantId) {
            line(`${nameOf(state, e.participantId)}:`);
          }
          speaker = e.participantId;
          line(text);
          break;
        }
        case "turn_ended":
          if (e.error) line(`! the turn failed: ${e.error}`);
          else if (e.stopReason !== "end_turn") {
            line(`! the turn ended: ${e.stopReason}`);
          } else if (!atLineStart) write("\n");
          break;
        case "exited":
          line("! the harness exited");
          break;
        case "revived":
          line(revivedLine(nameOf(state, e.participantId), e));
          break;
        case "forward":
          line(
            `↪ ${nameOf(state, e.participantId)} moved to ` +
              `${nameOf(state, e.from)}'s commit`,
          );
          break;
        case "permission": {
          // The same entry comes back when the question closes. This screen
          // only watches: the TUI or `POST /permissions/:id` answers (M4-3).
          const name = nameOf(state, e.participantId);
          if (e.allow === undefined) line(`? ${name} asks: ${e.title}`);
          else {
            line(`  ${name}: ${e.allow ? "allowed" : "denied"} (${e.reason})`);
          }
          break;
        }
        default:
          // Stall warnings: M4-4's. Nothing was written.
          return;
      }
      last = e;
    },
  };
}

/** The chat loop for one room, or one chat, on a pipe: what a script or a
 *  test reads. Resolves with the exit code. A refused message or command
 *  prints to stderr and the loop goes on, so the exit stays 0. A refused
 *  `/dismiss` is the one that ends it, with 1: the person asked for the
 *  end. */
async function chatPiped(
  d: DaemonAddress,
  at: { room: RoomDto } | { chat: ChatDto },
): Promise<number> {
  const room = "room" in at ? at.room : undefined;
  const chat = "chat" in at ? at.chat : undefined;
  const id = room?.id ?? chat?.id ?? "";
  const place: Place = room ? { roomId: id } : { chatId: id };
  if (chat) {
    const p = chat.agent;
    console.log(`${p.name} (${p.harness}) · ${p.worktree}`);
    // A notice can quote the harness: its version, or its own error (#229).
    for (const { text } of p.notices) console.log(`! ${printable(text)}`);
    console.log(
      "type a message or participant command; /help lists the commands; /leave to exit",
    );
  } else if (room) {
    if (room.participants.length === 0) console.log(`room ${id} · no agents`);
    for (const p of room.participants) {
      console.log(`room ${id} · ${p.name} (${p.harness}) · ${p.worktree}`);
      for (const { text } of p.notices) console.log(`! ${printable(text)}`);
    }
    console.log(
      "type a message; @name picks the agent; /help lists the commands; /leave to exit",
    );
  }

  const state = chat ? newChatState(chat.agent.id) : newRoomState();
  const printer = makePrinter(state, () => d.person);
  /** The chat's agent's name now: a rename on the stream, else the DTO's. */
  const agentName = (c: ChatDto) =>
    state.participants.get(c.agent.id)?.name ?? c.agent.name;
  /** Who the daemon says each agent is now: a room's, or the chat's one. */
  const reread = async () => {
    if (chat) {
      const r = await call<ChatDto>(d, `/chats/${id}`);
      return r.ok
        ? { seq: r.body.seq, participants: [r.body.agent] }
        : undefined;
    }
    const r = await call<RoomDto>(d, `/rooms/${id}`);
    return r.ok ? r.body : undefined;
  };
  // `d` follows a restart in place (M6-7d). A restart writes no line, so the
  // room or chat is read again for who it left `paused` or `killed`.
  const current = followDaemon(d, address, (warning) => {
    if (warning) console.error(`! ${warning}`);
    console.log("· the daemon restarted");
    reread().then(
      (now) => {
        if (!now) return;
        applyStatus(state, now);
        for (const p of now.participants) {
          if (p.status === "paused" || p.status === "killed") {
            console.log(stoppedLine(p.name, p.status));
          }
        }
      },
      // The stream says what happened to the daemon.
      () => {},
    );
  });
  const why = () =>
    chat ? reconcileChat(current, id) : reconcile(current, id);

  // The one answer being waited on: `left` more turn ends of `id` above `after`.
  let waiting:
    | { id: string; after: number; left: number; done: () => void }
    | undefined;
  /** Let the loop wake for input or for the stream's end. */
  let wake = () => {};
  /** What the stream settled with, once it did. */
  let stream: { ended?: Ended; error?: string } | undefined;
  const take = (line: Parameters<typeof applyLine>[1]) => {
    const e = applyLine(state, line, d.person);
    if (!e) return;
    printer.show(e);
    if (
      e.type === "turn_ended" &&
      waiting &&
      e.participantId === waiting.id &&
      e.seq > waiting.after &&
      --waiting.left === 0
    ) {
      waiting.done();
      waiting = undefined;
    }
  };
  const streamDone = (
    chat ? readChat(current, id, take) : readRoom(current, id, take)
  ).then(
    (ended) => {
      stream = { ended };
      wake();
    },
    (err) => {
      stream = { error: (err as Error).message };
      wake();
    },
  );

  const rl = createInterface({ input: process.stdin, terminal: false });
  const lines: string[] = [];
  let inputDone = false;
  rl.on("line", (l) => {
    lines.push(l);
    wake();
  });
  rl.on("close", () => {
    inputDone = true;
    wake();
  });

  /** A dismissed room stays in read-only mode so `/delete` can retry after
   *  409. An active room enters it as soon as a delete dismisses it. */
  const attachedDismissed = room?.status === "dismissed";
  let readOnly = attachedDismissed;
  let holdDismissed = readOnly;
  let pendingDelete = false;
  let toldDismissed = false;

  let code = 0;
  for (;;) {
    if (stream) {
      const ended = stream.ended ?? (await why());
      stream = undefined;
      // While a delete is in flight, 404/410 can be its transient absence or
      // a dismissal. An attached dismissed room that gets 410 is really gone.
      if (
        holdDismissed &&
        (ended.kind === "dismissed" ||
          ended.kind === "unknown" ||
          (ended.kind === "deleted" && !attachedDismissed))
      ) {
        readOnly = true;
        pendingDelete = false;
        if (!toldDismissed) {
          console.log(
            "the room is dismissed; /delete to remove it, /leave to exit",
          );
          toldDismissed = true;
        }
        continue;
      }
      code = codeOf(ended);
      (code ? console.error : console.log)(
        chat ? chatEndedLine(ended, agentName(chat)) : endedLine(ended, id),
      );
      break;
    }
    if (lines.length === 0) {
      if (inputDone) break;
      await new Promise<void>((ok) => {
        wake = ok;
      });
      continue;
    }
    const text = (lines.shift() ?? "").trim();
    if (!text) continue;

    // A send right after a restart must carry the new token.
    await current().catch(() => {});
    const confirming = pendingDelete && text === "/delete";
    pendingDelete = false;
    const c = chat
      ? parseChatLine(
          text,
          { id: chat.agent.id, name: agentName(chat) },
          d.fromClient,
        )
      : parseLine(
          text,
          rosterOf(state, room?.participants ?? []),
          d.fromClient,
        );
    if ("error" in c) {
      console.error(`! ${c.error}`);
      continue;
    }
    if (
      readOnly &&
      c.verb !== "delete" &&
      c.verb !== "help" &&
      c.verb !== "leave"
    ) {
      console.error("! the room is dismissed; /delete, /help or /leave");
      continue;
    }
    if (c.verb === "leave") break;
    if (c.verb === "help") {
      for (const l of HELP) console.log(l);
      continue;
    }
    if (c.verb === "delete" && room) {
      if (!confirming) {
        const p = await deletePreview(d, id).catch(() => undefined);
        if (!p) {
          console.error(`! ${NO_DAEMON}`);
          continue;
        }
        if (!p.ok) {
          console.error(`! ${p.error.message}`);
          continue;
        }
        const n = p.body.branches.length;
        console.log(
          `delete ${printable(room.title ?? id)}: ${n} branch${n === 1 ? "" : "es"}`,
        );
        for (const l of deletePreviewLines(p.body)) console.log(l);
        console.log("type /delete again to confirm; any other input cancels");
        pendingDelete = true;
        continue;
      }
      holdDismissed = true;
      const r = await runCommand(d, id, c).catch(() => undefined);
      if (!r) {
        holdDismissed = readOnly;
        console.error(`! ${NO_DAEMON}`);
        continue;
      }
      if (!r.ok) {
        const dismissed = readOnly || r.room?.status === "dismissed";
        holdDismissed = dismissed;
        readOnly = dismissed;
        console.error(`! ${r.message}`);
        if (r.code === "uncommitted_work") {
          console.error("commit or remove them, then type /delete again");
        }
        continue;
      }
      console.log(r.line);
      code = 0;
      break;
    }
    if (c.verb === "ff") {
      console.error(
        "! a fast-forward needs the TUI preview; run it from kapelle chat on a terminal",
      );
      continue;
    }
    if (c.verb === "term") {
      // On Windows no screen has a shell, so the full-screen chat is no fix.
      console.error(
        `! ${shellRefusal() ?? "a shell needs the full-screen chat: run kapelle chat on a terminal"}`,
      );
      continue;
    }
    if (c.verb === "logo") {
      console.error(
        "! the logo is in the sidebar: run kapelle chat on a terminal",
      );
      continue;
    }
    if (c.verb === "setup") {
      const r = await (c.done ? markDone(d) : findAgain(d)).catch(
        () => undefined,
      );
      if (!r) console.error(`! ${NO_DAEMON}`);
      else if (!r.ok) console.error(`! ${r.error.message}`);
      else if (c.done)
        console.log("setup done: the list no longer opens at start");
      else for (const l of setupLines(r.body)) console.log(l.text);
      continue;
    }
    // A pipe prints the rows; only the editor needs a terminal (M10-5).
    // A chat refused `/config` already (`parseChatCommand`).
    if (c.verb === "form" && c.form === "config" && room) {
      const r = await readConfig(d, room.cwd).catch(() => undefined);
      if (!r) console.error(`! ${NO_DAEMON}`);
      else if (!r.ok) {
        console.error(`! ${r.error.message}`);
        if (r.error.code === "repo_not_added") {
          console.error(`add it first: kapelle daemon add ${room.cwd}`);
        }
      } else if (r.body.invalid !== undefined) {
        console.error(`! ${configInvalidRefusal(r.body.invalid)}`);
        console.error(CONFIG_INVALID_HINT);
      } else for (const l of configLines(r.body)) console.log(l);
      continue;
    }
    if (c.verb === "form") {
      console.error(`! a form needs a terminal: ${COMMAND_USAGE[c.form]}`);
      continue;
    }
    // A pipe has no pick list: the live models or levels are printed
    // (M9-6, M9-9).
    if (c.verb === "models" || c.verb === "levels") {
      const r = await participantNow(d, place, c.id).catch(() => undefined);
      const lines = c.verb === "models" ? modelLines : levelLines;
      if (!r) console.error(`! ${NO_DAEMON}`);
      else if (!r.ok) console.error(`! ${r.message}`);
      else for (const l of lines(r.p)) console.log(l);
      continue;
    }
    // A pipe has no pane: the diff is printed as it is (M4-6).
    if (c.verb === "diff") {
      const r = await agentDiff(d, place, c.id, c.against).catch(
        () => undefined,
      );
      if (!r) console.error(`! ${NO_DAEMON}`);
      else if (!r.ok) console.error(`! ${r.error.message}`);
      else console.log(cleanLines(r.body.text) || `${c.name}: no changes`);
      continue;
    }
    if (c.verb !== "message") {
      const r = await (chat
        ? runChatCommand(d, id, c)
        : runCommand(d, id, c)
      ).catch(() => undefined);
      if (!r) {
        console.error(`! ${NO_DAEMON}`);
        continue;
      }
      if (!r.ok) {
        console.error(`! ${r.message}`);
        // A pipe cannot ask, as the screen does: say how to add it.
        const folder = commandFolder(c);
        if (r.code === "repo_not_added" && folder) {
          console.error(`add it first: kapelle daemon add ${folder}`);
        }
        if (c.verb === "dismiss") {
          code = 1;
          break;
        }
        continue;
      }
      if (c.verb !== "dismiss") {
        console.log(r.line);
        // A pipe stays in the room it started in, so name the new room:
        // its id is not on the line when it has a title.
        if ((c.verb === "new" || c.verb === "loop") && r.room) {
          console.log(`attach with: kapelle chat attach ${r.room.id}`);
        }
        if (c.verb === "chat" && r.chat) {
          console.log(`attach with: kapelle chat attach @${r.chat.agent.name}`);
        }
        // A removed chat's stream ends: its end line follows.
        if (chat && c.verb === "remove") await streamDone;
        continue;
      }
      await streamDone;
      console.log("the room was dismissed");
      break;
    }

    const t = c.target;
    if ("error" in t) {
      console.error(`! ${t.error}`);
      continue;
    }
    const r = await call<MessageAccepted>(
      d,
      `${agentPath(place, t.id)}/messages`,
      { method: "POST", body: { text: t.text } },
    ).catch(() => undefined);
    if (!r) {
      console.error(`! ${NO_DAEMON}`);
      continue;
    }
    if (!r.ok) {
      console.error(`! ${r.error.message}`);
      continue;
    }
    // Turn ends the stream already delivered count toward this answer.
    const after = r.body.seq;
    const left =
      r.body.queued +
      1 -
      state.timeline.filter(
        (e) =>
          e.type === "turn_ended" && e.participantId === t.id && e.seq > after,
      ).length;
    if (left <= 0) continue;
    await Promise.race([
      new Promise<void>((done) => {
        waiting = { id: t.id, after, left, done };
      }),
      streamDone,
    ]);
  }

  rl.close();
  return code;
}

/** `kapelle chat archive show <id>` (M11-16): an archived chat's thread, as
 *  the pipe prints a live one, read only. The archive's stream ends after
 *  its last line, so it is read once: a cut is an error, not a reconnect. */
async function showArchive(
  d: DaemonAddress,
  archived: ArchivedChat,
): Promise<void> {
  // Any string passes `readChatRecord`, and an agent's shell can edit it.
  console.log(
    printable(
      `${archived.name} (${archived.harness}) · removed ${archived.removedAt}`,
    ),
  );
  for (const { text } of archived.notices) console.log(`! ${printable(text)}`);
  // A chat line names no participant, so any id keys its one agent.
  const state = newChatState(archived.id);
  const printer = makePrinter(state, () => d.person);
  let opened = false;
  /** What cut the stream, for the error. */
  let cause = "";
  const connect: Connect = async (_after, signal) => {
    if (opened)
      throw new StreamClosed(`the archive's stream was cut: ${cause}`);
    opened = true;
    try {
      return await request(
        d,
        `/chats/archive/${encodeURIComponent(archived.id)}/events`,
        { signal },
      );
    } catch (err) {
      throw new StreamClosed((err as Error).message);
    }
  };
  const onRetry = (err: unknown) => {
    cause ||= (err as Error).message;
  };
  for await (const line of followEvents<ChatEventLine>(connect, { onRetry })) {
    const e = applyLine(state, line, d.person);
    if (e) printer.show(e);
  }
}

export { chatPiped, makePrinter, showArchive };
