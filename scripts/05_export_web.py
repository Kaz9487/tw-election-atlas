"""Export compact JSON for the web app.

Writes under web/public/data/:
  areas/{year}.json                       id -> [name, level, parent_id]
  population/{month}/summary.json         country, regions, counties, towns
  population/{month}/villages/{county}.json
  elections/{slug}/meta.json
  elections/{slug}/summary.json
  elections/{slug}/villages/{county}.json
  index.json                              list of available elections

Each stats file is {"fields": [...], "rows": {id: [values...]}} to keep it small.

Usage: uv run python scripts/05_export_web.py
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd

from common import AGE_BANDS, COUNTRY_ID, COUNTY_REGION, PROCESSED, REGIONS, ROOT, WEB_DATA, mapshaper

# Party colours in the style of Wikipedia's Taiwan election maps (light
# background): yellow-green for DPP, sky blue for KMT, teal for TPP. The site
# derives each party's light-to-deep map steps from these hues.
PARTY_COLORS = {
    16: "#6BAF2A",   # 民主進步黨
    1: "#2E8BCF",    # 中國國民黨
    350: "#22B0B0",  # 台灣民眾黨
    90: "#FF6310",   # 親民黨
    999: "#8C8C8C",  # 無黨籍及未經政黨推薦
    # Smaller parties: the colours Wikipedia's party tables use
    # (Module:Political_party), which Taiwanese media mostly follow too.
    267: "#FFE31A",  # 時代力量
    74: "#FFD700",   # 新黨
    268: "#FCC800",  # 民國黨
    95: "#C69E6A",   # 台灣團結聯盟
    303: "#A73F24",  # 台灣基進
    106: "#C20F51",  # 無黨團結聯盟
    269: "#FF3366",  # 社會民主黨
    79: "#3AB483",   # 綠黨
    15: "#E60012",   # 勞動黨
    # Referendums: 同意 / 不同意.
    -1: "#E8546A",   # 同意: rose red, as 公視 (the site's themes refine both)
    -2: "#8470D4",   # 不同意: lavender
}
FALLBACK_COLORS = ["#8E6C8A", "#B07A3B", "#6B7B8C"]

ELECTIONS = [  # (slug, boundary year), newest first: the site opens the first one
    ("2026-mayor", "115"),
    ("2026-council", "115"),
    ("2026-referendum-22", "115"),
    ("2026-township", "115"),
    ("2025-referendum-21", "114"),
    ("2024-president", "112"),
    ("2024-legislator", "112"),
    ("2024-partylist", "112"),
    ("2022-mayor", "111"),
    ("2022-council", "111"),
    ("2022-township", "111"),
    ("2022-referendum-c1", "111"),
    ("2021-referendum-17", "110"),
    ("2021-referendum-18", "110"),
    ("2021-referendum-19", "110"),
    ("2021-referendum-20", "110"),
    ("2020-president", "108"),
    ("2020-legislator", "108"),
    ("2020-partylist", "108"),
    ("2018-mayor", "107"),
    ("2018-council", "107"),
    ("2018-township", "107"),
    ("2018-referendum-07", "107"),
    ("2018-referendum-08", "107"),
    ("2018-referendum-09", "107"),
    ("2018-referendum-10", "107"),
    ("2018-referendum-11", "107"),
    ("2018-referendum-12", "107"),
    ("2018-referendum-13", "107"),
    ("2018-referendum-14", "107"),
    ("2018-referendum-15", "107"),
    ("2018-referendum-16", "107"),
    ("2016-president", "10412"),
    ("2016-legislator", "10412"),
    ("2016-partylist", "10412"),
    ("2014-mayor", "10309"),
    ("2014-council", "10309"),
    ("2014-township", "10309"),
    ("2012-president", "10012"),
    ("2012-legislator", "10012"),
    ("2012-partylist", "10012"),
]


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def add_hierarchy(df: pd.DataFrame, code_col: str = "code") -> pd.DataFrame:
    df = df.copy()
    df["town"] = df[code_col].str[:8]
    df["county"] = df[code_col].str[:5]
    df["region"] = df["county"].map(COUNTY_REGION)
    df["country"] = COUNTRY_ID
    return df


def rollup(df: pd.DataFrame, value_cols: list[str], agg: dict | None = None) -> pd.DataFrame:
    """Sum villages up to town, county, region and country. Index = area id."""
    agg = agg or {c: "sum" for c in value_cols}
    frames = [df.set_index("code")[value_cols]]
    for level in ("town", "county", "region", "country"):
        frames.append(df.groupby(level)[value_cols].agg(agg))
    return pd.concat(frames)


def rows_dict(df: pd.DataFrame, cols: list[str]) -> dict:
    vals = df[cols].to_numpy()
    out = {}
    for i, idx in enumerate(df.index):
        out[idx] = [bool(x) if isinstance(x, (bool, np.bool_)) else int(x) for x in vals[i]]
    return out


def rows_sparse(df: pd.DataFrame, cols: list[str]) -> dict:
    """Like rows_dict, but each row is {column index: value} without zeros:
    councillor summaries have ~1,600 candidate columns, nearly all 0 in any row."""
    vals = df[cols].to_numpy()
    out = {}
    for i, idx in enumerate(df.index):
        out[idx] = {str(j): (bool(x) if isinstance(x, (bool, np.bool_)) else int(x))
                    for j, x in enumerate(vals[i]) if x}
    return out


def export_areas(year: str) -> dict[str, list]:
    v = gpd.read_file(PROCESSED / f"villages_{year}.geojson")
    areas: dict[str, list] = {COUNTRY_ID: ["全國", "country", None]}
    for r, name in REGIONS.items():
        areas[r] = [name, "region", COUNTRY_ID]
    for c, name in v.groupby("county")["county_name"].first().items():
        areas[c] = [name, "county", COUNTY_REGION[c]]
    for t, row in v.groupby("town")[["town_name", "county"]].first().iterrows():
        areas[t] = [row.town_name, "town", row.county]
    for _, row in v[v.kind == "v"].iterrows():
        areas[row.id] = [row["name"], "village", row.town]
    write_json(WEB_DATA / "areas" / f"{year}.json", areas)
    print(f"areas/{year}.json: {len(areas)} areas")
    return areas


def export_population(month: str) -> None:
    pop = pd.read_parquet(PROCESSED / f"population_{month}.parquet")
    cols = ["households"]
    for sex in "mf":
        for i, band in enumerate(AGE_BANDS):
            lo = i * 5
            ages = range(lo, lo + 5) if lo < 100 else [100]
            pop[f"{sex}{i}"] = pop[[f"{sex}_{a:03d}" for a in ages]].sum(axis=1)
            cols.append(f"{sex}{i}")
    pop = add_hierarchy(pop)
    all_rows = rollup(pop, cols)

    base = WEB_DATA / "population" / month
    fields = cols
    meta = {"month": month, "age_bands": AGE_BANDS,
            "fields": "households, then male counts per age band, then female counts per age band"}
    village_ids = set(pop["code"])
    summary = all_rows[~all_rows.index.isin(village_ids)]
    write_json(base / "summary.json", {"meta": meta, "fields": fields,
                                       "rows": rows_dict(summary, cols)})
    for county, grp in pop.groupby("county"):
        write_json(base / "villages" / f"{county}.json",
                   {"fields": fields, "rows": rows_dict(all_rows.loc[grp["code"]], cols)})
    print(f"population/{month}: {len(summary)} summary areas, {len(village_ids)} villages")


def export_district_map(slug: str, meta: dict, year: str, base: Path, df: pd.DataFrame,
                        fields: list[str]) -> pd.DataFrame:
    """Councillors and legislators: the ordinary districts as map units.
    Writes elections/<slug>/
      districts.json  district outlines (id "D<county>_<no>", name, county),
      pieces.json     the townships inside a district of several townships
                      (id: the township, or "D<key>T<township>" for the part
                      of a split township; name, district, county),
      district_pop.json  population of districts and township parts.
    All dissolved from the simplified village mosaic. Returns the summary rows
    of the township parts (summed from their villages)."""
    import subprocess
    vill = json.loads((PROCESSED / f"villages_{year}.geojson").read_text(encoding="utf-8"))
    props = [f["properties"] for f in vill["features"] if f["properties"]["kind"] == "v"]
    by_town: dict[str, list[str]] = {}
    town_name: dict[str, str] = {}
    for pr in props:
        by_town.setdefault(pr["town"], []).append(pr["id"])
        town_name[pr["town"]] = pr["town_name"]
    member: dict[str, str] = {}
    piece: dict[str, str] = {}
    piece_name: dict[str, str] = {}
    partial: dict[str, str] = {}  # village -> part of a split township
    for d in meta["districts"]:
        if d["kind"] != "o":
            continue
        did = "D" + d["key"]
        split = sorted({v[:8] for v in d.get("villages", [])})
        several = len(d["towns"]) + len(split) > 1
        for tw in d["towns"]:
            for v in by_town.get(tw, []):
                member[v] = did
                if several:
                    piece[v] = tw
                    piece_name[tw] = town_name[tw]
        for v in d.get("villages", []):
            member[v] = did
            if several:
                pid = f"{did}T{v[:8]}"
                piece[v] = partial[v] = pid
                piece_name[pid] = f"{town_name.get(v[:8], v[:8])}（部分）"
    missing = [pr["id"] for pr in props if pr["id"] not in member]
    assert not missing, f"{slug}: villages in no district: {missing[:5]}"
    names = {"D" + d["key"]: d["label"] for d in meta["districts"] if d["kind"] == "o"}
    csv = PROCESSED / f"{slug}_district_members.csv"
    pd.DataFrame({"id": list(member), "district": list(member.values()),
                  "dname": [names[v] for v in member.values()],
                  "piece": [piece.get(v, "") for v in member],
                  "pname": [piece_name.get(piece.get(v, ""), "") for v in member]}).to_csv(csv, index=False)
    mapshaper_bin = mapshaper()
    common = [*mapshaper_bin, "-quiet", "-i", str(PROCESSED / f"villages_{year}_simplified.json"),
              "-filter", "kind == 'v'",
              "-join", str(csv), "keys=id,id", "string-fields=id,piece", "fields=district,dname,piece,pname"]
    out = ["format=topojson", "quantization=100000", "precision=0.00001"]
    subprocess.run(common + ["-dissolve", "district", "copy-fields=dname,county", "-clean",
                             "-rename-fields", "id=district,name=dname",
                             "-o", str(base / "districts.json"), *out], check=True, cwd=ROOT)
    subprocess.run(common + ["-filter", "piece != null && piece !== ''",
                             "-dissolve", "piece", "copy-fields=pname,district,county", "-clean",
                             "-rename-fields", "id=piece,name=pname",
                             "-o", str(base / "pieces.json"), *out], check=True, cwd=ROOT)

    pop = pd.read_parquet(PROCESSED / f"population_{meta['population_month']}.parquet")
    cols = ["households"]
    for sex in "mf":
        for i, _band in enumerate(AGE_BANDS):
            lo = i * 5
            ages = range(lo, lo + 5) if lo < 100 else [100]
            pop[f"{sex}{i}"] = pop[[f"{sex}_{a:03d}" for a in ages]].sum(axis=1)
            cols.append(f"{sex}{i}")
    rows = []
    for m in (member, partial):
        pop["unit"] = pop["code"].map(m)
        rows.append(pop.dropna(subset=["unit"]).groupby("unit")[cols].sum())
    write_json(base / "district_pop.json", {"fields": cols, "rows": rows_dict(pd.concat(rows), cols)})

    # Election rows for the parts of split townships.
    sub = df[df["code"].isin(partial)]
    agg = {c: ("any" if c == "estimated" else "sum") for c in fields}
    parts = sub.groupby(sub["code"].map(partial))[fields].agg(agg)
    print(f"  {slug}: {len(names)} district outlines, {len(set(piece.values()))} township pieces "
          f"({len(parts)} partial)")
    return parts


def export_election(slug: str) -> None:
    meta = json.loads((PROCESSED / f"{slug}_meta.json").read_text(encoding="utf-8"))
    df = pd.read_parquet(PROCESSED / f"{slug}_village.parquet")
    local = meta.get("kind") in ("local", "council", "legislator", "township")
    # Councillors and legislators: districts, and valid ballots by district kind.
    council = meta.get("kind") in ("council", "legislator")
    fallback = iter(FALLBACK_COLORS * 50)
    for c in meta["candidates"]:
        c["color"] = PARTY_COLORS.get(c.get("color_party", c["party_id"])) or next(fallback)

    # Councillors: valid ballots by district kind (ordinary / 平地 / 山地原住民),
    # the denominators for candidate shares.
    base_cols = ["electors", "voted", "valid", "invalid"] + [c for c in ("valid_o", "valid_p", "valid_m", "valid_l") if c in df]
    vote_cols = [f"c_{c['key']}" for c in meta["candidates"]]
    count_cols = base_cols + vote_cols
    df = add_hierarchy(df)
    all_rows = rollup(df, count_cols + ["estimated"],
                      agg={**{c: "sum" for c in count_cols}, "estimated": "any"})
    fields = count_cols + ["estimated"]

    base = WEB_DATA / "elections" / slug
    if base.exists():
        shutil.rmtree(base)
    village_ids = set(df["code"])
    summary = all_rows[~all_rows.index.isin(village_ids)]
    if council:
        summary = pd.concat([summary, export_district_map(slug, meta, meta["boundary_year"], base, df, fields)])
        # District totals, as rows "D<county>_<district>".
        dist = pd.read_parquet(PROCESSED / f"{slug}_district.parquet").set_index("id")
        for k in "opml":
            if f"valid_{k}" in fields:
                dist[f"valid_{k}"] = dist["valid"].where(dist["kind"] == k, 0)
        dist["estimated"] = False
        summary = pd.concat([summary, dist[fields]])
    write_json(base / "meta.json", meta | {"fields": fields})
    # Rows are unpacked by field name, so a county's village file only needs
    # the columns of its own candidates in a local election.
    pack = rows_sparse if council or meta.get("kind") == "township" else rows_dict
    write_json(base / "summary.json", {"fields": fields, "rows": pack(summary, fields)})
    for county, grp in df.groupby("county"):
        # A county's own candidates, plus nationwide ones (legislators' "N…" districts).
        own = ([f"c_{c['key']}" for c in meta["candidates"] if c.get("county") in (county, None) or c["county"].startswith("N")]
               if local else vote_cols)
        f = base_cols + own + ["estimated"]
        write_json(base / "villages" / f"{county}.json",
                   {"fields": f, "rows": rows_dict(all_rows.loc[grp["code"]], f)})
    tw = summary.loc[COUNTRY_ID]
    if council or "list_seats" in meta or any(c.get("list") for c in meta["candidates"]):
        won = {}
        for c in meta["candidates"]:
            if c["elected"]:
                won[c["party"]] = won.get(c["party"], 0) + c.get("seats", 1)
        print(f"elections/{slug}: turnout {tw.voted / tw.electors:.2%}, {len(meta['candidates'])} candidates, "
              f"{len(meta.get('districts', []))} districts, seats {dict(sorted(won.items(), key=lambda x: -x[1])[:5])}")
    elif local:
        won = {}
        for c in meta["candidates"]:
            if c["elected"]:
                won[c["party"]] = won.get(c["party"], 0) + c.get("seats", 1)
        print(f"elections/{slug}: turnout {tw.voted / tw.electors:.2%}, {len(meta['candidates'])} candidates, "
              f"seats {won}")
    else:
        print(f"elections/{slug}: national turnout {tw.voted / tw.electors:.2%}, "
              + ", ".join(f"{c['name']} {tw[f'c_{c['key']}'] / tw.valid:.2%}" for c in meta["candidates"]))


def export_year_views(kind: str) -> list[dict]:
    """All of a year's recalls (kind "recall") or by-elections ("byelection")
    on one map: <kind>s/<year>.json with each case's totals and its outline
    (the villages that voted, dissolved). Larger areas come first so smaller
    ones (a councillor's district inside a legislator's) are drawn on top.
    Returns one index entry per year."""
    import subprocess
    import tempfile
    metas = [json.loads(f.read_text(encoding="utf-8")) for f in PROCESSED.glob(f"*-{kind}-*_meta.json")]
    by_year: dict[str, list[dict]] = {}
    for m in metas:
        by_year.setdefault(m["date"][:4], []).append(m)
    mapshaper_bin = mapshaper()
    entries = []
    for year, ms in sorted(by_year.items(), reverse=True):
        ms.sort(key=lambda m: (m["date"], m["slug"]))
        cases, feats = [], []
        for m in ms:
            df = pd.read_parquet(PROCESSED / f"{m['slug']}_village.parquet")
            tot = {k: int(df[k].sum()) for k in ("valid", "voted", "electors")}
            if kind == "recall":
                tot |= {"agree": int(df["c_1"].sum()), "against": int(df["c_2"].sum())}
                cases.append({k: m.get(k) for k in ("slug", "date", "label", "person", "office", "county", "passed",
                                                    "rule", "threshold")} | tot)
            else:
                cands = [{"name": c["name"], "party": c["party"], "party_id": c.get("color_party", c["party_id"]),
                          "color": PARTY_COLORS.get(c.get("color_party", c["party_id"]), FALLBACK_COLORS[0]),
                          "elected": c["elected"], "votes": int(df[f"c_{c['key']}"].sum())} for c in m["candidates"]]
                cands.sort(key=lambda c: -c["votes"])
                cases.append({k: m.get(k) for k in ("slug", "date", "label", "county")} | tot | {"candidates": cands})
            with tempfile.TemporaryDirectory() as tmp:
                ids = Path(tmp) / "ids.csv"
                pd.DataFrame({"id": df["code"], "cid": m["slug"]}).to_csv(ids, index=False)
                out = Path(tmp) / "case.json"
                subprocess.run([*mapshaper_bin, "-quiet",
                                "-i", str(PROCESSED / f"villages_{m['boundary_year']}_simplified.json"),
                                "-filter", "kind == 'v'",
                                "-join", str(ids), "keys=id,id", "string-fields=id", "fields=cid",
                                # Dissolve every village, then keep the case's
                                # (dissolving a filtered subset can crash).
                                "-each", "cid = cid || ''", "-dissolve", "cid", "-filter", "cid !== ''",
                                "-each", "area=this.area",
                                "-o", str(out), "format=geojson", "precision=0.00001"],
                               check=True, cwd=ROOT)
                f = json.loads(out.read_text(encoding="utf-8"))["features"][0]
            f["properties"] = {"id": m["slug"], "name": m["label"], "county": m["county"],
                               "area": f["properties"]["area"]}
            feats.append(f)
        feats.sort(key=lambda f: -f["properties"]["area"])
        write_json(WEB_DATA / f"{kind}s" / f"{year}.json",
                   {"kind": kind, "year": year, "cases": cases, "geo": {"type": "FeatureCollection", "features": feats}})
        passed = sum(bool(c.get("passed")) for c in cases)
        print(f"{kind}s/{year}: {len(cases)} cases" + (f", {passed} passed" if kind == "recall" else ""))
        entries.append({"year": year, "cases": len(cases)} | ({"passed": passed} if kind == "recall" else {}))
    return entries


HISTORY_TYPES = ("president", "legislator", "partylist", "mayor", "council", "township")
# Camps (陣營): 張順全、莊文忠、張正享 (2015, 選舉研究 22(2)) count 泛藍 as 國民黨,
# 親民黨, 新黨 and 泛綠 as 民進黨, 台聯; 時代力量 and 台灣基進 are added to 泛綠 for
# the later elections. `lead` is the party whose colour the camp wears.
CAMPS = [
    {"key": "green", "name": "泛綠", "lead": 16, "members": [16, 95, 267, 303]},
    {"key": "blue", "name": "泛藍", "lead": 1, "members": [1, 90, 74]},
]


def export_history() -> None:
    """Each area's party votes in every election (基本盤): history/index.json
    lists the elections (oldest first) and parties; history/summary.json has
    the country, regions, counties and townships, history/villages/<county>.json
    the villages. A row per area is one entry per election: [valid, electors,
    votes of each party..., votes of each camp...] or 0 where the area has no
    result. Parties: those with 3% of the national vote in some election
    (independents aren't a party); camps: CAMPS (all their members' votes).
    Legislators / councillors count ordinary districts only, their electors
    estimated as electors × valid_o / valid."""
    elections, frames = [], []
    for slug, _year in ELECTIONS:
        typ = slug.split("-", 1)[1]
        if typ not in HISTORY_TYPES:
            continue
        meta = json.loads((PROCESSED / f"{slug}_meta.json").read_text(encoding="utf-8"))
        df = pd.read_parquet(PROCESSED / f"{slug}_village.parquet")
        by_party: dict[int, list[str]] = {}
        names: dict[int, str] = {}
        # Legislators and councillors: ordinary districts only. Indigenous
        # voters vote in their own districts island-wide, so counting those
        # would give a party a few votes where it had no ordinary candidate.
        kind = {d["key"]: d["kind"] for d in meta.get("districts", [])}
        for c in meta["candidates"]:
            if kind and kind.get(c.get("district")) != "o":
                continue
            pid = c.get("color_party", c["party_id"])
            by_party.setdefault(pid, []).append(f"c_{c['key']}")
            names.setdefault(pid, c["party"] if c.get("color_party") is None else names.get(pid, c["party"]))
        ordinary = bool(kind) and "valid_o" in df
        out = pd.DataFrame({"code": df["code"], "valid": df["valid_o"] if ordinary else df["valid"]})
        out["electors"] = (df["electors"] * (df["valid_o"] / df["valid"].where(df["valid"] > 0))).fillna(0).round() \
            if ordinary else df["electors"]
        for pid, cols in by_party.items():
            out[f"p{pid}"] = df[cols].sum(axis=1)
        for camp in CAMPS:
            have = [f"p{pid}" for pid in camp["members"] if f"p{pid}" in out]
            out[f"g{camp['key']}"] = out[have].sum(axis=1) if have else 0
        elections.append({"slug": slug, "type": typ, "date": meta["date"], "title": meta["title"],
                          "names": {pid: n for pid, n in names.items()}})
        frames.append(out)
    # Parties with 3% of the national vote somewhere.
    share: dict[int, float] = {}
    pname: dict[int, str] = {}
    for e, f in zip(elections, frames):
        for col in [c for c in f.columns if c.startswith("p")]:
            pid = int(col[1:])
            if pid == 999:
                continue
            share[pid] = max(share.get(pid, 0), f[col].sum() / f["valid"].sum())
            pname.setdefault(pid, e["names"][pid])
    parties = sorted((pid for pid, s in share.items() if s >= 0.03), key=lambda pid: -share[pid])
    cols = ["valid", "electors"] + [f"p{pid}" for pid in parties] + [f"g{c['key']}" for c in CAMPS]
    order = sorted(range(len(elections)), key=lambda i: (elections[i]["date"], elections[i]["slug"]))
    rolled = []
    for i in order:
        f = frames[i].copy()
        for c in cols:
            if c not in f:
                f[c] = 0
        # Where a party ran: the valid ballots of villages it had votes in.
        # A local election only counts for a party in an area where it ran
        # in (nearly) all of it, else its share there would mostly measure
        # where it nominated; such entries become 0 (not counted).
        series = cols[2:]
        cover = [f"k{c}" for c in series]
        for c in series:
            f[f"k{c}"] = f["valid"].where(f[c] > 0, 0)
        r = rollup(add_hierarchy(f), cols + cover)
        for c in series:
            r.loc[r[f"k{c}"] < 0.95 * r["valid"], c] = 0
        rolled.append(r[cols])
    ids = sorted(set().union(*(set(r.index) for r in rolled)))
    table = {}
    for r in rolled:
        vals = dict(zip(r.index, r[cols].to_numpy().astype(int).tolist()))
        for a in ids:
            table.setdefault(a, []).append(vals.get(a, 0))
    base = WEB_DATA / "history"
    if base.exists():
        shutil.rmtree(base)
    write_json(base / "index.json", {
        "elections": [{k: elections[i][k] for k in ("slug", "type", "date", "title")} for i in order],
        "parties": [{"id": pid, "name": pname[pid], "color": PARTY_COLORS.get(pid, FALLBACK_COLORS[0])} for pid in parties],
        "camps": [c | {"color": PARTY_COLORS.get(c["lead"], FALLBACK_COLORS[0])} for c in CAMPS],
    })
    village = {a for a in ids if len(a) > 8}
    write_json(base / "summary.json", {"rows": {a: v for a, v in table.items() if a not in village}})
    by_county: dict[str, dict] = {}
    for a in sorted(village):  # sorted: same file every run
        by_county.setdefault(a[:5], {})[a] = table[a]
    for county, rows in by_county.items():
        write_json(base / "villages" / f"{county}.json", {"rows": rows})
    print(f"history: {len(order)} elections, parties {[pname[p] for p in parties]}, "
          f"{len(ids) - len(village)} areas, {len(village)} villages")


def main() -> None:
    index = []
    years_done, months_done = set(), set()
    # By-elections and recalls (03_build_election.py): newest first, after the rest.
    single = []
    for f in PROCESSED.glob("*_meta.json"):
        if "-recall-" in f.name or "-byelection-" in f.name:
            m = json.loads(f.read_text(encoding="utf-8"))
            single.append((m["date"], f.name[:-len("_meta.json")], m["boundary_year"]))
    for slug, year in list(ELECTIONS) + [(s, y) for _, s, y in sorted(single, reverse=True)]:
        meta = json.loads((PROCESSED / f"{slug}_meta.json").read_text(encoding="utf-8"))
        if year not in years_done:
            export_areas(year)
            years_done.add(year)
        if meta["population_month"] not in months_done:
            export_population(meta["population_month"])
            months_done.add(meta["population_month"])
        export_election(slug)
        kind = meta.get("kind")
        ref = kind == "referendum"
        index.append({"slug": slug, "title": meta["title"], "date": meta["date"],
                      "type": kind if kind in ("referendum", "recall", "byelection") else slug.split("-", 1)[1],
                      "year": slug.split("-", 1)[0],
                      **({"case": meta["case"], "label": meta["label"], "passed": meta["passed"]} if ref else {}),
                      **({"label": meta["label"], "county": meta["county"]} if kind in ("recall", "byelection") else {}),
                      **({"passed": meta["passed"]} if kind == "recall" else {}),
                      "kind": meta.get("kind", "national"),
                      "boundary_year": year, "population_month": meta["population_month"],
                      "voting_age": meta["voting_age"], "provisional": "provisional" in meta})
    export_history()
    write_json(WEB_DATA / "index.json", {"elections": index, "recall_years": export_year_views("recall"),
                                         "byelection_years": export_year_views("byelection")})


if __name__ == "__main__":
    main()
