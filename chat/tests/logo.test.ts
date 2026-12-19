/**
 * The sidebar logos — `chat/tui/logo.ts` (#652): each fits the sidebar's 30
 * columns, with or without truecolor, and `NO_COLOR` draws no colour code
 * and no shadow.
 */

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { LOGOS } from "../../client/tui.ts";
import { fg, nearest256 } from "../common.ts";
import { logoLines } from "../tui/logo.ts";

/** Sets the environment for one test, and puts it back after. */
const env = (t: TestContext, vars: Record<string, string | undefined>) => {
  const was = Object.fromEntries(
    Object.keys(vars).map((k) => [k, process.env[k]]),
  );
  const set = (v: Record<string, string | undefined>) => {
    for (const [k, value] of Object.entries(v)) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
  };
  t.after(() => set(was));
  set(vars);
};

const WORD = [
  "█▄▀ █▀▀█ █▀▀█ █▀▀ █   █   █▀▀",
  "█▀▄ █▄▄█ █▄▄█ █▀▀ █   █   █▀▀",
  "▀ ▀ ▀  ▀ ▀    ▀▀▀ ▀▀▀ ▀▀▀ ▀▀▀",
];

test("each logo is 30 columns or fewer, in truecolor and in 256 colours", (t) => {
  for (const COLORTERM of ["truecolor", undefined]) {
    env(t, { NO_COLOR: undefined, COLORTERM });
    for (const name of LOGOS) {
      const lines = logoLines(name);
      assert.equal(lines.length, name === "k" ? 6 : 3, name);
      for (const l of lines) assert.ok(visibleWidth(l) <= 30, `${name}: ${l}`);
    }
  }
});

test("truecolor draws the exact colour; without it, the nearest of the 256", (t) => {
  env(t, { NO_COLOR: undefined, COLORTERM: "truecolor" });
  assert.ok(logoLines("sunset")[0]?.includes("\x1b[38;2;255;95;109m"));
  env(t, { COLORTERM: undefined });
  assert.ok(logoLines("sunset")[0]?.includes("\x1b[38;5;203m"));
  assert.equal(nearest256([0, 0, 0]), 16);
  assert.equal(nearest256([255, 255, 255]), 231);
  assert.equal(nearest256([68, 68, 78]), 238);
  assert.equal(fg(nearest256([255, 0, 0]))("x"), "\x1b[38;5;196mx\x1b[39m");
});

test("NO_COLOR: no colour code, and sunset and ocean have no shadow", (t) => {
  env(t, { NO_COLOR: "1" });
  for (const name of LOGOS) {
    for (const l of logoLines(name)) {
      // Dim (`2`) is no colour; every colour code holds a `3x` or `4x`.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: matching SGR codes
      assert.doesNotMatch(l, /\x1b\[(?:3|4)\d/, `${name}: ${l}`);
    }
  }
  // The 30th column is the shadow's, so it stays as a space.
  const plain = WORD.map((l) => `${l} `);
  assert.deepEqual(logoLines("sunset"), plain);
  assert.deepEqual(logoLines("ocean"), plain);
});
