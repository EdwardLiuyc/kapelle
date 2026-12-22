/**
 * The setup list (M9-3, #298): the agents the daemon found, as lines.
 *
 * **`kapelle setup` and the piped chat print it from here.** The TUI's
 * pop-up draws its own table instead (`chat/tui/setup.ts`, #646): it shows
 * each agent's login state as that agent's check ends, which this list never
 * does, since it prints once when everything is over. Each line has a
 * `tone`, and each screen colours it its own way: an agent that is not
 * installed is grey, a warning is yellow.
 *
 * The TUI decides when the list opens. `needsSetup` is its start-time
 * predicate; the other guards are in `chat/tui/panel.ts`.
 *
 * The daemon does the find (`core/harnesses.ts`). `findAgain` asks it for a
 * new one, `findAgainStream` asks for one whose agents arrive as their
 * checks end (#646; a daemon before 2.6 ignores the flag and sends today's
 * single reply, which it returns as one), and `markDone` records the person's
 * "done". The list opens with a new find, so it has no "check again".
 *
 * `installAgents` (M9-3b) sends the checked ids, never a command: the
 * daemon builds each command from its registry and streams npm's output.
 *
 * M9-4 adds a line for each ready agent that is logged out, or may be, with
 * its login hint, after all the warnings.
 */

import type {
  HarnessEntry,
  HarnessesLine,
  HarnessesReply,
  InstallLine,
  InstallResult,
} from "./contract.ts";
import {
  call,
  type DaemonAddress,
  type Reply,
  replyOf,
  request,
} from "./daemon.ts";
import { printable } from "./room.ts";

interface SetupLine {
  text: string;
  tone?: "dim" | "warn";
  /** The agent the TUI may install from this line (M9-3b). */
  install?: string;
}

const ORDER = ["ready", "main_only", "not_installed"];

/** What one agent's line says after its name. Every value comes from the
 *  daemon, so each is made printable before it reaches a terminal. */
function detail(h: HarnessEntry): string {
  const program = printable(h.program ?? "?");
  const version = printable(h.version ?? "?");
  if (h.state === "not_installed") {
    return `not installed: no ${program} on the daemon's PATH`;
  }
  if (h.state === "main_only") {
    // The main program's version is shown, never compared. Keep the install
    // command together at the end so it stays copyable.
    return (
      `${program} ${version}; needs ` +
      `${printable(h.acpProgram ?? "?")}: ${printable(h.install ?? "?")}`
    );
  }
  const versions = [`${program} ${version}`];
  if (h.acpProgram !== h.program) {
    versions.push(
      `${printable(h.acpProgram ?? "?")} ${printable(h.acpVersion ?? "?")}`,
    );
  }
  return `ready (${versions.join(", ")})`;
}

/** One line per agent, the ready ones first, then each warning, then what
 *  to do next. A daemon older than M9-3 sends no state: no lines. */
export function setupLines(r: HarnessesReply): SetupLine[] {
  // A pre-M9-3 daemon sends a bare list with no state: its contract is no
  // lines, not a misleading "No agent is ready".
  if (!r.harnesses.some((h) => h.state)) return [];
  const known = r.harnesses
    .filter((h) => h.state)
    .sort(
      (a, b) => ORDER.indexOf(a.state ?? "") - ORDER.indexOf(b.state ?? ""),
    );
  const width = Math.max(0, ...known.map((h) => printable(h.id).length));
  const lines: SetupLine[] = known.map((h) => ({
    text: `${printable(h.id).padEnd(width)}  ${detail(h)}`,
    ...(h.state === "not_installed" && { tone: "dim" as const }),
    ...(h.state === "main_only" && h.install && { install: h.id }),
  }));
  for (const h of known) {
    if (h.warning) {
      lines.push({ text: `! ${printable(h.warning)}`, tone: "warn" });
    }
  }
  // M9-4: a ready agent that is logged out, or may be, and how to log in.
  for (const h of known) {
    // No hint, no command: a `?` would read as one.
    const hint = h.loginHint && printable(h.loginHint);
    if (h.checkFailed) {
      const what = h.checkFailed === "timeout" ? "timed out" : "failed";
      lines.push({
        text:
          `! ${printable(h.id)}: the check ${what}; to check again: ` +
          "/setup in the chat, or kapelle setup",
        tone: "warn",
      });
    } else if (h.login === "logged_out") {
      lines.push({
        text: `! ${printable(h.id)} is not logged in${hint ? `: ${hint}` : ""}`,
        tone: "warn",
      });
    } else if (h.login === "unknown") {
      lines.push({
        text:
          `${printable(h.id)}: login not known` +
          (hint ? `; to log in: ${hint}` : ""),
        tone: "dim",
      });
    }
  }
  if (!known.some((h) => h.state === "ready")) {
    lines.push({ text: "No agent is ready: install one.", tone: "warn" });
  }
  if (known.some((h) => h.state !== "ready")) {
    lines.push({
      text: "After an install, run /setup in the chat, or kapelle setup.",
      tone: "dim",
    });
  }
  return lines;
}

