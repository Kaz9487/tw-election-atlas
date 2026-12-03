// Map metrics: how each area's value is computed and coloured.
import { hexToRgb, lightnessRamp, mix, type RGB } from "./color";
import type { Candidate, District, DistrictKind, ElectionMeta, ElectionRow, HistoryIndex, HistoryRow, PopRow } from "./data";
import { isYesNo } from "./data";
import type { Theme } from "./theme";
import type { Geometry } from "geojson";

/** An outline's area in km² on the sphere, holes subtracted. */
export function areaKm2(g: Geometry): number {
  const R = 6371.0088, rad = Math.PI / 180;
  const ring = (r: number[][]) => {
    let s = 0;
    for (let i = 0; i + 1 < r.length; i++)
      s += (r[i + 1][0] - r[i][0]) * rad * (2 + Math.sin(r[i][1] * rad) + Math.sin(r[i + 1][1] * rad));
    return (Math.abs(s) * R * R) / 2;
  };
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  return polys.reduce((a, p) => a + p.reduce((b, r, i) => b + (i ? -1 : 1) * ring(r), 0), 0);
}

// Pale = low value, deep/saturated = high value, as in conventional election maps.
function seqSteps(hue: string, n: number, theme: Theme): string[] {
  const [l0, l1] = theme.seqL, [c0, c1] = theme.seqC;
  const t = (i: number) => (n === 1 ? 1 : i / (n - 1));
  return lightnessRamp(hue,
    Array.from({ length: n }, (_, i) => l0 + (l1 - l0) * t(i)),
    Array.from({ length: n }, (_, i) => c0 + (c1 - c0) * t(i)));
}

/** One side of a diverging scale, nearest the middle first. */
function divSteps(hue: string, n: number, theme: Theme): string[] {
  const [l0, l1] = theme.divL, [c0, c1] = theme.divC;
  const t = (i: number) => (n === 1 ? 1 : i / (n - 1));
  return lightnessRamp(hue,
    Array.from({ length: n }, (_, i) => l0 + (l1 - l0) * t(i)),
    Array.from({ length: n }, (_, i) => c0 + (c1 - c0) * t(i)));
}

// ---- basic statistics ------------------------------------------------------
export const AGE_BAND_LABELS = [
  ...Array.from({ length: 20 }, (_, i) => `${i * 5}–${i * 5 + 4}`),
  "100+",
];
const sum = (a: number[], from = 0, to = a.length) => a.slice(from, to).reduce((s, v) => s + v, 0);

export function popStats(p: PopRow, votingAge = 20) {
  const vaBand = votingAge / 5; // 20 -> band 4
  const male = sum(p.m), female = sum(p.f);
  const total = male + female;
  const band = (i: number) => p.m[i] + p.f[i];
  const bandsSum = (a: number, b: number) => Array.from({ length: b - a }, (_, k) => band(a + k)).reduce((s, v) => s + v, 0);
  // Median age, interpolated inside the 5-year band.
  let acc = 0, median = 0;
  for (let i = 0; i < p.m.length; i++) {
    const n = band(i);
    if (acc + n >= total / 2) {
      median = i * 5 + (n ? ((total / 2 - acc) / n) * 5 : 0);
      break;
    }
    acc += n;
  }
  return {
    total,
    male,
    female,
    households: p.households,
    sexRatio: female ? (male / female) * 100 : NaN,
    share65: total ? bandsSum(13, p.m.length) / total : NaN,
    share2039: total ? bandsSum(4, 8) / total : NaN,
    votingAgePop: bandsSum(Number.isInteger(vaBand) ? vaBand : Math.ceil(vaBand), p.m.length),
    medianAge: median,
  };
}

// ---- contests ----------------------------------------------------------------
/** One line in a result view: a candidate, or (above county level in a local
 *  election, where every county has its own candidates) a party's combined
 *  vote. idx lists the candidate indices (into meta.candidates) it sums. */
export interface Item {
  key: string;
  name: string;
  sub: string;
  color: string;
  /** Colour ramp key (party id; -1 for 其他政黨). */
  partyId: number;
  idx: number[];
  /** A candidate who won a seat. */
  elected?: boolean;
  /** Party totals: national vote share. */
  share?: number;
  /** Councillor candidates: the district kind whose valid ballots are the
   *  denominator (an area's ballots include other districts' kinds). */
  valid?: DistrictKind;
}

export interface Contest {
  /** Contests per county (mayors) or per district (councillors). */
  local: boolean;
  council: boolean;
  /** Districts elect one each (legislators): shown like a mayoral race. */
  single?: boolean;
  /** Township mayors: each township is a contest (counties and above show
   *  the townships won). */
  town?: boolean;
  /** Lines shown for an area: its county's candidates, its district's
   *  candidates (councillors), or the party totals. */
  itemsFor: (areaId: string) => Item[];
  /** What the winner map compares: itemsFor, but always the parties for
   *  councillors (several are elected per district). */
  mapItemsFor: (areaId: string) => Item[];
  /** Councillors inside a district: its parties' candidates added up, each
   *  independent on their own (what the winner map leads by there). */
  leaderFor?: (areaId: string) => Item[];
  /** Country-level lines: the candidates (president) or the parties (local). */
  top: Item[];
  /** Party totals of the candidates (local elections, councillors,
   *  legislators' district seats, the party list): what comparisons match. */
  parties?: Item[];
  /** True when the area lies inside a single contest (always, for president). */
  inContest: (areaId: string) => boolean;
  /** Councillors: the ordinary district an area lies in. */
  districtOf: (areaId: string) => District | undefined;
  /** Councillors: indigenous districts covering an area, with their candidates. */
  indigenousFor: (areaId: string) => { district: District; items: Item[] }[];
  /** Legislators: the party-list ballot's parties (政黨票). */
  listItems?: Item[];
  /** Seats by party in an area. Councillors: the council's make-up for a
   *  county and above (indigenous districts included), the ordinary
   *  district's for a township or village. Mayors: counties won, for a
   *  region or the country. Null otherwise. */
  seatsFor: (areaId: string) => Seats | null;
}

export interface SeatRow {
  /** The party (a party-total item). */
  item: Item;
  seats: number;
  nominated: number;
  /** Legislators: 「區域 36・原住民 3・不分區 13」 */
  detail?: string;
  /** Seats in the previous election (county and above). */
  prev?: number;
}

export interface Seats {
  /** Councillors' or legislators' seats, or the counties mayoral candidates won. */
  kind: "council" | "legislator" | "mayor" | "list";
  /** Legislators: seats by kind (區域 / 原住民 / 不分區). */
  byKind?: { district: number; indigenous: number; list: number };
  total: number;
  /** Year of the previous election compared with, and its total seats. */
  prevYear?: string;
  prevTotal?: number;
  /** Districts (councillors) or counties (mayors) counted. */
  districts: number;
  /** Mayors: what a seat is, 「縣市」 or 「鄉鎮市區」 (township mayors). */
  unit?: string;
  /** Parties with a candidate, most seats first. */
  rows: SeatRow[];
}

/** A second (third…) candidate of the same party in one race: ochre, plum,
 *  teal, olive — apart from the party colours. */
const SAME_PARTY_COLORS = ["#B8862F", "#9C5A8C", "#4F8A8B", "#7A8F3A"];

/** County, township and village ids start with the 5-digit county code. */
const inCounty = (id: string) => /^\d{5}/.test(id);
/** A legislator's district shown in a local election ("<county>L<no>"), or
 *  its part of a split township ("<county>L<no>T<town>"). */
export const isLy = (id: string) => /^\d{5}L/.test(id);
/** The id a legislator's district (or part) gets in a local election, from
 *  its own: "D63000_01" → "63000L01", "D63000_01T63000010" → "63000L01T63000010". */
export const lyId = (id: string) => (id.startsWith("D") ? id.slice(1).replace("_", "L") : id);
/** District key of a district area "D<key>" or a township part "D<key>T<town>". */
const dkey = (id: string) => id.slice(1).split("T")[0];

/** Rows added up (a legislator's district from its townships and villages). */
export function sumRows(rows: (ElectionRow | undefined)[]): ElectionRow | undefined {
  const rs = rows.filter((r): r is ElectionRow => !!r);
  if (!rs.length) return undefined;
  const out: ElectionRow = { electors: 0, voted: 0, valid: 0, invalid: 0, votes: rs[0].votes.map(() => 0), estimated: false };
  if (rs[0].validBy) out.validBy = { o: 0, p: 0, m: 0, l: 0 };
  for (const r of rs) {
    out.electors += r.electors; out.voted += r.voted; out.valid += r.valid; out.invalid += r.invalid;
    r.votes.forEach((v, i) => { out.votes[i] += v; });
    if (out.validBy && r.validBy) for (const k of ["o", "p", "m", "l"] as const) out.validBy[k] += r.validBy[k];
    out.estimated ||= r.estimated;
  }
  return out;
}
export function sumPop(rows: (PopRow | undefined)[]): PopRow | undefined {
  const rs = rows.filter((r): r is PopRow => !!r);
  if (!rs.length) return undefined;
  return { households: rs.reduce((s, r) => s + r.households, 0),
           m: rs[0].m.map((_, i) => rs.reduce((s, r) => s + r.m[i], 0)),
           f: rs[0].f.map((_, i) => rs.reduce((s, r) => s + r.f[i], 0)) };
}

