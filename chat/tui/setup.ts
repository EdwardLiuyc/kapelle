/**
 * `chat/tui/setup.ts` — the setup pop-up's table (#646).
 *
 * The pop-up draws the agents as `harness | installed | acp wrapper | login`,
 * not the list `kapelle setup` prints (`setupLines` in `client/setup.ts`): it
 * shows each agent while the daemon checks it. A ready agent whose check is
 * running shows the spinner, and its cell becomes the result when that
 * agent's own check ends.
 *
 * The wrapper's name stays, for it is what a `main_only` agent needs
 * installed. Versions are not shown, and neither are the version warnings
 * `kapelle setup` prints (`warning`): the pop-up keeps to what a person acts
 * on from it, an install and a login. An agent that is its own ACP program
 * (opencode, copilot, kimi) shows `—`: there is no wrapper to install. An
 * agent whose own program is missing has a blank wrapper cell: the find does
 * not say whether its wrapper is there.
 *
 * The install command, the login hint and the check-failed note are no
 * cells: each is a line under its agent, and the install command carries the
 * check box, so the rows keep one left edge. A blank row separates the rows
 * from the legend.
 */

import type { HarnessEntry, HarnessesReply } from "../../client/contract.ts";
import { printable } from "../../client/room.ts";
import { spin } from "../view.ts";

/** One line of the pop-up, as `chat/tui/panel.ts` draws it. */
export interface SetupLine {
  text: string;
  tone?: "dim" | "warn";
  /** The agent the person may install from this line (M9-3b): its command. */
  install?: string;
}

const ORDER = ["ready", "main_only", "not_installed"];
const HEAD = ["harness", "installed", "acp wrapper", "login"];
const LEGEND =
  "◐ checking · ✓ logged in · ✗ logged out · ? not known · ! check failed";

/** What an agent says about its login, once its own check has ended. */
const loginCell = (h: HarnessEntry): string => {
  if (h.state !== "ready") return "";
  if (h.checking) return spin(Date.now());
  if (h.checkFailed) return "!";
  if (h.login === "ok") return "✓";
  if (h.login === "logged_out") return "✗";
  if (h.login === "unknown") return "?";
  return "";
};

/** The wrapper's name, and whether the find saw it. An agent that is its own
 *  ACP program has no wrapper to install; nothing is known when the agent's
 *  own program is missing. */
const wrapperCell = (h: HarnessEntry): string => {
  if (h.state !== "ready" && h.state !== "main_only") return "";
  if (h.acpProgram === h.program) return "—";
  const name = printable(h.acpProgram ?? "");
  return h.state === "ready" ? `${name} ✓` : `${name} ✗`;
};

/** The lines under an agent: what a cell cannot hold. */
const under = (h: HarnessEntry): SetupLine[] => {
  const lines: SetupLine[] = [];
  if (h.install) lines.push({ text: printable(h.install), install: h.id });
  if (h.state !== "ready" || h.checking) return lines;
  // No hint, no command: a `?` would read as one.
  const hint = h.loginHint && printable(h.loginHint);
  if (h.checkFailed) {
    const what = h.checkFailed === "timeout" ? "timed out" : "failed";
    lines.push({
      text:
        `! the check ${what}; to check again: /setup in the chat, or ` +
        "kapelle setup",
      tone: "warn",
    });
  } else if (h.login === "logged_out") {
    lines.push({
      text: `! not logged in${hint ? `: ${hint}` : ""}`,
      tone: "warn",
    });
  } else if (h.login === "unknown") {
    lines.push({
      text: `login not known${hint ? `; to log in: ${hint}` : ""}`,
      tone: "dim",
    });
  }
  return lines;
};

/** The table's parts: the header and the legend always show, and the agent
 *  rows are what a short pop-up scrolls. */
export interface SetupTable {
  header: SetupLine;
  rows: SetupLine[];
  legend: SetupLine;
}

/** The table for find `r`, or nothing for a pre-M9-3 daemon: a bare list
 *  with no state is no lines, not rows of crosses. */
export function setupTable(r: HarnessesReply): SetupTable | undefined {
  if (!r.harnesses.some((h) => h.state)) return undefined;
  const known = r.harnesses
    .filter((h) => h.state)
    .sort(
      (a, b) => ORDER.indexOf(a.state ?? "") - ORDER.indexOf(b.state ?? ""),
    );
  const cells = known.map((h) => [
    printable(h.id),
    h.state === "not_installed" ? "✗" : "✓",
    wrapperCell(h),
    loginCell(h),
  ]);
  const widths = HEAD.map((head, at) =>
    Math.max(head.length, ...cells.map((c) => c[at]?.length ?? 0)),
  );
  // Three blank columns between two, so the cells read as their own.
  const row = (c: string[]) =>
    c
      .map((cell, at) =>
        at === c.length - 1 ? cell : cell.padEnd(widths[at] ?? 0),
      )
      .join("   ")
      .trimEnd();
  const body: SetupLine[] = [];
  known.forEach((h, at) => {
    body.push({
      text: row(cells[at] ?? []),
      ...(h.state === "not_installed" && { tone: "dim" as const }),
    });
    body.push(...under(h));
  });
  if (!known.some((h) => h.state === "ready")) {
    body.push({ text: "No agent is ready: install one.", tone: "warn" });
  }
  if (known.some((h) => h.state !== "ready")) {
    body.push({
      text: "After an install, run /setup in the chat, or kapelle setup.",
      tone: "dim",
    });
  }
  return {
    header: { text: row(HEAD), tone: "dim" },
    rows: body,
    legend: { text: LEGEND, tone: "dim" },
  };
}

/** The pop-up's lines for find `r`: the table, a blank row, and the
 *  legend. */
export function setupRows(r: HarnessesReply): SetupLine[] {
  const table = setupTable(r);
  if (!table) return [];
  return [table.header, ...table.rows, { text: "" }, table.legend];
}
