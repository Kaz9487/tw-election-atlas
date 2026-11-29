// Data loading for the static JSON produced by scripts/05_export_web.py.
import { feature } from "topojson-client";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import type { Topology } from "topojson-specification";

/** "district": legislators' electoral districts, in place of townships. */
export type Level = "country" | "region" | "county" | "town" | "district" | "village";

export const LEVEL_LABEL: Record<Level, string> = {
  country: "全國",
  region: "區域",
  county: "縣市",
  town: "鄉鎮市區",
  district: "選區",
  village: "村里",
};

export const CHILD_LEVEL: Partial<Record<Level, Level>> = {
  country: "region",
  region: "county",
  county: "town",
  town: "village",
};

export interface Area {
  id: string;
  name: string;
  level: Level;
  parent: string | null;
}

export interface Candidate {
  /** Column key: "<no>" for president, "<county>_<no>" for mayors,
   *  "<county>_<district>_<no>" for councillors. */
  key: string;
  no: number;
  /** Local elections: the county this candidate ran in. */
  county?: string;
  /** Councillors / legislators: the district ("<county>_<district>") this
   *  candidate ran in; nationwide ones use "N<kind>" for the county. */
  district?: string;
  /** Legislators' party list: this "candidate" is a party, which won `seats`. */
  list?: boolean;
  seats?: number;
  name: string;
  party: string;
  party_id: number;
  elected: boolean;
  running_mate?: string | null;
  color: string;
  /** Township mayors: the township (8-digit code) the candidate ran in. */
  town?: string;
  /** Party whose colours to use when it differs from party_id (2012 宋楚瑜 ran
   *  by petition but led 親民黨). */
  color_party?: number;
}

export type ElectionKind = "national" | "local" | "council" | "legislator" | "partylist" | "referendum"
  | "byelection" | "recall" | "township";
/** Referendums and recalls: two lines, 同意 / 不同意, instead of candidates. */
export const isYesNo = (k: ElectionKind) => k === "referendum" || k === "recall";
/** What the picker groups elections by. */
export type ElectionType = "president" | "legislator" | "partylist" | "mayor" | "council" | "referendum"
  | "byelection" | "recall" | "township";

/** Kind of councillor district: ordinary, 平地原住民, 山地原住民. Indigenous
 *  voters vote only in their indigenous district, so the kinds don't overlap. */
export type DistrictKind = "o" | "p" | "m" | "l";  // l: legislators' party list

export interface District {
  key: string;
  county: string;
  no: number;
  kind: DistrictKind;
  /** e.g. 「第3選舉區」, 「第12選舉區（山地原住民）」 */
  label: string;
  /** Number elected. */
  seats: number;
  /** Townships wholly in the district. */
  towns: string[];
  /** Villages, for a township split between districts (新竹市 東區 / 北區). */
  villages?: string[];
}

export interface ElectionIndexEntry {
  slug: string;
  title: string;
  date: string;
  kind: ElectionKind;
  type: ElectionType;
  year: string;
  boundary_year: string;
  population_month: string;
  voting_age: number;
  /** Results not yet in the CEC database (taken from the counting site). */
  provisional?: boolean;
  /** Referendums: case number (or 「修憲複決」), short label, outcome.
   *  By-elections and recalls: label (「王鴻薇（臺北市第3選區立委）」), county. */
  case?: number | string;
  label?: string;
  passed?: boolean;
  county?: string;
}

export interface ElectionMeta {
  slug: string;
  title: string;
  date: string;
  kind: ElectionKind;
  /** Contests the CEC database doesn't have (e.g. 2022 嘉義市, voted later). */
  missing?: string[];
  /** Remarks by county, shown with that county's results and above
   *  (e.g. 2022 嘉義市 voted later). */
  notes?: Record<string, string>;
  /** Councillors: the districts. */
  districts?: District[];
  /** Set when the results come from the counting site, not the CEC database:
   *  where they come from and that they may still change. */
  provisional?: string;
  population_month: string;
  boundary_year: string;
  voting_age: number;
  /** Referendums: the two lines are 同意 / 不同意 as "candidates". */
  case?: number | string;
  label?: string;
  question?: string | null;
  /** quarter: 同意 > 不同意 and 同意 ≥ 1/4 of the electorate; half: 同意 > 1/2 of it;
   *  old (recalls before 2016-12): turnout ≥ 1/2 and 同意 > 1/2 of valid votes. */
  rule?: "quarter" | "half" | "old";
  /** By-elections and recalls: the county voting (the map starts there). */
  county?: string;
  /** Recalls: who and which office. */
  person?: string;
  office?: string;
  threshold?: number;
  passed?: boolean;
  candidates: Candidate[];
  /** Villages that no longer exist in the boundary release used; their votes
   *  only count at township level and above. */
  unplaced: { villages: number; voted: number; names: string[] };
}

