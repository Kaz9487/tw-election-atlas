"""Data for the article on the 2026 council elections: where the KMT and the
TPP both nominated (藍白合), did the KMT give its seats or votes away?

Reads the council results built by 03_build_election.py (2022 and 2026) and
the 2026 district membership written by 05_export_web.py, and writes
  web/public/data/articles/2026-bluewhite.json

What it computes:
  * Districts: every 2026 ordinary council district, whether the KMT and the
    TPP both ran there, and whether its boundaries are the same as in 2022
    (only those can be compared). For those, votes / nominees / winners per
    camp (K KMT, D DPP, T TPP, O everyone else) in both years.
  * Thresholds and incumbents: the last winner's votes in 2022 and 2026, and
    how KMT incumbents who lost fared against it (own votes held / fell but
    above the old bar / fell below it), with their 2014 and 2018 votes.
  * Counterfactuals: KMT seats if the TPP (or the DPP, or both) had kept its
    2022 share of the valid vote, scaling that camp's 2026 candidates.
  * Villages: within a district, when the TPP's share of the electorate rose
    more in one village than another, which other share fell? Weighted
    slopes on district-demeaned changes.
  * Control districts split into those the TPP never contested and those it
    left after 2022: KMT growth, the same KMT candidates' growth, where the
    TPP's former votes went, and KMT seats had the TPP not run.
  * Mayors: how the TPP's council voters voted for the KMT's (or the joint)
    mayoral candidate, estimated from villages two ways.
  * Successors: correlation of village vote shares between a councillor who
    left and a 2026 newcomer in the same district.
  * Causes: the KMT's seat losses, one by one, with the news reports behind
    each (curated by hand; checked against the computed losses).

Usage: python scripts/06_article_bluewhite.py
"""

from __future__ import annotations

import collections
import json

import numpy as np
import pandas as pd

from common import PROCESSED, WEB_DATA

OUT = WEB_DATA / "articles" / "2026-bluewhite.json"
CAMP = {1: "K", 16: "D", 350: "T"}
CAMPS = "KDTO"


def camp(pid: int) -> str:
    return CAMP.get(pid, "O")


COUNTY = {k: v[0] for k, v in json.loads((WEB_DATA / "areas" / "115.json").read_text(encoding="utf-8")).items()
          if v[1] == "county"}


def label(key: str) -> str:
    return f"{COUNTY[key[:5]]}第{int(key[6:8])}"


def load(year: str) -> dict:
    meta = json.loads((PROCESSED / f"{year}-council_meta.json").read_text(encoding="utf-8"))
    d = pd.read_parquet(PROCESSED / f"{year}-council_district.parquet")
    cands = []
    for c in meta["candidates"]:
        col = f"c_{c['key']}"
        cands.append({"key": c["key"], "name": c["name"], "district": c["district"], "pid": c["party_id"],
                      "party": c["party"], "won": bool(c["elected"]),
                      "votes": int(d[col].sum()) if col in d.columns else 0})
    by = collections.defaultdict(list)
    for c in cands:
        by[c["district"]].append(c)
    turnout = {}
    for r in d[d["kind"] == "o"].itertuples():
        k = f"{r.county}_{r.area}"
        turnout[k] = (int(r.electors), int(r.voted), int(r.valid))
        assert sum(c["votes"] for c in by[k]) == r.valid, (year, k)
    return {"districts": {x["key"]: x for x in meta["districts"]}, "cands": by, "turnout": turnout,
            "village": pd.read_parquet(PROCESSED / f"{year}-council_village.parquet").set_index("code"),
            "provisional": meta.get("provisional")}


Y22, Y26 = load("2022"), load("2026")


def comparable(k: str) -> bool:
    a, b = Y22["districts"].get(k), Y26["districts"].get(k)
    return (bool(a and b) and a["kind"] == b["kind"] == "o" and sorted(a["towns"]) == sorted(b["towns"])
            and sorted(a.get("villages") or []) == sorted(b.get("villages") or []))


def blocs(cs: list[dict]) -> dict:
    out = {p: {"votes": 0, "n": 0, "won": 0} for p in CAMPS}
    for c in cs:
        b = out[camp(c["pid"])]
        b["votes"] += c["votes"]
        b["n"] += 1
        b["won"] += c["won"]
    return out


def kmt_seats(cs: list[dict], seats: int) -> int:
    return sum(camp(c["pid"]) == "K" for c in sorted(cs, key=lambda c: -c["v"])[:seats])