/** Short party names for party totals (legend rows are narrow). */
const SHORT_PARTY: Record<number, string> = {
  1: "國民黨", 16: "民進黨", 350: "民眾黨", 90: "親民黨", 999: "無黨籍", 74: "新黨",
  95: "台聯", 106: "無盟", 269: "社民黨", 303: "台灣基進", 267: "時代力量", 15: "勞動黨", 79: "綠黨", 268: "民國黨",
};

/** Does the winner map show seats here (who won the seats in the area)?
 *  Councillors: everywhere. Mayors and legislators (one winner per county or
 *  district): above the contest, i.e. region / country, and for legislators
 *  the county too; inside a contest it shows the local leader. */
export function seatMapAt(contest: Contest, id: string): boolean {
  if (isLy(id)) return false;
  if (contest.single) return !id.startsWith("D") && (!inCounty(id) || id.length === 5 || !contest.districtOf(id));
  // Councillors: a district and above by seats; inside a district, the local leader.
  if (contest.council) return id.startsWith("D") ? !id.includes("T") : !inCounty(id) || id.length === 5 || !contest.districtOf(id);
  return contest.local && (!inCounty(id) || (!!contest.town && id.length === 5));
}

/** The lines the winner map picks a local leader from: inside a councillor
 *  district, its parties with each independent apart (one 無黨籍 total would
 *  lump unrelated candidates together). */
export function leaderItems(contest: Contest, id: string): Item[] {
  return contest.leaderFor ? contest.leaderFor(id) : contest.mapItemsFor(id);
}

/** The party with most seats here; a tie goes to the one with more votes here. */
function seatLeader(ctx: Context, id: string): { item: Item; v: number } | null {
  const s = ctx.contest.seatsFor(id);
  if (!s || !s.total) return null;
  const top = s.rows.filter((r) => r.seats === s.rows[0].seats);
  let k = 0;
  const r = ctx.results.get(id);
  if (top.length > 1 && r) {
    const v = electionStats(r, top.map((x) => x.item)).votes;
    k = v.indexOf(Math.max(...v));
  }
  return { item: top[k].item, v: top[k].seats / s.total };
}

/** 「+3」「−2」「±0」 */
export const fmtDelta = (d: number) => (d > 0 ? `+${d}` : d < 0 ? `−${-d}` : "±0");

export function buildContest(meta: ElectionMeta, tw: ElectionRow | undefined,
                             regionOf?: (county: string) => string | null | undefined,
                             prev?: ElectionMeta): Contest {
  return withLy(contestOf(meta, tw, regionOf, prev));
}

/** Legislators' districts in a local election: no seats there. A county mayor's
 *  race is the county's; councillors and township mayors show the county's
 *  party totals (without its nominee counts, which are the county's). */
function withLy(c: Contest): Contest {
  const mayor = c.local && !c.council && !c.town;
  const cache = new Map<string, Item[]>();
  const lyItems = (id: string) => {
    const county = id.slice(0, 5);
    if (mayor) return c.itemsFor(county);
    let its = cache.get(county);
    if (!its) { its = c.mapItemsFor(county).map((it) => ({ ...it, sub: "" })); cache.set(county, its); }
    return its;
  };
  // The winner map: independents (and 其他) each on their own, as inside a
  // councillor district; summed they would lead almost everywhere.
  const leaders = new Map<string, Item[]>();
  const lyLeader = (id: string) => {
    if (mayor) return lyItems(id);
    const county = id.slice(0, 5);
    let its = leaders.get(county);
    if (!its) {
      its = lyItems(id).flatMap((it) => (it.partyId === 999 || it.partyId === -1
        ? it.idx.map((i) => ({ ...it, key: `${it.key}_${i}`, idx: [i] })) : [it]));
      leaders.set(county, its);
    }
    return its;
  };
  const leaderFor = c.leaderFor ?? c.mapItemsFor;
  return {
    ...c,
    itemsFor: (id) => (isLy(id) ? lyItems(id) : c.itemsFor(id)),
    mapItemsFor: (id) => (isLy(id) ? lyItems(id) : c.mapItemsFor(id)),
    leaderFor: (id) => (isLy(id) ? lyLeader(id) : leaderFor(id)),
    inContest: (id) => (isLy(id) ? mayor : c.inContest(id)),
    districtOf: (id) => (isLy(id) ? undefined : c.districtOf(id)),
    indigenousFor: (id) => (isLy(id) ? [] : c.indigenousFor(id)),
    seatsFor: (id) => (isLy(id) ? null : c.seatsFor(id)),
  };
}

