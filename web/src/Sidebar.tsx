import { useMemo, useState } from "react";
import { LEVEL_LABEL, isYesNo, type Area, type ElectionMeta, type ElectionRow, type PopRow } from "./data";
import { Pyramid, ResultBars, SeatChart } from "./charts";
import BaseChart from "./BaseChart";
import { electionStats, fmtInt, fmtPct, fmtPP, popStats, type BaseData, type Contest, type Item } from "./metrics";

interface Props {
  area: Area;
  parent: Area | null;
  meta: ElectionMeta;
  contest: Contest;
  /** Heading for the results: the election, or e.g. 「臺北市長」 in a local one. */
  contestTitle: string;
  /** Councillors: what the district is (seats, townships). */
  contestSub?: string;
  results: Map<string, ElectionRow>;
  pop: Map<string, PopRow>;
  children: Area[];
  childrenLoading: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  /** The election compared with: shares here in both, and both turnouts. */
  compare?: { name: string;
              rows: { name: string; color: string; now: number | null; then: number | null; nowVotes: number | null; thenVotes: number | null;
                      nowMob: number | null; thenMob: number | null }[];
              turnout: readonly [number | null, number | null] | null;
              voted: readonly [number, number] | null;
              /** Population at both dates (null for the same month). */
              pop: { month: string; total: number[]; share65: number[]; share2039: number[]; medianAge: number[]; sexRatio: number[] } | null };
  /** 基本盤: party history here across elections. */
  base?: BaseData;
  partyColor?: (partyId: number, fallback: string) => string;
  onToggleBaseType?: (type: string) => void;
}

/** A referendum's or recall's question, outcome (for the whole vote) and how
 *  far 同意 got towards the threshold here. */
function Referendum({ meta, r, national }: { meta: ElectionMeta; r: ElectionRow; national: boolean }) {
  const half = meta.rule === "half";
  const who = half || meta.kind === "recall" ? "選舉人" : "投票權人";
  const agree = r.votes[0], share = r.electors ? agree / r.electors : 0;
  if (meta.rule === "old") {
    // Recalls before the 2016 amendment: half the electorate had to vote, and
    // 同意 had to be over half the valid votes.
    return (
      <>
        {national && (
          <p className="ref-outcome">
            <span className={`ref-badge ${meta.passed ? "pass" : "fail"}`}>{meta.passed ? "通過" : "不通過"}</span>
            {`舊制：投票人數須達選舉人總數二分之一（${fmtInt(meta.threshold ?? 0)} 人），且同意票多於有效票半數`}
          </p>
        )}
        <p className="muted small contest-sub">
          投票率 {fmtPct(r.electors ? r.voted / r.electors : 0)}（門檻 50%）・同意票占有效票 {fmtPct(r.valid ? agree / r.valid : 0)}（須過半）
        </p>
      </>
    );
  }
  return (
    <>
      {meta.question && <p className="ref-question">{meta.question}</p>}
      {national && (
        <p className="ref-outcome">
          <span className={`ref-badge ${meta.passed ? "pass" : "fail"}`}>{meta.passed ? "通過" : "不通過"}</span>
          {half
            ? `同意票須超過${who}總額半數（${fmtInt(meta.threshold ?? 0)} 票）`
            : `同意票須多於不同意票，且達${who}總額四分之一（${fmtInt(meta.threshold ?? 0)} 票）`}
        </p>
      )}
      <p className="muted small contest-sub">同意票占{who} {fmtPct(share)}（門檻 {half ? "50%" : "25%"}）</p>
    </>
  );
}

type SortKey = "name" | "turnout" | "share65" | `c${number}`;

