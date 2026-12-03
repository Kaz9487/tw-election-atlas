// Export a deck.gl map as a PNG figure: the map redrawn at a chosen pixel
// ratio and cropped to what is drawn, with a title, legend and source line
// laid out around it in the page's colours. Nothing from the UI (buttons,
// tooltips, breadcrumb) ends up in the image.
import type { Deck } from "@deck.gl/core";

export interface LegendSpec {
  description?: string;
  /** Discrete keys: one row per series; labels under the swatches (or beside, for `inline`). */
  rows?: { label?: string; swatches: { color: string; label?: string }[]; inline?: boolean }[];
  /** Continuous keys: evenly spaced colour stops per row, shared tick labels. */
  gradients?: { label?: string; colors: string[] }[];
  ticks?: string[];
}

export interface ExportOptions {
  deck: Deck;
  title: string;
  subtitle?: string;
  legend?: LegendSpec | null;
  source: string;
  /** Width of the PNG in pixels; the map is redrawn sharp enough to fill it. */
  width: number;
  /** Crop to the drawn areas (drops empty margins). */
  crop?: boolean;
}

/** Colours from a CSS gradient string ("linear-gradient(to right, #a, #b)"). */
export function gradientColors(css: string): string[] {
  return css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? [];
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
/** Largest canvas side we ask WebGL for (drawing buffers above this get clamped on some GPUs). */
const MAX_SIDE = 8192;

interface Box { x0: number; y0: number; x1: number; y1: number }

/** Draw the map at pixel ratio `ratio` and copy it into a 2D canvas; also returns the drawn pixels' bounds. */
function drawAt(deck: Deck, ratio: number): { canvas: HTMLCanvasElement; box: Box | null } {
  // luma.gl resizes the drawing buffer at the next draw, so set the ratio,
  // draw, and copy in the same task (the WebGL buffer is only valid until the
  // browser composites).
  deck.setProps({ useDevicePixels: ratio });
  deck.redraw("export");
  const gl = deck.getCanvas();
  if (!gl) throw new Error("map canvas not ready");
  const canvas = document.createElement("canvas");
  canvas.width = gl.width;
  canvas.height = gl.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(gl, 0, 0);
  // Bounding box of the pixels that were drawn (the map ground is transparent).
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return { canvas, box: x1 < 0 ? null : { x0, y0, x1, y1 } };
}

/**
 * The map as it is on screen, redrawn so that its drawn part (or the whole
 * view, without `crop`) is about `maxW` x `maxH` pixels, then cropped.
 */
async function grabMap(deck: Deck, maxW: number, maxH: number, crop: boolean): Promise<HTMLCanvasElement> {
  const prev = deck.props.useDevicePixels;
  // Let React apply pending layer changes (e.g. a cleared hover highlight).
  await nextFrame();
  try {
    // Pass 1 at 1x: where the map is, in CSS pixels.
    const first = drawAt(deck, 1);
    const cssW = first.canvas.width, cssH = first.canvas.height;
    const b = crop && first.box ? first.box : { x0: 0, y0: 0, x1: cssW - 1, y1: cssH - 1 };
    const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
    const ratio = Math.max(1, Math.min(maxW / bw, maxH / bh, MAX_SIDE / cssW, MAX_SIDE / cssH));
    // Pass 2 at the ratio that fills the figure.
    const { canvas: src, box } = drawAt(deck, ratio);
    const r = src.width / cssW;
    let x0 = 0, y0 = 0, x1 = src.width - 1, y1 = src.height - 1;
    if (crop && box) {
      const m = Math.round(6 * r);
      x0 = Math.max(0, box.x0 - m); y0 = Math.max(0, box.y0 - m);
      x1 = Math.min(src.width - 1, box.x1 + m); y1 = Math.min(src.height - 1, box.y1 + m);
    }
    const out = document.createElement("canvas");
    out.width = x1 - x0 + 1;
    out.height = y1 - y0 + 1;
    out.getContext("2d")!.drawImage(src, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  } finally {
    deck.setProps({ useDevicePixels: prev ?? true });
    deck.redraw("export-done");
  }
}

/** Break text into lines no wider than `max` (CJK can break anywhere; keep Latin words whole). */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const tokens = text.match(/[A-Za-z0-9.,%+\-−–:/()（）]+|\s+|./gu) ?? [];
  const lines: string[] = [];
  let line = "";
  for (const t of tokens) {
    const next = line + t;
    if (ctx.measureText(next).width > max && line.trim()) {
      lines.push(line.trimEnd());
      line = t.trimStart();
    } else line = next;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function cssVar(name: string, fallback: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Render the figure; returns a PNG blob. */
export async function renderMapImage(o: ExportOptions): Promise<Blob> {
  // Layout in "points" of a 640-wide page, scaled up to the requested width.
  const W = o.width;
  const s = W / 640;
  const pad = 24 * s;
  const inner = W - 2 * pad;
  const map = await grabMap(o.deck, inner, inner * 1.2, o.crop ?? true);
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const C = {
    bg: cssVar("--surface-1", "#ffffff"),
    text: cssVar("--text-primary", "#111111"),
    sub: cssVar("--text-secondary", "#555555"),
    muted: cssVar("--text-muted", "#888888"),
    rule: cssVar("--grid", "#e0e0e0"),
  };
  // A map that cannot fill the width (drawing-buffer limit) is centred.
  const mapW = Math.min(map.width, inner);
  const mapH = map.height * (mapW / map.width);

  // Measure on a scratch context, then draw in two passes (layout, paint).
  const scratch = document.createElement("canvas").getContext("2d")!;
  const setFont = (ctx: CanvasRenderingContext2D, px: number, weight = 400) => { ctx.font = `${weight} ${px * s}px ${font}`; };

  type Op = (ctx: CanvasRenderingContext2D) => void;
  const ops: Op[] = [];
  let y = pad;

  const text = (str: string, px: number, color: string, weight = 400, lineH = 1.45) => {
    setFont(scratch, px, weight);
    for (const line of wrap(scratch, str, inner)) {
      const yy = y;
      ops.push((ctx) => { setFont(ctx, px, weight); ctx.fillStyle = color; ctx.textBaseline = "top"; ctx.fillText(line, pad, yy); });
      y += px * lineH * s;
    }
  };

  text(o.title, 20, C.text, 700, 1.35);
  if (o.subtitle) { y += 2 * s; text(o.subtitle, 13, C.sub); }
  y += 12 * s;

  const mapY = y, mapX = pad + (inner - mapW) / 2;
  ops.push((ctx) => { ctx.imageSmoothingQuality = "high"; ctx.drawImage(map, mapX, mapY, mapW, mapH); });
  y += mapH + 14 * s;

  const lg = o.legend;
  if (lg) {
    if (lg.description) { text(lg.description, 12, C.muted); y += 4 * s; }
    const rowLabelW = (lg.rows?.some((r) => r.label) || lg.gradients?.some((g) => g.label)) ? 44 * s : 0;
    const keyW = Math.min(inner - rowLabelW, 440 * s);
    for (const [ri, row] of (lg.rows ?? []).entries()) {
      const yy = y;
      if (row.inline) {
        // Swatch + label pairs flowing left to right.
        setFont(scratch, 12);
        let x = pad, lineY = yy;
        const items = row.swatches.map((sw) => ({ ...sw, w: 14 * s + scratch.measureText(sw.label ?? "").width + 16 * s }));
        for (const it of items) {
          if (x + it.w > pad + inner && x > pad) { x = pad; lineY += 20 * s; }
          const xx = x, ly = lineY;
          ops.push((ctx) => {
            ctx.fillStyle = it.color; ctx.fillRect(xx, ly + 3 * s, 10 * s, 10 * s);
            setFont(ctx, 12); ctx.fillStyle = C.sub; ctx.textBaseline = "top"; ctx.fillText(it.label ?? "", xx + 14 * s, ly + 1 * s);
          });
          x += it.w;
        }
        y = lineY + 22 * s;
        continue;
      }
      const n = row.swatches.length;
      const cellW = Math.min(keyW / n, 46 * s);
      const showLabels = !lg.rows!.some((r) => r.label) || ri === lg.rows!.length - 1;
      ops.push((ctx) => {
        if (row.label) { setFont(ctx, 11); ctx.fillStyle = C.sub; ctx.textBaseline = "top"; ctx.fillText(row.label, pad, yy); }
        row.swatches.forEach((sw, i) => {
          const x = pad + rowLabelW + i * cellW;
          ctx.fillStyle = sw.color;
          ctx.fillRect(x, yy, cellW - 1 * s, 10 * s);
          if (showLabels && sw.label) {
            setFont(ctx, 10); ctx.fillStyle = C.muted; ctx.textAlign = "center"; ctx.textBaseline = "top";
            ctx.fillText(sw.label, x + cellW / 2, yy + 12 * s); ctx.textAlign = "left";
          }
        });
      });
      y += (showLabels ? 28 : 13) * s;
    }
    for (const g of lg.gradients ?? []) {
      const yy = y;
      ops.push((ctx) => {
        if (g.label) { setFont(ctx, 11); ctx.fillStyle = C.sub; ctx.textBaseline = "top"; ctx.fillText(g.label, pad, yy); }
        const x0 = pad + rowLabelW;
        const grad = ctx.createLinearGradient(x0, 0, x0 + keyW, 0);
        g.colors.forEach((c, i) => grad.addColorStop(g.colors.length === 1 ? 0 : i / (g.colors.length - 1), c));
        ctx.fillStyle = grad;
        ctx.fillRect(x0, yy, keyW, 10 * s);
      });
      y += 13 * s;
    }
    if (lg.ticks?.length) {
      const yy = y, x0 = pad + rowLabelW, ticks = lg.ticks;
      ops.push((ctx) => {
        setFont(ctx, 10); ctx.fillStyle = C.muted; ctx.textBaseline = "top";
        ticks.forEach((t, i) => {
          ctx.textAlign = i === 0 ? "left" : i === ticks.length - 1 ? "right" : "center";
          ctx.fillText(t, x0 + (keyW * i) / Math.max(1, ticks.length - 1), yy);
        });
        ctx.textAlign = "left";
      });
      y += 16 * s;
    }
    y += 6 * s;
  }

  // Footer: a hairline, the source on the left, the site name on the right.
  const ruleY = y;
  ops.push((ctx) => { ctx.fillStyle = C.rule; ctx.fillRect(pad, ruleY, inner, Math.max(1, s)); });
  y += 8 * s;
  setFont(scratch, 11);
  const site = "台灣選舉地圖";
  const siteW = scratch.measureText(site).width;
  const srcLines = wrap(scratch, o.source, inner - siteW - 16 * s);
  const footY = y;
  ops.push((ctx) => {
    setFont(ctx, 11); ctx.textBaseline = "top";
    ctx.fillStyle = C.muted;
    srcLines.forEach((l, i) => ctx.fillText(l, pad, footY + i * 16 * s));
    setFont(ctx, 11, 600); ctx.fillStyle = C.sub; ctx.textAlign = "right";
    ctx.fillText(site, pad + inner, footY); ctx.textAlign = "left";
  });
  y += srcLines.length * 16 * s + pad - 6 * s;

  const out = document.createElement("canvas");
  out.width = Math.ceil(W);
  out.height = Math.ceil(y);
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, out.width, out.height);
  for (const op of ops) op(ctx);
  return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"));
}

/** Save a blob as a file. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A file name from a title: keeps CJK, drops characters file systems dislike. */
export function fileName(title: string, ext = "png") {
  return `${title.replace(/\s*→\s*/g, "-").replace(/[\\/:*?"<>|\s]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 80) || "map"}.${ext}`;
}