function contestOf(meta: ElectionMeta, tw: ElectionRow | undefined,
                   regionOf?: (county: string) => string | null | undefined,
                   prev?: ElectionMeta): Contest {
  const cands = meta.candidates;
  const legislator = meta.kind === "legislator";
  // Party list (不分區): one nationwide ballot whose "candidates" are parties.
  const partylist = meta.kind === "partylist";
  // Legislators work like councillors (districts), plus the party list.
  const council = meta.kind === "council" || legislator;
  // Township mayors: like county mayors, one contest per township.
  const township = meta.kind === "township";
  /** The contest an area lies in: its county (mayors) or township. */
  const unitOf = (id: string) => (!inCounty(id) ? undefined : township ? (id.length >= 8 ? id.slice(0, 8) : undefined) : id.slice(0, 5));
  const candUnit = (c: Candidate) => (township ? c.town : c.county);
  const unitWord = township ? "鄉鎮市區" : "縣市";
  /** Seats a candidate won: 1, or a party list's seats. */
  const seatsOf = (c: Candidate) => (c.elected ? c.seats ?? 1 : 0);
  const districts = new Map((meta.districts ?? []).map((d) => [d.key, d]));
  const candItem = (c: Candidate, i: number): Item => ({
    key: c.key, name: c.name, sub: c.party_id === 999 ? "無黨籍" : c.party, color: c.color,
    partyId: c.color_party ?? c.party_id, idx: [i], elected: c.elected,
    ...(c.district ? { valid: districts.get(c.district)?.kind } : {}),
  });
  const none = { districtOf: () => undefined, indigenousFor: () => [], seatsFor: () => null };
  if (meta.kind === "national" || meta.kind === "byelection" || isYesNo(meta.kind)) {
    // Referendums, recalls: 同意 / 不同意 need no party line under them.
    const items = cands.map(candItem).map((it) => (isYesNo(meta.kind) ? { ...it, sub: "" } : it));
    return { local: false, council: false, itemsFor: () => items, mapItemsFor: () => items, top: items,
             inContest: () => true, ...none };
  }

  // Councillor districts covering a township / village.
  const byTown = new Map<string, District[]>();
  const byVillage = new Map<string, District[]>();
  const add = (m: Map<string, District[]>, k: string, d: District) => {
    const l = m.get(k) ?? [];
    if (!l.includes(d)) m.set(k, [...l, d]);
  };
  for (const d of districts.values()) {
    for (const t of d.towns) add(byTown, t, d);
    // A township split between districts is covered by each of them.
    for (const v of d.villages ?? []) { add(byVillage, v, d); add(byTown, v.slice(0, 8), d); }
  }
  const districtsAt = (id: string): District[] =>
    id.length > 8 ? [...(byVillage.get(id) ?? []), ...(byTown.get(id.slice(0, 8)) ?? []).filter((d) => !d.villages)]
      : byTown.get(id) ?? [];
  // The ordinary district an area lies wholly in (none for a split township).
  const districtOf = (id: string) => {
    // A district shown as an area of its own ("D<county>_<no>").
    if (council && id.startsWith("D")) return districts.get(dkey(id));
    if (!council || !inCounty(id) || id.length === 5) return undefined;
    const o = districtsAt(id).filter((d) => d.kind === "o");
    return o.length === 1 ? o[0] : undefined;
  };

  // Parties, by national vote; those under 1% that won nothing fold into 其他.
  const byParty = new Map<number, number[]>();
  cands.forEach((c, i) => byParty.set(c.party_id, [...(byParty.get(c.party_id) ?? []), i]));
  const valid = tw?.valid || 1;
  const votesOf = (idx: number[]) => idx.reduce((s, i) => s + (tw?.votes[i] ?? 0), 0);
  // e.g. 「19 縣市參選・當選 10」 (mayors) or 「提名 120・當選 80」 (councillors),
  // counted within the area shown: party totals aren't a contest, so seats tell who won.
  // Previous election (same type): seats won by party within a county,
  // region or the country. District lines move between elections, so
  // nothing is compared below county level.
  const prevYear = prev?.date.slice(0, 4);
  const countyIn = (id: string): ((county: string) => boolean) | null =>
    id === "TW" ? () => true
      : id.startsWith("D") ? null
      : !inCounty(id) ? (c) => !!regionOf && regionOf(c) === id
        : id.length === 5 ? (c) => c === id : null;
  const prevWon = (pids: Set<number>, id: string): number | undefined => {
    const f = countyIn(id);
    return prev && f ? prev.candidates.filter((c) => pids.has(c.party_id) && f(c.county!)).reduce((n, c) => n + seatsOf(c), 0)
      : undefined;
  };
  const pidsOf = (it: Item) => new Set(it.idx.map((i) => cands[i].party_id));
  const wonBefore = new Set((prev?.candidates ?? []).filter((c) => c.elected && c.party_id !== 999).map((c) => c.party_id));
  const describe = (idx: number[], prevN?: number) => {
    const won = idx.filter((i) => cands[i].elected).length;
    if (council) return idx.length ? `提名 ${idx.length}・當選 ${won}` : "未提名";
    const n = new Set(idx.map((i) => candUnit(cands[i]))).size;
    const change = prevN != null ? `（較${prevYear} ${fmtDelta(won - prevN)}）` : "";
    return n ? `${n} ${unitWord}參選${won || prevN ? `・當選 ${won}${change}` : ""}` : "未參選";
  };
  const parties: Item[] = [];
  const other: number[] = [];
  for (const [pid, idx] of byParty) {
    // Keep a party that won last time too, so its loss shows under its own name.
    if (votesOf(idx) / valid >= 0.01 || idx.some((i) => cands[i].elected) || wonBefore.has(pid)) {
      parties.push({ key: `p${pid}`, name: SHORT_PARTY[pid] ?? cands[idx[0]].party, sub: describe(idx),
                     color: cands[idx[0]].color, partyId: pid, idx, share: votesOf(idx) / valid });
    } else other.push(...idx);
  }
  parties.sort((a, b) => votesOf(b.idx) - votesOf(a.idx));
  if (other.length) parties.push({ key: "other", name: "其他", sub: describe(other), color: "#a8a8a8", partyId: -1, idx: other });

  // The same party lines for any area, with the counts limited to it.
  const inArea = (id: string): ((i: number) => boolean) => {
    if (id === "TW") return () => true;
    if (id.startsWith("D")) return (i) => cands[i].district === dkey(id);
    if (!inCounty(id)) return (i) => !!regionOf && regionOf(cands[i].county!) === id;
    if (id.length === 5) return (i) => cands[i].county === id;
    const ds = new Set(districtsAt(id).map((d) => d.key));
    return (i) => ds.has(cands[i].district ?? "");
  };
  const partyCache = new Map<string, Item[]>();
  const partiesFor = (id: string) => {
    if (id === "TW" && !prev) return parties;
    const key = inCounty(id) && !council ? id.slice(0, 5) : id;
    let its = partyCache.get(key);
    if (!its) {
      const f = inArea(key);
      // Only parties with a candidate here.
      its = parties.filter((p) => p.idx.some(f))
        .map((p) => ({ ...p, sub: describe(p.idx.filter(f), council ? undefined : prevWon(pidsOf(p), key)) }));
      partyCache.set(key, its);
    }
    return its;
  };

  // Seats by party in an area: councillors' seats, or the counties a party's
  // mayoral candidates won. Compared with the previous election for a
  // county, region or the country.
  const seatCache = new Map<string, Seats>();
  const buildSeats = (id: string, inHere: (i: number) => boolean, nominatedOf: (idx: number[]) => number,
                      districtsN: number): Seats => {
    let s = seatCache.get(id);
    if (s) return s;
    const compare = !!prev && !!countyIn(id);
    const kindOf = (i: number) => districts.get(cands[i].district ?? "")?.kind;
    const byKind = { district: 0, indigenous: 0, list: 0 };
    const rows: SeatRow[] = parties.map((p): SeatRow & { n: number } => {
      const mine = p.idx.filter(inHere);
      const seats = mine.reduce((n, i) => n + seatsOf(cands[i]), 0);
      const row: SeatRow & { n: number } = { item: p, seats, nominated: nominatedOf(mine), n: mine.length,
                                             ...(compare ? { prev: prevWon(pidsOf(p), id) } : {}) };
      if (legislator) {
        const k = { district: 0, indigenous: 0, list: 0 };
        for (const i of mine) {
          const kd = kindOf(i), s = seatsOf(cands[i]);
          if (kd === "l") k.list += s; else if (kd === "o") k.district += s; else k.indigenous += s;
        }
        byKind.district += k.district; byKind.indigenous += k.indigenous; byKind.list += k.list;
        row.detail = [k.district && `區域 ${k.district}`, k.indigenous && `原住民 ${k.indigenous}`, k.list && `不分區 ${k.list}`]
          .filter(Boolean).join("・");
      }
      return row;
    }).filter((r) => r.n > 0).map(({ n: _n, ...r }) => r);
    let prevTotal: number | undefined;
    if (compare) {
      // Parties that held seats here last time but nominated no one now.
      const f = countyIn(id)!;
      const shown = new Set(rows.flatMap((r) => [...pidsOf(r.item)]));
      const gone = new Map<number, Candidate[]>();
      for (const c of prev!.candidates) {
        if (c.elected && f(c.county!) && !shown.has(c.party_id)) gone.set(c.party_id, [...(gone.get(c.party_id) ?? []), c]);
      }
      for (const [pid, cs] of gone) {
        rows.push({ item: { key: `prev${pid}`, name: SHORT_PARTY[pid] ?? cs[0].party, sub: "", color: cs[0].color,
                            partyId: pid, idx: [] }, seats: 0, nominated: 0, prev: cs.reduce((n, c) => n + seatsOf(c), 0) });
      }
      prevTotal = prev!.candidates.filter((c) => f(c.county!)).reduce((n, c) => n + seatsOf(c), 0);
    }
    // Most seats first; ties keep the national vote order.
    rows.sort((a, b) => b.seats - a.seats || (b.prev ?? 0) - (a.prev ?? 0));
    s = { kind: partylist ? "list" : legislator ? "legislator" : council ? "council" : "mayor", total: rows.reduce((n, r) => n + r.seats, 0),
          ...(council || partylist ? {} : { unit: unitWord }),
          districts: districtsN, rows, ...(legislator ? { byKind } : {}), ...(compare ? { prevYear, prevTotal } : {}) };
    seatCache.set(id, s);
    return s;
  };

  if (partylist) {
    // Parties are the lines everywhere; seats (34) only nationally.
    const items = parties.map((p) => {
      const s = p.idx.reduce((n, i) => n + seatsOf(cands[i]), 0);
      return { ...p, sub: s ? `不分區 ${s} 席` : "", elected: s > 0 };
    });
    const listSeats = (id: string): Seats | null => (id === "TW" ? buildSeats(id, () => true, (idx) => idx.length, 1) : null);
    return { local: false, council: false, itemsFor: () => items, mapItemsFor: () => items, top: items, parties: items,
             inContest: () => true, ...none, seatsFor: listSeats };
  }

  if (!council) {
    // Candidates by contest: county (mayors) or township.
    const byUnit = new Map<string, Item[]>();
    cands.forEach((c, i) => { const u = candUnit(c)!; byUnit.set(u, [...(byUnit.get(u) ?? []), candItem(c, i)]); });
    // Two candidates of one party in a race (mostly two 無黨籍): the winner,
    // else the lower ballot number, keeps the party colour; the others get
    // their own, so the map inside the race tells them apart.
    for (const [u, its] of byUnit) {
      const seen = new Set<number>();
      let k = 0;
      const order = [...its].sort((a, b) => Number(!!b.elected) - Number(!!a.elected) || cands[a.idx[0]].no - cands[b.idx[0]].no);
      const recolor = new Map<string, Item>();
      for (const it of order) {
        if (!seen.has(it.partyId)) { seen.add(it.partyId); continue; }
        recolor.set(it.key, { ...it, partyId: -100 - k, color: SAME_PARTY_COLORS[k % SAME_PARTY_COLORS.length] });
        k++;
      }
      if (recolor.size) byUnit.set(u, its.map((it) => recolor.get(it.key) ?? it));
    }
    const itemsFor = (id: string) => { const u = unitOf(id); return u ? byUnit.get(u) ?? [] : partiesFor(id); };
    const mayorSeats = (id: string): Seats | null => {
      if (unitOf(id)) return null;
      const f = countyIn(id)!;
      const here = (i: number) => f(cands[i].county!);
      const units = (idx: number[]) => new Set(idx.map((i) => candUnit(cands[i]))).size;
      return buildSeats(id, here, units, units(cands.map((_, i) => i).filter(here)));
    };
    return { local: true, council: false, town: township, top: parties, parties, itemsFor, mapItemsFor: itemsFor,
             inContest: (id) => { const u = unitOf(id); return !!u && byUnit.has(u); }, ...none, seatsFor: mayorSeats };
  }

  const byDistrict = new Map<string, Item[]>();
  cands.forEach((c, i) => byDistrict.set(c.district!, [...(byDistrict.get(c.district!) ?? []), candItem(c, i)]));

  // Which districts an area's count covers.
  const districtsIn = (id: string): Set<string> => {
    const all = [...districts.values()];
    if (id === "TW") return new Set(all.map((d) => d.key));
    if (id.startsWith("D")) return new Set([dkey(id)]);
    if (!inCounty(id)) return new Set(all.filter((d) => regionOf?.(d.county) === id).map((d) => d.key));
    if (id.length === 5) return new Set(all.filter((d) => d.county === id).map((d) => d.key));
    return new Set(districtsAt(id).filter((d) => d.kind === "o").map((d) => d.key));
  };
  const councilSeats = (id: string): Seats => {
    const ds = districtsIn(id);
    // Nominees: candidates, not party lists.
    return buildSeats(id, (i) => ds.has(cands[i].district ?? ""), (idx) => idx.filter((i) => !cands[i].list).length,
                      [...ds].filter((k) => districts.get(k)?.kind !== "l").length);
  };

  // Legislators: the party-list ballot (政黨票), by national vote; under 1%
  // folds into 其他.
  let listItems: Item[] | undefined;
  if (legislator && cands.some((c) => c.list)) {
    const lst = cands.map((c, i) => [c, i] as const).filter(([c]) => c.list);
    const lvalid = tw?.validBy?.l || 1;
    const small: number[] = [];
    listItems = [];
    for (const [c, i] of lst) {
      const share = (tw?.votes[i] ?? 0) / lvalid;
      if (share >= 0.01 || c.elected) {
        listItems.push({ key: `L${c.party_id}`, name: SHORT_PARTY[c.party_id] ?? c.name, sub: c.elected ? `不分區 ${c.seats} 席` : "",
                         color: c.color, partyId: c.color_party ?? c.party_id, idx: [i], valid: "l", share, elected: c.elected });
      } else small.push(i);
    }
    listItems.sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
    if (small.length) listItems.push({ key: "Lother", name: "其他", sub: "", color: "#a8a8a8", partyId: -1, idx: small, valid: "l" });
  }
  const general = (id: string) => (listItems ?? partiesFor(id));
  const leaderCache = new Map<string, Item[]>();
  const leaderFor = (id: string): Item[] => {
    const d = districtOf(id);
    if (!d) return general(id);
    let its = leaderCache.get(d.key);
    if (!its) {
      const groups = new Map<string, Item>();
      for (const c of byDistrict.get(d.key) ?? []) {
        const i = c.idx[0], cand = cands[i];
        const solo = cand.party_id === 999;
        const k = solo ? c.key : `p${cand.party_id}`;
        const g = groups.get(k);
        if (g) g.idx = [...g.idx, i];
        else groups.set(k, { ...c, key: `${k}@${d.key}`, name: solo ? c.name : SHORT_PARTY[cand.party_id] ?? cand.party,
                             sub: solo ? "無黨籍" : "", idx: [i] });
      }
      its = [...groups.values()];
      leaderCache.set(d.key, its);
    }
    return its;
  };

  return {
    seatsFor: councilSeats,
    local: true,
    council: true,
    single: legislator,
    listItems,
    top: listItems ?? parties,
    parties,
    itemsFor: (id) => {
      const d = districtOf(id);
      return d ? byDistrict.get(d.key) ?? [] : general(id);
    },
    mapItemsFor: general,
    ...(legislator ? {} : { leaderFor }),
    inContest: (id) => !!districtOf(id),
    districtOf,
    indigenousFor: (id) => (inCounty(id) && id.length > 5 ? districtsAt(id).filter((d) => d.kind === "p" || d.kind === "m") : [])
      .map((d) => ({ district: d, items: byDistrict.get(d.key) ?? [] })),
  };
}

