/**
 * The rooms and chats a screen follows (M4-11, M11-15): one stream and one
 * reducer each.
 *
 * **Two kinds, each with its own type.** A room is a `FollowedRoom`, with
 * its list entry and its `RoomDto`. A chat is a `FollowedChat`, with its
 * `ChatDto` (M11 D1): one agent, no roster, title or dismiss. Both share
 * one map, by id: a room id and a chat id never match (`core/ids.ts`). The
 * helpers below (`cwdOf`, `agentsOf`, `placeOf`, …) give a screen what the
 * two have in common, so a screen asks one question, not "is it a chat".
 *
 * - A room made elsewhere joins on the next `GET /rooms`, every 5 s, and a
 *   chat on the next `GET /chats`. Only live chats are listed, so a removed
 *   chat never joins and its log is never read.
 * - A removed chat's stream ends `410`: it leaves the set as `removed`.
 * - A dismissed or deleted room leaves the set, unless the screen retains
 *   it for `/delete` (#352).
 * - A room a fresh poll brings back after a refused delete is held only
 *   until it ends deleted or the screen retains it.
 * - A room whose stream ended and that was not dismissed or deleted stays,
 *   marked lost.
 * - The set ends when every followed room or chat lost its stream. With none
 *   left it stays (M4-5), until the daemon is gone for `waitMs` or answers `401`.
 *
 * **A restart is waited out** (M6-7d, #236). A daemon that stops, cleanly or
 * not, gets `waitMs` (30 s) to come back; then the set ends as before. A
 * clean stop closes the listener first, then pauses each room, which ends
 * its stream normally (`daemon/main.ts`, `shutdown`). So a stream that ends
 * when no daemon answers is a stop, and it waits too.
 * `followDaemon` reads the client daemon setting or `daemon.json` on every
 * call, through `address`. A new address gets `GET /version` once, then the
 * screen's one address object takes it in place, so every later call goes to
 * the new daemon. A restart writes no line (E5), so each room is read again
 * then for its `paused` and `killed`.
 *
 * `readRoom` and `reconcile` are here too: the piped screen follows its one
 * room with them. `reconcile` says what happened, not a line. Its lines name
 * `kapelle chat attach`, so the screen writes the words (`chat/common.ts`).
 *
 * It draws nothing. The screen gets each line after the reducer took it,
 * and keeps the view, the question box and the words.
 */

import type { Place } from "./command.ts";
import type {
  ChatDto,
  ChatEventLine,
  ParticipantDto,
  RoomDto,
  RoomEventLine,
  RoomListEntry,
  RoomStatus,
} from "./contract.ts";
import {
  call,
  checkVersion,
  type DaemonAddress,
  request,
  VersionRefused,
} from "./daemon.ts";
import {
  applyLine,
  applyStatus,
  type Entry,
  newChatState,
  newRoomState,
  printable,
  type RoomState,
} from "./room.ts";
import { type Connect, followEvents } from "./stream.ts";

/** The daemon's address, read again on each call. Throws when there is no
 *  daemon, with a message that says how to start one. */
export type ReadAddress = () => Promise<DaemonAddress>;

/** What happened to a room whose stream ended without our dismiss. */
export type Ended =
  /** Someone dismissed it. */
  | { kind: "dismissed" }
  /** A successful delete removed it. */
  | { kind: "deleted" }
  /** The chat was removed: the daemon answered `410 chat_removed`. */
  | { kind: "removed" }
  /** The stream died and the room did not. */
  | { kind: "alive"; status: RoomStatus }
  /** The daemon answered `404`: it does not know this room. */
  | { kind: "unknown" }
  /** The daemon answered with another status. */
  | { kind: "refused"; status: number }
  /** No daemon answered. */
  | { kind: "gone"; message: string };

/** The exit code for a room that ended so. */
export const codeOf = (e: Ended) =>
  e.kind === "dismissed" || e.kind === "deleted" || e.kind === "removed"
    ? 0
    : 1;

/** How long a screen waits for a daemon that went away (M6-7d). */
const WAIT_MS = 30_000;

type Pending = { address: DaemonAddress; done: Promise<void> };
type Refused = { address: DaemonAddress; refused: VersionRefused };

const sameAddress = (a: DaemonAddress, b: DaemonAddress) =>
  a.port === b.port && a.token === b.token && a.fromClient === b.fromClient;

