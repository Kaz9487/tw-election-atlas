"""Village-level results for a single-district election (e.g. president).

Input : CEC votedata.zip (elprof/elctks/elcand/elpaty/elbase) + population parquet
Output: processed/{slug}_village.parquet  one row per village:
          code, electors, voted, valid, invalid, c_<no>..., estimated
        processed/{slug}_meta.json

Cross-village polling stations
------------------------------
Since 2016 CEC village codes are MOI codes ("0" + 3-digit village serial). A few
polling stations serve several villages; CEC gives them a letter code (e.g.
"0A01") whose name lists the member villages. Their votes can't be split
exactly, so they are allocated to the member villages in proportion to each
village's household-registered population aged 20+ (largest-remainder
rounding). Those villages get estimated=True. Township and higher totals are
unaffected because every such station lies inside one township.

Older elections
---------------
Results are placed on the village boundary release closest to election day.
MOI's own history only starts at 106, so 2012 and 2016 use the boundaries
that SEGIS publishes with its quarterly village population tables
(100年12月 and 104年12月; see common._load_segis_boundaries). The 2012 data uses
CEC's own place codes, so its villages are matched by name; later elections use
MOI codes, with a name fallback for codes missing from the boundary release.
A village with no counterpart (merged or split in between) is kept as a
"<town>R00" row: it counts towards its township and everything above, but has
no polygon of its own.

Usage: uv run python scripts/03_build_election.py [slug ...]
"""

from __future__ import annotations

import codecs
import csv
import io
import json
import zipfile
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from common import (PROCESSED, RAW, _cec_index, boundary_villages, fix_candidate_name, is_remainder, match_in_town,
                    match_villages, read_cec_csv)

ELECTIONS = {
    "2012-president": {
        "dir": "20120114-總統及立委/總統",
        "title": "2012 第13任總統副總統選舉",
        "date": "2012-01-14",
        "population_month": "10304",  # earliest village age data published (2014-04)
        "boundary_year": "10012",     # SEGIS 100年12月 (boundary layer 2011-01)
        "codes": "names",
        "voting_age": 20,
        # 宋楚瑜 (親民黨 chairman) ran by petition, so CEC lists him as 無黨籍;
        # colour him as 親民黨 on the map.
        "color_party": {3: 90},
    },
    "2016-president": {
        "dir": "2016總統立委/總統",
        "title": "2016 第14任總統副總統選舉",
        "date": "2016-01-16",
        "population_month": "10412",
        "boundary_year": "10412",     # SEGIS 104年12月 (boundary layer 2015-10)
        "codes": "moi",
        "voting_age": 20,
    },
    "2020-president": {
        "dir": "2020總統立委/總統",
        "title": "2020 第15任總統副總統選舉",
        "date": "2020-01-11",
        "population_month": "10812",
        "boundary_year": "108",
        "codes": "moi",
        "voting_age": 20,
    },
    # Local elections (縣市長): each county is its own contest. 直轄市長 and
    # 縣市長 are separate CEC folders; one election here combines both.
    "2014-mayor": {
        "kind": "local",
        "dirs": ["2014-103年地方公職人員選舉/直轄市市長", "2014-103年地方公職人員選舉/縣市市長"],
        "title": "2014 直轄市長及縣市長選舉",
        "date": "2014-11-29",
        "population_month": "10310",
        "boundary_year": "10309",     # SEGIS 103年9月 (boundary layer 2014-07)
        "codes": "moi",
        "voting_age": 20,
    },
    "2018-mayor": {
        "kind": "local",
        "dirs": ["2018-107年地方公職人員選舉/直轄市市長", "2018-107年地方公職人員選舉/縣市市長"],
        "title": "2018 直轄市長及縣市長選舉",
        "date": "2018-11-24",
        "population_month": "10710",
        "boundary_year": "107",       # MOI 2018-11-30
        "codes": "moi",
        "voting_age": 20,
    },
    "2022-mayor": {
        "kind": "local",
        # C1 = 直轄市長 (prv) / 縣市長 (city). 嘉義市 voted later (2022-12-18,
        # after a candidate died) and isn't in the CEC database.
        "dirs": ["2022-111年地方公職人員選舉/C1/prv", "2022-111年地方公職人員選舉/C1/city"],
        "title": "2022 直轄市長及縣市長選舉",
        "date": "2022-11-26",
        "population_month": "11110",
        "boundary_year": "111",       # MOI 2022-11-18
        "codes": "moi",
        "voting_age": 20,
        # 嘉義市 voted on 2022-12-18 (a candidate died); CEC keeps it as a
        # separate per-station table.
        "station_csv": [{"dir": "2022年_嘉義市長重行選舉", "county": "10020", "county_name": "嘉義市"}],
        "notes": {"10020": "嘉義市長選舉因候選人過世，延至 2022-12-18 投票。"},
    },
    # Councillors (縣市議員): multi-seat districts inside each county, plus
    # indigenous districts (平地 / 山地原住民) that overlap them. Folders by
    # district kind: o = ordinary, p = 平地原住民, m = 山地原住民.
    "2014-council": {
        "kind": "council",
        "dirs": {"o": ["2014-103年地方公職人員選舉/直轄市區域議員", "2014-103年地方公職人員選舉/縣市區域議員"],
                 "p": ["2014-103年地方公職人員選舉/直轄市平原議員", "2014-103年地方公職人員選舉/縣市平原議員"],
                 "m": ["2014-103年地方公職人員選舉/直轄市山原議員", "2014-103年地方公職人員選舉/縣市山原議員"]},
        "title": "2014 直轄市議員及縣市議員選舉",
        "date": "2014-11-29",
        "population_month": "10310",
        "boundary_year": "10309",
        "codes": "moi",
        "voting_age": 20,
    },
    "2018-council": {
        "kind": "council",
        "dirs": {"o": ["2018-107年地方公職人員選舉/直轄市區域議員", "2018-107年地方公職人員選舉/縣市區域議員"],
                 "p": ["2018-107年地方公職人員選舉/直轄市平原議員", "2018-107年地方公職人員選舉/縣市平原議員"],
                 "m": ["2018-107年地方公職人員選舉/直轄市山原議員", "2018-107年地方公職人員選舉/縣市山原議員"]},
        "title": "2018 直轄市議員及縣市議員選舉",
        "date": "2018-11-24",
        "population_month": "10710",
        "boundary_year": "107",
        "codes": "moi",
        "voting_age": 20,
    },
    "2022-council": {
        "kind": "council",
        # T1 = 區域, T2 = 平地原住民, T3 = 山地原住民
        "dirs": {"o": ["2022-111年地方公職人員選舉/T1/prv", "2022-111年地方公職人員選舉/T1/city"],
                 "p": ["2022-111年地方公職人員選舉/T2/prv", "2022-111年地方公職人員選舉/T2/city"],
                 "m": ["2022-111年地方公職人員選舉/T3/prv", "2022-111年地方公職人員選舉/T3/city"]},
        "title": "2022 直轄市議員及縣市議員選舉",
        "date": "2022-11-26",
        "population_month": "11110",
        "boundary_year": "111",
        "codes": "moi",
        "voting_age": 20,
    },
    "2026-council": {
        "kind": "council",
        "source": "xls",
        "xls_dir": "2026/council",
        "xls_table": "縣表3-2",
        # District kinds, seats and elected marks from the counting site
        # (01b_download_2026_districts.py).
        "districts_json": "2026/council_districts.json",
        "title": "2026 直轄市議員及縣市議員選舉",
        "date": "2026-11-28",
        "population_month": "11510",
        "boundary_year": "115",
        "voting_age": 20,
        "provisional": "資料取自中選會開票網站「各投票所結果下載」與各選舉區得票頁（2026-11-28 公布），"
                       "中選會選舉資料庫尚未收錄，正式資料公布後可能更正。",
    },
    # Not in the CEC database yet: read from the counting site's per-station
    # download (vote.cec.gov.tw 「各投票所結果下載」, 縣表3-1 per county).
    "2026-mayor": {
        "kind": "local",
        "source": "xls",
        "xls_dir": "2026/mayor",
        "xls_table": "縣表3-1",
        "title": "2026 直轄市長及縣市長選舉",
        "date": "2026-11-28",
        "population_month": "11510",
        "boundary_year": "115",       # MOI current release, 2026-08-17
        "voting_age": 20,
        "provisional": "資料取自中選會開票網站「各投票所結果下載」（2026-11-28 公布），"
                       "中選會選舉資料庫尚未收錄，正式資料公布後可能更正。",
    },
    # Township mayors (鄉鎮市長) and, since 2014, the six special municipalities'
    # indigenous district chiefs (直轄市山地原住民區長): each township is its own
    # contest. Other districts of the special municipalities elect no head.
    "2014-township": {
        "kind": "township",
        "dirs": ["2014-103年地方公職人員選舉/縣市鄉鎮市長", "2014-103年地方公職人員選舉/直轄市區長"],
        "title": "2014 鄉鎮市長及原住民區長選舉",
        "date": "2014-11-29",
        "population_month": "10310",
        "boundary_year": "10309",
        "codes": "moi",
        "voting_age": 20,
    },
    "2018-township": {
        "kind": "township",
        "dirs": ["2018-107年地方公職人員選舉/縣市鄉鎮市長", "2018-107年地方公職人員選舉/直轄市區長"],
        "title": "2018 鄉鎮市長及原住民區長選舉",
        "date": "2018-11-24",
        "population_month": "10710",
        "boundary_year": "107",
        "codes": "moi",
        "voting_age": 20,
    },
    "2022-township": {
        "kind": "township",
        # D1 = 鄉(鎮、市)長, D2 = 直轄市原住民區長.
        "dirs": ["2022-111年地方公職人員選舉/D1", "2022-111年地方公職人員選舉/D2"],
        "title": "2022 鄉鎮市長及原住民區長選舉",
        "date": "2022-11-26",
        "population_month": "11110",
        "boundary_year": "111",
        "codes": "moi",
        "voting_age": 20,
    },
    "2026-township": {
        "kind": "township",
        "source": "xls",
        "xls_dir": "2026/township",
        "xls_table": "縣表3-3",
        "title": "2026 鄉鎮市長及原住民區長選舉",
        "date": "2026-11-28",
        "population_month": "11510",
        "boundary_year": "115",
        "voting_age": 20,
        "provisional": "資料取自中選會開票網站「各投票所結果下載」（2026-11-28 公布），"
                       "中選會選舉資料庫尚未收錄，正式資料公布後可能更正。",
    },
    # Legislators (立法委員): single-seat districts (區域, o) and two nationwide
    # indigenous districts (平地 p / 山地 m, three seats each). The party list
    # is its own election below ("partylist").
    "2012-legislator": {
        "kind": "legislator",
        "dirs": {"o": ["20120114-總統及立委/區域立委"], "p": ["20120114-總統及立委/平地立委"],
                 "m": ["20120114-總統及立委/山地立委"]},
        "title": "2012 第8屆區域及原住民立法委員選舉",
        "date": "2012-01-14",
        "population_month": "10304",
        "boundary_year": "10012",
        "codes": "names",
        "voting_age": 20,
    },
    "2016-legislator": {
        "kind": "legislator",
        "dirs": {"o": ["2016總統立委/區域立委"], "p": ["2016總統立委/平地立委"],
                 "m": ["2016總統立委/山地立委"]},
        "title": "2016 第9屆區域及原住民立法委員選舉",
        "date": "2016-01-16",
        "population_month": "10412",
        "boundary_year": "10412",
        "codes": "moi",
        "voting_age": 20,
    },
    "2020-legislator": {
        "kind": "legislator",
        "dirs": {"o": ["2020總統立委/區域立委"], "p": ["2020總統立委/平地立委"],
                 "m": ["2020總統立委/山地立委"]},
        "title": "2020 第10屆區域及原住民立法委員選舉",
        "date": "2020-01-11",
        "population_month": "10812",
        "boundary_year": "108",
        "codes": "moi",
        "voting_age": 20,
    },
    "2024-legislator": {
        "kind": "legislator",
        "dirs": {"o": ["2024總統立委/區域立委"], "p": ["2024總統立委/平地立委"],
                 "m": ["2024總統立委/山地立委"]},
        "title": "2024 第11屆區域及原住民立法委員選舉",
        "date": "2024-01-13",
        "population_month": "11212",
        "boundary_year": "112",
        "codes": "moi",
        "voting_age": 20,
    },
    "2012-partylist": {
        # 不分區政黨票: one nationwide ballot for parties; 34 seats.
        "kind": "partylist",
        "dir": "20120114-總統及立委/不分區政黨",
        "title": "2012 第8屆不分區立法委員選舉（政黨票）",
        "date": "2012-01-14",
        "population_month": "10304",
        "boundary_year": "10012",
        "codes": "names",
        "voting_age": 20,
        "list_seats": 34,
    },
    "2016-partylist": {
        # 不分區政黨票: one nationwide ballot for parties; 34 seats.
        "kind": "partylist",
        "dir": "2016總統立委/不分區政黨",
        "title": "2016 第9屆不分區立法委員選舉（政黨票）",
        "date": "2016-01-16",
        "population_month": "10412",
        "boundary_year": "10412",
        "codes": "moi",
        "voting_age": 20,
        "list_seats": 34,
    },
    "2020-partylist": {
        # 不分區政黨票: one nationwide ballot for parties; 34 seats.
        "kind": "partylist",
        "dir": "2020總統立委/不分區政黨",
        "title": "2020 第10屆不分區立法委員選舉（政黨票）",
        "date": "2020-01-11",
        "population_month": "10812",
        "boundary_year": "108",
        "codes": "moi",
        "voting_age": 20,
        "list_seats": 34,
    },
    "2024-partylist": {
        # 不分區政黨票: one nationwide ballot for parties; 34 seats.
        "kind": "partylist",
        "dir": "2024總統立委/不分區政黨",
        "title": "2024 第11屆不分區立法委員選舉（政黨票）",
        "date": "2024-01-13",
        "population_month": "11212",
        "boundary_year": "112",
        "codes": "moi",
        "voting_age": 20,
        "list_seats": 34,
    },
    "2024-president": {
        "dir": "2024總統立委/總統",
        "title": "2024 第16任總統副總統選舉",
        "date": "2024-01-13",
        "population_month": "11212",
        "boundary_year": "112",
        "codes": "moi",
        "voting_age": 20,
    },
}