export function electionStats(r: ElectionRow, items: Item[]) {
  const votes = items.map((it) => it.idx.reduce((s, i) => s + r.votes[i], 0));
  const shares = votes.map((v, k) => {
    const it = items[k];
    const den = it.valid && r.validBy ? r.validBy[it.valid] : r.valid;
    return den ? v / den : 0;
  });
  const order = shares.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
  return {
    turnout: r.electors ? r.voted / r.electors : NaN,
    invalidRate: r.voted ? r.invalid / r.voted : NaN,
    votes,
    shares,
    winner: order.length ? order[0][1] : -1,
    margin: order.length ? order[0][0] - (order[1]?.[0] ?? 0) : NaN,
  };
}

// ---- formatting ------------------------------------------------------------
export const fmtInt = (v: number) => (Number.isFinite(v) ? Math.round(v).toLocaleString("zh-TW") : "—");
export const fmtPct = (v: number, d = 1) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : "—");
export const fmtPP = (v: number) =>
  Number.isFinite(v) ? `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} 個百分點` : "—";

// ---- metric definitions ----------------------------------------------------
export type MetricId = string; // "winner" | "turnout" | "share65" | "share2039" | "sexRatio" | "item:<key>"

export interface Context {
  meta: ElectionMeta;
  contest: Contest;
  results: Map<string, ElectionRow>;
  pop: Map<string, PopRow>;
  /** The election compared with (對照選舉), if any. */
  cmp?: Compare;
  /** Party history across elections (基本盤). */
  base?: BaseData;
  /** The areas on the map: their size in km² (from the outlines drawn). */
  area?: Map<string, number>;
}

// ---- 基本盤: a party's votes here across elections --------------------------
export interface BaseData {
  index: HistoryIndex;
  /** An area's history (null while not loaded / unknown). */
  rowAt: (id: string) => HistoryRow | null;
  /** Election types counted. */
  types: Set<string>;
}
/** 得票率 (of valid ballots), 催票率 (of electors) or 得票數. */
export type BaseMode = "share" | "mob" | "votes";
export interface BasePoint { election: number; share: number; mob: number; votes: number }
export interface BaseStats { min: BasePoint; max: BasePoint; mean: number; sd: number; n: number }
/** A line in the history: a camp (陣營) or a party; `col` is its place in a row. */
export interface BaseSeries { key: string; name: string; color: string; partyId: number; col: number }

/** 陣營: 泛綠, 泛藍 and 民眾黨 (founded 2019, in neither); or each party. */
export function baseSeries(index: HistoryIndex, by: "camp" | "party"): BaseSeries[] {
  const np = index.parties.length;
  const party = (k: number): BaseSeries => {
    const p = index.parties[k];
    return { key: `p${p.id}`, name: shortParty(p.id, p.name), color: p.color, partyId: p.id, col: 2 + k };
  };
  if (by === "party") return index.parties.map((_, k) => party(k));
  const out = index.camps.map((c, i): BaseSeries => ({ key: c.key, name: c.name, color: c.color, partyId: c.lead, col: 2 + np + i }));
  const tpp = index.parties.findIndex((p) => p.id === 350);
  return tpp >= 0 ? [...out, party(tpp)] : out;
}

/** 議員 and 鄉鎮市長 count only in a county or smaller: added up over the
 *  country (or a region) they mostly show where parties nominated, and 鄉鎮市長
 *  isn't held in the special municipalities at all. */
export const LOCAL_TYPES = new Set(["council", "township"]);
/** The country or a region (above a county). */
export const wideArea = (id: string) => id === "TW" || /^R\d/.test(id);
/** Whether elections of a type count for an area. */
export const baseCounts = (b: BaseData, id: string, type: string) =>
  b.types.has(type) && !(LOCAL_TYPES.has(type) && wideArea(id));

/** A series' results here in the elections counted (where it ran in nearly all of the area). */
export function basePoints(b: BaseData, id: string, s: BaseSeries): BasePoint[] {
  const row = b.rowAt(id);
  if (!row) return [];
  const out: BasePoint[] = [];
  row.forEach((r, i) => {
    if (!r || !baseCounts(b, id, b.index.elections[i].type)) return;
    const valid = r[0], electors = r[1], votes = r[s.col];
    if (valid && votes) out.push({ election: i, share: votes / valid, mob: electors ? votes / electors : 0, votes });
  });
  return out;
}

/** 政治版圖 (洪永泰 1994: a party's long-run, stable share here): the mean over
 *  the elections counted, its standard deviation, lowest and highest; null
 *  under two elections. */
export function baseStats(pts: BasePoint[], by: BaseMode = "share"): BaseStats | null {
  if (pts.length < 2) return null;
  let min = pts[0], max = pts[0];
  for (const p of pts) { if (p[by] < min[by]) min = p; if (p[by] > max[by]) max = p; }
  const mean = pts.reduce((s, p) => s + p[by], 0) / pts.length;
  const sd = Math.sqrt(pts.reduce((s, p) => s + (p[by] - mean) ** 2, 0) / pts.length);
  return { min, max, mean, sd, n: pts.length };
}

