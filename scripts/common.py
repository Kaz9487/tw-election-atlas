"""Shared paths, lookups and readers for the Taiwan election pipeline."""

from __future__ import annotations

import io
import os
import re
import zipfile
from functools import lru_cache
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "raw"
PROCESSED = ROOT / "processed"
WEB_DATA = ROOT / "web" / "public" / "data"


def mapshaper() -> list[str]:
    """The command that runs mapshaper's CLI: $MAPSHAPER, else
    node_modules/mapshaper in this repo or any folder above it."""
    if os.environ.get("MAPSHAPER"):
        return ["node", os.environ["MAPSHAPER"]]
    for d in (ROOT, *ROOT.parents):
        p = d / "node_modules" / "mapshaper" / "bin" / "mapshaper"
        if p.exists():
            return ["node", str(p)]
    raise SystemExit("mapshaper not found: run `npm install --no-save mapshaper` in the repo, or set MAPSHAPER")

CEC_ZIP = RAW / "cec" / "votedata.zip"
CEC_BASE = "votedata/votedata/voteData/"

# --- Regions (七大區) -----------------------------------------------------------
# The seven-region split commonly used in Taiwanese election coverage.
# Ids sort north -> south, then outlying islands.
REGIONS = {
    "R1": "北北基",
    "R2": "桃竹苗",
    "R3": "中彰投",
    "R4": "雲嘉南",
    "R5": "高屏",
    "R6": "宜花東",
    "R7": "離島",
}
COUNTY_REGION = {
    "63000": "R1",  # 臺北市
    "65000": "R1",  # 新北市
    "10017": "R1",  # 基隆市
    "68000": "R2",  # 桃園市
    "10004": "R2",  # 新竹縣
    "10018": "R2",  # 新竹市
    "10005": "R2",  # 苗栗縣
    "66000": "R3",  # 臺中市
    "10007": "R3",  # 彰化縣
    "10008": "R3",  # 南投縣
    "10009": "R4",  # 雲林縣
    "10020": "R4",  # 嘉義市
    "10010": "R4",  # 嘉義縣
    "67000": "R4",  # 臺南市
    "64000": "R5",  # 高雄市
    "10013": "R5",  # 屏東縣
    "10002": "R6",  # 宜蘭縣
    "10015": "R6",  # 花蓮縣
    "10014": "R6",  # 臺東縣
    "10016": "R7",  # 澎湖縣
    "09020": "R7",  # 金門縣
    "09007": "R7",  # 連江縣
}
COUNTRY_ID = "TW"

# Age bands for the population pyramid: 0-4, 5-9, ..., 95-99, 100+
AGE_BANDS = [f"{a}-{a + 4}" for a in range(0, 100, 5)] + ["100+"]


def town_of(village_code: str) -> str:
    return village_code[:8]


def county_of(code: str) -> str:
    return code[:5]


# --- Name cleanup --------------------------------------------------------------
_PUA = re.compile("[\ue000-\uf8ff\U000f0000-\U0010ffff]")


def has_private_use(s: str) -> bool:
    return bool(_PUA.search(s or ""))


# CEC candidate names write a few rare characters as private-use code points
# (造字), which browsers draw as boxes. Each was checked against press reports.
_CEC_NAME_PUA = str.maketrans({
    "": "㴴",  # 周鍾㴴 (2014 臺北市議員)
    "": "聰",  # 江聰淵, 藍聰信, 陳聰吉
    "": "慨",  # 歐中慨
    "": "瑜",  # 嚴珮瑜
})


def fix_candidate_name(name: str | None) -> str | None:
    """Replace the CEC's 造字 in a candidate name; fail on one not yet mapped."""
    if name is None:
        return None
    out = name.translate(_CEC_NAME_PUA)
    if has_private_use(out):
        raise ValueError(f"unmapped private-use character in candidate name {out.encode('unicode_escape')!r}")
    return out


def clean_village_name(shp_name: str, ris_name: str | None) -> str:
    """Pick a displayable village name.

    The boundary file writes rare characters as "[磘]"; the household data uses
    either the real Unicode character or a private-use code point that browsers
    can't render. Prefer the household name when it is real Unicode.
    """
    if ris_name and not has_private_use(ris_name):
        return ris_name
    return (shp_name or "").replace("[", "").replace("]", "")


