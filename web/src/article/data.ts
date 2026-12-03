// The article's data, written by scripts/06_article_bluewhite.py.

/** K 國民黨, D 民進黨, T 民眾黨, O 其他政黨與無黨籍. */
export type Camp = "K" | "D" | "T" | "O";
export const CAMPS: Camp[] = ["K", "D", "T", "O"];
export const CAMP_PARTY: Record<Camp, number> = { K: 1, D: 16, T: 350, O: 999 };
export const CAMP_SHORT: Record<Camp, string> = { K: "國民黨", D: "民進黨", T: "民眾黨", O: "其他與無黨籍" };

export interface Bloc { votes: number; n: number; won: number }
export type Blocs = Record<Camp, Bloc>;

export interface District {
  key: string;
  label: string;
  county: string;
  seats: number;
  /** The KMT / TPP nominated someone here in 2026. */
  kmt: boolean;
  tpp: boolean;
  /** Same boundaries in 2022 and 2026. */
  comparable: boolean;
  b26: Blocs;
  /** electors, voted, valid */
  turnout26: [number, number, number];
  seats22?: number;
  b22?: Blocs;
  turnout22?: [number, number, number];
  /** KMT seats gained if the TPP / DPP / both had kept their 2022 vote share. */
  cf?: { T: number; D: number; TD: number };
  /** KMT and TPP both ran: every candidate, most votes first. */
  cands?: { name: string; camp: Camp; party: string; votes: number; won: boolean }[];
  tpp_partylist24?: number;
  /** Village-level slopes on the TPP's change (overlap districts). */
  slopes?: { K: number; D: number; O: number; N: number; villages: number };
}

export interface Totals {
  camps: Blocs;
  electors: number;
  voted: number;
  valid: number;
}

export type CauseKind = "legal" | "family" | "split" | "fewer" | "tpp" | "dpp" | "both" | "own";

/** How a 2022 winner who ran again for the KMT lost: own votes held (≥ −5%), fell but stayed above the 2022 bar, fell below it. */
export type LossKind = "held" | "above" | "below";
export interface Incumbent {
  district: string; label: string; name: string; party22: string;
  v22: number; v26: number; won: boolean;
  /** The bar to clear: the last winner's votes, 2022 and 2026. */
  t22: number; t26: number;
  kind?: LossKind;
  /** 2014, 2018 votes (same county), when found. */
  hist?: (number | null)[];
  /** 2026 winners who did not win here in 2022. */
  beaten_by?: { name: string; camp: Camp; votes: number }[];
}
export interface IncumbentGroup { threshold: number; own: number; n: number; lost: Incumbent[]; kinds: Partial<Record<LossKind, number>> }

export interface ArticleData {
  provisional?: string;
  counts: { ordinary26: number; both26: number; studied: number; overlap: number; control: number };
  totals: Record<"overlap" | "control", Record<"22" | "26", Totals>>;
  slopes: { K: number; D: number; O: number; N: number; villages: number; districts: number };
  districts: District[];
  /** village code -> [district key, ΔK, ΔD, ΔT, ΔO, Δ未投票, electors]; changes in percentage points of the electorate. */
  villages: Record<string, [string, number, number, number, number, number, number]>;
  /**
   * The fifth of villages where the TPP grew most (relative to their district) minus the
   * fifth where it grew least: weighted mean changes, in points of the electorate.
   */
  contrast: { T: number; K: number; D: number; O: number; N: number; villages: number };
  /**
   * Control districts split: never contested by the TPP, or contested in 2022 and
   * left in 2026; with the overlap districts for comparison.
   */
  control_split: {
    groups: Record<"overlap" | "never" | "left", {
      n: number; six: number; k22: number; k26: number; switch_in: number; t22: number;
      /** Growth of the same KMT candidates' votes (KMT in both years). */
      same: number; nominees: [number, number]; won: [number, number]; dpp: number; turnout: number;
    }>;
    /** Same KMT candidates, overlap minus group, within the same county. */
    same_county_gap: { never: number; left: number };
    /** Where the TPP left: per missing 2022 TPP vote, each side's gain (village level). */
    left_flow: { K: number; D: number; O: number; N: number; villages: number };
    /** TPP 2022 candidates in those districts, and how many had won. */
    left_tpp22: [number, number];
    /** KMT seats had the TPP not run in the overlap districts: [all, in districts the KMT lost seats]. */
    no_tpp_seats: { split: [number, number]; all_kmt: [number, number] };
  };
  /**
   * How the TPP's council voters voted for the KMT's (or joint) mayoral candidate,
   * estimated from villages two ways: across the whole county, and within council districts.
   */
  mayors: { county: string; name: string; cand: string; party: string; won: boolean; tpp_council: number; pooled: number; within: number }[];
  /** Medians of the threshold change and of KMT incumbents' own vote change; the incumbents who lost. */
  incumbents: Record<"overlap" | "control", IncumbentGroup>;
  succession: {
    district: string; label: string; old: string; old_party: string; old_votes: number;
    new: string; new_party: string; new_votes: number; new_won: boolean; r: number; villages: number;
  }[];
  causes: { district: string; label: string; kind: CauseKind; seats: number; note: string; sources: string[] }[];
  cause_label: Record<CauseKind, string>;
  expelled: { county: string; name: string; district: string | null; overlap: boolean }[];
  switched: { district: string; label: string; name: string; votes22: number; party26: string; votes26: number; won26: boolean }[];
  sources: Record<string, { outlet: string; date: string; title: string; url: string }>;
}

export async function loadArticle(): Promise<ArticleData> {
  const r = await fetch(`${import.meta.env.BASE_URL}data/articles/2026-bluewhite.json`);
  if (!r.ok) throw new Error(`article data: HTTP ${r.status}`);
  return r.json();
}

export const fmtInt = (n: number) => Math.round(n).toLocaleString("zh-TW");
export const fmtSigned = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "±") + fmtInt(Math.abs(n));
export const fmtPct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
export const fmtSignedPct = (x: number, d = 1) => (x > 0 ? "+" : x < 0 ? "−" : "±") + `${Math.abs(x * 100).toFixed(d)}%`;
export const fmtWan = (n: number) => (Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)} 萬` : fmtInt(n));
export const fmtSignedWan = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "±") + fmtWan(Math.abs(n));
/** Signed number with a real minus sign, fixed decimals. */
export const fmtCoef = (x: number, d = 2) => (x > 0 ? "+" : x < 0 ? "−" : "±") + Math.abs(x).toFixed(d);