/** 相對全國: the mean gap to the national result in the same elections (both
 *  counted); null under two such elections or for the country itself. */
export function baseRel(b: BaseData, id: string, s: BaseSeries, by: "share" | "mob" = "share"): number | null {
  if (id === "TW") return null;
  const tw = new Map(basePoints(b, "TW", s).map((p) => [p.election, p[by]]));
  const gaps = basePoints(b, id, s).filter((p) => tw.has(p.election)).map((p) => p[by] - tw.get(p.election)!);
  return gaps.length < 2 ? null : gaps.reduce((a, g) => a + g, 0) / gaps.length;
}

/** An election compared with the one shown. Areas match by code (townships
 *  always, villages whose code exists in both); a councillor / legislator
 *  district only when both elections drew it the same. */
export interface Compare {
  meta: ElectionMeta;
  contest: Contest;
  results: Map<string, ElectionRow>;
  /** e.g. 「2020 總統」 */
  name: string;
  /** District keys drawn the same in both elections. */
  sameDistricts: Set<string>;
  /** Population at its date (its meta.population_month). */
  pop: Map<string, PopRow>;
}

/** Population here at both dates, or null when they're the same month or
 *  either is missing. */
function popPair(ctx: Context, id: string) {
  const c = ctx.cmp, cid = c && cmpId(c, id);
  if (!c || !cid || c.meta.population_month === ctx.meta.population_month) return null;
  const a = ctx.pop.get(id), b = c.pop.get(cid);
  return a && b ? [popStats(a, ctx.meta.voting_age), popStats(b, c.meta.voting_age)] as const : null;
}

/** The sidebar's population comparison: both dates' figures. */
export function comparePopAt(ctx: Context, id: string) {
  const p = popPair(ctx, id);
  if (!p) return null;
  const [a, b] = p;
  return { month: ctx.cmp!.meta.population_month, total: [a.total, b.total], share65: [a.share65, b.share65],
           share2039: [a.share2039, b.share2039], medianAge: [a.medianAge, b.medianAge], sexRatio: [a.sexRatio, b.sexRatio] };
}

/** Lines that match across elections, by party (同意 / 不同意 for referendums):
 *  candidates for president and referendums, party totals otherwise. */
export const comparableItems = (c: Contest): Item[] =>
  (c.parties ?? c.top).filter((it) => it.key !== "other" && it.key !== "Lother");

/** 「2020 年 1 月」 from 「10901」. */
const rocYm = (yyymm: string) => `${parseInt(yyymm.slice(0, -2), 10) + 1911} 年 ${parseInt(yyymm.slice(-2), 10)} 月`;

/** A party's share in an area, or null where it had no votes there (no candidate). */
export function partyShare(c: Contest, results: Map<string, ElectionRow>, id: string, partyId: number): number | null {
  const r = results.get(id);
  const its = comparableItems(c).filter((it) => it.partyId === partyId);
  if (!r || !its.length) return null;
  const v = its.reduce((s, it) => s + it.idx.reduce((a, i) => a + (r.votes[i] ?? 0), 0), 0);
  const den = its[0].valid && r.validBy ? r.validBy[its[0].valid] : r.valid;
  return v && den ? v / den : null;
}

/** A party's votes in an area, or null where it had none there (no candidate). */
export function partyVotes(c: Contest, results: Map<string, ElectionRow>, id: string, partyId: number): number | null {
  const r = results.get(id);
  const its = comparableItems(c).filter((it) => it.partyId === partyId);
  if (!r || !its.length) return null;
  const v = its.reduce((s, it) => s + it.idx.reduce((a, i) => a + (r.votes[i] ?? 0), 0), 0);
  return v || null;
}

/** A party's 催票率: its votes ÷ electors, or null where it had none there.
 *  Legislators / councillors count ordinary districts only, so electors are
 *  estimated as electors × that kind's valid ballots ÷ all valid ballots
 *  (as in the 基本盤 chart). */
export function partyMob(c: Contest, results: Map<string, ElectionRow>, id: string, partyId: number): number | null {
  const r = results.get(id);
  const v = partyVotes(c, results, id, partyId);
  if (!r || v == null || !r.electors) return null;
  const kind = comparableItems(c).find((it) => it.partyId === partyId)?.valid;
  const part = kind && r.validBy && r.valid ? r.validBy[kind] / r.valid : 1;
  return part ? v / (r.electors * part) : null;
}

/** The comparable line with most votes in an area. */
export function leaderAt(c: Contest, results: Map<string, ElectionRow>, id: string): Item | undefined {
  const r = results.get(id);
  if (!r) return undefined;
  const its = comparableItems(c);
  const e = electionStats(r, its);
  return e.winner < 0 || !e.votes[e.winner] ? undefined : its[e.winner];
}

/** The area id in the compared election (districts only if drawn the same). */
const cmpId = (cmp: Compare, id: string) => (!id.startsWith("D") || cmp.sameDistricts.has(dkey(id)) ? id : null);

/** Shares in both elections for the parties of either (main election's
 *  order), and both turnouts, for the sidebar. */
export function compareAt(ctx: Context, id: string) {
  const cmp = ctx.cmp;
  if (!cmp) return null;
  const cid = cmpId(cmp, id);
  const r = ctx.results.get(id), q = cid ? cmp.results.get(cid) : undefined;
  if (!r || !q) return { rows: [], turnout: null, voted: null };
  const seen = new Set<number>();
  const rows: { name: string; color: string; now: number | null; then: number | null;
                nowVotes: number | null; thenVotes: number | null; nowMob: number | null; thenMob: number | null }[] = [];
  for (const it of [...comparableItems(ctx.contest), ...comparableItems(cmp.contest)]) {
    if (seen.has(it.partyId)) continue;
    seen.add(it.partyId);
    const now = partyShare(ctx.contest, ctx.results, id, it.partyId), then = partyShare(cmp.contest, cmp.results, cid!, it.partyId);
    if ((now ?? 0) < 0.01 && (then ?? 0) < 0.01) continue;
    const name = it.partyId < 0 ? it.name : SHORT_PARTY[it.partyId] ?? (it.sub && it.sub.length < 8 ? it.sub : it.name);
    rows.push({ name, color: it.color, now, then,
                nowVotes: partyVotes(ctx.contest, ctx.results, id, it.partyId), thenVotes: partyVotes(cmp.contest, cmp.results, cid!, it.partyId),
                nowMob: partyMob(ctx.contest, ctx.results, id, it.partyId), thenMob: partyMob(cmp.contest, cmp.results, cid!, it.partyId) });
  }
  rows.sort((a, b) => (b.now ?? 0) - (a.now ?? 0));
  return { rows, turnout: [r.electors ? r.voted / r.electors : null, q.electors ? q.voted / q.electors : null] as const,
           voted: [r.voted, q.voted] as const };
}

export interface MetricDef {
  id: MetricId;
  label: string;
  group: "選舉" | "比較" | "基本盤" | "人口" | "人口比較";
  /** A sub-group in the picker (「比較・得票率」), for a long group. */
  sub?: string;
  kind: "winner" | "party" | "seq" | "div" | "flip";
  hue?: string;
  /** kind "div": the neutral middle (default 100, the sex ratio's), the
   *  colours below / above it, and values shown as percentage points. */
  center?: number;
  low?: string;
  high?: string;
  pp?: boolean;
  /** kind "seq": a head count (areas differ by orders of magnitude), binned
   *  by quantiles rounded to two significant digits. */
  count?: boolean;
  /** kind "party": the contest item (candidate or party) shown. */
  itemKey?: string;
  value: (id: string, ctx: Context) => number | null;
  format: (v: number) => string;
  description: string;
}