/** Whether the chat shows the list at start: until "done", and always
 *  while no agent is ready. Never for a daemon older than M9-3. */
export function needsSetup(r: HarnessesReply): boolean {
  if (!r.harnesses.some((h) => h.state)) return false;
  return !r.done || !r.harnesses.some((h) => h.state === "ready");
}

/** `GET /harnesses`. A daemon older than M9-3 sends the bare list. */
export async function readHarnesses(
  d: DaemonAddress,
): Promise<Reply<HarnessesReply>> {
  const r = await call<HarnessesReply | HarnessEntry[]>(d, "/harnesses");
  if (!r.ok) return r;
  const body = Array.isArray(r.body)
    ? { checkedAt: "", done: true, harnesses: r.body }
    : r.body;
  return { ...r, body };
}

/** The daemon finds the agents again. */
export function findAgain(d: DaemonAddress) {
  return call<HarnessesReply>(d, "/harnesses", { method: "POST" });
}

/** A find stream that ended before its `done` line. What it drew is what
 *  the screen shows; it is not a finished find, and no caller may take it
 *  for one. */
export interface FindCut {
  cut: true;
  /** The find as it stood when the stream ended. */
  drawn?: HarnessesReply;
}

/** `POST /harnesses?stream` (#646): the find, then each agent's entry as
 *  its own check ends. `on` gets the whole find as it stands after each
 *  line, so a client draws what it has. Only a stream that reaches its `done`
 *  line answers the find; one that ends early answers `cut`, with what it
 *  drew. A broken one throws. A daemon before 2.6 ignores the flag and
 *  sends today's single JSON reply, which calls `on` once and is returned. */
export async function findAgainStream(
  d: DaemonAddress,
  on: (r: HarnessesReply) => void,
): Promise<Reply<HarnessesReply> | FindCut> {
  // A TypeError from the request means no daemon answered, and the caller
  // says so.
  const res = await request(d, "/harnesses?stream", { method: "POST" });
  if (!res.ok) return replyOf(res, await res.text());
  // A daemon before 2.6 has the route but no stream: it answers JSON.
  if (!(res.headers.get("content-type") ?? "").includes("ndjson")) {
    const single = replyOf<HarnessesReply>(res, await res.text());
    if (single.ok) on(single.body);
    return single;
  }
  let current: HarnessesReply | undefined;
  let done: HarnessesReply | undefined;
  try {
    let rest = "";
    const body = res.body?.pipeThrough(new TextDecoderStream()) ?? [];
    for await (const chunk of body) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const text of lines) {
        if (!text) continue;
        const l = JSON.parse(text) as HarnessesLine;
        if ("done" in l) {
          current = l.setup;
          done = l.setup;
        } else if ("id" in l)
          current = current && {
            ...current,
            harnesses: current.harnesses.map((h) =>
              h.id === l.id ? l.harness : h,
            ),
          };
        else current = l.setup;
        if (current) on(current);
      }
    }
  } catch (err) {
    throw new Error(
      `the daemon's find reply broke: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (done) return { ok: true, status: res.status, body: done };
  return { cut: true, ...(current && { drawn: current }) };
}

/** The person said "done": the list stops opening at start. */
export function markDone(d: DaemonAddress) {
  return call<HarnessesReply>(d, "/harnesses/done", { method: "POST" });
}

/** `POST /harnesses/install`: the daemon installs `ids`, and `on` gets each
 *  line as it comes. Answers the last line. A stream that ends before it
 *  throws: the next find shows what was installed. */
export async function installAgents(
  d: DaemonAddress,
  ids: string[],
  on: (l: Exclude<InstallLine, InstallResult>) => void,
): Promise<Reply<InstallResult>> {
  // A TypeError from the request means no daemon answered, and the caller
  // says so. One from the body is a cut reply, so it is wrapped below.
  const res = await request(d, "/harnesses/install", {
    method: "POST",
    body: JSON.stringify({ ids }),
  });
  try {
    if (!res.ok) return replyOf(res, await res.text());
    let rest = "";
    const body = res.body?.pipeThrough(new TextDecoderStream()) ?? [];
    for await (const chunk of body) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const text of lines) {
        if (!text) continue;
        const l = JSON.parse(text) as InstallLine;
        if ("failed" in l) return { ok: true, status: res.status, body: l };
        on(l);
      }
    }
  } catch (err) {
    throw new Error(
      `the daemon's install reply broke: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  throw new Error(
    "the daemon ended the install early: /setup shows the result",
  );
}
