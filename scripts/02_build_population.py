"""Household registration (戶籍) population by village, sex and single year of age.

Input : raw/ris/ODRP014_{yyymm}.json     ODRP014 API (10701 onward), has MOI village codes
        raw/ris/village_age_{yyymm}.csv  older monthly CSV (dataset 32973), names only
        raw/ris/village_age_{yyymm}.zip  oldest monthly CSVs per county (dataset 8411), names only
Output: processed/population_{yyymm}.parquet
        one row per village: code, town_label, name, households, m_000..m_100, f_000..f_100
        (age 100 means 100 and over)

Months without codes are matched by name to the boundary release used with
them (see BOUNDARY_OF). Villages with no counterpart there (merged, split or
renamed in between) are summed into a "<town>R00" row so township totals stay
complete.

Usage: uv run python scripts/02_build_population.py [yyymm ...]
"""

from __future__ import annotations

import io
import json
import sys
import zipfile

import pandas as pd

from common import PROCESSED, RAW, boundary_villages, code_aliases, is_remainder, match_villages

# Boundary release used with each household month. Months without village
# codes (before 10701) are matched to it by name; coded months get its code
# fixes (see common.canonical_codes).
BOUNDARY_OF = {"10304": "10012", "10310": "10309", "10412": "10412", "10710": "107",
               "10812": "108", "11011": "110", "11110": "111", "11212": "112",
               "11407": "114", "11510": "115"}


def read_raw(yyymm: str) -> pd.DataFrame:
    js = RAW / "ris" / f"ODRP014_{yyymm}.json"
    if js.exists():
        return pd.DataFrame(json.loads(js.read_text(encoding="utf-8")))
    csv = RAW / "ris" / f"village_age_{yyymm}.csv"
    if csv.exists():
        return pd.read_csv(csv, dtype=str, encoding="utf-8-sig")
    # Oldest release: a zip of one CSV per county with Chinese headers in the
    # same column order as the later files.
    z = zipfile.ZipFile(RAW / "ris" / f"village_age_{yyymm}.zip")
    parts = [pd.read_csv(io.BytesIO(z.read(i)), dtype=str, encoding="utf-8-sig")
             for i in z.infolist() if i.filename.lower().endswith(".csv")]
    df = pd.concat(parts, ignore_index=True)
    df = df.loc[:, ~df.columns.str.startswith("Unnamed")]  # trailing comma on every line
    cols = (["statistic_yyymm", "site_id", "village", "household_no", "people_total",
             "people_total_m", "people_total_f"]
            + [f"people_age_{a:03d}_{s}" for a in range(100) for s in "mf"]
            + ["people_age_100up_m", "people_age_100up_f"])
    assert len(df.columns) == len(cols), f"{yyymm}: unexpected columns {len(df.columns)}"
    assert df.columns[1] == "區域別" and df.columns[-1].startswith("100歲以上"), list(df.columns[-2:])
    df.columns = cols
    return df


def build(yyymm: str) -> pd.DataFrame:
    df = read_raw(yyymm)
    df = df[df["village"].notna() & (df["village"].str.strip() != "")].reset_index(drop=True)

    ages = {}
    for sex in ("m", "f"):
        for age in range(101):
            src = f"people_age_{age:03d}_{sex}" if age < 100 else f"people_age_100up_{sex}"
            ages[f"{sex}_{age:03d}"] = df[src].astype(int)
    ages = pd.DataFrame(ages)

    # Sanity checks against the totals reported in the same file.
    assert (ages.filter(like="m_").sum(axis=1) == df["people_total_m"].astype(int)).all(), "male ages"
    assert (ages.filter(like="f_").sum(axis=1) == df["people_total_f"].astype(int)).all(), "female ages"

    if "district_code" in df:
        code = df["district_code"].replace(code_aliases(BOUNDARY_OF[yyymm]))
        # Codes the boundary release doesn't have (e.g. the release already
        # shows a later reorganisation): match by name, else township remainder.
        miss = ~code.isin(set(boundary_villages(BOUNDARY_OF[yyymm])["code"]))
        if miss.any():
            site = df.loc[miss, "site_id"].str.strip()
            names = pd.DataFrame({"county_name": site.str[:3], "town_name": site.str[3:],
                                  "name": df.loc[miss, "village"].str.strip()})
            code = code.copy()
            code[miss] = match_villages(names, BOUNDARY_OF[yyymm]).to_numpy()
    else:
        site = df["site_id"].str.strip()
        names = pd.DataFrame({"county_name": site.str[:3], "town_name": site.str[3:],
                              "name": df["village"].str.strip()})
        code = match_villages(names, BOUNDARY_OF[yyymm])

    out = pd.concat([
        pd.DataFrame({"code": code, "town_label": df["site_id"], "name": df["village"],
                      "households": df["household_no"].astype(int)}),
        ages,
    ], axis=1)
    rem = out["code"].map(is_remainder)
    if rem.any():
        print(f"  {yyymm}: {rem.sum()} villages without a counterpart in boundaries "
              f"{BOUNDARY_OF[yyymm]} -> township remainder: "
              + ", ".join(f"{t}{n}" for t, n in zip(out.town_label[rem], out.name[rem])))
        num = out.columns[3:]
        out = pd.concat([
            out[~rem],
            out[rem].groupby("code", as_index=False).agg(
                {"town_label": "first", **{c: "sum" for c in num}}).assign(name="（村里界已調整）"),
        ], ignore_index=True)[out.columns]
    assert out["code"].is_unique, out[out.code.duplicated(keep=False)].iloc[:, :3]
    return out


def main() -> None:
    months = sys.argv[1:] or list(BOUNDARY_OF)
    PROCESSED.mkdir(parents=True, exist_ok=True)
    for m in months:
        df = build(m)
        dest = PROCESSED / f"population_{m}.parquet"
        df.to_parquet(dest, index=False)
        total = int(df.filter(regex=r"^[mf]_").to_numpy().sum())
        print(f"{dest.name}: {len(df)} villages, population {total:,}")


if __name__ == "__main__":
    main()