export function metricDefs(meta: ElectionMeta, contest: Contest, theme: Theme, cmp?: Compare, base?: BaseData): MetricDef[] {
  const res = (id: string, ctx: Context) => ctx.results.get(id);
  // 基本盤 (政治版圖) maps for the camps: 泛綠, 泛藍, 民眾黨.
  const baseDefs: MetricDef[] = [];
  for (const s of base ? baseSeries(base.index, "camp") : []) {
    // Only with two or more elections counted nationally (民眾黨 needs 不分區).
    if (basePoints(base!, "TW", s).length < 2) continue;
    const color = theme.partyColors[s.partyId] ?? s.color;
    const stat = (id: string, ctx: Context) => (ctx.base ? baseStats(basePoints(ctx.base, id, s)) : null);
    const ppFmt = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} 個百分點`;
    baseDefs.push({
      id: `base:avg:${s.key}`, label: `${s.name}基本盤（歷屆平均）`, group: "基本盤", kind: "seq", hue: color,
      value: (id, ctx) => stat(id, ctx)?.mean ?? null, format: (v) => fmtPct(v),
      description: `${s.name}在勾選的歷屆選舉中得票率的平均（政治版圖）；未在這裡幾乎全面提名的選舉不計，少於兩場則不上色`,
    }, {
      id: `base:rel:${s.key}`, label: `${s.name}相對全國`, group: "基本盤", kind: "div", center: 0, pp: true,
      low: s.partyId === 1 ? theme.partyColors[16] : s.partyId === 16 ? theme.partyColors[1] : theme.divLow, high: color,
      value: (id, ctx) => (ctx.base ? baseRel(ctx.base, id, s) : null), format: ppFmt,
      description: `${s.name}在這裡的得票率比全國同場選舉平均高或低多少百分點`,
    }, {
      id: `base:sd:${s.key}`, label: `${s.name}得票波動`, group: "基本盤", kind: "seq", hue: theme.turnoutHue,
      value: (id, ctx) => stat(id, ctx)?.sd ?? null, format: (v) => `${(v * 100).toFixed(1)} 個百分點`,
      description: `${s.name}歷屆得票率的標準差（百分點）；越深表示越不穩定`,
    });
  }
  // Comparisons: each party in both elections (≥1% here), turnout, flips.
  const fmtPPshort = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} 個百分點`;
  const cmpDefs: MetricDef[] = [];
  if (cmp) {
    const there = new Set(comparableItems(cmp.contest).map((it) => it.partyId));
    for (const it of comparableItems(contest)) {
      if (!there.has(it.partyId) || (it.share ?? 1) < 0.01 || cmpDefs.some((d) => d.id === `cmp:${it.partyId}`)) continue;
      const name = it.partyId < 0 ? it.name : SHORT_PARTY[it.partyId] ?? it.name;
      // Gains in the party's colour; losses in a contrasting one (purple for orange parties).
      const low = [90, 267].includes(it.partyId) ? theme.divHigh : theme.divLow;
      cmpDefs.push({
        id: `cmp:${it.partyId}`, label: `${name}得票率變化`, group: "比較", sub: "得票率", kind: "div", center: 0, low, high: it.color, pp: true,
        value: (id, ctx) => {
          const c = ctx.cmp, cid = c && cmpId(c, id);
          if (!c || !cid) return null;
          const now = partyShare(ctx.contest, ctx.results, id, it.partyId), then = partyShare(c.contest, c.results, cid, it.partyId);
          return now == null || then == null ? null : now - then;
        },
        format: fmtPPshort,
        description: `${name}得票率減去${cmp.name}的得票率（百分點）；任一場在該地沒有該黨候選人則不上色`,
      });
    }
    // 催票率 (votes ÷ electors): unlike the share it does not rise just because
    // others stayed home, and unlike the count it does not follow population.
    for (const it of comparableItems(contest)) {
      if (!there.has(it.partyId) || (it.share ?? 1) < 0.01 || cmpDefs.some((d) => d.id === `cmp:m:${it.partyId}`)) continue;
      const name = it.partyId < 0 ? it.name : SHORT_PARTY[it.partyId] ?? it.name;
      const low = [90, 267].includes(it.partyId) ? theme.divHigh : theme.divLow;
      cmpDefs.push({
        id: `cmp:m:${it.partyId}`, label: `${name}催票率變化`, group: "比較", sub: "催票率與投票率", kind: "div", center: 0, low, high: it.color, pp: true,
        value: (id, ctx) => {
          const c = ctx.cmp, cid = c && cmpId(c, id);
          if (!c || !cid) return null;
          const now = partyMob(ctx.contest, ctx.results, id, it.partyId), then = partyMob(c.contest, c.results, cid, it.partyId);
          return now == null || then == null ? null : now - then;
        },
        format: fmtPPshort,
        description: `${name}催票率（得票數 ÷ 選舉人數）減去${cmp.name}的催票率（百分點）；任一場在該地沒有該黨候選人則不上色`,
      });
    }
    cmpDefs.push({
      id: "cmp:turnout", label: "投票率變化", group: "比較", sub: "催票率與投票率", kind: "div", center: 0, low: theme.divLow, high: theme.divHigh, pp: true,
      value: (id, ctx) => {
        const c = ctx.cmp, cid = c && cmpId(c, id);
        const r = res(id, ctx), q = c && cid ? c.results.get(cid) : undefined;
        return r && q && r.electors && q.electors ? r.voted / r.electors - q.voted / q.electors : null;
      },
      format: fmtPPshort, description: `投票率減去${cmp.name}的投票率（百分點）`,
    });
    // Votes: the change in % (a raw count mostly tracks how big an area is).
    const fmtChange = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)}%`;
    for (const it of comparableItems(contest)) {
      if (!there.has(it.partyId) || (it.share ?? 1) < 0.01 || cmpDefs.some((d) => d.id === `cmp:v:${it.partyId}`)) continue;
      const name = it.partyId < 0 ? it.name : SHORT_PARTY[it.partyId] ?? it.name;
      const low = [90, 267].includes(it.partyId) ? theme.divHigh : theme.divLow;
      cmpDefs.push({
        id: `cmp:v:${it.partyId}`, label: `${name}得票數增減`, group: "比較", sub: "票數", kind: "div", center: 0, low, high: it.color, pp: true,
        value: (id, ctx) => {
          const c = ctx.cmp, cid = c && cmpId(c, id);
          if (!c || !cid) return null;
          const now = partyVotes(ctx.contest, ctx.results, id, it.partyId), then = partyVotes(c.contest, c.results, cid, it.partyId);
          return now == null || then == null ? null : now / then - 1;
        },
        format: fmtChange,
        description: `${name}得票數與${cmp.name}相比的增減（%）；任一場在該地沒有該黨候選人則不上色`,
      });
    }
    cmpDefs.push({
      id: "cmp:voted", label: "投票數增減", group: "比較", sub: "票數", kind: "div", center: 0, low: theme.divLow, high: theme.divHigh, pp: true,
      value: (id, ctx) => {
        const c = ctx.cmp, cid = c && cmpId(c, id);
        const r = res(id, ctx), q = c && cid ? c.results.get(cid) : undefined;
        return r && q && q.voted ? r.voted / q.voted - 1 : null;
      },
      format: fmtChange, description: `投票數與${cmp.name}相比的增減（%）`,
    }, {
      id: "cmp:flip", label: "領先政黨翻轉", group: "比較", sub: "得票率", kind: "flip",
      value: (id, ctx) => {
        const c = ctx.cmp, cid = c && cmpId(c, id);
        if (!c || !cid) return null;
        const a = leaderAt(ctx.contest, ctx.results, id), b = leaderAt(c.contest, c.results, cid);
        return a && b ? (a.partyId === b.partyId ? 0 : 1) : null;
      },
      format: (v) => (v ? "翻轉" : "未翻轉"),
      description: `得票最多的政黨與${cmp.name}不同的地方，以現在領先的政黨上色；其他地方為淺灰`,
    });
    // Population between the two elections' population months.
    if (cmp.meta.population_month !== meta.population_month) {
      const when = `${cmp.name}時（${rocYm(cmp.meta.population_month)}）`;
      const signed = (v: number, d: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}`;
      cmpDefs.push({
        id: "cmp:pop", label: "戶籍人口增減", group: "人口比較", kind: "div", center: 0, pp: true,
        low: theme.divLow, high: theme.divHigh,
        value: (id, ctx) => { const p = popPair(ctx, id); return p && p[1].total ? p[0].total / p[1].total - 1 : null; },
        format: (v) => `${signed(v * 100, 1)}%`,
        description: `戶籍人口與${when}相比的增減（%）`,
      }, {
        id: "cmp:share65", label: "65歲以上比例變化", group: "人口比較", kind: "div", center: 0, pp: true,
        low: theme.divLow, high: theme.ageHue,
        value: (id, ctx) => { const p = popPair(ctx, id); return p ? p[0].share65 - p[1].share65 : null; },
        format: fmtPPshort, description: `65 歲以上人口比例與${when}相比的變化（百分點）`,
      }, {
        id: "cmp:share2039", label: "20–39歲比例變化", group: "人口比較", kind: "div", center: 0, pp: true,
        low: theme.divLow, high: theme.ageHue,
        value: (id, ctx) => { const p = popPair(ctx, id); return p ? p[0].share2039 - p[1].share2039 : null; },
        format: fmtPPshort, description: `20 到 39 歲人口比例與${when}相比的變化（百分點）`,
      }, {
        id: "cmp:median", label: "中位年齡變化", group: "人口比較", kind: "div", center: 0,
        low: theme.divLow, high: theme.ageHue,
        value: (id, ctx) => { const p = popPair(ctx, id); return p ? p[0].medianAge - p[1].medianAge : null; },
        format: (v) => `${signed(v, 1)} 歲`, description: `中位年齡（約）與${when}相比的變化（歲）`,
      });
    }
  }
  const pop = (id: string, ctx: Context) => {
    const p = ctx.pop.get(id);
    return p ? popStats(p, meta.voting_age) : null;
  };
  return [
    {
      id: "winner", label: isYesNo(meta.kind) ? "多數意見" : contest.single ? "勝出政黨" : contest.council ? "席次最多政黨" : contest.local ? "勝出政黨"
        : meta.kind === "partylist" ? "得票最高政黨" : "勝出者",
      group: "選舉", kind: "winner",
      value: (id, ctx) => {
        // Who won the seats here (see seatMapAt), or the local leader.
        if (seatMapAt(ctx.contest, id)) return seatLeader(ctx, id)?.v ?? null;
        const r = res(id, ctx);
        if (!r) return null;
        const e = electionStats(r, leaderItems(ctx.contest, id));
        return e.winner < 0 ? null : e.shares[e.winner];
      },
      format: (v) => fmtPct(v),
      description: isYesNo(meta.kind)
        ? "顏色為同意或不同意中較多的一方，越深表示該方得票率（%）越高"
        : contest.single
        ? "選區為當選人政黨，村里為該地得票最高的候選人政黨，越深表示得票率（%）越高；縣市以上為當選席次最多的政黨"
        : contest.council
        ? "選區與縣市以上為當選席次最多的政黨（同席時比得票），越深表示席次比例越高（縣市以上含原住民選區）；選區內的鄉鎮市區與村里為該地得票最高的政黨（同黨候選人得票合計，無黨籍候選人各自計），越深表示得票率越高"
        : contest.town
          ? "鄉鎮市區為當選人的政黨，越深表示得票率（%）越高；縣市以上為當選鄉鎮市區最多的政黨，越深表示比例越高（直轄市除原住民區外沒有區長選舉）"
        : contest.local
          ? "縣市為當選人的政黨，越深表示得票率（%）越高；區域與全國為當選縣市最多的政黨，越深表示比例越高"
          : "顏色為勝出者，越深表示其得票率（%）越高",
    },
    ...(contest.council ? [{
      id: "votes", label: contest.listItems ? "政黨票最高政黨" : "得票最多政黨", group: "選舉" as const, kind: "winner" as const,
      value: (id: string, ctx: Context) => {
        const r = res(id, ctx);
        if (!r) return null;
        const e = electionStats(r, ctx.contest.mapItemsFor(id));
        return e.winner < 0 ? null : e.shares[e.winner];
      },
      format: (v: number) => fmtPct(v),
      description: contest.listItems
        ? "顏色為不分區政黨票得票率最高的政黨，越深表示得票率（%）越高"
        : "顏色為各黨候選人得票合計最多的政黨（含原住民選區），越深表示得票率（%）越高",
    }] : []),
    // Party maps only for parties with at least 1% nationally (councillor
    // totals also list small parties that won a seat or two).
    ...contest.top.filter((it) => it.key !== "other" && (it.share ?? 1) >= 0.01).map((it): MetricDef => ({
      id: `item:${it.key}`, label: `${it.name}${it.valid === "l" ? "政黨票" : "得票率"}`, group: "選舉", kind: "party",
      hue: it.color, itemKey: it.key,
      value: (id, ctx) => {
        const r = res(id, ctx);
        const den = it.valid && r?.validBy ? r.validBy[it.valid] : r?.valid;
        if (!r || !den) return null;
        // Local: no colour where the party had no candidate in this county
        // (the party list runs everywhere).
        if (contest.local && it.valid !== "l" && inCounty(id)
            && !it.idx.some((i) => (contest.town && id.length >= 8 && !isLy(id) ? meta.candidates[i].town === id.slice(0, 8)
                                    : meta.candidates[i].county === id.slice(0, 5)))) return null;
        return it.idx.reduce((s, i) => s + r.votes[i], 0) / den;
      },
      format: (v) => fmtPct(v),
      description: it.valid === "l"
        ? `${it.name}不分區政黨票 ÷ 政黨票有效票數`
        : contest.local
        ? `${it.name}候選人得票合計 ÷ 有效票數；沒有該黨候選人的縣市不上色`
        : `${it.name}（${it.sub}）得票率（%）＝得票數 ÷ 有效票數`,
    })),
    ...(isYesNo(meta.kind) ? [{
      id: "agreeElectors", label: `同意票／${meta.kind === "referendum" && meta.rule !== "half" ? "投票權人" : "選舉人"}`, group: "選舉" as const,
      kind: "seq" as const, hue: meta.candidates[0].color,
      value: (id: string, ctx: Context) => { const r = res(id, ctx); return r && r.electors ? r.votes[0] / r.electors : null; },
      format: (v: number) => fmtPct(v),
      description: meta.rule === "half"
        ? "同意票 ÷ 選舉人數；修憲複決須超過 50% 才通過"
        : meta.rule === "old"
        ? "同意票 ÷ 選舉人數（舊制門檻為投票率 50%、同意票過有效票半數）"
        : meta.kind === "recall"
        ? "同意票 ÷ 選舉人數；須達 25% 且同意多於不同意才通過"
        : "同意票 ÷ 投票權人數；須達 25% 且同意多於不同意才通過",
    }] : []),
    {
      id: "turnout", label: "投票率", group: "選舉", kind: "seq", hue: theme.turnoutHue,
      value: (id, ctx) => { const r = res(id, ctx); return r && r.electors ? r.voted / r.electors : null; },
      format: (v) => fmtPct(v), description: "投票數 ÷ 選舉人數",
    },
    {
      id: "popTotal", label: "戶籍人口", group: "人口", kind: "seq", hue: theme.ageHue, count: true,
      value: (id, ctx) => pop(id, ctx)?.total || null,
      format: (v) => `${fmtInt(v)} 人`, description: "戶籍人口數；級距依畫面上各地的數值切分，每一級的地區數大致相同",
    },
    {
      id: "popDensity", label: "人口密度", group: "人口", kind: "seq", hue: theme.ageHue, count: true,
      value: (id, ctx) => { const t = pop(id, ctx)?.total, a = ctx.area?.get(id); return t && a ? t / a : null; },
      format: (v) => `${fmtInt(v)} 人／平方公里`,
      description: "每平方公里的戶籍人口（面積由地圖邊界計算）；級距依畫面上各地的數值切分，每一級的地區數大致相同",
    },
    {
      id: "share65", label: "65歲以上比例", group: "人口", kind: "seq", hue: theme.ageHue,
      value: (id, ctx) => pop(id, ctx)?.share65 ?? null,
      format: (v) => fmtPct(v), description: "戶籍人口中 65 歲以上的比例",
    },
    {
      id: "share2039", label: "20–39歲比例", group: "人口", kind: "seq", hue: theme.ageHue,
      value: (id, ctx) => pop(id, ctx)?.share2039 ?? null,
      format: (v) => fmtPct(v), description: "戶籍人口中 20 到 39 歲的比例",
    },
    {
      id: "sexRatio", label: "性別比", group: "人口", kind: "div",
      value: (id, ctx) => pop(id, ctx)?.sexRatio ?? null,
      format: (v) => v.toFixed(1), description: "每 100 位女性對應的男性人數；高於 100 代表男性較多",
    },
    ...cmpDefs,
    ...baseDefs,
  ];
}