def counterfactual(c22: list[dict], c26: list[dict], seats: int) -> dict:
    """KMT seats if the given camps had kept their 2022 share of the valid vote."""
    v22, v26 = sum(c["votes"] for c in c22), sum(c["votes"] for c in c26)
    s22, s26 = collections.Counter(), collections.Counter()
    for c in c22:
        s22[camp(c["pid"])] += c["votes"] / v22
    for c in c26:
        s26[camp(c["pid"])] += c["votes"] / v26

    def seats_if(parties: set[str]) -> int:
        cs = []
        for c in c26:
            p, f = camp(c["pid"]), 1.0
            if p in parties:
                f = s22[p] / s26[p] if s26[p] else 0
            cs.append(c | {"v": c["votes"] * f})
        return kmt_seats(cs, seats)

    real = kmt_seats([c | {"v": c["votes"]} for c in c26], seats)
    return {"T": seats_if({"T"}) - real, "D": seats_if({"D"}) - real, "TD": seats_if({"T", "D"}) - real}


# --- Districts ------------------------------------------------------------------
districts = []
for k, d26 in sorted(Y26["districts"].items()):
    if d26["kind"] != "o":
        continue
    c26 = Y26["cands"][k]
    has = {camp(c["pid"]) for c in c26}
    row = {"key": k, "label": label(k), "county": k[:5], "seats": d26["seats"],
           "kmt": "K" in has, "tpp": "T" in has, "comparable": comparable(k),
           "b26": blocs(c26), "turnout26": Y26["turnout"][k]}
    if row["comparable"]:
        c22 = Y22["cands"][k]
        row |= {"seats22": Y22["districts"][k]["seats"], "b22": blocs(c22), "turnout22": Y22["turnout"][k]}
        if row["kmt"]:
            row["cf"] = counterfactual(c22, c26, d26["seats"])
    if row["kmt"] and row["tpp"]:
        row["cands"] = [{"name": c["name"], "camp": camp(c["pid"]), "party": c["party"], "votes": c["votes"],
                         "won": c["won"]} for c in sorted(c26, key=lambda c: -c["votes"])]
    districts.append(row)

by_key = {r["key"]: r for r in districts}
studied = [r for r in districts if r["comparable"] and r["kmt"]]       # 2026 KMT nominee, same boundaries
overlap = [r for r in studied if r["tpp"]]
control = [r for r in studied if not r["tpp"]]


def totals(rows: list[dict]) -> dict:
    out = {}
    for y in ("22", "26"):
        t = {p: {f: sum(r[f"b{y}"][p][f] for r in rows) for f in ("votes", "n", "won")} for p in CAMPS}
        el, vo, va = (sum(r[f"turnout{y}"][i] for r in rows) for i in range(3))
        out[y] = {"camps": t, "electors": el, "voted": vo, "valid": va}
    return out


# --- Thresholds and incumbents ------------------------------------------------------
# The last winner's votes is the bar to clear. Did it rise more where the TPP
# ran, and did the KMT's incumbents lose because their own votes fell, or
# because the bar went up?
def threshold(cs: list[dict]) -> int:
    return min(c["votes"] for c in cs if c["won"])


def history(year: str) -> dict[tuple[str, str], int]:
    """(name, county) -> votes, for one earlier council election."""
    meta = json.loads((PROCESSED / f"{year}-council_meta.json").read_text(encoding="utf-8"))
    d = pd.read_parquet(PROCESSED / f"{year}-council_district.parquet")
    out = {}
    for c in meta["candidates"]:
        col = f"c_{c['key']}"
        if col in d.columns:
            out[(c["name"], c["district"][:5])] = (int(d[col].sum()), c["party"])
    return out


HIST = {y: history(y) for y in ("2014", "2018")}


def incumbents(rows: list[dict]) -> dict:
    """2026 KMT nominees who won the same district in 2022, and how they fared."""
    out, thr = [], []
    for r in rows:
        k = r["key"]
        c22, c26 = Y22["cands"][k], Y26["cands"][k]
        t22, t26 = threshold(c22), threshold(c26)
        thr.append(t26 / t22 - 1)
        won22 = {c["name"]: c for c in c22 if c["won"]}
        for c in c26:
            if c["pid"] != 1 or c["name"] not in won22:
                continue
            a = won22[c["name"]]
            rec = {"district": k, "label": r["label"], "name": c["name"], "v22": a["votes"], "v26": c["votes"],
                   "party22": a["party"], "won": c["won"], "t22": t22, "t26": t26}
            if not c["won"]:
                rec["kind"] = ("held" if c["votes"] >= a["votes"] * 0.95
                               else "above" if c["votes"] >= t22 else "below")
                rec["hist"] = [HIST[y].get((c["name"], k[:5]), (None, None))[0] for y in ("2014", "2018")]
                rec["beaten_by"] = [{"name": x["name"], "camp": camp(x["pid"]), "votes": x["votes"], "new": x["name"] not in won22}
                                    for x in c26 if x["won"] and x["name"] not in won22]
            out.append(rec)
    ch = [x["v26"] / x["v22"] - 1 for x in out]
    return {"threshold": round(float(np.median(thr)), 4), "own": round(float(np.median(ch)), 4),
            "n": len(out), "lost": [x for x in out if not x["won"]],
            "kinds": dict(collections.Counter(x["kind"] for x in out if not x["won"]))}