# --- CEC zip reader ------------------------------------------------------------
def _zip_name(info: zipfile.ZipInfo) -> str:
    if info.flag_bits & 0x800:  # UTF-8 flag
        return info.filename
    try:
        return info.filename.encode("cp437").decode("cp950")
    except UnicodeError:
        return info.filename


@lru_cache(maxsize=1)
def _cec_index() -> tuple[zipfile.ZipFile, dict[str, zipfile.ZipInfo]]:
    z = zipfile.ZipFile(CEC_ZIP)
    return z, {_zip_name(i): i for i in z.infolist()}


def read_cec_csv(election_dir: str, filename: str) -> pd.DataFrame:
    """Read one CSV (e.g. '2024總統立委/總統', 'elprof.csv') from the CEC zip as strings."""
    z, idx = _cec_index()
    raw = z.read(idx[f"{CEC_BASE}{election_dir}/{filename}"])
    return pd.read_csv(io.BytesIO(raw), header=None, dtype=str, encoding="utf-8-sig",
                       keep_default_na=False)


# --- Historical village boundaries -----------------------------------------------
# The current boundary release (村(里)界 TWD97 經緯度, VILLAGE_NLSC_1150817),
# labelled by its ROC year like the history releases.
CURRENT_BOUNDARY_YEAR = "115"


def extract_boundaries(year: str) -> Path:
    """Unpack the nested MOI zip raw/boundaries/village_history_{year}.zip into
    raw/boundaries/village_{year}/ (flattened: paths inside the zip are ignored)."""
    dest = RAW / "boundaries" / f"village_{year}"
    if dest.exists() and any(dest.glob("*.shp")):
        return dest
    dest.mkdir(parents=True, exist_ok=True)
    if year == CURRENT_BOUNDARY_YEAR:
        # The current release (not yet in the yearly history set) is a flat zip.
        inner = zipfile.ZipFile(RAW / "boundaries" / "village_twd97_lonlat.zip")
    else:
        outer = zipfile.ZipFile(RAW / "boundaries" / f"village_history_{year}.zip")
        inner = zipfile.ZipFile(io.BytesIO(outer.read(outer.infolist()[0])))
    for info in inner.infolist():
        name = Path(info.filename).name
        if info.is_dir() or not name:
            continue
        (dest / name).write_bytes(inner.read(info))
    return dest


def canonical_codes(v: pd.DataFrame) -> pd.Series:
    """VILLCODE with its township prefix. Some releases (e.g. 108) number
    高雄 三民區's villages under its second household office (64000051xxx)
    while the township is 64000050; everything here assumes code[:8] is the
    township, so rewrite those."""
    serial = v["VILLCODE"].str[8:]
    return v["VILLCODE"].where(v["VILLCODE"].str[:8] == v["TOWNCODE"], v["TOWNCODE"] + serial)


def code_aliases(year: str) -> dict[str, str]:
    """Original VILLCODE -> canonical code, for the codes canonical_codes changed."""
    if year in GITHUB_YEARS:
        return {}
    import pyogrio
    folder = extract_boundaries(year)
    v = pd.concat([pyogrio.read_dataframe(p, read_geometry=False, columns=["VILLCODE", "TOWNCODE"])
                   for p in sorted(folder.glob("*.shp"))], ignore_index=True)
    c = canonical_codes(v)
    return {a: b for a, b in zip(v["VILLCODE"], c) if a != b}


def fix_coordinates(g):
    """The 106 release stores lon/lat that were run through an inverse TWD97
    TM2 projection as if they were metres, so every village lands near
    (118.7556, 0.0002). Projecting forward with TM2 (EPSG:3826) recovers the
    original degrees exactly (checked against the 108 release)."""
    if g.total_bounds[3] < 1:
        g = g.set_crs(3824, allow_override=True).to_crs(3826)
    return g.set_crs(4326, allow_override=True)  # TWD97 geographic ≈ WGS84


# Releases older than the MOI history (106+), mirrored on GitHub; see 01_download.py.
GITHUB_YEARS = {"101", "104"}
BOUNDARY_COLUMNS = ["VILLCODE", "COUNTYNAME", "TOWNNAME", "VILLNAME", "COUNTYCODE", "TOWNCODE"]