// ---- colour scales ---------------------------------------------------------
export interface Scale {
  color: (v: number | null, id: string) => RGB;
  legend: { color: string; label: string }[][]; // one row per series (winner) or a single row
  legendRowLabels?: string[];
  /** Continuous legend: one CSS gradient per row plus tick labels. */
  gradient?: { rows: string[]; ticks: string[] };
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return NaN;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

// ---- party vote-share colours (winner map and per-candidate maps) ----------
function partyRamp(theme: Theme, partyId: number, fallback: string): string[] {
  const r = theme.partyRamps[partyId];
  if (r) return r;
  const n = theme.shareScale.kind === "steps" ? theme.shareScale.breaks.length + 1 : 6;
  return seqSteps(fallback, n, theme);
}

function shareColor(theme: Theme, ramp: string[], v: number): RGB {
  const sc = theme.shareScale;
  if (sc.kind === "steps") return hexToRgb(ramp[sc.breaks.filter((b) => v >= b).length]);
  // Continuous: interpolate between evenly spaced stops, like 公視's legend.
  const t = Math.max(0, Math.min(1, (v - sc.min) / (sc.max - sc.min))) * (ramp.length - 1);
  const i = Math.min(Math.floor(t), ramp.length - 2);
  return mix(ramp[i], ramp[i + 1], t - i);
}

function shareLegend(theme: Theme, ramps: string[][], rowLabels: string[]): Pick<Scale, "legend" | "legendRowLabels" | "gradient"> {
  const sc = theme.shareScale;
  if (sc.kind === "steps") {
    return {
      legend: ramps.map((r) => r.map((c, k) => ({ color: c, label: sc.labels[k] }))),
      legendRowLabels: rowLabels,
    };
  }
  return {
    legend: [],
    legendRowLabels: rowLabels,
    gradient: {
      rows: ramps.map((r) => `linear-gradient(to right, ${r.join(", ")})`),
      ticks: sc.ticks.map((t) => `${Math.round(t * 100)}`),
    },
  };
}

/** A year of recalls or by-elections on one map: each case in its leading
 *  side's colour (同意 / 不同意, or the winner's party), deeper for a larger
 *  share; rows are the legend. */
export function overviewScale(theme: Theme, rows: { partyId: number; color: string; name: string }[],
                              pick: (id: string) => { partyId: number; color: string; share: number } | null): Scale {
  return {
    color: (_v, id) => {
      const p = pick(id);
      return p ? shareColor(theme, partyRamp(theme, p.partyId, p.color), p.share) : theme.noData;
    },
    ...shareLegend(theme, rows.map((r) => partyRamp(theme, r.partyId, r.color)), rows.map((r) => r.name)),
  };
}

/** 「民進黨」 for 民主進步黨 etc.; other parties by their own name. */
export const shortParty = (partyId: number, name: string) => SHORT_PARTY[partyId] ?? name;

export function buildScale(def: MetricDef, ids: string[], ctx: Context, theme: Theme): Scale {
  const NO_DATA = theme.noData;
  const rampOf = (it: Item) => partyRamp(theme, it.partyId, it.color);
  if (def.kind === "winner") {
    // Legend: the parties / candidates that lead somewhere on the map now.
    // (By colour: a county's mayoral candidate shows as its party's row.)
    const bySeats = (id: string) => def.id === "winner" && seatMapAt(ctx.contest, id);
    const leader = (id: string): Item | undefined => {
      if (bySeats(id)) return seatLeader(ctx, id)?.item;
      const r = ctx.results.get(id);
      if (!r) return undefined;
      const items = def.id === "winner" ? leaderItems(ctx.contest, id) : ctx.contest.mapItemsFor(id);
      const w = electionStats(r, items).winner;
      return w < 0 ? undefined : items[w];
    };
    const leads = new Set<number>();
    for (const id of ids) {
      const it = leader(id);
      if (it) leads.add(it.partyId);
    }
    // The map shows one mayoral / township race: name its candidates (two
    // independents are told apart by colour, not by party).
    const race = !ctx.contest.council && ctx.contest.local && ids.length > 0
      && ids.every((id) => ctx.contest.inContest(id) && ctx.contest.itemsFor(id) === ctx.contest.itemsFor(ids[0]))
      ? ctx.contest.itemsFor(ids[0]) : null;
    const shown = (race ?? ctx.contest.top).filter((it) => leads.has(it.partyId));
    const top = shown.length ? shown : ctx.contest.top;
    return {
      color: (v, id) => {
        const it = v == null ? undefined : leader(id);
        return it ? shareColor(theme, rampOf(it), v!) : NO_DATA;
      },
      ...shareLegend(theme, top.map(rampOf), top.map((it) => it.name)),
    };
  }
  if (def.kind === "party") {
    const it = ctx.contest.top.find((x) => x.key === def.itemKey)!;
    const ramp = rampOf(it);
    return {
      color: (v) => (v == null || !Number.isFinite(v) ? NO_DATA : shareColor(theme, ramp, v)),
      ...shareLegend(theme, [ramp], [it.name]),
    };
  }

  if (def.kind === "flip") {
    // Flipped areas in the party now leading; the rest neutral.
    const lead = (id: string) => (ctx.cmp ? leaderAt(ctx.contest, ctx.results, id) : undefined);
    const shown = new Map<number, Item>();
    for (const id of ids) {
      if (def.value(id, ctx) === 1) { const it = lead(id); if (it) shown.set(it.partyId, it); }
    }
    const rows = [...shown.values()];
    const strong = (it: Item) => { const r = rampOf(it); return r[Math.min(r.length - 1, Math.round(r.length * 0.7))]; };
    return {
      color: (v, id) => {
        if (v == null) return NO_DATA;
        const it = v === 1 ? lead(id) : undefined;
        return it ? hexToRgb(strong(it)) : hexToRgb(theme.divMid);
      },
      legend: [[...rows.map((it) => ({ color: strong(it), label: `翻為${it.partyId < 0 ? it.name : SHORT_PARTY[it.partyId] ?? it.name}` })),
                { color: theme.divMid, label: "未翻轉" }]],
    };
  }

  const vals = ids.map((id) => def.value(id, ctx)).filter((v): v is number => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  const lo = quantile(vals, 0.02), hi = quantile(vals, 0.98);

  if (def.kind === "div") {
    const mid = def.center ?? 100;
    const d = Math.max(Math.abs(lo - mid), Math.abs(hi - mid), def.pp ? 0.005 : 1);
    // Percentage points: four steps a side, each a whole (even, past 1) number
    // of points; others three steps of a round size.
    const per = def.pp ? 4 : 3;
    let step = niceStep(d / 2.5);
    if (def.pp) { const s = Math.max(1, Math.ceil((d * 100) / per)); step = (s > 1 && s % 2 ? s + 1 : s) / 100; }
    const ks = Array.from({ length: per * 2 }, (_, i) => i - per + 0.5);
    const thresholds = ks.map((k) => mid + k * step);
    // Not a blend through the grey middle: that left the steps next to it
    // nearly grey on both sides, so small gains and losses looked alike.
    const colors = [
      ...divSteps(def.low ?? theme.divLow, per, theme).reverse(),
      theme.divMid,
      ...divSteps(def.high ?? theme.divHigh, per, theme),
    ];
    const rgb = colors.map(hexToRgb);
    const f = def.pp
      ? (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${+Math.abs(v * 100).toFixed(1)}`
      : (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
    return {
      color: (v) => (v == null || !Number.isFinite(v) ? NO_DATA : rgb[thresholds.filter((t) => v >= t).length]),
      legend: [colors.map((c, i) => ({
        color: c,
        // Percentage points: nine narrow cells, so each shows its midpoint.
        label: i === 0 ? `<${f(thresholds[0])}` : i === colors.length - 1 ? `≥${f(thresholds[i - 1])}`
          : def.pp ? f(Math.round(((thresholds[i - 1] + thresholds[i]) / 2) * 1e6) / 1e6)
          : `${f(thresholds[i - 1])}–${f(thresholds[i])}`,
      }))],
    };
  }

  if (def.count) {
    // Head counts span orders of magnitude, yet the areas on screen may all
    // sit within one (雲林's townships: 200–900 per km²). Quantiles give each
    // colour about as many areas; edges rounded to two significant digits.
    const CLASSES = 7;
    let edges = [...new Set(Array.from({ length: CLASSES - 1 }, (_, i) => +quantile(vals, (i + 1) / CLASSES).toPrecision(2)))]
      .filter((e) => e > 0 && e > vals[0]);
    if (edges.length < 2) {
      // One area, or all alike: two steps around it.
      const b = 10 ** Math.floor(Math.log10(Number.isFinite(lo) && lo >= 1 ? lo : 1));
      edges = [b, 2 * b];
    }
    const n = edges.length + 1;
    const colors = seqSteps(def.hue ?? theme.ageHue, n, theme);
    const rgb = colors.map(hexToRgb);
    const num = (v: number) => (v >= 1e4 ? `${+(v / 1e4).toFixed(1)}萬` : v.toLocaleString("zh-TW"));
    return {
      color: (v) => (v == null || !Number.isFinite(v) ? NO_DATA : rgb[edges.filter((t) => v >= t).length]),
      legend: [colors.map((c, i) => ({
        color: c,
        // Each cell's lower edge only: ranges of big numbers don't fit the cells.
        label: i === 0 ? `<${num(edges[0])}` : i === n - 1 ? `≥${num(edges[i - 1])}` : num(edges[i - 1]),
      }))],
    };
  }
  // Sequential: equal-width bins with round edges covering the 2nd–98th percentile.
  let step = niceStep(Math.max((hi - lo) / 6, 1e-4));
  let start = Math.floor(lo / step) * step;
  let edges: number[] = [];
  for (let e = start + step; e < hi && edges.length < 7; e += step) edges.push(+e.toFixed(6));
  if (edges.length < 2) { step /= 2; start = Math.floor(lo / step) * step; edges = [start + step, start + 2 * step]; }
  const n = edges.length + 1;
  const colors = seqSteps(def.hue ?? theme.ageHue, n, theme);
  const rgb = colors.map(hexToRgb);
  const pct = (v: number) => `${+(v * 100).toFixed(1)}%`;
  return {
    color: (v) => (v == null || !Number.isFinite(v) ? NO_DATA : rgb[edges.filter((t) => v >= t).length]),
    legend: [colors.map((c, i) => ({
      color: c,
      label: i === 0 ? `<${pct(edges[0])}` : i === n - 1 ? `≥${pct(edges[i - 1])}` : `${pct(edges[i - 1])}–${pct(edges[i])}`,
    }))],
  };
}
