"""Village boundaries -> simplified TopoJSON for the web, plus dissolved
township / county / region layers (all derived from the same village
polygons so borders line up exactly between levels).

Input : boundary release {year} via common.load_boundary_gdf (MOI history 106+,
        or the GitHub mirrors 101 / 104)
        processed/population_{month}.parquet          (for clean village names)
Output: processed/villages_{year}.geojson             (full resolution, tidy fields)
        web/public/data/geo/{year}/regions.json, counties.json, towns.json
        web/public/data/geo/{year}/villages/{county}.json

Usage: uv run python scripts/04_build_geo.py [year] [population_month]
       defaults: 112 11212   (boundaries in force for the 2024-01 election)
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import geopandas as gpd
import pandas as pd

from common import (COUNTY_REGION, PROCESSED, REGIONS, ROOT, WEB_DATA,
                    clean_village_name, is_remainder, load_boundary_gdf)
from common import mapshaper as mapshaper_cmd

# Keep this share of vertices (Visvalingam, weighted). Villages are viewed
# zoomed in, so they keep more detail than the national layers.
SIMPLIFY_VILLAGES = "12%"
SIMPLIFY_NATIONAL = "25%"  # applied again on top of the village simplification


def load_villages(year: str, pop_month: str) -> gpd.GeoDataFrame:
    v = load_boundary_gdf(year).copy()
    assert v["VILLCODE"].is_unique, "duplicate VILLCODE in boundary file"

    # Real villages have a numeric serial; S/I codes are islets, sandbars etc.
    # that belong to a township but not to any village.
    v["kind"] = v["VILLCODE"].str[8:].str.isdigit().map({True: "v", False: "x"})

    pop = pd.read_parquet(PROCESSED / f"population_{pop_month}.parquet", columns=["code", "name"])
    ris_name = dict(zip(pop["code"], pop["name"]))
    v["name"] = [clean_village_name(s, ris_name.get(c)) if k == "v" else ""
                 for s, c, k in zip(v["VILLNAME"], v["VILLCODE"], v["kind"])]

    out = gpd.GeoDataFrame({
        "id": v["VILLCODE"],
        "kind": v["kind"],
        "name": v["name"],
        "town": v["TOWNCODE"],
        "town_name": v["TOWNNAME"],
        "county": v["COUNTYCODE"],
        "county_name": v["COUNTYNAME"],
        "region": v["COUNTYCODE"].map(COUNTY_REGION),
    }, geometry=v.geometry, crs=4326)
    out["region_name"] = out["region"].map(REGIONS)

    assert out["region"].notna().all(), f"unknown counties: {out[out.region.isna()].county.unique()}"
    assert (out["id"].str[:8] == out["town"]).all()
    real = set(out.loc[out.kind == "v", "id"])
    missing = {c for c in pop["code"] if not is_remainder(c)} - real
    assert not missing, f"villages in population data without boundary: {sorted(missing)[:10]}"
    return out


def mapshaper(*args: str) -> None:
    subprocess.run([*mapshaper_cmd(), "-quiet", *args], check=True, cwd=ROOT)


def main() -> None:
    year = sys.argv[1] if len(sys.argv) > 1 else "112"
    pop_month = sys.argv[2] if len(sys.argv) > 2 else "11212"

    v = load_villages(year, pop_month)
    src = PROCESSED / f"villages_{year}.geojson"
    v.to_file(src, driver="GeoJSON", COORDINATE_PRECISION=6)
    print(f"{src.name}: {len(v)} polygons ({(v.kind == 'v').sum()} villages)")

    geo = WEB_DATA / "geo" / year
    if geo.exists():
        shutil.rmtree(geo)
    (geo / "villages").mkdir(parents=True)
    simpl = PROCESSED / f"villages_{year}_simplified.json"
    topo = ["format=topojson", "quantization=100000", "precision=0.00001"]

    # 1) Simplify the village mosaic once; every other layer is dissolved from it.
    mapshaper("-i", str(src), "snap",
              "-simplify", SIMPLIFY_VILLAGES, "weighted", "keep-shapes",
              "-clean", "-o", str(simpl), "format=topojson")

    # 2) Villages, one file per county (loaded on demand by the site).
    mapshaper("-i", str(simpl),
              "-filter", "kind == 'v'",
              "-filter-fields", "id,name,town,county",
              "-split", "county",
              "-o", str(geo / "villages") + "/", *topo, "singles")

    # 3) Townships / counties / regions.
    mapshaper("-i", str(simpl),
              "-dissolve", "town", "copy-fields=town_name,county,county_name,region", "-clean",
              "-rename-fields", "id=town,name=town_name",
              "-o", str(geo / "towns.json"), *topo)
    mapshaper("-i", str(simpl),
              "-simplify", SIMPLIFY_NATIONAL, "weighted", "keep-shapes",
              "-dissolve", "county", "copy-fields=county_name,region", "-clean",
              "-rename-fields", "id=county,name=county_name",
              "-o", str(geo / "counties.json"), *topo)
    mapshaper("-i", str(simpl),
              "-simplify", SIMPLIFY_NATIONAL, "weighted", "keep-shapes",
              "-dissolve", "region", "copy-fields=region_name", "-clean",
              "-rename-fields", "id=region,name=region_name",
              "-o", str(geo / "regions.json"), *topo)

    # Rename split files "<layer>-<county>.json" -> "<county>.json"
    for f in (geo / "villages").glob("*.json"):
        code = f.stem.split("-")[-1]
        f.rename(f.with_name(f"{code}.json"))

    sizes = sorted((p.stat().st_size, p.name) for p in geo.rglob("*.json"))
    total = sum(s for s, _ in sizes)
    print(f"web geo written to {geo.relative_to(WEB_DATA.parent.parent)}: "
          f"{len(sizes)} files, {total / 1e6:.1f} MB total, largest "
          + ", ".join(f"{n} {s / 1e6:.2f} MB" for s, n in sizes[-3:]))


if __name__ == "__main__":
    main()