# --- Referendums ---------------------------------------------------------------
# National referendums since 2018 and the 2022 constitutional amendment
# referendum. Each case is its own "election" with two lines, 同意 / 不同意.
# Question texts as published (zh.wikipedia transcription of the CEC 公報).
REF_DIR = "2018_2021公投_2022修憲複決"
_FW = str.maketrans("0123456789", "０１２３４５６７８９")
REFERENDUMS = [
    # year, date, case, short label, question
    ("2018", "2018-11-24", 7, "逐年降低火力發電",
     "你是否同意以「平均每年至少降低1%」之方式逐年降低火力發電廠發電量？"),
    ("2018", "2018-11-24", 8, "停止新建擴建燃煤電廠",
     "您是否同意確立「停止新建、擴建任何燃煤發電廠或發電機組（包括深澳電廠擴建）」之能源政策？"),
    ("2018", "2018-11-24", 9, "維持禁止日本核災地區食品進口",
     "你是否同意政府維持禁止開放日本福島311核災相關地區，包括福島與周遭4縣市（茨城、櫪木、群馬、千葉）等地區農產品及食品進口？"),
    ("2018", "2018-11-24", 10, "民法婚姻限定一男一女",
     "你是否同意民法婚姻規定應限定在一男一女的結合？"),
    ("2018", "2018-11-24", 11, "國中小不實施同志教育",
     "你是否同意在國民教育階段內（國中及國小），教育部及各級學校不應對學生實施性別平等教育法施行細則所定之同志教育？"),
    ("2018", "2018-11-24", 12, "以民法婚姻以外形式保障同性伴侶",
     "你是否同意以民法婚姻規定以外之其他形式來保障同性別二人經營永久共同生活的權益？"),
    ("2018", "2018-11-24", 13, "以「台灣」名義參加國際運動賽事",
     "你是否同意，以「台灣」（Taiwan）為全名申請參加所有國際運動賽事及2020年東京奧運？"),
    ("2018", "2018-11-24", 14, "以民法保障同性婚姻",
     "您是否同意，以民法婚姻章保障同性別兩人建立婚姻關係？"),
    ("2018", "2018-11-24", 15, "性別平等教育入法",
     "您是否同意，以「性別平等教育法」明定在國民教育各階段內實施性別平等教育，且內容應涵蓋情感教育、性教育、同志教育等課程？"),
    ("2018", "2018-11-24", 16, "廢除「核電 2025 年停運」條文",
     "您是否同意：廢除電業法第95條第1項，即廢除「核能發電設備應於中華民國一百十四年以前，全部停止運轉」之條文？"),
    ("2021", "2021-12-18", 17, "核四啟封商轉",
     "您是否同意核四啟封商轉發電？"),
    ("2021", "2021-12-18", 18, "禁止進口含萊克多巴胺豬肉",
     "你是否同意政府應全面禁止進口含有萊克多巴胺之乙型受體素豬隻之肉品、內臟及其相關產製品？"),
    ("2021", "2021-12-18", 19, "公投與全國性選舉同日舉行",
     "你是否同意公民投票案公告成立後半年內，若該期間內遇有全國性選舉時，在符合公民投票法規定之情形下，公民投票應與該選舉同日舉行？"),
    ("2021", "2021-12-18", 20, "三接遷離大潭藻礁",
     "您是否同意中油第三天然氣接收站遷離桃園大潭藻礁海岸及海域？（即北起觀音溪出海口，南至新屋溪出海口之海岸，及由上述海岸最低潮線往外平行延伸五公里之海域）"),
    ("2025", "2025-08-23", 21, "核三延役",
     "您是否同意第三核能發電廠經主管機關同意確認無安全疑慮後，繼續運轉？"),
    # 2026: voted with the local elections; from the counting site's
    # per-station download (not in the CEC database yet).
    ("2026", "2026-11-28", 22, "以核電振興經濟、廢除非核家園",
     "你是否支持政府使用「核電」振興經濟，以廢除「非核家園」的能源政策？"),
]
REF_SETTINGS = {  # population month, boundary release, voting age
    "2018": ("10710", "107", 18), "2021": ("11011", "110", 18), "2025": ("11407", "114", 18),
    "2026": ("11510", "115", 18),
}
# Per-station tables (縣表3), checked against the national totals.
REF_XLS = {
    "2025": {"xls_dir": "2025/xls", "check": {"c_1": 4341432, "c_2": 1511693, "electors": 20002091}},
    "2026": {"xls_dir": "2026/xls", "check": {"c_1": 7434677, "c_2": 4557768, "electors": 20003835},
             "provisional": "資料取自中選會開票網站「各投票所結果下載」（2026-11-28 公布），"
                            "中選會選舉資料庫尚未收錄，正式資料公布後可能更正。"},
}
for _y, _date, _n, _label, _q in REFERENDUMS:
    _m, _b, _age = REF_SETTINGS[_y]
    _cfg = {"kind": "referendum", "case": _n, "label": _label, "question": _q, "rule": "quarter",
            "title": f"{_y} 全國性公民投票第{_n}案", "date": _date, "population_month": _m,
            "boundary_year": _b, "voting_age": _age, "codes": "names"}
    if _y in REF_XLS:
        _cfg |= {"source": "ref_xls"} | REF_XLS[_y]
    else:
        _cfg |= {"source": "referendum", "dir": f"第{str(_n).translate(_FW)}案全國性公投"}
    ELECTIONS[f"{_y}-referendum-{_n:02d}"] = _cfg