/** The shared address check and retry state behind one screen's `d`. */
class DaemonSync {
  private readonly d: DaemonAddress;
  private readonly address: ReadAddress;
  private readonly onNew: (warning?: string) => void;
  private latest: DaemonAddress;
  private revision = 0;
  private checking: Pending | Refused | undefined;

  constructor(
    d: DaemonAddress,
    address: ReadAddress,
    onNew: (warning?: string) => void,
  ) {
    this.d = d;
    this.address = address;
    this.onNew = onNew;
    this.latest = { ...d };
  }

  async run(): Promise<DaemonAddress> {
    for (;;) {
      const fresh = await this.address();
      this.observe(fresh);
      const refused = this.refusal(fresh);
      if (refused) throw refused;
      // A check for an address nobody names any more cannot apply. Its own
      // caller still awaits it; this call can move on without that wait.
      if (this.checking && !sameAddress(fresh, this.checking.address)) {
        this.checking = undefined;
      }
      const pending = this.checking;
      if (pending && "done" in pending) {
        await this.settle(pending);
        continue;
      }
      if (sameAddress(fresh, this.d)) return this.d;
      await this.settle(this.start(fresh));
    }
  }

  private observe(fresh: DaemonAddress): void {
    if (sameAddress(fresh, this.latest)) return;
    this.latest = { ...fresh };
    this.revision++;
  }

  private refusal(fresh: DaemonAddress): VersionRefused | undefined {
    if (!this.checking || !("refused" in this.checking)) return undefined;
    if (sameAddress(fresh, this.checking.address)) return this.checking.refused;
    this.checking = undefined;
    return undefined;
  }

  private async settle(pending: Pending): Promise<void> {
    try {
      await pending.done;
    } catch (err) {
      if (this.checking === pending) this.checking = undefined;
      if (!sameAddress(await this.address(), pending.address)) return;
      throw err;
    }
    if (this.checking === pending) this.checking = undefined;
  }

  private start(fresh: DaemonAddress): Pending {
    const checked = this.revision;
    const pending: Pending = {
      address: fresh,
      done: (async () => {
        try {
          const warning = await checkVersion(fresh);
          if (checked !== this.revision) return;
          // A daemon that names nobody leaves no person from the last one,
          // and one that names no platform leaves none either.
          // pi-lens-ignore: ts-delete-property
          delete this.d.person;
          // pi-lens-ignore: ts-delete-property
          delete this.d.platform;
          Object.assign(this.d, fresh);
          this.onNew(warning);
        } catch (err) {
          // Keep a fatal refusal for this address, so every later call fails
          // without another request. A different address can still replace it.
          if (err instanceof VersionRefused && checked === this.revision) {
            this.checking = { address: fresh, refused: err };
          }
          throw err;
        }
      })(),
    };
    this.checking = pending;
    return pending;
  }
}

/**
 * `address`, over `d`: the one address object a screen passes to every call.
 * A new address in the client daemon setting or `daemon.json` is checked with
 * `GET /version` once, then `d` takes it in place and `onNew` runs with the
 * `minor` warning, if any. A later address read supersedes an older check, so
 * two edits cannot leave `d` on whichever check finished last. A different
 * `major` throws `VersionRefused` for that configured address; a later change
 * clears the stored refusal and checks the new address.
 */
export function followDaemon(
  d: DaemonAddress,
  address: ReadAddress,
  onNew: (warning?: string) => void,
): ReadAddress {
  const checks = new DaemonSync(d, address, onNew);
  return () => checks.run();
}

/**
 * Reads a room's events into `onEvent` until a daemon that answers ends
 * the stream, and resolves with what `reconcile` found then. A cut
 * reconnects and resumes after the last event seen (`client/stream.ts`).
 * With no daemon, it waits `waitMs` for one; a clean end when no daemon
 * answers is a stop, and it waits too. Throws when no daemon came back, or
 * when one refuses the stream or its version.
 *
 * **This rests on the shutdown order** (`daemon/main.ts`, `shutdown`): the
 * listener closes before the rooms pause. The SSE response closes its own
 * socket (`daemon/sse.ts`), and shutdown closes idle pooled sockets, so the
 * reconcile after a clean stop finds no old daemon. A daemon that still
 * answered would say `paused`, and the screen would end instead of waiting.
 */
