import type { ByeCase, RecallCase, YearView } from "./data";
import { fmtInt, fmtPct, shortParty } from "./metrics";

/** Sidebar for a year of recalls or by-elections: totals, then every case by
 *  vote date, each opening its own map. */
export default function YearPanel({ data, partyColor, onOpen, onHover }: {
  data: YearView;
  /** Colour by party id (同意 −1 / 不同意 −2 for recalls). */
  partyColor: (partyId: number, fallback: string) => string;
  onOpen: (slug: string) => void;
  onHover: (slug: string | null) => void;
}) {
  const recall = data.kind === "recall";
  const noun = recall ? "罷免案" : "補選";
  const unit = recall ? "案" : "場";
  const dates = [...new Set(data.cases.map((c) => c.date))].sort().reverse();

  return (
    <aside className="sidebar" aria-label={`${data.year} 年${noun}`}>
      <header className="area-head">
        <div className="eyebrow">{recall ? "罷免案總覽" : "補選總覽"}</div>
        <h2>{data.year} 年{noun}</h2>
      </header>
      <section>
        {data.kind === "recall"
          ? <RecallSummary cases={data.cases} yes={partyColor(-1, "#e8546a")} no={partyColor(-2, "#8470d4")} dates={dates.length} />
          : <ByeSummary cases={data.cases} partyColor={partyColor} />}
        <p className="note">點地圖上的地區或下面的{unit === "案" ? "案子" : "選舉"}，看該{unit}到村里的結果。
          {recall && overlaps(data.cases) ? "範圍相同的案子（如同一縣市的市長與立委）在地圖上會互相蓋住，請從列表點選。" : ""}</p>
      </section>
      {dates.map((d) => {
        const list = data.cases.filter((c) => c.date === d);
        return (
          <section key={d}>
            <h3>{d.replaceAll("-", "/")}・{list.length} {unit}</h3>
            <ul className="recall-list">
              {data.kind === "recall"
                ? (list as RecallCase[]).sort((a, b) => b.agree / (b.valid || 1) - a.agree / (a.valid || 1)).map((c) => (
                    <RecallRow key={c.slug} c={c} yes={partyColor(-1, "#e8546a")} no={partyColor(-2, "#8470d4")}
                               onOpen={onOpen} onHover={onHover} />
                  ))
                : (list as ByeCase[]).map((c) => (
                    <ByeRow key={c.slug} c={c} partyColor={partyColor} onOpen={onOpen} onHover={onHover} />
                  ))}
            </ul>
          </section>
        );
      })}
      <p className="muted small">資料來源：中選會選舉資料庫。</p>
    </aside>
  );
}

/** Cases over the same ground (a city's mayor and its legislator) hide each other on the map. */
const overlaps = (cases: RecallCase[]) => cases.some((a) => cases.some((b) => a !== b && a.county === b.county
  && (a.office.endsWith("長") || b.office.endsWith("長"))));

function RecallSummary({ cases, yes, no, dates }: { cases: RecallCase[]; yes: string; no: string; dates: number }) {
  const passed = cases.filter((c) => c.passed).length;
  const agree = cases.reduce((s, c) => s + c.agree, 0), against = cases.reduce((s, c) => s + c.against, 0);
  const valid = cases.reduce((s, c) => s + c.valid, 0);
  return (
    <>
      <p className="ref-outcome">
        <span className="ref-badge">{cases.length} 案</span>
        {passed ? `通過 ${passed} 案、不通過 ${cases.length - passed} 案` : "全部不通過"}
        {dates > 1 ? `・${dates} 個投票日` : ""}
      </p>
      {cases.length > 1 && (
        <>
          <div className="yn-bar" aria-hidden>
            <span style={{ flexGrow: agree, background: yes }} />
            <span style={{ flexGrow: against, background: no }} />
          </div>
          <p className="muted small contest-sub">
            各案合計：同意 {fmtInt(agree)} 票（{fmtPct(agree / valid)}）・不同意 {fmtInt(against)} 票（{fmtPct(against / valid)}）
          </p>
        </>
      )}
    </>
  );
}

