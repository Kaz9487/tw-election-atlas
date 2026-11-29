"""Download raw data for the Taiwan election site.

Sources (all public open data):
- CEC election database (all elections, CSV inside a zip)
    https://data.cec.gov.tw/選舉資料庫/votedata.zip
- MOI household registration: village households & single-year age by sex
    https://www.ris.gov.tw/rs-opendata/api/v1/datastore/ODRP014/{yyymm}
- NLSC village boundaries (TWD97 lon/lat, SHP)
    data.gov.tw dataset 7438

Usage (from the repo root):
    uv run python scripts/01_download.py [--months 11212 ...]

Files that already exist are skipped; delete them to re-download.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import requests
from tqdm import tqdm

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "raw"

UA = {"User-Agent": "Mozilla/5.0 (taiwan-election-research script)"}

CEC_ZIP_URL = "https://data.cec.gov.tw/選舉資料庫/votedata.zip"
VILLAGE_SHP_URL = (
    "https://www.tgos.tw/tgos/VirtualDir/Product/"
    "a04697c8-64db-450a-a105-3eb471c45abd/村(里)界(TWD97經緯度).zip"
)
RIS_API = "https://www.ris.gov.tw/rs-opendata/api/v1/datastore/ODRP014/{yyymm}"

# Historical village boundaries, one release per ROC year (data.gov.tw dataset 130549).
# Use the release in force on election day: e.g. 2024-01 election -> 112 (2023-09-28).
VILLAGE_HISTORY_URLS = {
    "106": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=45LJJ7&gdid=525",
    "107": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=J9S5L3&gdid=526",
    "108": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=7DD6BC&gdid=527",
    "109": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=T62AK6&gdid=528",
    "110": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=SNTL3W&gdid=529",
    "111": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=TWMT3E&gdid=530",
    "112": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=Z2371J&gdid=531",
    "113": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=BFYEW2&gdid=532",
    "114": "https://www.land.moi.gov.tw/chhtml/DownloadGovDoc?gsno=PY9YAR&gdid=533",
}
DEFAULT_BOUNDARY_YEARS = ["106", "107", "108", "110", "111", "112", "114"]

# Older village boundaries (the MOI history above starts at 106), mirrored on
# GitHub from the MOI / NLSC releases of the time. Keyed by ROC year like the
# MOI ones; converted to the same columns by common.load_boundary_gdf.
#   101: ronnywang/twgeojson twvillage2010.5.json, 2012-11-13 (TGOS 全國村里界圖), 1e-5 deg
#   104: kiang/taiwan_basecode cunli/topo/20150401.json, 2015-04-01 (MIT)
# Not used by the current elections (SEGIS below is closer to election day and
# matches the MOI geometry); kept as a fallback.
GITHUB_BOUNDARY_URLS = {
    "101": "https://raw.githubusercontent.com/ronnywang/twgeojson/master/twvillage2010.5.json",
    "104": "https://raw.githubusercontent.com/kiang/taiwan_basecode/master/cunli/topo/20150401.json",
}

# Population month used for each election: the month before election day.
# 2024 presidential election was held 2024-01-13 -> use 2023-12 (ROC 112/12).
# The ODRP014 API starts at 10701; older months are monthly CSV files on
# data.gov.tw (no village codes, only district + village names):
#   dataset 32973 (104-106) and dataset 8411 (10304-10412, the earliest there is).
DEFAULT_MONTHS = ["10710", "10812", "11011", "11110", "11212", "11407", "11510"]
OPDADM = "https://opdadm.moi.gov.tw/api/v1/no-auth/resource/api/dataset/{}/resource/{}/download"
POPULATION_CSV_URLS = {
    "10412": OPDADM.format("93B503C4-6799-400D-A3AE-A42464E91B3D", "6ADACF0E-1056-41E5-85FD-6B43C1EDF01F"),
    "10304": OPDADM.format("F4478CE5-7A72-4B14-B91A-F4701758328F", "B4304E3A-812C-445A-B675-D22A431C1BE7"),
    "10310": OPDADM.format("F4478CE5-7A72-4B14-B91A-F4701758328F", "DD5B3941-7FAC-4901-BEA7-45C5A2C6EF1C"),
}


# SEGIS (社會經濟資料服務平台, segis.moi.gov.tw) village boundaries, published
# with each quarter's 「X年X月行政區人口統計_村里」 table. Its download link is a
# one-time token issued by the site's encrypted page script, so fetch these by
# hand: open the dataset page, click 「SHP下載」, save the zip as
# raw/boundaries/segis/segis_{yyymm}_village.zip, and run this script to unpack.
SEGIS_MONTHS = ["10012", "10309", "10412"]


def unpack_segis(yyymm: str) -> None:
    import io
    import zipfile
    src = RAW / "boundaries" / "segis" / f"segis_{yyymm}_village.zip"
    dest = src.parent / f"village_{yyymm}"
    if dest.exists() and any(dest.iterdir()):
        print(f"skip (exists): {dest.relative_to(ROOT)}")
        return
    if not src.exists():
        print(f"MISSING (download by hand, see SEGIS note): {src.relative_to(ROOT)}")
        return
    dest.mkdir(parents=True, exist_ok=True)
    outer = zipfile.ZipFile(src)
    for info in outer.infolist():  # a zip of zips: SHP + metadata
        inner = zipfile.ZipFile(io.BytesIO(outer.read(info)))
        for i in inner.infolist():
            if i.is_dir():
                continue
            name = i.filename if i.flag_bits & 0x800 else i.filename.encode("cp437").decode("cp950")
            (dest / Path(name).name).write_bytes(inner.read(i))


def download_file(url: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        print(f"skip (exists): {dest.relative_to(ROOT)}")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with requests.get(url, headers=UA, stream=True, timeout=120) as r:
        r.raise_for_status()
        total = int(r.headers.get("Content-Length", 0)) or None
        with open(tmp, "wb") as f, tqdm(
            total=total, unit="B", unit_scale=True, desc=dest.name
        ) as bar:
            for chunk in r.iter_content(chunk_size=1 << 20):
                f.write(chunk)
                bar.update(len(chunk))
    tmp.replace(dest)


def download_population(yyymm: str) -> None:
    dest = RAW / "ris" / f"ODRP014_{yyymm}.json"
    if dest.exists() and dest.stat().st_size > 0:
        print(f"skip (exists): {dest.relative_to(ROOT)}")
        return
    rows: list[dict] = []
    page, total_pages = 1, 1
    while page <= total_pages:
        r = requests.get(
            RIS_API.format(yyymm=yyymm), params={"page": page}, headers=UA, timeout=120
        )
        r.raise_for_status()
        body = r.json()
        if not body.get("responseData"):
            raise RuntimeError(f"No data for {yyymm} page {page}: {body.get('responseMessage')}")
        total_pages = int(body["totalPage"])
        rows.extend(body["responseData"])
        print(f"ODRP014 {yyymm}: page {page}/{total_pages}, {len(rows)} rows")
        page += 1
        time.sleep(0.5)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--months", nargs="*", default=DEFAULT_MONTHS,
                    help="ROC year+month, e.g. 11212 for 2023-12")
    ap.add_argument("--boundary-years", nargs="*", default=DEFAULT_BOUNDARY_YEARS,
                    choices=sorted(VILLAGE_HISTORY_URLS),
                    help="ROC years of historical village boundaries to fetch")
    args = ap.parse_args()

    download_file(CEC_ZIP_URL, RAW / "cec" / "votedata.zip")
    download_file(VILLAGE_SHP_URL, RAW / "boundaries" / "village_twd97_lonlat.zip")
    for y in args.boundary_years:
        download_file(VILLAGE_HISTORY_URLS[y], RAW / "boundaries" / f"village_history_{y}.zip")
    for y, url in GITHUB_BOUNDARY_URLS.items():
        download_file(url, RAW / "boundaries" / f"village_github_{y}.json")
    for m in SEGIS_MONTHS:
        unpack_segis(m)
    for m in args.months:
        download_population(m)
    for m, url in POPULATION_CSV_URLS.items():
        ext = "zip" if m < "10401" else "csv"  # the 103 files are a zip of per-county CSVs
        download_file(url, RAW / "ris" / f"village_age_{m}.{ext}")


if __name__ == "__main__":
    main()