export const readRoom = (
  address: ReadAddress,
  id: string,
  onEvent: (event: RoomEventLine) => void,
  waitMs = WAIT_MS,
): Promise<Ended> =>
  readStream(
    address,
    `/rooms/${encodeURIComponent(id)}/events`,
    () => reconcile(address, id),
    onEvent,
    waitMs,
  );

/** `readRoom` for a chat (M11-15): its stream, then `reconcileChat`. */
export const readChat = (
  address: ReadAddress,
  id: string,
  onEvent: (event: ChatEventLine) => void,
  waitMs = WAIT_MS,
): Promise<Ended> =>
  readStream(
    address,
    `/chats/${encodeURIComponent(id)}/events`,
    () => reconcileChat(address, id),
    onEvent,
    waitMs,
  );

async function readStream<T extends { seq: number }>(
  address: ReadAddress,
  path: string,
  why: () => Promise<Ended>,
  onEvent: (event: T) => void,
  waitMs: number,
): Promise<Ended> {
  let seen = 0;
  let away: number | undefined;
  /** No daemon answered: try again until `waitMs` after the first miss. */
  const missed = () => {
    away ??= Date.now();
    if (Date.now() - away >= waitMs) return undefined;
    throw new Error("waiting for the daemon");
  };
  // `seen`, not the reader's `after`: a new reader after a stop starts at 0.
  const connect: Connect = async (_after, signal) => {
    let d: DaemonAddress;
    try {
      d = await address();
    } catch (err) {
      if (err instanceof VersionRefused) throw err;
      return missed();
    }
    try {
      const res = await request(d, path, {
        signal,
        headers: { "last-event-id": String(seen) },
      });
      away = undefined;
      return res;
    } catch (err) {
      // An abort is the reader's own silence timer: try again.
      if (signal.aborted) throw err;
      return missed();
    }
  };
  for (;;) {
    for await (const event of followEvents<T>(connect)) {
      // Each turn is a new reader, which drops only what it saw itself (F4).
      if (event.seq <= seen) continue;
      seen = event.seq;
      onEvent(event);
    }
    // A daemon that answers ended the stream on purpose: a dismiss, a
    // remove, or a room or chat it cannot serve.
    const ended = await why();
    if (ended.kind !== "gone") return ended;
    await new Promise((ok) => setTimeout(ok, 250));
  }
}

/** The stream ended without our dismiss: ask the daemon what happened. */
export async function reconcile(
  address: ReadAddress,
  id: string,
): Promise<Ended> {
  try {
    const r = await call<RoomDto>(await address(), `/rooms/${id}`);
    if (r.ok) {
      return r.body.status === "dismissed"
        ? { kind: "dismissed" }
        : { kind: "alive", status: r.body.status };
    }
    if (r.status === 410 && r.error.code === "room_deleted") {
      return { kind: "deleted" };
    }
    if (r.status === 404) return { kind: "unknown" };
    return { kind: "refused", status: r.status };
  } catch (err) {
    return { kind: "gone", message: (err as Error).message };
  }
}

/** A chat's stream ended without our remove: ask the daemon what
 *  happened. A removed chat answers `410`. */
export async function reconcileChat(
  address: ReadAddress,
  id: string,
): Promise<Ended> {
  try {
    const r = await call<ChatDto>(await address(), `/chats/${id}`);
    if (r.ok) return { kind: "alive", status: "active" };
    if (r.status === 410) return { kind: "removed" };
    if (r.status === 404) return { kind: "unknown" };
    return { kind: "refused", status: r.status };
  } catch (err) {
    return { kind: "gone", message: (err as Error).message };
  }
}

/** What a followed room and a followed chat share: a stream into its own
 *  reducer, for as long as the set is up. */
interface FollowedBase {
  state: RoomState;
  /** One `GET` at a time: two replies cannot land out of order. */
  reading?: boolean;
  /** A trigger arrived while that read was in flight: read once more after
   *  it, because the answer may predate the trigger (#232). `loaded` redraws
   *  more than `reloaded`, so it wins when both wait. */
  again?: "loaded" | "reloaded";
  /** Set when its stream ended and the room or chat did not: what
   *  happened. */
  lost?: Ended;
}