# 2022: amendment to the constitution (voting age 18), put to the voters
# with the local elections; passes only if 同意 exceeds half the electorate.
ELECTIONS["2022-referendum-c1"] = {
    "kind": "referendum", "case": "修憲複決", "label": "18 歲公民權修憲複決",
    "question": None, "rule": "half", "source": "referendum", "dir": "第１案修憲複決",
    "title": "2022 憲法修正案公民複決（18 歲公民權）", "date": "2022-11-26",
    "population_month": "11110", "boundary_year": "111", "voting_age": 20, "codes": "names",
}

# --- By-elections and recalls ------------------------------------------------
# Population month and boundary release for a single vote, by date.
def period(date: str) -> tuple[str, str]:
    for until, month, year in [("2014", "10304", "10012"), ("2016", "10310", "10309"), ("2019-06", "10710", "107"),
                               ("2021", "10812", "108"), ("2022-06", "11011", "110"), ("2024", "11110", "111"),
                               ("2025", "11212", "112")]:
        if date < until:
            return month, year
    return "11407", "114"


BYE_DIR = "立委補選(2019年後)"
# Legislators' by-elections since 2012: (date, county code, county, district, folder).
# Folders without a year prefix are in voteData/立委補選 (the old CSV layout);
# 2019 on, 立委補選(2019年後) has per-station cand.csv / prof.csv.
BYELECTIONS = [
    ("2013-01-26", "66000", "臺中市", 2, "立委補選/台中市2"),
    ("2015-02-07", "10008", "南投縣", 2, "立委補選/2015南投縣2"),
    ("2015-02-07", "10013", "屏東縣", 3, "立委補選/2015屏東縣3"),
    ("2015-02-07", "10007", "彰化縣", 4, "立委補選/2015彰化縣4"),
    ("2015-02-07", "66000", "臺中市", 6, "立委補選/2015台中市6"),
    ("2015-02-07", "10005", "苗栗縣", 2, "立委補選/2015苗栗縣2"),
    ("2019-01-27", "63000", "臺北市", 2, "2019第9屆立法委員臺北市第2選舉區缺額補選"),
    ("2019-01-27", "66000", "臺中市", 5, "2019第9屆立法委員臺中市第5選舉區缺額補選"),
    ("2019-03-16", "10007", "彰化縣", 1, "2019第9屆立法委員彰化縣第1選舉區缺額補選"),
    ("2019-03-16", "65000", "新北市", 3, "2019第9屆立法委員新北市第3選舉區缺額補選"),
    ("2019-03-16", "67000", "臺南市", 2, "2019第9屆立法委員臺南市第2選舉區缺額補選"),
    ("2019-03-16", "09020", "金門縣", 0, "2019第9屆立法委員金門縣選舉區缺額補選"),
    ("2022-01-09", "66000", "臺中市", 2, "2022第10屆立法委員臺中市第2選舉區缺額補選"),
    ("2023-01-08", "63000", "臺北市", 3, "2023第10屆立法委員臺北市第3選舉區缺額補選"),
    ("2023-03-04", "10008", "南投縣", 2, "2023第10屆立法委員南投縣第2選舉區缺額補選"),
]
for _date, _code, _cn, _no, _dir in BYELECTIONS:
    _m, _b = period(_date)
    _dist = f"第{_no}選區" if _no else ""
    _cfg = {"kind": "byelection", "county": _code, "label": f"{_cn}{_dist}立委",
            "title": f"{_date[:4]} 立法委員{_cn}{_dist.replace('選區', '選舉區')}補選", "date": _date,
            "population_month": _m, "boundary_year": _b, "voting_age": 20, "codes": "names"}
    if _dir.startswith("立委補選/"):
        _cfg |= {"dir": _dir}
    else:
        _cfg |= {"source": "bye_csv", "bye_dir": _dir}
    ELECTIONS[f"{_date[:4]}-byelection-{_date[5:7]}{_date[8:]}-{_code}-{_no:02d}"] = _cfg


def _cn_int(s: str) -> int:
    """「十二」 -> 12 (district numbers in older case names); digits pass through."""
    if s.isdigit():
        return int(s)
    d = {c: i for i, c in enumerate("零一二三四五六七八九")}
    if "十" in s:
        a, _, b = s.partition("十")
        return (d[a] if a else 1) * 10 + (d[b] if b else 0)
    return d[s]


def _recall_cases() -> None:
    """Recalls (and the 2020 Kaohsiung mayoral by-election) downloaded from
    the CEC database by 01c_download_recalls.py."""
    f = RAW / "cec" / "recall" / "cases.json"
    if not f.exists():
        return
    for c in json.loads(f.read_text(encoding="utf-8")):
        name, date = c["name"], c["date"]
        county = name[:3]
        m, b = period(date)
        base = {"date": date, "population_month": m, "boundary_year": b, "voting_age": 20, "codes": "names",
                "source": "stations", "theme_id": c["theme_id"], "county_name": county}
        if c["type"] == "BEL":
            ELECTIONS[f"{date[:4]}-byelection-{date[5:7]}{date[8:]}-mayor"] = base | {
                "kind": "byelection", "label": f"{county}長", "title": f"{date[:4]} {county}長補選", "pick": "表3"}
            continue
        office, person = re.search(r"(立法委員|市長|縣長|議員)(.+?)罷免案", name).groups()
        dm = re.search(r"第([0-9一二三四五六七八九十]+)選舉區", name)
        no = _cn_int(dm.group(1)) if dm else 0
        short = {"立法委員": "立委"}.get(office, office)
        # 「臺北市第4選區立委」, 「花蓮縣立委」, 「高雄市長」
        where = f"{county}第{no}選區" if no else (county if office == "立法委員" else county[:-1])
        ELECTIONS[f"{date[:4]}-recall-{date[5:7]}{date[8:]}-{c['theme_id'][:6]}"] = base | {
            "kind": "recall", "label": f"{person}（{where}{short}）", "title": f"{date[:4]} {name}",
            "person": person, "office": short, "db_result": c["result"], "pick": "表5",
            # Since the 2016 amendment: 同意 > 不同意 and 同意 ≥ 1/4 of the electorate;
            # before it, turnout ≥ 1/2 and 同意 > 1/2 of the valid votes.
            "rule": "quarter" if date >= "2016-12" else "old"}


_recall_cases()

KEY = ["prv", "city", "area", "dept", "li", "tbox"]
PROF_COLS = KEY + ["valid", "invalid", "voted", "electors"]
COUNT_COLS = ["electors", "voted", "valid", "invalid"]


def largest_remainder(total: int, weights: np.ndarray) -> np.ndarray:
    """Split an integer total by weights so the parts are integers summing to total."""
    if weights.sum() == 0:
        weights = np.ones_like(weights, dtype=float)
    raw = total * weights / weights.sum()
    base = np.floor(raw).astype(int)
    short = total - base.sum()
    order = np.argsort(-(raw - base), kind="stable")
    base[order[:short]] += 1
    return base


def village_code(df: pd.DataFrame) -> pd.Series:
    return df["prv"] + df["city"] + df["dept"] + df["li"].str[1:]


def read_election(d: str) -> dict[str, pd.DataFrame]:
    def read(name: str) -> pd.DataFrame:
        # 2016 names its files elbase_P1.csv, elprof_T4.csv etc.
        for suffix in ("", "_P1", "_T1", "_T2", "_T3", "_T4"):
            try:
                df = read_cec_csv(d, f"{name}{suffix}.csv")
                break
            except KeyError:
                continue
        else:
            raise KeyError(f"{d}/{name}*.csv")
        return df.apply(lambda c: c.str.strip().str.strip("'"))  # 2012 prefixes codes with '

    prof = read("elprof").iloc[:, :10]
    prof.columns = PROF_COLS
    ctks = read("elctks").iloc[:, :9]
    ctks.columns = KEY + ["no", "votes", "pct"]
    base = read("elbase").iloc[:, :6]
    base.columns = KEY[:5] + ["name"]
    for df in (prof, ctks):
        df["tbox"] = df["tbox"].astype(int)  # "0000" or "0"
    return {"prof": prof, "ctks": ctks, "base": base, "cand": read("elcand"), "party": read("elpaty")}


def read_referendum(d: str) -> dict[str, pd.DataFrame]:
    """A referendum folder (rfprof / rfarea) in the shape read_election
    returns: counts per row, and 同意 (no 1) / 不同意 (no 2) as candidate votes."""
    z, idx = _cec_index()
    def read(name: str) -> pd.DataFrame:
        raw = z.read(idx[f"votedata/votedata/{REF_DIR}/{d}/{name}.csv"])
        return pd.read_csv(io.BytesIO(raw), dtype=str, encoding="utf-8-sig", keep_default_na=False)
    rp = read("rfprof")
    rp.columns = KEY + ["valid", "agree", "disagree", "invalid", "voted", "electors"] + list(rp.columns[12:])
    prof = rp[PROF_COLS].copy()
    prof["tbox"] = prof["tbox"].astype(int)
    ctks = pd.concat([rp[KEY].assign(no=str(n), votes=rp[c], pct="") for n, c in ((1, "agree"), (2, "disagree"))],
                     ignore_index=True)
    ctks["tbox"] = ctks["tbox"].astype(int)
    base = read("rfarea").iloc[:, :6]
    base.columns = KEY[:5] + ["name"]
    return {"prof": prof, "ctks": ctks, "base": base}


def ref_candidates() -> list[dict]:
    """The two lines of a referendum; 同意 is marked elected when the case passes."""
    return [{"key": "1", "no": 1, "name": "同意", "party": "同意", "party_id": -1, "elected": False, "running_mate": None},
            {"key": "2", "no": 2, "name": "不同意", "party": "不同意", "party_id": -2, "elected": False, "running_mate": None}]