export default function Sidebar({ area, parent, meta, contest, contestTitle, contestSub, results, pop, children, childrenLoading, onSelect, onHover, compare, base, partyColor, onToggleBaseType }: Props) {
  const r = results.get(area.id);
  const p = pop.get(area.id);
  // Compare with the parent only inside the same contest (a county's mayoral
  // race isn't comparable with its region's party totals); a councillor
  // district's township or village compares with the whole district.
  const district = contest.districtOf(area.id);
  const sameContest = !!parent && (!contest.local || contest.inContest(parent.id));
  const compareId = district ? `D${district.key}` : parent && sameContest ? parent.id : undefined;
  const compareName = district ? "全選區" : parent?.name;
  const prRow = compareId && compareId !== area.id ? results.get(compareId) : undefined;
  // No comparison with a parent that holds the same votes (a by-election's
  // county above its district).
  const pr = prRow && !(r && !district && prRow.voted === r.voted && prRow.electors === r.electors) ? prRow : undefined;
  const pp0 = parent ? pop.get(parent.id) : undefined;
  // (A by-election's region holds the same townships as its county.)
  const pp = pp0 && !(p && pp0.households === p.households && pp0.m[0] === p.m[0]) ? pp0 : undefined;
  // Local contests can have many candidates: list them by votes (president
  // keeps ballot order).
  const items = useMemo(() => {
    const its = contest.itemsFor(area.id);
    if (!contest.local || !r) return its;
    const v = electionStats(r, its).votes;
    return its.map((it, i) => [it, v[i]] as const).sort((a, b) => b[1] - a[1]).map(([it]) => it);
  }, [contest, area.id, r]);
  const es = r ? electionStats(r, items) : null;
  // The table keeps to the leading three (candidates or parties) in local elections.
  const tableItems = contest.local ? items.slice(0, 3) : items;
  const pes = pr ? electionStats(pr, items) : null;
  // The district's result decides who's elected, so in a councillor district
  // compare like with like only when the area is part of it (not all of it).
  const wholeDistrict = !!district && pr && r && pr.voted === r.voted;
  // Councillors: a district's candidates are shown by their whole-district
  // result (which decides who's elected), with this area's votes beside it.
  const dRow = district ? results.get(`D${district.key}`) : undefined;
  const districtView = useMemo(() => {
    if (!district || !dRow || !r) return null;
    const de = electionStats(dRow, items), le = electionStats(r, items);
    const order = items.map((_, i) => i).sort((a, b) => de.votes[b] - de.votes[a]);
    const pick = <T,>(xs: T[]) => order.map((i) => xs[i]);
    return { items: pick(items), votes: pick(de.votes), shares: pick(de.shares),
             local: de.votes.every((v, i) => v === le.votes[i]) ? undefined : { label: area.name, votes: pick(le.votes), shares: pick(le.shares) } };
  }, [district, dRow, r, items, area.name]);
  // Legislators: this area's own order (votes here), with the district's shares.
  const localOrder = useMemo(() => {
    if (!districtView?.local) return { items: [], votes: [], shares: [], parent: [] as number[] };
    const l = districtView.local;
    const order = districtView.items.map((_, i) => i).sort((a, b) => l.votes[b] - l.votes[a]);
    return { items: order.map((i) => districtView.items[i]), votes: order.map((i) => l.votes[i]),
             shares: order.map((i) => l.shares[i]), parent: order.map((i) => districtView.shares[i]) };
  }, [districtView]);
  // Councillors above a district: the council's (or districts') seats.
  const seats = !district ? contest.seatsFor(area.id) : null;
  const parentRow0 = parent ? results.get(parent.id) : undefined;
  const parentRow = parentRow0 && !(r && parentRow0.voted === r.voted && parentRow0.electors === r.electors) ? parentRow0 : undefined;
  // The vote beside each party's seats: its candidates' votes, or for
  // legislators its party-list vote (none for independents).
  const seatVotes = useMemo(() => {
    if (!seats || !r) return null;
    if (!contest.listItems) {
      const e = electionStats(r, seats.rows.map((x) => x.item));
      return { votes: e.votes as (number | undefined)[], shares: e.shares as (number | undefined)[] };
    }
    const li = seats.rows.map((x) => contest.listItems!.find((l) => l.partyId === x.item.partyId));
    const e = electionStats(r, li.map((l) => l ?? { ...seats.rows[0].item, idx: [], valid: "l" as const }));
    return { votes: li.map((l, i) => (l ? e.votes[i] : undefined)), shares: li.map((l, i) => (l ? e.shares[i] : undefined)) };
  }, [seats, r, contest]);
  // Legislators: the party-list vote here, compared with the parent area.
  const listView = useMemo(() => {
    if (!contest.listItems || !r) return null;
    const e = electionStats(r, contest.listItems);
    const order = contest.listItems.map((_, i) => i).sort((a, b) => e.votes[b] - e.votes[a]);
    const pe = parentRow ? electionStats(parentRow, contest.listItems) : null;
    return { items: order.map((i) => contest.listItems![i]), votes: order.map((i) => e.votes[i]),
             shares: order.map((i) => e.shares[i]), parent: pe ? order.map((i) => pe.shares[i]) : undefined };
  }, [contest, r, parentRow]);
  const districtSeats = district ? contest.seatsFor(area.id) : null;
  // Turnout always compares with the parent area (all its ballots).
  const parentTurnout = parentRow && parentRow.electors ? parentRow.voted / parentRow.electors : null;
  const ps = p ? popStats(p, meta.voting_age) : null;
  const pps = pp ? popStats(pp, meta.voting_age) : null;
  const parentName = parent?.name;
  // Votes from villages merged away before the boundary release used: they
  // count at township level but have no village of their own.
  const rem = area.level === "town" ? results.get(`${area.id}R00`) : undefined;
  const remNames = rem && parent
    ? meta.unplaced.names.filter((n) => n.startsWith(parent.name + area.name)).map((n) => n.slice(parent.name.length + area.name.length))
    : [];
  const popGap = monthsBetween(meta.date, meta.population_month);

  return (
    <aside className="sidebar" aria-label={`${area.name} 詳細資料`}>
      <header className="area-head">
        <div className="eyebrow">{LEVEL_LABEL[area.level]}{parent && area.level !== "region" ? ` · ${parent.name}` : ""}</div>
        <h2>{area.name}</h2>
      </header>

      {r && es ? (
        <section>
          <h3>{contestTitle}</h3>
          {contestSub && <p className="muted small contest-sub">{contestSub}</p>}
          {meta.provisional && <p className="note provisional">非正式資料：{meta.provisional}</p>}
          {isYesNo(meta.kind) && <Referendum meta={meta} r={r}
                                             national={area.id === "TW" || r.voted === results.get("TW")?.voted} />}

          {seats ? (
            <>
              <p className="muted small contest-sub">{seats.kind === "mayor"
                ? `${seats.districts} 個${seats.unit ?? "縣市"}的當選人政黨`
                : seats.kind === "list"
                  ? `不分區 ${seats.total} 席・政黨票 5% 以上的政黨依得票比例分配`
                : seats.kind === "legislator"
                  ? area.id === "TW"
                    ? `共 ${seats.total} 席（區域 ${seats.byKind!.district}・原住民 ${seats.byKind!.indigenous}）・不分區 34 席見「不分區」`
                    : area.level === "town"
                      ? `${area.name}分屬 ${seats.districts} 個選舉區，以下為這些選區的席次合計`
                      : `區域立委 ${seats.total} 席・${seats.districts} 個選舉區（原住民立委為全國一區，只計入全國）`
                : area.level === "town"
                  ? `${area.name}分屬 ${seats.districts} 個選舉區，以下為這些選區的席次合計`
                  : `共 ${seats.total} 席・${seats.districts} 個選舉區（含原住民選區）`}</p>
              <SeatChart seats={seats} votes={seatVotes?.votes} shares={seatVotes?.shares}
                         voteLabel={contest.listItems ? "政黨票" : "得票率"} />
              <p className="note">{seats.kind === "list"
                ? "點進區域、縣市可看各地的政黨票得票率。"
                : seats.kind === "legislator"
                ? `得票率為各黨區域與原住民立委候選人的得票合計 ÷ 有效票。點進${area.level === "county" ? "選區" : "縣市、選區"}可看候選人。`
                : seats.kind === "mayor" && contest.town
                ? `得票率為各黨候選人在${area.name}各鄉鎮市區得票的合計 ÷ 有效票。點進${area.level === "county" ? "" : "縣市、"}鄉鎮市區可看候選人。`
                : seats.kind === "mayor"
                ? `得票率為各黨候選人在${area.name}各縣市得票的合計 ÷ 有效票。點進縣市可看該縣市的候選人。`
                : `得票率為各黨候選人在${area.name}的得票合計 ÷ 有效票（含原住民選區）。點進${area.level === "county" ? "選區" : "縣市、選區"}可看候選人。`}</p>
            </>
          ) : districtView && contest.single ? (
            // One seat per district: like a mayoral race — this area's vote,
            // its leader, and the whole district beside it.
            <>
              {(() => {
                const w = districtView.items.findIndex((it) => it.elected);
                return w >= 0 && (
                  <p className="seat-line"><span><span className="key" style={{ background: districtView.items[w].color }} aria-hidden />
                    當選：{districtView.items[w].name}（{districtView.items[w].sub}，全選區 {fmtPct(districtView.shares[w])}）</span></p>
                );
              })()}
              {districtView.local ? (
                <ResultBars items={localOrder.items} votes={localOrder.votes} shares={localOrder.shares} mark="winner"
                            parentShares={localOrder.parent} parentLabel="全選區" />
              ) : (
                <ResultBars items={districtView.items} votes={districtView.votes} shares={districtView.shares} mark="elected" />
              )}
            </>
          ) : districtView ? (
            <>
              {districtSeats && (
                <p className="seat-line">{districtSeats.rows.filter((x) => x.seats).map((x) => (
                  <span key={x.item.key}><span className="key" style={{ background: x.item.color }} aria-hidden />{x.item.name} {x.seats}</span>
                ))}</p>
              )}
              <ResultBars items={districtView.items} votes={districtView.votes} shares={districtView.shares}
                          mark="elected" local={districtView.local} />
              <p className="note">依全選區得票排序，當選與否由全選區決定{districtView.local ? `；後段為${area.name}的得票` : ""}。</p>
            </>
          ) : (
            <ResultBars items={items} votes={es.votes} shares={es.shares}
                        mark={meta.kind === "partylist" || isYesNo(meta.kind) ? "none" : contest.inContest(area.id) ? "winner" : "none"}
                        parentShares={wholeDistrict ? undefined : pes?.shares} parentLabel={compareName} />
          )}
          <dl className="kpis">
            <Kpi label="投票率" value={fmtPct(es.turnout)} sub={parentTurnout != null ? `較${parentName} ${fmtPP(es.turnout - parentTurnout)}` : undefined} />
            <Kpi label={meta.kind === "referendum" && meta.rule !== "half" ? "投票權人數" : "選舉人數"} value={fmtInt(r.electors)} />
            <Kpi label="投票數" value={fmtInt(r.voted)} />
            <Kpi label="無效票率" value={fmtPct(es.invalidRate, 2)} />
          </dl>
          {r.estimated && area.level === "village" && (
            <p className="note">此區有部分選票來自跨村里的投開票所，已依各村里 {meta.voting_age} 歲以上人口比例分配，數字為估計值。</p>
          )}
          {meta.missing && !contest.inContest(area.id) && (
            <p className="note">未包含：{meta.missing.join("、")}。</p>
          )}
          {Object.entries(meta.notes ?? {}).filter(([c]) => !/^\d{5}/.test(area.id) || area.id.startsWith(c))
            .map(([c, text]) => <p key={c} className="note">{text}</p>)}
          {rem && (
            <p className="note">其中 {fmtInt(rem.voted)} 票來自之後已整併或調整的村里（{remNames.join("、")}），地圖上沒有對應的村里，只計入{area.name}以上的總數。</p>
          )}
        </section>
      ) : (
        <section><p className="muted">{area.level === "village"
          ? "這個村里與選舉當時的村里劃分不同（村里界與選舉時間最接近的版本），沒有對應的選舉資料。"
          : contest.town && /^6[3-8]000/.test(area.id)
            ? "直轄市的區長由市長任命，沒有選舉；只有山地原住民區選舉區長。"
          : contest.local && meta.missing?.some((m) => m.startsWith(area.name))
            ? `沒有這個地區的選舉資料：${meta.missing.find((m) => m.startsWith(area.name))}。`
            : "沒有這個地區的選舉資料。"}</p></section>
      )}

      {listView && (
        <section>
          <h3>不分區政黨票</h3>
          <ResultBars items={listView.items} votes={listView.votes} shares={listView.shares} mark="none"
                      parentShares={listView.parent} parentLabel={parentName} />
          <p className="note">得票率 5% 以上的政黨依得票比例分配 34 席不分區立委。</p>
        </section>
      )}

      {r && contest.indigenousFor(area.id).map(({ district: d, items: its }) => {
        const dr = results.get(`D${d.key}`);
        const e = electionStats(r, its);
        if (!dr || !e.votes.some((v) => v > 0)) return null;
        const de = electionStats(dr, its);
        const order = its.map((_, i) => i).sort((a, b) => de.votes[b] - de.votes[a]);
        return (
          <section key={d.key}>
            <h3>{d.county.startsWith("N") ? `${d.label}立委（全國一區）` : d.label}</h3>
            <p className="muted small contest-sub">應選 {d.seats} 席・原住民選舉人投原住民選區，不投一般選區</p>
            <ResultBars items={order.map((i) => its[i])} votes={order.map((i) => de.votes[i])}
                        shares={order.map((i) => de.shares[i])} mark="elected"
                        local={{ label: area.name, votes: order.map((i) => e.votes[i]), shares: order.map((i) => e.shares[i]) }} />
          </section>
        );
      })}

      {compare && r && <CompareTable compare={compare} />}

      {base && partyColor && onToggleBaseType && (
        <BaseChart base={base} id={area.id} partyColor={partyColor} onToggleType={onToggleBaseType} />
      )}

      {p && ps ? (
        <section>
          <h3>戶籍人口結構 <span className="muted small">（{rocMonth(meta.population_month)}）</span></h3>
          {(meta.kind === "byelection" || meta.kind === "recall") && ["country", "region", "county"].includes(area.level) && (
            <p className="muted small contest-sub">只計有投票的鄉鎮市區</p>
          )}
          <dl className="kpis">
            <Kpi label="戶籍人口" value={fmtInt(ps.total)} />
            <Kpi label="性別比" value={ps.sexRatio.toFixed(1)} sub={pps ? `${parentName} ${pps.sexRatio.toFixed(1)}` : "每百位女性的男性數"} />
            <Kpi label="65歲以上" value={fmtPct(ps.share65)} sub={pps ? `較${parentName} ${fmtPP(ps.share65 - pps.share65)}` : undefined} />
            <Kpi label="中位年齡（約）" value={`${ps.medianAge.toFixed(1)} 歲`} sub={pps ? `${parentName} ${pps.medianAge.toFixed(1)} 歲` : undefined} />
            <Kpi label="20–39歲" value={fmtPct(ps.share2039)} sub={pps ? `較${parentName} ${fmtPP(ps.share2039 - pps.share2039)}` : undefined} />
            <Kpi label={`${meta.voting_age}歲以上人口`} value={fmtInt(ps.votingAgePop)}
                 sub={r ? `選舉人數為其 ${fmtPct(r.electors / ps.votingAgePop)}` : undefined} />
          </dl>
          {popGap > 3 && (
            <p className="note">村里年齡資料最早只公開到 {rocMonth(meta.population_month)}，比選舉晚約 {Math.round(popGap / 12)} 年，年齡結構僅供參考。</p>
          )}
          <Pyramid pop={p} parent={pp} parentLabel={parentName} votingAge={meta.voting_age} />
          {compare?.pop && <PopCompare name={compare.name} pop={compare.pop} now={meta.population_month} />}
        </section>
      ) : null}

      {area.level !== "village" && (
        <ChildTable meta={meta} items={tableItems} results={results} pop={pop} children={children} loading={childrenLoading}
                    onSelect={onSelect} onHover={onHover} />
      )}
    </aside>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi">
      <dt>{label}</dt>
      <dd>{value}</dd>
      {sub && <dd className="kpi-sub">{sub}</dd>}
    </div>
  );
}