/** One room the set follows. */
export interface FollowedRoom extends FollowedBase {
  entry: RoomListEntry;
  /** From `GET /rooms/:id`: each participant's checkout and notices. */
  dto?: RoomDto;
  /** The last poll asked before this screen renamed the room. Its reply,
   *  and every older one, may hold the old title, so they keep this one. */
  renamedAfter?: number;
  /** Kept in the set after its stream ended `dismissed`, so its screen can
   *  offer `/delete` (#352). */
  held?: boolean;
  /** Held because a fresh poll brought back a room that had ended deleted.
   *  Never set with `held`; a screen retain takes over. A later deleted
   *  close still ends it. */
  pollHeld?: boolean;
}

/** One chat the set follows (M11-15). `chat` is the last `GET /chats` or
 *  `GET /chats/:id` reply: its agent's name, checkout and notices. */
export interface FollowedChat extends FollowedBase {
  chat: ChatDto;
}

export type Followed = FollowedRoom | FollowedChat;

/** Whether `r` is a chat: the type, not a flag on a room. */
export const isChat = (r: Followed): r is FollowedChat => "chat" in r;

/** Where `r`'s commands go (`client/command.ts`). */
export const placeOf = (r: Followed): Place =>
  isChat(r) ? { chatId: r.chat.id } : { roomId: r.entry.id };

/** The folder a screen names for `r`: a room's `cwd`, or where a chat's
 *  agent works. */
export const cwdOf = (r: Followed) =>
  isChat(r) ? r.chat.agent.worktree : r.entry.cwd;

/** Each agent in full, as the daemon last said: a room's, once its `GET`
 *  answered, or a chat's one. */
export const agentsOf = (r: Followed): readonly ParticipantDto[] | undefined =>
  isChat(r) ? [r.chat.agent] : r.dto?.participants;

/** The roster the daemon sent, before the stream replays its lines. */
export const listedOf = (r: Followed) =>
  isChat(r) ? [r.chat.agent] : r.entry.participants;

/** A chat's agent's name now: a rename on the stream, else its DTO's. */
export const chatName = (r: FollowedChat) =>
  r.state.participants.get(r.chat.agent.id)?.name ?? r.chat.agent.name;

/** What a screen calls `r` on one line: a room's title or id, or a chat's
 *  `@name`. */
export const labelOf = (r: Followed) =>
  isChat(r) ? `@${chatName(r)}` : (r.entry.title ?? r.entry.id);

/** Held in the set after its stream ended (a room only: #352). */
const heldOf = (r: Followed | undefined) =>
  r !== undefined && !isChat(r) && (r.held === true || r.pollHeld === true);

/** Why the set ends: every followed stream is lost (the last one to go is
 *  `roomId`), or none is left and the daemon is gone, or a new one refused
 *  this client's version (`message`), or the daemon refused the key with a
 *  `401` (`unauthorized`, #575). */
export type End =
  | { kind: "lost"; roomId: string; ended: Ended; err?: unknown }
  | { kind: "gone"; message?: string; unauthorized?: true };

export interface RoomSetEvents {
  /** A line came, and the reducer took it: `entry` is what it made.
   *  `participantId` is the line's agent; a chat's line names none. */
  line(
    roomId: string,
    participantId: string,
    line: RoomEventLine | ChatEventLine,
    entry: Entry | undefined,
  ): void;
  /** `GET /rooms/:id` or `GET /chats/:id` answered: `dto` or `chat`
   *  changed. */
  loaded(roomId: string): void;
  /** A turn ended and the room was read again, so its header (the branch,
   *  the checkout) may have changed; the timeline did not. A screen updates
   *  the header without rebuilding the transcript. */
  reloaded(roomId: string): void;
  /** The poll answered. */
  polled(): void;
  /** A new daemon answered after a restart, with its `minor` warning. */
  restarted(warning?: string): void;
  /** The poll found no daemon, once per outage: the set waits `waitMs`. */
  away(waitMs: number): void;
  /** A stream ended and the set goes on. `r` is the room or chat, already
   *  out of the set when it was dismissed, deleted or removed. */
  closed(roomId: string, ended: Ended, r: Followed | undefined): void;
  /** The set ends: called once, and the poll stops with it. A stream that
   *  ends later still calls `closed`. */
  end(why: End): void;
}

