/**
 * The welcome screen — `chat/tui/welcome.ts` (#664): the logo, its line and
 * the steps, centred; the logo hides on a small window; no line is wider
 * than the window.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { plainText } from "../../integration/helpers.ts";
import { logoLines } from "../tui/logo.ts";
import { welcomeLines } from "../tui/welcome.ts";

const plain = (lines: string[]) => lines.map((l) => plainText(l));
const STEP = /1\. \/setup: pick and install an agent\./;

test("a big window shows the logo, its line, the three steps and the last lines", () => {
  const lines = plain(welcomeLines(100, 30, "score"));
  const art = plain(logoLines("score"));
  const at = lines.findIndex((l) => l.trim() === art[0]?.trim());
  assert.ok(at > 0, "the logo shows, under a top gap");
  // Centred: 35 columns either side of the 30-column logo.
  assert.equal(lines[at]?.indexOf(art[0]?.trim() ?? ""), 35);
  const text = lines.join("\n");
  assert.match(text, /many agents, one room/);
  assert.match(text, STEP);
  assert.match(text, /2\. \/chat <agent>: talk to one agent\. \/new: a room/);
  assert.match(
    text,
    /3\. kapelle demo: try a room, with no login and no cost\./,
  );
  assert.match(text, /ctrl\+o for the menu, \/help for all commands\./);
  assert.match(lines.at(-1) ?? "", /ctrl\+c twice leaves\./);
  assert.ok(lines.length <= 30);
});

test("the k logo has its own line beside it, so it is not drawn twice", () => {
  const text = plain(welcomeLines(100, 30, "k")).join("\n");
  assert.equal(text.match(/one room/g)?.length, 1);
});

test("the logo fits at its exact width and row count, and hides one short", () => {
  const score = plain(welcomeLines(30, 12, "score"));
  assert.match(score[0] ?? "", /[▀▄█]/, "the logo shows at 30x12");
  assert.ok(score.some((l) => l.includes("many agents, one room")));
  for (const [width, rows] of [
    [29, 12],
    [30, 11],
  ] as const) {
    const text = plain(welcomeLines(width, rows, "score")).join("\n");
    assert.doesNotMatch(
      text,
      /many agents, one room|[▀▄█]/,
      `${width}x${rows}`,
    );
    assert.match(text, /1\. \/setup/);
  }
  // `k` is narrower but taller (13 rows against `score`'s 12): its tag
  // line is part of the logo.
  assert.match(plain(welcomeLines(23, 13, "k")).join("\n"), /many agents,/);
  for (const [width, rows] of [
    [22, 13],
    [23, 12],
  ] as const) {
    const text = plain(welcomeLines(width, rows, "k")).join("\n");
    assert.doesNotMatch(text, /many agents,|╗/, `${width}x${rows}`);
  }
});

test("a window too short or too narrow for the logo shows only the steps", () => {
  for (const [width, rows] of [
    [100, 10],
    [28, 30],
  ] as const) {
    const lines = plain(welcomeLines(width, rows, "sunset"));
    const text = lines.join("\n");
    assert.doesNotMatch(text, /█|▀|one room/, `${width}x${rows}`);
    assert.match(text, /1\. \/setup/);
    for (const l of welcomeLines(width, rows, "sunset"))
      assert.ok(visibleWidth(l) <= width, `${width}x${rows}: ${l}`);
  }
});
