import { useCallback, useRef, useState } from "react";
import { LOCAL_TYPES, baseCounts, wideArea, basePoints, baseRel, baseSeries, baseStats, fmtInt, fmtPct, type BaseData, type BaseMode, type BasePoint } from "./metrics";

/** Election types in the history, in drawing order (same-day ballots side by side). */
const TYPES = ["president", "legislator", "partylist", "mayor", "council", "township"] as const;
const TYPE_SHORT: Record<string, string> = {
  president: "總統", legislator: "區域立委", partylist: "不分區", mayor: "縣市長", council: "議員", township: "鄉鎮市長",
};
const MODES: [BaseMode, string][] = [["share", "得票率"], ["mob", "催票率"], ["votes", "得票數"]];
const H = 200, PL = 34, PR = 6, PT = 8, PB = 20;

/** 基本盤（政治版圖）: each camp's (or party's) share here across the elections
 *  counted; its mean (洪永泰's 政治版圖), spread, lowest, highest, and gap to
 *  the country in the same elections. */
export default function BaseChart({ base, id, partyColor, onToggleType }: {
  base: BaseData;
  id: string;
  partyColor: (partyId: number, fallback: string) => string;
  onToggleType: (type: string) => void;
}) {
  const [mode, setMode] = useState<BaseMode>("share");
  const [group, setGroup] = useState<"camp" | "party">("camp");
  const [hover, setHover] = useState<string | null>(null);  // an election date
  // Drawn at the container's real width, so text and dots keep their size.
  const [w, setW] = useState(320);
  const ro = useRef<ResizeObserver | null>(null);
  const boxRef = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    ro.current = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.current.observe(el);
  }, []);
  const els = base.index.elections;
  const row = base.rowAt(id);
  const wide = wideArea(id);

  const head = (
    <>
      <div className="cmp-head">
        <h3>基本盤（政治版圖）</h3>
        <div className="seg cmp-mode" role="radiogroup" aria-label="顯示方式">
          {MODES.map(([m, label]) => (
            <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="base-types">
        <div className="seg cmp-mode" role="radiogroup" aria-label="單位">
          {(["camp", "party"] as const).map((g) => (
            <button key={g} role="radio" aria-checked={group === g} className={group === g ? "on" : ""} onClick={() => setGroup(g)}>
              {g === "camp" ? "陣營" : "政黨"}
            </button>
          ))}
        </div>
        <span role="group" aria-label="計入的選舉" className="base-chips">
          {TYPES.filter((t) => els.some((e) => e.type === t)).map((t) => {
            const off = wide && LOCAL_TYPES.has(t);  // counted from a county down
            return (
              <button key={t} aria-pressed={base.types.has(t)} className={base.types.has(t) && !off ? "on" : ""} disabled={off}
                      title={off ? "縣市以下才計入" : undefined} onClick={() => onToggleType(t)}>
                {TYPE_SHORT[t]}
              </button>
            );
          })}
        </span>
      </div>
    </>
  );
  if (!row) return <section>{head}<p className="muted small">載入中…</p></section>;

  // Camps: all three; parties: 3% here at least once in the table, 5% in the chart.
  const all = baseSeries(base.index, group).map((s) => ({ s, color: partyColor(s.partyId, s.color), pts: basePoints(base, id, s) }));
  const table = all.filter((x) => x.pts.length && (group === "camp" || x.pts.some((q) => q.share >= 0.03)));
  const series = group === "camp" ? table : table.filter((x) => x.pts.some((q) => q.share >= 0.05));
  const shown = els.map((_, i) => i).filter((i) => baseCounts(base, id, els[i].type) && row[i] && (row[i] as number[])[0]);
  if (!table.length || !shown.length) return <section>{head}<p className="muted small">勾選的選舉在這裡沒有資料。</p></section>;

  // One column per election day; each series: the mean of that day's ballots
  // counted (dot and line) and their range (bar), e.g. 總統 vs 不分區.
  const val = (q: BasePoint) => q[mode];
  const dates = [...new Set(shown.map((i) => els[i].date))].sort();
  const day = (pts: BasePoint[], d: string) => {
    const xs = pts.filter((q) => els[q.election].date === d);
    if (!xs.length) return null;
    const vs = xs.map(val);
    return { xs, mean: vs.reduce((s, v) => s + v, 0) / vs.length, min: Math.min(...vs), max: Math.max(...vs) };
  };
  const pctMode = mode !== "votes";
  const top = Math.max(...series.flatMap((x) => x.pts.map(val)), pctMode ? 0.1 : 1);
  const step = pctMode ? (top > 0.5 ? 0.2 : 0.1) : niceStep(top / 4);
  const yMax = Math.max(step, Math.ceil(top / step) * step);
  const yOf = (v: number) => PT + (1 - v / yMax) * (H - PT - PB);
  const ticks = Array.from({ length: Math.round(yMax / step) + 1 }, (_, k) => k * step);
  const band = (w - PL - PR) / dates.length;
  const xOf = (d: string) => PL + band * (dates.indexOf(d) + 0.5);
  const gap = Math.min(7, band / (series.length + 2));
  const off = (j: number) => (j - (series.length - 1) / 2) * gap;
  const fmtV = (v: number) => (pctMode ? fmtPct(v) : v >= 10000 ? `${(v / 10000).toFixed(1)}萬` : fmtInt(v));
  const fmtPP = (v: number) => `${(v * 100).toFixed(1)}`;
  const tick = (v: number) => (pctMode ? `${Math.round(v * 100)}%` : v >= 10000 ? `${+(v / 10000).toFixed(1)}萬` : fmtInt(v));
  const name = (i: number) => `${els[i].date.slice(0, 4)} ${TYPE_SHORT[els[i].type]}`;
  const tipLeft = hover != null && xOf(hover) < w / 2;
  const what = mode === "share" ? "得票率" : mode === "mob" ? "催票率" : "得票數";

  return (
    <section>
      {head}
      <div className="base-chart" ref={boxRef}>
        <svg width={w} height={H} role="img" aria-label={`歷屆${what}`} onPointerLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PL} x2={w - PR} y1={yOf(v)} y2={yOf(v)} className="base-grid" />
              <text x={PL - 6} y={yOf(v) + 4} className="base-tick" textAnchor="end">{tick(v)}</text>
            </g>
          ))}
          {hover != null && <rect x={xOf(hover) - band / 2} y={PT} width={band} height={H - PT - PB} className="base-band" />}
          {dates.map((d) => (
            <text key={d} x={xOf(d)} y={H - 5} className={`base-tick${hover === d ? " on" : ""}`} textAnchor="middle">{band < 34 ? `’${d.slice(2, 4)}` : d.slice(0, 4)}</text>
          ))}
          {series.map(({ s, color, pts }, j) => {
            const days = dates.map((d) => [d, day(pts, d)] as const);
            // Line through the day means; dashed across elections not counted.
            let solid = "", dash = "", prev: [number, number, number] | null = null;
            days.forEach(([d, v], k) => {
              if (!v) return;
              const pt: [number, number, number] = [k, xOf(d) + off(j), yOf(v.mean)];
              if (prev) {
                const seg = `M${prev[1].toFixed(1)},${prev[2].toFixed(1)}L${pt[1].toFixed(1)},${pt[2].toFixed(1)}`;
                if (pt[0] === prev[0] + 1) solid += seg; else dash += seg;
              }
              prev = pt;
            });
            return (
              <g key={s.key}>
                <path d={dash} fill="none" stroke={color} strokeWidth={1.5} strokeDasharray="2 4" strokeLinecap="round" opacity={0.45} />
                <path d={solid} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" opacity={0.9} />
                {days.map(([d, v]) => v && (
                  <g key={d}>
                    {v.max > v.min && (
                      <line x1={xOf(d) + off(j)} x2={xOf(d) + off(j)} y1={yOf(v.min)} y2={yOf(v.max)}
                            stroke={color} strokeWidth={3} strokeLinecap="round" opacity={0.35} />
                    )}
                    <circle cx={xOf(d) + off(j)} cy={yOf(v.mean)} r={hover === d ? 4.5 : 3.5} fill={color} className="base-dot" />
                  </g>
                ))}
              </g>
            );
          })}
          {dates.map((d) => (
            <rect key={d} x={xOf(d) - band / 2} y={0} width={band} height={H} fill="transparent" onPointerEnter={() => setHover(d)} />
          ))}
        </svg>
        {hover != null && (
          <div className="base-tip" style={tipLeft ? { left: xOf(hover) + band / 2 + 4 } : { right: w - xOf(hover) + band / 2 + 4 }}>
            <div className="base-tip-title">{hover.slice(0, 4)} 年 {hover.slice(5, 7).replace(/^0/, "")} 月</div>
            {series.map(({ s, color, pts }) => {
              const v = day(pts, hover);
              return v && (
                <div key={s.key} className="base-tip-party">
                  <div className="base-tip-row">
                    <span className="key" style={{ background: color }} />{s.name}
                    <span className="base-tip-val">{fmtV(v.mean)}{v.xs.length > 1 ? "（平均）" : ""}</span>
                  </div>
                  {v.xs.length > 1 && (
                    <div className="base-tip-sub">{v.xs.map((q) => <span key={q.election}>{TYPE_SHORT[els[q.election].type]} {fmtV(val(q))}</span>)}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="base-legend">
        {series.map(({ s, color }) => (
          <span key={s.key}><span className="key" style={{ background: color }} />{s.name}</span>
        ))}
        <span className="muted">點為同日各選舉平均，淡色直條為最低到最高，虛線跨過未計入的選舉</span>
      </div>
      <table className="cmp-table">
        <thead>
          <tr><th /><th>基本盤（平均）</th><th>相對全國</th><th>最低</th><th>最高</th></tr>
        </thead>
        <tbody>
          {table.map(({ s, color, pts }) => {
            const st = baseStats(pts, mode);
            const rel = mode === "votes" ? null : baseRel(base, id, s, mode);
            return (
              <tr key={s.key}>
                <td><span className="key" style={{ background: color }} aria-hidden />{s.name}</td>
                {st ? (
                  <>
                    <td>{fmtV(st.mean)}<span className="cmp-sub">±{pctMode ? fmtPP(st.sd) : fmtV(st.sd)}・{st.n} 場</span></td>
                    <td>{rel == null ? "—" : `${rel >= 0 ? "+" : "−"}${fmtPP(Math.abs(rel))}`}</td>
                    <td>{fmtV(val(st.min))}<span className="cmp-sub">{name(st.min.election)}</span></td>
                    <td>{fmtV(val(st.max))}<span className="cmp-sub">{name(st.max.election)}</span></td>
                  </>
                ) : <td colSpan={4} className="muted">少於兩場</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="note">
        基本盤依洪永泰（1994）「政治版圖」的概念：某地區長期穩定的得票，以勾選選舉的平均{what}表示，± 為標準差（得票波動）。
        {mode === "votes" ? "" : `相對全國為與全國同場選舉${what}之差的平均（百分點）。`}
        陣營依張順全、莊文忠、張正享（2015）：泛藍為國民黨、親民黨、新黨，泛綠為民進黨、台聯，另加時代力量、台灣基進；民眾黨單列。
        催票率為得票數除以選舉人數。陣營或政黨未在這裡幾乎全面提名（有效票 95% 以上）的選舉不計；議員與鄉鎮市長只在縣市以下計入。
      </p>
    </section>
  );
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
