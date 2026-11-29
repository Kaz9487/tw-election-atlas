"""Download recall votes (罷免) and the 2020 Kaohsiung mayoral by-election
from the CEC election database (db.cec.gov.tw).

The database's static JSON lists every case; each case has attachments with
per-polling-station tables (xls / xlsx / ods, or a zip of them). Files go to
raw/cec/recall/<theme_id>/, with raw/cec/recall/cases.json describing each
case. curl is used because Python's SSL stack rejects some CEC certificates.

Usage (from the repo root):
    uv run python scripts/01c_download_recalls.py
Existing files are skipped.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "raw" / "cec" / "recall"
DB = "https://db.cec.gov.tw/static/"
UA = "Mozilla/5.0 (taiwan-election-research script)"

# (type, subject): RCL = recall, BEL = by-election; L0 legislators,
# C1 special-municipality mayors, C2 county mayors, T1/T2 councillors.
LISTS = [("RCL", "L0"), ("RCL", "C1"), ("RCL", "C2"), ("RCL", "T1"), ("RCL", "T2"), ("BEL", "C1")]
FIRST_DATE = "2012-01-01"


def curl(url: str, dest: Path | None = None) -> bytes:
    args = ["curl", "-sSfL", "-A", UA, url]
    if dest:
        dest.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(args + ["-o", str(dest)], check=True)
        return b""
    return subprocess.run(args, check=True, capture_output=True).stdout


def main() -> None:
    cases = []
    for typ, subject in LISTS:
        groups = json.loads(curl(f"{DB}elections/list/{typ}_{subject}.json"))
        for g in groups:
            for t in g["time_items"]:
                for th in t["theme_items"]:
                    if th["vote_date"] < FIRST_DATE:
                        continue
                    # By-elections: only mayors here (legislators' are in votedata.zip).
                    tid = th["theme_id"]
                    att = json.loads(curl(f"{DB}elections/data/attachments/{typ}/{subject}/{tid}/list.json"))
                    files = []
                    for a in att:
                        name = a["file_path"].rsplit("/", 1)[1]
                        dest = OUT / tid / name
                        if not dest.exists():
                            curl(DB + quote(a["file_path"]), dest)
                            print(f"  {th['theme_name']}: {name} ({dest.stat().st_size // 1024} KB)")
                        files.append(name)
                    cases.append({"type": typ, "subject": subject, "theme_id": tid, "date": th["vote_date"],
                                  "name": th["theme_name"], "result": th.get("vote_result"),
                                  "prv": th["prv_code"], "city": th["city_code"], "area": th["area_code"],
                                  "files": files})
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "cases.json").write_text(json.dumps(cases, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(cases)} cases -> {OUT / 'cases.json'}")


if __name__ == "__main__":
    main()