@lru_cache(maxsize=6)
def load_boundary_gdf(year: str):
    """Every polygon of a boundary release with the MOI column names
    (BOUNDARY_COLUMNS + geometry, EPSG:4326). Real villages have a 3-digit
    serial after the 8-digit township code; islets etc. have S/I codes."""
    import geopandas as gpd
    if year in GITHUB_YEARS:
        return _load_github_boundaries(year)
    if len(year) == 5:  # yyymm: a SEGIS monthly release
        return _load_segis_boundaries(year)
    folder = extract_boundaries(year)
    v = gpd.GeoDataFrame(pd.concat([fix_coordinates(gpd.read_file(p)) for p in sorted(folder.glob("*.shp"))],
                                   ignore_index=True), crs=4326)
    real = v["VILLCODE"].str[8:].str.isdigit()
    v.loc[real, "VILLCODE"] = canonical_codes(v[real])
    return v[BOUNDARY_COLUMNS + ["geometry"]]


def _load_github_boundaries(year: str):
    """101: ronnywang/twgeojson (2012-11-13) has MOI township ids and village
    serials; 104: kiang/taiwan_basecode (2015-04-01) has older 7-digit township
    ids. Townships are given the codes of the 106 release, matched by name, so
    area ids stay the same across elections (桃園縣's 10003xxx become 68000xxx).
    The names are kept as they were at the time (桃園縣, 中壢市 ...)."""
    import geopandas as gpd
    g = gpd.read_file(RAW / "boundaries" / f"village_github_{year}.json")
    if year == "101":
        county, town, name, serial = g["county"], g["town"], g["village"], g["village_id"]
    else:
        county, town, name = g["C_Name"], g["T_Name"], g["V_Name"]
        serial = g["VILLAGE_ID"].str.split("-").str[-1]
    out = _standardise(year, g.set_crs(4326, allow_override=True), county, town, name, serial)
    # Gaps in the old files, filled from the 108 release (same outline, more
    # villages drawn; checked by area): the 2012 file has no villages at all for
    # 金門 / 連江, both draw 金城鎮 北門/南門/西門里 inside 東門里, and the 2015
    # file draws 仁愛鄉 都達村 (set up after the 2012 election) inside a
    # neighbour, although all of them existed at the time.
    counties, towns = {"09020", "09007"}, ({"10008130"} if year == "104" else set())  # 金門, 連江; 仁愛鄉
    newer = load_boundary_gdf("108")
    out = out[~(out["COUNTYCODE"].isin(counties) | out["TOWNCODE"].isin(towns))]
    take = newer["COUNTYCODE"].isin(counties) | newer["TOWNCODE"].isin(towns)
    out = pd.concat([out, newer[take][out.columns]], ignore_index=True)
    return gpd.GeoDataFrame(out, crs=4326)


def _standardise(label: str, g, county, town, name, serial):
    """Old-style attributes -> BOUNDARY_COLUMNS. Townships get the codes of the
    106 release (matched by name) so area ids stay the same across elections
    (桃園縣's 10003xxx become 68000xxx); names stay as they were at the time."""
    import geopandas as gpd
    real = serial.fillna("").astype(str).str.fullmatch(r"\d{3}")
    # Harbour waters ("梧棲區(海)") belong to their district; islets with no
    # township at all are dropped.
    town = town.fillna("").astype(str).str.replace("(海)", "", regex=False)
    tcodes = town_codes("106")
    keys = pd.Series([tcodes.get((norm_county(c), norm_town(t))) for c, t in zip(county, town)], index=g.index)
    missing = sorted({(c, t) for c, t, k, r in zip(county, town, keys, real) if k is None and r})
    assert not missing, f"{label}: townships not in 106: {missing[:10]}"
    keep = keys.notna()
    g, county, town, name, serial, real = (x[keep] for x in (g, county, town, name, serial, real))
    tc = keys[keep].astype(str)
    code = tc + serial.where(real, "").fillna("").astype(str)
    # Islets, military land and other non-village polygons: S01, S02 ... per township.
    code[~real] = tc[~real] + "S" + (tc[~real].groupby(tc[~real]).cumcount() + 1).astype(str).str.zfill(2)
    out = gpd.GeoDataFrame({"VILLCODE": code, "COUNTYNAME": county, "TOWNNAME": town,
                            "VILLNAME": name.where(real, "").fillna(""), "COUNTYCODE": tc.str[:5],
                            "TOWNCODE": tc},
                           geometry=g.geometry.make_valid().map(_polygonal), crs=4326)
    dup = out["VILLCODE"].duplicated(keep=False)
    if dup.any():  # a few villages come as several features
        merged = out[dup].dissolve(by="VILLCODE", as_index=False, aggfunc="first")
        out = pd.concat([out[~dup], merged[out.columns]], ignore_index=True)
    return gpd.GeoDataFrame(out, crs=4326)