INC = {"overlap": incumbents(overlap), "control": incumbents(control)}

# --- 2024 party list on the same ground (TPP's national vote, for context) --------
members = pd.read_csv(PROCESSED / "2026-council_district_members.csv", dtype=str)
v2d = dict(zip(members["id"], members["district"].str[1:]))
pl = pd.read_parquet(PROCESSED / "2024-partylist_village.parquet")
plm = json.loads((PROCESSED / "2024-partylist_meta.json").read_text(encoding="utf-8"))
tcol = next(f"c_{c['key']}" for c in plm["candidates"] if c["party_id"] == 350)
pl24 = pl.groupby(pl["code"].map(v2d))[tcol].sum()
for r in overlap:
    r["tpp_partylist24"] = int(pl24.get(r["key"], 0))


# --- Villages ---------------------------------------------------------------------
def village_shares(y: dict, keys: set[str]) -> dict[str, dict]:
    cols = collections.defaultdict(list)
    for k in keys:
        for c in y["cands"][k]:
            cols[(k, camp(c["pid"]))].append(f"c_{c['key']}")
    v = y["village"]
    out = {}
    for code in v.index:
        k = v2d.get(code)
        if k not in keys:
            continue
        r = v.loc[code]
        e = r["electors"]
        if not e:
            continue
        s = {p: sum(r[c] for c in cols.get((k, p), [])) / e for p in CAMPS}
        s["N"] = 1 - r["voted"] / e
        out[code] = s | {"e": int(e), "k": k}
    return out


keys = {r["key"] for r in overlap}
s22, s26 = village_shares(Y22, keys), village_shares(Y26, keys)
vrows = []
for code in sorted(set(s22) & set(s26)):
    a, b = s22[code], s26[code]
    if a["k"] != b["k"]:
        continue
    vrows.append({"code": code, "k": b["k"], "e": b["e"], **{f"d{p}": b[p] - a[p] for p in CAMPS + "N"}})
vdf = pd.DataFrame(vrows)
dm = vdf.copy()
for p in CAMPS + "N":
    dm[f"d{p}"] -= dm.groupby("k")[f"d{p}"].transform("mean")


def slopes(g: pd.DataFrame) -> dict:
    w, x = g["e"].to_numpy(float), g["dT"].to_numpy()
    den = (w * x * x).sum()
    return {p: round(float((w * x * g[f"d{p}"].to_numpy()).sum() / den), 3) for p in "KDON"}


overall = slopes(dm)
for k, g in dm.groupby("k"):
    by_key[k]["slopes"] = slopes(g) | {"villages": len(g)}
# For the chart: the fifth of villages where the TPP grew most (relative to
# their district) against the fifth where it grew least. Electors-weighted
# means of every side's change, in points of the electorate.
dm["q"] = pd.qcut(dm["dT"].rank(method="first"), 5, labels=False)


def wmean(g: pd.DataFrame) -> dict:
    w = g["e"].to_numpy(float)
    return {p: float((w * g[f"d{p}"]).sum() / w.sum()) * 100 for p in "TKDON"}


hi_q, lo_q = wmean(dm[dm["q"] == 4]), wmean(dm[dm["q"] == 0])
contrast = {p: round(hi_q[p] - lo_q[p], 2) for p in "TKDON"} | {"villages": int((dm["q"] == 4).sum())}
villages = {r.code: [r.k, *(round(getattr(r, f"d{p}") * 100, 2) for p in "KDTON"), r.e]
            for r in vdf.itertuples()}


# --- The control districts, split: did the TPP never run there, or leave? ----------
# The control group's KMT growth mixes districts the TPP never contested with
# districts it contested in 2022 and left in 2026. Compare like with like:
# the same KMT candidates in both years, and KMT growth without 2022 non-KMT
# candidates who ran for the KMT in 2026.
SIX = {"63000", "64000", "65000", "66000", "67000", "68000"}
GROUPS = {"overlap": overlap,
          "never": [r for r in control if r["b22"]["T"]["votes"] == 0],
          "left": [r for r in control if r["b22"]["T"]["votes"] > 0]}


