import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import MapView, { featuresBBox } from "./MapView";
import Sidebar from "./Sidebar";
import About from "./About";
import YearPanel, { winnerOf } from "./YearPanel";
import {
  LEVEL_LABEL, loadAreas, loadDistrictGeo, loadDistrictPop, loadElectionMeta, loadPiecesGeo, loadElectionSummary,
  loadElectionVillages, loadGeo,
  loadIndex, loadPopSummary, loadPopVillages, loadYearView, loadHistoryIndex, loadHistoryRows,
  type HistoryIndex, type HistoryRow,
  type Area, type AreaFeature, type ElectionIndexEntry, type ElectionMeta, type ElectionRow, type ElectionType,
  type ByeCase, type District, type ElectionRow as Row, type Level, type PopRow, type RecallCase, type YearView, type YearViewEntry,
} from "./data";
import { areaKm2, isLy, lyId, buildContest, buildScale, electionStats, fmtPct, leaderItems, metricDefs, overviewScale, seatMapAt, shortParty, compareAt, comparePopAt, type BaseData, type Compare, type Context } from "./metrics";
import { THEMES, initialTheme, saveTheme, type ThemeName } from "./theme";
import { addLyRows, assignUnlisted, lyDistrictId, splitCounties } from "./lydistricts";
import type { Deck } from "@deck.gl/core";
import ExportPanel from "./ExportPanel";
import { gradientColors, type LegendSpec } from "./exportImage";

const SIDEBAR_DEFAULT = 420;
const SIDEBAR_KEY = "tw-election-sidebar-w";
// Keep the map at least 480px wide so its controls never collide.
const clampSidebar = (w: number) => Math.round(Math.max(300, Math.min(w, window.innerWidth - 480)));