/** Seats won by party in the year's by-elections. */
function ByeSummary({ cases, partyColor }: { cases: ByeCase[]; partyColor: (pid: number, fb: string) => string }) {
  const won = new Map<number, { name: string; color: string; n: number }>();
  for (const c of cases) {
    const w = winnerOf(c);
    const r = won.get(w.party_id) ?? { name: shortParty(w.party_id, w.party), color: partyColor(w.party_id, w.color), n: 0 };
    r.n++;
    won.set(w.party_id, r);
  }
  const rows = [...won.values()].sort((a, b) => b.n - a.n);
  return (
    <>
      <p className="ref-outcome">
        <span className="ref-badge">{cases.length} 場</span>
        {rows.map((r) => `${r.name} ${r.n}`).join("・")}
      </p>
      {cases.length > 1 && (
        <div className="yn-bar" aria-hidden>
          {rows.map((r) => <span key={r.name} style={{ flexGrow: r.n, background: r.color }} />)}
        </div>
      )}
    </>
  );
}

export const winnerOf = (c: ByeCase) => c.candidates.find((x) => x.elected) ?? c.candidates[0];

function RecallRow({ c, yes, no, onOpen, onHover }: {
  c: RecallCase; yes: string; no: string; onOpen: (s: string) => void; onHover: (s: string | null) => void;
}) {
  const share = c.valid ? c.agree / c.valid : 0;
  return (
    <li>
      <button className="recall-row" onClick={() => onOpen(c.slug)}
              onMouseEnter={() => onHover(c.slug)} onMouseLeave={() => onHover(null)}>
        <span className="recall-name">
          <strong>{c.person}</strong>
          <span className="muted"> {c.label.slice(c.person.length).replace(/^（|）$/g, "")}</span>
        </span>
        <span className={`recall-result${c.passed ? " pass" : ""}`}>{c.passed ? "通過" : "不通過"}</span>
        <span className="yn-bar" aria-hidden>
          <span style={{ flexGrow: c.agree, background: yes }} />
          <span style={{ flexGrow: c.against, background: no }} />
        </span>
        <span className="muted small recall-sub">
          同意 {fmtPct(share)}・不同意 {fmtPct(1 - share)}・
          {c.rule === "old"
            ? `投票率 ${fmtPct(c.electors ? c.voted / c.electors : 0)}（舊制門檻 50%）`
            : `同意占選舉人 ${fmtPct(c.electors ? c.agree / c.electors : 0)}（門檻 25%）`}
        </span>
      </button>
    </li>
  );
}

function ByeRow({ c, partyColor, onOpen, onHover }: {
  c: ByeCase; partyColor: (pid: number, fb: string) => string; onOpen: (s: string) => void; onHover: (s: string | null) => void;
}) {
  const w = winnerOf(c);
  const pct = (v: number) => fmtPct(c.valid ? v / c.valid : 0);
  const [a, b] = c.candidates;
  return (
    <li>
      <button className="recall-row" onClick={() => onOpen(c.slug)}
              onMouseEnter={() => onHover(c.slug)} onMouseLeave={() => onHover(null)}>
        <span className="recall-name"><strong>{c.label}</strong></span>
        <span className="recall-result pass-plain">{w.name}</span>
        <span className="yn-bar" aria-hidden>
          {c.candidates.map((x) => <span key={x.name} style={{ flexGrow: x.votes, background: partyColor(x.party_id, x.color) }} />)}
        </span>
        <span className="muted small recall-sub">
          {a.name}（{shortParty(a.party_id, a.party)}）{pct(a.votes)}
          {b ? `・${b.name}（${shortParty(b.party_id, b.party)}）${pct(b.votes)}` : ""}
          ・投票率 {fmtPct(c.electors ? c.voted / c.electors : 0)}
        </span>
      </button>
    </li>
  );
}