def build_ref_xls(cfg: dict, pop: pd.DataFrame) -> tuple[pd.DataFrame, list, list]:
    """2025 referendum from the CEC 計票明細 per-station tables (縣表3)."""
    num = ["c_1", "c_2", "valid", "invalid", "voted", "electors"]
    cols = {"c_1": 3, "c_2": 4, "valid": 5, "invalid": 6, "voted": 7, "electors": 11}
    parts, unplaced = [], []
    for f in sorted((RAW / "cec" / "referendum" / cfg["xls_dir"]).glob("縣表3-*.xlsx")):
        county_name = f.name.split("-")[1]
        df = pd.read_excel(f, header=None, dtype=str).iloc[5:]
        df = df.apply(lambda c: c.str.strip() if c.dtype == object else c)
        total = df[df[0].fillna("").str.replace("\u3000", "").str.replace(" ", "") == "總計"].iloc[0]
        town = df[0].where(df[1].isna()).ffill()
        st = df[df[1].notna() & df[2].notna()]
        st = pd.DataFrame({"town_name": town[st.index], "label": st[1]}
                          | {k: pd.to_numeric(st[i].str.replace(",", "")).astype(int) for k, i in cols.items()})
        for k, i in cols.items():
            assert st[k].sum() == int(str(total[i]).replace(",", "")), f"{county_name} {k}"
        o, u = stations_to_villages(st, county_name, num, cfg["boundary_year"], pop)
        parts.append(o)
        unplaced += u
    out = pd.concat(parts, ignore_index=True)
    for k, v in cfg["check"].items():
        assert out[k].sum() == v, f"{k}: {out[k].sum()} != {v}"
    return out, ref_candidates(), unplaced


def parse_station_table(df: pd.DataFrame, n: int) -> tuple[pd.DataFrame, pd.Series | None]:
    """A per-polling-station table (town, village, station, n vote columns,
    valid, invalid, voted, …, electors): station rows and the 總計 row if any."""
    df = df.apply(lambda c: c.astype(str).str.strip().str.replace("\u3000", "").replace("nan", None))
    cols = {**{f"c_{i + 1}": 3 + i for i in range(n)},
            "valid": 3 + n, "invalid": 4 + n, "voted": 5 + n, "electors": 9 + n}
    head = df[0].fillna("").str.replace(" ", "")
    total = df[head == "總計"]
    station = df[2].fillna("").str.fullmatch(r"\d+(\.0)?") & df[1].notna()
    town = df[0].where(~station).ffill() if df.loc[station, 0].isna().any() else df[0]
    num = lambda s: pd.to_numeric(s.str.replace(",", ""), errors="raise").astype(int)
    st = pd.DataFrame({"town_name": town[station], "label": df.loc[station, 1]}
                      | {k: num(df.loc[station, i]) for k, i in cols.items()})
    tot = None
    if len(total):
        r = total.iloc[0]
        tot = pd.Series({k: int(str(r[i]).replace(",", "")) for k, i in cols.items()})
        for k in cols:
            assert st[k].sum() == tot[k], f"{k}: {st[k].sum()} != {tot[k]}"
    return st, tot


def _station_files(cfg: dict) -> tuple[str, bytes]:
    """The per-station table of a downloaded recall / by-election case."""
    d = RAW / "cec" / "recall" / cfg["theme_id"]
    files = []
    for f in sorted(d.iterdir()):
        if f.suffix == ".zip":
            z = zipfile.ZipFile(f)
            for i in z.infolist():
                n = i.filename if i.flag_bits & 0x800 else i.filename.encode("cp437").decode("cp950", "replace")
                if not n.endswith("/"):
                    files.append((n.rsplit("/", 1)[-1], z.read(i)))
        else:
            files.append((f.name, f.read_bytes()))
    want = lambda n: (cfg["pick"] in n or "投開票所" in n or "明細" in n) and "結果清冊" not in n and "投票結果." not in n
    got = sorted((x for x in files if want(x[0])), key=lambda x: x[0].endswith(".ods"))
    assert got, f"{cfg['theme_id']}: no per-station table in {[n for n, _ in files]}"
    return got[0]


def build_stations(cfg: dict, pop: pd.DataFrame, slug: str) -> tuple[pd.DataFrame, list, list]:
    """Recalls (同意 / 不同意) and the Kaohsiung mayoral by-election, from the
    CEC database's per-station spreadsheets."""
    name, raw = _station_files(cfg)
    df = pd.read_excel(io.BytesIO(raw), header=None, dtype=str, engine="odf" if name.endswith(".ods") else None)
    if cfg["kind"] == "recall":
        cands = ref_candidates()
    else:
        # Candidates from the header: 「1\n陳其邁\n民主進步黨」.
        ids = xls_party_ids()
        heads = [str(v) for v in df.iloc[:6].to_numpy().ravel() if re.match(r"^\d+\n", str(v))]
        cands = []
        for h in heads:
            no, cname, party = (h.split("\n") + [""])[:3]
            cands.append(_cand(None, None, int(no), cname, party, ids) | {"key": no, "elected": False, "county": None})
    st, tot = parse_station_table(df, len(cands))
    out, unplaced = stations_to_villages(st, cfg["county_name"], [c for c in st.columns if c not in ("town_name", "label")],
                                         cfg["boundary_year"], pop)
    return out, cands, unplaced


def _big5_eudc(err: UnicodeDecodeError) -> tuple[str, int]:
    """Big5 user-defined characters (rare place-name glyphs, lead bytes
    0xFA–0xFE) to the Private Use Area, as Windows maps them (e.g. 新里)."""
    b = err.object[err.start:err.start + 2]
    if len(b) == 2 and 0xFA <= b[0] <= 0xFE:
        trail = b[1] - 0x40 if b[1] < 0x80 else b[1] - 0x62
        return chr(0xE000 + (b[0] - 0xFA) * 157 + trail), err.start + 2
    raise err


codecs.register_error("big5_eudc", _big5_eudc)


def _station_numbers(tokens: list[str], n: int) -> list[str]:
    """n candidates' votes, then A (valid) B C D E F G, from CSV tokens where
    a number ≥ 1000 may have been split at its thousands separators. Tries
    the ways of joining tokens and keeps the one where A = Σ votes, C = A+B,
    E = C+D, G = E+F."""
    tokens = [x.strip().replace(",", "") for x in tokens]
    want = n + 7

    def ok(v: list[int]) -> bool:
        a, b, c, d, e, f, g = v[n:]
        return sum(v[:n]) == a and a + b == c and c + d == e and e + f == g

    def walk(i: int, acc: list[int]):
        if len(acc) == want:
            return acc if i == len(tokens) and ok(acc) else None
        for k in range(1, 4):  # a number spans 1–3 tokens (up to millions)
            if i + k > len(tokens):
                break
            parts = tokens[i:i + k]
            if k > 1 and not all(len(x) == 3 for x in parts[1:]):
                break
            got = walk(i + k, acc + [int("".join(parts))])
            if got:
                return got
        return None

    res = walk(0, [])
    assert res, f"cannot read station numbers {tokens}"
    return [str(x) for x in res]


def build_bye_csv(cfg: dict, pop: pd.DataFrame) -> tuple[pd.DataFrame, list, list]:
    """Legislators' by-elections since 2019: per-station prof.csv and cand.csv."""
    z, idx = _cec_index()
    def text_of(f: str) -> str:  # UTF-8, or Big5 (臺南市 2019)
        raw = z.read(idx[f"votedata/votedata/{BYE_DIR}/{cfg['bye_dir']}/{f}"])
        try:
            return raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            return raw.decode("cp950", errors="big5_eudc")
    read = lambda f: pd.read_csv(io.StringIO(text_of(f)), dtype=str, keep_default_na=False)
    cand = read("cand.csv")
    ids = xls_party_ids()
    cands = [_cand(None, None, int(r.iloc[0]), r.iloc[1].strip(), r.iloc[2].strip(), ids)
             | {"key": str(int(r.iloc[0])), "elected": False, "county": None}
             for _, r in cand.iterrows()]
    # Some files leave thousands separators unquoted ("1,174" becomes two
    # fields): read the lines and put the numbers back together.
    text = text_of("prof.csv")
    rows = []
    for rec in list(csv.reader(io.StringIO(text)))[1:]:
        if not rec or not "".join(rec).strip():
            continue
        nums = _station_numbers([x for x in rec[3:] if x.strip() and "%" not in x], len(cands))
        rows.append(rec[:3] + nums)
    prof = pd.DataFrame(rows)
    st, _ = parse_station_table(prof, len(cands))
    county_name = {"09020": "金門縣"}.get(cfg["county"]) or cfg["label"][:3]
    out, unplaced = stations_to_villages(st, county_name, [c for c in st.columns if c not in ("town_name", "label")],
                                         cfg["boundary_year"], pop)
    return out, cands, unplaced


