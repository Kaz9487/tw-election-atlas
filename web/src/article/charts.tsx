// Article charts: bars, a dot strip, scatters and small multiples, drawn as SVG at the
// container's measured width (text stays its real size), with hover tooltips.
import { useEffect, useRef, useState, type ReactNode } from "react";

function useWidth<T extends HTMLElement>(fallback = 640) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width || fallback);
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, w] as const;
}

/** A tooltip that follows the pointer inside a chart box. */
function useTip(box: React.RefObject<HTMLDivElement | null>) {
  const [tip, setTip] = useState<{ x: number; y: number; body: ReactNode } | null>(null);
  const show = (e: React.PointerEvent, body: ReactNode) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, body });
  };
  const hide = () => setTip(null);
  const el = tip && (
    <div className="tooltip chart-tip" style={{ left: Math.min(tip.x + 14, (box.current?.clientWidth ?? 400) - 240), top: tip.y + 12 }}>
      {tip.body}
    </div>
  );
  return { show, hide, el };
}

/** A bar from x0 to x1 (either order) with only the far end rounded. */
function barPath(x0: number, x1: number, y: number, h: number, r = 4) {
  const w = Math.abs(x1 - x0);
  if (w < 0.5) return "";
  r = Math.min(r, w, h / 2);
  if (x1 >= x0) {
    return `M${x0},${y}H${x1 - r}Q${x1},${y} ${x1},${y + r}V${y + h - r}Q${x1},${y + h} ${x1 - r},${y + h}H${x0}Z`;
  }
  return `M${x0},${y}H${x1 + r}Q${x1},${y} ${x1},${y + r}V${y + h - r}Q${x1},${y + h} ${x1 + r},${y + h}H${x0}Z`;
}

export interface BarRow {
  key: string;
  label: string;
  /** Second, smaller line under the label. */
  sub?: string;
  value: number;
  color: string;
  /** Text after the bar end (default: the value). */
  text?: string;
  tip?: ReactNode;
  /** Draw lighter (context rows). */
  faint?: boolean;
}