export interface RoomSet {
  /** The rooms and chats, in the order they joined. */
  readonly rooms: ReadonlyMap<string, Followed>;
  /** Follows a room, as one the screen just made. A room followed already
   *  is left as it is. */
  add(entry: RoomListEntry): void;
  /** Follows a chat, as `add` a room. */
  addChat(chat: ChatDto): void;
  /** Follows `list` and `chats`, and starts the poll. */
  start(list: readonly RoomListEntry[], chats?: readonly ChatDto[]): void;
  /** Shows the title this screen gave room `id` at once. The stream has no
   *  line for it, and a poll asked before it cannot bring the old one back. */
  retitle(id: string, title: string): void;
  /** Stops the poll. */
  stop(): void;
  /** Keep a room in the set after its stream ends `dismissed` (`keep`
   *  false undoes it). Used for an attached dismissed room and while a
   *  delete runs, so the screen can show its refusal and retry. */
  retain(id: string, keep?: boolean): void;
  /** Drops a room without treating its end as a close. The screen calls this
   *  after a successful delete and chooses where to go. */
  drop(id: string): void;
  /** Reads the daemon address now, as the next poll would, so a send right
   *  after a restart has the new address. Never throws: a call on `d` says why. */
  fresh(): Promise<void>;
}

const idOf = (r: Followed) => (isChat(r) ? r.chat.id : r.entry.id);

/** A chat's reply as `applyStatus` reads it: a room of one. */
const chatStatus = (chat: ChatDto) => ({
  seq: chat.seq,
  participants: [chat.agent],
});

/** The set over `d`, which follows a restart in place. `pollMs` and `waitMs`
 *  are parameters so a test need not wait 5 s or 30 s. */