def _load_segis_boundaries(yyymm: str):
    """SEGIS (社會經濟資料服務平台) publishes each month's village population
    table with the village boundaries of that period (Info.ini names the layer,
    e.g. G97_TW_U01VI_2011M01 for 100年12月); dropping the counts leaves the
    boundaries. TWD97 TM2 metres, no .prj; the outlying islands use the same
    121° zone. raw/boundaries/segis/village_{yyymm}/ holds the extracted SHP."""
    import geopandas as gpd
    folder = RAW / "boundaries" / "segis" / f"village_{yyymm}"
    shp = next(p for p in folder.iterdir() if p.suffix.lower() == ".shp")
    g = gpd.read_file(shp, encoding="cp950").set_crs(3826, allow_override=True)
    g = g.to_crs(4326)
    return _standardise(yyymm, g, g["COUNTY"], g["TOWN"], g["VILLAGE"], g["VILLAGE_ID"])


def _polygonal(geom):
    """Polygon parts only: make_valid can leave stray lines / points in a
    GeometryCollection, which mapshaper rejects."""
    if geom is None or geom.geom_type in ("Polygon", "MultiPolygon"):
        return geom
    from shapely.ops import unary_union
    return unary_union([p for p in getattr(geom, "geoms", []) if p.geom_type in ("Polygon", "MultiPolygon")])


@lru_cache(maxsize=6)
def boundary_villages(year: str) -> pd.DataFrame:
    """Attribute table of the real villages in a boundary release:
    code, town, county, county_name, town_name, name (no geometry)."""
    v = load_boundary_gdf(year)
    v = v[v["VILLCODE"].str[8:].str.isdigit()]
    return pd.DataFrame({"code": v["VILLCODE"], "town": v["TOWNCODE"], "county": v["COUNTYCODE"],
                         "county_name": v["COUNTYNAME"], "town_name": v["TOWNNAME"],
                         "name": v["VILLNAME"]}).reset_index(drop=True)


# --- Matching places by name -----------------------------------------------------
# Older sources (CEC before 2016, household data before 2018) have no MOI village
# codes, so villages are matched to a boundary release by county / township /
# village name. Names are spelt inconsistently between agencies (舘/館, 峯/峰,
# rare characters as "[磘]" or private-use code points), so after exact matches
# a village may also match when it differs in a single character from the only
# remaining candidate of the same length in its township.
_VARIANTS = str.maketrans({"台": "臺", "舘": "館", "峯": "峰", "双": "雙", "脚": "腳", "晋": "晉", "濓": "濂"})
_DROP = re.compile(r"[\[\]\s　]")


def norm_name(s: str) -> str:
    return _DROP.sub("", str(s or "")).translate(_VARIANTS)


def norm_county(s: str) -> str:
    return norm_name(s).replace("桃園縣", "桃園市")  # 桃園 became a special municipality in 2014-12


def norm_town(s: str) -> str:
    """Township key without its 市/鎮/鄉/區 suffix (桃園 towns became 區 in 2014)."""
    s = norm_name(s)
    # Older household files split 高雄 三民區 / 鳳山區 by registration office.
    s = re.sub(r"^(三民|鳳山)[一二]$", lambda m: m.group(1), s)
    return s[:-1] if len(s) > 2 and s[-1] in "市鎮鄉區" else s


def town_codes(year: str) -> dict[tuple[str, str], str]:
    b = boundary_villages(year)
    return {(norm_county(c), norm_town(t)): code
            for c, t, code in b.drop_duplicates("town")[["county_name", "town_name", "town"]].itertuples(index=False)}