def place_codes(vt: pd.DataFrame, base: pd.DataFrame, cfg: dict,
                is_group: pd.Series) -> tuple[pd.Series, list[str]]:
    """Village code in the boundary release for each CEC village row, plus the
    names of villages that could only be placed at township level.

    MOI-coded elections use the code directly when the release has it; other
    villages (and all of 2012) are matched by county / township / village name.
    Cross-village stations only need their township prefix."""
    year = cfg["boundary_year"]
    real = set(boundary_villages(year)["code"])
    codes = pd.Series(index=vt.index, dtype=object)
    if cfg["codes"] == "moi":
        codes[:] = village_code(vt)
        todo = ~codes.isin(real) & ~is_group
    else:
        todo = ~is_group

    # Names from elbase: county row (dept 000, li 0000), township row (li 0000).
    b = base.drop_duplicates(["prv", "city", "dept", "li"])
    # The county row is area 00 (by-elections also have a 「第2選舉區」 row): it wins.
    county = {(r.prv, r.city): r.name
              for r in b[(b.dept == "000") & (b.li == "0000")].sort_values("area", ascending=False).itertuples()}
    town = {(r.prv, r.city, r.dept): r.name for r in b[(b.dept != "000") & (b.li == "0000")].itertuples()}
    vname = {(r.prv, r.city, r.dept, r.li): r.name for r in b[b.li != "0000"].itertuples()}
    names = pd.DataFrame({
        "county_name": [county[(r.prv, r.city)] for r in vt.itertuples()],
        "town_name": [town[(r.prv, r.city, r.dept)] for r in vt.itertuples()],
        "name": [vname.get((r.prv, r.city, r.dept, r.li), "") for r in vt.itertuples()],
    }, index=vt.index)
    if todo.any():
        codes[todo] = match_villages(names[todo], year)
    if is_group.any() and cfg["codes"] != "moi":
        tc = match_villages(names[is_group].assign(name="?"), year)
        codes[is_group] = [c[:8] + li for c, li in zip(tc, vt.loc[is_group, "li"])]
    rem = codes.map(is_remainder)
    unplaced = [f"{c}{t}{n}" for c, t, n in
                names.loc[rem, ["county_name", "town_name", "name"]].itertuples(index=False)]
    if unplaced:
        print(f"  {len(unplaced)} villages with no counterpart in boundaries {year}: {', '.join(unplaced)}")
    return codes, unplaced


def candidates(e: dict, cfg: dict, local: bool, kind: str | None = None) -> list[dict]:
    """Candidates (running mates folded in). Local elections number candidates
    per county, so their key is "<county>_<no>"; councillors per district,
    "<county>_<district>_<no>"; presidential ones just "<no>"."""
    cand, party = e["cand"], e["party"]
    party_name = dict(zip(party[0], party[1]))
    out, running = [], {}
    township = cfg.get("kind") == "township"
    for _, r in cand.iterrows():
        county = f"N{kind}" if is_national(cfg, kind) else r[0] + r[1]
        key = (f"{county}_{r[2]}_{int(r[5])}" if kind else f"{county}{r[3]}_{int(r[5])}" if township
               else f"{county}_{int(r[5])}" if local else str(int(r[5])))
        if str(r.get(15, "")).strip() == "Y":  # 2015 by-elections have no column 15
            running[key] = r[6]
            continue
        c = {"key": key, "no": int(r[5]), "name": r[6], "party": party_name.get(r[7], r[7]),
             "party_id": int(r[7]), "elected": str(r.get(14, "")).strip() in ("*", "!")}  # ! = 婦女保障名額
        if cfg.get("kind") == "partylist":
            c["list"] = True  # a party on the party-list ballot; seats set later
        if local:
            c["county"] = county
        if township:
            c["town"] = county + r[3]
        if kind:
            c["district"] = f"{county}_{r[2]}"
        if c["no"] in cfg.get("color_party", {}):
            c["color_party"] = cfg["color_party"][c["no"]]
        out.append(c)
    for c in out:
        c["running_mate"] = running.get(c["key"])
    return out


def build_part(d: str, cfg: dict, local: bool, pop: pd.DataFrame,
               kind: str | None = None) -> tuple[pd.DataFrame, list, list]:
    """Village table for one CEC folder: code, counts, c_<key>..., estimated.
    Checked against the folder's own totals (national row, each county's row
    for local elections, each district's row for councillors) before
    returning. Councillor tables keep the district ("area") column."""
    referendum = cfg.get("source") == "referendum"
    e = read_referendum(d) if referendum else read_election(d)
    prof, ctks, base = e["prof"], e["ctks"], e["base"]
    council = kind is not None
    cands = ref_candidates() if referendum else candidates(e, cfg, local, kind)
    vote_cols = [f"c_{c['key']}" for c in cands]

    # --- village-level rows (tbox 0, li != 0000) ---
    vp = prof[(prof["tbox"] == 0) & (prof["li"] != "0000")].copy()
    vc = ctks[(ctks["tbox"] == 0) & (ctks["li"] != "0000")].copy()
    for c in COUNT_COLS:
        vp[c] = vp[c].astype(int)
    vc["votes"] = vc["votes"].astype(int)
    no = vc["no"].astype(int).astype(str)
    township = cfg.get("kind") == "township"
    vc["col"] = (("c_" + vc["prv"] + vc["city"] + vc["dept"] + "_" + no) if township
                 else ("c_" + (f"N{kind}" if is_national(cfg, kind) else vc["prv"] + vc["city"]) + "_" + vc["area"] + "_" + no)
                 if council
                 else ("c_" + vc["prv"] + vc["city"] + "_" + no) if local else ("c_" + no))
    votes = vc.pivot_table(index=KEY[:5], columns="col", values="votes", aggfunc="sum").reset_index()
    votes.columns.name = None
    # Outer: 2016's indigenous files put a shared station's votes on its own
    # code but its counts on the member villages.
    vt = vp.merge(votes, on=KEY[:5], how="outer")
    for c in vote_cols:
        if c not in vt:
            vt[c] = 0
    vt[vote_cols] = vt[vote_cols].fillna(0).astype(int)
    vt[COUNT_COLS] = vt[COUNT_COLS].fillna(0).astype(int)
    # Presidential data repeats rows per electoral area; collapse to unique village keys.
    vt = vt.groupby(["prv", "city", "dept", "li"] + (["area"] if council else []),
                    as_index=False)[COUNT_COLS + vote_cols].sum()
    # Cross-village stations: letter codes since 2016, but 2012 (and 嘉義市's
    # indigenous stations in 2020) use ordinary codes with a name like "甲里、乙里".
    vname = base.drop_duplicates(["prv", "city", "dept", "li"]).set_index(["prv", "city", "dept", "li"])["name"]
    label = pd.Series(vname.reindex(pd.MultiIndex.from_frame(vt[["prv", "city", "dept", "li"]])).to_numpy(),
                      index=vt.index).fillna("")
    is_group = vt["li"].str.contains("[A-Za-z]") | label.str.contains("、") | label.str.contains("各里")
    if kind in ("p", "m"):
        # Where a township's votes and counts don't line up village by
        # village (see above), keep its indigenous ballots at township level.
        bad = vt[vote_cols].sum(axis=1) != vt["valid"]
        town = vt["prv"] + vt["city"] + vt["dept"]
        is_group |= town.isin(set(town[bad]))
    vt["code"], unplaced = place_codes(vt, base, cfg, is_group)
    # County codes in keys: 2012 numbers counties its own way (e.g. 01000),
    # so map them to the MOI codes the villages were matched to.
    cmap = {}
    if council and not is_national(cfg, kind):
        pc = vt["prv"] + vt["city"]
        cmap = {k: g.str[:5].mode().iloc[0] for k, g in vt["code"].groupby(pc)}
        cmap = {k: v for k, v in cmap.items() if k != v}
        if cmap:
            ren = {}
            for c in cands:
                if c["county"] in cmap:
                    new = cmap[c["county"]]
                    ren[f"c_{c['key']}"] = f"c_{new}{c['key'][5:]}"
                    c["key"], c["county"], c["district"] = new + c["key"][5:], new, new + c["district"][5:]
            vt = vt.rename(columns=ren)
            vote_cols = [ren.get(v, v) for v in vote_cols]
    tmap = {}
    if township:
        # CEC township codes -> the boundary release's (they match since 2014,
        # but go by where the villages were placed).
        pt = vt["prv"] + vt["city"] + vt["dept"]
        tmap = {k: g.str[:8].mode().iloc[0] for k, g in vt["code"].groupby(pt)}
        ren = {}
        for c in cands:
            new = tmap.get(c["town"], c["town"])
            if new != c["town"]:
                ren[f"c_{c['key']}"] = f"c_{new}{c['key'][8:]}"
                c["key"], c["town"] = new + c["key"][8:], new
            c["county"] = new[:5]
        vt = vt.rename(columns=ren)
        vote_cols = [ren.get(v, v) for v in vote_cols]

    plain = vt[~is_group].copy()
    plain["estimated"] = False
    groups = vt[is_group]

    # --- allocate cross-village stations ---
    alloc_rows = []
    gnames = base.drop_duplicates(["prv", "city", "dept", "li"])
    for _, g in groups.iterrows():
        if kind in ("p", "m"):
            # Indigenous ballots: a shared station often serves a whole
            # township's indigenous voters, who aren't spread like the
            # population, so keep them at township level ("<town>I00").
            row = {"code": f"{g.code[:8]}I00", "estimated": False, "area": g.area}
            row.update({c: int(g[c]) for c in COUNT_COLS + vote_cols})
            alloc_rows.append(row)
            continue
        label = gnames[(gnames.prv == g.prv) & (gnames.city == g.city) & (gnames.dept == g.dept)
                       & (gnames.li == g.li)]["name"].iloc[0]
        tp = pop[(pop.town == g.code[:8]) & ~pop.code.map(is_remainder)]
        if "各里" in label:
            # e.g. 嘉義市 "各里平地、山地原住民": one station for the indigenous
            # voters of every village in the district.
            m = tp
        else:
            members = label.split("、")
            got = [c for c in match_in_town(members, dict(zip(tp["name"], tp["code"]))) if c]
            if not got:
                # Villages merged away before the boundary release (2021: CEC
                # still lists 屏東市's old villages): keep at township level.
                print(f"  {g.code}: none of {members} exist any more; kept at township level")
                row = {"code": f"{g.code[:8]}R00", "estimated": False} | ({"area": g.area} if council else {})
                row.update({c: int(g[c]) for c in COUNT_COLS + vote_cols})
                alloc_rows.append(row)
                unplaced.append(label)
                continue
            if len(got) != len(members):
                print(f"  {g.code}: only {len(got)} of {members} found; allocating among them")
            m = tp[tp["code"].isin(got)]
        w = m["eligible"].to_numpy(dtype=float)
        parts = {c: largest_remainder(int(g[c]), w) for c in COUNT_COLS + vote_cols}
        for i, code in enumerate(m["code"]):
            row = {"code": code, "estimated": True} | ({"area": g.area} if council else {})
            row.update({c: int(v[i]) for c, v in parts.items()})
            alloc_rows.append(row)

    keys = ["code", "area"] if council else ["code"]
    cols = keys + COUNT_COLS + vote_cols
    alloc = pd.DataFrame(alloc_rows, columns=cols + ["estimated"])
    if len(groups):
        print(f"  {len(groups)} cross-village stations ({int(groups.voted.sum()):,} votes) "
              f"allocated to {alloc.code.nunique()} villages")
    out = pd.concat([plain[cols + ["estimated"]], alloc[cols + ["estimated"]]])
    out = out.groupby(keys, as_index=False).agg({**{c: "sum" for c in COUNT_COLS + vote_cols}, "estimated": "any"})

    # --- verify against the official totals ---
    if council and is_national(cfg, kind):
        # One nationwide district: check against the national row.
        nat = prof[(prof.prv == "00") & (prof.tbox == 0)].iloc[0]
        for c in COUNT_COLS:
            assert out[c].sum() == int(nat[c]), f"N{kind} {c}: {out[c].sum()} != {nat[c]}"
        nat_c = ctks[(ctks.prv == "00") & (ctks.tbox == 0)].drop_duplicates("no")
        assert len(nat_c) == len(cands), f"N{kind} candidates"
        for _, k in nat_c.iterrows():
            col = next(f"c_{c['key']}" for c in cands if c["no"] == int(k.no))
            assert out[col].sum() == int(k.votes), f"{col}: {out[col].sum()} != {k.votes}"
    elif council:
        # One row per district (area != 00, dept 000, li 0000, tbox 0).
        rows = prof[(prof.area != "00") & (prof.dept == "000") & (prof.li == "0000") & (prof.tbox == 0)]
        for _, r in rows.drop_duplicates(["prv", "city", "area"]).iterrows():
            county = cmap.get(r.prv + r.city, r.prv + r.city)
            sub = out[(out.code.str[:5] == county) & (out.area == r.area)]
            for c in COUNT_COLS:
                assert sub[c].sum() == int(r[c]), f"{county}_{r.area} {c}: {sub[c].sum()} != {r[c]}"
            ct = ctks[(ctks.prv == r.prv) & (ctks.city == r.city) & (ctks.area == r.area) & (ctks.dept == "000")
                      & (ctks.li == "0000") & (ctks.tbox == 0)].drop_duplicates("no")
            assert len(ct) == sum(c["district"] == f"{county}_{r.area}" for c in cands), f"{county}_{r.area} candidates"
            for _, k in ct.iterrows():
                col = f"c_{county}_{r.area}_{int(k.no)}"
                assert sub[col].sum() == int(k.votes), f"{col}: {sub[col].sum()} != {k.votes}"
    elif township:
        # One row per township (dept != 000, li 0000, tbox 0).
        rows = prof[(prof.prv != "00") & (prof.dept != "000") & (prof.li == "0000") & (prof.tbox == 0)]
        for _, r in rows.drop_duplicates(["prv", "city", "dept"]).iterrows():
            cec = r.prv + r.city + r.dept
            town = tmap.get(cec, cec)
            sub = out[out.code.str[:8] == town]
            for c in COUNT_COLS:
                assert sub[c].sum() == int(r[c]), f"{town} {c}: {sub[c].sum()} != {r[c]}"
            ct = ctks[(ctks.prv == r.prv) & (ctks.city == r.city) & (ctks.dept == r.dept)
                      & (ctks.li == "0000") & (ctks.tbox == 0)].drop_duplicates("no")
            assert len(ct) == sum(c["town"] == town for c in cands), f"{town} candidates"
            for _, k in ct.iterrows():
                col = f"c_{town}_{int(k.no)}"
                assert sub[col].sum() == int(k.votes), f"{col}: {sub[col].sum()} != {k.votes}"
    elif local:
        # One row per county (dept 000, li 0000, tbox 0); our county = code[:5].
        rows = prof[(prof.prv != "00") & (prof.dept == "000") & (prof.li == "0000") & (prof.tbox == 0)]
        for _, r in rows.drop_duplicates(["prv", "city"]).iterrows():
            county = r.prv + r.city
            sub = out[out.code.str[:5] == county]
            for c in COUNT_COLS:
                assert sub[c].sum() == int(r[c]), f"{county} {c}: {sub[c].sum()} != {r[c]}"
            ct = ctks[(ctks.prv == r.prv) & (ctks.city == r.city) & (ctks.dept == "000")
                      & (ctks.li == "0000") & (ctks.tbox == 0)].drop_duplicates("no")
            for _, k in ct.iterrows():
                col = f"c_{county}_{int(k.no)}"
                assert sub[col].sum() == int(k.votes), f"{col}: {sub[col].sum()} != {k.votes}"
    else:
        # The whole contest's row: national, or a by-election's district.
        top = ((prof.dept == "000") & (prof.li == "0000") if cfg.get("kind") == "byelection" else prof.prv == "00")
        topc = ((ctks.dept == "000") & (ctks.li == "0000") if cfg.get("kind") == "byelection" else ctks.prv == "00")
        nat = prof[top & (prof.tbox == 0)].iloc[0]
        for c in COUNT_COLS:
            assert out[c].sum() == int(nat[c]), f"{c}: {out[c].sum()} != {nat[c]}"
        nat_c = ctks[topc & (ctks.tbox == 0)].drop_duplicates("no")
        for _, r in nat_c.iterrows():
            assert out[f"c_{int(r.no)}"].sum() == int(r.votes), f"candidate {r.no} mismatch"
    return out, cands, unplaced