export function roomSet(
  d: DaemonAddress,
  address: ReadAddress,
  on: RoomSetEvents,
  pollMs = 5000,
  waitMs = WAIT_MS,
): RoomSet {
  const rooms = new Map<string, Followed>();
  const retained = new Set<string>();
  /** A room whose stream ended deleted, and the poll generation that saw it.
   *  An answer asked at or before that generation is stale. A later poll may
   *  bring the room back if a refused delete restored it. */
  const droppedAfter = new Map<string, number>();
  // A restart writes no line: read each room again for what it left.
  const current = followDaemon(d, address, (warning) => {
    on.restarted(warning);
    for (const r of rooms.values()) loadDto(r);
  });
  let poll: NodeJS.Timeout | undefined;
  /** How many polls were asked. */
  let asked = 0;
  let over = false;
  /** Ends the set once: a poll that fails again must not end it again. */
  const finish = (why: End) => {
    if (over) return;
    over = true;
    clearInterval(poll);
    on.end(why);
  };

  /** Reads the room again for each participant's checkout and notices, and
   *  the `paused` or `killed` a restart left, which no line says (M6-7a).
   *  `why` is `reloaded` for the read a turn end asks for: the timeline is
   *  unchanged, so the screen need not rebuild the transcript.
   *
   *  One read at a time per room. A trigger that lands during a read marks
   *  `again`, and that read answers it with one more: the reply may predate
   *  the trigger, and serialized replies cannot land out of order (#232). */
  const loadDto = (r: Followed, why: "loaded" | "reloaded" = "loaded") => {
    if (r.reading) {
      // `loaded` redraws more than `reloaded`, so it wins.
      if (r.again !== "loaded") r.again = why;
      return;
    }
    r.reading = true;
    /** The read is over. A trigger during it gets one more read, also when
     *  this one failed: the reply, if any, may predate the trigger. */
    const done = () => {
      r.reading = false;
      const again = r.again;
      r.again = undefined;
      if (!again) return;
      // The room may have left the set (dismissed) or the set may have
      // ended while the read ran: a chained read would answer nobody.
      if (over || rooms.get(idOf(r)) !== r) return;
      loadDto(r, again);
    };
    const id = idOf(r);
    const took = (moved: boolean) => {
      // A reply can carry a status no line did; that changes the timeline
      // too, so it needs the full redraw `loaded` asks for.
      if (why === "loaded" || moved) on.loaded(id);
      else on.reloaded(id);
    };
    const read = isChat(r)
      ? call<ChatDto>(d, `/chats/${id}`).then((res) => {
          if (!res.ok || rooms.get(id) !== r) return;
          r.chat = res.body;
          took(applyStatus(r.state, chatStatus(res.body)));
        })
      : call<RoomDto>(d, `/rooms/${id}`).then((res) => {
          if (!res.ok || rooms.get(id) !== r) return;
          r.dto = res.body;
          took(applyStatus(r.state, res.body));
        });
    read.then(
      done,
      // The stream says what happened to the daemon; a header can wait.
      done,
    );
  };

  const onLine = (
    r: Followed,
    participantId: string,
    line: RoomEventLine | ChatEventLine,
  ) => {
    const e = applyLine(r.state, line, d.person);
    on.line(idOf(r), participantId, line, e);
    const update = line.update.sessionUpdate;
    // The header's branch, base and model are in `GET /rooms/:id`, not the
    // reducer. A turn can rename the branch or rebase it, and a revive can
    // set the model, so read the room again when either ends. A change of
    // model (M9-6) can also add a refusal notice, so that read redraws the
    // transcript; the others only need the header. Its `model` is `null`
    // when the harness names none, and that one has a notice too. A change
    // of thinking level (M9-9) is read the same way.
    if (
      update === "_client_participant_changed" &&
      (line.update.model !== undefined ||
        line.update.thoughtLevel !== undefined)
    ) {
      loadDto(r, "loaded");
    } else if (
      update === "_client_turn_ended" ||
      update === "_client_participant_revived"
    ) {
      loadDto(r, "reloaded");
    } else if (
      // A participant who joined after the room was read has no checkout or
      // notices in the header until the room is read again. An unset dto
      // counts as missing too, so a join that beats the first answer reads
      // again (#232); `loadDto` keeps it to one read at a time.
      !isChat(r) &&
      update === "_client_participant_added" &&
      !r.dto?.participants.some((p) => p.id === participantId)
    ) {
      loadDto(r);
    }
  };

  /** A stream ended. `known` is what `readRoom` or `readChat` found;
   *  after a throw, ask the daemon. */
  const closed = async (
    id: string,
    why: () => Promise<Ended>,
    known?: Ended,
    err?: unknown,
  ) => {
    const ended = known ?? (await why());
    const r = rooms.get(id);
    if (!r && droppedAfter.has(id)) return;
    // A delete still reading a dirty room is briefly out of `GET /rooms`:
    // while held, its stream's 404 or 410 is not the room's end (#352).
    const gone =
      ended.kind === "dismissed" ||
      ended.kind === "deleted" ||
      ended.kind === "removed";
    const held = heldOf(r) && (gone || ended.kind === "unknown");
    const pollDeleted =
      ended.kind === "deleted" &&
      r !== undefined &&
      !isChat(r) &&
      r.pollHeld === true &&
      r.held !== true;
    if ((gone && !held) || pollDeleted) {
      rooms.delete(id);
      // A poll asked before this close must not bring it back. A refused
      // delete can restore a room, so a later poll may.
      if (ended.kind === "deleted" || ended.kind === "removed") {
        droppedAfter.set(id, Math.max(asked, droppedAfter.get(id) ?? 0));
      }
    } else if (r) {
      if (held) r.lost = undefined;
      else r.lost = ended;
    }
    const all = [...rooms.values()];
    if (all.length > 0 && !all.some((x) => !x.lost || heldOf(x))) {
      finish({ kind: "lost", roomId: id, ended, err });
      return;
    }
    if (held && !pollDeleted) return;
    on.closed(id, ended, r);
  };

  /** An entry as a screen draws it: a title is free text, and every screen
   *  draws it on one line. */
  const shownEntry = (entry: RoomListEntry): RoomListEntry =>
    entry.title === undefined
      ? entry
      : { ...entry, title: printable(entry.title) };

  const add = (entry: RoomListEntry, pollHeld = false) => {
    if (rooms.has(entry.id)) return;
    const screenHeld = retained.has(entry.id);
    const r: Followed = {
      entry: shownEntry(entry),
      state: newRoomState(),
      ...(screenHeld && { held: true }),
      ...(pollHeld && !screenHeld && { pollHeld: true }),
    };
    rooms.set(entry.id, r);
    loadDto(r);
    const why = () => reconcile(current, entry.id);
    readRoom(
      current,
      entry.id,
      (line) => onLine(r, line.participantId, line),
      waitMs,
    ).then(
      (ended) => closed(entry.id, why, ended),
      (err) => closed(entry.id, why, undefined, err),
    );
  };

  const addChat = (chat: ChatDto) => {
    if (rooms.has(chat.id)) return;
    const r: FollowedChat = { chat, state: newChatState(chat.agent.id) };
    rooms.set(chat.id, r);
    // A restart's `paused` or `killed` is in the list's reply already, so
    // no first read starts, and `loaded` waits for a later one. A screen
    // that dates its replay by that read (a turn cap's) needs none: a chat
    // has no turn cap.
    applyStatus(r.state, chatStatus(chat));
    const why = () => reconcileChat(current, chat.id);
    readChat(
      current,
      chat.id,
      (line) => onLine(r, r.chat.agent.id, line),
      waitMs,
    ).then(
      (ended) => closed(chat.id, why, ended),
      (err) => closed(chat.id, why, undefined, err),
    );
  };

  // Rooms made in another terminal join here. While a room is open, a failed
  // poll changes nothing: a stream that ends says what happened. With no live
  // stream left, one would: a daemon gone for `waitMs`, a `401`, or a new
  // daemon that refuses our version ends the set (M4-5, M6-7d).
  let away: number | undefined;
  /** A held dismissed room has no live stream but must keep the screen open
   *  while the daemon answers, so `/delete` can still be used (#352). */
  const noLive = () => ![...rooms.values()].some((r) => !r.lost && !heldOf(r));
  /** A poll's chats: a new one joins, a followed one takes the reply. */
  const pollChats = (ask: number, chats: readonly ChatDto[]) => {
    for (const chat of chats) {
      const r = rooms.get(chat.id);
      if (r && isChat(r)) {
        r.chat = chat;
        // A poll can carry a `paused` or `killed` the stream does not say,
        // as a restart leaves it (M6-7a). The reducer holds that status, so
        // apply it and redraw the header when it moved.
        if (applyStatus(r.state, chatStatus(chat))) on.loaded(chat.id);
      } else if (!r) {
        const droppedAt = droppedAfter.get(chat.id);
        if (droppedAt === undefined || ask > droppedAt) addChat(chat);
      }
    }
  };
  const tick = () => {
    const ask = ++asked;
    current()
      .then((a) =>
        Promise.all([
          call<RoomListEntry[]>(a, "/rooms"),
          call<ChatDto[]>(a, "/chats"),
        ]),
      )
      .then(
        ([res, chats]) => {
          away = undefined;
          if (chats.ok) pollChats(ask, chats.body);
          if (!res.ok) {
            if (res.status === 401 && noLive()) {
              finish({ kind: "gone", unauthorized: true });
            }
            return;
          }
          for (const entry of res.body) {
            const r = rooms.get(entry.id);
            if (r && isChat(r)) continue;
            if (r) {
              const stale = ask <= (r.renamedAfter ?? 0);
              r.entry = shownEntry(
                stale ? { ...entry, title: r.entry.title } : entry,
              );
            } else {
              const droppedAt = droppedAfter.get(entry.id);
              if (droppedAt !== undefined && ask <= droppedAt) continue;
              if (entry.status === "dismissed") {
                if (droppedAt === undefined) continue;
                // A refused post-dismiss delete puts the room back dismissed.
                // Hold its replay; a later deleted close still ends it.
                add(entry, true);
              } else add(entry);
            }
          }
          on.polled();
        },
        (err) => {
          if (err instanceof VersionRefused) {
            if (noLive()) finish({ kind: "gone", message: err.message });
            return;
          }
          if (away === undefined) on.away(waitMs);
          away ??= Date.now();
          if (noLive() && Date.now() - away >= waitMs) {
            finish({ kind: "gone" });
          }
        },
      );
  };

  return {
    rooms,
    add,
    addChat,
    start(list, chats = []) {
      clearInterval(poll);
      poll = setInterval(tick, pollMs);
      for (const entry of list) add(entry);
      for (const chat of chats) addChat(chat);
    },
    stop() {
      clearInterval(poll);
    },
    // Keep and release are exact inverses over the same retained set and
    // held flags; splitting them would duplicate that state.
    // pi-lens-ignore: no-flag-argument
    retain(id, keep = true) {
      if (keep) retained.add(id);
      else retained.delete(id);
      const r = rooms.get(id);
      if (r && !isChat(r)) {
        r.held = keep;
        r.pollHeld = undefined;
      }
    },
    drop(id) {
      retained.delete(id);
      droppedAfter.set(id, Math.max(asked, droppedAfter.get(id) ?? 0));
      rooms.delete(id);
    },
    retitle(id, title) {
      const r = rooms.get(id);
      if (!r || isChat(r)) return;
      r.entry = shownEntry({ ...r.entry, title });
      r.renamedAfter = asked;
    },
    fresh: () =>
      current().then(
        () => {},
        () => {},
      ),
  };
}