export interface ElectionRow {
  electors: number;
  voted: number;
  valid: number;
  invalid: number;
  votes: number[]; // same order as meta.candidates (0 for other counties' candidates)
  /** Councillors: valid ballots by district kind (the denominators for candidate shares). */
  validBy?: Record<DistrictKind, number>;
  estimated: boolean;
}

export interface PopRow {
  households: number;
  m: number[]; // per age band (0-4 ... 95-99, 100+)
  f: number[];
}

export interface AreaProps {
  id: string;
  name: string;
}
export type AreaFeature = Feature<Geometry, AreaProps & Record<string, string>>;

const BASE = `${import.meta.env.BASE_URL}data/`;
const cache = new Map<string, Promise<unknown>>();

function getJSON<T>(path: string): Promise<T> {
  let p = cache.get(path);
  if (!p) {
    p = fetch(BASE + path).then((r) => {
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => cache.delete(path));
    cache.set(path, p);
  }
  return p as Promise<T>;
}

interface Packed {
  fields: string[];
  /** Dense rows, or sparse ones ({field index: value}, zeros left out). */
  rows: Record<string, (number | boolean)[] | Record<string, number | boolean>>;
}

export async function loadIndex() {
  return getJSON<{ elections: ElectionIndexEntry[]; recall_years?: YearViewEntry[]; byelection_years?: YearViewEntry[] }>("index.json");
}

/** 基本盤: each area's party votes in every election (03 → 05 export_history). */
export interface HistoryIndex {
  /** Oldest first; a row's entries follow this order. */
  elections: { slug: string; type: ElectionType; date: string; title: string }[];
  parties: { id: number; name: string; color: string }[];
  /** 陣營: all members' votes together; `lead` lends its colour. */
  camps: { key: string; name: string; lead: number; members: number[]; color: string }[];
}
/** Per area, per election: [valid, electors, votes of each party, votes of each
 *  camp (index order)] or 0. */
export type HistoryRow = (number[] | 0)[];
export const loadHistoryIndex = () => getJSON<HistoryIndex>("history/index.json");
export async function loadHistoryRows(county?: string): Promise<Map<string, HistoryRow>> {
  const d = await getJSON<{ rows: Record<string, HistoryRow> }>(county ? `history/villages/${county}.json` : "history/summary.json");
  return new Map(Object.entries(d.rows));
}

/** A year of recalls or by-elections, shown together on one map. */
export interface YearViewEntry { year: string; cases: number; passed?: number }
export interface RecallCase {
  slug: string;
  date: string;
  /** 「王鴻薇（臺北市第3選區立委）」 */
  label: string;
  person: string;
  office: string;
  county: string;
  passed: boolean;
  rule: "quarter" | "old";
  threshold: number;
  agree: number;
  against: number;
  valid: number;
  voted: number;
  electors: number;
}
export interface ByeCase {
  slug: string;
  date: string;
  /** 「臺北市第3選區立委」 */
  label: string;
  county: string;
  valid: number;
  voted: number;
  electors: number;
  /** Most votes first. */
  candidates: { name: string; party: string; party_id: number; color: string; elected: boolean; votes: number }[];
}
type Outlines = { type: "FeatureCollection"; features: AreaFeature[] };
/** One outline per case (id: its slug), larger areas first. */
export type YearView =
  | { kind: "recall"; year: string; cases: RecallCase[]; geo: Outlines }
  | { kind: "byelection"; year: string; cases: ByeCase[]; geo: Outlines };
export const loadYearView = (kind: "recall" | "byelection", year: string) => getJSON<YearView>(`${kind}s/${year}.json`);

export async function loadAreas(year: string): Promise<Map<string, Area>> {
  const raw = await getJSON<Record<string, [string, Level, string | null]>>(`areas/${year}.json`);
  const m = new Map<string, Area>();
  for (const [id, [name, level, parent]] of Object.entries(raw)) m.set(id, { id, name, level, parent });
  return m;
}

export async function loadElectionMeta(slug: string) {
  return getJSON<ElectionMeta>(`elections/${slug}/meta.json`);
}

/** Unpack by field name: a county's village file in a local election only
 *  carries its own candidates' columns ("c_<key>"); the rest are 0. */
function unpackElection(p: Packed, keys: string[]): Map<string, ElectionRow> {
  const at = (name: string) => p.fields.indexOf(name);
  const [ie, iv, iva, ii, ies] = ["electors", "voted", "valid", "invalid", "estimated"].map(at);
  const cols = keys.map((k) => at(`c_${k}`));
  const kinds = (["o", "p", "m", "l"] as const).map((k) => at(`valid_${k}`));
  const out = new Map<string, ElectionRow>();
  for (const [id, raw] of Object.entries(p.rows)) {
    const r = raw as Record<number, number | boolean | undefined>;
    const n = (i: number) => (i < 0 ? 0 : ((r[i] as number | undefined) ?? 0));
    out.set(id, {
      electors: n(ie),
      voted: n(iv),
      valid: n(iva),
      invalid: n(ii),
      votes: cols.map(n),
      ...(kinds[0] >= 0 ? { validBy: { o: n(kinds[0]), p: n(kinds[1]), m: n(kinds[2]), l: n(kinds[3]) } } : {}),
      estimated: !!r[ies],
    });
  }
  return out;
}

export async function loadElectionSummary(slug: string, keys: string[]) {
  return unpackElection(await getJSON<Packed>(`elections/${slug}/summary.json`), keys);
}

export async function loadElectionVillages(slug: string, county: string, keys: string[]) {
  return unpackElection(await getJSON<Packed>(`elections/${slug}/villages/${county}.json`), keys);
}

function unpackPop(p: Packed): Map<string, PopRow> {
  const out = new Map<string, PopRow>();
  const n = (p.fields.length - 1) / 2;
  for (const [id, r] of Object.entries(p.rows)) {
    const v = r as number[];
    out.set(id, { households: v[0], m: v.slice(1, 1 + n), f: v.slice(1 + n, 1 + 2 * n) });
  }
  return out;
}

export async function loadPopSummary(month: string) {
  return unpackPop(await getJSON<Packed>(`population/${month}/summary.json`));
}

export async function loadPopVillages(month: string, county: string) {
  return unpackPop(await getJSON<Packed>(`population/${month}/villages/${county}.json`));
}

const geoCache = new Map<string, Promise<AreaFeature[]>>();

/** Load one TopoJSON file and return its (single) object as GeoJSON features. */
export function loadGeo(year: string, path: string): Promise<AreaFeature[]> {
  return loadTopo(`geo/${year}/${path}`);
}

/** Legislators' district outlines (id "D<county>_<no>", name, county). */
export function loadDistrictGeo(slug: string): Promise<AreaFeature[]> {
  return loadTopo(`elections/${slug}/districts.json`);
}

/** The townships inside districts of several townships (id: the township,
 *  or "D<key>T<township>" for part of a split one; district, county). */
export function loadPiecesGeo(slug: string): Promise<AreaFeature[]> {
  return loadTopo(`elections/${slug}/pieces.json`);
}

/** Legislators: population by district (same layout as the population files). */
export async function loadDistrictPop(slug: string) {
  return unpackPop(await getJSON<Packed>(`elections/${slug}/district_pop.json`));
}

function loadTopo(key: string): Promise<AreaFeature[]> {
  let p = geoCache.get(key);
  if (!p) {
    p = getJSON<Topology>(key).then((topo) => {
      const name = Object.keys(topo.objects)[0];
      const fc = feature(topo, topo.objects[name]) as unknown as FeatureCollection<Geometry, AreaProps & Record<string, string>>;
      return fc.features;
    });
    geoCache.set(key, p);
  }
  return p;
}
