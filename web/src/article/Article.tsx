import { useEffect, useMemo, useState, type ReactNode } from "react";
import { THEMES, initialTheme, saveTheme, type Theme, type ThemeName } from "../theme";
import { hexToRgb, type RGB } from "../color";
import { loadDistrictGeo, loadGeo, type AreaFeature } from "../data";
import ArticleMap from "./ArticleMap";
import { Bars, DotStrip, Legend, RangeRows, Scatter, SmallMultiples, StackBars, type BarRow, type Panel, type RangeRow } from "./charts";
import {
  CAMP_PARTY, CAMP_SHORT, CAMPS, fmtCoef, fmtInt, fmtPct, fmtSigned, fmtSignedPct, fmtSignedWan, fmtWan, loadArticle,
  type ArticleData, type Camp, type CauseKind, type District, type Incumbent, type LossKind,
} from "./data";

const CASE = "66000_06"; // 臺中市第6: the TPP took the last seat, and the KMT lost one

function campColor(theme: Theme, c: Camp) {
  return theme.partyColors[CAMP_PARTY[c]];
}
/** Non-voters: a warm grey, apart from the camps. */
const nonVoterColor = (theme: Theme) => (theme.name === "light" ? "#8a8478" : "#a29d92");
/** Overlap districts whose boundaries changed (not compared). */
const changedColor = (theme: Theme) => (theme.name === "light" ? "#e3d9c2" : "#4d4638");
/** Losses on diverging scales. */
const lossColor = (theme: Theme) => (theme.name === "light" ? "#e0662f" : "#f07b4a");
/** Districts where nothing notable happened, on dot charts. */
const quietColor = (theme: Theme) => (theme.name === "light" ? "#b4b0a6" : "#6f6b63");
/** "Other parties and independents" when a camp colour would clash (grey is taken by context). */
const otherColor = (theme: Theme) => (theme.name === "light" ? "#7d6cc4" : "#a596e8");

/** Weighted least squares y = a + b x. */
function fitLine(pts: { x: number; y: number; w: number }[]) {
  const W = pts.reduce((s, p) => s + p.w, 0);
  const mx = pts.reduce((s, p) => s + p.w * p.x, 0) / W, my = pts.reduce((s, p) => s + p.w * p.y, 0) / W;
  const b = pts.reduce((s, p) => s + p.w * (p.x - mx) * (p.y - my), 0) / pts.reduce((s, p) => s + p.w * (p.x - mx) ** 2, 0);
  return { a: my - b * mx, b };
}

// KMT seat change in a district, for the overview map.
const SEAT_STEPS = [-2, -1, 0, 1, 2] as const;
const EXPORT_SOURCE = "資料：中央選舉委員會選舉資料庫；內政部村里界圖資。出自〈藍白合，犧牲了國民黨的議員嗎？〉";
const SEAT_LABEL: Record<(typeof SEAT_STEPS)[number], string> = { [-2]: "少 2 席以上", [-1]: "少 1 席", 0: "不變", 1: "多 1 席", 2: "多 2 席以上" };
function seatColor(theme: Theme, d: number): string {
  const light = { "-2": "#c2401f", "-1": "#f19a6b", "0": "#a9a8a2", "1": "#86c3e6", "2": "#2b86bf" };
  const dark = { "-2": "#f2784a", "-1": "#9a5537", "0": "#6c6c6c", "1": "#2d5f86", "2": "#5ba8e3" };
  const k = String(Math.max(-2, Math.min(2, d))) as keyof typeof light;
  return (theme.name === "light" ? light : dark)[k];
}

const CAUSE_GROUP: Record<CauseKind, "before" | "tpp" | "dpp" | "own"> = {
  legal: "before", family: "before", split: "before", fewer: "before",
  tpp: "tpp", both: "tpp", dpp: "dpp", own: "own",
};

function Section({ id, n, title, children }: { id: string; n: number; title: string; children: ReactNode }) {
  return (
    <section id={id} className="a-section">
      <h2><span className="a-num">{n}</span>{title}</h2>
      {children}
    </section>
  );
}

function Figure({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <figure className="a-figure">
      <figcaption className="a-fig-title">{title}</figcaption>
      {children}
      {note && <p className="a-fig-note">{note}</p>}
    </figure>
  );
}

function Src({ ids, data }: { ids: string[]; data: ArticleData }) {
  if (!ids.length) return null;
  return (
    <span className="a-src">
      {ids.map((id, i) => {
        const s = data.sources[id];
        return <a key={id} href={s.url} target="_blank" rel="noreferrer" title={`${s.outlet} ${s.date}：${s.title}`}>
          {s.outlet}{i < ids.length - 1 ? "、" : ""}</a>;
      })}
    </span>
  );
}

export default function Article() {
  const [themeName, setThemeName] = useState<ThemeName>(initialTheme);
  const theme = THEMES[themeName];
  useEffect(() => { document.documentElement.dataset.theme = themeName; saveTheme(themeName); }, [themeName]);

  const [data, setData] = useState<ArticleData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [distGeo, setDistGeo] = useState<AreaFeature[]>([]);
  const [counties, setCounties] = useState<AreaFeature[]>([]);

  useEffect(() => {
    loadArticle().then(setData).catch((e) => setError(String(e)));
    loadDistrictGeo("2026-council").then(setDistGeo).catch(() => {});
    loadGeo("115", "counties.json").then(setCounties).catch(() => {});
  }, []);

  if (error) return <div className="fatal">資料載入失敗：{error}</div>;
  if (!data) return <div className="fatal muted">載入中…</div>;
  return <Body data={data} theme={theme} themeName={themeName} setThemeName={setThemeName}
               distGeo={distGeo} counties={counties} />;
}