def group_stats(rows: list[dict]) -> tuple[dict, list[dict]]:
    sw_in = rep22 = rep26 = 0
    reps = []
    for r in rows:
        k = r["key"]
        k22 = {c["name"]: c for c in Y22["cands"][k] if c["pid"] == 1}
        k26 = {c["name"]: c for c in Y26["cands"][k] if c["pid"] == 1}
        o22 = {c["name"] for c in Y22["cands"][k] if c["pid"] != 1}
        sw_in += sum(c["votes"] for n, c in k26.items() if n in o22)
        for n, c in k22.items():
            if n in k26:
                rep22 += c["votes"]
                rep26 += k26[n]["votes"]
                reps.append({"county": k[:5], "g": k26[n]["votes"] / c["votes"] - 1, "w": c["votes"]})
    s = lambda f: sum(f(r) for r in rows)  # noqa: E731
    k22, k26 = s(lambda r: r["b22"]["K"]["votes"]), s(lambda r: r["b26"]["K"]["votes"])
    turn = lambda y: s(lambda r: r[f"turnout{y}"][1]) / s(lambda r: r[f"turnout{y}"][0])  # noqa: E731
    return {
        "n": len(rows), "six": round(s(lambda r: r["turnout26"][0] * (r["county"] in SIX)) / s(lambda r: r["turnout26"][0]), 3),
        "k22": k22, "k26": k26, "switch_in": sw_in, "t22": s(lambda r: r["b22"]["T"]["votes"]),
        "same": round(rep26 / rep22 - 1, 4),
        "nominees": [s(lambda r: r["b22"]["K"]["n"]), s(lambda r: r["b26"]["K"]["n"])],
        "won": [s(lambda r: r["b22"]["K"]["won"]), s(lambda r: r["b26"]["K"]["won"])],
        "dpp": round(s(lambda r: r["b26"]["D"]["votes"]) / s(lambda r: r["b22"]["D"]["votes"]) - 1, 4),
        "turnout": round(turn("26") - turn("22"), 4),
    }, reps


SPLIT, REPS = {}, {}
for name, rows in GROUPS.items():
    SPLIT[name], REPS[name] = group_stats(rows)


def same_county_gap(a: str, b: str) -> float:
    """Same KMT candidates: growth in group a minus group b, with county fixed effects (weighted by 2022 votes)."""
    df = pd.DataFrame([x | {"a": int(gname == a)} for gname in (a, b) for x in REPS[gname]])
    X = pd.get_dummies(df[["a", "county"]], columns=["county"]).astype(float).to_numpy()
    w = np.sqrt(df["w"].to_numpy(float))
    return round(float(np.linalg.lstsq(X * w[:, None], df["g"].to_numpy() * w, rcond=None)[0][0]), 4)


# Where the TPP left: within a district, where its 2022 vote was larger, who gained?
lkeys = {r["key"] for r in GROUPS["left"]}
l22, l26 = village_shares(Y22, lkeys), village_shares(Y26, lkeys)
ldf = pd.DataFrame([{"k": l26[c]["k"], "e": l26[c]["e"], **{f"d{p}": l26[c][p] - l22[c][p] for p in CAMPS + "N"}}
                    for c in set(l22) & set(l26) if l22[c]["k"] == l26[c]["k"]])
for p in CAMPS + "N":
    ldf[f"d{p}"] -= ldf.groupby("k")[f"d{p}"].transform("mean")
# Per TPP 2022 vote that went missing: how much each side gained (signs flipped).
left_flow = {p: -v for p, v in slopes(ldf).items()} | {"villages": len(ldf)}


def seats_without_tpp(share: dict[str, float]) -> tuple[int, int]:
    """KMT seats gained in the overlap districts if the TPP had not run and its
    votes had gone to each camp in these shares (within a camp, in proportion
    to its candidates' votes): all districts, and capped at the seats lost."""
    tot = capped = 0
    for r in overlap:
        k, n = r["key"], r["seats"]
        cs = [(c["votes"], camp(c["pid"])) for c in Y26["cands"][k]]
        tv = sum(v for v, p in cs if p == "T")
        by = collections.Counter()
        for v, p in cs:
            by[p] += v
        new = [(v + tv * share.get(p, 0) * v / by[p], p) for v, p in cs if p != "T"]
        top = lambda xs: sum(p == "K" for _, p in sorted(xs, key=lambda x: -x[0])[:n])  # noqa: E731
        gain = top(new) - top(cs)
        tot += gain
        capped += max(0, min(gain, r["b22"]["K"]["won"] - r["b26"]["K"]["won"]))
    return tot, capped