/** Width of a line of text at the page's font, for laying out labels. */
let measureCtx: CanvasRenderingContext2D | null = null;
export function textWidth(str: string, px: number, weight = 400) {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return str.length * px;
  measureCtx.font = `${weight} ${px}px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
  return measureCtx.measureText(str).width;
}

/** Break text into lines no wider than `max`, preferring breaks after ｜、・， (then anywhere). */
function wrapText(str: string, px: number, max: number): string[] {
  const pieces = str.split(/(?<=[｜、・，；])/);
  const lines: string[] = [];
  let line = "";
  for (const p of pieces) {
    if (textWidth(line + p, px) <= max) { line += p; continue; }
    if (line) lines.push(line);
    line = "";
    for (const ch of p) {
      if (textWidth(line + ch, px) > max && line) { lines.push(line); line = ""; }
      line += ch;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Horizontal bars from a zero baseline; negative values go left. Labels sit
 * in a column sized to the longest one; when that would take too much of the
 * width, each label goes on its own line above its bar instead.
 */
export function Bars({ rows, domain, labelWidth = 0, barHeight = 20, gap = 10, ariaLabel, ticks, cutAfter, cutLabel }: {
  rows: BarRow[];
  domain?: [number, number];
  /** Minimum width of the label column. */
  labelWidth?: number;
  barHeight?: number;
  gap?: number;
  ariaLabel: string;
  /** Gridlines at these values, labelled. */
  ticks?: { value: number; label: string }[];
  /** A dashed rule under this many rows (e.g. the last seat). */
  cutAfter?: number;
  cutLabel?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const tip = useTip(ref);
  const lo = Math.min(0, domain?.[0] ?? Math.min(...rows.map((r) => r.value)));
  const hi = Math.max(0, domain?.[1] ?? Math.max(...rows.map((r) => r.value)));
  const narrow = width < 480;
  const textRoom = Math.max(narrow ? 56 : 72, ...rows.map((r) => textWidth(r.text ?? r.value.toLocaleString("zh-TW"), 12) + 12));
  const need = Math.max(labelWidth, ...rows.map((r) => Math.max(textWidth(r.label, 13), r.sub ? textWidth(r.sub, 11) : 0) + 12));
  const stacked = need > width * (narrow ? 0.34 : 0.4);
  const lw = stacked ? 0 : need;
  const left = lw + (lo < 0 ? textRoom : 0), right = width - (hi > 0 ? textRoom : 8);
  const x = (v: number) => left + ((v - lo) / (hi - lo || 1)) * (right - left);
  const top = ticks ? 18 : 4;
  // Row geometry: [row top, bar top, text line count].
  const anySub = rows.some((r) => r.sub);
  const geo: { y0: number; bar: number; lines: number; h: number; sub: string[] }[] = [];
  let yy = top;
  for (const r of rows) {
    if (stacked) {
      const oneLine = !r.sub || textWidth(r.label, 13) + 8 + textWidth(r.sub, 11) <= width;
      const sub = !r.sub || oneLine ? [] : wrapText(r.sub, 11, width);
      const textH = 16 + sub.length * 14;
      const h = textH + 2 + barHeight + gap;
      geo.push({ y0: yy, bar: yy + textH + 2, lines: oneLine ? 1 : 2, h, sub });
      yy += h;
    } else {
      const h = barHeight + gap + (anySub ? 12 : 0);
      geo.push({ y0: yy, bar: yy + (h - barHeight - (r.sub ? 12 : 0)) / 2, lines: 0, h, sub: [] });
      yy += h;
    }
  }
  const height = yy;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        {ticks?.map((t) => (
          <g key={t.value}>
            <line x1={x(t.value)} x2={x(t.value)} y1={top - 4} y2={height} className="grid" />
            <text x={x(t.value)} y={11} className="tick" textAnchor="middle">{t.label}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const g = geo[i];
          const y = g.bar;
          const end = x(r.value);
          const pos = r.value >= 0;
          return (
            <g key={r.key} onPointerMove={(e) => r.tip && tip.show(e, r.tip)} onPointerLeave={tip.hide}
               opacity={r.faint ? 0.55 : 1}>
              <rect x={0} y={g.y0} width={width} height={g.h} fill="transparent" />
              {stacked ? (
                g.lines === 1 ? (
                  <text x={0} y={g.y0 + 8} dy="0.35em" className="bar-label">{r.label}
                    {r.sub && <tspan className="bar-sub" dx={8}>{r.sub}</tspan>}</text>
                ) : (<>
                  <text x={0} y={g.y0 + 8} dy="0.35em" className="bar-label">{r.label}</text>
                  {g.sub.map((l, j) => <text key={j} x={0} y={g.y0 + 23 + j * 14} dy="0.35em" className="bar-sub">{l}</text>)}
                </>)
              ) : (<>
                <text x={0} y={y + barHeight / 2} dy="0.35em" className="bar-label">{r.label}</text>
                {r.sub && <text x={0} y={y + barHeight + 10} dy="0.2em" className="bar-sub">{r.sub}</text>}
              </>)}
              <path d={barPath(x(0), end, y, barHeight)} fill={r.color} />
              <text x={pos ? end + 6 : end - 6} y={y + barHeight / 2} dy="0.35em" textAnchor={pos ? "start" : "end"}
                    className="bar-value">{r.text ?? r.value.toLocaleString("zh-TW")}</text>
            </g>
          );
        })}
        {stacked
          // Labels run across the chart here, so the baseline only marks each bar.
          ? geo.map((g, i) => <line key={i} x1={x(0)} x2={x(0)} y1={g.bar - 3} y2={g.bar + barHeight + 3} className="baseline" />)
          : <line x1={x(0)} x2={x(0)} y1={top - 4} y2={height} className="baseline" />}
        {cutAfter != null && cutAfter < rows.length && (
          <g>
            <line x1={0} x2={width} y1={geo[cutAfter].y0} y2={geo[cutAfter].y0} className="cut" />
            {cutLabel && <text x={width} y={geo[cutAfter].y0 - 4} textAnchor="end" className="cut-label">{cutLabel}</text>}
          </g>
        )}
      </svg>
      {tip.el}
    </div>
  );
}

export interface Dot { key: string; value: number; color: string; tip: ReactNode; selected?: boolean; label?: string }

/** One row of dots on a value axis (beeswarm-stacked so they don't overlap); `label`led dots get a callout. */
export function DotStrip({ dots, domain, ticks, onPick, ariaLabel, zeroLabel, axisLabels, band }: {
  dots: Dot[];
  domain: [number, number];
  ticks: number[];
  onPick?: (key: string) => void;
  ariaLabel: string;
  zeroLabel?: string;
  /** Words under the two ends of the axis. */
  axisLabels?: [string, string];
  /** A shaded range with a label, e.g. "clearly negative". */
  band?: { from: number; to: number; label: string };
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const tip = useTip(ref);
  const pad = 16, r = 5.5;
  const x = (v: number) => pad + ((Math.max(domain[0], Math.min(domain[1], v)) - domain[0]) / (domain[1] - domain[0])) * (width - 2 * pad);
  // Stack dots that would overlap.
  const placed: { d: Dot; cx: number; level: number }[] = [];
  for (const d of [...dots].sort((a, b) => a.value - b.value)) {
    const cx = x(d.value);
    let level = 0;
    while (placed.some((p) => p.level === level && Math.abs(p.cx - cx) < 2 * r + 1.5)) level++;
    placed.push({ d, cx, level });
  }
  const maxLevel = Math.max(0, ...placed.map((p) => p.level));
  // Callouts in up to two rows above the dots.
  const callouts: { cx: number; cy: number; tx: number; row: number; text: string }[] = [];
  for (const p of placed.filter((q) => q.d.label).sort((a, b) => a.cx - b.cx)) {
    const w = textWidth(p.d.label!, 11);
    const tx = Math.max(w / 2, Math.min(width - w / 2, p.cx));
    // The first row where this label clears every label already there.
    let row = 0;
    while (callouts.some((c) => c.row === row && Math.abs(c.tx - tx) < (w + textWidth(c.text, 11)) / 2 + 8)) row++;
    callouts.push({ cx: p.cx, cy: p.level, tx, row, text: p.d.label! });
  }
  const rowsUsed = callouts.length ? Math.max(...callouts.map((c) => c.row)) + 1 : 0;
  const labelBand = rowsUsed ? 6 + rowsUsed * 14 : 0;
  const base = 22 + labelBand + (maxLevel + 1) * (2 * r + 2);
  const height = base + (axisLabels ? 40 : 24);
  const cyOf = (level: number) => base - r - level * (2 * r + 2);
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        {band && (
          <g>
            <rect x={x(band.from)} y={10 + labelBand} width={x(band.to) - x(band.from)} height={base - 6 - labelBand} className="band" />
            <text x={(x(band.from) + x(band.to)) / 2} y={24 + labelBand} textAnchor="middle" className="cut-label">{band.label}</text>
          </g>
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={10 + labelBand} y2={base + 4} className={t === 0 ? "baseline" : "grid"} />
            <text x={x(t)} y={base + 18} className="tick" textAnchor="middle">
              {t === 0 && zeroLabel ? zeroLabel : (t > 0 ? "+" : t < 0 ? "−" : "") + Math.abs(t).toFixed(1)}
            </text>
          </g>
        ))}
        {axisLabels && (<>
          <text x={0} y={base + 34} className="cut-label">← {axisLabels[0]}</text>
          <text x={width} y={base + 34} className="cut-label" textAnchor="end">{axisLabels[1]} →</text>
        </>)}
        {callouts.map((c) => {
          const ty = 10 + c.row * 14;
          return (
            <g key={c.text}>
              <line x1={c.cx} x2={c.cx} y1={ty + 4} y2={cyOf(c.cy) - r - 1} className="leader" />
              <text x={c.tx} y={ty} textAnchor="middle" className="callout">{c.text}</text>
            </g>
          );
        })}
        {placed.map(({ d, cx, level }) => (
          <circle key={d.key} cx={cx} cy={cyOf(level)} r={d.selected ? r + 1.5 : r}
                  fill={d.color} className={`dot${d.selected ? " on" : ""}`}
                  onPointerMove={(e) => tip.show(e, d.tip)} onPointerLeave={tip.hide}
                  onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? "pointer" : undefined }} />
        ))}
      </svg>
      {tip.el}
    </div>
  );
}

/** Ticks spanning [lo, hi] at a round step. */
function niceTicks(lo: number, hi: number, n = 5) {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
const signed = (v: number, d = 1) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d);

/** Points on two numeric axes with a fitted line through them. */
export function Scatter({ points, color, fit, xTitle, yTitle, domain, height = 260, ariaLabel, note }: {
  points: { x: number; y: number; tip?: ReactNode }[];
  color: string;
  /** y = a + b x */
  fit?: { a: number; b: number };
  xTitle: string;
  yTitle: string;
  /** [xmin, xmax, ymin, ymax] */
  domain: [number, number, number, number];
  height?: number;
  ariaLabel: string;
  /** Text in the top-right corner (e.g. the slope). */
  note?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const tip = useTip(ref);
  const [x0, x1, y0, y1] = domain;
  const L = 34, R = width - 10, T = 26, B = height - 36;
  const sx = (v: number) => L + ((v - x0) / (x1 - x0)) * (R - L);
  const sy = (v: number) => B - ((v - y0) / (y1 - y0)) * (B - T);
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        <text x={0} y={10} className="tick">{yTitle}</text>
        {note && <text x={R} y={10} textAnchor="end" className="callout">{note}</text>}
        {niceTicks(y0, y1, 4).map((t) => (
          <g key={t}>
            <line x1={L} x2={R} y1={sy(t)} y2={sy(t)} className={t === 0 ? "baseline" : "grid"} />
            <text x={L - 6} y={sy(t)} dy="0.35em" textAnchor="end" className="tick">{signed(t, 0)}</text>
          </g>
        ))}
        {niceTicks(x0, x1, 4).map((t) => (
          <g key={t}>
            <line x1={sx(t)} x2={sx(t)} y1={T} y2={B} className={t === 0 ? "baseline" : "grid"} />
            <text x={sx(t)} y={B + 16} textAnchor="middle" className="tick">{signed(t, 0)}</text>
          </g>
        ))}
        <text x={(L + R) / 2} y={height - 4} textAnchor="middle" className="tick">{xTitle}</text>
        {points.map((p, i) => (
          <circle key={i} cx={sx(p.x)} cy={sy(p.y)} r={4} fill={color} fillOpacity={0.75} className="pt"
                  onPointerMove={(e) => p.tip && tip.show(e, p.tip)} onPointerLeave={tip.hide} />
        ))}
        {fit && points.length > 1 && (() => {
          // Only across the data, not the whole axis.
          const lo = Math.min(...points.map((p) => p.x)), hi = Math.max(...points.map((p) => p.x));
          return <line x1={sx(lo)} x2={sx(hi)} y1={sy(fit.a + fit.b * lo)} y2={sy(fit.a + fit.b * hi)}
                       stroke="var(--text-primary)" strokeWidth={2} strokeDasharray="6 4" />;
        })()}
      </svg>
      {tip.el}
    </div>
  );
}

/** Horizontal stacked bars on a shared scale, each segment labelled inside when it fits. */
export function StackBars({ rows, ariaLabel, unit = "" }: {
  rows: { key: string; label: string; segments: { key: string; value: number; color: string; ink?: string }[] }[];
  ariaLabel: string;
  unit?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const lw = Math.max(...rows.map((r) => textWidth(r.label, 13))) + 14;
  const total = Math.max(...rows.map((r) => r.segments.reduce((s, x) => s + x.value, 0)));
  const k = (width - lw - 4) / (total || 1);
  const h = 26, gap = 10;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={rows.length * (h + gap)} role="img" aria-label={ariaLabel}>
        {rows.map((r, i) => {
          let x = lw;
          const y = i * (h + gap);
          return (
            <g key={r.key}>
              <text x={0} y={y + h / 2} dy="0.35em" className="bar-label">{r.label}</text>
              {r.segments.map((sg) => {
                const w = sg.value * k, x0 = x;
                x += w;
                return (
                  <g key={sg.key}>
                    <rect x={x0} y={y} width={Math.max(0, w - 2)} height={h} rx={2} fill={sg.color} />
                    {w > 34 && <text x={x0 + (w - 2) / 2} y={y + h / 2} dy="0.35em" textAnchor="middle"
                                     className="seg-label" fill={sg.ink ?? "#fff"}>{sg.value}{unit}</text>}
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Colour keys in a row. */
export function Legend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <ul className="chart-legend">
      {items.map((it) => (
        <li key={it.label}><span className="key" style={{ background: it.color }} aria-hidden />{it.label}</li>
      ))}
    </ul>
  );
}

/** A diverging colour key: stops from low to high with end labels. */
export function RampLegend({ colors, labels, title }: { colors: string[]; labels: string[]; title: string }) {
  return (
    <div className="ramp-legend">
      <div className="ramp-title">{title}</div>
      <div className="ramp-swatches">
        {colors.map((c, i) => <span key={i} style={{ background: c }} />)}
      </div>
      <div className="ramp-labels">{labels.map((l, i) => <span key={i}>{l}</span>)}</div>
    </div>
  );
}

export interface Panel {
  key: string;
  title: string;
  /** Lines of small text under the title. */
  lines: string[];
  /** The person's own votes at each election (null: did not run). */
  own: (number | null)[];
  /** The bar to clear at each election (null: not shown). */
  bar: (number | null)[];
}

/**
 * Small line charts on one shared scale: each panel indexes its values to
 * `base` (own votes at that election = 100), so a flat line means the same
 * vote everywhere. The gap at the last election is marked when own < bar.
 */
export function SmallMultiples({ panels, years, base, ownColor, barColor, gapColor, ariaLabel }: {
  panels: Panel[];
  years: string[];
  /** Index of the election each panel is scaled to. */
  base: number;
  ownColor: string;
  barColor: string;
  gapColor: string;
  ariaLabel: string;
}) {
  const ratios = panels.flatMap((p) => [...p.own, ...p.bar].filter((v): v is number => v != null).map((v) => v / p.own[base]!));
  const lo = Math.min(0.9, ...ratios) - 0.04, hi = Math.max(1.1, ...ratios) + 0.04;
  return (
    <div className="multiples" role="group" aria-label={ariaLabel}>
      {panels.map((p) => <MiniPanel key={p.key} p={p} years={years} base={base} lo={lo} hi={hi}
                                    ownColor={ownColor} barColor={barColor} gapColor={gapColor} />)}
    </div>
  );
}

function MiniPanel({ p, years, base, lo, hi, ownColor, barColor, gapColor }: {
  p: Panel; years: string[]; base: number; lo: number; hi: number; ownColor: string; barColor: string; gapColor: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(200);
  const narrow = width < 200;
  const H = narrow ? 100 : 118, L = narrow ? 10 : 14, R = width - 54, T = 6, B = H - 18;
  const k = p.own[base]!;
  const sx = (i: number) => L + (i / (years.length - 1)) * (R - L);
  const sy = (v: number) => B - ((v / k - lo) / (hi - lo)) * (B - T);
  // Line segments only between consecutive elections with a value.
  const path = (vs: (number | null)[]) => vs.map((v, i) => (v == null ? "" : `${i && vs[i - 1] != null ? "L" : "M"}${sx(i)},${sy(v)}`)).join("");
  const last = years.length - 1;
  const own = p.own[last], bar = p.bar[last];
  const gap = own != null && bar != null && own < bar ? bar - own : 0;
  return (
    <div className="mini">
      <div className="mini-title">{p.title}</div>
      <div ref={ref} className="chart">
        <svg width={width} height={H} role="img"
             aria-label={`${p.title}：自己得票 ${p.own.map((v) => v ?? "未參選").join("、")}；門檻 ${p.bar.filter((v) => v != null).join("、")}`}>
          <line x1={L} x2={R} y1={sy(k)} y2={sy(k)} className="grid" />
          {years.map((y, i) => <text key={y} x={sx(i)} y={H - 3} textAnchor="middle" className="tick">{narrow ? `’${y.slice(-2)}` : y}</text>)}
          <path d={path(p.bar)} fill="none" stroke={barColor} strokeWidth={2} strokeDasharray="5 3" />
          <path d={path(p.own)} fill="none" stroke={ownColor} strokeWidth={2} strokeLinejoin="round" />
          {p.bar.map((v, i) => v != null && <circle key={i} cx={sx(i)} cy={sy(v)} r={2.5} fill="var(--page)" stroke={barColor} strokeWidth={1.5} />)}
          {p.own.map((v, i) => v != null && <circle key={i} cx={sx(i)} cy={sy(v)} r={3} fill={ownColor} />)}
          {gap > 0 && (<>
            <line x1={sx(last) + 6} x2={sx(last) + 6} y1={sy(bar!)} y2={sy(own!)} stroke={gapColor} strokeWidth={2} />
            <text x={sx(last) + 10} y={(sy(bar!) + sy(own!)) / 2} dy="0.35em" className="mini-gap">差 {Math.round(gap).toLocaleString("zh-TW")}</text>
          </>)}
        </svg>
      </div>
      {p.lines.map((l, i) => <div key={i} className="mini-line">{l}</div>)}
    </div>
  );
}

export interface RangeRow {
  key: string;
  label: string;
  /** Two estimates of the same quantity, drawn as a hollow and a filled dot joined by a line. */
  a: number;
  b: number;
  color: string;
}

/** One row per item: two estimates on a 0–100% axis; values past the ends sit on the edge. */
export function RangeRows({ rows, ariaLabel }: { rows: RangeRow[]; ariaLabel: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const narrow = width < 480;
  const lw = narrow ? 0 : Math.max(...rows.map((r) => textWidth(r.label, 13))) + 14;
  const left = lw + 14, right = width - 18;
  const x = (v: number) => left + Math.max(0, Math.min(1, v)) * (right - left);
  const rowH = narrow ? 40 : 26, top = 22;
  const height = top + rows.length * rowH + 4;
  return (
    <div ref={ref} className="chart">
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={top - 6} y2={height} className={t === 0.5 ? "baseline" : "grid"} />
            <text x={x(t)} y={11} textAnchor="middle" className="tick">{Math.round(t * 100)}%</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y0 = top + i * rowH, cy = narrow ? y0 + 26 : y0 + rowH / 2;
          const xa = x(r.a), xb = x(r.b);
          return (
            <g key={r.key}>
              <text x={0} y={narrow ? y0 + 9 : cy} dy="0.35em" className="bar-label">{r.label}</text>
              <line x1={Math.min(xa, xb)} x2={Math.max(xa, xb)} y1={cy} y2={cy} stroke={r.color} strokeWidth={3} strokeLinecap="round" />
              <circle cx={xa} cy={cy} r={5} fill="var(--page)" stroke={r.color} strokeWidth={2} />
              <circle cx={xb} cy={cy} r={5} fill={r.color} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