function Body({ data, theme, themeName, setThemeName, distGeo, counties }: {
  data: ArticleData; theme: Theme; themeName: ThemeName; setThemeName: (t: ThemeName) => void;
  distGeo: AreaFeature[]; counties: AreaFeature[];
}) {
  const byKey = useMemo(() => new Map(data.districts.map((d) => [d.key, d])), [data]);
  const overlap = useMemo(() => data.districts.filter((d) => d.comparable && d.kmt && d.tpp), [data]);
  const ov = data.totals.overlap, ct = data.totals.control;
  const pct = (t: typeof ov, c: Camp) => (t["26"].camps[c].votes - t["22"].camps[c].votes) / t["22"].camps[c].votes;
  const dv = (t: typeof ov, c: Camp) => t["26"].camps[c].votes - t["22"].camps[c].votes;
  const kWon22 = ov["22"].camps.K.won, kWon26 = ov["26"].camps.K.won;
  const lostSeats = data.causes.reduce((s, c) => s + c.seats, 0);
  const gained = lostSeats - (kWon22 - kWon26);
  const byKind = (k: CauseKind) => data.causes.filter((c) => c.kind === k).reduce((s, c) => s + c.seats, 0);
  const beforeVote = (["legal", "family", "split", "fewer"] as CauseKind[]).reduce((s, k) => s + byKind(k), 0);
  // Control districts: their 2022 TPP votes had to go somewhere in 2026.
  const ctAdj = (ct["26"].camps.K.votes - ct["22"].camps.T.votes - ct["22"].camps.K.votes) / ct["22"].camps.K.votes;
  const turn = (t: typeof ov, y: "22" | "26") => t[y].voted / t[y].electors;
  const tpl24 = overlap.reduce((s, d) => s + (d.tpp_partylist24 ?? 0), 0);

  // Who would have taken each TPP seat, had the TPP winner not run (and their
  // votes gone nowhere): the next non-TPP candidates in order.
  const groupColor = { before: theme.name === "light" ? "#9a958a" : "#8a857b", tpp: campColor(theme, "T"), dpp: campColor(theme, "D"), own: campColor(theme, "K") };
  const replacement = useMemo(() => {
    const next: Record<Camp, number> = { K: 0, D: 0, T: 0, O: 0 };
    let tight = 0, wins = 0, kInLoss = 0;
    const tightList: string[] = [], lossList: District[] = [];
    const lossDetail: { d: District; t: NonNullable<District["cands"]>[number]; k: NonNullable<District["cands"]>[number] }[] = [];
    for (const d of overlap) {
      const cs = d.cands ?? [];
      const tw = cs.filter((c) => c.camp === "T" && c.won).length;
      if (!tw) continue;
      wins += tw;
      const losers = cs.filter((c) => !c.won && c.camp !== "T");
      const lostHere = d.b22 && d.b26.K.won < d.b22.K.won ? d.b22.K.won - d.b26.K.won : 0;
      const kNext = losers.slice(0, tw).filter((c) => c.camp === "K").length;
      for (const c of losers.slice(0, tw)) next[c.camp]++;
      kInLoss += Math.min(kNext, lostHere);
      if (Math.min(kNext, lostHere)) {
        lossList.push(d);
        const lastT = cs.filter((c) => c.camp === "T" && c.won).at(-1)!;
        const firstK = losers.slice(0, tw).find((c) => c.camp === "K")!;
        lossDetail.push({ d, t: lastT, k: firstK });
      }
      const last = cs[d.seats - 1], first = cs[d.seats];
      if (last?.camp === "T" && first?.camp === "K") { tight++; tightList.push(d.label); }
    }
    return { next, wins, tight, tightList, kInLoss, lossList, lossDetail };
  }, [overlap]);
  const causeOf = (key: string) => [...new Set(data.causes.filter((c) => c.district === key).map((c) => data.cause_label[c.kind]))].join("、");
  /** The cause group with the most seats in a district (for colouring). */
  const mainGroup = (key: string) => {
    const n = new Map<string, number>();
    for (const c of data.causes.filter((x) => x.district === key)) n.set(CAUSE_GROUP[c.kind], (n.get(CAUSE_GROUP[c.kind]) ?? 0) + c.seats);
    return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] as keyof typeof groupColor | undefined;
  };

  // Districts where the KMT nominated fewer people in 2026 than it won in 2022.
  const cutNominees = overlap.filter((d) => d.b22 && d.b26.K.n < d.b22.K.won);

  // Frame Taiwan and Penghu; 金門 and 連江 are named in the figure note instead.
  const OFF_FRAME = new Set(["09020", "09007"]);
  const mainIsland = useMemo(() => distGeo.filter((f) => !OFF_FRAME.has(f.properties.county)), [distGeo]); // eslint-disable-line react-hooks/exhaustive-deps
  const seatDelta = (d: District) => d.b26.K.won - d.b22!.K.won;
  const seatCount = (step: number) => overlap.filter((d) => Math.max(-2, Math.min(2, seatDelta(d))) === step).length;
  const lossN = overlap.filter((d) => seatDelta(d) < 0).length, gainN = overlap.filter((d) => seatDelta(d) > 0).length;
  const offFrame = overlap.filter((d) => OFF_FRAME.has(d.county));

  // --- overview map --------------------------------------------------------------
  const distColor = (id: string): RGB => {
    const d = byKey.get(id.slice(1));
    if (!d || !d.kmt) return theme.contextFill;
    if (!d.tpp) return theme.contextFill;
    if (!d.comparable || !d.b22) return hexToRgb(changedColor(theme));
    return hexToRgb(seatColor(theme, seatDelta(d)));
  };
  const distTip = (id: string) => {
    const d = byKey.get(id.slice(1));
    if (!d) return null;
    return (
      <>
        <div className="tooltip-title">{d.label}選區・應選 {d.seats} 席</div>
        {!d.tpp || !d.kmt ? <div className="tooltip-row">{!d.kmt ? "國民黨未提名" : "民眾黨未提名（對照區）"}</div>
          : !d.comparable || !d.b22 ? <div className="tooltip-row">兩黨都有提名；選區界線與 2022 年不同，未納入比較</div>
          : (<>
            <div className="tooltip-value"><strong>國民黨 {d.b22.K.won} → {d.b26.K.won} 席</strong></div>
            <div className="tooltip-row">國民黨得票 {fmtInt(d.b22.K.votes)} → {fmtInt(d.b26.K.votes)}（{fmtSignedPct((d.b26.K.votes - d.b22.K.votes) / d.b22.K.votes)}）</div>
            <div className="tooltip-row">民眾黨得票 {fmtInt(d.b22.T.votes)} → {fmtInt(d.b26.T.votes)}，當選 {d.b26.T.won} 席</div>
          </>)}
      </>
    );
  };
  const seatLegend = [
    ...SEAT_STEPS.map((st) => ({ color: seatColor(theme, st), label: `${SEAT_LABEL[st]}（${seatCount(st)} 區）` })),
    { color: changedColor(theme), label: "兩黨都提名，但界線變動（不比較）" },
  ];

  // --- the example district's villages -----------------------------------------------
  const caseD = byKey.get(CASE)!;
  const casePts = Object.values(data.villages).filter((v) => v[0] === CASE);
  const caseFit = (i: 1 | 4) => fitLine(casePts.map((v) => ({ x: v[3], y: v[i], w: v[6] })));
  const caseDomain = (() => {
    const xs = casePts.map((v) => v[3]), ys = casePts.flatMap((v) => [v[1], v[4]]);
    const r = (a: number) => Math.ceil(a / 2) * 2;
    return [Math.floor(Math.min(...xs)) - 1, Math.ceil(Math.max(...xs)) + 1, -r(-Math.min(...ys)), r(Math.max(...ys))] as [number, number, number, number];
  })();

  // --- charts -----------------------------------------------------------------------
  const campRows = (t: typeof ov): BarRow[] => CAMPS.map((c) => ({
    key: c, label: CAMP_SHORT[c], value: dv(t, c), color: campColor(theme, c),
    sub: `${fmtWan(t["22"].camps[c].votes)} → ${fmtWan(t["26"].camps[c].votes)}（${t["22"].camps[c].votes ? fmtSignedPct(pct(t, c)) : "—"}）`,
    text: fmtSignedWan(dv(t, c)),
    tip: <><div className="tooltip-title">{CAMP_SHORT[c]}</div>
      <div className="tooltip-row">2022 年 {fmtInt(t["22"].camps[c].votes)} 票，提名 {t["22"].camps[c].n}、當選 {t["22"].camps[c].won}</div>
      <div className="tooltip-row">2026 年 {fmtInt(t["26"].camps[c].votes)} 票，提名 {t["26"].camps[c].n}、當選 {t["26"].camps[c].won}</div></>,
  }));

  // The fifth of villages where the TPP grew most, against the fifth where it grew least.
  const cx = data.contrast;
  const contrastRows: BarRow[] = ([
    ["T", "民眾黨", campColor(theme, "T"), ""],
    ["K", "國民黨", campColor(theme, "K"), ""],
    ["D", "民進黨", campColor(theme, "D"), ""],
    ["O", "其他政黨與無黨籍", otherColor(theme), ""],
    ["N", "沒去投票的人", nonVoterColor(theme), "負值：去投票的人變多"],
  ] as const).map(([k, label, color, sub]) => ({
    key: k, label, color, value: cx[k], sub: sub || undefined, text: `${cx[k] > 0 ? "+" : cx[k] < 0 ? "−" : ""}${Math.abs(cx[k]).toFixed(1)}`,
  }));

  // The control districts split by whether the TPP ever ran there.
  const cs = data.control_split.groups;
  const lf = data.control_split.left_flow;
  const nts = data.control_split.no_tpp_seats;
  const flowShare = (() => { const t = lf.K + lf.D + lf.O; return { K: lf.K / t, D: lf.D / t, O: lf.O / t }; })();
  const gK = (x: (typeof cs)["overlap"]) => x.k26 / x.k22 - 1;
  const leftColor = theme.name === "light" ? "#d39a2c" : "#e2b05a";
  const SPLIT_ROWS = [
    ["overlap", `重疊選區（${cs.overlap.n} 區）`, campColor(theme, "T")],
    ["never", `民眾黨從未參選（${cs.never.n} 區）`, quietColor(theme)],
    ["left", `民眾黨 2022 有、2026 退出（${cs.left.n} 區）`, leftColor],
  ] as const;
  const splitRows = (m: "total" | "same"): BarRow[] => SPLIT_ROWS.map(([k, label, color]) => {
    const v = m === "total" ? gK(cs[k]) : cs[k].same;
    return {
      key: k, label, color, value: v, text: fmtSignedPct(v),
      sub: m === "total" ? `六都 ${fmtPct(cs[k].six, 0)}・民進黨 ${fmtSignedPct(cs[k].dpp, 0)}` : undefined,
    };
  });
  const splitDomain: [number, number] = [0, Math.max(...SPLIT_ROWS.map(([k]) => Math.max(gK(cs[k]), cs[k].same)))];

  // Mayors: how the TPP's council voters voted, by how far the two estimates agree.
  type MayorClass = "high" | "half" | "low" | "unclear";
  const MAYOR_CLASSES: MayorClass[] = ["high", "half", "low", "unclear"];
  const MAYOR_LABEL: Record<MayorClass, string> = { high: "多數投給藍白方", half: "大約一半", low: "多數沒有", unclear: "兩種做法不一致" };
  const mayorColor: Record<MayorClass, string> = {
    high: campColor(theme, "K"), half: leftColor, low: lossColor(theme), unclear: quietColor(theme),
  };
  const mayorClass = (m: ArticleData["mayors"][number]): MayorClass => {
    const lo = Math.min(m.pooled, m.within), hi = Math.max(m.pooled, m.within);
    if (lo >= 0.6) return "high";
    if (hi <= 0.55) return "low";
    if (lo >= 0.3 && hi <= 0.75) return "half";
    return "unclear";
  };
  const mayorN = (k: MayorClass) => data.mayors.filter((m) => mayorClass(m) === k).length;
  const mayorList = (k: MayorClass) => data.mayors.filter((m) => mayorClass(m) === k).map((m) => m.name).join("、");
  const mayorRows: RangeRow[] = [...data.mayors]
    .sort((p, q) => MAYOR_CLASSES.indexOf(mayorClass(p)) - MAYOR_CLASSES.indexOf(mayorClass(q)) || (q.pooled + q.within) - (p.pooled + p.within))
    .map((m) => ({
      key: m.county, label: `${m.name}・${m.cand}（${m.won ? "當選" : "落選"}）`, a: m.pooled, b: m.within, color: mayorColor[mayorClass(m)],
    }));

  // Districts whose villages do show KMT losses where the TPP grew.
  const NEG = -0.5;
  const withSlopes = overlap.filter((d) => d.slopes);
  const negD = withSlopes.filter((d) => d.slopes!.K < NEG);
  const negLoss = negD.filter((d) => seatDelta(d) < 0);
  const negTppWin = negD.filter((d) => d.b26.T.won > 0);
  const midN = withSlopes.filter((d) => Math.abs(d.slopes!.K) <= 0.5).length;
  const extremes = [...withSlopes].sort((a, b) => a.slopes!.K - b.slopes!.K);
  const callout = new Set([extremes[0].key, extremes[extremes.length - 1].key, CASE, ...negLoss.map((d) => d.key)]);
  const stripDots = withSlopes.map((d) => ({
    key: d.key, value: d.slopes!.K, color: seatDelta(d) < 0 ? lossColor(theme) : quietColor(theme),
    label: callout.has(d.key) ? d.label : undefined,
    tip: <><div className="tooltip-title">{d.label}（{d.slopes!.villages} 個村里）</div>
      <div className="tooltip-value"><strong>民眾黨多 1 票，國民黨 {fmtCoef(d.slopes!.K)} 票</strong></div>
      <div className="tooltip-row">國民黨 {d.b22!.K.won} → {d.b26.K.won} 席・民眾黨當選 {d.b26.T.won} 席</div>
      {d.slopes!.villages < 20 && <div className="tooltip-row muted">村里數少，係數不穩定</div>}</>,
  }));

  // Seats where a KMT runner-up stood next behind a TPP winner, in districts the KMT lost seats in.
  const lossRows: BarRow[] = replacement.lossDetail.map(({ d, t, k }) => {
    const g = mainGroup(d.key);
    return {
      key: d.key, label: d.label, value: (t.votes - k.votes) / t.votes, color: g ? groupColor[g] : quietColor(theme),
      sub: `民眾黨 ${t.name} ${fmtInt(t.votes)}・國民黨 ${k.name} ${fmtInt(k.votes)}・主因：${causeOf(d.key)}`,
      text: `差 ${fmtInt(t.votes - k.votes)} 票（${fmtPct((t.votes - k.votes) / t.votes, 0)}）`,
    };
  }).sort((a, b) => a.value - b.value);

  const succRows: BarRow[] = data.succession.map((s, i) => {
    const camp: Camp = s.new_party === "中國國民黨" ? "K" : s.new_party === "台灣民眾黨" ? "T" : s.new_party === "民主進步黨" ? "D" : "O";
    return {
      key: `${i}`, label: `${s.old} → ${s.new}`, sub: `${s.label}・${s.new_party}${s.new_won ? "・當選" : "・落選"}`,
      value: s.r, color: campColor(theme, camp), text: s.r.toFixed(2),
      tip: <><div className="tooltip-title">{s.label}（{s.villages} 個村里）</div>
        <div className="tooltip-row">2022 {s.old}（{s.old_party}）{fmtInt(s.old_votes)} 票</div>
        <div className="tooltip-row">2026 {s.new}（{s.new_party}）{fmtInt(s.new_votes)} 票</div>
        <div className="tooltip-row">村里得票率分布相關係數 {s.r.toFixed(2)}</div></>,
    };
  });

  const causeKinds = (Object.keys(data.cause_label) as CauseKind[]).map((k) => ({ k, n: byKind(k) })).filter((x) => x.n);
  const causeRows: BarRow[] = causeKinds.map(({ k, n }) => ({
    key: k, label: data.cause_label[k], value: n, color: groupColor[CAUSE_GROUP[k]], text: `${n} 席`,
    sub: [...new Set(data.causes.filter((c) => c.kind === k).map((c) => c.label))].join("、"),
    tip: <><div className="tooltip-title">{data.cause_label[k]}</div>
      {data.causes.filter((c) => c.kind === k).map((c, i) => <div key={i} className="tooltip-row">{c.label}：{c.note}</div>)}</>,
  }));

  const lossDistricts = overlap.filter((d) => d.b22 && d.b26.K.won < d.b22.K.won);
  const cfIn = (f: "T" | "D" | "TD") => lossDistricts.reduce((s, d) => s + Math.max(0, Math.min(d.cf?.[f] ?? 0, d.b22!.K.won - d.b26.K.won)), 0);
  const cfAll = (f: "T" | "D" | "TD") => overlap.reduce((s, d) => s + (d.cf?.[f] ?? 0), 0);
  const cfRows: BarRow[] = ([["T", "民眾黨回到 2022 年得票率", "T"], ["D", "民進黨回到 2022 年得票率", "D"], ["TD", "兩黨都回到 2022 年", "O"]] as const).map(([f, l, c]) => ({
    key: f, label: l, value: cfIn(f), color: f === "TD" ? (theme.name === "light" ? "#6f8f8a" : "#7fa39d") : campColor(theme, c as Camp),
    text: `+${cfIn(f)} 席`, sub: `全部 54 區合計 +${cfAll(f)}`,
  }));

  // --- thresholds and incumbents ------------------------------------------------------
  const inc = data.incumbents;
  const KINDS: LossKind[] = ["held", "above", "below"];
  const KIND_LABEL: Record<LossKind, string> = {
    held: "自己的票沒掉，門檻漲上去才落選", above: "掉了票，但仍超過 2022 年的門檻", below: "自己的票掉到 2022 年門檻以下",
  };
  const kindColor: Record<LossKind, string> = {
    held: campColor(theme, "K"), above: theme.name === "light" ? "#8fc1e3" : "#3d6f94", below: quietColor(theme),
  };
  const kindInk: Record<LossKind, string> = { held: "#fff", above: theme.name === "light" ? "#123" : "#fff", below: theme.name === "light" ? "#222" : "#fff" };
  /** The dashed threshold line in fig 7. */
  const thrColor = theme.name === "light" ? "#5f5b53" : "#b9b4aa";
  const kindN = (g: "overlap" | "control", k: LossKind) => inc[g].kinds[k] ?? 0;
  const capable = (g: "overlap" | "control") => kindN(g, "held") + kindN(g, "above");
  const stackRows = (["overlap", "control"] as const).map((g) => ({
    key: g, label: g === "overlap" ? `重疊選區（${inc[g].lost.length} 人）` : `對照區（${inc[g].lost.length} 人）`,
    segments: KINDS.map((k) => ({ key: k, value: kindN(g, k), color: kindColor[k], ink: kindInk[k] })),
  }));
  const thrRows = (f: "threshold" | "own"): BarRow[] => (["overlap", "control"] as const).map((g) => ({
    key: g, label: g === "overlap" ? "重疊選區" : "對照區", value: inc[g][f],
    color: g === "overlap" ? campColor(theme, "T") : quietColor(theme), text: fmtSignedPct(inc[g][f]),
  }));
  const newT = (x: Incumbent) => (x.beaten_by ?? []).filter((b) => b.camp === "T");
  const loserPanels = (k: LossKind): Panel[] => inc.overlap.lost.filter((x) => x.kind === k)
    .sort((a, b) => b.v26 / b.v22 - a.v26 / a.v22)
    .map((x) => {
      const nb = x.beaten_by ?? [];
      // Newly elected here: the TPP by name, everyone else as counts.
      const tNew = nb.filter((b) => b.camp === "T").map((b) => `民眾黨 ${b.name}`);
      const others = (["K", "D", "O"] as Camp[]).map((c) => [c, nb.filter((b) => b.camp === c).length] as const)
        .filter(([, n]) => n).map(([c, n]) => `${CAMP_SHORT[c]} ${n} 人`);
      return {
        key: `${x.district}|${x.name}`, title: `${x.label} ${x.name}`,
        own: [...(x.hist ?? [null, null]), x.v22, x.v26], bar: [null, null, x.t22, x.t26],
        lines: [
          `自己 ${fmtInt(x.v22)} → ${fmtInt(x.v26)}（${fmtSignedPct(x.v26 / x.v22 - 1, 0)}）`,
          `門檻 ${fmtInt(x.t22)} → ${fmtInt(x.t26)}（${fmtSignedPct(x.t26 / x.t22 - 1, 0)}）`,
          ...(nb.length ? [`同區新當選：${[...tNew, ...others].join("、")}`] : []),
          ...(x.party22 !== "中國國民黨" ? [`2022 年為${x.party22.replace("及未經政黨推薦", "")}`] : []),
        ],
      };
    });
  const heldT = inc.overlap.lost.filter((x) => x.kind === "held" && newT(x).length);
  const heldNoT = inc.overlap.lost.filter((x) => x.kind === "held" && !newT(x).length);

  // The DPP's surge only costs others a seat where it turns into an extra DPP seat.
  const dUp = overlap.filter((d) => d.b26.D.votes > d.b22!.D.votes).length;
  const dSeatUp = overlap.filter((d) => d.b26.D.won > d.b22!.D.won);
  const dSeatUpKLoss = dSeatUp.filter((d) => seatDelta(d) < 0);

  const qin = inc.overlap.lost.find((x) => x.name === "秦慧珠" && x.hist?.[0]);
  const steep = inc.overlap.lost.filter((x) => x.v26 / x.v22 - 1 <= -0.25).sort((a, b) => a.v26 / a.v22 - b.v26 / b.v22).reverse();
  const caseLoser = inc.overlap.lost.find((x) => x.district === CASE)!;
  const caseT = newT(caseLoser)[0];
  const tn1 = byKey.get("67000_01");
  const km1 = data.succession.find((s) => s.new === "尚文凱");
  const tnSucc = data.succession.find((s) => s.new === "陳詩薇");

  return (
    <div className="article">
      <header className="a-top">
        <a href="./" className="a-home">← 台灣選舉地圖</a>
        <div className="theme-toggle" role="radiogroup" aria-label="配色">
          {(["light", "dark"] as const).map((t) => (
            <button key={t} role="radio" aria-checked={themeName === t} className={themeName === t ? "on" : ""}
                    onClick={() => setThemeName(t)}>{t === "light" ? "淺色" : "深色"}</button>
          ))}
        </div>
      </header>

      <article className="a-body">
        <p className="a-kicker">選舉分析・2026 縣市議員選舉</p>
        <h1>藍白合，犧牲了國民黨的議員嗎？</h1>
        <p className="a-dek">
          國民黨和民眾黨在 {data.counts.overlap} 個選區同時提名議員，而且選區界線和 2022 年一樣，可以直接比較。國民黨在這些選區的席次從 {kWon22} 席降到 {kWon26} 席。我們比對兩屆的得票、當選門檻與 {fmtInt(data.slopes.villages)} 個村里的票，再一席一席查掉席的原因。
        </p>
        <p className="a-meta">台灣選舉地圖・資料：中央選舉委員會{data.provisional ? "（2026 年為開票網站暫定結果）" : ""}、各家新聞報導</p>

        <div className="a-tiles">
          <div className="a-tile"><div className="a-tile-num">{fmtSignedPct(pct(ov, "K"))}</div><div className="a-tile-label">國民黨在重疊選區的總得票<br />（{fmtSigned(dv(ov, "K"))} 票）</div></div>
          <div className="a-tile"><div className="a-tile-num">{fmtSignedPct(inc.overlap.threshold)}</div><div className="a-tile-label">當選門檻的漲幅<br />（民眾黨沒提名的選區 {fmtSignedPct(inc.control.threshold)}）</div></div>
          <div className="a-tile"><div className="a-tile-num">{heldT.length} 人</div><div className="a-tile-label">票沒掉卻落選、<br />同區有民眾黨新當選的國民黨現任</div></div>
          <div className="a-tile"><div className="a-tile-num">1 區</div><div className="a-tile-label">有報導明確寫「禮讓」<br />（臺南市第1選區）</div></div>
        </div>

        <aside className="a-summary">
          <h2>重點</h2>
          <ul>
            <li><strong>沒有讓票。</strong>國民黨在這 {data.counts.overlap} 區的總得票多了 {fmtPct(pct(ov, "K"))}，同一批候選人多了 {fmtPct(cs.overlap.same)}。民眾黨多出的 {fmtWan(dv(ov, "T"))} 票，規模對上的是其他政黨與無黨籍少掉的 {fmtWan(-dv(ov, "O"))} 票；村里資料也顯示，民眾黨成長的地方，國民黨的票幾乎不動。</li>
            <li><strong>但民眾黨參選有代價。</strong>在民眾黨 2022 年有參選、2026 年退出的選區，同一批國民黨候選人多長了 {fmtPct(cs.left.same)}，比重疊區多約 {Math.round((cs.left.same - cs.overlap.same) * 100)} 個百分點。這是國民黨「可能多拿」的票，不是原有的票；換算成席次，國民黨在掉席的選區最多少了約 {nts.split[1]} 席。</li>
            <li><strong>席次是被門檻擠掉的。</strong>有民眾黨參選的選區，當選門檻漲了 {fmtPct(inc.overlap.threshold)}，沒有民眾黨的選區只漲 {fmtPct(inc.control.threshold)}。落選的國民黨現任兩組都是 17 人，但重疊區有 {capable("overlap")} 人的票放在 2022 年會當選；對照區多數是自己掉票。</li>
            <li><strong>墊高門檻的不只民眾黨。</strong>票沒掉卻落選的 {kindN("overlap", "held")} 人中，同區有民眾黨新拿一席的只有 {heldT.length} 人，其餘是民進黨或國民黨自己的新人。</li>
            <li><strong>縣市長的合作有好有壞。</strong>民眾黨的議員選民在{mayorList("high")}多數投給藍白方的縣市長候選人；彰化縣大約一半，新竹縣多數沒有。</li>
            <li><strong>只有一區讓提名。</strong>有新聞明確寫「禮讓」的只有臺南市第1選區，讓的是搶第二席的機會，不是一位現任議員。</li>
            <li>國民黨掉的 {lostSeats} 席裡，{beforeVote} 席在投票前就已發生（官司、開除、家族改掛無黨籍、黨內分裂、席次減少）；以民眾黨為主要原因的 {byKind("tpp") + byKind("both")} 席，都是民眾黨靠自己的票贏的。</li>
          </ul>
        </aside>

        <Section id="define" n={1} title="問題與定義：什麼叫「犧牲」">
          <p>
            「藍白合」常被說成國民黨為了合作而讓利。但議員選舉是一區選出多人的複數選區，國民黨和民眾黨在很多選區都各自提名，兩黨候選人一起搶同一批席次。民眾黨當選、國民黨落選，並不等於國民黨被犧牲。
          </p>
          <p>這篇文章用比較嚴格的定義：<strong>國民黨必須付出了什麼</strong>，才算犧牲。具體來說有兩種：</p>
          <ol>
            <li><strong>讓票</strong>：國民黨的支持者為了大局，把議員票投給民眾黨。</li>
            <li><strong>讓提名</strong>：國民黨少提名，把原本能選上的位子空給民眾黨。</li>
          </ol>
          <p>
            落選也要分清楚。候選人自己的票沒掉、是門檻漲上去才落選，才談得上「被擠掉」；自己的票撐不住，是實力不足。民眾黨靠自己動員的票、從非國民黨的票源打下來的席次，則是正常的競爭。
          </p>
          <p>
            2026 年全國共有 {data.counts.ordinary26} 個一般議員選區（不含原住民選區），其中 {data.counts.both26} 區國民黨和民眾黨都有提名。扣掉選區界線和 2022 年不同的，剩下 <strong>{data.counts.overlap} 個「重疊選區」</strong>是本文的主角。另外 {data.counts.control} 個界線不變、國民黨有提名但民眾黨沒提名的選區，當作對照。
          </p>
          <Figure title={`圖 1　${data.counts.overlap} 個重疊選區中，國民黨在 ${lossN} 區少了席次、${gainN} 區多了席次（2022 → 2026）`}
                  note={<>灰色底是對照區與其他選區。不在畫面內的重疊選區：{offFrame.map((d) => `${d.label}選區（國民黨 ${d.b22!.K.won} → ${d.b26.K.won} 席）`).join("、")}。</>}>
            <Legend items={seatLegend} />
            {distGeo.length ? (
              <ArticleMap features={distGeo} outlines={counties} theme={theme} height={640}
                          frame={mainIsland}
                          label="2026 年議員選區，國民黨與民眾黨重疊選區的國民黨席次增減"
                          exportInfo={{
                            title: "國民黨在重疊選區的席次增減",
                            subtitle: "2022 → 2026 縣市議員選舉",
                            legend: { description: "重疊選區：國民黨與民眾黨都提名、界線未變的選區。底色為對照區與其他選區", rows: [{ inline: true, swatches: seatLegend }] },
                            source: EXPORT_SOURCE,
                          }}
                          colorOf={distColor} colorKey={themeName} tooltip={distTip} />
            ) : <div className="amap amap-loading" style={{ height: 640 }}>載入地圖…</div>}
          </Figure>
          <p>
            國民黨在重疊選區從 {kWon22} 席降到 {kWon26} 席，掉席的選區集中在北北桃與中彰，但也有不少重疊選區席次不變甚至增加。接下來依序回答四個問題：國民黨的支持者有沒有讓票（第 2 節）？票沒有少，席次為什麼會掉（第 3 節）？把門檻墊高的是誰（第 4 節）？國民黨有沒有讓提名（第 5 節）？反過來，民眾黨的選民縣市長有沒有投藍營（第 6 節）？最後把掉的 {lostSeats} 席一席一席歸因（第 7 節）。
          </p>
        </Section>

        <Section id="votes" n={2} title="讓票？三個檢查">
          <p>如果國民黨的支持者把議員票讓給民眾黨，資料上應該看得到三件事：</p>
          <ol>
            <li>有民眾黨參選的選區，國民黨的票變少。</li>
            <li>在同一個選區裡，民眾黨長得多的地方，國民黨掉得多。</li>
            <li>和民眾黨沒有參選的選區相比，國民黨長得比較慢。</li>
          </ol>
          <p>以下逐一檢查。</p>

          <h3 className="a-h3">檢查一：國民黨的票有沒有變少？</h3>
          <p>
            <strong>沒有。</strong>{data.counts.overlap} 個重疊選區加總，國民黨的議員票從 {fmtWan(ov["22"].camps.K.votes)} 增加到 {fmtWan(ov["26"].camps.K.votes)}（{fmtSignedPct(pct(ov, "K"))}）；兩屆都由國民黨提名的同一批候選人，合計多了 {fmtPct(cs.overlap.same)}。民眾黨多出的 {fmtWan(dv(ov, "T"))} 票，規模對上的是其他政黨與無黨籍少掉的 {fmtWan(-dv(ov, "O"))} 票。
          </p>
          <Figure title={`圖 2　重疊選區的國民黨票數持平；民眾黨多出的 ${fmtWan(dv(ov, "T")).replace(" ", "")}票，對上無黨籍與小黨少掉的 ${fmtWan(-dv(ov, "O")).replace(" ", "")}票`}
                  note={`${data.counts.overlap} 個重疊選區合計，2022 → 2026 各陣營議員得票的增減。條上小字為兩屆得票與增減率。`}>
            <Bars rows={campRows(ov)} ariaLabel="重疊選區各陣營得票增減" />
          </Figure>
          <p>
            這裡看的是票數，不是得票率。投票率從 {fmtPct(turn(ov, "22"))} 升到 {fmtPct(turn(ov, "26"))}，民進黨多了 {fmtWan(dv(ov, "D"))} 票（{fmtSignedPct(pct(ov, "D"))}），總票數變多，國民黨的得票率自然下降，但票沒有變少。
          </p>
          <p>
            也有人拿民眾黨 2024 年的不分區政黨票當基準：這些選區當時合計 {fmtWan(tpl24)} 票，2026 年議員票只有 {fmtWan(ov["26"].camps.T.votes)}，於是說差額是國民黨讓的。這個基準不對。民眾黨的地方組織弱，不分區催得出的票，議員選舉催不出來。拿同一種選舉相比，民眾黨的議員票是從 2022 年的 {fmtWan(ov["22"].camps.T.votes)} 長到 {fmtWan(ov["26"].camps.T.votes)}。
          </p>

          <h3 className="a-h3">檢查二：民眾黨長起來的地方，國民黨有沒有掉？</h3>
          <p>
            總數持平，也可能是國民黨選民讓了票、又從別處補回來。要分辨，得比同一個選區裡的村里：如果有讓票，民眾黨長得多的村里，國民黨應該掉得多。我們把 {fmtInt(data.slopes.villages)} 個村里依「民眾黨的成長比所在選區平均高多少」排序，比較最多與最少的各兩成。
          </p>
          <Figure title="圖 3　民眾黨長得最多的村里，多出的票來自無黨籍、小黨與新投票者；國民黨幾乎不動"
                  note={<>每 100 位選舉人中，各方 2022 → 2026 得票的變化：民眾黨成長最多的兩成村里（{fmtInt(cx.villages)} 個），減去成長最少的兩成。先扣除各選區的平均變化，再以選舉人數加權，所以比較的是同一選區內部的差異。各列加總約為 0。</>}>
            <Bars rows={contrastRows} domain={[-3, 4]} ariaLabel="民眾黨成長最多與最少的村里，各方得票變化的差距" />
          </Figure>
          <p>
            <strong>沒有。</strong>民眾黨長得最多的村里，每 100 位選舉人多拿 {cx.T.toFixed(1)} 票；同一批村里，國民黨只少 {Math.abs(cx.K).toFixed(1)} 票，少掉的主要是其他政黨與無黨籍（{Math.abs(cx.O).toFixed(1)} 票）和原本不去投票的人（{Math.abs(cx.N).toFixed(1)} 人）。民進黨反而多了 {cx.D.toFixed(1)} 票。
          </p>
          <p>
            逐區看也一樣。我們算每一區「民眾黨在一個村里多拿 1 票，國民黨跟著變動幾票」：−1 像是整批轉移，0 代表兩者無關。
          </p>
          <Figure title={`圖 4　多數選區看不到國民黨的票流向民眾黨；明顯流失的 ${negD.length} 區，國民黨只在 ${negLoss.length} 區少了席次`}
                  note={`每個點是一個重疊選區（以選舉人數加權的迴歸係數）。村里少的小選區（例如金門、澎湖）數值不穩定。`}>
            <Legend items={[{ color: lossColor(theme), label: "國民黨比 2022 年少席" }, { color: quietColor(theme), label: "國民黨席次未減" }]} />
            <DotStrip dots={stripDots} domain={[-2.4, 2.2]} ticks={[-2, -1, 0, 1, 2]}
                      axisLabels={["國民黨跟著少", "國民黨反而多"]}
                      band={{ from: -2.4, to: NEG, label: `明顯跟著少（${negD.length} 區）` }}
                      ariaLabel="各重疊選區：民眾黨在村里多拿 1 票時，國民黨跟著變動的票數" />
          </Figure>
          <p>
            {withSlopes.length} 區中有 {midN} 區落在 −0.5 到 +0.5 之間。明顯跟著少的 {negD.length} 區，國民黨只在 {negLoss.length} 區少了席次（{negLoss.map((d) => `${d.label}：${causeOf(d.key)}`).join("；")}），而且民眾黨在其中 {negD.length - negTppWin.length} 區根本沒有人當選。
          </p>

          <h3 className="a-h3">檢查三：跟民眾黨沒參選的選區比，國民黨有沒有長得比較慢？</h3>
          <p>
            這是最容易被質疑的一點。民眾黨 2026 年沒有提名的 {data.counts.control} 個對照區，國民黨長了 {fmtPct(pct(ct, "K"))}；就算把這些選區 2022 年那 {fmtWan(ct["22"].camps.T.votes)} 張民眾黨票全算給國民黨，也還有 {fmtPct(ctAdj)}，都比重疊區的 {fmtPct(pct(ov, "K"))} 高。但對照區其實有兩種：{cs.never.n} 區民眾黨兩屆都沒參選；{cs.left.n} 區民眾黨 2022 年有參選、2026 年退出。
          </p>
          <Figure title={`圖 5　差距來自民眾黨退出的 ${cs.left.n} 區；民眾黨從未參選的選區，國民黨沒有長得比較好`}
                  note={<>「同一批候選人」指兩屆都由國民黨提名、在同一選區參選的人，排除提名人數增減與換黨的影響。條上小字為六都選舉人的比例與民進黨的得票成長，用來看三組選區的環境像不像。</>}>
            <div className="a-two">
              <div><div className="a-sub">國民黨總得票的變化</div>
                <Bars rows={splitRows("total")} domain={splitDomain} ariaLabel="三組選區國民黨總得票的變化" /></div>
              <div><div className="a-sub">同一批國民黨候選人的得票變化</div>
                <Bars rows={splitRows("same")} domain={splitDomain} ariaLabel="三組選區同一批國民黨候選人的得票變化" /></div>
            </div>
          </Figure>
          <p>
            民眾黨<strong>從未參選</strong>的選區，國民黨沒有長得比較好：總得票 {fmtSignedPct(gK(cs.never))}，同一批候選人 {fmtSignedPct(cs.never.same)}。不過這組多在六都以外，民進黨也只長 {fmtPct(cs.never.dpp, 0)}，環境和重疊區不同。
          </p>
          <p>
            差距來自民眾黨<strong>退出</strong>的 {cs.left.n} 區。這組和重疊區最像（六都占 {fmtPct(cs.left.six, 0)}，民進黨同樣 {fmtSignedPct(cs.left.dpp, 0)}），國民黨卻長了 {fmtPct(gK(cs.left))}。一部分是組成改變：2022 年以無黨籍或其他政黨參選、2026 年改由國民黨提名的人帶進 {fmtWan(cs.left.switch_in)} 票，提名也從 {cs.left.nominees[0]} 人增為 {cs.left.nominees[1]} 人。但同一批候選人仍長了 {fmtPct(cs.left.same)}，比重疊區高 {((cs.left.same - cs.overlap.same) * 100).toFixed(1)} 個百分點（只比同縣市的選區，是 {(-data.control_split.same_county_gap.left * 100).toFixed(1)} 個百分點）。民眾黨不在的地方，國民黨確實長得多。
          </p>
          <p>
            <strong>但這不是讓票。</strong>第一，民眾黨退出的是打不贏的選區：它在這 {cs.left.n} 區 2022 年有 {data.control_split.left_tpp22[0]} 位候選人，只有 {data.control_split.left_tpp22[1]} 人當選。第二，民眾黨原本的選民多數沒有轉投國民黨：在這些選區的村里，每少 1 張民眾黨的票，國民黨只多 {lf.K.toFixed(2)} 票，民進黨多 {lf.D.toFixed(2)}、其他候選人多 {lf.O.toFixed(2)}（合計超過 1，是因為這些村里去投票的人也變多）。國民黨在這裡多長的部分從哪裡來，資料分不出來；可以確定的是，重疊區國民黨<strong>原有</strong>的票沒有流失，少長的是<strong>可能多拿</strong>的票。
          </p>
          <p>
            這些可能多拿的票值多少席？假設民眾黨在重疊選區都沒有參選，它的票照退出選區的比例分給各方（國民黨 {fmtPct(flowShare.K, 0)}、民進黨 {fmtPct(flowShare.D, 0)}、其他 {fmtPct(flowShare.O, 0)}），國民黨會多 {nts.split[0]} 席，其中 {nts.split[1]} 席在它掉席的選區；把民眾黨的票全部給國民黨、不可能達到的上限，則是 {nts.all_kmt[0]} 席（掉席選區 {nts.all_kmt[1]} 席）。這是多了一個競爭者的代價，不是國民黨的支持者把票讓出去。
          </p>

          <div className="a-takeaway">
            <strong>小結</strong>
            <ol>
              <li>國民黨的票沒有變少。</li>
              <li>民眾黨長起來的地方，國民黨沒有跟著掉；民眾黨的新票來自無黨籍、小黨與新投票者。</li>
              <li>跟民眾黨退出的選區比，國民黨少長了一截，但那是可能多拿的票，不是原有的票；換算成席次，在掉席的選區約值 {nts.split[1]} 席。</li>
            </ol>
            <p>國民黨原有的票沒有讓出去，席次卻少了。下一節看原因。</p>
          </div>
        </Section>

        <Section id="threshold" n={3} title="門檻：票沒有少，席次為什麼會掉">
          <p>
            議員選舉一區選出好幾席，能不能當選，看的是能不能跨過<strong>當選門檻</strong>，也就是最後一名當選人的票數。很多議員長年靠固定的組織票，票數維持在一定水準，甚至隨著支持者凋零慢慢下滑。這種候選人，只要門檻上升，就會被擠出去。所以這一節不看政黨總票，看候選人自己的票和門檻。
          </p>
          <Figure title={`圖 6　民眾黨有提名的選區，當選門檻漲了 ${fmtPct(inc.overlap.threshold)}；國民黨現任自己的票，兩組差不多`}
                  note={<>各選區 2022 → 2026 變化的中位數。門檻是最後一名當選人的票數；國民黨現任指 2022 年在同一選區當選、2026 年以國民黨提名再選的議員（重疊區 {inc.overlap.n} 人、對照區 {inc.control.n} 人）。</>}>
            <div className="a-two">
              <div><div className="a-sub">當選門檻的變化</div>
                <Bars rows={thrRows("threshold")} domain={[0, 0.12]} ariaLabel="當選門檻變化" /></div>
              <div><div className="a-sub">國民黨現任議員自己得票的變化</div>
                <Bars rows={thrRows("own")} domain={[0, 0.12]} ariaLabel="國民黨現任議員得票變化" /></div>
            </div>
          </Figure>
          <p>
            兩組現任議員自己的票都多了約 3%，但重疊區的門檻漲得快得多。兩組的落選人數一樣：重疊區 {inc.overlap.n} 人中 {inc.overlap.lost.length} 人，對照區 {inc.control.n} 人中 {inc.control.lost.length} 人。差別在落選的原因。我們把落選者分成三類：
          </p>
          <ul className="a-list">
            <li><strong>票沒掉</strong>：自己的票比 2022 年減少不到 5%，是門檻漲上去才落選。</li>
            <li><strong>票掉了，但仍超過 2022 年的門檻</strong>：門檻沒漲的話，仍會當選。</li>
            <li><strong>票掉到 2022 年的門檻以下</strong>：就算門檻不動，也會落選。</li>
          </ul>
          <p>前兩類放在 2022 年的條件下會當選，算「有實力」；第三類是實力不足。</p>
          <Figure title={`圖 7　同樣 17 人落選：重疊區 ${capable("overlap")} 人是被門檻擠掉的，對照區多是自己掉票`}
                  note="2022 年在同一選區當選、2026 年以國民黨提名再選而落選的議員。">
            <Legend items={KINDS.map((k) => ({ color: kindColor[k], label: KIND_LABEL[k] }))} />
            <StackBars rows={stackRows} unit=" 人" ariaLabel="國民黨現任落選者的類型" />
          </Figure>
          <p>
            對照區 {kindN("control", "below")} 人屬於第三類，是組織票自己流失，門檻沒怎麼動，他們一樣會落選。重疊區則有 {capable("overlap")} 人有實力卻落選。下圖逐一畫出重疊區這 {inc.overlap.lost.length} 人自己的票和門檻：實線是自己四屆的得票，虛線是門檻；最後一屆實線落在虛線下方，就是落選，旁邊標出差幾票。
          </p>
          <Figure title={`圖 8　重疊區 ${inc.overlap.lost.length} 位落選的國民黨現任：${kindN("overlap", "held")} 人的票沒掉，是門檻漲過了他們`}
                  note="縱軸以各人 2022 年的得票為基準，所有小圖同一比例：實線持平，就代表票數和 2022 年一樣。2014、2018 年為同縣市的得票，沒有點代表該屆未在同縣市參選。門檻只畫 2022、2026 兩屆。">
            <div className="chart-legend">
              <span><span className="line-key" style={{ borderColor: campColor(theme, "K") }} aria-hidden />自己的得票</span>
              <span><span className="line-key dashed" style={{ borderColor: thrColor }} aria-hidden />當選門檻（最後一名當選者的票）</span>
              <span><span className="line-key" style={{ borderColor: lossColor(theme), width: 2, height: 12, borderTop: "none", borderLeft: `2px solid ${lossColor(theme)}` }} aria-hidden />差多少票落選</span>
            </div>
            {KINDS.map((k) => (
              <div key={k} className="a-group">
                <div className="a-sub"><span className="key" style={{ background: kindColor[k] }} aria-hidden />{KIND_LABEL[k]}（{kindN("overlap", k)} 人）</div>
                <SmallMultiples panels={loserPanels(k)} years={["2014", "2018", "2022", "2026"]} base={2}
                                ownColor={campColor(theme, "K")} barColor={thrColor} gapColor={lossColor(theme)}
                                ariaLabel={KIND_LABEL[k]} />
              </div>
            ))}
          </Figure>
          <p>
            第一組的 {kindN("overlap", "held")} 人，2026 年的票和 2022 年差不多，甚至更多，但門檻漲得更快。其中同區有民眾黨新當選的是 {heldT.map((x) => `${x.label} ${x.name}`).join("、")}，是「民眾黨占掉一席、把門檻墊高」最直接的例子。另外 {heldNoT.length} 人（{heldNoT.map((x) => `${x.label} ${x.name}`).join("、")}）同區沒有民眾黨新當選，門檻是被民進黨或國民黨自己的新人墊高的。
          </p>
          <p>
            第二、三組是自己的票明顯下滑。{qin && <>{qin.name}從 2014 年的 {fmtInt(qin.hist![0]!)} 票一路降到 {fmtInt(qin.v26)} 票，是組織票長年流失的典型；</>}{steep.map((x) => x.name).join("、")} 2026 年都比 2022 年少了兩成五以上。第三組的 {kindN("overlap", "below")} 人，就算門檻不動也會落選。對這些人來說，民眾黨進場最多只是讓本來就在線邊的人更快被擠下。那麼，門檻到底是誰墊高的？
          </p>
        </Section>

        <Section id="seats" n={4} title="誰把門檻墊高：民眾黨、民進黨，還是國民黨自己">
          <p>
            門檻是最後一名當選人的票數，它會上升，是因為有票更多的新人擠進了當選名單。民眾黨在 {data.counts.overlap} 個重疊選區共當選 {replacement.wins} 席，2022 年只有 {ov["22"].camps.T.won} 席。假設某位民眾黨當選人沒有參選、他的票也沒有流向任何人，那一席會由名次最近的非民眾黨落選者遞補：{replacement.next.K} 席是國民黨、{replacement.next.D} 席是民進黨、{replacement.next.O} 席是其他政黨與無黨籍。
          </p>
          <p>
            國民黨遞補的 {replacement.next.K} 席，多數在國民黨守住 2022 年席次的選區，是「多搶一席沒搶到」，不是失去原有的席次。在國民黨真正比 2022 年少席的選區，這種情形只有 {replacement.kInLoss} 席：
          </p>
          <Figure title={`圖 9　國民黨少席、且由國民黨遞補民眾黨席次的 ${replacement.lossDetail.length} 區：多數另有主因`}
                  note="條長為民眾黨（排最後的）當選人領先國民黨遞補者的幅度。顏色為第 7 節逐席查證後的主要原因。">
            <Legend items={[
              { color: groupColor.before, label: "投票前就已發生" },
              { color: groupColor.tpp, label: "與民眾黨有關" },
              { color: groupColor.dpp, label: "民進黨多拿" },
              { color: groupColor.own, label: "國民黨自身" },
            ]} />
            <Bars rows={lossRows} domain={[0, Math.max(...lossRows.map((r) => r.value))]} ariaLabel="民眾黨當選人與國民黨遞補者的差距" />
          </Figure>
          <p>
            真正「壓線」——民眾黨拿最後一席、第一位落選者是國民黨——的只有 {replacement.tight} 區（{replacement.tightList.join("、")}）{replacement.tightList.filter((l) => !replacement.lossDetail.some((x) => x.d.label === l)).map((l) => `，其中${l}國民黨的席次並沒有減少`).join("")}。圖 9 的其他幾區，民眾黨當選人領先很多，或國民黨在投票前就已因官司、改掛無黨籍而失去那一席，民眾黨只是剛好排在前面。
          </p>
          <p>
            {caseD.label}選區是最典型的例子。國民黨現任{caseLoser.name}自己的票從 {fmtInt(caseLoser.v22)} 增加到 {fmtInt(caseLoser.v26)}，但民眾黨的{caseT?.name}拿下最後一席，門檻漲到 {fmtInt(caseLoser.t26)}，{caseLoser.name}差 {fmtInt(caseLoser.t26 - caseLoser.v26)} 票落選。如果{caseT?.name}的票是國民黨選民讓的，那麼她成長越多的村里，國民黨應該掉得越多。實際上剛好相反：
          </p>
          <Figure title={`圖 10　${caseD.label}選區：民眾黨成長越多的村里，國民黨掉得越少，其他候選人掉得越多`}
                  note={`每個點是一個村里（${casePts.length} 個），單位為每 100 位選舉人的得票變化（2022 → 2026）。虛線為以選舉人數加權的迴歸線。`}>
            <div className="a-two">
              <div><div className="a-sub" style={{ color: campColor(theme, "K") }}>國民黨</div>
                <Scatter points={casePts.map((v) => ({ x: v[3], y: v[1] }))} color={campColor(theme, "K")} fit={caseFit(1)}
                         domain={caseDomain} xTitle="民眾黨的變化" yTitle="國民黨的變化" note={`斜率 ${fmtCoef(caseFit(1).b)}`}
                         ariaLabel={`${caseD.label}選區各村里：民眾黨與國民黨的變化`} /></div>
              <div><div className="a-sub" style={{ color: otherColor(theme) }}>其他政黨與無黨籍</div>
                <Scatter points={casePts.map((v) => ({ x: v[3], y: v[4] }))} color={otherColor(theme)} fit={caseFit(4)}
                         domain={caseDomain} xTitle="民眾黨的變化" yTitle="其他與無黨籍的變化" note={`斜率 ${fmtCoef(caseFit(4).b)}`}
                         ariaLabel={`${caseD.label}選區各村里：民眾黨與其他候選人的變化`} /></div>
            </div>
          </Figure>
          <p>
            這區國民黨的總票數幾乎持平（{fmtInt(caseD.b22!.K.votes)} → {fmtInt(caseD.b26.K.votes)}），民眾黨的票主要從其他候選人那裡來。這一席是民眾黨用自己動員的票贏走的，是競爭，不是犧牲。
          </p>
          <p>
            民進黨的票暴增，本身不會拉高門檻。議員選舉每人只投一票，民進黨的票若灌在本來就穩上的候選人身上，只是多出來的票，不會改變誰是最後一名；只有民進黨把多出來的票轉成<strong>多一席</strong>，才會擠掉別人。重疊選區裡民進黨得票增加的有 {dUp} 區，但多拿席次的只有 {dSeatUp.length} 區。國民黨同時少席的有 {dSeatUpKLoss.length} 區（{dSeatUpKLoss.map((d) => d.label).join("、")}），但逐席查下來，民進黨是主要原因的只有 {byKind("dpp")} 席，另有 {byKind("both")} 席是民進黨與民眾黨都有份；其他幾區國民黨在投票前就已失去席次，或是自己掉票。
          </p>
          <p>
            換句話說，門檻是民眾黨、民進黨和國民黨自己的新人一起墊高的。民眾黨直接把一位票沒掉的國民黨現任擠下來的，只有 {heldT.map((x) => x.name).join("、")} 這 {heldT.length} 位。
          </p>
        </Section>

        <Section id="nominate" n={5} title="讓提名？國民黨有沒有把位子讓出來">
          <p>
            第二種犧牲是少提名。重疊選區裡，國民黨 2026 年提名人數比 2022 年當選席次還少的有 {cutNominees.length} 區：
            {cutNominees.map((d, i) => <span key={d.key}>{d.label}（{d.b22!.K.won} 席 → 提名 {d.b26.K.n} 人）{i < cutNominees.length - 1 ? "、" : ""}</span>)}。少提名的位子，票倉被誰接走？我們比對沒有續選的國民黨議員在 2022 年的村里得票分布，和 2026 年新人的分布。
          </p>
          <Figure title="圖 11　退場者的票倉多由家人或國民黨新人接手；明顯由民眾黨接收的只有臺南市第1選區"
                  note="村里得票率分布的相關係數，1 代表兩人的票在各村里的分布完全一樣。顏色為新人的黨籍；尚文凱雖為民眾黨，是國民黨籍副議長的妻子。">
            <Legend items={CAMPS.map((c) => ({ color: campColor(theme, c), label: CAMP_SHORT[c] }))} />
            <Bars rows={succRows} domain={[0, 1]} ariaLabel="票倉接收相關係數" />
          </Figure>
          <ul className="a-list">
            <li>
              <strong>臺南市第1選區是唯一有新聞明確寫「禮讓」的。</strong>國民黨只提名現任的蔡育輝，報導寫是禮讓民眾黨的陳詩薇
              <Src ids={["nextapple-tn1", "ltn-tn1"]} data={data} />。國民黨 2022 年第三位候選人的票倉，和陳詩薇的分布高度重疊（{tnSucc?.r.toFixed(2)}）。但這區應選席次同時從 6 席減為 5 席，而原本那一席的主人張世賢，2023 年就因議長選舉跑票被國民黨開除，2024 年病逝
              <Src ids={["kmt-expel", "newtalk-zhang"]} data={data} />。國民黨讓的是「搶第二席的機會」，不是一位現任議員。
              {tn1?.b22 && <>國民黨在這區的得票從 {fmtInt(tn1.b22.K.votes)} 降到 {fmtInt(tn1.b26.K.votes)}。</>}
            </li>
            <li>
              <strong>金門縣第1選區是反過來的例子。</strong>民眾黨的尚文凱是國民黨籍副議長歐陽儀雄的妻子；歐陽儀雄受排黑條款限制不能參選，由她代夫出征，最後落選
              <Src ids={["ltn-kinmen", "mirror-ouyang"]} data={data} />。兩人票倉的相關係數高達 {km1?.r.toFixed(2)}。這是國民黨地方家族借民眾黨的名義參選，不是國民黨讓給民眾黨。
            </li>
            <li>
              <strong>桃園市第1選區</strong>：副議長李曉鐘退休，女兒李凱倫以無黨籍參選並當選<Src ids={["udn-ty1"]} data={data} />。票倉給了家人，不是民眾黨。
            </li>
            <li>
              <strong>新北市第8選區</strong>：應選席次從 10 席減為 9 席，江怡臻宣布不連任<Src ids={["ettoday-chiang"]} data={data} />，她的票倉主要由國民黨的林金結接收。
            </li>
            <li>
              <strong>彰化縣第1選區</strong>：應選席次從 13 席減為 12 席，葉永清沒有登記參選。他的票倉一部分給了國民黨新人黃千宴，一部分給了民眾黨吳韋達，算是部分符合。
            </li>
          </ul>
          <p>
            家族接棒在這裡反覆出現：退場議員的票倉交給家人，家人卻常以無黨籍、甚至民眾黨的名義參選。這在帳面上會算成國民黨少一席，但票並沒有離開原本的家族。
          </p>
        </Section>

        <Section id="mayors" n={6} title="反過來看：民眾黨的選民，縣市長投給誰">
          <p>
            合作是雙向的。前面問的是國民黨有沒有把議員票讓給民眾黨；反過來，議員投給民眾黨的選民，縣市長有沒有投給藍營的候選人？本文把國民黨提名的縣市長候選人當作藍白方；新竹市、嘉義市國民黨沒有提名，改用民眾黨出身的高虹安與民眾黨的張啓楷。
          </p>
          <p>
            選票是祕密的，只能從村里推估：議員票投給民眾黨比例較高的村里，藍白方縣市長候選人的得票是不是也比較高。這種推估對得票少的小黨並不穩定，所以用兩種做法互相檢查：一是用全縣市所有的村里；二是只比同一個議員選區裡的村里，再用全縣市的實際票數校正。兩種做法接近的縣市，結論才算可靠。這裡只列民眾黨議員票超過 1 萬票的 {data.mayors.length} 個縣市。
          </p>
          <Figure title={`圖 12　民眾黨的議員選民，在 ${mayorN("high")} 個縣市多數投給藍白方的縣市長候選人；新竹縣多數沒有，另有 ${mayorN("unclear")} 個縣市無法確定`}
                  note="橫軸是民眾黨議員選民投給藍白方縣市長候選人的估計比例。空心點：用全縣市所有村里推估；實心點：只比同一議員選區內的村里，再以全縣市票數校正。超出 0–100% 的估計畫在邊界上。括號內為該候選人的當選與否。">
            <div className="chart-legend">
              {MAYOR_CLASSES.map((k) => <span key={k}><span className="key" style={{ background: mayorColor[k] }} aria-hidden />{MAYOR_LABEL[k]}（{mayorN(k)}）</span>)}
            </div>
            <RangeRows rows={mayorRows} ariaLabel="各縣市民眾黨議員選民投給藍白方縣市長候選人的估計比例" />
          </Figure>
          <p>
            兩種做法一致、而且多數投給藍白方的，有{mayorList("high")}。這些地方，議員投民眾黨的人，縣市長大多跟著投藍營。
          </p>
          <p>
            不一樣的地方有兩個。<strong>彰化縣</strong>大約只有一半：2022 年以民眾黨籍當選彰化縣議員的陳重嘉，這次以無黨籍參選縣長；用全縣市村里推估，有相當一部分民眾黨的議員選民投給了藍綠以外的候選人，很可能就是他。國民黨的魏平政最後落選。<strong>新竹縣</strong>兩種做法都顯示，民眾黨的議員選民多數沒有投國民黨的徐欣瑩，她也落選了。
          </p>
          <p>
            {mayorList("unclear")}兩種做法的結果差很多，資料無法下結論，本文不判斷這些縣市的合作好壞。
          </p>
          <p>
            藍白合在縣市長層級，並不是每個地方都一樣緊密。這也再一次說明，民眾黨的選民不會自動變成國民黨的票：同一位選民，議員投民眾黨，縣市長卻可能投給別人。
          </p>
        </Section>

        <Section id="causes" n={7} title={`總帳：${lostSeats} 席，一席一席看`}>
          <p>
            國民黨在重疊選區 2022 年當選 {kWon22} 席，2026 年當選 {kWon26} 席。逐區看，掉席的選區有 {lossDistricts.length} 區、共 {lostSeats} 席（另有 {gained} 席是在其他選區多拿的）。我們把前面幾節的證據合起來，替每一席找主要原因：先看投票前就已經發生的事，再看選票競爭。
          </p>
          <Figure title={`圖 13　國民黨在重疊選區掉的 ${lostSeats} 席：${beforeVote} 席在投票前就已發生，與民眾黨有關的 ${byKind("tpp") + byKind("both")} 席`}
                  note="灰色：投票前就已失去或轉手的席次；其餘為選票競爭。小字為該類的選區。">
            <Legend items={[
              { color: groupColor.before, label: "投票前就已發生" },
              { color: groupColor.tpp, label: "與民眾黨有關" },
              { color: groupColor.dpp, label: "民進黨多拿" },
              { color: groupColor.own, label: "國民黨自身" },
            ]} />
            <Bars rows={causeRows} ariaLabel="國民黨掉席原因" />
          </Figure>
          <p>
            投票前就發生的有 {beforeVote} 席。最大宗是<strong>官司與開除</strong>（{byKind("legal")} 席）：議員因賄選當選無效、助理費案定讞解職，或在 2022 年底議長選舉跑票後被開除。國民黨中常會 2023 年 1 月一次開除了 {data.expelled.length} 名議員
            <Src ids={["kmt-expel"]} data={data} />，其中 {data.expelled.filter((e) => e.overlap).length} 人在重疊選區（{data.expelled.filter((e) => e.overlap).map((e) => e.name).join("、")}）。其次是<strong>改掛無黨籍</strong>：有的是家人以無黨籍接棒，有的是現任議員自己改以無黨籍參選。
          </p>
          <p>
            選票競爭造成的 {lostSeats - beforeVote} 席裡，國民黨自己掉票或新人不夠強的有 {byKind("own")} 席，最多；輸給民眾黨的 {byKind("tpp")} 席加上民眾黨、民進黨都有份的 {byKind("both")} 席，合計 {byKind("tpp") + byKind("both")} 席；民進黨多拿的 {byKind("dpp")} 席。
          </p>
          <p>
            這個分類是逐席判斷的。另一種檢查方式是直接改數字：把民眾黨或民進黨的得票率縮回 2022 年，重新排名，看國民黨能拿回幾席。
          </p>
          <Figure title={`圖 14　就算民眾黨的得票率回到 2022 年，國民黨在掉席的選區也只拿回 ${cfIn("T")} 席`}
                  note={<>只計掉席的 {lossDistricts.length} 區、且最多拿回掉的席數；小字為 54 區全部合計（含國民黨本來沒掉席、但會多拿的選區）。做法：把該黨 2026 年每位候選人的票等比例縮放，使全黨得票率回到 2022 年水準，再重新排名。</>}>
            <Bars rows={cfRows} ariaLabel="反事實席次" />
          </Figure>
          <p>
            把民眾黨的得票率縮回 2022 年，國民黨在掉席的選區能拿回 {cfIn("T")} 席；把民進黨縮回 2022 年，能拿回 {cfIn("D")} 席。兩種算法的結論一致：民眾黨的崛起確實讓國民黨少了幾席，但第 2 節顯示這些票不是國民黨讓出來的，而是民眾黨從無黨籍、小黨與新投票者那裡拿到的。
          </p>

          <h3 className="a-h3">逐席明細與新聞來源（{data.causes.length} 筆）</h3>
          <div className="a-table-wrap">
            <table className="a-table">
              <thead><tr><th>選區</th><th>分類</th><th>國民黨席次</th><th>說明</th></tr></thead>
              <tbody>
                {data.causes.map((c, i) => {
                  const d = byKey.get(c.district);
                  return (
                    <tr key={i}>
                      <td>{c.label}</td>
                      <td><span className="key" style={{ background: groupColor[CAUSE_GROUP[c.kind]] }} aria-hidden />{data.cause_label[c.kind]}</td>
                      <td className="num">{d?.b22 ? `${d.b22.K.won} → ${d.b26.K.won}` : ""}</td>
                      <td>{c.note} <Src ids={c.sources} data={data} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <h3 className="a-h3">2022 年以國民黨籍當選、2026 年改以其他身分參選（{data.switched.length} 人）</h3>
          <div className="a-table-wrap">
            <table className="a-table">
              <thead><tr><th>選區</th><th>議員</th><th>2022</th><th>2026</th></tr></thead>
              <tbody>
                {data.switched.map((s) => (
                  <tr key={s.name}><td>{s.label}</td><td>{s.name}</td><td className="num">國民黨 {fmtInt(s.votes22)}・當選</td>
                    <td className="num">{s.party26} {fmtInt(s.votes26)}・{s.won26 ? "當選" : "落選"}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="a-fig-note">
              苗栗縣第4、花蓮縣第1、高雄市第7 三區雖有現任改掛無黨籍，國民黨的帳面席次並沒有減少，所以不在上面的 {lostSeats} 席裡。謝國榮、曾俊傑屬於 2023 年被開除的議員<Src ids={["cna-hsieh", "nextapple-tseng"]} data={data} />；同樣被開除的臺南市第7選區李鎮國沒有續選，由兒子李秉倫以國民黨籍參選<Src ids={["ltn-li"]} data={data} />。陳重文一審有罪後遭國民黨停權，改以無黨籍參選<Src ids={["udn-chen"]} data={data} />。
          </p>
        </Section>

        <Section id="conclusion" n={8} title="結論">
          <p>
            回到開頭的問題，用「國民黨必須付出了什麼」的標準來看：
          </p>
          <ul className="a-list">
            <li><strong>讓票：沒有。</strong>國民黨在重疊選區的總得票多了 {fmtPct(pct(ov, "K"))}；民眾黨成長最多的村里，國民黨每 100 位選舉人只少 {Math.abs(cx.K).toFixed(1)} 票，民眾黨的新票主要來自無黨籍、小黨與原本不投票的人。民眾黨退出的選區，國民黨長得比較多，代表民眾黨參選讓國民黨少拿了一些「可能多拿」的票，在掉席的選區約值 {nts.split[1]} 席；但那不是國民黨原有的票。</li>
            <li><strong>席次為什麼掉：門檻。</strong>民眾黨進場後，重疊選區的當選門檻漲了約一成。最容易被擠下的，是靠固定組織票、票數在線邊甚至一路下滑的國民黨議員；17 位落選現任中，{kindN("overlap", "below")} 位自己的票就已經掉到 2022 年的門檻以下。</li>
            <li><strong>誰墊高門檻：不只民眾黨。</strong>票沒掉卻被擠掉的 {kindN("overlap", "held")} 人中，同區是民眾黨新拿一席的只有 {heldT.map((x) => x.name).join("、")}；其餘是民進黨或國民黨自己的新人。</li>
            <li><strong>讓提名：只有一區。</strong>臺南市第1選區少提名一席，讓的是搶第二席的機會，不是一位現任議員。</li>
            <li><strong>反過來的合作也不一致。</strong>民眾黨的議員選民，縣市長在{mayorList("high")}多數投給藍白方，但在彰化縣只有約一半，在新竹縣多數沒有。民眾黨的選民不會自動變成國民黨的票。</li>
          </ul>
          <p>
            國民黨掉的 {lostSeats} 席，主要原因在自己身上：官司、開除與家族接棒，讓 {beforeVote} 席在投票前就已經失去或改掛無黨籍；其次是候選人自身票數下滑、新人不夠強，以及民進黨多拿的席次。民眾黨靠自己的票從國民黨手上贏走的，以主要原因計約 {byKind("tpp") + byKind("both")} 席，最寬鬆的算法也不超過 {replacement.kInLoss} 席。
          </p>
          <p>
            民眾黨這次的成長，是從無黨籍、小黨手上，以及動員原本不投票的人打下來的。對國民黨的議員來說，民眾黨是一個新的競爭者，而不是一個需要讓利的盟友。
          </p>
        </Section>

        <Section id="method" n={9} title="方法與限制">
          <ul className="a-list">
            <li><strong>選區範圍</strong>：只比較 2022 與 2026 年界線完全相同的一般議員選區。原住民選區、界線變動的選區不在內。</li>
            <li><strong>陣營</strong>：以候選人登記的黨籍分為國民黨、民進黨、民眾黨，其餘政黨與無黨籍合為一組。現任議員改掛無黨籍，會被算進「其他」。</li>
            <li><strong>村里分析</strong>：以各方得票（與未投票人數）占選舉人數的比例，計算 2022 → 2026 的變化，再扣掉所在選區的平均，只比較同一選區內部的差異。圖 3 比較民眾黨成長最多與最少的各兩成村里；圖 4 的數值是以選舉人數加權的迴歸係數。這只能看出「哪些地方的票一起變動」：如果國民黨選民在每個村里都平均讓了一點票，這個方法偵測不到，只會表現為國民黨全區成長偏慢；第 2 節用對照區分組來補這個盲點，但分組比較無法完全排除選區本身的差異。</li>
            <li><strong>對照區分組</strong>：對照區依民眾黨 2022 年有沒有在該區參選，分成「從未參選」與「退出」兩組。「同一批候選人」以姓名比對兩屆都由國民黨提名、在同一選區參選的人；同縣市比較是以縣市固定效果、按 2022 年得票加權的迴歸。「民眾黨沒有參選」的席次估計，把民眾黨每區的票依退出選區村里層級的比例分給各陣營（陣營內依得票比例），再重新排名；這是機械式的估計，實際選民的移動不會這麼整齊。</li>
            <li><strong>縣市長</strong>：民眾黨議員選民的縣市長投票是生態推論。做法一是在全縣市村里上，以藍白方候選人的得票率對議員各陣營得票率做無截距迴歸；做法二只用同一議員選區內的變異（選區固定效果），再以全縣市實際票數校正水準。兩者都以有效票加權；只列民眾黨議員票超過 1 萬票的縣市。兩種做法差距大的縣市，本文不下結論。</li>
            <li><strong>門檻與現任</strong>：門檻是最後一名當選人的票數；應選席次有變動的選區（例如彰化縣第1、臺南市第1）門檻不完全可比。2014、2018 年的得票以「姓名＋縣市」比對，換縣市參選或同名同姓可能漏配或誤配。</li>
            <li><strong>遞補與反事實</strong>都假設被移除或縮放的票不會流向別人，是機械式的估計。</li>
            <li><strong>票倉相關係數</strong>只代表票的地理分布重疊。在只有一兩個鄉鎮的選區，同鄉鎮的候選人本來就容易相關。</li>
            <li><strong>原因分類</strong>依新聞報導判斷，每一席只歸一類；有些席次同時有好幾個原因（例如新北市第6選區）。動機（例如少提名是不是為了禮讓）資料看不出來，只能依報導。</li>
            <li>2026 年結果{data.provisional ? "取自中選會開票網站，正式公報公布前仍可能變動" : "為中選會資料"}。分析程式為 <code>scripts/06_article_bluewhite.py</code>。</li>
          </ul>
        </Section>

        <Section id="sources" n={10} title="資料來源">
          <ul className="a-sources">
            <li>中央選舉委員會選舉資料庫：2022 年、2024 年選舉結果；2026 年為開票網站結果。</li>
            {Object.entries(data.sources).sort((a, b) => a[1].date.localeCompare(b[1].date)).map(([id, s]) => (
              <li key={id}>{s.outlet}（{s.date}）<a href={s.url} target="_blank" rel="noreferrer">{s.title}</a></li>
            ))}
          </ul>
        </Section>
      </article>
    </div>
  );
}