flow = {p: left_flow[p] for p in "KDO"}
flow = {p: v / sum(flow.values()) for p, v in flow.items()}
CONTROL_SPLIT = {
    "groups": SPLIT,
    "same_county_gap": {"never": same_county_gap("overlap", "never"), "left": same_county_gap("overlap", "left")},
    "left_flow": {p: round(v, 3) for p, v in left_flow.items() if p != "villages"} | {"villages": left_flow["villages"]},
    # TPP 2022 candidates in the districts it left: how many, how many had won.
    "left_tpp22": [sum(1 for r in GROUPS["left"] for c in Y22["cands"][r["key"]] if camp(c["pid"]) == "T"),
                   sum(1 for r in GROUPS["left"] for c in Y22["cands"][r["key"]] if camp(c["pid"]) == "T" and c["won"])],
    "no_tpp_seats": {"split": seats_without_tpp(flow), "all_kmt": seats_without_tpp({"K": 1.0})},
}


# --- Mayors: how did the TPP's council voters vote for mayor? --------------------
# Ballots are secret, so this is ecological inference from villages, done two
# ways: (a) across all villages of a county (Goodman regression: the mayoral
# candidate's share on the council camps' shares, no intercept); (b) only
# within council districts (district fixed effects give each camp's rate
# relative to "other"), with the level pinned by the county's actual totals.
# The "blue-white" candidate is the KMT's; where the KMT did not nominate,
# the TPP's or ex-TPP's candidate.
MM = json.loads((PROCESSED / "2026-mayor_meta.json").read_text(encoding="utf-8"))
MV = pd.read_parquet(PROCESSED / "2026-mayor_village.parquet").set_index("code")
MV.index = MV.index.astype(str)
JOINT = {"10018": "高虹安", "10020": "張啓楷"}
cvill = Y26["village"]
ccamp = collections.defaultdict(list)
for k, cs in Y26["cands"].items():
    for c in cs:
        if f"c_{c['key']}" in cvill.columns:
            ccamp[camp(c["pid"])].append(f"c_{c['key']}")
CV = pd.DataFrame({p: cvill[cols].sum(axis=1) for p, cols in ccamp.items()})
CV.index = CV.index.astype(str)
MIN_TPP = 10_000  # only counties where the TPP's council vote is big enough to read


def mayor_rates(cty: str, ycol: str) -> tuple[float, float]:
    sub = MV[(MV.index.str[:5] == cty) & (MV["valid"] > 0)]
    cc = CV.reindex(sub.index).fillna(0)
    ok = cc.sum(axis=1) > 0
    sub, cc = sub[ok], cc[ok]
    X = cc.div(cc.sum(axis=1), axis=0)[list("KDTO")]
    y = sub[ycol] / sub["valid"]
    sw = np.sqrt(sub["valid"].to_numpy(float))
    pooled = np.linalg.lstsq(X.to_numpy() * sw[:, None], y.to_numpy() * sw, rcond=None)[0][2]
    d = np.array([v2d.get(c, "?") for c in sub.index])
    Xd = (X - X.groupby(d).transform("mean"))[list("KDT")]
    yd = y - y.groupby(d).transform("mean")
    delta = dict(zip("KDT", np.linalg.lstsq(Xd.to_numpy() * sw[:, None], yd.to_numpy() * sw, rcond=None)[0])) | {"O": 0.0}
    votes = X.mul(sub["valid"], axis=0).sum()
    base = (sub[ycol].sum() - sum(delta[p] * votes[p] for p in "KDT")) / votes.sum()
    return round(float(pooled), 3), round(float(delta["T"] + base), 3)


MAYORS = []
for cty in sorted({c["county"] for c in MM["candidates"]}):
    cs = [c for c in MM["candidates"] if c["county"] == cty]
    bw = [c for c in cs if c["party_id"] == 1] or [c for c in cs if c["name"] == JOINT.get(cty)]
    tv = int(CV[CV.index.str[:5] == cty]["T"].sum()) if "T" in CV else 0
    if not bw or tv < MIN_TPP:
        continue
    a, b = mayor_rates(cty, f"c_{bw[0]['key']}")
    MAYORS.append({"county": cty, "name": COUNTY[cty], "cand": bw[0]["name"], "party": bw[0]["party"],
                   "won": bool(bw[0]["elected"]), "tpp_council": tv, "pooled": a, "within": b})


# --- Successors: whose village pattern did a 2026 newcomer take over? -------------
SUCCESSION = [  # (district, 2022 councillor who left, 2026 newcomer)
    ("67000_01", "姚正玉", "陳詩薇"),
    ("10007_01", "葉永清", "黃千宴"),
    ("10007_01", "葉永清", "吳韋達"),
    ("68000_01", "李曉鐘", "李凱倫"),
    ("65000_08", "江怡臻", "林金結"),
    ("09020_01", "許玉昭", "許玉仙"),
    ("09020_01", "歐陽儀雄", "尚文凱"),
]


def vote_share(y: dict, k: str) -> pd.DataFrame:
    cs = y["cands"][k]
    v = y["village"]
    v = v[v.index.map(lambda c: v2d.get(c) == k)]
    tot = sum(v[f"c_{c['key']}"] for c in cs)
    return pd.DataFrame({c["name"]: v[f"c_{c['key']}"] / tot.where(tot > 50) for c in cs})