/** Phones and narrow windows: the details panel becomes a sheet under the map. */
const NARROW = "(max-width: 900px)";
const isNarrow = () => window.matchMedia(NARROW).matches;
function useNarrow() {
  const [narrow, setNarrow] = useState(isNarrow);
  useEffect(() => {
    const mq = window.matchMedia(NARROW);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}
/** Sheet height: folded shows just the area name; it never covers the map controls. */
const SHEET_MIN = 76;
const sheetDefault = () => Math.round(window.innerHeight * 0.42);

const LEVELS: Level[] = ["country", "region", "county", "town", "village"];
/** Councillors and legislators: counties divide into electoral districts;
 *  a district of several townships divides into them, then villages. */
const DISTRICT_LEVELS: Level[] = ["country", "region", "county", "district", "town", "village"];
const TYPE_LABEL: Record<ElectionType, string> = {
  president: "總統", legislator: "區域立委", partylist: "不分區", mayor: "縣市長", council: "縣市議員",
  referendum: "公投", byelection: "補選", recall: "罷免", township: "鄉鎮市長",
};
/** Picker text for one election: the year; for referendums year, case and
 *  topic; for by-elections and recalls the date and who / which seat. */
const optionLabel = (e: ElectionIndexEntry) =>
  e.type === "referendum"
    ? `${e.year} ${typeof e.case === "number" ? `第${e.case}案` : e.case}・${e.label}（${e.passed ? "通過" : "不通過"}）`
    : e.type === "recall" ? `${e.date.replaceAll("-", "/")} ${e.label}（${e.passed ? "通過" : "不通過"}）`
    : e.type === "byelection" ? `${e.date.replaceAll("-", "/")} ${e.label}`
    : e.year;
/** Short name of an election compared with: 「2020 總統」, 「2025 第21案」. */
const cmpName = (e: ElectionIndexEntry) => e.type === "referendum"
  ? `${e.year} ${typeof e.case === "number" ? `第${e.case}案` : e.case}`
  : `${e.year} ${TYPE_LABEL[e.type]}`;
/** The picker's four groups; a group of two types gets a small second toggle. */
const GROUPS: { label: string; types: ElectionType[] }[] = [
  { label: "總統", types: ["president"] },
  { label: "立委", types: ["legislator", "partylist"] },
  { label: "地方選舉", types: ["mayor", "council", "township"] },
  { label: "公投", types: ["referendum"] },
  { label: "補選罷免", types: ["byelection", "recall"] },
];
const SUB_LABEL: Partial<Record<ElectionType, string>> = {
  legislator: "區域", partylist: "不分區", mayor: "縣市長", council: "議員", township: "鄉鎮市長",
};
/** By-elections and recalls vote in one county or district: the map keeps to
 *  the areas that voted and starts at that county. */
type PartialType = "byelection" | "recall";
const isPartial = (ty: ElectionType): ty is PartialType => ty === "byelection" || ty === "recall";
/** Local elections can be shown by legislators' districts (立委選區). */
const LOCAL_TYPES: ElectionType[] = ["mayor", "council", "township"];
/** The legislators' districts in force at a local election: the last
 *  legislator election before it (lines are redrawn only for a new term). */
const lyEntryFor = (e: ElectionIndexEntry, all: ElectionIndexEntry[]) => (!LOCAL_TYPES.includes(e.type) ? undefined
  : all.filter((x) => x.type === "legislator" && +x.year < +e.year).sort((a, b) => +b.year - +a.year)[0]);
/** Area ids of districts, keyed by their district keys: "D<key>" for an
 *  election's own, "<county>L<no>" for legislators' in a local election. */
const ownDistrictId = (key: string) => `D${key}`;

interface Loaded {
  entry: ElectionIndexEntry;
  meta: ElectionMeta;
  /** The previous election of the same type (mayors, councillors), for seat changes. */
  prev?: ElectionMeta;
  areas: Map<string, Area>;
  children: Map<string, Area[]>;
  /** The drill-down levels (townships, or electoral districts). */
  levels: Level[];
  /** Districts that divide into townships (district mode). */
  withPieces?: Set<string>;
  /** District mode: township names (only some townships are areas then). */
  townNames?: Map<string, string>;
  /** A local election shown by legislators' districts: which election's. */
  ly?: { slug: string; districts: Map<string, District> };
}

export default function App() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Map<string, ElectionRow>>(new Map());
  const [pop, setPop] = useState<Map<string, PopRow>>(new Map());
  const [focusId, setFocusId] = useState("TW");
  const [selectedId, setSelectedId] = useState("TW");
  const [hover, setHover] = useState<{ id: string; x: number; y: number; fromMap: boolean } | null>(null);
  const [metricId, setMetricId] = useState("winner");
  const [features, setFeatures] = useState<AreaFeature[]>([]);
  const [major, setMajor] = useState<AreaFeature[]>([]);
  // The unit the map is coloured by. The effective unit is never coarser than
  // the level just below the current scope, so drilling in keeps working.
  const [preferredUnit, setPreferredUnit] = useState<Level>("region");
  const [context, setContext] = useState<AreaFeature[]>([]);
  const [loadingLevel, setLoadingLevel] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [themeName, setThemeName] = useState<ThemeName>(initialTheme);
  const narrow = useNarrow();
  // On a phone the legend starts folded and the map flat (no hover to lift areas).
  const [legendOpen, setLegendOpen] = useState(() => !isNarrow());
  const [flat, setFlat] = useState(isNarrow);
  const [sheetH, setSheetH] = useState(sheetDefault);
  const [resetCount, setResetCount] = useState(0);
  const [sidebarW, setSidebarW] = useState(() => {
    const saved = Number(localStorage.getItem(SIDEBAR_KEY));
    return saved ? clampSidebar(saved) : SIDEBAR_DEFAULT;
  });
  const [dragging, setDragging] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const deckHandle = useRef<Deck | null>(null);
  useEffect(() => { localStorage.setItem(SIDEBAR_KEY, String(sidebarW)); }, [sidebarW]);

  // Drag the divider to resize the sidebar; double-click restores the default.
  // On a phone it is the sheet's handle: drag it up or down, tap to fold / unfold.
  const dragStart = useRef({ y: 0, moved: false });
  const onDividerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = { y: e.clientY, moved: false };
    setDragging(true);
  };
  const onDividerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || !mainRef.current) return;
    const r = mainRef.current.getBoundingClientRect();
    if (!narrow) { setSidebarW(clampSidebar(r.right - e.clientX - 3)); return; }
    if (Math.abs(e.clientY - dragStart.current.y) > 6) dragStart.current.moved = true;
    if (dragStart.current.moved) setSheetH(Math.round(Math.max(SHEET_MIN, Math.min(r.bottom - e.clientY - 11, r.height - 150))));
  };
  const onDividerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
    if (narrow && !dragStart.current.moved) setSheetH((h) => (h > SHEET_MIN + 20 ? SHEET_MIN : sheetDefault()));
  };
  const theme = THEMES[themeName];
  useEffect(() => {
    document.documentElement.dataset.theme = themeName;
    saveTheme(themeName);
  }, [themeName]);

  // --- election list, then the chosen election's data ---
  const [elections, setElections] = useState<ElectionIndexEntry[]>([]);
  const [slug, setSlug] = useState<string | null>(null);
  // The election compared with (對照): "auto" = the previous one of the same
  // type, "none", or a slug. Back to "auto" whenever the election changes.
  const [cmpChoice, setCmpChoice] = useState("auto");
  // Local elections: districts by legislators' lines (立委選區) instead of
  // townships (or the councillors' own districts). Kept across elections.
  const [lyMode, setLyMode] = useState(false);
  // 基本盤: every area's party votes across elections, and the types counted.
  const [histIndex, setHistIndex] = useState<HistoryIndex | null>(null);
  const [histRows, setHistRows] = useState<Map<string, HistoryRow>>(new Map());
  const histCounties = useRef(new Set<string>());
  const [baseTypes, setBaseTypes] = useState(() => new Set(["president", "mayor"]));
  useEffect(() => {
    Promise.all([loadHistoryIndex(), loadHistoryRows()])
      .then(([i, r]) => { setHistIndex(i); setHistRows((m) => new Map([...r, ...m])); })
      .catch(() => {});  // the rest of the site works without it
  }, []);
  useEffect(() => { setCmpChoice("auto"); }, [slug]);
  const [cmpData, setCmpData] = useState<{
    slug: string; meta: ElectionMeta; results: Map<string, Row>; pop: Map<string, PopRow>; counties: Set<string>;
  } | null>(null);
  // Recalls and by-elections: a whole year's cases on one map (ovYear set),
  // or one case.
  const [yearLists, setYearLists] = useState<Record<PartialType, YearViewEntry[]>>({ recall: [], byelection: [] });
  const [ovYear, setOvYear] = useState<string | null>(null);
  const [ovKind, setOvKind] = useState<PartialType>("recall");
  const [ovData, setOvData] = useState<YearView | null>(null);
  useEffect(() => {
    loadIndex().then(({ elections, recall_years, byelection_years }) => {
      setElections(elections);
      setYearLists({ recall: recall_years ?? [], byelection: byelection_years ?? [] });
      setSlug(elections[0].slug);
    }).catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (!ovYear) return;
    let off = false;
    loadYearView(ovKind, ovYear).then((d) => { if (!off) setOvData(d); }).catch((e) => setError(String(e)));
    return () => { off = true; };
  }, [ovYear, ovKind]);

  useEffect(() => {
    const entry = elections.find((e) => e.slug === slug);
    if (!entry) return;
    let cancelled = false;
    (async () => {
      const prevEntry = entry.type === "president" || entry.type === "referendum" || isPartial(entry.type) ? undefined
        : elections.filter((e) => e.type === entry.type && +e.year < +entry.year).sort((a, b) => +b.year - +a.year)[0];
      const [meta, areas, prev] = await Promise.all([
        loadElectionMeta(entry.slug), loadAreas(entry.boundary_year),
        prevEntry ? loadElectionMeta(prevEntry.slug) : Promise.resolve(undefined),
      ]);
      // Councillors and legislators: electoral districts replace townships
      // under each county; a district of several townships divides into them
      // (part of a split township: "D<key>T<township>"). A local election may
      // take legislators' districts instead ("<county>L<no>", added up below).
      const lyEntry = lyMode ? lyEntryFor(entry, elections) : undefined;
      const lyMeta = lyEntry ? await loadElectionMeta(lyEntry.slug) : undefined;
      const lyDistricts = (lyMeta?.districts ?? []).filter((d) => d.kind === "o");
      const ownDistricts = (meta.kind === "legislator" || meta.kind === "council") && meta.districts;
      let levels = LEVELS;
      let withPieces: Set<string> | undefined;
      let districtPop: Map<string, PopRow> | undefined;
      let townNames: Map<string, string> | undefined;
      if (lyDistricts.length || ownDistricts) {
        const [dists, idOf] = lyDistricts.length ? [lyDistricts, lyDistrictId] : [meta.districts!, ownDistrictId];
        levels = DISTRICT_LEVELS;
        withPieces = new Set();
        townNames = new Map();
        for (const a of [...areas.values()]) if (a.level === "town") { townNames.set(a.id, a.name); areas.delete(a.id); }
        const home = new Map<string, string>();    // village of a split township -> its parent
        const byTown = new Map<string, string>();  // whole township -> its villages' parent
        for (const d of dists) {
          if (d.kind !== "o") continue;
          const id = idOf(d.key);
          areas.set(id, { id, name: lyDistricts.length ? `立委${d.label}` : d.label, level: "district", parent: d.county });
          const split = [...new Set((d.villages ?? []).map((v) => v.slice(0, 8)))];
          const several = d.towns.length + split.length > 1;
          if (several) withPieces.add(id);
          for (const t of d.towns) {
            if (several) areas.set(t, { id: t, name: townNames.get(t) ?? t, level: "town", parent: id });
            byTown.set(t, several ? t : id);
          }
          if (several) {
            for (const t of split) areas.set(`${id}T${t}`, { id: `${id}T${t}`, name: `${townNames.get(t) ?? t}（部分）`, level: "town", parent: id });
          }
          for (const v of d.villages ?? []) home.set(v, several ? `${id}T${v.slice(0, 8)}` : id);
        }
        for (const a of [...areas.values()]) {
          if (a.level !== "village") continue;
          const id = home.get(a.id) ?? byTown.get(a.id.slice(0, 8));
          if (id) areas.set(a.id, { ...a, parent: id });
        }
        if (!lyDistricts.length) districtPop = await loadDistrictPop(entry.slug);
      }
      const children = new Map<string, Area[]>();
      for (const a of areas.values()) {
        if (!a.parent) continue;
        if (!children.has(a.parent)) children.set(a.parent, []);
        children.get(a.parent)!.push(a);
      }
      const [res, p, counties] = await Promise.all([
        loadElectionSummary(entry.slug, meta.candidates.map((c) => c.key)),
        loadPopSummary(entry.population_month),
        loadGeo(entry.boundary_year, "counties.json"),
      ]);
      if (cancelled) return;
      let popAll = districtPop ? new Map([...p, ...districtPop]) : p;
      if (lyDistricts.length) {
        // Legislators' districts: their townships and villages added up (the
        // villages of split townships come from those counties' village files).
        const parts = await Promise.all(splitCounties(lyDistricts).map((c) => Promise.all([
          loadElectionVillages(entry.slug, c, meta.candidates.map((x) => x.key)).catch(() => new Map<string, Row>()),
          loadPopVillages(entry.population_month, c).catch(() => new Map<string, PopRow>()),
        ])));
        for (const [r] of parts) for (const [k, v] of r) res.set(k, v);
        popAll = new Map([...popAll, ...parts.flatMap(([, q]) => [...q])]);
        const extra = await assignUnlisted(entry.boundary_year, lyEntry!.slug, lyDistricts,
                                           parts.flatMap(([r, q]) => [...r.keys(), ...q.keys()]));
        if (cancelled) return;
        addLyRows(res, popAll, lyDistricts, extra);
      }
      if (isPartial(entry.type)) {
        // Only the areas that voted (villages: those whose township did).
        for (const a of [...areas.values()]) {
          if (!res.has(a.level === "village" ? a.id.slice(0, 8) : a.id)) areas.delete(a.id);
        }
        for (const [k, list] of children) {
          const kept = list.filter((a) => areas.has(a.id));
          if (areas.has(k)) children.set(k, kept); else children.delete(k);
        }
        // Population above township level: the townships that voted.
        popAll = new Map(popAll);
        for (const a of areas.values()) {
          if (a.level !== "country" && a.level !== "region" && a.level !== "county") continue;
          const towns = [...areas.values()].filter((t) => t.level === "town" && popAll.has(t.id)
            && (a.level === "country" || t.id.startsWith(a.id) || areas.get(t.id.slice(0, 5))?.parent === a.id));
          const sum = (k: "m" | "f") => towns.reduce((s, t) => s.map((x, i) => x + popAll.get(t.id)![k][i]), popAll.get(towns[0].id)![k].map(() => 0));
          if (towns.length) popAll.set(a.id, { households: towns.reduce((s, t) => s + popAll.get(t.id)!.households, 0), m: sum("m"), f: sum("f") });
        }
      }
      // Village boundaries differ between elections: keep the current place if
      // it exists in this one, otherwise fall back to its township / county.
      const keep = (id: string) => [id, id.slice(0, 8), id.slice(0, 5), id.slice(1, 6)].find((x) => areas.has(x)) ?? "TW";
      const start = isPartial(entry.type) && meta.county && areas.has(meta.county) ? () => meta.county! : keep;
      setFocusId(start);
      setSelectedId(start);
      setHover(null);
      setResults(res);
      setPop(popAll);
      setContext(counties);
      setLoaded({ entry, meta, prev, areas, children, levels, withPieces, townNames,
                  ly: lyEntry && lyDistricts.length ? { slug: lyEntry.slug, districts: new Map(lyDistricts.map((d) => [d.key, d])) } : undefined });
    })().catch((e) => setError(String(e)));
    return () => { cancelled = true; };
  }, [elections, slug, lyMode]);

  const areas = loaded?.areas;
  const levels = loaded?.levels ?? LEVELS;
  const depth = (l: Level) => levels.indexOf(l);
  const focus = areas?.get(focusId);
  const selected = areas?.get(selectedId) ?? focus;

  // Map units offered below the scope. In district mode a district shows its
  // townships (or villages if it has one township) with no choice, and
  // townships only exist inside districts.
  const districtMode = levels.includes("district");
  const units: Level[] = !focus ? []
    : !districtMode ? levels.slice(depth(focus.level) + 1)
    : focus.level === "district" ? [loaded!.withPieces!.has(focus.id) ? "town" : "village"]
    : focus.level === "town" ? ["village"]
    : levels.slice(depth(focus.level) + 1).filter((l) => l !== "town");
  // Local elections: legislators' districts in place of townships (or the
  // councillors' own districts), offered beside the units from the county up.
  const lyOffer = !!loaded && !!focus && (focus.level === "country" || focus.level === "region" || focus.level === "county")
    && !!lyEntryFor(loaded.entry, elections);
  const unit: Level | null = units.length
    ? units.find((l) => depth(l) >= depth(preferredUnit)) ?? units[units.length - 1]
    : null;
  /** Is area `id` the scope or inside it? (follows the area tree) */
  const isUnder = (id: string, top: string) => {
    for (let a = areas?.get(id); a; a = a.parent ? areas!.get(a.parent) : undefined) if (a.id === top) return true;
    return false;
  };

  // --- load the geometry (and village stats) for the scope and unit ---
  useEffect(() => {
    if (!loaded || !focus || !unit || focus.level === "village") return;
    const { entry, meta, areas } = loaded;
    const year = entry.boundary_year;
    let cancelled = false;
    setLoadingLevel(true);

    // Counties inside the current scope.
    let home: Area | undefined = focus;
    while (home && home.level !== "county" && home.parent) home = areas.get(home.parent);
    const counties = [...areas.values()].filter((a) => a.level === "county" && (
      focus.level === "country" || a.parent === focus.id || a.id === home?.id));
    const countySet = new Set(counties.map((c) => c.id));
    const within = (p: Record<string, string>) =>
      focus.level === "country" ? true
        : focus.level === "region" ? (p.region ?? areas.get(p.county)?.parent) === focus.id
        : focus.level === "county" ? (p.county ?? p.id) === focus.id
        : districtMode ? isUnder(p.id, focus.id)
        : p.town === focus.id;

    // Outlines of the districts (and their township parts): the election's own,
    // or the legislators' with their ids as areas here.
    const lySlug = loaded.ly?.slug;
    const relabel = (fs: AreaFeature[]) => fs.map((f) => (f.properties.id.startsWith("D")
      ? { ...f, properties: { ...f.properties, id: lyId(f.properties.id) } } : f));
    const districtGeo = async () => (lySlug ? relabel(await loadDistrictGeo(lySlug)) : loadDistrictGeo(entry.slug));
    const piecesGeo = async () => (lySlug ? relabel(await loadPiecesGeo(lySlug)) : loadPiecesGeo(entry.slug));

    (async () => {
      let feats: AreaFeature[] = [];
      if (unit === "region") feats = await loadGeo(year, "regions.json");
      else if (unit === "county") feats = (await loadGeo(year, "counties.json")).filter((f) => within(f.properties));
      else if (unit === "town") feats = (districtMode ? await piecesGeo() : await loadGeo(year, "towns.json"))
        .filter((f) => within(f.properties));
      else if (unit === "district") feats = (await districtGeo()).filter((f) => within(f.properties));
      else {
        const parts = await Promise.all(counties.map((c) => Promise.all([
          loadGeo(year, `villages/${c.id}.json`),
          loadElectionVillages(entry.slug, c.id, meta.candidates.map((x) => x.key)),
          loadPopVillages(entry.population_month, c.id),
        ])));
        feats = parts.flatMap(([geo]) => geo).filter((f) => within(f.properties));
        // By-elections / recalls: a district may take part of a township.
        if (isPartial(entry.type)) {
          const voted = new Set(parts.flatMap(([, r]) => [...r.keys()]));
          feats = feats.filter((f) => voted.has(f.properties.id));
        }
        if (!cancelled) {
          setResults((m) => {
            const missing = parts.filter(([geo]) => geo[0] && !m.has(geo[0].properties.id));
            return missing.length ? new Map([...m, ...missing.flatMap(([, r]) => [...r])]) : m;
          });
          setPop((m) => {
            const missing = parts.filter(([geo]) => geo[0] && !m.has(geo[0].properties.id));
            return missing.length ? new Map([...m, ...missing.flatMap(([, , q]) => [...q])]) : m;
          });
        }
      }

      // Thicker boundaries one level above the unit (e.g. county lines over towns),
      // when that level is finer than the scope itself.
      let maj: AreaFeature[] = [];
      if (depth(unit) - 1 > depth(focus.level)) {
        if (unit === "county") maj = await loadGeo(year, "regions.json");
        else if (unit === "town" || unit === "district") maj = (await loadGeo(year, "counties.json")).filter((f) => within(f.properties));
        else if (districtMode) maj = (await districtGeo()).filter((f) => countySet.has(f.properties.county) && within(f.properties));
        else maj = (await loadGeo(year, "towns.json")).filter((f) => countySet.has(f.properties.county) && within(f.properties));
      }
      if (isPartial(entry.type)) {
        feats = feats.filter((f) => areas.has(f.properties.id));
        maj = maj.filter((f) => areas.has(f.properties.id));
      }
      if (!cancelled) { setFeatures(feats); setMajor(maj); setLoadingLevel(false); }
    })().catch((e) => setError(String(e)));
    return () => { cancelled = true; };
  }, [loaded, focus, unit]); // eslint-disable-line react-hooks/exhaustive-deps

  // 基本盤 village rows: the counties on a village map and the one selected in.
  useEffect(() => {
    if (!histIndex || !areas) return;
    const need = new Set<string>();
    if (unit === "village") for (const f of features) need.add(f.properties.id.slice(0, 5));
    for (let a = areas.get(selectedId); a; a = a.parent ? areas.get(a.parent) : undefined) if (a.level === "county") need.add(a.id);
    const todo = [...need].filter((c) => /^\d{5}$/.test(c) && !histCounties.current.has(c));
    if (!todo.length) return;
    todo.forEach((c) => histCounties.current.add(c));
    Promise.all(todo.map((c) => loadHistoryRows(c).catch(() => new Map<string, HistoryRow>())))
      .then((parts) => setHistRows((m) => new Map([...m, ...parts.flatMap((p) => [...p])])));
  }, [histIndex, areas, unit, features, selectedId]);

  // --- the election compared with ---
  const cmpSlug = useMemo(() => {
    const e = loaded?.entry;
    if (!e || isPartial(e.type) || cmpChoice === "none") return null;
    if (cmpChoice !== "auto") return cmpChoice;
    if (e.type === "referendum") return null;
    return elections.filter((x) => x.type === e.type && +x.year < +e.year).sort((a, b) => +b.year - +a.year)[0]?.slug ?? null;
  }, [loaded, cmpChoice, elections]);
  const lyDistricts = loaded?.ly?.districts;
  useEffect(() => {
    if (!cmpSlug) { setCmpData(null); return; }
    let off = false;
    (async () => {
      const m = await loadElectionMeta(cmpSlug);
      // Its results, and the population at its date (with its districts').
      const [res, p, dp] = await Promise.all([
        loadElectionSummary(cmpSlug, m.candidates.map((c) => c.key)),
        loadPopSummary(m.population_month),
        (m.kind === "council" || m.kind === "legislator") && m.districts
          ? loadDistrictPop(cmpSlug).catch(() => new Map<string, PopRow>()) : Promise.resolve(new Map<string, PopRow>()),
      ]);
      let pop = new Map([...p, ...dp]);
      if (lyDistricts) {
        // The same legislators' districts, added up from this election's areas.
        const ds = [...lyDistricts.values()];
        const parts = await Promise.all(splitCounties(ds).map((c) => Promise.all([
          loadElectionVillages(cmpSlug, c, m.candidates.map((x) => x.key)).catch(() => new Map<string, Row>()),
          loadPopVillages(m.population_month, c).catch(() => new Map<string, PopRow>()),
        ])));
        for (const [r] of parts) for (const [k, v] of r) res.set(k, v);
        pop = new Map([...pop, ...parts.flatMap(([, q]) => [...q])]);
        const boundary = elections.find((e) => e.slug === cmpSlug)?.boundary_year ?? m.boundary_year;
        addLyRows(res, pop, ds, await assignUnlisted(boundary, loaded!.ly!.slug, ds, parts.flatMap(([r, q]) => [...r.keys(), ...q.keys()])));
      }
      if (!off) setCmpData({ slug: cmpSlug, meta: m, results: res, pop, counties: new Set() });
    })().catch((e) => setError(String(e)));
    return () => { off = true; };
  }, [cmpSlug, lyDistricts]);
  // Its village rows for the counties on the map (villages match by code).
  useEffect(() => {
    if (!cmpData || unit !== "village") return;
    const need = [...new Set(features.map((f) => f.properties.id.slice(0, 5)))]
      .filter((c) => /^\d{5}$/.test(c) && !cmpData.counties.has(c));
    if (!need.length) return;
    let off = false;
    const keys = cmpData.meta.candidates.map((x) => x.key);
    const month = cmpData.meta.population_month;
    Promise.all(need.map((c) => Promise.all([
      loadElectionVillages(cmpData.slug, c, keys).catch(() => new Map<string, Row>()),
      loadPopVillages(month, c).catch(() => new Map<string, PopRow>()),
    ]))).then((parts) => {
      if (off) return;
      setCmpData((d) => (d && d.slug === cmpData.slug
        ? { ...d, results: new Map([...d.results, ...parts.flatMap(([r]) => [...r])]),
            pop: new Map([...d.pop, ...parts.flatMap(([, q]) => [...q])]), counties: new Set([...d.counties, ...need]) }
        : d));
    });
    return () => { off = true; };
  }, [cmpData, features, unit]);

  // --- navigation ---
  const goTo = useCallback((id: string) => {
    const a = areas?.get(id);
    if (!a) return;
    setHover(null);
    if (a.level === "village") { setFocusId(a.parent!); setSelectedId(id); }
    else { setFocusId(id); setSelectedId(id); }
  }, [areas]);

  // By-elections and recalls vote in one county: it is the top (the country
  // and region above it would show the same votes on a nearly empty map).
  const topId = loaded && isPartial(loaded.entry.type) && loaded.meta.county && areas?.has(loaded.meta.county)
    ? loaded.meta.county : "TW";
  const inOverview = !!loaded && isPartial(loaded.entry.type) && !!ovYear;
  const goUp = useCallback(() => {
    if (!areas || inOverview) return;
    const sel = areas.get(selectedId);
    if (sel?.level === "village") { setSelectedId(sel.parent!); return; }
    const f = areas.get(focusId);
    if (f?.id === topId) {
      // A recall's or by-election's top: back to its year's overview.
      const ty = loaded?.entry.type;
      if (ty && isPartial(ty)) { setHover(null); setOvKind(ty); setOvYear(loaded!.entry.year); }
      return;
    }
    if (f?.parent) goTo(f.parent);
  }, [areas, focusId, selectedId, goTo, topId, inOverview, loaded]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !showAbout) goUp(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goUp, showAbout]);

  // Clicking an area goes to it, whatever the unit: a village selects it inside
  // its township (clicking it again deselects it).
  const onMapClick = useCallback((id: string) => {
    const a = areas?.get(id);
    if (!a) return;
    if (a.level === "village" && focusId === a.parent) setSelectedId((s) => (s === id ? a.parent! : id));
    else goTo(id);
  }, [areas, goTo, focusId]);

  // --- metric / colour scale for the visible areas ---
  const meta = useMemo(() => (loaded ? {
    ...loaded.meta,
    candidates: loaded.meta.candidates.map((c) => ({ ...c, color: theme.partyColors[c.color_party ?? c.party_id] ?? c.color })),
  } : null), [loaded, theme]);
  // Which candidates / party totals each area shows (local elections differ by county).
  const twRow = results.get("TW");
  const areaMap = loaded?.areas;
  const prevMeta = loaded?.prev;
  const contest = useMemo(() => (meta ? buildContest(meta, twRow, (c) => areaMap?.get(c)?.parent, prevMeta) : null),
                          [meta, twRow, areaMap, prevMeta]);
  const cmp = useMemo((): Compare | undefined => {
    if (!cmpData || !meta) return undefined;
    const m = { ...cmpData.meta, candidates: cmpData.meta.candidates.map((c) => ({ ...c, color: theme.partyColors[c.color_party ?? c.party_id] ?? c.color })) };
    const c = buildContest(m, cmpData.results.get("TW"), (x) => areaMap?.get(x)?.parent);
    // Districts compare only where both elections drew them the same.
    const shape = (d: District) => JSON.stringify([d.towns, d.villages ?? []]);
    const theirs = new Map((m.districts ?? []).map((d) => [d.key, shape(d)]));
    const same = new Set((meta.districts ?? []).filter((d) => theirs.get(d.key) === shape(d)).map((d) => d.key));
    const e = elections.find((x) => x.slug === cmpData.slug);
    return { meta: m, contest: c, results: cmpData.results, pop: cmpData.pop, name: e ? cmpName(e) : m.title, sameDistricts: same };
  }, [cmpData, meta, theme, areaMap, elections]);
  const base = useMemo((): BaseData | undefined => {
    if (!histIndex) return undefined;
    // Districts (and parts of split townships) add up their townships / villages.
    const cache = new Map<string, HistoryRow | null>();
    const kids = loaded?.children;
    const rowAt = (id: string): HistoryRow | null => {
      if (cache.has(id)) return cache.get(id)!;
      let r: HistoryRow | null = histRows.get(id) ?? null;
      if (!r && (id.startsWith("D") || isLy(id)) && kids?.get(id)?.length) {
        const parts = kids.get(id)!.map((a) => rowAt(a.id));
        if (parts.every(Boolean)) {
          r = histIndex.elections.map((_, i) => {
            const got = (parts as HistoryRow[]).map((p) => p[i]).filter((x): x is number[] => !!x);
            if (!got.length) return 0;
            // A party missing from any part (didn't run there) isn't counted for the whole.
            return got.reduce((s, x) => s.map((v, k) => v + x[k])).map((v, k) => (k && got.some((x) => !x[k]) ? 0 : v));
          });
        }
      }
      cache.set(id, r);
      return r;
    };
    return { index: histIndex, rowAt, types: baseTypes };
  }, [histIndex, histRows, loaded, baseTypes]);
  const toggleBaseType = (t: string) => setBaseTypes((s) => {
    const n = new Set(s);
    if (n.has(t)) n.delete(t); else n.add(t);
    return n.size ? n : s;  // keep at least one
  });
  const defs = useMemo(() => (meta && contest ? metricDefs(meta, contest, theme, cmp, base) : []), [meta, contest, theme, cmp, base]);
  // "cmp:auto": the first comparison map, right after picking an election to compare with.
  const def = defs.find((d) => d.id === metricId) ?? (metricId === "cmp:auto" ? defs.find((d) => d.group === "比較") : undefined) ?? defs[0];
  const area = useMemo(() => new Map(features.map((f) => [f.properties.id, areaKm2(f.geometry)])), [features]);
  const ctx: Context | null = meta && contest ? { meta, contest, results, pop, cmp, base, area } : null;
  const ids = useMemo(() => features.map((f) => f.properties.id), [features]);
  const scale = useMemo(() => (def && ctx ? buildScale(def, ids, ctx, theme) : null), [def, ids, results, pop, theme, contest, cmp, base]); // eslint-disable-line react-hooks/exhaustive-deps
  const colorOf = useCallback((id: string) => scale!.color(def!.value(id, ctx!), id), [scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const bbox = useMemo(() => featuresBBox(features), [features]);
  // A year of recalls (同意 / 不同意) or by-elections (the winner's party):
  // each case's outline coloured by its leading side.
  const ov = loaded && ovYear && ovKind === loaded.entry.type && ovData?.kind === ovKind && ovData.year === ovYear
    ? ovData : null;
  const ovCases = useMemo(() => new Map<string, RecallCase | ByeCase>((ov?.cases ?? []).map((c) => [c.slug, c])), [ov]);
  const partyColor = useCallback((pid: number, fallback: string) => theme.partyColors[pid] ?? fallback, [theme]);
  const ovScale = useMemo(() => {
    const pick = (id: string) => {
      const c = ovCases.get(id);
      if (!c || !c.valid) return null;
      if ("agree" in c) {
        return c.agree >= c.against ? { partyId: -1, color: partyColor(-1, "#e8546a"), share: c.agree / c.valid }
          : { partyId: -2, color: partyColor(-2, "#8470d4"), share: c.against / c.valid };
      }
      const w = winnerOf(c);
      return { partyId: w.party_id, color: partyColor(w.party_id, w.color), share: w.votes / c.valid };
    };
    let rows = [{ partyId: -1, color: partyColor(-1, "#e8546a"), name: "同意" }, { partyId: -2, color: partyColor(-2, "#8470d4"), name: "不同意" }];
    if (ov?.kind === "byelection") {
      // Winning parties, most seats first.
      const n = new Map<number, { partyId: number; color: string; name: string; k: number }>();
      for (const c of ov.cases) {
        const w = winnerOf(c);
        const r = n.get(w.party_id) ?? { partyId: w.party_id, color: partyColor(w.party_id, w.color), name: shortParty(w.party_id, w.party), k: 0 };
        r.k++; n.set(w.party_id, r);
      }
      rows = [...n.values()].sort((a, b) => b.k - a.k);
    }
    return overviewScale(theme, rows, pick);
  }, [theme, ov, ovCases, partyColor]);
  const ovBBox = useMemo(() => (ov ? featuresBBox(ov.geo.features) : null), [ov]);
  const ovColor = useCallback((id: string) => ovScale.color(0, id), [ovScale]);

  if (error) return <div className="fatal">載入資料失敗：{error}</div>;
  if (!loaded || !meta || !contest || !focus || !selected || !def || !scale || !ctx) return <div className="fatal muted">載入中…</div>;
  // 「臺北市長」 / 「臺北市議員 第3選舉區」 inside a contest; otherwise the election title.
  const year = meta.date.slice(0, 4);
  const countyName = (id: string) => areas!.get(contest.districtOf(id)?.county ?? id.slice(0, 5))?.name ?? "";
  const contestTitle = (id: string) => {
    const d = contest.districtOf(id);
    const noun = meta.kind === "legislator" ? "立委" : "議員";
    if (d) return `${year} ${countyName(id)}${noun} ${d.label}`;
    if (contest.council && /^\d{5}/.test(id)) return `${year} ${countyName(id)}${noun}選舉`;
    if (contest.town) {
      // 「2022 宜蘭縣頭城鎮長選舉」; a county: 「2022 宜蘭縣鄉鎮市長選舉」.
      if (contest.inContest(id)) return `${year} ${countyName(id)}${areas!.get(id.slice(0, 8))?.name ?? ""}長選舉`;
      if (/^\d{5}$/.test(id)) return `${year} ${countyName(id)}${/^6[3-8]000/.test(id) ? "原住民區長" : "鄉鎮市長"}選舉`;
      return meta.title;
    }
    return contest.local && !contest.council && contest.inContest(id) ? `${year} ${countyName(id)}長選舉` : meta.title;
  };
  const contestSub = (id: string) => {
    const ly = isLy(id) && !id.includes("T") ? loaded.ly?.districts.get(id.replace("L", "_")) : undefined;
    const d = ly ?? contest.districtOf(id);
    if (!d) return undefined;
    const townName = (t: string) => areas!.get(t)?.name ?? loaded.townNames?.get(t) ?? t;
    const names = d.towns.map(townName);
    const part = [...new Set((d.villages ?? []).map((v) => townName(v.slice(0, 8))))].map((n) => `${n}部分村里`);
    return `${ly ? `${loaded.ly!.slug.slice(0, 4)} 年立委選區` : `應選 ${d.seats} 席`}・${[...names, ...part].join("、")}`;
  };
  // Picker: election type, then year (switching type keeps the year if it has one).
  const entry = loaded.entry;
  const yearsOf = (ty: ElectionType) => elections.filter((e) => e.type === ty);
  /** Recalls / by-elections: a year's overview (its first case loads behind it). */
  const openYear = (kind: PartialType, y: string) => {
    setOvKind(kind);
    setOvYear(y);
    setHover(null);
    const first = elections.find((e) => e.type === kind && e.year === y);
    if (first && first.slug !== entry.slug) setSlug(first.slug);
  };
  const openCase = (s: string) => {
    setOvYear(null); setHover(null); setSlug(s);
    // The case already loaded behind the overview: start it at its county again.
    if (s === entry.slug && meta.county && areas!.has(meta.county)) { setFocusId(meta.county); setSelectedId(meta.county); }
  };
  const pickType = (ty: ElectionType) => {
    if (isPartial(ty)) {
      const y = [...yearLists[ty]].sort((a, b) => Math.abs(+a.year - +entry.year) - Math.abs(+b.year - +entry.year) || +b.year - +a.year)[0];
      if (y) openYear(ty, y.year);
      return;
    }
    setOvYear(null);
    const list = yearsOf(ty);
    const same = list.find((e) => e.year === entry.year)
      ?? [...list].sort((a, b) => Math.abs(+a.year - +entry.year) - Math.abs(+b.year - +entry.year) || +b.year - +a.year)[0];
    if (same) setSlug(same.slug);
  };

  const crumbs: Area[] = [];
  for (let a: Area | undefined = selected; a; a = a.id !== topId && a.parent ? areas!.get(a.parent) : undefined) crumbs.unshift(a);
  const childLevel = units.length > 0;
  // Path from the scope down to the hovered area, for the tooltip subtitle.
  const hoverPath: string[] = [];
  if (hover) {
    for (let a = areas!.get(hover.id); a && a.id !== focus.id && a.level !== "region"; a = a.parent ? areas!.get(a.parent) : undefined) {
      if (a.id !== hover.id) hoverPath.unshift(a.name);
    }
  }
  const hoverArea = hover ? areas!.get(hover.id) : undefined;
  const hoverRes = hover ? results.get(hover.id) : undefined;
  const hoverItems = hover ? leaderItems(contest, hover.id) : [];
  const hoverWin = hoverRes ? hoverItems[electionStats(hoverRes, hoverItems).winner] : undefined;
  const hoverVal = hover ? def.value(hover.id, ctx) : null;
  // Councillors' seat map: 「國民黨 7／13 席」.
  const hoverSeats = hover && def.id === "winner" && seatMapAt(contest, hover.id) ? contest.seatsFor(hover.id) : null;
  const legendScale = ov ? ovScale : scale;
  const legendDesc = ov ? (ov.kind === "recall" ? "每一案的範圍依同意或不同意較多的一方上色，越深表示該方得票率（%）越高"
                  : "每一場的範圍依當選人政黨上色，越深表示當選人得票率（%）越高")
                  : loaded.ly && def.id === "winner" && unit === "district"
                  ? (contest.local && !contest.council && !contest.town ? "各立委選區得票最高的候選人政黨，越深表示得票率（%）越高（選區內的鄉鎮市區、村里加總）"
                    : "各立委選區得票最高的政黨（同黨候選人得票合計，無黨籍候選人各自計），越深表示得票率（%）越高；不計席次")
                  : def.description;
  // The exported figure: the legend as drawn beside the map, a title naming
  // the election and the place, and the data's sources.
  const exportLegend: LegendSpec = {
    description: legendDesc,
    rows: legendScale.legend.map((row, ri) => ({
      label: legendScale.legendRowLabels?.[ri],
      swatches: row.map((c) => ({
        color: c.color,
        label: !legendScale.legendRowLabels || ri === legendScale.legend.length - 1 ? c.label : undefined,
      })),
    })),
    gradients: legendScale.gradient?.rows.map((g, ri) => ({ label: legendScale.legendRowLabels?.[ri], colors: gradientColors(g) })),
    ticks: legendScale.gradient?.ticks,
  };
  const exportTitle = ov ? `${ov.year} 年${ov.kind === "recall" ? "罷免案" : "補選"}` : contestTitle(selected.id);
  const exportSub = ov ? (ov.kind === "recall" ? "罷免結果" : "當選人政黨")
    : [crumbs.filter((a) => a.level !== "country" && a.level !== "region").map((a) => a.name).join(" ") || selected.name, def.label].join("・");
  const exportSource = `資料：中央選舉委員會選舉資料庫；內政部戶政司人口統計、村里界圖資${entry.provisional || meta.provisional ? "。本場為非正式資料，以中選會公告為準" : ""}`;

  return (
    <div className="app">
      <header className="topbar">
        <h1>台灣選舉地圖</h1>
        <div className="topbar-controls">
        <div className="theme-toggle type-toggle" role="radiogroup" aria-label="選舉類型">
          {GROUPS.filter((g) => g.types.some((ty) => yearsOf(ty).length)).map((g) => {
            const on = g.types.includes(entry.type);
            return (
              <button key={g.label} role="radio" aria-checked={on} className={on ? "on" : ""}
                      onClick={() => { if (!on) pickType(g.types.find((ty) => yearsOf(ty).length)!); }}>
                {g.label}
              </button>
            );
          })}
        </div>
        {(() => {
          const g = GROUPS.find((x) => x.types.includes(entry.type))!;
          const subs = g.types.filter((ty) => yearsOf(ty).length);
          return subs.length > 1 && (
            <div className="theme-toggle type-toggle sub-toggle" role="radiogroup" aria-label={`${g.label}類型`}>
              {subs.map((ty) => (
                <button key={ty} role="radio" aria-checked={entry.type === ty} className={entry.type === ty ? "on" : ""}
                        title={TYPE_LABEL[ty]} onClick={() => pickType(ty)}>
                  {SUB_LABEL[ty] ?? TYPE_LABEL[ty]}
                </button>
              ))}
            </div>
          );
        })()}
        <label className="select">
          <span className="sr-only">{entry.type === "referendum" || isPartial(entry.type) ? "案別" : "年份"}</span>
          <select value={isPartial(entry.type) ? `y:${ovYear ?? entry.year}` : entry.slug}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.startsWith("y:") && isPartial(entry.type)) openYear(entry.type, v.slice(2)); else setSlug(v);
                  }}>
            {isPartial(entry.type)
              // Recalls and by-elections: one entry per year; its cases are listed beside the map.
              ? yearLists[entry.type].map((r) => (
                  <option key={r.year} value={`y:${r.year}`}>
                    {entry.type === "recall" ? `${r.year} 年罷免・${r.cases} 案${r.passed ? `（通過 ${r.passed}）` : ""}` : `${r.year} 年補選・${r.cases} 場`}
                  </option>
                ))
              : yearsOf(entry.type).map((e) => (
                  <option key={e.slug} value={e.slug}>{optionLabel(e)}{e.provisional ? "（非正式資料）" : ""}</option>
                ))}
          </select>
        </label>
        {!isPartial(entry.type) && (
          <label className="select cmp-select" title="對照選舉：地圖「比較」類可看與它相比的變化，側欄列出兩場的得票率">
            <span className="cmp-label">對照</span>
            <select value={cmpSlug ?? "none"} onChange={(e) => {
              setCmpChoice(e.target.value);
              if (e.target.value !== "none") setMetricId("cmp:auto");
              else if (metricId.startsWith("cmp:")) setMetricId("winner");
            }}>
              <option value="none">不對照</option>
              {GROUPS.flatMap((g) => g.types).filter((ty) => !isPartial(ty)).map((ty) => {
                const list = yearsOf(ty).filter((x) => x.slug !== entry.slug);
                return list.length > 0 && (
                  <optgroup key={ty} label={TYPE_LABEL[ty]}>
                    {list.map((x) => <option key={x.slug} value={x.slug}>{cmpName(x)}{x.type === "referendum" ? `・${x.label}` : ""}</option>)}
                  </optgroup>
                );
              })}
            </select>
          </label>
        )}
        </div>
        <div className="theme-toggle" role="radiogroup" aria-label="地圖風格">
          {(["light", "dark"] as const).map((t) => (
            <button key={t} role="radio" aria-checked={themeName === t} className={themeName === t ? "on" : ""}
                    onClick={() => setThemeName(t)}>
              {t === "light" ? "淺色" : "深色"}
            </button>
          ))}
        </div>
        <a className="about-btn" href="./2026-bluewhite.html" title="藍白合，犧牲了國民黨的議員嗎？">分析文章</a>
        <button className="about-btn" onClick={() => setShowAbout(true)}>資料與方法</button>
      </header>

      <main ref={mainRef} className={`main${dragging ? " resizing" : ""}`}
            style={{ ["--sidebar-w" as string]: `${sidebarW}px`, ["--sheet-h" as string]: `${sheetH}px` }}>
        <div className="map-col">
          {/* Breadcrumb, hint and map controls stacked in normal flow, so a long
              breadcrumb pushes the rows below it down instead of overlapping. */}
          <div className="map-top">
            <nav className="crumbs" aria-label="目前位置">
              {ov ? <span><strong>{ov.year} 年{ov.kind === "recall" ? "罷免案" : "補選"}</strong></span> : isPartial(entry.type) && (
                <span><button onClick={() => openYear(entry.type as PartialType, entry.year)}>{entry.year} 年{entry.type === "recall" ? "罷免案" : "補選"}</button><span className="sep">›</span></span>
              )}
              {!ov && crumbs.map((a, i) => (
                <span key={a.id}>
                  {i > 0 && <span className="sep">›</span>}
                  {i < crumbs.length - 1 ? <button onClick={() => goTo(a.id)}>{a.name}</button> : <strong>{a.name}</strong>}
                </span>
              ))}
            </nav>
            <div className="hint muted">
              {ov ? `點擊地區看該${ov.kind === "recall" ? "案" : "場"} · 右鍵拖曳旋轉、傾斜` : <>{childLevel ? "點擊地區進入 · " : ""}Esc 返回上一層 · 右鍵拖曳旋轉、傾斜</>}
            </div>
            <div className="map-controls">
              {!ov && unit && units.length > 0 ? (
                <div className="unit-picker" role="radiogroup" aria-label="地圖顯示單位">
                  <span className="unit-picker-label">單位</span>
                  {units.flatMap((l) => {
                    // 立委選區 sits beside the townships (or councillors' districts),
                    // and while it is on, they stay offered beside it to switch back.
                    const own = entry.type === "council" ? "議員選區" : "鄉鎮市區";
                    const swap = (on: boolean) => () => { setLyMode(on); setPreferredUnit(on || entry.type === "council" ? "district" : "town"); };
                    const btn = (key: string, label: string, on: boolean, click: () => void) => (
                      <button key={key} role="radio" aria-checked={on} className={on ? "on" : ""} onClick={click}>{label}</button>);
                    const label = l === "district" ? (loaded.ly ? "立委選區" : entry.type === "council" ? "議員選區" : LEVEL_LABEL[l]) : LEVEL_LABEL[l];
                    const here = btn(l, label, unit === l, () => setPreferredUnit(l));
                    if (!lyOffer) return [here];
                    if (!loaded.ly && l === (entry.type === "council" ? "district" : "town")) return [here, btn("ly", "立委選區", false, swap(true))];
                    if (loaded.ly && l === "district") return [btn("own", own, false, swap(false)), here];
                    return [here];
                  })}
                </div>
              ) : <span />}
              <div className="view-controls">
                <div className="seg" role="radiogroup" aria-label="視角" title="右鍵拖曳可旋轉、傾斜 · 滾輪縮放">
                  <button role="radio" aria-checked={flat} aria-label="平面" title="平面（從正上方看）"
                          className={flat ? "on" : ""} onClick={() => setFlat(true)}>2D</button>
                  <button role="radio" aria-checked={!flat} aria-label="立體" title="立體（滑過的地區會升高）"
                          className={!flat ? "on" : ""} onClick={() => setFlat(false)}>3D</button>
                </div>
                <button className="reset" onClick={() => { setFlat(narrow); setResetCount((n) => n + 1); }}
                        title="重設視角：回到正北朝上、預設傾斜" aria-label="重設視角">↺</button>
                <ExportPanel getDeck={() => deckHandle.current} defaultTitle={exportTitle} defaultSubtitle={exportSub}
                             legend={exportLegend} source={exportSource} onBefore={() => setHover(null)} />
              </div>
            </div>
          </div>

          <MapView
            features={ov ? ov.geo.features : features}
            major={ov ? [] : major}
            hoverScale={ov ? 0.6 : [1, 1, 0.6, 0.4, 0.3][Math.max(0, depth(unit ?? "village") - depth(focus.level))]}
            context={ov || focus.level !== "country" ? context : []}
            bbox={ov ? ovBBox! : bbox}
            colorOf={ov ? ovColor : colorOf}
            colorKey={ov ? `${ov.kind}|${ov.year}|${themeName}` : `${def.id}|${themeName}|${ids.length}|${results.size}|${pop.size}|${cmpData?.slug}|${cmpData?.results.size}|${cmpData?.pop.size}|${histRows.size}|${[...baseTypes].join()}`}
            theme={theme}
            deckHandle={deckHandle}
            flat={flat}
            resetCount={resetCount}
            hoveredId={hover?.id ?? null}
            selectedId={!ov && selectedId !== focusId ? selectedId : null}
            onHover={(id, x, y) => setHover(id ? { id, x, y, fromMap: true } : null)}
            onClick={ov ? openCase : onMapClick}
          />
          {loadingLevel && <div className="loading muted">載入中…</div>}

          {ov && hover?.fromMap && ovCases.get(hover.id) && (() => {
            const c = ovCases.get(hover.id)!;
            const w = "agree" in c ? null : winnerOf(c);
            const yes = "agree" in c && c.valid ? c.agree / c.valid : 0;
            return (
              <div className="tooltip" style={{ left: hover.x + 14, top: hover.y + 52 }}>
                <div className="tooltip-title">{c.date.replaceAll("-", "/")} <strong>{c.label}</strong></div>
                {"agree" in c
                  ? <div className="tooltip-value"><strong>{c.passed ? "通過" : "不通過"}</strong> <span className="muted">同意 {fmtPct(yes)}・不同意 {fmtPct(1 - yes)}</span></div>
                  : <div className="tooltip-value"><strong>{w!.name}</strong> <span className="muted">{shortParty(w!.party_id, w!.party)} {fmtPct(c.valid ? w!.votes / c.valid : 0)}</span></div>}
                <div className="tooltip-row">投票率 {fmtPct(c.electors ? c.voted / c.electors : 0)}</div>
              </div>
            );
          })()}
          {!ov && hover?.fromMap && hoverArea && (
            <div className="tooltip" style={{ left: hover.x + 14, top: hover.y + 52 }}>
              <div className="tooltip-title">{hoverPath.length ? `${hoverPath.join(" ")} ` : ""}<strong>{hoverArea.name}</strong></div>
              {hoverSeats ? (
                <>
                  <div className="tooltip-value">
                    {hoverSeats.total ? <><strong>{hoverSeats.rows[0].seats}／{hoverSeats.total} {hoverSeats.kind === "mayor" ? hoverSeats.unit ?? "縣市" : "席"}</strong> <span className="muted">{hoverSeats.rows[0].item.name}</span></> : "—"}
                  </div>
                  <div className="tooltip-row">
                    {hoverSeats.rows.filter((x) => x.seats).slice(0, 4).map((x) => (
                      <span key={x.item.key} className="tooltip-seat">
                        <span className="line-key" style={{ background: x.item.color }} />{x.item.name} {x.seats}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
              <div className="tooltip-value">
                <strong>{hoverVal == null ? "—" : def.format(hoverVal)}</strong> <span className="muted">{def.id === "winner" && hoverWin ? `${hoverWin.name}得票率` : def.label}</span>
              </div>
              )}
              {!hoverSeats && hoverRes && hoverWin && (() => {
                const es = electionStats(hoverRes, hoverItems);
                const c = hoverWin;
                return (
                  <div className="tooltip-row">
                    <span className="line-key" style={{ background: c.color }} />
                    {c.name} {fmtPct(es.shares[es.winner])} · 投票率 {fmtPct(es.turnout)}
                  </div>
                );
              })()}
            </div>
          )}

          <div className="legend" aria-label="地圖顯示與圖例">
            <div className="metric-picker">
              <span className="metric-picker-label">地圖顯示</span>
              {ov ? <span>{ov.kind === "recall" ? "罷免結果" : "當選人政黨"}</span> : (
              <select aria-label="地圖顯示" value={def.id} onChange={(e) => setMetricId(e.target.value)}>
                {/* One optgroup per group, or per sub-group (「比較・得票率」) where it has them. */}
                {(["選舉", "比較", "基本盤", "人口", "人口比較"] as const).flatMap((g) => {
                  const inG = defs.filter((d) => d.group === g);
                  return [...new Set(inG.map((d) => d.sub))].map((sb) => (
                    <optgroup key={`${g}|${sb ?? ""}`} label={sb ? `${g}・${sb}` : g}>
                      {inG.filter((d) => d.sub === sb).map((d) => (
                        <option key={d.id} value={d.id}>{d.label}</option>
                      ))}
                    </optgroup>
                  ));
                })}
              </select>)}
              <button type="button" className="legend-toggle" onClick={() => setLegendOpen((o) => !o)}
                      aria-expanded={legendOpen} title={legendOpen ? "收合圖例" : "展開圖例"}>
                {legendOpen ? "▾" : "▸"}
              </button>
            </div>
            {legendOpen && (() => {
            const scale = legendScale;
            return <div className="legend-body">
            <div className="legend-desc muted">{legendDesc}</div>
            {scale.legend.map((row, ri) => (
              <div key={ri} className="legend-row">
                {scale.legendRowLabels && <span className="legend-row-label">{scale.legendRowLabels[ri]}</span>}
                {row.map((s, i) => (
                  <span key={i} className="legend-cell">
                    <span className="legend-swatch" style={{ background: s.color }} />
                    {(!scale.legendRowLabels || ri === scale.legend.length - 1) && <span className="legend-label">{s.label}</span>}
                  </span>
                ))}
              </div>
            ))}
            {scale.gradient && (
              <div className="legend-gradient">
                {scale.gradient.rows.map((g, ri) => (
                  <div key={ri} className="legend-row">
                    <span className="legend-row-label">{scale.legendRowLabels?.[ri]}</span>
                    <span className="legend-bar" style={{ background: g }} />
                  </div>
                ))}
                <div className="legend-row">
                  <span className="legend-row-label" />
                  <span className="legend-ticks">{scale.gradient.ticks.map((t) => <span key={t}>{t}</span>)}</span>
                </div>
              </div>
            )}
            </div>;
            })()}
          </div>
        </div>

        <div className={`divider${dragging ? " dragging" : ""}`} role="separator" aria-orientation={narrow ? "horizontal" : "vertical"}
             aria-label={narrow ? "拖曳調整面板高度，點一下收合或展開" : "拖曳調整側欄寬度，雙擊恢復預設"}
             title={narrow ? undefined : "拖曳調整寬度 · 雙擊恢復預設"}
             onPointerDown={onDividerDown} onPointerMove={onDividerMove} onPointerUp={onDividerUp}
             onDoubleClick={() => { if (!narrow) setSidebarW(SIDEBAR_DEFAULT); }} />

        {ov ? (
          <YearPanel data={ov} partyColor={partyColor} onOpen={openCase}
                           onHover={(s) => setHover(s ? { id: s, x: 0, y: 0, fromMap: false } : null)} />
        ) : <Sidebar
          area={selected}
          parent={selected.parent ? areas!.get(selected.parent) ?? null : null}
          meta={meta}
          contest={contest}
          contestTitle={contestTitle(selected.id)}
          contestSub={contestSub(selected.id)}
          results={results}
          pop={pop}
          children={loaded.children.get(selected.id) ?? []}
          childrenLoading={loadingLevel}
          onSelect={goTo}
          onHover={(id) => setHover(id ? { id, x: 0, y: 0, fromMap: false } : null)}
          compare={cmp ? { name: cmp.name, ...compareAt(ctx, selected.id)!, pop: comparePopAt(ctx, selected.id) } : undefined}
          base={base} partyColor={partyColor} onToggleBaseType={toggleBaseType}
        />}
      </main>

      {showAbout && <About onClose={() => setShowAbout(false)} meta={meta} />}
    </div>
  );
}
