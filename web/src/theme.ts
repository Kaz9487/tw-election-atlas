// Two map styles, switchable in the top bar. Party colours are taken from the
// reference maps themselves:
//  light — Wikipedia's Taiwan election maps (e.g. "ROC 2024 Presidential
//          Election Township level.svg"): 9 discrete steps of the winner's
//          vote share, hairline near-white borders on a white ground.
//  dark  — 公視 (PTS) election graphics: a continuous pale-to-full ramp for
//          vote share 0–60%, sampled from their legend, on #1b1b1b.
import type { RGB } from "./color";

export type ThemeName = "light" | "dark";

/** How a party's vote share maps to its ramp. */
export type ShareScale =
  | { kind: "steps"; breaks: number[]; labels: string[] }      // ramp has breaks.length + 1 colours
  | { kind: "continuous"; min: number; max: number; ticks: number[] }; // ramp = evenly spaced gradient stops

export interface Theme {
  name: ThemeName;
  /** Solid colour per CEC party id (bars, keys). */
  partyColors: Record<number, string>;
  /** Pale → deep ramp per CEC party id, used for winner and vote-share maps. */
  partyRamps: Record<number, string[]>;
  shareScale: ShareScale;
  /** Sequential ramps for non-party metrics: OKLab lightness / chroma, from → to. */
  seqL: [number, number];
  seqC: [number, number];
  /** Diverging maps, each side from the step next to the middle to the far
   *  end: OKLab lightness / chroma. Even the first step keeps its hue, so a
   *  small gain and a small loss never both look grey. */
  divL: [number, number];
  divC: [number, number];
  ageHue: string;
  turnoutHue: string;
  divLow: string;   // sex ratio < 100 (more women)
  divMid: string;
  divHigh: string;  // sex ratio > 100 (more men)
  border: RGB;
  borderWidth: number;
  /** Boundaries of the level above the display unit (e.g. county lines over
   *  towns): a wider gap in the ground colour rather than a dark rule. */
  majorLine: RGB;
  majorWidth: number;
  /** Outline of the selected / hovered area. */
  selectedLine: RGB;
  selectedWidth: number;
  contextFill: RGB;
  contextLine: RGB;
  noData: RGB;
}

export const THEMES: Record<ThemeName, Theme> = {
  light: {
    name: "light",
    // -1 / -2: referendums' 同意 / 不同意, rose red / lavender as in 公視's referendum maps.
    partyColors: { 16: "#7eb818", 1: "#2495cd", 350: "#23adad", 90: "#f0831e", 999: "#9a9a9a", 74: "#9b59d0", [-1]: "#e8546a", [-2]: "#8470d4" },
    partyRamps: {
      16: ["#f1ffc7", "#e7ffa1", "#d4f387", "#bee76d", "#a9db53", "#94cf39", "#8fc31f", "#7eb818", "#6b9e12"],
      1: ["#cdebfa", "#acdef6", "#92d3f2", "#7bc8ed", "#62bce9", "#48b2e5", "#2ea7e0", "#2495cd", "#1b84b8"],
      350: ["#c8f4f4", "#a4ecec", "#89e7e7", "#6ee2e2", "#53dddd", "#39d7d7", "#28c8c8", "#23adad", "#1f9696"],
      90: ["#ffeedd", "#ffe0c2", "#fdd0a2", "#fdbf83", "#fdae6b", "#fd9a4b", "#f6862f", "#f0831e", "#d96c0b"],
      999: ["#f3f3f3", "#e8e8e8", "#dcdcdc", "#cfcfcf", "#c2c2c2", "#b4b4b4", "#a6a6a6", "#979797", "#878787"],
      [-1]: ["#fdecef", "#fbd6dc", "#f8bcc6", "#f5a1ae", "#f28696", "#ee6c7f", "#e8546a", "#d93f57", "#bd2f47"],
      [-2]: ["#f1eefb", "#e2dcf7", "#cfc5f1", "#bbaeeb", "#a898e5", "#9683de", "#8470d4", "#7360c4", "#5e4dab"],
    },
    shareScale: {
      kind: "steps",
      breaks: [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65],
      labels: ["<30", "30", "35", "40", "45", "50", "55", "60", "65+"],
    },
    seqL: [0.95, 0.5],
    seqC: [0.3, 1],
    divL: [0.78, 0.42],
    divC: [0.75, 1],
    ageHue: "#6250d6",
    turnoutHue: "#c98500",
    divLow: "#eb6834",
    divMid: "#eeeeee",
    divHigh: "#6250d6",
    border: [250, 250, 250],
    borderWidth: 0.6,
    majorLine: [255, 255, 255],
    majorWidth: 1.6,
    selectedLine: [90, 90, 90],
    selectedWidth: 1.2,
    contextFill: [238, 238, 238],
    contextLine: [255, 255, 255],
    noData: [221, 221, 221],
  },
  dark: {
    name: "dark",
    partyColors: { 16: "#109437", 1: "#2066f6", 350: "#0cb3b6", 90: "#ff6310", 999: "#a0a0a0", 74: "#b07cf0", [-1]: "#ee5a6e", [-2]: "#9884e0" },
    partyRamps: {
      16: ["#e1f1ca", "#cde8bf", "#9cd29b", "#6fbf7c", "#3fa557", "#109437"],
      1: ["#ddeaff", "#cddfff", "#a3c0f9", "#77a4fb", "#4983f7", "#2066f6"],
      350: ["#d8ffff", "#ccf6fa", "#9ae5ea", "#6ed7da", "#3bc4ca", "#0cb3b6"],
      90: ["#ffeedd", "#ffdcbc", "#ffbd85", "#ff9e55", "#ff8030", "#ff6310"],
      999: ["#f0f0f0", "#dcdcdc", "#c4c4c4", "#adadad", "#969696", "#808080"],
      [-1]: ["#fde9ec", "#fbd0d7", "#f6a8b4", "#f28396", "#ef6c80", "#ee5a6e"],
      [-2]: ["#efebfc", "#dcd4f8", "#c3b6f1", "#ae9eea", "#a08de4", "#9884e0"],
    },
    shareScale: { kind: "continuous", min: 0, max: 0.6, ticks: [0, 0.2, 0.4, 0.6] },
    seqL: [0.9, 0.5],
    seqC: [0.35, 1],
    // On the dark ground a bigger change is brighter (it rises out of the grey),
    // up to about the party colours' own lightness: any lighter turns pastel.
    divL: [0.45, 0.72],
    divC: [0.4, 1],
    ageHue: "#9085e9",
    turnoutHue: "#c98500",
    divLow: "#d95926",
    divMid: "#4a4a4a",
    divHigh: "#9085e9",
    border: [27, 27, 27],
    borderWidth: 1,
    majorLine: [27, 27, 27],
    majorWidth: 1.6,
    selectedLine: [200, 200, 200],
    selectedWidth: 1.2,
    contextFill: [44, 44, 44],
    contextLine: [27, 27, 27],
    noData: [70, 70, 70],
  },
};

const KEY = "tw-election-theme";

export function initialTheme(): ThemeName {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
  return saved === "dark" || saved === "light" ? saved : "light";
}

export function saveTheme(t: ThemeName) {
  try { localStorage.setItem(KEY, t); } catch { /* private mode */ }
}