succession = []
for k, old, new in SUCCESSION:
    a, b = vote_share(Y22, k), vote_share(Y26, k)
    j = a.index.intersection(b.index)
    pair = pd.concat([a.loc[j, old], b.loc[j, new]], axis=1).dropna()
    c22 = next(c for c in Y22["cands"][k] if c["name"] == old)
    c26 = next(c for c in Y26["cands"][k] if c["name"] == new)
    succession.append({"district": k, "label": label(k), "old": old, "old_party": c22["party"],
                       "old_votes": c22["votes"], "new": new, "new_party": c26["party"], "new_votes": c26["votes"],
                       "new_won": c26["won"], "r": round(float(np.corrcoef(pair.iloc[:, 0], pair.iloc[:, 1])[0, 1]), 2),
                       "villages": len(pair)})


# --- Sources and causes (curated from news reports) --------------------------------
SOURCES = {
    "kmt-expel": ("中國國民黨", "2023-01-18", "中常會通過開除 11 名議員黨籍",
                  "https://www.kmt.org.tw/2023/01/blog-post_48.html"),
    "nextapple-tn1": ("壹蘋新聞網", "2026-04-30", "臺南第1選區國民黨只提名蔡育輝，禮讓民眾黨陳詩薇",
                      "https://news.nextapple.com/politics/20260430/EA85F2167A0158591C24E8D99F4078E4"),
    "ltn-tn1": ("自由時報", "2026-09-06", "國民黨在臺南第1選區僅提名蔡育輝",
                "https://news.ltn.com.tw/news/Tainan/breakingnews/5565135"),
    "newtalk-zhang": ("新頭殼", "2024-10-03", "臺南市議員張世賢病逝",
                      "https://newtalk.tw/news/view/2024-10-03/938686"),
    "ltn-kinmen": ("自由時報", "2026-11-29", "金門縣議員當選名單：許玉仙代妹、尚文凱代夫出征",
                   "https://news.ltn.com.tw/news/Kinmen/breakingnews/5657564"),
    "mirror-ouyang": ("鏡週刊", "2023-07-27", "歐陽儀雄受排黑條款限制",
                      "https://www.mirrormedia.mg/story/20230727edi030"),
    "udn-ty1": ("聯合報（桃園電子報）", "2026-11-30", "副議長李曉鐘退休，女兒李凱倫以無黨籍當選",
                "https://udn.com/news/story/125080/9910092"),
    "cna-shih": ("中央社", "2024-06-21", "施嘉華賄選，當選無效確定",
                 "https://www.cna.com.tw/news/aipl/202406210120.aspx"),
    "udn-shih": ("聯合報", "2026-03-24", "鍾雅茹代夫參選",
                 "https://udn.com/news/story/7321/9399073"),
    "ltn-ou": ("自由時報", "2025-06-12", "歐中慨助理費案定讞解職",
               "https://news.ltn.com.tw/news/politics/breakingnews/5072885"),
    "udn-liuchen": ("聯合報", "2026-07-16", "劉陳昭玲收賄案定讞",
                    "https://udn.com/news/story/7321/9632077"),
    "ltn-tsai": ("自由時報", "2026-09-12", "蔡淑惠助理費案定讞解職，不再參選",
                 "https://news.ltn.com.tw/news/Tainan/breakingnews/5571539"),
    "ltn-liu": ("自由時報", "2026-06", "劉惠娟黨內民調落敗，改以無黨籍參選",
                "https://news.ltn.com.tw/news/politics/breakingnews/5472541"),
    "ettoday-chiang": ("ETtoday", "2026-06-09", "江怡臻宣布不連任",
                       "https://www.ettoday.net/news/20260609/3180509.htm"),
    "nownews-tai": ("NOWnews", "2026-07-18", "戴湘儀不再連任",
                    "https://www.nownews.com/news/6854181"),
    "tvbs-ying": ("TVBS", "2025-09-27", "應曉薇遭停止黨權", "https://news.tvbs.com.tw/politics/3001307"),
    "udn-chen": ("聯合報", "2026-02-26", "陳重文一審有罪，無法獲提名", "https://udn.com/news/story/124652/9346789"),
    "tvbs-chang": ("TVBS", "2026-01-22", "83 歲張瀞分不再參選", "https://news.tvbs.com.tw/politics/3107862"),
    "yam-chen": ("蕃新聞", "2026-01-02", "陳成添不連任，支持吳宗學", "https://n.yam.com/Article/20260102814287"),
    "ltn-li": ("自由時報", "2026-01-05", "李鎮國交棒兒子李秉倫",
               "https://news.ltn.com.tw/news/politics/breakingnews/5299731"),
    "cna-hsieh": ("中央社", "2022-12-27", "謝國榮議長選舉跑票",
                  "https://www.cna.com.tw/news/aloc/202212270292.aspx"),
    "nextapple-tseng": ("壹蘋新聞網", "2022-12-26", "曾俊傑遭國民黨開除",
                        "https://news.nextapple.com/politics/20221226/988D1764084665A56A567FDB74F97AA9"),
}

