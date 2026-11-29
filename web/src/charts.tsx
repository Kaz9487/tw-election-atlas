// Sidebar charts: candidate result bars and the population pyramid.
import { useState } from "react";
import type { PopRow } from "./data";
import { AGE_BAND_LABELS, fmtDelta, fmtInt, fmtPct, type Item, type Seats } from "./metrics";

// ---------------------------------------------------------------------------
/** A council's make-up: one stacked bar of seats, then a row per party. */
export function SeatChart({ seats, votes, shares, voteLabel = "得票率" }: {
  seats: Seats;
  /** Party votes and vote shares in the area, aligned with seats.rows (undefined: none). */
  votes?: (number | undefined)[];
  shares?: (number | undefined)[];
  voteLabel?: string;
}) {
  const { total, rows, prevYear, prevTotal } = seats;
  const mayor = seats.kind === "mayor";
  const list = seats.kind === "list";
  const unit = mayor ? seats.unit ?? "縣市" : "席";
  return (
    <div className="seats">
      <div className="seat-bar" role="img"
           aria-label={rows.filter((r) => r.seats).map((r) => `${r.item.name} ${r.seats} ${unit}`).join("、")}>
        {rows.filter((r) => r.seats).map((r) => (
          <div key={r.item.key} className="seat-seg" title={`${r.item.name} ${r.seats} ${unit}`}
               style={{ flexGrow: r.seats, background: r.item.color }} />
        ))}
      </div>
      {prevYear && <p className="muted small seat-compare">右側為與 {prevYear} 年比較的{mayor ? `當選${unit}數` : "席次"}增減（{prevYear} 年共 {prevTotal} {unit}）</p>}
      <ul className="results">
        {rows.map((r, i) => (
          <li key={r.item.key}>
            <div className="results-row">
              <span className="key" style={{ background: r.item.color }} aria-hidden />
              <span className="results-name">{r.item.name}<span className="muted"> {list ? "" : r.nominated ? (mayor ? `${r.nominated} ${unit}參選` : `提名 ${r.nominated}`) : "未提名"}</span></span>
              <span className="results-value">
                {r.seats} {unit}
                {r.prev != null && <span className={`seat-delta${r.seats > r.prev ? " up" : r.seats < r.prev ? " down" : ""}`}
                                         title={`${prevYear} 年 ${r.prev} ${unit}`}>{fmtDelta(r.seats - r.prev)}</span>}
              </span>
            </div>
            <div className="results-sub muted">
              {total ? `占 ${fmtPct(r.seats / total)}` : ""}
              {r.detail && <> · {r.detail}</>}
              {shares?.[i] != null && votes?.[i] != null && <> · {voteLabel} {fmtPct(shares[i]!)}（{fmtInt(votes[i]!)} 票）</>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ResultBars({ items, votes, shares, parentShares, parentLabel, mark = "winner", local }: {
  items: Item[];
  /** "winner": the top line wins (president, mayor); "elected": each line's
   *  own result (councillors); "none": party totals, which win nothing. */
  mark?: "winner" | "elected" | "none";
  votes: number[];
  shares: number[];
  parentShares?: number[];
  parentLabel?: string;
  /** Councillors: the bars are the whole district; this is the part of it shown. */
  local?: { label: string; votes: number[]; shares: number[] };
}) {
  const top = shares.indexOf(Math.max(...shares));
  return (
    <ul className="results">
      {items.map((c, i) => {
        const diff = parentShares ? shares[i] - parentShares[i] : null;
        return (
          <li key={c.key}>
            <div className="results-row">
              <span className="key" style={{ background: c.color }} aria-hidden />
              <span className="results-name">
                {c.name}
                <span className="muted"> {c.sub}</span>
                {mark === "winner" && i === top && <span className="badge">勝出</span>}
                {mark === "elected" && c.elected && <span className="badge">當選</span>}
              </span>
              <span className="results-value">{fmtPct(shares[i])}</span>
            </div>
            <div className="track" role="img" aria-label={`${c.name} ${fmtPct(shares[i])}`}>
              <div className="fill" style={{ width: `${shares[i] * 100}%`, background: c.color }} />
              {parentShares && <div className="ref-tick" style={{ left: `${parentShares[i] * 100}%` }} title={`${parentLabel} ${fmtPct(parentShares[i])}`} />}
            </div>
            <div className="results-sub muted">
              {fmtInt(votes[i])} 票
              {diff != null && <> · 較{parentLabel} {diff >= 0 ? "+" : "−"}{Math.abs(diff * 100).toFixed(1)}</>}
              {local && <> · {local.label} {fmtInt(local.votes[i])} 票（{fmtPct(local.shares[i])}）</>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
const BAR_H = 9, GAP = 2, LABEL_W = 46, W = 340;

export function Pyramid({ pop, parent, parentLabel, votingAge }: {
  pop: PopRow;
  parent?: PopRow;
  parentLabel?: string;
  votingAge: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const total = pop.m.reduce((s, v) => s + v, 0) + pop.f.reduce((s, v) => s + v, 0);
  const ptotal = parent ? parent.m.reduce((s, v) => s + v, 0) + parent.f.reduce((s, v) => s + v, 0) : 0;
  const share = (v: number, t: number) => (t ? v / t : 0);
  const n = pop.m.length;
  let max = 0;
  for (let i = 0; i < n; i++) {
    max = Math.max(max, share(pop.m[i], total), share(pop.f[i], total));
    if (parent) max = Math.max(max, share(parent.m[i], ptotal), share(parent.f[i], ptotal));
  }
  const half = (W - LABEL_W) / 2;
  const x = (s: number) => (max ? (s / max) * (half - 4) : 0);
  const H = n * (BAR_H + GAP);
  const vaBand = Math.ceil(votingAge / 5);
  const rows = Array.from({ length: n }, (_, k) => n - 1 - k); // oldest on top

  const h = hover ?? null;
  return (
    <figure className="pyramid">
      <div className="legend-inline">
        <span><span className="key" style={{ background: "var(--male)" }} />男</span>
        <span><span className="key" style={{ background: "var(--female)" }} />女</span>
        {parent && <span><span className="key outline" />{parentLabel}</span>}
        <span className="muted">淡色：未滿 {votingAge} 歲</span>
      </div>
      <div className="readout" aria-live="polite">
        {h != null ? (
          <>
            <strong>{AGE_BAND_LABELS[h]} 歲</strong>　男 {fmtInt(pop.m[h])}（{fmtPct(share(pop.m[h], total))}）
            · 女 {fmtInt(pop.f[h])}（{fmtPct(share(pop.f[h], total))}）
          </>
        ) : (
          <span className="muted">滑過長條查看各年齡層人數</span>
        )}
      </div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} onMouseLeave={() => setHover(null)} role="img"
           aria-label="人口金字塔：各年齡層男女人口占總人口比例">
        {rows.map((i, k) => {
          const y = k * (BAR_H + GAP);
          const op = i < vaBand ? 0.45 : 1;
          const mw = x(share(pop.m[i], total)), fw = x(share(pop.f[i], total));
          const cxL = half, cxR = half + LABEL_W;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} opacity={h != null && h !== i ? 0.75 : 1}>
              <rect x={0} y={y - GAP / 2} width={W} height={BAR_H + GAP} fill="transparent" />
              <path d={barPath(cxL - mw, y, mw, BAR_H, "left")} style={{ fill: "var(--male)" }} opacity={op} />
              <path d={barPath(cxR, y, fw, BAR_H, "right")} style={{ fill: "var(--female)" }} opacity={op} />
              {parent && (
                <>
                  <rect x={cxL - x(share(parent.m[i], ptotal))} y={y + 0.5} width={x(share(parent.m[i], ptotal))} height={BAR_H - 1}
                        fill="none" stroke="var(--text-muted)" strokeWidth={1} />
                  <rect x={cxR} y={y + 0.5} width={x(share(parent.f[i], ptotal))} height={BAR_H - 1}
                        fill="none" stroke="var(--text-muted)" strokeWidth={1} />
                </>
              )}
              {(i % 2 === 0 || h === i) && (
                <text x={half + LABEL_W / 2} y={y + BAR_H - 1} textAnchor="middle" className="axis-label">
                  {AGE_BAND_LABELS[i]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

/** Horizontal bar with a 4px rounded data end and a square baseline end. */
function barPath(x: number, y: number, w: number, h: number, grow: "left" | "right") {
  if (w <= 0) return "";
  const r = Math.min(4, w, h / 2);
  if (grow === "right") {
    return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
  }
  return `M${x + w},${y}H${x + r}Q${x},${y} ${x},${y + r}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w}Z`;
}
