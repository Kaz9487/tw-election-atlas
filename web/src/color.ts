// Small colour helpers: hex <-> OKLab interpolation for perceptually even ramps.
export type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
}

export function rgbToHex([r, g, b]: RGB): string {
  return "#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
}

const toLin = (c: number) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLin = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToOklab([r, g, b]: RGB): RGB {
  const lr = toLin(r), lg = toLin(g), lb = toLin(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb([L, a, b]: RGB): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLin(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** Interpolate two hex colours in OKLab; t in [0,1]. */
export function mix(a: string, b: string, t: number): RGB {
  const A = rgbToOklab(hexToRgb(a)), B = rgbToOklab(hexToRgb(b));
  return oklabToRgb([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]);
}

/**
 * Light-to-deep steps of one hue: keeps the colour's hue, sets each step's
 * OKLab lightness to `lightness[k]` and its chroma to base chroma × `chroma[k]`
 * (reduced further only if needed to stay inside sRGB). Unlike mixing with
 * white, the light steps keep their hue instead of turning grey.
 */
export function lightnessRamp(hex: string, lightness: number[], chroma: number[]): string[] {
  const [, a, b] = rgbToOklab(hexToRgb(hex));
  const C = Math.hypot(a, b), H = Math.atan2(b, a);
  return lightness.map((L, k) => {
    for (let c = C * (chroma[k] ?? 1); c > 0; c -= 0.002) {
      const rgb = oklabToRgb([L, c * Math.cos(H), c * Math.sin(H)]);
      if (rgb.every((v) => v >= -0.5 && v <= 255.5)) return rgbToHex(rgb);
    }
    return rgbToHex(oklabToRgb([L, 0, 0]));
  });
}

/** n-step ramp from `low` to `high` (inclusive). */
export function ramp(low: string, high: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => rgbToHex(mix(low, high, n === 1 ? 1 : i / (n - 1))));
}