# Every KMT seat lost (2022 winners -> 2026 winners) in the comparable overlap
# districts, and why. Kinds:
#   legal    lost before the vote: expulsion, conviction, election annulled
#   family   the councillor's family kept the seat, but not as KMT
#   split    an incumbent ran as an independent instead
#   fewer    the district lost a seat / the incumbent retired by choice
#   tpp      beaten by the TPP's own votes
#   dpp      the DPP took an extra seat
#   both     the TPP and DPP together
#   own      the KMT's own vote fell or its newcomers were weak
CAUSES = [
    ("67000_01", "legal", 1, "張世賢 2023 年遭開除黨籍、2024 年病逝；國民黨只提名蔡育輝，報導稱禮讓民眾黨陳詩薇。應選席次 6 → 5。",
     ["kmt-expel", "newtalk-zhang", "nextapple-tn1", "ltn-tn1"]),
    ("10007_03", "legal", 1, "施嘉華賄選，2024 年當選無效；妻子鍾雅茹以國民黨籍代夫參選。",
     ["cna-shih", "udn-shih"]),
    ("09020_01", "legal", 1, "許玉昭涉助理費案，由胞姊許玉仙以無黨籍參選；歐陽儀雄受排黑條款限制，妻子尚文凱改掛民眾黨參選、落選。",
     ["ltn-kinmen", "mirror-ouyang"]),
    ("10016_01", "legal", 1, "歐中慨助理費案定讞解職，兒子歐松林以無黨籍當選；前議長劉陳昭玲收賄定讞。",
     ["ltn-ou", "udn-liuchen"]),
    ("67000_09", "legal", 1, "蔡淑惠助理費案定讞解職，不再參選。", ["ltn-tsai"]),
    ("68000_01", "family", 1, "副議長李曉鐘退休，女兒李凱倫以無黨籍參選並當選。", ["udn-ty1"]),
    ("10007_04", "split", 1, "劉惠娟黨內市長民調落敗後，改以無黨籍參選議員，落選。", ["ltn-liu"]),
    ("10007_01", "fewer", 1, "應選席次 13 → 12；葉永清未登記參選（原因查無報導）。", []),
    ("65000_08", "fewer", 1, "應選席次 10 → 9；江怡臻宣布不連任。", ["ettoday-chiang"]),
    ("66000_06", "tpp", 1, "民眾黨劉芩妤以最後一席當選，領先國民黨張廖乃綸 1,069 票。", []),
    ("63000_03", "tpp", 1, "民眾黨許甫占去一席，國民黨 5 人只上 4 人，秦慧珠以 507 票之差落選。", []),
    ("65000_03", "dpp", 1, "戴湘儀不再連任，國民黨少提名一人；民進黨多拿一席。", ["nownews-tai"]),
    ("65000_08", "dpp", 1, "民進黨多拿一席。", []),
    ("65000_06", "both", 1, "國民黨 4 人分票失衡；一席給民進黨、一席給民眾黨。", []),
    ("65000_05", "both", 1, "第 5 到第 9 名僅差約 900 票；若民眾黨不在，遞補的是民進黨。", []),
    ("10002_06", "own", 1, "國民黨得票持平，但另一席沒守住。", []),
    ("63000_05", "own", 1, "應曉薇遭停止黨權，女兒應佳妤以無黨籍參選落選；國民黨鍾小平掉票。", ["tvbs-ying"]),
    ("65000_06", "own", 1, "國民黨配票失敗，金瑞龍一人拿走 4 萬票。", []),
    ("66000_04", "own", 1, "83 歲的張瀞分不再參選，國民黨新人未能守住席次。", ["tvbs-chang"]),
    ("66000_08", "own", 1, "陳成添不連任，國民黨總票數下滑。", ["yam-chen"]),
    ("10018_01", "split", 1, "黃文政 2022 年以國民黨籍當選，2026 年改以無黨籍參選並當選（原因未查到報導）。", []),
    ("68000_01", "own", 1, "國民黨得票減少約 1.5 萬票，黃婉如落選。", []),
]
CAUSE_LABEL = {"legal": "官司、開除、當選無效", "family": "家人以無黨籍接棒", "split": "黨內分裂",
               "fewer": "席次減少或自願退休", "tpp": "輸給民眾黨自己的票", "dpp": "民進黨多拿一席",
               "both": "民眾黨、民進黨都有份", "own": "國民黨自身掉票或新人太弱"}