function rocMonth(yyymm: string) {
  const y = parseInt(yyymm.slice(0, -2), 10) + 1911;
  return `${y} 年 ${parseInt(yyymm.slice(-2), 10)} 月`;
}

function ChildTable({ meta, items, results, pop, children, loading, onSelect, onHover }: {
  meta: ElectionMeta; items: Item[]; results: Map<string, ElectionRow>; pop: Map<string, PopRow>;
  children: Area[]; loading: boolean; onSelect: (id: string) => void; onHover: (id: string | null) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "name", desc: false });
  const rows = useMemo(() => children.map((a) => {
    const r = results.get(a.id);
    const p = pop.get(a.id);
    const es = r ? electionStats(r, items) : null;
    return { a, es, share65: p ? popStats(p, meta.voting_age).share65 : NaN };
  }), [children, results, pop, meta.voting_age, items]);

  const sorted = useMemo(() => {
    const val = (x: (typeof rows)[number]): number | string => {
      if (sort.key === "name") return x.a.id;
      if (sort.key === "turnout") return x.es?.turnout ?? -1;
      if (sort.key === "share65") return Number.isFinite(x.share65) ? x.share65 : -1;
      return x.es?.shares[Number(sort.key.slice(1))] ?? -1;
    };
    return [...rows].sort((a, b) => {
      const va = val(a), vb = val(b);
      const c = va < vb ? -1 : va > vb ? 1 : 0;
      return sort.desc ? -c : c;
    });
  }, [rows, sort]);

  if (!children.length) return loading ? <section><p className="muted">載入中…</p></section> : null;
  const childLevel = LEVEL_LABEL[children[0].level];
  const th = (key: SortKey, label: string) => (
    <th key={key} aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== "name" }))}>
        {label}{sort.key === key ? (sort.desc ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );

  return (
    <section>
      <h3>各{childLevel}（{children.length}）</h3>
      <div className="table-wrap">
        <table className="child-table">
          <thead>
            <tr>
              {th("name", childLevel)}
              {items.map((c, i) => th(`c${i}`, c.name))}
              {th("turnout", "投票率")}
              {th("share65", "65+")}
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ a, es, share65 }) => (
              <tr key={a.id} onMouseEnter={() => onHover(a.id)} onMouseLeave={() => onHover(null)}>
                <td>
                  <button className="link" onClick={() => onSelect(a.id)} onFocus={() => onHover(a.id)} onBlur={() => onHover(null)}>
                    {es && es.winner >= 0 && <span className="key" style={{ background: items[es.winner].color }} title={`${items[es.winner].name}勝出`} />}
                    {a.name}
                  </button>
                </td>
                {items.map((c, i) => (
                  <td key={c.key} className={es?.winner === i ? "num strong" : "num"}>{es ? fmtPct(es.shares[i]) : "—"}</td>
                ))}
                <td className="num">{es ? fmtPct(es.turnout) : "—"}</td>
                <td className="num">{fmtPct(share65)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Months from the election date (YYYY-MM-DD) to a ROC year-month (yyymm). */
function monthsBetween(date: string, rocYm: string) {
  const [y, m] = date.split("-").map(Number);
  const py = Number(rocYm.slice(0, -2)) + 1911, pm = Number(rocYm.slice(-2));
  return (py - y) * 12 + (pm - m);
}

/** This election beside the one compared with, by party, in percentage points. */
function CompareTable({ compare }: { compare: NonNullable<Props["compare"]> }) {
  // Shares (change in points) or vote counts (change in votes and %).
  const [mode, setMode] = useState<"share" | "mob" | "votes">("share");
  const pct = (v: number | null) => (v == null ? "—" : fmtPct(v));
  // Large counts in 萬 so four columns fit a narrow sidebar.
  const int = (v: number | null) => (v == null ? "—" : v >= 100000 ? `${(v / 10000).toFixed(1)}萬` : fmtInt(v));
  const delta = (a: number | null, b: number | null) => {
    if (a == null || b == null) return "";
    const d = (a - b) * 100;
    return Math.abs(d) < 0.05 ? "±0" : `${d > 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1)}`;
  };
  const vdelta = (a: number | null, b: number | null) => {
    if (a == null || b == null || !b) return "";
    const d = a - b;
    if (d === 0) return "±0";
    return <>{d > 0 ? "▲" : "▼"} {int(Math.abs(d))}<span className="cmp-sub">{d > 0 ? "+" : "−"}{Math.abs((a / b - 1) * 100).toFixed(1)}%</span></>;
  };
  const votes = mode === "votes";
  return (
    <section>
      <div className="cmp-head">
        <h3>對照 {compare.name}</h3>
        <div className="seg cmp-mode" role="radiogroup" aria-label="對照方式">
          {(["share", "mob", "votes"] as const).map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>
              {m === "share" ? "得票率" : m === "mob" ? "催票率" : "得票數"}
            </button>
          ))}
        </div>
      </div>
      {compare.rows.length ? (
        <table className="cmp-table">
          <thead>
            <tr><th /><th>本次</th><th>{compare.name}</th><th>變化</th></tr>
          </thead>
          <tbody>
            {compare.rows.map((x) => (
              <tr key={x.name}>
                <td><span className="key" style={{ background: x.color }} aria-hidden />{x.name}</td>
                {votes
                  ? <><td>{int(x.nowVotes)}</td><td>{int(x.thenVotes)}</td><td>{vdelta(x.nowVotes, x.thenVotes)}</td></>
                  : mode === "mob"
                  ? <><td>{pct(x.nowMob)}</td><td>{pct(x.thenMob)}</td><td>{delta(x.nowMob, x.thenMob)}</td></>
                  : <><td>{pct(x.now)}</td><td>{pct(x.then)}</td><td>{delta(x.now, x.then)}</td></>}
              </tr>
            ))}
            {votes ? compare.voted && (
              <tr className="cmp-turnout">
                <td>投票數</td><td>{int(compare.voted[0])}</td><td>{int(compare.voted[1])}</td>
                <td>{vdelta(compare.voted[0], compare.voted[1])}</td>
              </tr>
            ) : compare.turnout && (
              <tr className="cmp-turnout">
                <td>投票率</td><td>{pct(compare.turnout[0])}</td><td>{pct(compare.turnout[1])}</td>
                <td>{delta(compare.turnout[0], compare.turnout[1])}</td>
              </tr>
            )}
          </tbody>
        </table>
      ) : (
        <p className="muted small">{compare.name}沒有這個地區的資料（村里或選區劃分不同）。</p>
      )}
      <p className="note">{votes
        ? "依政黨對照得票數（同黨候選人合計），變化為票數與百分比；"
        : mode === "mob"
        ? "依政黨對照催票率（得票數 ÷ 選舉人數），變化以百分點計，不受其他人是否出來投票影響；"
        : "依政黨對照得票率，變化以百分點計；"}該黨在其中一場沒有候選人時以「—」表示。地圖顯示的「比較」類可看各地的變化。</p>
    </section>
  );
}

