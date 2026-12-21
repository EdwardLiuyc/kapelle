/**
 * `chat/tui/logo.ts` — the five sidebar logos (#652), drawn as lines of at
 * most 30 columns: the sidebar's 32 less its `│` border and that space.
 * The welcome screen draws the same lines (`chat/tui/welcome.ts`, #664).
 *
 * Four styles share one word, `KAPELLE`, in three rows of half blocks. Each
 * cell is two pixels: `▀` paints the top pixel as the text colour and the
 * bottom pixel as the background colour. `sunset` and `ocean` fade from left
 * to right over a gray drop shadow; `code` and `score` fade from top to
 * bottom over dim JSON-RPC text or a dim music score. `k` is a big `K` with
 * the name beside it, six rows high. Issue #652's reference script is the
 * source of the look.
 *
 * With `NO_COLOR` there is no colour code: a cell lit in both halves is
 * `█`, the shadow goes, as it would merge with the letters, and the
 * background text is dim. Without truecolor each colour is the nearest of
 * the 256 (`chat/common.ts`). Both are read at each call, so a test can set
 * them.
 */

import type { Logo } from "../../client/tui.ts";
import { bgOf, dim, fgRgb } from "../common.ts";

type Rgb = readonly number[];

const ROWS = [
  "█▄▀ █▀▀█ █▀▀█ █▀▀ █   █   █▀▀",
  "█▀▄ █▄▄█ █▄▄█ █▀▀ █   █   █▀▀",
  "▀ ▀ ▀  ▀ ▀    ▀▀▀ ▀▀▀ ▀▀▀ ▀▀▀",
];
const W = 30;
const SHADOW: Rgb = [68, 68, 78];
const CODE =
  '{"jsonrpc":"2.0","method":"session/prompt","params":{"sessionId":"k1"}}';
const SCORE = [
  "─♪──♩──┼─♫───♪─┼──♬──♩─┼♪──♫──",
  "──♩─♫──┼♪───♬──┼─♩──♪──┼──♫─♩─",
  "♫───♪──┼──♩─♫──┼♬───♪──┼─♩───♪",
];
const K = [
  "██╗  ██╗",
  "██║ ██╔╝",
  "█████╔╝ ",
  "██╔═██╗ ",
  "██║  ██╗",
  "╚═╝  ╚═╝",
];

/** Whether pixel `x, y` of the word is lit; `y` counts half rows. */
const on = (x: number, y: number) => {
  const c = ROWS[y >> 1]?.[x];
  return c === "█" || (c === "▀" && y % 2 === 0) || (c === "▄" && y % 2 === 1);
};
const hex = (h: string): Rgb =>
  [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
const mix = (a: Rgb, b: Rgb, t: number) =>
  a.map((v, i) => Math.round(v + ((b[i] ?? 0) - v) * t));
/** The colour at `t`, 0 to 1, along evenly spaced `stops`. */
const ramp = (stops: string[], t: number) => {
  const s = t * (stops.length - 1);
  const i = Math.min(Math.floor(s), stops.length - 2);
  return mix(hex(stops[i] ?? ""), hex(stops[i + 1] ?? ""), s - i);
};
/** Light at the top, dark at the bottom, over `y` 0 to 5. */
const face = (y: number) => ramp(["#9ee7ff", "#2f6fd6"], y / 5);
const noColour = () => Boolean(process.env.NO_COLOR);
/** Background text: a dim colour, or dim with `NO_COLOR`. */
const faint = (rgb: Rgb, s: string) => (noColour() ? dim(s) : fgRgb(rgb)(s));

/** The word's three rows. `px` gives a pixel's colour or `null`; `empty`
 *  gives the text of a cell with no lit pixel. */
const blocks = (
  px: (x: number, y: number) => Rgb | null,
  empty: (x: number, row: number) => string = () => " ",
) =>
  ROWS.map((_, row) => {
    let line = "";
    for (let x = 0; x < W; x++) {
      const t = px(x, row * 2);
      const b = px(x, row * 2 + 1);
      if (t && b) line += noColour() ? "█" : fgRgb(t)(bgOf(b)("▀"));
      else if (t) line += fgRgb(t)("▀");
      else if (b) line += fgRgb(b)("▄");
      else line += empty(x, row);
    }
    return line;
  });

/** A fade from left to right, with a drop shadow one pixel right and down. */
const gradient = (stops: string[]) =>
  blocks((x, y) => {
    if (on(x, y)) return ramp(stops, x / (W - 1));
    return !noColour() && on(x - 1, y - 1) ? SHADOW : null;
  });
const letters = (x: number, y: number) => (on(x, y) ? face(y) : null);

/** The big `K`, with the name and the tag line beside it. */
const big = () => {
  const side = [
    "",
    "",
    fgRgb(face(0))("kapelle"),
    faint([110, 120, 140], "many agents,"),
    faint([110, 120, 140], "one room"),
    "",
  ];
  return K.map((row, i) => {
    const paint = [...row]
      .map((ch) => (ch === "█" ? fgRgb(face(i))(ch) : fgRgb([70, 90, 140])(ch)))
      .join("");
    return side[i] ? `${paint}   ${side[i]}` : paint;
  });
};

/** The lines of logo `name`. */
export function logoLines(name: Logo): string[] {
  switch (name) {
    case "sunset":
      return gradient(["#ff5f6d", "#ffa35c", "#ffd86f"]);
    case "ocean":
      return gradient(["#00c6ff", "#7b6cff", "#d65cff"]);
    case "code":
      return blocks(letters, (x, row) =>
        faint([45, 70, 100], CODE[(row * 31 + x) % CODE.length] ?? " "),
      );
    case "score":
      return blocks(letters, (x, row) =>
        faint([60, 75, 105], SCORE[row]?.[x] ?? " "),
      );
    case "k":
      return big();
    default: {
      const unknown: never = name;
      return unknown;
    }
  }
}