lost = {r["key"]: r["b22"]["K"]["won"] - r["b26"]["K"]["won"] for r in overlap}
lost = {k: v for k, v in lost.items() if v > 0}
counted = collections.Counter()
for k, _kind, n, _note, srcs in CAUSES:
    counted[k] += n
    assert all(s in SOURCES for s in srcs), srcs
assert dict(counted) == lost, (sorted(counted.items()), sorted(lost.items()))

# KMT's 2023-01-18 expulsions (speaker-election defectors), and which of them
# were in an overlap district.
EXPELLED = [("64000", "曾俊傑"), ("67000", "李文俊"), ("67000", "張世賢"), ("67000", "李鎮國"),
            ("10015", "謝國榮"), ("10015", "鄭寶秀"), ("10015", "黃馨"), ("10015", "張峻"),
            ("10015", "周駿宥"), ("10015", "程美蓮"), ("10017", "張芳麗")]
won22 = {(c["name"], k[:5]): k for k, cs in Y22["cands"].items() for c in cs if c["won"]}
expelled = [{"county": COUNTY[cty], "name": n, "district": won22.get((n, cty)),
             "overlap": won22.get((n, cty)) in keys} for cty, n in EXPELLED]

# 2026 runners who won as KMT in 2022 but ran under another label.
switched = []
for r in overlap:
    k = r["key"]
    w22 = {c["name"]: c for c in Y22["cands"][k] if c["won"] and c["pid"] == 1}
    for c in Y26["cands"][k]:
        if c["name"] in w22 and c["pid"] != 1:
            switched.append({"district": k, "label": r["label"], "name": c["name"], "votes22": w22[c["name"]]["votes"],
                             "party26": c["party"], "votes26": c["votes"], "won26": c["won"]})

out = {
    "provisional": Y26["provisional"],
    "camps": {"K": "中國國民黨", "D": "民主進步黨", "T": "台灣民眾黨", "O": "其他政黨與無黨籍"},
    "counts": {"ordinary26": len(districts), "both26": sum(r["kmt"] and r["tpp"] for r in districts),
               "studied": len(studied), "overlap": len(overlap), "control": len(control)},
    "totals": {"overlap": totals(overlap), "control": totals(control)},
    "slopes": overall | {"villages": len(dm), "districts": int(dm["k"].nunique())},
    "contrast": contrast,
    "control_split": CONTROL_SPLIT,
    "mayors": MAYORS,
    "incumbents": INC,
    "districts": districts,
    "villages": villages,
    "succession": succession,
    "causes": [{"district": k, "label": label(k), "kind": kind, "seats": n, "note": note, "sources": srcs}
               for k, kind, n, note, srcs in CAUSES],
    "cause_label": CAUSE_LABEL,
    "expelled": expelled,
    "switched": switched,
    "sources": {k: {"outlet": o, "date": d, "title": t, "url": u} for k, (o, d, t, u) in SOURCES.items()},
}
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

t = out["totals"]["overlap"]
print(f"{len(overlap)} overlap / {len(control)} control districts; {len(dm)} villages")
for p in CAMPS:
    a, b = t["22"]["camps"][p]["votes"], t["26"]["camps"][p]["votes"]
    print(f"  {p}: {a:,} -> {b:,} ({b - a:+,}, {(b - a) / a * 100:+.1f}%)  seats "
          f"{t['22']['camps'][p]['won']} -> {t['26']['camps'][p]['won']}")
print("  village slopes:", overall)
print("  top vs bottom fifth:", contrast)
for k, v in CONTROL_SPLIT["groups"].items():
    print(f"  {k}: KMT {v['k26'] / v['k22'] - 1:+.1%}, same candidates {v['same']:+.1%}, switch-in {v['switch_in']:,}")
for x in MAYORS:
    print(f"  mayor {x['name']} {x['cand']}: TPP council voters -> {x['pooled']:.2f} / {x['within']:.2f}")
print("  same-county gap:", CONTROL_SPLIT["same_county_gap"], "left flow:", CONTROL_SPLIT["left_flow"], "seats:", CONTROL_SPLIT["no_tpp_seats"])
for g, x in INC.items():
    print(f"  {g}: threshold {x['threshold']:+.1%}, incumbents' own votes {x['own']:+.1%}, "
          f"{len(x['lost'])}/{x['n']} lost {x['kinds']}")
print("  KMT seats lost:", sum(lost.values()), "in", len(lost), "districts")
print(f"wrote {OUT.relative_to(OUT.parents[3])} ({OUT.stat().st_size / 1024:.0f} KB)")
