/**
 * `chat/tui/welcome.ts` — the welcome screen (#664): what the transcript
 * shows while the chat has no rooms and no chats.
 *
 * The rule is "no rooms and no chats", not "first time": no flag is saved,
 * and the screen comes back when the last room or chat goes. The logo in
 * the `/logo` style (`chat/tui/logo.ts`), the line "many agents, one room"
 * under it, three steps, and the last two lines. The `k` logo already has
 * that line beside it, so it is not drawn twice.
 *
 * Each part is centred as a block, so the logo and the steps keep their
 * own left edge. The top gap centres the whole in the rows, with no gap
 * under it: a `warn` line under the welcome then fits before anything
 * scrolls. When the logo does not fit the width or the rows, the logo and
 * its line hide, and only the steps show. A line wider than the window is
 * cut.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Logo } from "../../client/tui.ts";
import { bold, dim } from "../common.ts";
import { logoLines } from "./logo.ts";

const STEPS = [
  `1. ${bold("/setup")}: pick and install an agent.`,
  `2. ${bold("/chat <agent>")}: talk to one agent. ${bold("/new")}: a room for many agents.`,
  `3. ${bold("kapelle demo")}: try a room, with no login and no cost.`,
  "",
  `${bold("ctrl+o")}${dim(" for the menu, ")}${bold("/help")}${dim(" for all commands.")}`,
  dim("ctrl+c twice leaves."),
];

/** `lines` moved right by the same gap, so the widest is in the middle. */
const centred = (lines: string[], width: number) => {
  const widest = Math.max(0, ...lines.map((l) => visibleWidth(l)));
  const pad = " ".repeat(Math.max(0, Math.floor((width - widest) / 2)));
  return lines.map((l) => truncateToWidth(l ? pad + l : "", width));
};

/** The welcome screen's lines for a `width` by `rows` transcript. */
export function welcomeLines(
  width: number,
  rows: number,
  logo: Logo,
): string[] {
  const art = logoLines(logo);
  const head = [...centred(art, width), ""];
  if (logo !== "k")
    head.push(...centred([dim("many agents, one room")], width), "");
  const fits =
    Math.max(...art.map((l) => visibleWidth(l))) <= width &&
    head.length + STEPS.length <= rows;
  const body = [...(fits ? head : []), ...centred(STEPS, width)];
  const top = Math.max(0, Math.floor((rows - body.length) / 2));
  return [...Array<string>(top).fill(""), ...body];
}