# Party names in the counting-site tables -> CEC party ids, from the party
# tables (elpaty) in the CEC database, so colours and grouping match the other
# elections. Some tables use short or older names; parties the database has
# never seen get ids from 9001 up, in order of appearance.
PARTY_TABLE_DIRS = ["2022-111年地方公職人員選舉/T1/prv", "2022-111年地方公職人員選舉/T1/city",
                    "2024總統立委/總統"]
PARTY_NAME_ALIASES = {"無": "無黨籍及未經政黨推薦", "台聯黨": "台灣團結聯盟", "台灣綠黨": "綠黨"}


def xls_party_ids() -> dict[str, int]:
    ids: dict[str, int] = {}
    for d in PARTY_TABLE_DIRS:
        p = read_cec_csv(d, "elpaty.csv")
        for pid, name in zip(p[0], p[1]):
            ids.setdefault(name.strip(), int(pid))
    for alias, name in PARTY_NAME_ALIASES.items():
        ids[alias] = ids[name]
    return ids


def read_cec_csv_any(election_dir: str, filename: str) -> pd.DataFrame:
    """A CSV outside voteData/ in the CEC zip (with a header row)."""
    import io
    import zipfile
    z = zipfile.ZipFile(RAW / "cec" / "votedata.zip")
    raw = z.read(f"votedata/votedata/{election_dir}/{filename}")
    return pd.read_csv(io.BytesIO(raw), dtype=str, encoding="utf-8-sig", keep_default_na=False)


def _num(v) -> int:
    return int(str(v).replace(",", "")) if str(v).strip() else 0


def _cand(county: str, district: str | None, no: int, name: str, party: str, party_ids: dict) -> dict:
    if party not in party_ids:
        party_ids[party] = 9001 + sum(v > 9000 for v in party_ids.values())
    c = {"key": f"{county}_{district}_{no}" if district else f"{county}_{no}", "no": no, "name": name,
         "party": "無黨籍" if party in ("無", "無黨籍及未經政黨推薦") else party, "party_id": party_ids[party],
         "county": county, "running_mate": None}
    if district:
        c["district"] = f"{county}_{district}"
    return c


def read_xls_sheet(s, county: str, district: str | None, party_ids: dict
                   ) -> tuple[list[dict], pd.DataFrame, pd.DataFrame]:
    """One sheet of a 縣表3-x table: candidates, station rows (town_name,
    label, counts, votes) and the township total rows."""
    assert s.cell_value(1, 0) == "行政區別" and s.cell_value(1, s.ncols - 8).startswith("A"), s.name
    ncand = s.ncols - 3 - 8
    cands = []
    for i in range(ncand):
        no, name, party = s.cell_value(2, 3 + i).split("\n")
        cands.append(_cand(county, district, int(no), name, party, party_ids))
    vote_cols = [f"c_{c['key']}" for c in cands]

    def counts(r: int) -> dict:
        v = [_num(s.cell_value(r, c)) for c in range(3, s.ncols - 1)]
        out = dict(zip(vote_cols, v[:ncand]))
        a, b, c, _d, _e, _f, g = v[ncand:]
        return out | {"valid": a, "invalid": b, "voted": c, "electors": g}

    stations, towns, town = [], [], None
    for r in range(3, s.nrows):
        c0, c1, c2 = (str(s.cell_value(r, c)).strip() for c in range(3))
        if c0:
            town = c0
            towns.append({"town_name": town} | counts(r))
        elif c2:
            stations.append({"town_name": town, "label": c1, "station": c2} | counts(r))
        elif c1:
            # A station serving several villages lists them over several rows.
            assert stations and stations[-1]["label"].endswith("、"), (s.name, r, c1)
            stations[-1]["label"] += c1
    return cands, pd.DataFrame(stations), pd.DataFrame(towns)