# Whole-name stand-ins too different for the one-character rule.
NAME_ALIASES = {
    "洄嗂里": "硘磘里",        # SEGIS 100年12月 writes 南投縣竹山鎮硘磘里 with look-alikes
    "新里": "新廍里",    # 2026 counting site, 新北市永和區 (廍 as a private-use character);
                              # ambiguous with 新生里 in sheets that list only a few villages
}


def village_key(s: str) -> str:
    """Village matching key: a character the boundary file writes as "[X]"
    (a stand-in for a rare character) or a private-use code point becomes the
    wildcard "?", and the 村/里 suffix is dropped (桃園's 村 became 里 in 2014)."""
    s = NAME_ALIASES.get(str(s or ""), str(s or ""))
    s = re.sub(r"\[(.)\]", "?", s)
    s = _PUA.sub("?", s).replace("■", "?")  # the 2012 file writes lost characters as ■
    s = norm_name(s)
    return s[:-1] if len(s) > 1 and s[-1] in "村里" else s


def _wild(k: str) -> re.Pattern:
    # The 2015 file writes lost characters as "?" -- one per byte pair, so
    # "??" may stand for one rare character or for two: a run of n "?" matches
    # 1 to n characters.
    return re.compile("".join(f".{{1,{len(m)}}}" if m[0] == "?" else re.escape(m)
                              for m in re.findall(r"\?+|[^?]+", k)))


def _dist(a: str, b: str) -> float:
    """Differing characters (wildcards match anything); inf if lengths differ."""
    if len(a) != len(b):
        if ("??" in a and _wild(a).fullmatch(b)) or ("??" in b and _wild(b).fullmatch(a)):
            return 0
        return float("inf")
    return sum(x != y and "?" not in (x, y) for x, y in zip(a, b))


def match_in_town(names: list[str], candidates: dict[str, str]) -> list[str | None]:
    """Match village names within one township. candidates: name -> code.
    Exact matches first; then, in rounds of 0 and 1 differing characters
    (wildcards aside), pairs that are each other's only option."""
    cand = {village_key(n): c for n, c in candidates.items()}
    keys = [village_key(n) for n in names]
    out: list[str | None] = [cand.get(k) for k in keys]
    left = {k: c for k, c in cand.items() if c not in set(out)}
    def best(options: list[str]) -> list[str]:
        # Prefer the most specific spelling (fewest wildcards).
        fewest = min((o.count("?") for o in options), default=0)
        return [o for o in options if o.count("?") == fewest]

    for d in (0, 1):
        progress = True
        while progress:  # a match can free up others, so repeat until stable
            progress = False
            src = [i for i, c in enumerate(out) if c is None]
            for i in src:
                hits = best([k for k in left if _dist(keys[i], k) <= d])
                if len(hits) != 1:
                    continue
                rivals = [j for j in src if out[j] is None and hits[0] in best(
                    [k for k in left if _dist(keys[j], k) <= d])]
                if rivals == [i]:
                    out[i] = left.pop(hits[0])
                    progress = True
    return out


def match_villages(df: pd.DataFrame, year: str) -> pd.Series:
    """df has county_name, town_name, name. Returns the boundary village code
    for each row, or "<town code>R00" for villages with no counterpart (merged,
    split or renamed since) so their counts still roll up to the township.
    Raises if a township itself can't be found."""
    b = boundary_villages(year)
    tcodes = town_codes(year)
    by_town = {t: dict(zip(g["name"], g["code"])) for t, g in b.groupby("town")}
    tkeys = [(norm_county(c), norm_town(t)) for c, t in zip(df["county_name"], df["town_name"])]
    missing = sorted({k for k in tkeys if k not in tcodes})
    if missing:
        raise RuntimeError(f"townships not found in {year} boundaries: {missing[:10]}")
    town = pd.Series([tcodes[k] for k in tkeys], index=df.index)
    codes = pd.Series(index=df.index, dtype=object)
    for t, idx in town.groupby(town).groups.items():
        got = match_in_town(list(df.loc[idx, "name"]), by_town[t])
        codes.loc[idx] = [g or f"{t}R00" for g in got]
    return codes


def is_remainder(code: str) -> bool:
    return code.endswith("R00")