/** Population here now and at the compared election's date. */
function PopCompare({ name, pop, now }: { name: string; pop: NonNullable<NonNullable<Props["compare"]>["pop"]>; now: string }) {
  const sign = (v: number, d: number) => (Math.abs(v) < 0.5 * 10 ** -d ? "±0" : `${v > 0 ? "▲" : "▼"} ${Math.abs(v).toFixed(d)}`);
  const rows: [string, string, string, string][] = [
    ["戶籍人口", fmtInt(pop.total[0]), fmtInt(pop.total[1]), `${sign((pop.total[0] / pop.total[1] - 1) * 100, 1)}%`],
    ["65歲以上", fmtPct(pop.share65[0]), fmtPct(pop.share65[1]), sign((pop.share65[0] - pop.share65[1]) * 100, 1)],
    ["20–39歲", fmtPct(pop.share2039[0]), fmtPct(pop.share2039[1]), sign((pop.share2039[0] - pop.share2039[1]) * 100, 1)],
    ["中位年齡", `${pop.medianAge[0].toFixed(1)} 歲`, `${pop.medianAge[1].toFixed(1)} 歲`, sign(pop.medianAge[0] - pop.medianAge[1], 1)],
    ["性別比", pop.sexRatio[0].toFixed(1), pop.sexRatio[1].toFixed(1), sign(pop.sexRatio[0] - pop.sexRatio[1], 1)],
  ];
  return (
    <>
      <h3 className="pop-compare-head">對照 {name}（{rocMonth(pop.month)}）</h3>
      <table className="cmp-table">
        <thead><tr><th /><th>{rocMonth(now)}</th><th>{rocMonth(pop.month)}</th><th>變化</th></tr></thead>
        <tbody>
          {rows.map(([k, a, b, d]) => <tr key={k}><td>{k}</td><td>{a}</td><td>{b}</td><td>{d}</td></tr>)}
        </tbody>
      </table>
      <p className="note">比例變化以百分點計；地圖顯示的「人口比較」類可看各地的變化。</p>
    </>
  );
}
