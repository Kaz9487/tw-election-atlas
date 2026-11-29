"""2026 councillor districts from the CEC counting site (provisional data).

The per-station tables (縣表3-2, in vote2026_all.zip) list each county's
districts as sheets 「第N選舉區」 but don't say which are indigenous districts,
how many seats each has, or who was elected (the women's quota means it isn't
simply the top N). The counting site has one static page per district:

    https://vote.cec.gov.tw/2026-local/zh-TW/{T1|T2|T3}/{county}{NN}0000000000.html

T1 = ordinary, T2 = 平地原住民, T3 = 山地原住民. For every sheet this fetches
the page (trying T1, T2, T3 in turn) and records the district type, seats and
the elected marks.

Output: raw/cec/2026/council_districts.json
Usage : uv run python scripts/01b_download_2026_districts.py
"""

from __future__ import annotations

import json
import re
import subprocess
import time

import xlrd

from common import RAW

BASE = "https://vote.cec.gov.tw/2026-local/zh-TW/{t}/{county}{n:02d}0000000000.html"
UA = {"User-Agent": "Mozilla/5.0 (taiwan-election-research script)"}
DIR = RAW / "cec" / "2026"
PAGES = DIR / "council_pages"
KIND = {"T1": "ordinary", "T2": "plains", "T3": "mountain"}


def fetch(t: str, county: str, n: int) -> str | None:
    dest = PAGES / f"{t}_{county}_{n:02d}.html"
    if dest.exists():
        return dest.read_text(encoding="utf-8")
    # curl, not urllib: Python 3.13 rejects this site's certificate
    # ("Missing Subject Key Identifier"), which curl (Schannel) accepts.
    r = subprocess.run(["curl", "-s", "-f", "-A", UA["User-Agent"], BASE.format(t=t, county=county, n=n)],
                       capture_output=True)
    time.sleep(0.3)
    if r.returncode != 0:
        return None
    html = r.stdout.decode("utf-8")
    if "應選人數" not in html:
        return None
    dest.write_text(html, encoding="utf-8")
    return html


def parse(html: str) -> dict:
    text = re.sub(r"<script.*?</script>|<style.*?</style>", "", html, flags=re.S)
    rows = [[re.sub(r"<[^>]+>|&nbsp;", " ", c).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", text, re.S)]
    flat = re.sub(r"\s+", " ", re.sub(r"<[^>]+>|&nbsp;", " ", text))
    label = re.search(r"(第\d+選舉區(?:\([^)]*\))?)", flat).group(1)
    cands = []
    for r in rows:
        # 註記 | 號次 | 姓名 | 性別 | 得票數 | 得票率% | 推薦之政黨
        if len(r) == 7 and r[1].isdigit():
            cands.append({"no": int(r[1]), "name": r[2], "mark": r[0], "votes": int(r[4].replace(",", ""))})
    return {"label": label,
            "seats": int(re.search(r"應選人數:\s*(\d+)", flat).group(1)),
            "women_seats": int(m.group(1)) if (m := re.search(r"婦女應當選名額:\s*(\d+)", flat)) else 0,
            "candidates": cands}


def main() -> None:
    PAGES.mkdir(parents=True, exist_ok=True)
    out = {}
    for path in sorted((DIR / "council").glob("縣表3-2-*.xls")):
        county = re.match(r"縣表3-2-(\d{5})", path.name).group(1)
        wb = xlrd.open_workbook(str(path))
        kinds = ["T1", "T2", "T3"]
        for s in wb.sheets():
            n = int(re.match(r"第(\d+)選舉區", s.name).group(1))
            for i, t in enumerate(kinds):
                html = fetch(t, county, n)
                if html:
                    kinds = kinds[i:]  # T1 districts come first, then T2, then T3
                    break
            else:
                raise RuntimeError(f"{county} 第{n}選舉區: no page found")
            d = parse(html)
            assert d["label"].startswith(f"第{n}選舉區"), (county, n, d["label"])
            marks = sum(c["mark"] in ("◎", "●") for c in d["candidates"])
            assert marks == d["seats"], f"{county} {d['label']}: {marks} marked, {d['seats']} seats"
            out[f"{county}_{n:02d}"] = {"county": county, "district": n, "kind": KIND[t]} | d
            print(f"{county} {d['label']}: {KIND[t]}, {d['seats']} seats, {len(d['candidates'])} candidates")
    (DIR / "council_districts.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(out)} districts")


if __name__ == "__main__":
    main()