def stations_to_villages(st: pd.DataFrame, county_name: str, num: list[str], year: str,
                         pop: pd.DataFrame, groups_at_town: bool = False) -> tuple[pd.DataFrame, list[str]]:
    """Per-station rows -> per-village rows (code, num..., estimated), with
    multi-village stations split by voting-age population. With
    groups_at_town (indigenous districts, whose stations often serve many
    villages and whose voters aren't spread like the population), those
    stations stay at township level instead, as "<town>I00"."""
    st = st.assign(label=st["label"].str.rstrip("、"))
    is_group = st["label"].str.contains("、") | st["label"].str.contains("各[村里]")
    plain = st[~is_group].groupby(["town_name", "label"], as_index=False)[num].sum()
    names = plain.rename(columns={"label": "name"}).assign(county_name=county_name)
    plain["code"] = match_villages(names[["county_name", "town_name", "name"]], year).to_numpy()
    rem = plain["code"].map(is_remainder)
    unplaced = [f"{county_name}{t}{n}" for t, n in plain.loc[rem, ["town_name", "label"]].itertuples(index=False)]
    plain["estimated"] = False

    rows = []
    for _, g in st[is_group].iterrows():
        tcode = match_villages(pd.DataFrame({"county_name": [county_name], "town_name": [g.town_name],
                                             "name": ["?"]}), year).iloc[0][:8]
        if groups_at_town:
            rows.append({"code": f"{tcode}I00", "estimated": False} | {c: int(g[c]) for c in num})
            continue
        tp = pop[(pop.town == tcode) & ~pop.code.map(is_remainder)]
        if re.search("各[村里]", g.label):
            m = tp
        else:
            members = g.label.split("、")
            got = [c for c in match_in_town(members, dict(zip(tp["name"], tp["code"]))) if c]
            if not got:
                raise RuntimeError(f"{county_name}{g.town_name} {g.label}: no member found")
            if len(got) != len(members):
                print(f"  {county_name}{g.town_name} {g.label}: only {len(got)} found")
            m = tp[tp["code"].isin(got)]
        w = m["eligible"].to_numpy(dtype=float)
        split = {c: largest_remainder(int(g[c]), w) for c in num}
        for i, code in enumerate(m["code"]):
            rows.append({"code": code, "estimated": True} | {c: int(v[i]) for c, v in split.items()})
    alloc = pd.DataFrame(rows, columns=["code"] + num + ["estimated"])
    if len(rows):
        print(f"  {county_name}: {int(is_group.sum())} cross-village stations allocated to "
              f"{alloc.code.nunique()} villages")
    out = pd.concat([plain[["code"] + num + ["estimated"]], alloc])
    out = out.groupby("code", as_index=False).agg({**{c: "sum" for c in num}, "estimated": "any"})
    for c in num:
        assert out[c].sum() == st[c].sum(), f"{county_name} {c}"
    return out, unplaced


def build_xls(cfg: dict, pop: pd.DataFrame) -> tuple[pd.DataFrame, list, list]:
    """Village table from the counting site's per-station tables (one file
    per county; for councillors one sheet per district), checked against each
    township's total row. Councillor rows keep their district ("area") and
    kind; elected marks come from the district pages."""
    import xlrd
    year = cfg["boundary_year"]
    council = cfg.get("kind") == "council"
    districts = (json.loads((RAW / "cec" / cfg["districts_json"]).read_text(encoding="utf-8"))
                 if council else {})
    kinds = {"ordinary": "o", "plains": "p", "mountain": "m"}
    parts, cands_all, unplaced, party_ids = [], [], [], xls_party_ids()
    for path in sorted((RAW / "cec" / cfg["xls_dir"]).glob(f"{cfg['xls_table']}-*.xls")):
        m = re.match(re.escape(cfg["xls_table"]) + r"-(\d{5})\((.+?)\)", path.name)
        county, county_name = m.group(1), m.group(2)
        for s in xlrd.open_workbook(str(path)).sheets():
            area = f"{int(re.match(r'第(\d+)選舉區', s.name).group(1)):02d}" if council else None
            cands, st, towns = read_xls_sheet(s, county, area, party_ids)
            township = cfg.get("kind") == "township"
            vote_cols = [f"c_{c['key']}" for c in cands]
            num = COUNT_COLS + vote_cols
            # Township totals = sum of their stations.
            chk = st.groupby("town_name")[num].sum()
            tt = towns.set_index("town_name")[num]
            assert chk.reindex(tt.index).equals(tt), f"{county_name} {s.name}: stations != township totals"
            tot = tt[vote_cols].sum()
            if council:
                d = districts[f"{county}_{area}"]
                marks = {c["no"]: c for c in d["candidates"]}
                for c in cands:
                    page = marks[c["no"]]
                    # Names on the page can be written differently (「呂佶娜」 vs
                    # 「呂佶娜 Aniu‧Wuhsin」, 黄/黃), so match by number and votes.
                    assert page["votes"] == tot[f"c_{c['key']}"], (county, area, c["name"])
                    c["elected"] = page["mark"] in ("◎", "●")
            else:
                # Winner by votes (the mayor tables carry no elected mark).
                for c in cands:
                    c["elected"] = bool(tot[f"c_{c['key']}"] == tot.max())
            out, u = stations_to_villages(st, county_name, num, year, pop,
                                          groups_at_town=council and d["kind"] != "ordinary")
            unplaced += u
            if township:
                # Key candidates by the township's code: 「<town>_<no>」.
                town = out["code"].str[:8].mode().iloc[0]
                assert (out["code"].str[:8] == town).all(), f"{county_name} {s.name}: several townships"
                ren = {}
                for c in cands:
                    ren[f"c_{c['key']}"] = f"c_{town}_{c['no']}"
                    c["key"], c["town"] = f"{town}_{c['no']}", town
                out = out.rename(columns=ren)
            if council:
                out = out.assign(area=area, kind=kinds[d["kind"]])
            parts.append(out)
            cands_all += cands
    seen = {(c["party"], c["party_id"]) for c in cands_all}
    print(f"  {len(parts)} tables; parties: " + ", ".join(f"{k}={v}" for k, v in sorted(seen, key=lambda x: x[1])))
    return pd.concat(parts, ignore_index=True), cands_all, unplaced


def build_station_csv(src: dict, cfg: dict, pop: pd.DataFrame) -> tuple[pd.DataFrame, list, list]:
    """A per-station CSV kept apart in the CEC zip (2022 嘉義市長重行選舉:
    cand.csv + prof.csv with 行政區別, 村里別, 投開票所別, 號次1..N, A..H)."""
    county, county_name = src["county"], src["county_name"]
    cand = read_cec_csv_any(src["dir"], "cand.csv")
    prof = read_cec_csv_any(src["dir"], "prof.csv")
    party_ids = xls_party_ids()
    cands = [_cand(county, None, int(r[0]), r[1], r[2], party_ids) for r in cand.itertuples(index=False)]
    vote_cols = [f"c_{c['key']}" for c in cands]
    n = len(cands)
    v = prof.iloc[:, 3:3 + n + 7].apply(lambda c: c.str.replace(",", "").astype(int))
    st = pd.DataFrame({"town_name": prof.iloc[:, 0], "label": prof.iloc[:, 1]})
    for i, c in enumerate(vote_cols):
        st[c] = v.iloc[:, i]
    st["valid"], st["invalid"], st["voted"], st["electors"] = v.iloc[:, n], v.iloc[:, n + 1], v.iloc[:, n + 2], v.iloc[:, n + 6]
    assert (st[vote_cols].sum(axis=1) == st["valid"]).all() and (st.valid + st.invalid == st.voted).all()
    tot = st[vote_cols].sum()
    for c in cands:
        c["elected"] = bool(tot[f"c_{c['key']}"] == tot.max())
    out, unplaced = stations_to_villages(st, county_name, COUNT_COLS + vote_cols, cfg["boundary_year"], pop)
    return out, cands, unplaced


KIND_LABEL = {"o": "", "p": "（平地原住民）", "m": "（山地原住民）"}
VALID_KIND_COLS = ["valid_o", "valid_p", "valid_m"]
# Legislators' indigenous districts and party list cover the whole country:
# their "county" in keys is "N" + kind (Np, Nm, Nl).
NATIONAL_KINDS = {"legislator": ("p", "m", "l")}
NATIONAL_LABEL = {"p": "平地原住民", "m": "山地原住民", "l": "不分區政黨"}


def is_national(cfg: dict, kind: str | None) -> bool:
    return kind in NATIONAL_KINDS.get(cfg.get("kind", ""), ())


def council_tables(df: pd.DataFrame, cands: list[dict], vote_cols: list[str],
                   slug: str, cfg: dict) -> tuple[pd.DataFrame, list[dict], list[str]]:
    """Councillor rows are per village and district: write the district
    totals (processed/{slug}_district.parquet), and return one row per village
    (all its ballots summed, plus valid ballots by district kind) and the
    district list for the meta file. An indigenous voter votes only in an
    indigenous district, so a village's ballots don't overlap.

    Legislators: every voter also gets a party-list ballot, so a village's
    electors / ballots are the party-list ones; nationwide districts are
    keyed "N<kind>"."""
    national = list(NATIONAL_KINDS.get(cfg.get("kind", ""), ()))
    df = df.assign(county=df["code"].str[:5].where(~df["kind"].isin(national), "N" + df["kind"]))
    dist = df.groupby(["county", "area", "kind"], as_index=False)[COUNT_COLS + vote_cols].sum()
    dist["id"] = "D" + dist["county"] + "_" + dist["area"]
    assert dist["id"].is_unique, "a district number used by two kinds"
    dist.to_parquet(PROCESSED / f"{slug}_district.parquet", index=False)

    kinds = [k for k in "opml" if (df["kind"] == k).any()]
    valid_cols = [f"valid_{k}" for k in kinds]
    for k in kinds:
        df[f"valid_{k}"] = df["valid"].where(df["kind"] == k, 0)
    if "l" in kinds:
        df.loc[df["kind"] != "l", COUNT_COLS] = 0
    out = df.groupby("code", as_index=False).agg(
        {**{c: "sum" for c in COUNT_COLS + valid_cols + vote_cols}, "estimated": "any"})

    # Townships of each district; a township split between two districts of
    # the same kind (新竹市 東區, 北區) lists its villages instead.
    df["town"] = df["code"].str[:8]
    real = df[~df["code"].map(is_remainder) & ~df["code"].str.endswith("I00")]
    shared = real.groupby(["town", "kind"])["area"].nunique()
    shared = {t for (t, k), n in shared.items() if n > 1}
    seats = {}
    for c in cands:
        seats[c["district"]] = seats.get(c["district"], 0) + c.get("seats", int(c["elected"]))
    districts = []
    for r in dist.itertuples(index=False):
        rows = df[(df.county == r.county) & (df.area == r.area)]
        towns = sorted(set(rows["town"]))
        label = NATIONAL_LABEL[r.kind] if r.kind in national else f"第{int(r.area)}選舉區{KIND_LABEL[r.kind]}"
        d = {"key": f"{r.county}_{r.area}", "county": r.county, "no": int(r.area), "kind": r.kind,
             "label": label, "seats": seats.get(f"{r.county}_{r.area}", 0),
             "towns": [t for t in towns if t not in shared]}
        split = sorted(set(real.loc[(real.county == r.county) & (real.area == r.area) & real.town.isin(shared), "code"]))
        if split:
            d["villages"] = split
        districts.append(d)
    n_seats = sum(d["seats"] for d in districts)
    print(f"  {len(districts)} districts ({sum(d['kind'] == 'o' for d in districts)} ordinary), {n_seats} seats"
          + (f"; split townships: {len(shared)}" if shared else ""))
    return out, districts, valid_cols


def list_seats(cands: list[dict], totals: pd.Series, cfg: dict) -> None:
    """Party-list seats: parties with at least 5% of the party vote share
    cfg["list_seats"] by largest remainder (Hare). Checked against CEC's own
    allocation (elretks) where the database has it."""
    lst = [c for c in cands if c.get("list")]
    votes = {c["key"]: int(totals[f"c_{c['key']}"]) for c in lst}
    total = sum(votes.values())
    ok = {k: v for k, v in votes.items() if v >= 0.05 * total}
    keys = list(ok)
    parts = largest_remainder(cfg["list_seats"], np.array([ok[k] for k in keys], dtype=float))
    seats = dict(zip(keys, parts))
    for c in lst:
        c["seats"] = int(seats.get(c["key"], 0))
        c["elected"] = c["seats"] > 0
    try:
        official = read_cec_csv(cfg["dir"], "elretks.csv")
    except KeyError:
        try:
            official = read_cec_csv(cfg["dir"], "elretks_T4.csv")
        except KeyError:
            official = None
    if official is not None:
        off = {int(r[0].strip().strip("'")): int(r[4]) for r in official.itertuples(index=False)}
        mine = {c["party_id"]: c["seats"] for c in lst}
        assert all(off.get(pid, 0) == n for pid, n in mine.items()), (off, mine)
    print("  party list: " + ", ".join(f"{c['name']} {c['seats']}" for c in lst if c["seats"])
          + (" (matches CEC)" if official is not None else " (computed; CEC has no allocation table)"))


def build(slug: str, cfg: dict) -> None:
    print(f"{slug}:")
    local = cfg.get("kind") in ("local", "council", "legislator", "township")
    pop = pd.read_parquet(PROCESSED / f"population_{cfg['population_month']}.parquet")
    age_cols = [f"{s}_{a:03d}" for s in "mf" for a in range(cfg["voting_age"], 101)]
    pop["eligible"] = pop[age_cols].sum(axis=1)
    pop["town"] = pop["code"].str[:8]

    council = cfg.get("kind") in ("council", "legislator")
    parts, cands, unplaced = [], [], []
    if cfg.get("source") == "xls":
        o, cands, unplaced = build_xls(cfg, pop)
        parts.append(o)
    elif cfg.get("source") == "ref_xls":
        o, cands, unplaced = build_ref_xls(cfg, pop)
        parts.append(o)
    elif cfg.get("source") == "stations":
        o, cands, unplaced = build_stations(cfg, pop, slug)
        parts.append(o)
    elif cfg.get("source") == "bye_csv":
        o, cands, unplaced = build_bye_csv(cfg, pop)
        parts.append(o)
    elif council:
        for kind, dirs in cfg["dirs"].items():
            for d in dirs:
                o, c, u = build_part(d, cfg, local, pop, kind)
                parts.append(o.assign(kind=kind))
                cands += c
                unplaced += u
    else:
        for d in cfg.get("dirs") or [cfg["dir"]]:
            o, c, u = build_part(d, cfg, local, pop)
            parts.append(o)
            cands += c
            unplaced += u
    for src in cfg.get("station_csv", []):
        o, c, u = build_station_csv(src, cfg, pop)
        parts.append(o)
        cands += c
        unplaced += u
    cands.sort(key=lambda c: (c.get("county", ""), c.get("town", ""), c.get("district", ""), c["no"]))
    vote_cols = [f"c_{c['key']}" for c in cands]
    out = pd.concat(parts, ignore_index=True)
    out[vote_cols] = out[vote_cols].fillna(0).astype(int)
    # Ballot numbers left blank (2026 金門縣金湖鎮 no. 2: no name, no votes).
    blank = [c for c in cands if not c["name"].strip() and out[f"c_{c['key']}"].sum() == 0]
    if blank:
        print(f"  dropped blank ballot numbers: {[c['key'] for c in blank]}")
        cands = [c for c in cands if c not in blank]
        vote_cols = [f"c_{c['key']}" for c in cands]
    extra = []
    if council:
        if "list_seats" in cfg:
            list_seats(cands, out[vote_cols].sum(), cfg)
        out, districts, extra = council_tables(out, cands, vote_cols, slug, cfg)
        cfg = cfg | {"districts": districts}
    else:
        assert out["code"].is_unique, "a village appears in two folders"
        if "list_seats" in cfg:
            list_seats(cands, out[vote_cols].sum(), cfg)
    out = out[["code"] + COUNT_COLS + extra + vote_cols + ["estimated"]]
    if cfg.get("kind") in ("byelection", "recall"):
        cfg = cfg | {"county": out["code"].str[:5].mode().iloc[0]}
    if cfg.get("kind") == "byelection" and not any(c["elected"] for c in cands):
        # Station tables carry no elected mark: the most votes wins.
        tot = out[vote_cols].sum()
        cands[int(np.argmax(tot.to_numpy()))]["elected"] = True
    if cfg.get("kind") == "recall" and cfg["rule"] == "old":
        agree, valid, voted, electors = (int(out[c].sum()) for c in ("c_1", "valid", "voted", "electors"))
        threshold = -(-electors // 2)  # turnout needed
        passed = voted >= threshold and agree * 2 > valid
        cands[0]["elected"] = passed
        cfg = cfg | {"threshold": threshold, "passed": passed}
        print(f"  同意 {agree:,} / 有效 {valid:,} / 投票 {voted:,} / 門檻(投票數) {threshold:,} -> {'通過' if passed else '否決'}")
    if cfg.get("kind") == "recall" and cfg["rule"] != "old" or cfg.get("kind") == "referendum":
        # Passes if 同意 > 不同意 and 同意 reaches a quarter of the electorate
        # (the 2022 amendment: more than half of it).
        agree, against, electors = int(out["c_1"].sum()), int(out["c_2"].sum()), int(out["electors"].sum())
        threshold = electors // 2 + 1 if cfg["rule"] == "half" else -(-electors // 4)
        passed = agree > against and agree >= threshold
        cands[0]["elected"] = passed
        cfg = cfg | {"threshold": threshold, "passed": passed}
        print(f"  同意 {agree:,} / 不同意 {against:,} / 門檻 {threshold:,} -> {'通過' if passed else '不通過'}")
    if cfg.get("kind") == "recall":
        assert cfg["passed"] == (cfg["db_result"] == "Y"), f"{slug}: result differs from the CEC database"

    real = set(boundary_villages(cfg["boundary_year"])["code"])
    # <town>R00: villages merged away since; <town>I00: indigenous stations kept at township level.
    assert all(c in real or is_remainder(c) or c.endswith("I00") for c in out["code"]), "codes outside the boundary release"
    rem = out["code"].map(is_remainder)
    no_results = real - set(out["code"])

    out.to_parquet(PROCESSED / f"{slug}_village.parquet", index=False)
    for c in cands:
        c["name"] = fix_candidate_name(c["name"])
        c["running_mate"] = fix_candidate_name(c.get("running_mate"))
    meta = {k: v for k, v in cfg.items() if k not in ("dir", "dirs", "codes", "color_party", "source", "xls_dir", "xls_table",
                                                  "districts_json", "station_csv", "list_seats", "xls_dir", "check",
                                                  "source", "bye_dir", "theme_id", "pick", "db_result",
                                                  "county_name")} | {
        "slug": slug, "kind": cfg.get("kind", "national"), "candidates": cands,
        # Villages whose results could only be placed at township level.
        "unplaced": {"villages": len(unplaced), "voted": int(out.loc[rem, "voted"].sum()),
                     "names": unplaced},
    }
    (PROCESSED / f"{slug}_meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"  {(~rem).sum()} villages, {out.estimated.sum()} estimated, "
          f"{len(unplaced)} unplaced ({out.loc[rem, 'voted'].sum():,} votes), "
          f"{len(no_results)} boundary villages without results; "
          f"{'county' if local else 'national'} totals verified "
          f"(voted {out.voted.sum():,} / electors {out.electors.sum():,})")


def main() -> None:
    for slug in sys.argv[1:] or ELECTIONS:
        build(slug, ELECTIONS[slug])


if __name__ == "__main__":
    main()
